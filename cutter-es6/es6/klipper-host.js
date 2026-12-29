// K3: streaming Cartesian Klipper host. G-code, absolute moves, or turtle arcs
// -> bounded trapezoidal lookahead -> step times -> compressed MCU blocks.
// Yielded blocks reuse one output buffer; consume or copy a block before calling next().
import * as P from "./klipper-proto.js";
import { createSimDictionary } from "./klipper-mcu-sim.js";
// N4c: call String.prototype methods directly; text.charCodeAt(i) boxes the primitive (2 slots per call in XS).
const charCodeAt = String.prototype.charCodeAt, indexOf = String.prototype.indexOf, lastIndexOf = String.prototype.lastIndexOf;
const NO_OPTIONS = Object.freeze({});

export const DEG = Math.PI / 180;

function option(o, a, b, d) {
  if (o[a] !== undefined) return o[a];
  if (o[b] !== undefined) return o[b];
  return d;
}
function positive(v, name) {
  if (!Number.isFinite(v) || v <= 0) throw new RangeError(name + " must be positive");
  return v;
}
export function stepDistance(rotationDistance, microsteps = 16, fullSteps = 200, gearRatio = 1) {
  return positive(rotationDistance, "rotation_distance") /
    (positive(microsteps, "microsteps") * positive(fullSteps, "full_steps_per_rotation") * positive(gearRatio, "gear_ratio"));
}
export function roundSteps(v) {
  return v < 0 ? -Math.floor(-v + 0.5 + 1e-8) : Math.floor(v + 0.5 + 1e-8);
}

export class PlannedMove {
  constructor() { this.reset(); }
  reset() {
    this.x = this.y = this.z = this.e = 0;
    this.sx = this.sy = this.sz = this.se = 0;
    this.rx = this.ry = this.rz = 0;
    this.d = 0; this.accel = 0; this.delta = 0;
    this.maxV2 = 0; this.maxStart2 = 0; this.entryLimit2 = 0; this.exitLimit2 = 0;
    this.kinematic = true;
    this.mcrDelta = 0; this.maxMcrStart2 = 0; this.cruisePlan2 = 0;
    this.startV = 0; this.cruiseV = 0; this.endV = 0;
    this.accelD = 0; this.cruiseD = 0; this.decelD = 0;
    this.accelT = 0; this.cruiseT = 0; this.decelT = 0;
    this.time = 0; this.duration = 0;
  }
  // Time needed to travel distance s along this move.
  timeAt(s) {
    if (s <= 0) return 0;
    if (s >= this.d) return this.duration;
    if (s < this.accelD) {
      const v = Math.sqrt(this.startV * this.startV + 2 * this.accel * s);
      return 2 * s / (this.startV + v);
    }
    if (s <= this.accelD + this.cruiseD)
      return this.accelT + (s - this.accelD) / this.cruiseV;
    const rem = this.d - s;
    if (rem <= 0) return this.duration;
    const v = Math.sqrt(this.endV * this.endV + 2 * this.accel * rem);
    const t = this.duration - 2 * rem / (this.endV + v);
    return t < this.accelT + this.cruiseT ? this.accelT + this.cruiseT : t;
  }
}

export class TrapezoidPlanner {
  constructor(options = null) { this._init(options); }
  _init(options) {
    const o = options || {};
    this.maxVelocity = positive(option(o, "maxVelocity", "max_velocity", 300), "max_velocity");
    this.maxAccel = positive(option(o, "maxAccel", "max_accel", 3000), "max_accel");
    this.squareCornerVelocity = option(o, "squareCornerVelocity", "square_corner_velocity", 5);
    if (!Number.isFinite(this.squareCornerVelocity) || this.squareCornerVelocity < 0)
      throw new RangeError("square_corner_velocity must be non-negative");
    this.junctionDeviation = this.squareCornerVelocity * this.squareCornerVelocity *
      (Math.sqrt(2) - 1) / this.maxAccel;
    this.minimumCruiseRatio = option(o, "minimumCruiseRatio", "minimum_cruise_ratio", 0.5);
    if (!Number.isFinite(this.minimumCruiseRatio) || this.minimumCruiseRatio < 0 || this.minimumCruiseRatio >= 1)
      throw new RangeError("minimum_cruise_ratio must be >= 0 and < 1");
    this.mcrPseudoAccel = this.maxAccel * (1 - this.minimumCruiseRatio);
    this.prevMcrStart2 = 0; this.prevMcrDelta = 0;
    this.maxZVelocity = option(o, "maxZVelocity", "max_z_velocity", Infinity);
    this.maxZAccel = option(o, "maxZAccel", "max_z_accel", Infinity);
    this.capacity = option(o, "lookahead", "lookahead", 32);
    if (!Number.isInteger(this.capacity) || this.capacity < 2)
      throw new RangeError("lookahead must be an integer >= 2");
    // N4d: a caller may lend the PlannedMove records of a finished planner (o.plannedMoves).
    const lent = o.plannedMoves;
    const reuse = lent && lent.length === this.capacity;
    this.queue = reuse ? lent : new Array(this.capacity);
    for (let i = 0; i < this.capacity; i++) {
      if (reuse) lent[i].reset();
      else this.queue[i] = new PlannedMove();
    }
    this.head = 0; this.count = 0; this.ready = 0;
    this.x = 0; this.y = 0; this.z = 0; this.e = 0;
    this.time = 0; this.velocity = 0; this.joined = false;
    this.flushTime = 0;
    this.px = 0; this.py = 0; this.pz = 0;
    this.prevV2 = 0; this.prevDelta = 0; this.prevAccel = 0;
    this.prevKinematic = false; this.prevMaxStart2 = 0;
  }
  at(i) {
    const k = this.head + i;
    return this.queue[k >= this.capacity ? k - this.capacity : k];
  }
  // Set physical target coordinates without motion.
  setPosition(x, y, z, e) { this.x = x; this.y = y; this.z = z; this.e = e; }

