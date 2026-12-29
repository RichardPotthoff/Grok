// K5a: deterministic virtual serial link and Klipper-style MCU move-queue driver.
import * as P from "./klipper-proto.js";

const MAX_PENDING = 12;
const WIRE_CAPACITY = 64;

class Packet {
  constructor(wire = false, pool = null) {
    this.data = pool ? pool.take() : new Uint8Array(P.MESSAGE_MAX + 1);
    this.len = 0; this.time = 0;
    if (wire) this.generation = 0; else this.retransmitted = false;
  }
}
// N4b/N21: packets are allocated on demand (start WIRE_INITIAL, add one up to WIRE_CAPACITY), so the
// queue costs what the link actually needs (peak 9-23 packets in the test suites) instead of 64 each.
const WIRE_INITIAL = 2;
class PacketPool {
  constructor(count) {
    this.size = count;
    this.index = count;
  }
  take() {
    if (this.index === this.size) {
      if (this.buffer) this.size = 4;
      this.index = 0;
      this.buffer = new ArrayBuffer(this.size * (P.MESSAGE_MAX + 1));
    }
    const width = P.MESSAGE_MAX + 1;
    return new Uint8Array(this.buffer, this.index++ * width, width);
  }
}
// Rotate the full ring in place so the new packet follows its logical end.
function rotatePackets(q, h) {
  if (h === 0) return;
  let n = q.length;
  // Three in-place reversals: [0,h), [h,n), [0,n).
  let a = 0, b = h - 1;
  for (let k = 0; k < 3; k++) {
    while (a < b) { const t = q[a]; q[a++] = q[b]; q[b--] = t; }
    a = k === 0 ? h : 0;
    b = n - 1;
  }
}
class WireQueue {
  constructor(pool = null) {
    this.pool = pool;
    this.items = new Array(WIRE_INITIAL);
    for (let i = 0; i < WIRE_INITIAL; i++) this.items[i] = new Packet(true, pool);
    this.head = 0; this.count = 0; this.last = 0;
  }
  _grow() {
    const q = this.items;
    rotatePackets(q, this.head);
    this.head = 0;
    q.push(new Packet(true, this.pool));
  }
  push(time) {
    if (this.count === WIRE_CAPACITY) throw new Error("Virtual serial queue full");
    if (this.count === this.items.length) this._grow();
    const k = (this.head + this.count) % this.items.length;
    const p = this.items[k];
    if (time < this.last) time = this.last;
    p.time = time; this.last = time;
    this.count++;
    return p;
  }
  front() { return this.count ? this.items[this.head] : null; }
  pop() { this.head = (this.head + 1) % this.items.length; this.count--; }
}
class Fault {
  constructor() { this.index = -1; this.kind = ""; this.count = 0; this.used = false; }
}
class Scheduled {
  constructor() { this.type = 0; this.oid = 0; this.first = 0; this.end = 0; }
}
class AxisClock {
  constructor(clock) { this.clock = clock; }
}
function onResponse(buf, off, len, driver) { driver._response(buf, off, len); }
function faultCode(kind) {
  if (kind === "drop") return 1;
  if (kind === "corrupt") return 2;
  if (kind === "truncate") return 3;
  if (kind === "duplicate") return 4;
  throw new RangeError("Unknown serial fault: " + kind);
}

