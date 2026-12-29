// Simulated Klipper MCU speaking the binary protocol, with a virtual clock.
// Twin state: twin.axes maps axis names to signed step positions; twin.positions is indexed by oid.
import * as P from "./klipper-proto.js";

export function createSimDictionary() {
  const commands = [
    "identify offset=%u count=%c",
    "get_config",
    "allocate_oids count=%c",
    "config_stepper oid=%c step_pin=%c dir_pin=%c invert_step=%c step_pulse_ticks=%u",
    "finalize_config crc=%u",
    "get_clock",
    "get_uptime",
    "queue_step oid=%c interval=%u count=%hu add=%hi",
    "set_next_step_dir oid=%c dir=%c",
    "reset_step_clock oid=%c clock=%u",
    "stepper_get_position oid=%c",
    "config_endstop oid=%c pin=%c pull_up=%c",
    "endstop_home oid=%c clock=%u sample_ticks=%u sample_count=%c rest_ticks=%u pin_value=%c trsync_oid=%c trigger_reason=%c",
    "endstop_query_state oid=%c",
    "config_trsync oid=%c",
    "trsync_start oid=%c report_clock=%u report_ticks=%u expire_reason=%c",
    "trsync_trigger oid=%c reason=%c",
    "trsync_set_timeout oid=%c clock=%u",
    "stepper_stop_on_trigger oid=%c trsync_oid=%c",
    "emergency_stop",
  ];
  const responses = [
    "identify_response offset=%u data=%.*s",
    "config is_config=%c crc=%u is_shutdown=%c move_count=%hu",
    "clock clock=%u",
    "uptime high=%u clock=%u",
    "stepper_position oid=%c pos=%i",
    "endstop_state oid=%c homing=%c next_clock=%u pin_value=%c",
    "trsync_state oid=%c can_trigger=%c trigger_reason=%c clock=%u",
    "sim_shutdown reason=%s",
  ];
  const d = {
    version: "cutter-es6-klipper-sim",
    commands: {}, responses: {}, output: {},
    config: { CLOCK_FREQ: 16000000, MCU: "sim" },
  };
  let next = 2;
  d.commands[commands[0]] = 1;
  d.responses[responses[0]] = 0;
  for (let i = 1; i < commands.length; i++) d.commands[commands[i]] = next++;
  for (let i = 1; i < responses.length; i++) d.responses[responses[i]] = next++;
  // Append thermal commands without changing the identifiers of existing messages.
  d.commands["config_digital_out oid=%c pin=%u value=%c default_value=%c max_duration=%u"] = 100;
  d.commands["set_digital_out_pwm_cycle oid=%c cycle_ticks=%u"] = 101;
  d.commands["queue_digital_out oid=%c clock=%u on_ticks=%u"] = 102;
  d.commands["update_digital_out oid=%c value=%c"] = 103;
  return d;
}

function fail(msg) { throw new Error(msg); }

function endMatches(e, position) {
  let hit = e.direction < 0 ? position <= e.threshold : position >= e.threshold;
  if (e.inverse) hit = !hit;
  return (hit ? 1 : 0) === e.pinValue;
}

class Move {
  constructor(count, interval, add, dir) { this.init(count, interval, add, dir); }
  init(count, interval, add, dir) {
    this.remaining = count; this.interval = interval; this.add = add; this.dir = dir;
    // Closed-form playback is exact for bounded integer moves without interval overflow.
    const span = (count - 1) * Math.abs(interval) + Math.abs(add) * (count - 1) * count / 2;
    this.batchSafe = Number.isSafeInteger(count) && Number.isSafeInteger(interval) &&
      Number.isSafeInteger(add) && interval >= 0 && span <= 562949953421312 &&
      (count === 1 || (interval + add > 0 && interval + (count - 1) * add > 0));
  }
}
class Stepper {
  constructor(oid, axis, stepPin, dirPin) {
    this.kind = "stepper"; this.oid = oid; this.axis = axis;
    this.stepPin = stepPin; this.dirPin = dirPin;
    this.position = 0; this.dir = 0; this.base = 0;
    // N4c: queue[head..end) is live; slots beyond end keep Move records for reuse
    // (XS reallocates an array on every push after length = 0).
    this.queue = []; this.head = 0; this.end = 0; this.nextTime = Infinity;
    this.needReset = false; this.trsync = -1;
  }
  clear() {
    this.head = 0; this.end = 0; this.nextTime = Infinity;
  }
  current() { return this.head < this.end ? this.queue[this.head] : null; }
}