  // Add an absolute physical move. Caller must drain the planner when full.
  add(x, y, z, e, speed) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
        !Number.isFinite(e) || !Number.isFinite(speed) || speed <= 0)
      throw new RangeError("Invalid move");
    const dx = x - this.x, dy = y - this.y, dz = z - this.z, de = e - this.e;
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const kinematic = d >= 1e-9;
    if (!kinematic) d = Math.abs(de);
    if (d === 0) { this.x = x; this.y = y; this.z = z; this.e = e; return false; }
    if (this.count === this.capacity) throw new Error("Lookahead queue full");
    const m = this.at(this.count);
    m.sx = this.x; m.sy = this.y; m.sz = this.z; m.se = this.e;
    m.x = x; m.y = y; m.z = z; m.e = e;
    m.d = d; m.kinematic = kinematic;
    m.rx = kinematic ? dx / d : 0;
    m.ry = kinematic ? dy / d : 0;
    m.rz = kinematic ? dz / d : 0;
    let v = Math.min(speed, this.maxVelocity), a = this.maxAccel;
    const zr = Math.abs(m.rz);
    if (zr > 0) {
      v = Math.min(v, this.maxZVelocity / zr);
      a = Math.min(a, this.maxZAccel / zr);
    }
    m.accel = a; m.delta = 2 * a * d; m.maxV2 = v * v;
    m.maxStart2 = 0;
    m.mcrDelta = Math.min(2 * d * this.mcrPseudoAccel, m.delta);
    m.maxMcrStart2 = 0;
    // Previous direction is retained even if that move was already emitted.
    if (this.joined) this._junction(m);
    this.px = m.rx; this.py = m.ry; this.pz = m.rz;
    this.prevV2 = m.maxV2; this.prevDelta = m.delta;
    this.prevAccel = m.accel; this.prevKinematic = m.kinematic;
    this.prevMaxStart2 = m.maxStart2;
    this.prevMcrStart2 = m.maxMcrStart2;
    this.prevMcrDelta = m.mcrDelta;
    this.joined = true;
    this.x = x; this.y = y; this.z = z; this.e = e;
    this.count++;
    this.flushTime += m.d / v;
    return true;
  }

  _junction(m) {
    if (!m.kinematic || !this.prevKinematic) return;
    let max2 = Math.min(m.maxV2, this.prevV2, this.prevMaxStart2 + this.prevDelta);
    const c = Math.max(-1, Math.min(1, -(m.rx * this.px + m.ry * this.py + m.rz * this.pz)));
    const sn = Math.sqrt(Math.max(0, 0.5 * (1 - c)));
    const cs = Math.sqrt(Math.max(0, 0.5 * (1 + c)));
    if (1 - sn > 0 && cs > 0) {
      const r = sn / (1 - sn);
      const q = 0.25 * sn / cs;
      max2 = Math.min(max2, r * this.junctionDeviation * m.accel,
        r * this.junctionDeviation * this.prevAccel,
        m.delta * q, this.prevDelta * q);
    }
    m.maxStart2 = Math.max(0, max2);
    m.maxMcrStart2 = Math.min(m.maxStart2, this.prevMcrStart2 + this.prevMcrDelta);
  }

  // Klipper toolhead.py LookAheadQueue lookahead, including minimum_cruise_ratio.
  // lazy=true retains a lookahead tail when possible.
  plan(lazy = false) {
    if (this.ready) throw new Error("Previous planned moves not consumed");
    const n = this.count;
    if (!n) { if (!lazy) this.stop(); return 0; }
    let next2 = 0, nextMcr2 = 0, peakCruise2 = 0, pending = 0;
    let flush = n, updateFlush = lazy;
    for (let i = n - 1; i >= 0; i--) {
      const m = this.at(i);
      const reachable = next2 + m.delta;
      const start2 = Math.min(m.maxStart2, reachable);
      m.exitLimit2 = next2;
      m.entryLimit2 = start2;
      m.cruisePlan2 = -1;
      pending++;
      const reachMcr = nextMcr2 + m.mcrDelta;
      const mcrStart2 = Math.min(m.maxMcrStart2, reachMcr);
      if (mcrStart2 < reachMcr) {
        if (mcrStart2 + m.mcrDelta > nextMcr2 || pending > 1) {
          if (updateFlush && peakCruise2) {
            flush = i + pending;
            updateFlush = false;
          }
          peakCruise2 = (mcrStart2 + reachMcr) * 0.5;
        }
        m.cruisePlan2 = Math.min((start2 + reachable) * 0.5, m.maxV2, peakCruise2);
        pending = 0;
      }
      next2 = start2;
      nextMcr2 = mcrStart2;
    }
    if (lazy && updateFlush) flush = Math.max(1, Math.floor(n / 2));
    let prevCruise2 = 0;
    for (let i = 0; i < flush; i++) {
      const m = this.at(i);
      const cruise2 = m.cruisePlan2 < 0 ? Math.min(prevCruise2, m.entryLimit2) : m.cruisePlan2;
      const s2 = Math.max(0, Math.min(m.entryLimit2, cruise2));
      const e2 = Math.max(0, Math.min(m.exitLimit2, cruise2));
      const p2 = Math.max(0, cruise2);
      const sv = Math.sqrt(s2), pv = Math.sqrt(p2), ev = Math.sqrt(e2);
      m.startV = sv; m.cruiseV = pv; m.endV = ev;
      m.accelD = Math.max(0, (p2 - s2) / (2 * m.accel));
      m.decelD = Math.max(0, (p2 - e2) / (2 * m.accel));
      m.cruiseD = Math.max(0, m.d - m.accelD - m.decelD);
      m.accelT = (pv - sv) / m.accel;
      m.decelT = (pv - ev) / m.accel;
      m.cruiseT = pv > 0 ? m.cruiseD / pv : 0;
      m.time = this.time;
      m.duration = m.accelT + m.cruiseT + m.decelT;
      this.time += m.duration;
      prevCruise2 = cruise2;
    }
    const last = this.at(flush - 1);
    this.velocity = lazy ? last.endV : 0;
    if (!lazy) this.joined = false;
    this.ready = flush;
    this.flushTime = 0;
    return flush;
  }
  stop() { this.velocity = 0; this.joined = false; this.flushTime = 0; }
  front() { return this.ready ? this.queue[this.head] : null; }
  pop() {
    if (!this.ready) throw new Error("No planned move");
    this.head = this.head + 1 === this.capacity ? 0 : this.head + 1;
    this.count--; this.ready--;
  }
}

// Fixed-size compressor. Times are absolute MCU ticks (JS numbers are exact integers here).
export class StepCompressor {
  constructor(oid, maxErrorTicks = 400, capacity = 512, times = null) { this._init(oid, maxErrorTicks, capacity, times); }
  _init(oid, maxErrorTicks, capacity, times) {
    if (!Number.isInteger(capacity) || capacity < 4) throw new RangeError("compress buffer must be >= 4");
    this.oid = oid;
    this.maxError = maxErrorTicks;
    this.capacity = capacity;
    this.times = times !== null && times.length === capacity ? times : new Float64Array(capacity);
    this.head = 0; this.end = 0;
    this.lastClock = 0;
    this.dir = -1;
    this.interval = 0; this.count = 0; this.add = 0;
  }
  get size() { return this.end - this.head; }
  append(t) {
    if (this.end === this.capacity) {
      const n = this.end - this.head;
      if (n === this.capacity) throw new Error("Step compressor full");
      if (this.head) {
        for (let i = 0; i < n; i++) this.times[i] = this.times[this.head + i];
      }
      this.head = 0; this.end = n;
    }
    this.times[this.end++] = t;
  }
  clearOne() {
    this.head += this.count;
    if (this.head === this.end) { this.head = 0; this.end = 0; }
  }
  minPoint(k) {
    const i = this.head + k;
    const p = this.times[i];
    const prev = k > 0 ? this.times[i - 1] : this.lastClock;
    let err = Math.floor((p - prev) / 2);
    if (err > this.maxError) err = this.maxError;
    return p - this.lastClock - err;
  }