export class KlipperDriver {
  // options: receiveWindow (bytes), baud, latency (seconds each way),
  // maxRetries, moveCount, bufferTime (seconds), strictTiming (default true).
  constructor(sim, options = null) {
    const o = options || {};
    this.sim = sim;
    this.dict = sim.dict;
    this.freq = sim.clockFreq;
    if (o.strictTiming !== false) sim.strictTiming = true;
    this.receiveWindow = o.receiveWindow !== undefined ? o.receiveWindow :
      o.receive_window !== undefined ? o.receive_window : this.dict.constant("RECEIVE_WINDOW", 192);
    if (!Number.isInteger(this.receiveWindow) || this.receiveWindow < P.MESSAGE_MAX)
      throw new RangeError("receive_window must be at least 64 bytes");
    this.baud = o.baud === undefined ? 250000 : o.baud;
    if (!Number.isFinite(this.baud) || this.baud < 0) throw new RangeError("Invalid baud rate");
    const latency = o.latency === undefined ? 0.0005 : o.latency;
    if (!Number.isFinite(latency) || latency < 0) throw new RangeError("Invalid latency");
    this.latency = Math.round(latency * this.freq);
    this.maxRetries = o.maxRetries === undefined ? 8 : o.maxRetries;
    this.bufferTime = o.bufferTime === undefined ? Infinity : o.bufferTime;
    this.stopOnUnderrun = o.underrun === "stop";

    // N39: pending packets grow only with peak occupancy; acknowledged packets are reused.
    const pool = new PacketPool(8);
    this.pending = [new Packet(false, pool), new Packet(false, pool)];
    this.pendingOffset = 0;
    this.up = new WireQueue(pool); this.down = new WireQueue(pool);
    this.upFree = sim.clock; this.downFree = sim.clock;
    this.sent = sim.sequence.seq; this.acked = sim.sequence.seq;
    this.inflightBytes = 0; this.peakBytes = 0; this.peakBlocks = 0;
    this.transmissions = 0; this.bytesWritten = 0;
    this.retransmissions = 0; this.retransmittedBlocks = 0;
    this.dropped = 0; this.corrupted = 0; this.invalidResponses = 0;
    this.srtt = 0; this.rttvar = 0; this.rtt = 0;
    this.rto = 0.025; this.deadline = Infinity;
    this.retries = 0; this.generation = 0;
    this.fastRetry = false; this.nakAllowed = true;
    this.currentGeneration = 0;
    this.lastAckSeq = this.acked;

    this.upCount = 0; this.downCount = 0;
    this.upFaults = []; this.downFaults = [];
    this.upIndex = 0; this.downIndex = 0;
    this.nextUpFault = 0; this.nextUpCount = 0;
    this.nextDownFault = 0; this.nextDownCount = 0;

    this.parser = new P.BlockParser();
    this.values = new Array(Math.max(16, this.dict.maxParams)).fill(0);
    // N4b: Scheduled records are created on first use; the pool keeps them for reuse.
    this.commands = [];
    this.commandCount = 0;
    this.savedClocks = new Float64Array(8);
    this.streaming = false;
    this.stallUnderrun = false;
    this.homingAxis = -1; this.homingTrsync = -1; this.homingStopped = false;
    this.commandBuf = new Uint8Array(P.MESSAGE_MAX);
    this.queryBuf = null;
    this.axes = []; // N4b: grows to the highest oid used
    if (sim.oids) {
      for (let i = 0; i < sim.oids.length; i++) {
        const a = sim.oids[i];
        if (a && a.kind === "stepper") {
          const t = this._axis(i);
          let c = a.base;
          for (let j = a.head; j < a.end; j++) {
            const m = a.queue[j];
            c += m.interval * m.remaining + m.add * m.remaining * (m.remaining - 1) / 2;
          }
          t.clock = c;
        }
      }
    }
    this.moveLimit = o.moveCount || sim.moveCapacity;
    this.explicitMoveLimit = !!o.moveCount;
    this.heapSize = 0;
    // N4b: the move heap grows on demand up to moveCap (the old fixed array length).
    this.moveCap = Math.max(1, this.moveLimit);
    this.heapTime = new Float64Array(Math.min(this.moveCap, 8));
    this.heapOid = new Int16Array(this.heapTime.length);
    this.peakMoves = 0;
    this.reportedMoveCount = 0;
    this.reportedClock = 0;
    this.lastMotionEnd = sim.clock;
    // N2: optional periodic host task (thermal control) run at safe points while streaming.
    this.tickFn = null; this.tickTicks = 0; this.nextTick = Infinity; this.inTick = false;
    this.bufferTicks = Math.round(2 * this.freq);

    this.underruns = 0; this.underrunClock = 0; this.underrunTicks = 0;
    this.queueWaits = 0; this.windowWaits = 0;
    this.shutdownReason = null;
    this.onResponse = o.onResponse || null;
    this.responseContext = o.responseContext || null;
    this.lastResponse = null;
    this.trsyncOid = -1; this.trsyncReason = 0; this.trsyncClock = 0;
    this.endstopHoming = 0; this.endstopValue = 0;
    this.stepperPosition = 0;
  }