class DigitalOut {
  constructor(oid, pin, value, defaultValue, maxDuration, clock) {
    this.kind = "digital_out"; this.oid = oid; this.pin = pin;
    this.defaultValue = defaultValue ? 1 : 0;
    this.maxDuration = maxDuration;
    this.cycle = 0; this.duty = value ? 1 : 0;
    this.times = new Float64Array(8); this.duties = new Float64Array(8);
    this.head = 0; this.count = 0;
    this.watchdog = Infinity; this.nextTime = Infinity;
    this.thermal = false;
    this.ambient = 25; this.gain = 300; this.tau = 60;
    this.temperature = 25; this.thermalClock = clock;
    this.updates = 0;
  }
}

function onBlock(buf, off, len, sim) { sim._block(buf, off, len); }
function onBad(sim) { sim.badBlocks++; sim._ack(); }

export class KlipperMcuSim {
  // options:
  //   clockFreq: ticks per second (default 16000000)
  //   initialClock: absolute starting clock
  //   moveCount: move queue capacity (default 1024)
  //   compressedDictionary: optional precompressed zlib bytes of createSimDictionary() JSON,
  //     served by identify for interoperability with a real Klipper host.
  // Without compressedDictionary, identify serves the uncompressed JSON dictionary.
  constructor(options = null) {
    const o = options || {};
    this.clockFreq = o.clockFreq || 16000000;
    const capacity = o.moveCount !== undefined ? o.moveCount : o.move_count !== undefined ? o.move_count : 1024;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 65535) throw new RangeError("Invalid move_count");
    this.moveCapacity = capacity;
    this.strictTiming = !!o.strictTiming;
    this.hasDigital = false;
    this.exactEndstops = !!o.exactEndstops;
    const d = createSimDictionary();
    d.config.CLOCK_FREQ = this.clockFreq;
    this.dict = new P.DataDictionary(d);
    this.compressed = !!o.compressedDictionary;
    this._identifyData = o.compressedDictionary
      ? new Uint8Array(o.compressedDictionary)
      : null;
    this._identifyFreq = this.compressed ? undefined : this.clockFreq;
    this.parser = new P.BlockParser();
    this.parser.onError = onBad;
    this.parser.errorContext = this;
    this.sequence = new P.McuSequence();
    this.tx = new Uint8Array(P.MESSAGE_MAX);
    this.values = new Array(this.dict.maxParams);
    // N11: pending MCU->host blocks, contiguous in outBuf; block i ends at outEnds[i].
    // Both grow by doubling and are reused (a slice per block cost ~100 B in XS).
    this.outBuf = new Uint8Array(256);
    this.outEnds = new Int32Array(8);
    this.outCount = 0;
    this.outputLength = 0;
    this.initialClock = o.initialClock || 0;
    this.reset();
  }

  // Serialize the construction-time dictionary only when identify data is needed.
  get identifyData() {
    if (this._identifyFreq !== undefined) {
      const d = createSimDictionary();
      d.config.CLOCK_FREQ = this._identifyFreq;
      this.identifyData = P.utf8Encode(JSON.stringify(d));
    }
    return this._identifyData;
  }
  set identifyData(v) {
    this._identifyData = v;
    this._identifyFreq = undefined;
  }

  // Power-on reset, including transport sequence and virtual clock.
  reset() {
    this.clock = this.initialClock;
    this.oids = null;
    this.finalized = false;
    this.configCrc = 0;
    this.shutdownReason = null;
    this.usedMoves = 0;
    this.unsafeMoves = 0;
    this.sharedAxes = false;
    this.hasDigital = false;
    this.badBlocks = 0;
    this.duplicateBlocks = 0;
    this.peakMoves = 0;
    this.timerDelay = 0;
    this.sequence.seq = 0;
    this.parser.reset();
    this.twin = { clock: this.clock, axes: Object.create(null), positions: [] };
  }

  _write(end) {
    const at = this.outputLength, need = at + end;
    if (need > this.outBuf.length) {
      let n = this.outBuf.length * 2;
      while (n < need) n *= 2;
      const b = new Uint8Array(n);
      b.set(this.outBuf.subarray(0, at));
      this.outBuf = b;
    }
    if (this.outCount === this.outEnds.length) {
      const e = new Int32Array(this.outEnds.length * 2);
      e.set(this.outEnds);
      this.outEnds = e;
    }
    const tx = this.tx, ob = this.outBuf;
    for (let i = 0; i < end; i++) ob[at + i] = tx[i];
    this.outEnds[this.outCount++] = need;
    this.outputLength = need;
  }
  clearOutput() { this.outCount = 0; this.outputLength = 0; }
  _ack() {
    this._write(P.encodeAck(this.tx, 0, this.sequence.seq));
  }
  // _send(name, ...positional values)
  _send(name) {
    let p = P.beginBlock(this.tx, 0, this.sequence.seq);
    p = this.dict.lookup(name)._encode(this.tx, p, arguments, 1);
    this._write(P.finishBlock(this.tx, 0, p));
  }
  // Collect bytes produced by asynchronous events (endstop triggers) or by receive().
  takeOutput() {
    const b = this.outBuf.slice(0, this.outputLength);
    this.clearOutput();
    return b;
  }

  // Feed host->MCU bytes. Returns all pending MCU->host bytes.
  receive(bytes, start = 0, end = bytes.length) {
    this.parser.push(bytes, start, end, onBlock, this);
    return this.takeOutput();
  }

  _block(buf, off, len) {
    if (!this.sequence.accept(buf, off)) { this.duplicateBlocks++; this._ack(); return; }
    let pos = off + P.MESSAGE_HEADER_SIZE;
    const end = off + len - P.MESSAGE_TRAILER_SIZE;
    while (pos < end) {
      let def;
      try {
        def = this.dict.decodeInto(buf, pos, this.values, end, true);
        if (def.kind !== "command") fail("Invalid command");
      } catch (e) {
        this.shutdown("Command parser error");
        break;
      }
      pos = this.dict.cursor.pos;
      if (this.shutdownReason !== null && def.name !== "identify" && def.name !== "get_config" &&
          def.name !== "get_clock" && def.name !== "get_uptime" && def.name !== "emergency_stop") {
        this._send("sim_shutdown", this.shutdownReason);
        continue;
      }
      try {
        for (let i = 0; i < def.params.length; i++) {
          const p = def.params[i], v = this.values[i];
          if (p.type === P.PT_BYTE && (v < 0 || v > 255)) fail("Byte parameter out of range");
          if (p.type === P.PT_UINT16 && (v < 0 || v > 65535)) fail("uint16 parameter out of range");
          if (p.type === P.PT_INT16 && (v < -32768 || v > 32767)) fail("int16 parameter out of range");
        }
        this._command(def.name, this.values);
      } catch (e) {
        this.shutdown(e && e.message ? e.message : String(e));
      }
    }
    this._ack();
  }

  _obj(oid, kind) {
    const o = this.oids && oid < this.oids.length ? this.oids[oid] : null;
    if (!o || o.kind !== kind) fail("Invalid oid type");
    return o;
  }
  _alloc(oid, obj) {
    if (!this.oids || oid >= this.oids.length || this.oids[oid] || this.finalized) fail("Can't assign oid");
    this.oids[oid] = obj;
    return obj;
  }
  // Convert a 32-bit MCU clock to the nearest absolute virtual time.
  _absolute(c) {
    const low = this.clock % 4294967296;
    let delta = c - low;
    if (delta < -2147483648) delta += 4294967296;
    else if (delta >= 2147483648) delta -= 4294967296;
    return this.clock + delta;
  }
  clock32() { return this.clock % 4294967296; }

  _command(name, a) {
    switch (name) {
      case "identify": {
        const off = a[0];
        let n = a[1];
        if (n > 48) n = 48;
        const start = Math.min(off, this.identifyData.length);
        const end = Math.min(start + n, this.identifyData.length);
        this._send("identify_response", off, this.identifyData.subarray(start, end));
        break;
      }
      case "get_config":
        this._send("config", this.finalized ? 1 : 0, this.configCrc,
          this.shutdownReason !== null ? 1 : 0, this.finalized ? this.moveCapacity : 0);
        break;
      case "allocate_oids":
        if (this.oids) fail("oids already allocated");
        this.oids = new Array(a[0]).fill(null);
        this.twin.positions = new Array(a[0]).fill(null);
        break;
      case "config_stepper": {
        let axis = "axis" + a[0];
        let count = 0;
        if (this.oids) for (let i = 0; i < this.oids.length; i++)
          if (this.oids[i] && this.oids[i].kind === "stepper") count++;
        if (count === 0) axis = "x";
        else if (count === 1) axis = "y";
        else if (count === 2) axis = "z";
        else if (count === 3) axis = "e";
        const s = this._alloc(a[0], new Stepper(a[0], axis, a[1], a[2]));
        this._setPosition(s, 0);
        break;
      }
      case "finalize_config":
        if (this.finalized) fail("Config already finalized");
        this.finalized = true;
        this.configCrc = a[0];
        break;
      case "get_clock":
        this._send("clock", this.clock32());
        break;
      case "get_uptime":
        this._send("uptime", Math.floor(this.clock / 4294967296), this.clock32());
        break;
      case "queue_step": {
        const s = this._obj(a[0], "stepper");
        if (!this.finalized) fail("Move queue overflow");
        if (a[2] === 0) fail("Invalid count parameter");
        if (s.needReset) break;
        if (this.usedMoves >= this.moveCapacity) fail("Move queue overflow");
        if (this.strictTiming) {
          if (a[1] === 0) fail("Stepper interval overflow");
          if (!s.current() && s.base + a[1] <= this.clock) fail("Timer too close");
        }
        if (s.end === s.queue.length) {
          // N12: reuse Move records in the consumed prefix; N16: share queue arrays across steppers.
          if (s.head >= 4) this._compactMoves(s);
          else if (!this._swapLargerQueue(s)) s.queue.push(new Move(1, 0, 0, 1));
        }
        const m = s.queue[s.end++];
        m.init(a[2], a[1], a[3], s.dir ? 1 : -1);
        if (!m.batchSafe) this.unsafeMoves++;
        this.usedMoves++;
        if (this.usedMoves > this.peakMoves) this.peakMoves = this.usedMoves;
        if (s.end - s.head === 1) s.nextTime = s.base + m.interval;
        break;
      }
      case "set_next_step_dir":
        this._obj(a[0], "stepper").dir = a[1] ? 1 : 0;
        break;
      case "reset_step_clock": {
        const s = this._obj(a[0], "stepper");
        if (s.current()) fail("Can't reset time when stepper active");
        s.base = this._absolute(a[1]);
        s.needReset = false;
        break;
      }
      case "stepper_get_position":
        this._send("stepper_position", a[0], this._obj(a[0], "stepper").position);
        break;
      case "config_endstop":
        this._alloc(a[0], {
          kind: "endstop", oid: a[0], pin: a[1], pullUp: a[2],
          homing: false, nextTime: Infinity, sampleTicks: 0, restTicks: 0,
          sampleCount: 0, remaining: 0, phase: 0, pinValue: 1, trsync: -1, reason: 0,
          manual: 0, stepper: -1, threshold: 0, direction: -1, inverse: false, activeFrom: 0,
        });
        break;
      case "endstop_home": {
        const e = this._obj(a[0], "endstop");
        e.homing = false; e.nextTime = Infinity;
        if (a[3] === 0) break;
        this._obj(a[6], "trsync");
        e.homing = true;
        e.nextTime = this._absolute(a[1]);
        if (this.strictTiming && e.nextTime < this.clock) {
          e.homing = false; e.nextTime = Infinity;
          fail("Timer too close");
        }
        e.sampleTicks = a[2]; e.sampleCount = a[3]; e.restTicks = a[4];
        e.pinValue = a[5] ? 1 : 0; e.trsync = a[6]; e.reason = a[7];
        e.remaining = a[3]; e.phase = 0; e.activeFrom = e.nextTime;
        if (e.restTicks === 0 || (e.sampleCount > 1 && e.sampleTicks === 0)) {
          e.homing = false; e.nextTime = Infinity;
          fail("Invalid endstop sampling interval");
        }
        break;
      }
      case "endstop_query_state": {
        const e = this._obj(a[0], "endstop");
        const next = e.homing ? ((e.phase ? e.restAt : e.nextTime) % 4294967296) : 0;
        this._send("endstop_state", a[0], e.homing ? 1 : 0, next, this.endstopPin(a[0]));
        break;
      }
      case "config_trsync":
        this._alloc(a[0], { kind: "trsync", oid: a[0], armed: false, reason: 0,
          steppers: [], expire: Infinity, expireReason: 0 });
        break;
      case "trsync_start": {
        const t = this._obj(a[0], "trsync");
        this._detach(t);
        t.armed = true; t.reason = 0; t.expire = Infinity; t.expireReason = a[3];
        break;
      }
      case "trsync_trigger": {
        const t = this._obj(a[0], "trsync");
        this._trigger(t, a[1], false);
        t.armed = false; t.expire = Infinity;
        this._send("trsync_state", t.oid, 0, t.reason, 0);
        break;
      }
      case "trsync_set_timeout": {
        const t = this._obj(a[0], "trsync");
        if (t.armed) t.expire = this._absolute(a[1]);
        break;
      }
      case "stepper_stop_on_trigger": {
        const s = this._obj(a[0], "stepper");
        const t = this._obj(a[1], "trsync");
        if (s.trsync >= 0) fail("Can't add signal that is already active");
        s.trsync = t.oid;
        t.steppers.push(s);
        break;
      }
      case "config_digital_out":
        this._alloc(a[0], new DigitalOut(a[0], a[1], a[2], a[3], a[4], this.clock));
        this.hasDigital = true;
        break;
      case "set_digital_out_pwm_cycle": {
        const d = this._obj(a[0], "digital_out");
        if (d.count) fail("Can not set soft pwm cycle ticks while updates pending");
        if (!a[1]) fail("Invalid PWM cycle");
        d.cycle = a[1];
        break;
      }
      case "queue_digital_out": {
        const d = this._obj(a[0], "digital_out");
        if (!this.finalized) fail("Move queue overflow");
        if (!d.cycle || a[2] > d.cycle) fail("Invalid PWM duty");
        const time = this._absolute(a[1]);
        if (this.strictTiming && time < this.clock) fail("Timer too close");
        if (d.count === d.times.length) fail("Move queue overflow");
        if (d.count) {
          const last = (d.head + d.count - 1) % d.times.length;
          if (time <= d.times[last]) fail("Digital out updates out of order");
        }
        const k = (d.head + d.count) % d.times.length;
        d.times[k] = time; d.duties[k] = a[2] / d.cycle;
        d.count++;
        d.nextTime = Math.min(d.watchdog, d.times[d.head]);
        break;
      }
      case "update_digital_out": {
        const d = this._obj(a[0], "digital_out");
        if (d.count) fail("update_digital_out not valid with active queue");
        this._setDigital(d, a[1] ? 1 : 0);
        break;
      }
      case "emergency_stop":
        this.shutdown("Command request");
        break;
      default:
        fail("Invalid command");
    }
  }

  _detach(t) {
    for (let i = 0; i < t.steppers.length; i++) t.steppers[i].trsync = -1;
    t.steppers.length = 0;
  }
  _stop(s) {
    this.usedMoves -= s.end - s.head;
    if (this.unsafeMoves) {
      for (let i = s.head; i < s.end; i++)
        if (!s.queue[i].batchSafe) this.unsafeMoves--;
    }
    s.clear();
    s.needReset = true;
    s.dir = 0;
  }
  _trigger(t, reason, report = true) {
    if (!t.armed) return;
    t.armed = false;
    t.reason = reason;
    t.expire = Infinity;
    for (let i = 0; i < t.steppers.length; i++) this._stop(t.steppers[i]);
    this._detach(t);
    if (report) this._send("trsync_state", t.oid, 0, reason, this.clock32());
  }

  shutdown(reason) {
    if (this.shutdownReason === null) this.shutdownReason = reason;
    if (this.oids) {
      for (let i = 0; i < this.oids.length; i++) {
        const o = this.oids[i];
        if (!o) continue;
        if (o.kind === "stepper") this._stop(o);
        else if (o.kind === "endstop") { o.homing = false; o.nextTime = Infinity; }
          else if (o.kind === "trsync") { o.armed = false; o.expire = Infinity; this._detach(o); }
          else if (o.kind === "digital_out") {
            this._thermal(o);
            o.duty = o.defaultValue;
            o.count = 0; o.head = 0; o.nextTime = Infinity; o.watchdog = Infinity;
          }
      }
    }
    this._send("sim_shutdown", this.shutdownReason);
  }

  _setPosition(s, position) {
    s.position = position;
    this.twin.positions[s.oid] = position;
    this.twin.axes[s.axis] = position;
  }
  setAxis(oid, axis) {
    const s = this._obj(oid, "stepper");
    delete this.twin.axes[s.axis];
    s.axis = axis;
    this.sharedAxes = false;
    for (let i = 0; i < this.oids.length; i++) {
      const a = this.oids[i];
      if (!a || a.kind !== "stepper") continue;
      for (let j = 0; j < i; j++) {
        const b = this.oids[j];
        if (b && b.kind === "stepper" && b.axis === a.axis) this.sharedAxes = true;
      }
    }
    this._setPosition(s, s.position);
  }
  position(oid) { return this._obj(oid, "stepper").position; }

  // Manually drive an endstop pin (removes any positional link).
  setEndstop(oid, value) {
    const e = this._obj(oid, "endstop");
    e.stepper = -1;
    e.manual = value ? 1 : 0;
  }
  // Virtual physical switch: high when stepper position <= threshold (direction < 0)
  // or >= threshold (direction > 0). activeLow inverts the electrical pin value.
  linkEndstop(oid, stepperOid, threshold, direction = -1, activeLow = false) {
    const e = this._obj(oid, "endstop");
    this._obj(stepperOid, "stepper");
    e.stepper = stepperOid;
    e.threshold = threshold;
    e.direction = direction < 0 ? -1 : 1;
    e.inverse = !!activeLow;
  }
  endstopPin(oid) {
    const e = this._obj(oid, "endstop");
    if (e.stepper < 0) return e.manual;
    const p = this.oids[e.stepper].position;
    let hit = e.direction < 0 ? p <= e.threshold : p >= e.threshold;
    if (e.inverse) hit = !hit;
    return hit ? 1 : 0;
  }

  _thermal(d) {
    if (!d.thermal) return;
    const dt = (this.clock - d.thermalClock) / this.clockFreq;
    if (dt > 0) {
      const equilibrium = d.ambient + d.gain * d.duty;
      d.temperature = equilibrium + (d.temperature - equilibrium) * Math.exp(-dt / d.tau);
    }
    d.thermalClock = this.clock;
  }
  attachHeater(oid, ambient = 25, gain = 300, tau = 60, initial = ambient) {
    const d = this._obj(oid, "digital_out");
    if (!Number.isFinite(ambient) || !(gain > 0) || !(tau > 0) || !Number.isFinite(initial))
      throw new RangeError("Invalid thermal model");
    d.thermal = true; d.ambient = ambient; d.gain = gain; d.tau = tau;
    d.temperature = initial; d.thermalClock = this.clock;
  }
  temperature(oid) {
    const d = this._obj(oid, "digital_out");
    this._thermal(d);
    return d.temperature;
  }
  _setDigital(d, duty) {
    this._thermal(d);
    d.duty = duty;
    d.updates++;
    d.watchdog = d.maxDuration > 0 && duty !== d.defaultValue ?
      this.clock + d.maxDuration : Infinity;
    d.nextTime = Math.min(d.watchdog, d.count ? d.times[d.head] : Infinity);
  }
  _digitalEvent(d) {
    if (d.watchdog <= this.clock) {
      this._setDigital(d, d.defaultValue);
      return;
    }
    const duty = d.duties[d.head];
    d.head = (d.head + 1) % d.times.length;
    d.count--;
    this._setDigital(d, duty);
  }

  advanceSeconds(seconds) { return this.advance(Math.round(seconds * this.clockFreq)); }
  advance(ticks) {
    if (!Number.isInteger(ticks) || ticks < 0) throw new RangeError("advance requires non-negative integer ticks");
    this.advanceTo(this.clock + ticks);
  }

  // Inject a delay into the next scheduled MCU timer event.
  injectTimerDelay(ticks) {
    if (!Number.isFinite(ticks) || ticks < 0) throw new RangeError("Invalid timer delay");
    this.timerDelay = ticks;
  }

  // Execute all stepper, endstop and trigger events up to and including target.
  // Simultaneous events: stepper steps first, then endstop samples, then trigger timeouts.
  advanceTo(target) {
    if (!Number.isFinite(target) || target < this.clock) throw new RangeError("Virtual clock cannot go backwards");
    const oids = this.oids;
    if (oids && this.shutdownReason === null) {
      for (;;) {
        let best = Infinity, chosen = null;
        // Select earliest stepper event.
        for (let i = 0; i < oids.length; i++) {
          const o = oids[i];
          if (o && o.kind === "stepper" && o.nextTime < best) { best = o.nextTime; chosen = o; }
        }
        let endstopTime = Infinity, endstop = null;
        for (let i = 0; i < oids.length; i++) {
          const o = oids[i];
          if (!o) continue;
          if (o.kind === "endstop" && o.homing && o.nextTime < endstopTime) { endstopTime = o.nextTime; endstop = o; }
          else if (o.kind === "trsync" && o.armed && o.expire < endstopTime) { endstopTime = o.expire; endstop = o; }
        }
        if (this.hasDigital) {
          for (let i = 0; i < oids.length; i++) {
            const o = oids[i];
            if (o && o.kind === "digital_out" && o.nextTime < endstopTime) {
              endstopTime = o.nextTime; endstop = o;
            }
          }
        }
        if (endstop && endstopTime < best) { best = endstopTime; chosen = endstop; }
        if (!chosen || best > target) break;
        if (chosen.kind === "stepper" && this.unsafeMoves === 0 && !this.sharedAxes &&
            !(this.strictTiming && this.timerDelay > 0)) {
          let window = target;
          if (endstop && endstopTime < window) window = endstopTime;
          let batch = best >= -562949953421312 && window <= 562949953421312 &&
            this.clock >= -562949953421312;
          if (batch && this.exactEndstops) {
            for (let i = 0; i < oids.length; i++) {
              const e = oids[i];
              if (e && e.kind === "endstop" && e.homing && e.sampleCount === 1 &&
                  e.nextTime !== Infinity) {
                // All ordinary stepper clocks are integral. A step at activeFrom
                // can trigger the physical switch before the scheduled sample.
                const before = Math.ceil(e.activeFrom) - 1;
                if (before < window) window = before;
                if (best > window) { batch = false; break; }
              }
            }
          }
          if (batch && this.strictTiming) {
            for (let i = 0; i < oids.length; i++) {
              const o = oids[i];
              if (o && o.kind === "stepper" && o.nextTime <= window && o.nextTime < this.clock) {
                batch = false; break;
              }
            }
          }
          if (batch) {
            this._advanceSteppers(window);
            continue;
          }
        }
        if (this.exactEndstops && (chosen.kind === "stepper" || chosen.kind === "endstop") &&
            this.unsafeMoves === 0 && !this.sharedAxes &&
            !(this.strictTiming && this.timerDelay > 0) &&
            this._advanceHoming(target)) continue;
        if (this.strictTiming) {
          let late = this.clock - best;
          if (this.timerDelay > 0) {
            late = Math.max(0, late) + this.timerDelay;
            this.timerDelay = 0;
          }
          if (late > this.clockFreq * 0.001) {
            if (best + late > this.clock) this.clock = best + late;
            this.twin.clock = this.clock;
            this.shutdown("Rescheduled timer in the past");
            break;
          }
        }
        if (best > this.clock) this.clock = best;
        this.twin.clock = this.clock;
        if (chosen.kind === "stepper") this._step(chosen);
        else if (chosen.kind === "endstop") this._sample(chosen);
        else if (chosen.kind === "digital_out") this._digitalEvent(chosen);
        else this._trigger(chosen, chosen.expireReason);
      }
    }
    if (target > this.clock) this.clock = target;
    this.twin.clock = this.clock;
  }

  _step(s) {
    const m = s.queue[s.head];
    s.base = s.nextTime;
    this._setPosition(s, s.position + m.dir);
    if (this.exactEndstops) this._exactEndstop(s);
    if (this.exactEndstops && s.needReset) return;
    m.remaining--;
    if (m.remaining > 0) {
      m.interval += m.add;
      if (m.interval <= 0) {
        this.shutdown("Stepper interval overflow");
        return;
      }
      s.nextTime = s.base + m.interval;
      return;
    }
    this._finishMove(s);
  }

  // Compact the consumed prefix, swapping so every Move record stays in the array.
  _compactMoves(s) {
    const q = s.queue;
    let j = 0;
    for (let i = s.head; i < s.end; i++) { const t = q[j]; q[j++] = q[i]; q[i] = t; }
    s.end = j;
    s.head = 0;
  }
  // N16: exchange storage with another stepper without allocating. Both steppers
  // retain their live moves in order; the receiver gets the larger queue.
  _swapLargerQueue(s) {
    const q = s.queue, len = q.length, oids = this.oids;
    let donor = null;
    for (let i = 0; i < oids.length; i++) {
      const d = oids[i];
      if (d !== null && d !== s && d.kind === "stepper" &&
          d.queue.length > len && d.end - d.head <= len) {
        donor = d;
        break;
      }
    }
    if (donor === null) return false;
    if (s.head > 0) this._compactMoves(s);
    if (donor.head > 0) this._compactMoves(donor);
    const dq = donor.queue;
    for (let i = 0; i < len; i++) {
      const m = q[i]; q[i] = dq[i]; dq[i] = m;
    }
    s.queue = dq; donor.queue = q;
    return true;
  }
  _finishMove(s) {
    if (!s.queue[s.head].batchSafe) this.unsafeMoves--;
    s.head++;
    this.usedMoves--;
    if (s.head === s.end) {
      s.head = 0; s.end = 0; s.nextTime = Infinity;
    } else {
      const n = s.queue[s.head];
      s.nextTime = s.base + n.interval;
      if (s.head >= 64 && s.head * 2 >= s.end) {
        this._compactMoves(s);
      }
    }
  }

  // Steppers are independent until the next endstop, trigger or digital event.
  // Advance each axis through this window, collapsing complete compressed moves.
  _advanceSteppers(window) {
    const oids = this.oids;
    let clock = this.clock;
    for (let i = 0; i < oids.length; i++) {
      const s = oids[i];
      if (!s || s.kind !== "stepper" || s.nextTime > window) continue;
      let position = s.position;
      while (s.nextTime <= window) {
        const m = s.queue[s.head];
        let k = m.remaining;
        const interval = m.interval, add = m.add;
        let last = s.nextTime + (k - 1) * interval + add * (k - 1) * k / 2;
        if (last > window) {
          if (add === 0 && interval > 0) {
            k = Math.floor((window - s.nextTime) / interval) + 1;
            if (k >= m.remaining) k = m.remaining - 1;
            if (k < 1) k = 1;
            while (k > 1 && s.nextTime + (k - 1) * interval > window) k--;
            while (k + 1 < m.remaining && s.nextTime + k * interval <= window) k++;
          } else {
            // Execute a partial accelerating move step by step, without rescanning oids.
            k = 0;
            let t = s.nextTime, v = interval;
            while (t <= window && k < m.remaining) {
              last = t;
              k++;
              v += add;
              t += v;
            }
          }
          last = s.nextTime + (k - 1) * interval + add * (k - 1) * k / 2;
        }
        position += m.dir * k;
        s.base = last;
        if (last > clock) clock = last;
        if (k < m.remaining) {
          m.remaining -= k;
          m.interval = interval + add * k;
          s.nextTime = last + m.interval;
          break;
        }
        this._finishMove(s);
      }
      this._setPosition(s, position);
    }
    this.clock = clock;
    this.twin.clock = clock;
  }

  // Fast-forward single-axis probing while every endstop remains unmatched.
  // Leave the first potentially matching step to the ordinary event loop.
  _advanceHoming(target) {
    const oids = this.oids;
    let s = null, window = target;
    for (let i = 0; i < oids.length; i++) {
      const o = oids[i];
      if (!o) continue;
      if (o.kind === "stepper" && o.nextTime <= target) {
        if (s !== null) return false;
        s = o;
      } else if (o.kind === "trsync" && o.armed && o.expire <= window) {
        window = Math.ceil(o.expire) - 1;
      } else if (o.kind === "digital_out" && o.nextTime <= window) {
        window = Math.ceil(o.nextTime) - 1;
      }
    }
    if (s === null || s.nextTime > window) return false;
    if (!(s.nextTime >= -562949953421312 && window <= 562949953421312 &&
          this.clock >= -562949953421312)) return false;
    if (this.strictTiming && s.nextTime < this.clock) return false;
    const m = s.queue[s.head];
    const interval = m.interval, add = m.add, start = s.nextTime;
    let k = m.remaining;
    let last = start + (k - 1) * interval + add * (k - 1) * k / 2;
    if (last > window) {
      if (add === 0 && interval > 0) {
        k = Math.floor((window - start) / interval) + 1;
        if (k >= m.remaining) k = m.remaining - 1;
        if (k < 1) return false;
        while (k > 0 && start + (k - 1) * interval > window) k--;
      } else {
        let lo = 1, hi = m.remaining - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (start + (mid - 1) * interval + add * (mid - 1) * mid / 2 <= window) lo = mid;
          else hi = mid - 1;
        }
        k = lo;
      }
    }
    if (k < 2) return false;
    const position = s.position, dir = m.dir;
    for (let i = 0; i < oids.length; i++) {
      const e = oids[i];
      if (!e || e.kind !== "endstop" || !e.homing) continue;
      if (e.sampleCount !== 1 || e.phase !== 0 || !(e.restTicks > 0) ||
          !Number.isSafeInteger(e.restTicks) || !Number.isSafeInteger(e.nextTime)) return false;
      if (this.strictTiming && e.nextTime < this.clock) return false;
      if (e.stepper !== s.oid) {
        if (this.endstopPin(e.oid) === e.pinValue) return false;
        continue;
      }
      if (endMatches(e, position) || endMatches(e, position + dir)) return false;
      if (endMatches(e, position + dir * k)) {
        // A threshold switch changes state at most once during a unidirectional move.
        let lo = 1, hi = k;
        while (hi - lo > 1) {
          const mid = Math.floor((lo + hi) / 2);
          if (endMatches(e, position + dir * mid)) hi = mid;
          else lo = mid;
        }
        k = lo;
      }
      if (k < 2) return false;
    }
    last = start + (k - 1) * interval + add * (k - 1) * k / 2;
    // Preflight sampling arithmetic before changing any state.
    for (let i = 0; i < oids.length; i++) {
      const e = oids[i];
      if (e && e.kind === "endstop" && e.homing && e.nextTime <= last) {
        const n = Math.floor((last - e.nextTime) / e.restTicks) + 1;
        if (e.nextTime < -562949953421312 ||
            Math.abs(e.nextTime + n * e.restTicks) > 562949953421312 ||
            (n + 1) * e.restTicks > 562949953421312) return false;
      }
    }

    this._setPosition(s, position + dir * k);
    s.base = last;
    if (k < m.remaining) {
      m.remaining -= k;
      m.interval = interval + add * k;
      s.nextTime = last + m.interval;
    } else this._finishMove(s);

    for (let i = 0; i < oids.length; i++) {
      const e = oids[i];
      if (e && e.kind === "endstop" && e.homing && e.nextTime <= last) {
        let n = Math.floor((last - e.nextTime) / e.restTicks) + 1;
        while (n > 0 && e.nextTime + (n - 1) * e.restTicks > last) n--;
        while (e.nextTime + n * e.restTicks <= last) n++;
        const next = e.nextTime + n * e.restTicks;
        e.restAt = next;
        e.nextTime = next;
        e.phase = 0;
        e.remaining = e.sampleCount;
      }
    }
    if (last > this.clock) this.clock = last;
    this.twin.clock = this.clock;
    return true;
  }

  // Optional exact detection of a linked physical switch on the triggering step.
  _exactEndstop(s) {
    for (let i = 0; i < this.oids.length; i++) {
      const e = this.oids[i];
      if (e && e.kind === "endstop" && e.homing && e.stepper === s.oid &&
          e.sampleCount === 1 && e.nextTime !== Infinity && this.clock >= e.activeFrom &&
          this.endstopPin(e.oid) === e.pinValue) {
        e.homing = false; e.nextTime = Infinity;
        this._trigger(this.oids[e.trsync], e.reason);
      }
    }
  }

  _sample(e) {
    const now = e.nextTime;
    const match = this.endstopPin(e.oid) === e.pinValue;
    if (e.phase === 0) {
      e.restAt = now + e.restTicks;
      e.remaining = e.sampleCount;
    }
    if (!match) {
      e.phase = 0;
      e.remaining = e.sampleCount;
      e.nextTime = e.restAt;
      return;
    }
    e.remaining--;
    if (e.remaining === 0) {
      e.homing = false;
      e.nextTime = Infinity;
      this._trigger(this.oids[e.trsync], e.reason);
      return;
    }
    e.phase = 1;
    e.nextTime = now + e.sampleTicks;
  }
}