  // Port of stepcompress.c compress_bisect_add(). Result stored in this object;
  // does not consume steps until commit().
  compress() {
    const n = Math.min(this.size, 65535);
    if (!n) { this.count = 0; return; }
    const base = this.lastClock, ts = this.times, h = this.head;
    let outerMin = this.minPoint(0), outerMax = ts[h] - base;
    let add = 0, minAdd = -32768, maxAdd = 32767;
    let bestInterval = outerMax, bestCount = 1, bestAdd = 0, bestReach = -Infinity;
    let zeroInterval = outerMax, zeroCount = 0;
    for (;;) {
      let nextMin = outerMin, nextMax = outerMax, interval = nextMax;
      let nextCount = 1, nextMinP = 0;
      let exhausted = false;
      for (;;) {
        nextCount++;
        if (nextCount > n) { exhausted = true; break; }
        const i = h + nextCount - 1;
        const p = ts[i] - base;
        let err = Math.floor((ts[i] - ts[i - 1]) / 2);
        if (err > this.maxError) err = this.maxError;
        nextMinP = p - err;
        const factor = nextCount * (nextCount - 1) / 2;
        const c = add * factor;
        if (nextMin * nextCount < p - err - c) nextMin = Math.ceil((p - err - c) / nextCount);
        if (nextMax * nextCount > p - c) nextMax = Math.floor((p - c) / nextCount);
        if (nextMin > nextMax) break;
        interval = nextMax;
      }
      if (exhausted) {
        this._choose(interval, n, add);
        return;
      }
      const count = nextCount - 1;
      const reach = add * count * (count - 1) / 2 + interval * count;
      if (reach > bestReach || (reach === bestReach && interval > bestInterval)) {
        bestInterval = interval; bestCount = count; bestAdd = add; bestReach = reach;
        if (!add) { zeroInterval = interval; zeroCount = count; }
        if (count > 0x200) break;
      }
      const factor = nextCount * (nextCount - 1) / 2;
      const nextReach = add * factor + interval * nextCount;
      if (nextReach < nextMinP) {
        minAdd = add + 1;
        outerMax = nextMax;
      } else {
        maxAdd = add - 1;
        outerMin = nextMin;
      }
      if (count > 1) {
        const delta = Math.trunc(this.maxError * 11 / (count * count));
        if (minAdd < add - delta) minAdd = add - delta;
        if (maxAdd > add + delta) maxAdd = add + delta;
      }
      if (minAdd * factor < nextMinP - outerMax * nextCount)
        minAdd = Math.ceil((nextMinP - outerMax * nextCount) / factor);
      const maxP = ts[h + nextCount - 1] - base;
      if (maxAdd * factor > maxP - outerMin * nextCount)
        maxAdd = Math.floor((maxP - outerMin * nextCount) / factor);
      if (minAdd > maxAdd) break;
      add = maxAdd - Math.trunc((maxAdd - minAdd) / 4);
    }
    if (zeroCount + Math.floor(zeroCount / 16) >= bestCount)
      this._choose(zeroInterval, zeroCount, 0);
    else this._choose(bestInterval, bestCount, bestAdd);
  }

  _choose(interval, count, add) {
    // Require strictly positive intervals, as required by the MCU simulator.
    const lastInterval = interval + add * (count - 1);
    if (interval <= 0 || lastInterval <= 0 || interval > 4294967295 || lastInterval > 4294967295) {
      // Shorten to the valid prefix, falling back to one exact quantized step.
      let valid = 0;
      for (let k = 0; k < count; k++) {
        const iv = interval + add * k;
        if (iv <= 0 || iv > 4294967295) break;
        valid++;
      }
      if (valid > 0) count = valid;
      else {
        interval = this.times[this.head] - this.lastClock;
        count = 1; add = 0;
      }
    }
    this.interval = interval; this.count = count; this.add = add;
  }
  trim(count) {
    if (count < 1 || count >= this.count) return;
    this.count = count;
  }
  commit() {
    const c = this.count;
    this.lastClock += this.interval * c + this.add * c * (c - 1) / 2;
    this.clearOne();
  }
}

class AxisSteps {
  constructor(oid, dist, capacity, error, times = null) { this.comp = null; this._init(oid, dist, capacity, error, times); }
  _init(oid, dist, capacity, error, times) {
    this.oid = oid;
    this.stepDist = dist;
    this.position = 0;
    this.target = 0;
    this.dir = 1;
    this.start = 0;
    this.delta = 0;
    this.nextTime = Infinity;
    this.lastInput = 0;
    // N5: nonlinear (cable) axis state: current chunk [ks0, ks1] of the move with stepper positions kf0, kf1 (mm).
    this.ks0 = 0; this.ks1 = 0; this.kf0 = 0; this.kf1 = 0;
    if (this.comp === null) this.comp = new StepCompressor(oid, error, capacity, times);
    else this.comp._init(oid, error, capacity, times);
  }
}

class Input {
  constructor() { this.reset(); }
  reset() {
    this.kind = 0; // 0: physical move, 1: dwell, 2: stop
    this.x = 0; this.y = 0; this.z = 0; this.e = 0;
    this.speed = 25; this.dwell = 0;
  }
}

const ARRAY_ITERATOR = Array.prototype[Symbol.iterator];
// One reusable cursor replaces the public G-code parser generator and its yield results.
class GcodeCursor {
  constructor(host) {
    this.host = host;
    this.result = { value: undefined, done: false };
    this.clear();
  }
  open(source) {
    this.clear();
    this.source = source;
    this.active = true;
  }
  [Symbol.iterator]() {
    const source = this.source;
    this.source = null;
    const iterate = source[Symbol.iterator];
    if (iterate === ARRAY_ITERATOR && Array.isArray(source)) {
      this.it = source; this.index = 0;
    } else {
      const it = iterate.call(source);
      iteratorObject(it, "Result of the Symbol.iterator method is not an object");
      this.it = it; this.nextFn = it.next;
    }
    return this;
  }
  next() {
    const r = this.result;
    let closing = false;
    try {
      while (this.active) {
        if (this.start <= this.len) {
          let end = indexOf.call(this.text, "\n", this.start);
          if (end < 0) end = this.len;
          closing = true;
          const action = this.host._parseLine(this.text, this.start, end);
          closing = false;
          this.start = end + 1;
          if (action !== 0) { r.value = this.host.input; r.done = false; return r; }
          continue;
        }
        this.text = "";
        let chunk;
        if (this.index >= 0) {
          if (this.index >= this.it.length) break;
          chunk = this.it[this.index++];
        } else {
          const v = this.nextFn.call(this.it);
          iteratorObject(v, "Iterator result is not an object");
          if (v.done) break;
          chunk = v.value;
        }
        closing = true;
        this.text = String(chunk);
        closing = false;
        this.start = 0;
        this.len = lastIndexOf.call(this.text, "");
      }
    } catch (e) {
      if (closing) this.return(true);
      this.clear();
      throw e;
    }
    this.clear();
    return this._done();
  }
  _done() {
    const r = this.result; r.value = undefined; r.done = true;
    return r;
  }
  clear() {
    this.active = false; this.source = null; this.it = null; this.nextFn = null;
    this.index = -1; this.text = ""; this.start = 0; this.len = -1;
    this.result.value = undefined;
  }
  return(suppress = false) {
    const it = this.index < 0 ? this.it : null;
    this.clear();
    if (it != null) {
      closeIterator(it, suppress === true);
    }
    return this._done();
  }
}