  get clock() { return this.sim.clock; }

  _axis(oid) {
    if (!Number.isInteger(oid) || oid < 0 || oid > 255) throw new RangeError("Invalid oid");
    const axes = this.axes;
    while (axes.length <= oid) axes.push(null);
    let a = axes[oid];
    if (a === null) { a = new AxisClock(this.sim.clock); this.axes[oid] = a; }
    return a;
  }

  _wireTicks(len) {
    return this.baud > 0 ? Math.ceil(len * 10 * this.freq / this.baud) : 0;
  }

  // Apply a fault to future transmissions in one direction.
  // kind: drop, corrupt, truncate, duplicate. direction: up (host->MCU) or down.
  injectFault(kind, direction = "up", count = 1) {
    const code = faultCode(kind);
    if (!Number.isInteger(count) || count < 1) throw new RangeError("Invalid fault count");
    if (direction === "up") { this.nextUpFault = code; this.nextUpCount = count; }
    else if (direction === "down") { this.nextDownFault = code; this.nextDownCount = count; }
    else throw new RangeError("Invalid serial direction");
  }
  // Zero-based transmission index, including retransmissions.
  injectFaultAt(index, kind, direction = "up") {
    faultCode(kind);
    if (!Number.isInteger(index) || index < 0) throw new RangeError("Invalid transmission index");
    const f = new Fault();
    f.index = index; f.kind = kind; f.count = 1;
    if (direction === "up") this.upFaults.push(f);
    else if (direction === "down") this.downFaults.push(f);
    else throw new RangeError("Invalid serial direction");
  }
  _fault(up) {
    const list = up ? this.upFaults : this.downFaults;
    const index = up ? this.upCount++ : this.downCount++;
    let code = 0;
    for (let i = 0; i < list.length; i++) {
      const f = list[i];
      if (!f.used && f.index === index) {
        f.used = true; code = faultCode(f.kind); break;
      }
    }
    if (code) return code;
    if (up && this.nextUpCount > 0) { this.nextUpCount--; return this.nextUpFault; }
    if (!up && this.nextDownCount > 0) { this.nextDownCount--; return this.nextDownFault; }
    return 0;
  }

  _transmit(p, retransmit, prefix) {
    const now = this.sim.clock;
    const fault = this._fault(true);
    this.transmissions++;
    const len = p.len;
    const total = len + (prefix ? 1 : 0);
    const start = Math.max(now, this.upFree);
    this.upFree = start + this._wireTicks(total);
    this.bytesWritten += total;
    if (retransmit) this.retransmittedBlocks++;
    p.retransmitted = retransmit || p.retransmitted;
    if (!retransmit) p.time = now;
    if (fault === 1) { this.dropped++; return; }
    const arrival = this.upFree + this.latency;
    this._wireCopies(this.up, arrival, p.data, 0, len, fault, this.generation, prefix);
  }
  _wireCopies(queue, arrival, src, off, len, fault, generation, prefix) {
    const copies = fault === 4 ? 2 : 1;
    for (let c = 0; c < copies; c++) {
      const w = queue.push(arrival);
      let k = 0;
      if (prefix) w.data[k++] = P.MESSAGE_SYNC;
      for (let i = 0; i < len; i++) w.data[k++] = src[off + i];
      w.len = k;
      w.generation = generation;
      if (fault === 2) {
        w.data[k - 3] ^= 1;
        this.corrupted++;
      } else if (fault === 3) {
        w.len = (prefix ? 1 : 0) + Math.max(1, Math.floor(len / 2));
        this.corrupted++;
      }
    }
  }

  _collectOutput(generation) {
    const sim = this.sim;
    const b = sim.outBuf, ends = sim.outEnds;
    for (let i = 0; i < sim.outCount; i++) {
      let off = i ? ends[i - 1] : 0;
      const bend = ends[i];
      while (off < bend) {
        const len = Math.min(P.MESSAGE_MAX, bend - off);
        const fault = this._fault(false);
        const start = Math.max(sim.clock, this.downFree);
        this.downFree = start + this._wireTicks(len);
        if (fault === 1) this.dropped++;
        else {
          this._wireCopies(this.down, this.downFree + this.latency, b, off, len, fault, generation, false);
        }
        off += len;
      }
    }
    sim.clearOutput();
  }