function closeIterator(it, suppress) {
  try {
    const close = it.return;
    if (close != null) iteratorObject(close.call(it), "Iterator result is not an object");
  } catch (e) {
    if (!suppress) throw e;
  }
}

function iteratorObject(o, message) {
  if (o === null || (typeof o !== "object" && typeof o !== "function")) throw new TypeError(message);
  return o;
}

export class KlipperHost {
  // options: dictionary, clockFreq, startClock, maxError (seconds, default 25e-6),
  // maxVelocity, maxAccel, squareCornerVelocity, lookahead,
  // x/y/z/e: { rotation_distance, microsteps, full_steps_per_rotation, gear_ratio },
  // extruder: false for three axes, configure: true to emit MCU configuration.
  // N5: kinematics: object with inverse(x, y, out) -> stepper positions [a, b] (mm) for
  // steppers 0 and 1 (e.g. HingeKinematics); z and e stay Cartesian. kinSegment (mm, default 1)
  // is the chunk length along a move over which those positions are interpolated linearly.
  constructor(options = null) { this._init(options, false); }
  // N13: KlipperTwin resets its private host between sequential segments using the
  // same initialization as a new host, while keeping the objects and buffers.
  _init(options, reuse) {
    const o = options || {};
    if (reuse) this.planner._init(o); else this.planner = new TrapezoidPlanner(o);
    this.dict = o.dictionary || new P.DataDictionary(createSimDictionary());
    this.clockFreq = positive(option(o, "clockFreq", "clock_freq", this.dict.constant("CLOCK_FREQ", 16000000)), "clockFreq");
    this.maxError = option(o, "maxError", "max_error", 25e-6);
    if (!Number.isFinite(this.maxError) || this.maxError < 0) throw new RangeError("maxError must be non-negative");
    const errTicks = Math.floor(this.maxError * this.clockFreq + 1e-9);
    // Reserve one tick for quantizing ideal times to integer MCU clocks.
    this.errorTicks = errTicks > 0 ? errTicks - 1 : 0;
    this.startClock = o.startClock === undefined ? Math.round(this.clockFreq * 0.1) : o.startClock;
    if (!Number.isInteger(this.startClock) || this.startClock < 0) throw new RangeError("Invalid startClock");
    this.configure = !!o.configure;
    this.axisCount = o.extruder === false ? 3 : 4;
    const cap = o.compressBuffer || 512;
    if (!reuse) this.axes = new Array(this.axisCount);
    for (let i = 0; i < this.axisCount; i++) {
      const cfg = (i === 0 ? o.x : i === 1 ? o.y : i === 2 ? o.z : o.e) || NO_OPTIONS;
      const def = i === 2 ? 8 : i === 3 ? 33.5 : 40;
      const dist = stepDistance(
        option(cfg, "rotationDistance", "rotation_distance", def),
        cfg.microsteps === undefined ? 16 : cfg.microsteps,
        option(cfg, "fullStepsPerRotation", "full_steps_per_rotation", 200),
        option(cfg, "gearRatio", "gear_ratio", 1));
      // N4d: o.stepBuffers may lend the Float64Array step buffers of a finished host.
      const lent = o.stepBuffers ? o.stepBuffers[i] || null : null;
      if (reuse) this.axes[i]._init(i, dist, cap, this.errorTicks, lent);
      else this.axes[i] = new AxisSteps(i, dist, cap, this.errorTicks, lent);
    }
    if (reuse && !o.sequence) { this.sequence.sent = 0; this.sequence.acked = 0; }
    else this.sequence = o.sequence || new P.HostSequence();
    this.qDef = this.dict.lookup("queue_step");
    this.dDef = this.dict.lookup("set_next_step_dir");
    this.rDef = this.dict.lookup("reset_step_clock");
    if (!reuse) this.bufs = [new Uint8Array(P.MESSAGE_MAX), new Uint8Array(P.MESSAGE_MAX)];
    this.active = 0;
    this.pos = P.beginBlock(this.bufs[0], 0, this.sequence.next());
    if (!reuse) this.scratch = new Uint8Array(P.MESSAGE_MAX);
    // N4c: fixed argument arrays for the hot encoders (encode() would allocate `arguments`).
    if (!reuse) { this.qArgs = [0, 0, 0, 0]; this.dArgs = [0, 0]; this.rArgs = [0, 0]; }
    this.readyBlock = null; this.readyLength = 0;
    this.syncRequired = false; this.syncClock = 0;
    if (reuse) { this.input.reset(); this.kinOut[0] = 0; this.kinOut[1] = 0; }
    else this.input = new Input();
    this.x = 0; this.y = 0; this.z = 0; this.e = 0;
    this.ox = 0; this.oy = 0; this.oz = 0; this.oe = 0;
    this.absXYZ = true; this.absE = true;
    this.feed = o.feed || 1500;
    this.wx = NaN; this.wy = NaN; this.wz = NaN; this.we = NaN;
    this.wf = NaN; this.wp = NaN; this.ws = NaN;
    this.steps = 0; this.queueSteps = 0; this.dirChanges = 0;
    this.blocks = 0; this.bytes = 0; this.moveCount = 0;
    this.releaseTime = option(o, "releaseTime", "release_time", 0.25);
    this.lastRelease = 0;
    this.onStep = o.onStep || null; // optional diagnostic callback(axis, idealTicks, direction)
    this.started = false; this.running = false;
    this.segment = positive(o.segment || 1, "segment");
    this.kin = o.kinematics || null;
    if (this.kin !== null && typeof this.kin.inverse !== "function") throw new TypeError("kinematics must have inverse(x, y, out)");
    // N8: optional stepperPosition(i, x, y) evaluates one stepper (same value as inverse()[i]).
    this.kinOne = this.kin !== null && typeof this.kin.stepperPosition === "function";
    this.kinSegment = positive(o.kinSegment || 1, "kinSegment");
    if (!reuse) { this.kinOut = [0, 0]; this.gcodeCursor = null; }
    // N9: _genRun state (phase, axis, tick, direction bit, release-flush index).
    this.gPhase = 0; this.gK = 0; this.gT = 0; this.gD = 0; this.gI = 0;
    this.sPhase = 0; this.sSlow = 0; this.sAfter = 0;
    this.sIt = null; this.sNext = null; this.sInput = null;
    // N7: optional machine-coordinate limits { min: [x, y, z], max: [x, y, z] }; a move that
    // changes an axis and ends outside its range throws "Move out of range" (Klipper check_move).
    const b = o.bounds || null;
    this.bounded = b !== null;
    this.bMinX = b ? b.min[0] : 0; this.bMinY = b ? b.min[1] : 0; this.bMinZ = b ? b.min[2] : 0;
    this.bMaxX = b ? b.max[0] : 0; this.bMaxY = b ? b.max[1] : 0; this.bMaxZ = b ? b.max[2] : 0;
  }

  // Initialize logical coordinates and machine offsets before starting a stream.
  setInitialState(x, y, z, e, ox = 0, oy = 0, oz = 0, oe = 0) {
    if (this.started) throw new Error("Cannot initialize a started KlipperHost");
    this.x = x; this.y = y; this.z = z; this.e = e;
    this.ox = ox; this.oy = oy; this.oz = oz; this.oe = oe;
    this.planner.setPosition(x + ox, y + oy, z + oz, e + oe);
    for (let i = 0; i < this.axisCount; i++) {
      let p = i === 0 ? x + ox : i === 1 ? y + oy : i === 2 ? z + oz : e + oe;
      if (this.kin !== null && i < 2) p = this.kin.inverse(x + ox, y + oy, this.kinOut)[i];
      const a = this.axes[i];
      a.position = roundSteps(p / a.stepDist);
      a.target = a.position;
    }
  }

  stepsPerMm(axis) { return 1 / this.axes[axis].stepDist; }
  get time() { return this.planner.time; }

  _close() {
    const b = this.bufs[this.active];
    if (this.pos <= P.MESSAGE_HEADER_SIZE) return;
    if (this.readyBlock !== null) throw new Error("Output block not consumed");
    this.readyLength = P.finishBlock(b, 0, this.pos);
    this.readyBlock = b;
    this.blocks++; this.bytes += this.readyLength;
    this.active ^= 1;
    this.pos = P.beginBlock(this.bufs[this.active], 0, this.sequence.next());
  }
  _appendScratch(end) {
    const len = end;
    if (this.pos + len > P.MESSAGE_MAX - P.MESSAGE_TRAILER_SIZE) this._close();
    const b = this.bufs[this.active];
    for (let i = 0; i < len; i++) b[this.pos++] = this.scratch[i];
  }
  _queue(oid, interval, count, add) {
    const a = this.qArgs;
    a[0] = oid; a[1] = interval; a[2] = count; a[3] = add;
    const end = this.qDef._encode(this.scratch, 0, a, 0);
    this._appendScratch(end);
    this.queueSteps++;
  }
  _direction(oid, dir) {
    const a = this.dArgs;
    a[0] = oid; a[1] = dir;
    this._appendScratch(this.dDef._encode(this.scratch, 0, a, 0));
    this.dirChanges++;
  }
  _reset(oid, clock) {
    const a = this.rArgs;
    a[0] = oid; a[1] = clock % 4294967296;
    this._appendScratch(this.rDef._encode(this.scratch, 0, a, 0));
  }

  // Returned value is a view reused cyclically.
  _take() {
    const b = this.readyBlock;
    this.readyBlock = null;
    return b.subarray(0, this.readyLength);
  }

  // N4c: plain method; generator callers yield the ready block (a generator per emit cost ~0.5 KB in XS).
  _emitNow(axis, trim) {
    const c = axis.comp;
    c.compress();
    if (trim && c.count === c.size) c.trim(Math.max(1, Math.floor(c.size / 2)));
    c.commit();
    this._queue(axis.oid, c.interval, c.count, c.add);
  }

  _prepare(a, index, m) {
    if (a.position === a.target) {
      a.nextTime = Infinity;
      return;
    }
    const threshold = (a.position + (a.dir > 0 ? 0.5 : -0.5)) * a.stepDist;
    let f = (threshold - a.start) / a.delta;
    if (f < 0) f = 0;
    else if (f > 1) f = 1;
    a.nextTime = this.startClock + (m.time + m.timeAt(f * m.d)) * this.clockFreq;
  }

  // N5: next step of a kinematic (cable) axis. The move is scanned in chunks of kinSegment mm;
  // inside a chunk the stepper position is taken as monotonic and the step crossing is solved
  // on the exact kinematics. The direction may change between chunks.
  _prepareKin(a, index, m) {
    for (;;) {
      const ct = roundSteps(a.kf1 / a.stepDist);
      if (ct !== a.position) {
        a.dir = ct > a.position ? 1 : -1;
        const threshold = (a.position + (a.dir > 0 ? 0.5 : -0.5)) * a.stepDist;
        // Illinois false position on the exact kinematics inside [ks0, ks1].
        let lo = a.ks0, hi = a.ks1, flo = a.kf0 - threshold, fhi = a.kf1 - threshold;
        let s = hi, side = 0;
        if (flo === 0) s = lo;
        else if ((flo < 0) !== (fhi < 0) && fhi !== 0) {
          const out = this.kinOut;
          for (let it = 0; it < 12; it++) {
            s = lo - flo * (hi - lo) / (fhi - flo);
            const px = m.sx + m.rx * s, py = m.sy + m.ry * s;
            const fs = (this.kinOne ? this.kin.stepperPosition(index, px, py) : this.kin.inverse(px, py, out)[index]) - threshold;
            if (fs === 0 || Math.abs(fs) < 1e-7 || hi - lo < 1e-9) break;
            if ((fs < 0) === (flo < 0)) { lo = s; flo = fs; if (side === -1) fhi *= 0.5; side = -1; }
            else { hi = s; fhi = fs; if (side === 1) flo *= 0.5; side = 1; }
          }
          a.ks0 = s; a.kf0 = threshold;
        }
        a.nextTime = this.startClock + (m.time + m.timeAt(s)) * this.clockFreq;
        return;
      }
      if (a.ks1 >= m.d) { a.nextTime = Infinity; return; }
      a.ks0 = a.ks1; a.kf0 = a.kf1;
      let s1 = a.ks0 + this.kinSegment;
      if (s1 > m.d - 1e-9) s1 = m.d;
      a.ks1 = s1;
      const px = s1 === m.d ? m.x : m.sx + m.rx * s1, py = s1 === m.d ? m.y : m.sy + m.ry * s1;
      a.kf1 = this.kinOne ? this.kin.stepperPosition(index, px, py) : this.kin.inverse(px, py, this.kinOut)[index];
    }
  }