  _pending(i) {
    const q = this.pending;
    return q[(this.acked + i + this.pendingOffset) % q.length];
  }
  _growPending() {
    const q = this.pending;
    rotatePackets(q, (this.acked + this.pendingOffset) % q.length);
    const p = new Packet(false, this.up.pool);
    q.push(p);
    this.pendingOffset = q.length - this.acked % q.length;
    return p;
  }

  _setDeadline() {
    this.deadline = this.sent > this.acked ?
      this.sim.clock + Math.max(1, Math.ceil(this.rto * this.freq)) : Infinity;
  }

  _response(buf, off, len) {
    const delta = (buf[off + 1] - this.acked) & 15;
    if (this.acked + delta > this.sent) {
      this.invalidResponses++;
      return;
    }
    if (delta > 0) {
      for (let i = 0; i < delta; i++) {
        const p = this.pending[(this.acked + this.pendingOffset) % this.pending.length];
        this.inflightBytes -= p.len;
        if (!p.retransmitted && i === delta - 1) {
          const sample = Math.max(0, (this.sim.clock - p.time) / this.freq);
          this.rtt = sample;
          if (this.srtt === 0) {
            this.srtt = sample; this.rttvar = sample / 2;
          } else {
            this.rttvar = (3 * this.rttvar + Math.abs(this.srtt - sample)) / 4;
            this.srtt = (7 * this.srtt + sample) / 8;
          }
          this.rto = Math.min(5, Math.max(0.025, this.srtt + Math.max(0.001, 4 * this.rttvar)));
        }
        this.acked++;
      }
      this.retries = 0;
      this.fastRetry = false;
      this.nakAllowed = true;
      this._setDeadline();
    } else if (len === P.MESSAGE_MIN) {
      if (this.lastAckSeq < this.acked) {
        this.lastAckSeq = this.acked;
      } else if (this.sent > this.acked && this.nakAllowed &&
                 this.currentGeneration === this.generation) {
        this.fastRetry = true;
      }
    }
    let pos = off + P.MESSAGE_HEADER_SIZE;
    const end = off + len - P.MESSAGE_TRAILER_SIZE;
    while (pos < end) {
      const def = this.dict.decodeInto(buf, pos, this.values, end, true);
      pos = this.dict.cursor.pos;
      const v = this.values;
      switch (def.name) {
        case "config":
          this.reportedMoveCount = v[3];
          if (v[0] && v[3] > 0 && !this.explicitMoveLimit) this._setMoveLimit(v[3]);
          break;
        case "clock": this.reportedClock = v[0]; break;
        case "stepper_position": this.stepperPosition = v[1]; break;
        case "endstop_state": this.endstopHoming = v[1]; this.endstopValue = v[3]; break;
        case "trsync_state":
          this.trsyncOid = v[0];
          if (v[2] !== 0) { this.trsyncReason = v[2]; this.trsyncClock = v[3]; }
          else if (!v[1] && this.trsyncReason === 0) this.trsyncClock = v[3];
          break;
        case "sim_shutdown":
          this.shutdownReason = P.readUTF8(v[0], 0, v[0].length);
          break;
      }
      if (this.onResponse !== null) this.onResponse(this.responseContext, def.name, v);
    }
  }

  _setMoveLimit(n) {
    if (n === this.moveLimit) return;
    if (n < this.heapSize) throw new Error("MCU move_count smaller than queued moves");
    if (n > this.moveCap) this.moveCap = n;
    this.moveLimit = n;
  }

  _growMoves() {
    const m = Math.min(this.moveCap, this.heapTime.length * 2);
    const t = new Float64Array(m), o = new Int16Array(m);
    t.set(this.heapTime); o.set(this.heapOid);
    this.heapTime = t; this.heapOid = o;
  }