  // N9: resumable, generator-free step loop for one planned move (a generator per move cost
  // ~0.5 KB in XS). Returns 0 when the move is done, 1 when a block is ready (take it, call
  // again), 2 when _stepSlow must run for axis gK at tick gT, dir gD (then call again).
  // Same operation order as the former _generate generator.
  _genRun(m) {
    const axes = this.axes, n = this.axisCount, kin = this.kin;
    for (;;) {
      const ph = this.gPhase;
      if (ph === 1) {
        let k = -1, best = Infinity;
        for (let i = 0; i < n; i++) {
          if (axes[i].nextTime < best) { best = axes[i].nextTime; k = i; }
        }
        if (k < 0) { this.gPhase = 7; continue; }
        const a = axes[k];
        if (this.onStep !== null) this.onStep(k, best, a.dir);
        let t = Math.round(best);
        if (t <= a.lastInput) t = a.lastInput + 1;
        a.lastInput = t;
        this.steps++;
        this.gK = k; this.gT = t; this.gD = a.dir > 0 ? 1 : 0;
        this.gPhase = a.comp.size === a.comp.capacity ? 3 : 4;
        continue;
      }
      const a = axes[this.gK], c = a.comp, t = this.gT, d = this.gD;
      if (ph === 3) {
        while (c.size > (c.capacity >> 1)) {
          this._emitNow(a, true);
          if (this.readyBlock !== null) return 1;
        }
        this.gPhase = 4;
      } else if (ph === 4) {
        if (c.dir === d && t - c.lastClock < 805306368) {
          // Appending is inlined for the common case.
          if (c.end === c.capacity) {
            const left = c.end - c.head;
            for (let j = 0; j < left; j++) c.times[j] = c.times[c.head + j];
            c.head = 0; c.end = left;
          }
          c.times[c.end++] = t;
          this.gPhase = 8;
        } else this.gPhase = c.dir !== d ? 5 : 6;
      } else if (ph === 5) {
        // Direction change inlined from _stepSlow (same order); _stepSlow keeps the long-gap cases.
        while (c.size) {
          this._emitNow(a, false);
          if (this.readyBlock !== null) return 1;
        }
        this._direction(a.oid, d);
        c.dir = d;
        this.gPhase = 6;
        if (this.readyBlock !== null) return 1;
      } else if (ph === 6) {
        this.gPhase = 8;
        if (t - c.lastClock >= 805306368) return 2;
        c.append(t);
      } else if (ph === 8) {
        a.position += a.dir;
        if (kin !== null && this.gK < 2) this._prepareKin(a, this.gK, m);
        else this._prepare(a, this.gK, m);
        this.gPhase = 1;
      } else if (ph === 7) {
        this.moveCount++;
        if (this.releaseTime > 0 && this.planner !== null &&
            m.time + m.duration - this.lastRelease >= this.releaseTime) {
          this.lastRelease = m.time + m.duration;
          this.gI = 0; this.gPhase = 9;
        } else { this.gPhase = 0; return 0; }
      } else if (ph === 9) {
        while (this.gI < n) {
          const b = axes[this.gI];
          while (b.comp.size) {
            this._emitNow(b, false);
            if (this.readyBlock !== null) return 1;
          }
          this.gI++;
        }
        this.gPhase = 0; return 0;
      } else {
        // ph === 0: start of a move.
        for (let i = 0; i < n; i++) {
          const b = axes[i];
          if (kin !== null && i < 2) {
            b.ks0 = 0; b.ks1 = 0;
            if (!m.kinematic || (m.x === m.sx && m.y === m.sy)) {
              b.kf0 = b.kf1 = b.position * b.stepDist; b.ks1 = m.d; b.nextTime = Infinity;
              continue;
            }
            kin.inverse(m.sx, m.sy, this.kinOut);
            b.kf0 = b.kf1 = this.kinOut[i];
            this._prepareKin(b, i, m);
            continue;
          }
          const st = i === 0 ? m.sx : i === 1 ? m.sy : i === 2 ? m.sz : m.se;
          const en = i === 0 ? m.x : i === 1 ? m.y : i === 2 ? m.z : m.e;
          b.start = st; b.delta = en - st;
          b.target = roundSteps(en / b.stepDist);
          if (b.delta === 0) b.target = b.position;
          b.dir = b.target >= b.position ? 1 : -1;
          this._prepare(b, i, m);
        }
        this.gPhase = 1;
      }
    }
  }

  // N15: one resumable engine shared by the public generators and the twin's
  // synchronous push path. With a sink, blocks go directly to the driver;
  // without a sink, true means the caller must yield the ready block.
  _deliver(sink) {
    if (sink === null) return true;
    const b = this.readyBlock;
    this.readyBlock = null;
    if (sink.tickFn !== null) sink._pace();
    sink.send(b, this, 0, this.readyLength);
    return false;
  }

  _slow(sink) {
    const a = this.axes[this.gK], c = a.comp, t = this.gT, d = this.gD;
    for (;;) {
      switch (this.sSlow) {
      case 2:
        if (t - c.lastClock >= 805306368) { this.sSlow = 3; continue; }
        this.sSlow = 0; c.append(t); return false;
      case 3: {
        while (c.size) {
          this._emitNow(a, false);
          if (this.readyBlock !== null && this._deliver(sink)) return true;
        }
        const gap = t - c.lastClock;
        if (gap > 4294967295) {
          // A single queue_step cannot span this idle period. The consumer must
          // drain earlier commands before delivering the reset block.
          this.sSlow = 4;
          this._close();
          if (this.readyBlock !== null && this._deliver(sink)) return true;
          continue;
        }
        this.sSlow = 0;
        if (gap >= 805306368) {
          this._queue(a.oid, gap, 1, 0);
          c.lastClock = t;
          if (this.readyBlock !== null && this._deliver(sink)) return true;
        } else c.append(t);
        return false;
      }
      case 4: {
        const reset = t - 1;
        this._reset(a.oid, reset);
        c.lastClock = reset;
        this._close();
        this.syncRequired = true;
        this.syncClock = reset;
        this.sSlow = 6;
        if (sink === null) {
          if (this.readyBlock === null) {
            this.syncRequired = false; this.syncClock = 0;
            this._take();
          }
          return true;
        }
        try { this._deliver(sink); }
        finally { this.syncRequired = false; this.syncClock = 0; }
        continue;
      }
      default:
        this.syncRequired = false; this.syncClock = 0;
        c.append(t);
        this.sSlow = 0;
        return false;
      }
    }
  }

  _drainShared(sink) {
    const p = this.planner;
    while (p.ready) {
      const gm = p.front();
      if (this.sSlow !== 0 && this._slow(sink)) return true;
      for (;;) {
        const r = this._genRun(gm);
        if (r === 0) break;
        if (r === 1) {
          if (this._deliver(sink)) return true;
        } else {
          this.sSlow = 2;
          if (this._slow(sink)) return true;
        }
      }
      p.pop();
    }
    return false;
  }