  _retransmit(timeout) {
    if (this.sent === this.acked) {
      this.fastRetry = false; this.deadline = Infinity; return;
    }
    if (this.retries >= this.maxRetries) throw new Error("Klipper serial communication timeout");
    this.retries++;
    this.retransmissions++;
    this.generation++;
    this.fastRetry = false;
    this.nakAllowed = true;
    if (timeout) this.rto = Math.min(5, this.rto * 2);
    const n = this.sent - this.acked;
    for (let i = 0; i < n; i++) this._transmit(this._pending(i), true, i === 0);
    this._setDeadline();
  }

  _checkShutdown(allow = false) {
    const reason = this.sim.shutdownReason;
    if (reason !== null) {
      this.shutdownReason = reason;
      if (!allow) throw new Error("Klipper shutdown: " + reason);
    }
  }

  _mcuTo(time) {
    if (time > this.sim.clock) this.sim.advanceTo(time);
    if (this.sim.outputLength) this._collectOutput(this.generation);
    this._checkHoming();
  }

  beginHoming(axis, trsync) {
    this.homingAxis = axis;
    this.homingTrsync = trsync;
    this.homingStopped = false;
  }
  _checkHoming() {
    if (this.homingAxis < 0 || this.homingStopped) return;
    const t = this.sim.oids[this.homingTrsync];
    if (t && !t.armed) {
      this.homingStopped = true;
      this.endHomingQueue();
    }
  }
  endHomingQueue() {
    const axis = this.homingAxis;
    if (axis < 0) return;
    this.syncStepper(axis);
    let end = this.sim.clock;
    for (let i = 0; i < this.heapSize; i++) if (this.heapTime[i] > end) end = this.heapTime[i];
    this.lastMotionEnd = end;
  }
  endHoming() {
    if (this.homingAxis >= 0) this.endHomingQueue();
    this.homingAxis = -1; this.homingTrsync = -1; this.homingStopped = false;
  }

  // Process the next transport event, without passing limit.
  _event(limit) {
    const up = this.up.front(), down = this.down.front();
    let t = this.fastRetry ? this.sim.clock : this.deadline;
    let kind = 2;
    if (down && down.time <= t) { t = down.time; kind = 1; }
    if (up && (up.time < t || (up.time === t && kind === 2 && !this.fastRetry))) {
      t = up.time; kind = 0;
    }
    if (t > limit) return false;
    if (t === Infinity) return false;
    this._mcuTo(t);
    if (kind === 0) {
      const w = this.up.front();
      this.sim.parser.push(w.data, 0, w.len, mcuBlock, this.sim);
      const g = w.generation;
      this.up.pop();
      if (this.sim.outputLength) this._collectOutput(g);
    } else if (kind === 1) {
      const w = this.down.front();
      this.currentGeneration = w.generation;
      const before = this.parser.errors;
      this.parser.push(w.data, 0, w.len, onResponse, this);
      this.invalidResponses += this.parser.errors - before;
      this.down.pop();
    } else {
      this._retransmit(!this.fastRetry);
    }
    return true;
  }

  advanceTo(target) {
    if (!Number.isFinite(target) || target < this.sim.clock) throw new RangeError("Virtual clock cannot go backwards");
    while (this._event(target)) {
      this._checkShutdown();
    }
    this._mcuTo(target);
    this._freeMoves();
    this._checkShutdown();
  }
  advance(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError("Invalid time");
    this.advanceTo(this.sim.clock + Math.round(seconds * this.freq));
  }

  // Simulate a host-side stall. Records an underrun if previously supplied
  // motion is exhausted before the host resumes.
  stall(seconds) {
    const end = this.sim.clock + Math.round(seconds * this.freq);
    const motionEnd = this.lastMotionEnd;
    this.advanceTo(end);
    if (motionEnd > 0 && end > motionEnd && this.heapSize === 0 && this.streaming) {
      this.underruns++;
      this.underrunClock = Math.max(0, motionEnd);
      this.underrunTicks = end - motionEnd;
      this.stallUnderrun = true;
    }
  }

  flush() {
    while (this.sent > this.acked || this.up.count || this.down.count) {
      this._event(Infinity);
      this._checkShutdown();
    }
    this._freeMoves();
    this._checkShutdown();
  }

  _pushMove(time, oid) {
    let i = this.heapSize++;
    const t = this.heapTime, o = this.heapOid;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (t[p] <= time) break;
      t[i] = t[p]; o[i] = o[p]; i = p;
    }
    t[i] = time; o[i] = oid;
  }
  _popMove() {
    const n = --this.heapSize;
    if (!n) return;
    const t = this.heapTime, o = this.heapOid;
    const time = t[n], oid = o[n];
    let i = 0;
    for (;;) {
      let c = i * 2 + 1;
      if (c >= n) break;
      if (c + 1 < n && t[c + 1] < t[c]) c++;
      if (time <= t[c]) break;
      t[i] = t[c]; o[i] = o[c]; i = c;
    }
    t[i] = time; o[i] = oid;
  }
  _freeMoves() {
    while (this.heapSize && this.heapTime[0] <= this.sim.clock) this._popMove();
  }

  // Discard host accounting after a homing trigger stopped an MCU stepper.
  syncStepper(oid) {
    const t = new Float64Array(this.heapTime.length);
    const o = new Int16Array(this.heapOid.length);
    let n = 0;
    for (let i = 0; i < this.heapSize; i++) {
      if (this.heapOid[i] !== oid) { t[n] = this.heapTime[i]; o[n] = this.heapOid[i]; n++; }
    }
    this.heapSize = 0;
    for (let i = 0; i < n; i++) this._pushMove(t[i], o[i]);
    this._axis(oid).clock = this.sim.clock;
  }

  _expand(c, ref) {
    return c + Math.round((ref - c) / 4294967296) * 4294967296;
  }

  // Wait for a transport event. Caller must have outstanding transport.
  _waitTransport() {
    if (!(this.sent > this.acked || this.up.count || this.down.count))
      throw new Error("Klipper driver cannot wait for transport");
    this._event(Infinity);
    this._checkShutdown();
  }

  _windowReady(len) {
    const n = this.sent - this.acked;
    return n < MAX_PENDING && this.inflightBytes + len <= this.receiveWindow;
  }

  // Send one complete MCU block. The caller's buffer is copied before the
  // function returns. host is the optional producing KlipperHost.
  send(block, host = null, start = 0, end = block.length) {
    this._checkShutdown();
    const len = end - start;
    if (P.checkBlock(block, start, end) !== len) throw new Error("Invalid Klipper command block");

    let pos = start + P.MESSAGE_HEADER_SIZE;
    const payloadEnd = end - P.MESSAGE_TRAILER_SIZE;
    let moves = 0, finalized = false;
    this.commandCount = 0;
    while (pos < payloadEnd) {
      const def = this.dict.decodeInto(block, pos, this.values, payloadEnd, true);
      const commandStart = pos;
      pos = this.dict.cursor.pos;
      if (def.name === "queue_step") moves++;
      else if (def.name === "finalize_config") finalized = true;
      if (def.name === "queue_step" || def.name === "reset_step_clock") {
        if (this.commandCount === this.commands.length) this.commands.push(new Scheduled());
        const c = this.commands[this.commandCount++];
        c.oid = this.values[0];
        c.type = commandStart;
      }
    }
    this._checkHoming();
    if (moves && this.homingStopped) return;
    if (moves > this.moveLimit) throw new Error("Command block exceeds MCU move_count");
    this._freeMoves();

    // Wait for queue slots. Free time is entirely predicted from command clocks.
    if (moves && this.heapSize + moves > this.moveLimit) {
      this.queueWaits++;
      while (this.heapSize + moves > this.moveLimit) {
        // Account for transport acknowledgements while time passes.
        this.advanceTo(this.heapTime[0]);
      }
    }

    // Determine barrier time for reset_step_clock commands.
    let barrier = this.sim.clock;
    for (let i = 0; i < this.commandCount; i++) {
      const c = this.commands[i];
      const def = this.dict.decodeInto(block, c.type, this.values, payloadEnd, true);
      if (def.name === "reset_step_clock") {
        const a = this._axis(c.oid);
        if (a.clock > barrier) barrier = a.clock;
      }
    }
    if (barrier > this.sim.clock) this.advanceTo(barrier);
    this._schedule(block, payloadEnd, host);
    let earliest = Infinity;
    for (let i = 0; i < this.commandCount; i++) {
      const c = this.commands[i];
      if (c.first < earliest) earliest = c.first;
    }
    // A long idle gap may make a reset value ambiguous as a 32-bit clock.
    for (let i = 0; i < this.commandCount; i++) {
      const c = this.commands[i];
      if (c.type >= 0 && c.first === Infinity && c.end - this.sim.clock >= 1073741824) {
        this.advanceTo(c.end - 1073741823);
      }
    }

    if (this.bufferTime !== Infinity && earliest !== Infinity) {
      const release = Math.floor(earliest - this.bufferTime * this.freq);
      if (release > this.sim.clock) this.advanceTo(release);
    }

    if (!this._windowReady(len)) {
      this.windowWaits++;
      while (!this._windowReady(len)) this._waitTransport();
    }

    const arrival = Math.max(this.sim.clock, this.upFree) + this._wireTicks(len) + this.latency;
    let late = false;
    this._checkHoming();
    if (this.homingStopped && moves) return;
    if (earliest !== Infinity && earliest <= arrival) {
      late = true;
      if (!this.stallUnderrun) this.underruns++;
      this.stallUnderrun = false;
      this.underrunClock = this.sim.clock;
      this.underrunTicks = arrival - earliest;
      if (this.stopOnUnderrun) {
        this.sim.shutdown("Timer too close");
        this._checkShutdown();
      }
    }

    this._checkHoming();
    if (moves && this.homingStopped) return;

    // Commit predicted stepper clocks and move completions.
    this._freeMoves();
    for (let i = 0; i < this.commandCount; i++) {
      const c = this.commands[i];
      const def = this.dict.decodeInto(block, c.type, this.values, payloadEnd, true);
      if (def.name === "queue_step") {
        this._axis(c.oid).clock = c.end;
        // If the command itself is already late, don't insert an expired move
        // beyond capacity; the MCU still receives it and shuts down.
        if (this.heapSize === this.heapTime.length && this.heapSize < this.moveCap) this._growMoves();
        if (this.heapSize < this.heapTime.length) this._pushMove(c.end, c.oid);
        if (c.end > this.lastMotionEnd) this.lastMotionEnd = c.end;
      } else if (def.name === "reset_step_clock") {
        this._axis(c.oid).clock = c.end;
      }
    }
    if (this.heapSize > this.peakMoves) this.peakMoves = this.heapSize;

    const q = this.pending;
    const p = this.sent - this.acked === q.length ? this._growPending() :
      q[(this.sent + this.pendingOffset) % q.length];
    for (let i = 0; i < len; i++) p.data[i] = block[start + i];
    p.len = len; p.retransmitted = false;
    p.data[1] = P.seqByte(this.sent);
    P.finishBlock(p.data, 0, len - P.MESSAGE_TRAILER_SIZE);
    const wasEmpty = this.sent === this.acked;
    this.sent++;
    this.inflightBytes += len;
    if (this.inflightBytes > this.peakBytes) this.peakBytes = this.inflightBytes;
    if (this.sent - this.acked > this.peakBlocks) this.peakBlocks = this.sent - this.acked;
    this._transmit(p, false, false);
    if (wasEmpty) this._setDeadline();

    if (finalized) {
      this.flush();
      this._queryConfig();
    }
    if (late) {
      this.flush();
      this._checkShutdown();
    }
  }

  // Expand every scheduled command in this block into absolute clocks.
  // Temporary axis clocks are restored by tracking the original values.
  _schedule(block, payloadEnd, host = null) {
    if (this.commandCount > this.savedClocks.length) {
      let n = this.savedClocks.length * 2;
      while (n < this.commandCount) n *= 2;
      this.savedClocks = new Float64Array(n);
    }
    const saved = this.savedClocks;
    for (let i = 0; i < this.commandCount; i++) saved[i] = this._axis(this.commands[i].oid).clock;
    for (let i = 0; i < this.commandCount; i++) {
      const c = this.commands[i];
      const def = this.dict.decodeInto(block, c.type, this.values, payloadEnd, true);
      const v = this.values;
      if (def.name === "endstop_home") {
        c.first = Infinity; c.end = Infinity;
        continue;
      }
      const a = this._axis(c.oid);
      if (def.name === "reset_step_clock") {
        // The nearest MCU time to the current clock is the usual interpretation.
        // After a long idle period, choose a future representation when needed.
        const ref = Math.max(this.sim.clock, a.clock);
        let clock = this._expand(v[1], ref);
        if (host && host.syncRequired) clock = host.syncClock;
        c.first = Infinity;
        c.end = clock;
        a.clock = clock;
      } else {
        const count = v[2];
        c.first = a.clock + v[1];
        c.end = a.clock + v[1] * count + v[3] * count * (count - 1) / 2;
        a.clock = c.end;
      }
    }
    for (let i = this.commandCount - 1; i >= 0; i--)
      this._axis(this.commands[i].oid).clock = saved[i];
  }
  _queryConfig() {
    const d = this.dict;
    if (this.queryBuf === null) this.queryBuf = new Uint8Array(P.MESSAGE_MAX);
    const e = d.encodeBlock(this.queryBuf, 0, 0, "get_config");
    this.send(this.queryBuf, null, 0, e);
    this.flush();
  }

  _command(name, args, offset) {
    const def = this.dict.lookup(name);
    const p = def._encode(this.commandBuf, P.beginBlock(this.commandBuf, 0, 0), args, offset);
    const e = P.finishBlock(this.commandBuf, 0, p);
    this.send(this.commandBuf, null, 0, e);
  }

  // Encode and send one command using positional arguments.
  command(name) {
    this._command(name, arguments, 1);
  }

  // N12: fixed three-argument command with a reusable array (thermal PWM ticks).
  command3(name, a0, a1, a2) {
    this.dict.lookup(name);
    let args = this.commandArgs;
    if (!args) args = this.commandArgs = [0, 0, 0];
    args[0] = a0; args[1] = a1; args[2] = a2;
    this._command(name, args, 0);
  }

  query(name) {
    this._command(name, arguments, 1);
    this.flush();
  }

  run(host, stream, push = false) {
    this.streaming = true;
    try {
      if (push) host._pushDrive(stream, this);
      else for (const block of stream) {
        if (this.tickFn !== null) this._pace();
        this.send(block, host);
      }
      this.streaming = false;
      this.finish(host);
    } finally {
      this.streaming = false;
    }
    return this.sim;
  }

  finish(host = null) {
    this.flush();
    let end = Math.max(this.sim.clock, this.lastMotionEnd);
    if (host) end = Math.max(end, Math.ceil(host.startClock + host.time * host.clockFreq));
    while (this.heapSize) {
      this._idleTo(this.heapTime[0]);
    }
    this._idleTo(Math.max(this.sim.clock, end));
    this.flush();
  }

  // N2: run fn every periodSeconds of MCU time while streaming or finishing
  // motion (like Klipper's reactor timers). fn may send commands and flush.
  setTicker(fn, periodSeconds) {
    this.tickFn = fn || null;
    this.tickTicks = fn ? Math.max(1, Math.round(periodSeconds * this.freq)) : 0;
    this.nextTick = fn ? this.sim.clock + this.tickTicks : Infinity;
  }
  _runTick() {
    if (this.tickFn === null || this.inTick || this.sim.clock < this.nextTick) return;
    this.inTick = true;
    try {
      this.nextTick = Math.max(this.nextTick + this.tickTicks, this.sim.clock + 1);
      this.tickFn();
    } finally {
      this.inTick = false;
    }
  }
  // advanceTo(target), stopping at each ticker time.
  _idleTo(target) {
    if (this.tickFn === null || this.inTick) { if (target > this.sim.clock) this.advanceTo(target); return; }
    this._runTick();
    while (this.sim.clock < target) {
      this.advanceTo(Math.min(target, this.nextTick));
      this._runTick();
    }
  }
  // Keep at most bufferTicks of queued motion ahead of the MCU clock (Klipper's
  // buffer time), so the ticker keeps running during long moves.
  _pace() {
    this._runTick();
    const limit = this.lastMotionEnd - this.bufferTicks;
    if (limit > this.sim.clock) this._idleTo(limit);
  }

  gcode(host, lines, parsed = false) { return this.run(host, host.gcode(lines, !!parsed)); }
}
function mcuBlock(buf, off, len, sim) { sim._block(buf, off, len); }