  _stream(inputs, sink) {
    for (;;) {
      switch (this.sPhase) {
      case 0:
        this.gI = 0;
        this.sPhase = 3;
        if (this.configure) {
          this._appendScratch(this.dict.encode(this.scratch, 0, "allocate_oids", this.axisCount));
          this.sPhase = 1;
        }
        continue;
      case 1:
        if (this.gI < this.axisCount) {
          const i = this.gI++;
          this._appendScratch(this.dict.encode(this.scratch, 0, "config_stepper", i, 2 * i + 1, 2 * i + 2, 0, 2));
          if (this.readyBlock !== null && this._deliver(sink)) return true;
        } else this.sPhase = 2;
        continue;
      case 2:
        this.gI = 0; this.sPhase = 3;
        this._appendScratch(this.dict.encode(this.scratch, 0, "finalize_config", 0));
        if (this.readyBlock !== null && this._deliver(sink)) return true;
        continue;
      case 3:
        if (this.gI < this.axisCount) {
          const i = this.gI++, a = this.axes[i];
          a.comp.lastClock = this.startClock;
          a.lastInput = this.startClock;
          this._reset(a.oid, this.startClock);
          if (this.readyBlock !== null && this._deliver(sink)) return true;
          continue;
        }
        {
          const it = inputs[Symbol.iterator]();
          iteratorObject(it, "Result of the Symbol.iterator method is not an object");
          this.sNext = it.next;
          this.sIt = it;
          this.sPhase = 5;
        }
        continue;
      case 5: {
        const it = this.sIt;
        let res;
        try {
          res = this.sNext.call(it);
          iteratorObject(res, "Iterator result is not an object");
          if (res.done) {
            this.sIt = null;
            this.sPhase = 10; this.sAfter = 8;
            this.planner.plan(false);
            continue;
          }
          this.sInput = res.value;
        } catch (e) {
          this.sIt = null;
          throw e;
        }
        const p = this.planner, input = this.sInput;
        if (input.kind === 0) {
          this.sPhase = 6;
          if (p.count === p.capacity) {
            this.sPhase = 10; this.sAfter = 6;
            p.plan(true);
          }
        } else {
          this.sPhase = 10; this.sAfter = 7;
          p.plan(false);
        }
        continue;
      }
      case 6: {
        const p = this.planner, input = this.sInput;
        if (this.bounded) this._checkBounds(p, input);
        p.add(input.x, input.y, input.z, input.e, input.speed);
        this.sPhase = 5;
        if (p.count === p.capacity) {
          this.sPhase = 10; this.sAfter = 5;
          p.plan(true);
        }
        continue;
      }
      case 7:
        this.sPhase = 5;
        if (this.sInput.kind === 1) this.planner.time += this.sInput.dwell;
        continue;
      case 10:
        if (this._drainShared(sink)) return true;
        if (this.sAfter === 7 || this.sAfter === 8) {
          this.sPhase = 11; this.gI = 0;
        } else this.sPhase = this.sAfter;
        continue;
      case 11:
        if (this.gI < this.axisCount) {
          const axis = this.axes[this.gI];
          while (axis.comp.size) {
            this._emitNow(axis, false);
            if (this.readyBlock !== null && this._deliver(sink)) return true;
          }
          this.gI++;
        } else this.sPhase = this.sAfter;
        continue;
      default:
        this.sPhase = 12;
        this._close();
        if (this.readyBlock !== null && this._deliver(sink)) return true;
        return false;
      }
    }
  }

  _startStream() {
    if (this.running || this.started) throw new Error("KlipperHost supports one stream; create a new host for another stream");
    this.started = true; this.running = true;
    this.sPhase = 0; this.sSlow = 0; this.sIt = null;
  }

  _endStream(owner, failed) {
    try {
      if (owner) {
        if (this.sSlow === 6) {
          this.syncRequired = false; this.syncClock = 0;
        }
        const it = this.sIt;
        this.sIt = null; this.sNext = null; this.sInput = null;
        if (it !== null) {
          closeIterator(it, failed);
        }
      }
    } finally {
      if (owner && this.gcodeCursor) this.gcodeCursor.clear();
      this.running = false;
    }
  }

  * _drive(inputs, rawGcode = false) {
    let owner = false, failed = false;
    try {
      try {
        this._startStream(); owner = true;
        // The final block returns true and must not resume into the final state.
        if (rawGcode) inputs = this._gcodeInputs(inputs);
        do {
          if (!this._stream(inputs, null)) break;
          yield this._take();
        } while (this.sPhase !== 12);
      } catch (e) {
        failed = true;
        throw e;
      }
    } finally {
      this._endStream(owner, failed);
    }
  }

  _pushDrive(inputs, sink) {
    let owner = false;
    try {
      this._startStream(); owner = true;
      this._stream(inputs, sink);
    } catch (e) {
      this._endStream(owner, true);
      throw e;
    }
    this._endStream(owner, false);
  }

  _checkBounds(p, q) {
    if ((q.x !== p.x && (q.x < this.bMinX || q.x > this.bMaxX)) ||
        (q.y !== p.y && (q.y < this.bMinY || q.y > this.bMaxY)) ||
        (q.z !== p.z && (q.z < this.bMinZ || q.z > this.bMaxZ)))
      throw new RangeError("Move out of range: " + q.x.toFixed(3) + " " + q.y.toFixed(3) + " " + q.z.toFixed(3) + " [" + q.e.toFixed(3) + "]");
  }

  _physicalInput(speed) {
    const q = this.input;
    q.kind = 0;
    q.x = this.x + this.ox; q.y = this.y + this.oy;
    q.z = this.z + this.oz; q.e = this.e + this.oe;
    q.speed = speed;
    return q;
  }

  // Absolute move objects {x, y, z, e, speed}, or arrays [x, y, z, e, speed].
  // Coordinates are mm; speed is mm/s. {dwell: seconds} inserts a dwell.
  moves(source) { return this._drive(this._moveInputs(source)); }
  * _moveInputs(source) {
    for (const m of source) {
      let speed = this.feed / 60;
      if (Array.isArray(m)) {
        if (m[0] != null) this.x = m[0];
        if (m[1] != null) this.y = m[1];
        if (m[2] != null) this.z = m[2];
        if (m[3] != null) this.e = m[3];
        if (m[4] != null) { speed = positive(m[4], "speed"); this.feed = speed * 60; }
      } else if (m.dwell !== undefined) {
        this.input.kind = 1;
        this.input.dwell = Math.max(0, positiveOrZero(m.dwell));
        yield this.input;
        continue;
      } else {
        if (m.x !== undefined) this.x = m.x;
        if (m.y !== undefined) this.y = m.y;
        if (m.z !== undefined) this.z = m.z;
        if (m.e !== undefined) this.e = m.e;
        if (m.speed !== undefined) { speed = positive(m.speed, "speed"); this.feed = speed * 60; }
      }
      yield this._physicalInput(speed);
    }
  }

  // G-code lines or chunks containing several newline-separated lines.
  gcode(source, parsed = false) { return this._drive(source, !parsed); }
  _gcodeInputs(source) {
    let c = this.gcodeCursor;
    if (c === null || c === undefined) c = this.gcodeCursor = new GcodeCursor(this);
    c.open(source);
    return c;
  }

  _setLogical(axis, value) {
    if (axis === 0) { this.ox += this.x - value; this.x = value; }
    else if (axis === 1) { this.oy += this.y - value; this.y = value; }
    else if (axis === 2) { this.oz += this.z - value; this.z = value; }
    else { this.oe += this.e - value; this.e = value; }
  }

  // Number(text.slice(a, b)) without allocating when the token has at most 15
  // significant digits and 22 fraction digits (exact mantissa / exact power of ten,
  // one correctly rounded division). NaN for "+", "-", "."; throws like before.
  _number(text, a, b) {
    if (b - a === 1) {
      const c = charCodeAt.call(text, a);
      if (c === 43 || c === 45 || c === 46) return NaN;
    }
    let i = a, neg = false;
    const s = charCodeAt.call(text, i);
    if (s === 43 || s === 45) { neg = s === 45; i++; }
    let m = 0, digits = 0, frac = 0, dot = false, ok = true, any = false;
    for (; i < b; i++) {
      const d = charCodeAt.call(text, i);
      if (d === 46) { if (dot) { ok = false; break; } dot = true; continue; }
      any = true;
      if (m === 0 && d === 48) { if (dot) frac++; continue; }
      m = m * 10 + d - 48; digits++;
      if (dot) frac++;
    }
    if (ok && any && digits <= 15 && frac <= 22) {
      let p = 1;
      for (let k = 0; k < frac; k++) p *= 10;
      const v = m / p;
      return neg ? -v : v;
    }
    const token = text.slice(a, b);
    if (token === "+" || token === "-" || token === ".") return NaN;
    const v = Number(token);
    if (!Number.isFinite(v)) throw new Error("Invalid G-code number: " + token);
    return v;
  }

  _parseLine(text, start, end) {
    let stop = end, star = -1;
    for (let i = start; i < end; i++) {
      const c = charCodeAt.call(text, i);
      if (c === 59) { stop = i; break; }
      if (c === 40) {
        // Parenthesized comment.
        let j = i + 1;
        while (j < end && charCodeAt.call(text, j) !== 41) j++;
        i = j;
      } else if (c === 42 && star < 0) star = i;
    }
    if (star >= 0) {
      let cs = 0;
      for (let i = start; i < star; i++) cs ^= charCodeAt.call(text, i) & 255;
      const expected = Number(text.slice(star + 1, stop).trim());
      if (cs !== expected) throw new Error("G-code checksum mismatch");
      stop = star;
    }
    this.wx = NaN; this.wy = NaN; this.wz = NaN; this.we = NaN;
    this.wf = NaN; this.wp = NaN; this.ws = NaN;
    let letter = 0, command = -1;
    let i = start;
    while (i < stop) {
      let c = charCodeAt.call(text, i++);
      if (c === 40) {
        while (i < stop && charCodeAt.call(text, i) !== 41) i++;
        i++; continue;
      }
      if (c >= 97 && c <= 122) c -= 32;
      if (c < 65 || c > 90) continue;
      while (i < stop && (charCodeAt.call(text, i) === 32 || charCodeAt.call(text, i) === 9)) i++;
      const ns = i;
      if (i < stop && (charCodeAt.call(text, i) === 43 || charCodeAt.call(text, i) === 45)) i++;
      while (i < stop) {
        const d = charCodeAt.call(text, i);
        if ((d >= 48 && d <= 57) || d === 46) i++;
        else break;
      }
      if (i === ns) continue;
      const v = this._number(text, ns, i);
      if (v !== v) continue; // lone sign or "."
      if (!letter) {
        if (c === 78) continue; // N line number
        letter = c; command = v;
        continue;
      }
      if (c === 88) this.wx = v;
      else if (c === 89) this.wy = v;
      else if (c === 90) this.wz = v;
      else if (c === 69) this.we = v;
      else if (c === 70) this.wf = v;
      else if (c === 80) this.wp = v;
      else if (c === 83) this.ws = v;
    }
    if (letter === 71) {
      if (command === 0 || command === 1) {
        if (this.wf > 0) this.feed = this.wf;
        const rel = !this.absXYZ;
        if (!Number.isNaN(this.wx)) this.x = rel ? this.x + this.wx : this.wx;
        if (!Number.isNaN(this.wy)) this.y = rel ? this.y + this.wy : this.wy;
        if (!Number.isNaN(this.wz)) this.z = rel ? this.z + this.wz : this.wz;
        if (!Number.isNaN(this.we)) this.e = this.absE ? this.we : this.e + this.we;
        this._physicalInput(this.feed / 60);
        return 1;
      }
      if (command === 90 || command === 91) this.absXYZ = command === 90;
      else if (command === 28 || command === 92) {
        // Simulated homing (G28) follows printer-sim.js: move to logical zero.
        const home = command === 28;
        const none = Number.isNaN(this.wx) && Number.isNaN(this.wy) && Number.isNaN(this.wz) &&
          (home || Number.isNaN(this.we));
        for (let j = 0; j < (home ? 3 : 4); j++) {
          const v = j === 0 ? this.wx : j === 1 ? this.wy : j === 2 ? this.wz : this.we;
          if (!none && Number.isNaN(v)) continue;
          if (!home) this._setLogical(j, none ? 0 : v);
          else if (j === 0) this.x = 0;
          else if (j === 1) this.y = 0;
          else this.z = 0;
        }
        if (home) { this._physicalInput(50); return 1; }
      } else if (command === 4) {
        const delay = (!Number.isNaN(this.wp) ? this.wp / 1000 : 0) +
          (!Number.isNaN(this.ws) ? this.ws : 0);
        this.input.kind = 1; this.input.dwell = Math.max(0, delay);
        return 1;
      }
    } else if (letter === 77) {
      if (command === 82) this.absE = true;
      else if (command === 83) this.absE = false;
      else if (command === 400) { this.input.kind = 2; return 1; }
    }
    return 0;
  }

  // Turtle arc stream [signed length, delta heading in radians, extra], as in Block.arcs().
  // extra may provide dz, absolute z, speed (mm/min, as in gcode.js), and de (filament delta).
  arcs(source, speed = 25, heading = 0) {
    return this._drive(this._arcInputs(source, speed, heading));
  }
  * _arcInputs(source, speed, heading) {
    positive(speed, "speed");
    const x0 = this.x, y0 = this.y;
    let hx = heading;
    // Track turtle coordinates independently to reproduce gcode.js stepPose().
    let px = x0, py = y0;
    for (const arc of source) {
      const s = arc[0], da = arc[1] || 0, extra = arc[2] || null;
      if (!Number.isFinite(s) || !Number.isFinite(da)) throw new RangeError("Invalid arc");
      const len = Math.abs(s);
      let n = 1;
      if (Math.abs(da) >= 1e-12 && len > 0) {
        n = Math.max(1, Math.ceil(len / this.segment - 1e-9), Math.ceil(Math.abs(da) / (Math.PI / 8)));
      }
      const ds = s / n, dda = da / n;
      const z0 = this.z;
      const e0 = this.e;
      const dz = extra && extra.dz != null ? extra.dz : 0;
      const de = extra && extra.de != null ? extra.de : 0;
      const v = extra && extra.speed != null ? extra.speed / 60 : speed;
      for (let i = 0; i < n; i++) {
        if (Math.abs(dda) < 1e-12) {
          px += ds * Math.cos(hx);
          py += ds * Math.sin(hx);
        } else {
          const half = dda / 2;
          const chord = ds * Math.sin(half) / half;
          const mid = hx + half;
          px += chord * Math.cos(mid);
          py += chord * Math.sin(mid);
          hx += dda;
        }
        this.x = px; this.y = py;
        const f = (i + 1) / n;
        this.z = extra && extra.z != null ? extra.z : z0 + dz * f;
        this.e = e0 + de * f;
        yield this._physicalInput(v);
      }
    }
  }
}

function positiveOrZero(v) {
  if (!Number.isFinite(v)) throw new RangeError("Invalid dwell");
  return v;
}

export function* klipperGcode(lines, options = null) {
  yield* new KlipperHost(options).gcode(lines);
}
