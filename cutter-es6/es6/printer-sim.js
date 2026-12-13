/**
 * Printer digital twin: a Marlin-like G-code receiver with a planner buffer, move timing and a
 * heater model. Pure ES6, no dependencies, same file in the browser and in Node.js (the Pi wrapper
 * esp32-stream/pi/printer_sim.mjs and the 3D Print Sim in preview3d.js both use it).
 *
 * Protocol, as esp32-stream/pi/printer_sim.py (which this replaces on the Pi):
 *   - every received line is answered with "ok", also empty and comment-only lines
 *     (option okOnEmpty: false = like Marlin, which does not answer them);
 *   - "ok" is held back while the planner buffer is full, and while M109 / M190 / M400 / G28 run;
 *   - lines, bytes and FNV-1a 32 over all received bytes (each line plus "\n") are counted,
 *     the checksum that esp32-bench / esp32-stream print.
 * v105 preheatFirst: the first non-zero M104 / M109 and M140 / M190 set the heater straight to the setpoint
 * (no warm-up wait, Play starts at once); later changes, cooldown and setTarget() ramp at the real rates.
 * Works the same for a line array and for lines streamed in batches (ESP32 loopback). preheat() / preheatFromLines().
 * Additions: optional N<line> and *<checksum> (XOR) with Marlin's "Error:" / "Resend:" replies,
 * M105 report "ok T:21.9 /0.0 B:22.0 /0.0", temperatures with ramp rates.
 *
 * Time is simulated: nothing here uses a clock. The caller drives it:
 *   const sim = new PrinterSim({ bufferSize: 16, onReply: (text) => port.write(text + "\n") });
 *   sim.feedLine("G1 X10 Y0 F600");       // false: the receive queue (rxLimit lines) is full, retry later
 *   sim.step(dtSeconds * speed);          // advance the printer
 *   sim.getState();                       // position, temperatures, buffer, counters
 * onReply is called synchronously from feedLine() and step(), one call per reply line (no "\n").
 * It may call feedLine() again (a host that sends the next line when "ok" arrives).
 * Not modelled: acceleration / junction speed (a move runs at its F, clamped), endstops.
 * v104: simTime only advances while the printer works (a move / G28 in the planner, a line waiting,
 * M109 / M190 / M400): an idle printer does not age (printer_sim.mjs --speed 1000 counted the wait for the
 * first line). Heaters still ramp toward their targets while idle. M106 S<0..255> / M107: state.fan and
 * state.fanPct. setTarget() / setFan(): dashboard controls that bypass the G-code stream (no ok, not hashed).
 *
 * GcodePlayer is the host side for offline playback of a line array (browser Print Sim, tests):
 * it sends lines like a host with a few lines in flight, and seeks instantly (seekToMove /
 * seekFraction, temperatures jump while seeking).
 */

export const SIM_DEFAULTS = {
  bufferSize: 16,    // planner slots (moves in the buffer, including the one that runs)
  rxLimit: 64,       // lines waiting to be parsed; feedLine() returns false beyond this
  ambient: 22,       // °C
  nozzleHeat: 3,     // °C/s
  nozzleCool: 1.5,
  bedHeat: 1,
  bedCool: 0.5,
  tempTolerance: 1,  // M109 / M190 are done within this many °C of the target
  instantTemp: false, // true: temperatures jump to the target (fast simulation, scrubbing)
  fixedSpeed: 0,     // mm/s for every move; 0 = use F (like printer_sim.py --speed 0)
  maxSpeed: 300,     // mm/s clamp of F
  minSpeed: 0.5,
  homeSpeed: 50,     // mm/s of G28
  feed: 1500,        // initial F in mm/min
  okOnEmpty: true,
  preheatFirst: false, // v105: the first non-zero M104/M109 and M140/M190 start at their setpoint (then real ramps)
};

export const FNV_INIT = 0x811c9dc5;

/** FNV-1a 32 step over the UTF-8 bytes of str. Returns [hash, byteCount]. */
export function fnv1a(h, str) {
  let n = 0;
  const feed = (b) => { h = Math.imul(h ^ b, 0x01000193) >>> 0; n++; };
  for (let i = 0; i < str.length; i++) {
    let c = str.charCodeAt(i);
    if (c < 0x80) { feed(c); continue; }
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < str.length) {
      const d = str.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00); i++; }
    }
    if (c < 0x800) { feed(0xc0 | (c >> 6)); feed(0x80 | (c & 63)); }
    else if (c < 0x10000) { feed(0xe0 | (c >> 12)); feed(0x80 | ((c >> 6) & 63)); feed(0x80 | (c & 63)); }
    else { feed(0xf0 | (c >> 18)); feed(0x80 | ((c >> 12) & 63)); feed(0x80 | ((c >> 6) & 63)); feed(0x80 | (c & 63)); }
  }
  return [h, n];
}

const WORD = /([A-Za-z])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g;

/**
 * Parse one G-code line: { cmd: "G1" | "M104" | ... | null, w: {X, Y, F, S...}, n, cs, csCalc, empty }.
 * n: N line number or null; cs: the number after "*" or null; csCalc: XOR of the text before "*".
 */
export function parseGcodeLine(text) {
  let s = String(text);
  const sc = s.indexOf(";");
  if (sc >= 0) s = s.slice(0, sc);
  let cs = null;
  let csCalc = 0;
  const star = s.lastIndexOf("*");
  if (star >= 0) {
    cs = Number(s.slice(star + 1).trim());
    for (let i = 0; i < star; i++) csCalc ^= s.charCodeAt(i);
    s = s.slice(0, star);
  }
  s = s.trim();
  let n = null;
  const mn = /^[Nn]\s*(\d+)\s*/.exec(s);
  if (mn) { n = Number(mn[1]); s = s.slice(mn[0].length); }
  const empty = s === "" && n === null && cs === null;
  const mc = /^([A-Za-z])\s*(\d+)/.exec(s);
  const cmd = mc ? mc[1].toUpperCase() + Number(mc[2]) : null;
  const w = {};
  if (mc) {
    WORD.lastIndex = mc[0].length;
    let m;
    while ((m = WORD.exec(s))) w[m[1].toUpperCase()] = Number(m[2]);
  }
  return { cmd, w, n, cs, csCalc, empty };
}

const fixed1 = (v) => (Math.round(v * 10) / 10).toFixed(1);

export class PrinterSim {
  constructor(opts = {}) {
    const { onReply, ...rest } = opts;
    this.opts = { ...SIM_DEFAULTS, ...rest };
    this.onReply = onReply || null;
    this.reset();
  }

  /** Back to a cold printer at 0,0,0 with empty buffers and counters. Options and onReply stay. */
  reset() {
    const o = this.opts;
    this.simTime = 0;
    this.pending = [];       // received lines, not yet parsed
    this.planner = [];       // queued entries: moves, homing, position sets
    this._slots = 0;         // planner slots in use (position sets use none)
    this._blocker = null;    // M109 / M190 / M400 / G28 waiting
    this._pumping = false;
    this._epoch = 0;
    this.cur = { x: 0, y: 0, z: 0, e: 0 };    // where the head of the planner starts (the real nozzle)
    this.plan = { x: 0, y: 0, z: 0, e: 0 };   // where the last queued move ends
    this.absXYZ = true;
    this.absE = true;
    this.feed = o.feed;
    this.fan = 0;
    this.nozzle = { cur: o.ambient, target: 0, preheated: false };
    this.bed = { cur: o.ambient, target: 0, preheated: false };
    this.lastLine = 0;       // last N accepted
    this.linesReceived = 0;
    this.linesParsed = 0;
    this.moveIndex = 0;      // completed G0/G1 moves (same count as the moves of the G-code lines)
    this.movesQueued = 0;
    this.extrudedMm = 0;     // filament pushed so far (positive E steps of completed moves)
    this.bytes = 0;
    this.hash = FNV_INIT;
    this.replies = 0;
  }

  // ---- host side ---------------------------------------------------------------------------

  /**
   * Receive one line (text without or with a trailing newline; a text with several lines is
   * split). Returns false, and takes nothing, when the receive queue is full.
   */
  feedLine(line) {
    let s = String(line);
    if (s.endsWith("\n")) s = s.slice(0, -1);
    const parts = s.indexOf("\n") >= 0 ? s.split("\n") : [s];
    if (this.pending.length + parts.length > this.opts.rxLimit) return false;
    for (const p of parts) this._accept(p.endsWith("\r") ? p.slice(0, -1) : p);
    this._pump();
    return true;
  }

  /** Feed lines in order until the queue is full. Returns how many were taken. */
  feedLines(lines) {
    let n = 0;
    for (const l of lines) {
      if (!this.feedLine(l)) break;
      n++;
    }
    return n;
  }

  _accept(text) {
    const [h, n] = fnv1a(this.hash, text + "\n");
    this.hash = h;
    this.bytes += n;
    this.pending.push({ text, seq: ++this.linesReceived, p: null });
  }

  _reply(text) {
    this.replies++;
    if (this.onReply) this.onReply(text);
  }

  // ---- parsing / execution -----------------------------------------------------------------

  _pump() {
    if (this._pumping) return;
    this._pumping = true;
    try {
      for (;;) {
        const b = this._blocker;
        if (b) {
          if (!this._blockerClear(b)) break;
          this._blocker = null;
          this._finish(b.rec, "ok");
          continue;
        }
        if (!this.pending.length) break;
        if (!this._execute(this.pending[0])) break;
      }
    } finally {
      this._pumping = false;
    }
  }

  _finish(rec, reply) {
    this.pending.shift();
    this.linesParsed++;
    this._epoch++;
    if (reply) this._reply(reply);
  }

  _error(rec, what) {
    this.pending.shift();
    this.linesParsed++;
    this._epoch++;
    this._reply("Error:" + what + ", Last Line: " + this.lastLine);
    this._reply("Resend: " + (this.lastLine + 1));
    this._reply("ok");
  }

  /** Returns false when the line has to wait for planner space. */
  _execute(rec) {
    let p = rec.p;
    if (!p) {
      p = rec.p = parseGcodeLine(rec.text);
      if (p.cs !== null && p.n === null) return this._error(rec, "No Line Number with checksum"), true;
      if (p.cs !== null && p.cs !== p.csCalc) return this._error(rec, "checksum mismatch"), true;
      if (p.n !== null && p.cmd !== "M110" && p.n !== this.lastLine + 1) {
        return this._error(rec, "Line Number is not Last Line Number+1"), true;
      }
      if (p.n !== null) this.lastLine = p.n;
    }
    const w = p.w;
    switch (p.cmd) {
      case "G0":
      case "G1":
        return this._move(rec, w);
      case "G28":
        return this._home(rec, w);
      case "G90": this.absXYZ = true; break;
      case "G91": this.absXYZ = false; break;
      case "M82": this.absE = true; break;
      case "M83": this.absE = false; break;
      case "G92": this._setPos(rec, w); break;
      case "M104": if (w.S !== undefined) this._target(this.nozzle, w.S, true); break;
      case "M140": if (w.S !== undefined) this._target(this.bed, w.S, true); break;
      case "M109": return this._waitTemp(rec, this.nozzle, w);
      case "M190": return this._waitTemp(rec, this.bed, w);
      case "M105":
        return this._finish(rec, "ok T:" + fixed1(this.nozzle.cur) + " /" + fixed1(this.nozzle.target)
          + " B:" + fixed1(this.bed.cur) + " /" + fixed1(this.bed.target)), true;
      case "M106": this.fan = Math.max(0, Math.min(255, w.S === undefined ? 255 : w.S)); break;
      case "M107": this.fan = 0; break;
      case "M110": this.lastLine = w.N === undefined ? 0 : w.N; break;
      case "M400":
        this._blocker = { type: "drain", rec, name: "M400" };
        return true;
      default:
        if (p.empty && !this.opts.okOnEmpty) return this._finish(rec, null), true;
    }
    this._finish(rec, "ok");
    return true;
  }

  _target(h, v, gcode = false) {
    h.target = Math.max(0, v);
    if (this.opts.instantTemp) h.cur = h.target > 0 ? h.target : this.opts.ambient;
    else if (gcode && this.opts.preheatFirst && !h.preheated && h.target > 0) h.cur = h.target; // v105
    if (gcode && h.target > 0) h.preheated = true;
  }

  /** v105: start the heaters at these temperatures (°C; 0 / undefined = leave), as if preheated before the job. */
  preheat(nozzle, bed) {
    if (nozzle > 0) { this.nozzle.cur = nozzle; this.nozzle.preheated = true; }
    if (bed > 0) { this.bed.cur = bed; this.bed.preheated = true; }
  }

  _waitTemp(rec, h, w) {
    const heater = h === this.nozzle ? "nozzle" : "bed";
    const both = w.R !== undefined; // M109 R: wait also while cooling down
    const t = w.S !== undefined ? w.S : w.R;
    if (t !== undefined) this._target(h, t, true);
    this._blocker = { type: "temp", rec, heater, both, name: heater === "nozzle" ? "M109" : "M190" };
    return true;
  }

  _blockerClear(b) {
    if (b.type === "drain") return this.planner.length === 0;
    if (b.type === "entry") return b.entry.done === true;
    const h = this[b.heater];
    if (!(h.target > 0)) return true;
    const tol = this.opts.tempTolerance + 1e-9;
    return h.cur >= h.target - tol && (!b.both || h.cur <= h.target + tol);
  }

  /** Seconds until the temperature wait is over (Infinity if it never is). */
  _timeToClear(b) {
    if (this._blockerClear(b)) return 0;
    const o = this.opts;
    const h = this[b.heater];
    const tol = o.tempTolerance;
    const heat = b.heater === "nozzle" ? o.nozzleHeat : o.bedHeat;
    const cool = b.heater === "nozzle" ? o.nozzleCool : o.bedCool;
    const need = h.cur < h.target - tol ? (h.target - tol - h.cur) / heat : (h.cur - h.target - tol) / cool;
    return need + 1e-9;
  }

  _slotFree() {
    return this._slots < this.opts.bufferSize;
  }

  _move(rec, w) {
    if (!this._slotFree()) return false; // line waits, no ok yet
    const o = this.opts;
    if (w.F !== undefined && w.F > 0) this.feed = w.F;
    const pl = this.plan;
    const rel = !this.absXYZ;
    const x = w.X === undefined ? pl.x : rel ? pl.x + w.X : w.X;
    const y = w.Y === undefined ? pl.y : rel ? pl.y + w.Y : w.Y;
    const z = w.Z === undefined ? pl.z : rel ? pl.z + w.Z : w.Z;
    const e = w.E === undefined ? pl.e : this.absE ? w.E : pl.e + w.E;
    const dist = Math.hypot(x - pl.x, y - pl.y, z - pl.z) || Math.abs(e - pl.e);
    let v = o.fixedSpeed > 0 ? o.fixedSpeed : this.feed / 60;
    v = Math.min(o.maxSpeed, Math.max(o.minSpeed, v));
    this._queue({ kind: "move", x, y, z, e, dur: dist > 0 ? dist / v : 0, ext: Math.max(0, e - pl.e), seq: rec.seq });
    this.movesQueued++;
    this._finish(rec, "ok");
    return true;
  }

  _home(rec, w) {
    if (!this._slotFree()) return false;
    const all = w.X === undefined && w.Y === undefined && w.Z === undefined;
    const pl = this.plan;
    const x = all || w.X !== undefined ? 0 : pl.x;
    const y = all || w.Y !== undefined ? 0 : pl.y;
    const z = all || w.Z !== undefined ? 0 : pl.z;
    const dist = Math.hypot(x - pl.x, y - pl.y, z - pl.z);
    const entry = { kind: "home", x, y, z, e: pl.e, dur: dist / this.opts.homeSpeed, ext: 0, seq: rec.seq };
    this._queue(entry);
    this._blocker = { type: "entry", entry, rec, name: "G28" }; // ok when the nozzle is home
    return true;
  }

  _setPos(rec, w) {
    const pl = this.plan;
    const set = {};
    for (const k of ["X", "Y", "Z", "E"]) {
      if (w[k] !== undefined) { pl[k.toLowerCase()] = w[k]; set[k.toLowerCase()] = w[k]; }
    }
    if (Object.keys(set).length === 0) for (const k of ["x", "y", "z", "e"]) { pl[k] = 0; set[k] = 0; } // bare G92: all zero
    this.planner.push({ kind: "set", set, dur: 0, t: 0, ext: 0, seq: rec.seq, slot: false });
  }

  _queue(entry) {
    entry.t = 0;
    entry.slot = true;
    this._slots++;
    this.plan.x = entry.x; this.plan.y = entry.y; this.plan.z = entry.z; this.plan.e = entry.e;
    this.planner.push(entry);
  }

  _completeHead() {
    const e = this.planner.shift();
    if (e.slot) this._slots--;
    e.done = true;
    this._epoch++;
    if (e.kind === "set") Object.assign(this.cur, e.set);
    else {
      this.cur.x = e.x; this.cur.y = e.y; this.cur.z = e.z; this.cur.e = e.e;
      if (e.kind === "move") { this.moveIndex++; this.extrudedMm += e.ext; }
    }
  }

  // ---- time --------------------------------------------------------------------------------

  /** Advance the printer by dt simulated seconds (the caller multiplies by its speed factor). */
  step(dt) {
    this._run(dt > 0 ? dt : 0, false);
  }

  /** Run until the buffers are empty and no wait is left (at most maxSec). Returns seconds simulated. */
  runUntilIdle(maxSec = 1e9) {
    return this._run(maxSec, true);
  }

  isIdle() {
    return !this.pending.length && !this.planner.length && !this._blocker;
  }

  _advTemps(dt) {
    const o = this.opts;
    const one = (h, heat, cool) => {
      const goal = h.target > 0 ? h.target : o.ambient;
      if (o.instantTemp) h.cur = goal;
      else if (h.cur < goal) h.cur = Math.min(goal, h.cur + heat * dt);
      else if (h.cur > goal) h.cur = Math.max(goal, h.cur - cool * dt);
    };
    one(this.nozzle, o.nozzleHeat, o.nozzleCool);
    one(this.bed, o.bedHeat, o.bedCool);
  }

  /** v104: the printer has work (simTime runs): planner entries, a line waiting, or M109 / M190 / M400 / G28. */
  _busy() {
    return this.planner.length > 0 || this.pending.length > 0 || !!this._blocker;
  }

  _advance(dt) {
    if (this._busy()) this.simTime += dt;
    this._advTemps(dt);
    const head = this.planner[0];
    if (head) head.t += dt;
  }

  _run(maxDt, untilIdle) {
    let rem = maxDt;
    let elapsed = 0;
    this._pump();
    for (let guard = 0; guard < 1e7; guard++) {
      const head = this.planner[0];
      const b = this._blocker;
      let ev = head ? Math.max(0, head.dur - head.t) : Infinity;
      if (b && b.type === "temp") ev = Math.min(ev, this._timeToClear(b));
      if (ev === Infinity) { // nothing happens by itself: only the heaters move
        if (!untilIdle && rem > 0) { this._advance(rem); elapsed += rem; }
        break;
      }
      const adv = Math.min(rem, ev);
      if (adv > 0) { this._advance(adv); rem -= adv; elapsed += adv; }
      const epoch = this._epoch;
      if (head && head.t >= head.dur - 1e-9) this._completeHead();
      this._pump();
      if (adv <= 0 && this._epoch === epoch) break;
    }
    return elapsed;
  }

  // ---- dashboard (v104) --------------------------------------------------------------------

  /** Set a heater target ("nozzle" | "bed", °C; 0 = off) like M104 / M140, outside the G-code stream. */
  setTarget(heater, value) {
    const h = heater === "bed" ? this.bed : this.nozzle;
    const v = Number(value);
    if (!Number.isFinite(v)) return;
    this._target(h, v);
    this._pump(); // a waiting M109 / M190 may be satisfied now
  }

  /** Fan 0..255 like M106 S / M107, outside the G-code stream. */
  setFan(value) {
    const v = Number(value);
    if (Number.isFinite(v)) this.fan = Math.max(0, Math.min(255, Math.round(v)));
  }

  // ---- state -------------------------------------------------------------------------------

  getState() {
    const head = this.planner[0];
    let f = 0;
    const pos = { x: this.cur.x, y: this.cur.y, z: this.cur.z, e: this.cur.e };
    let ext = 0;
    if (head && head.kind !== "set") {
      f = head.dur > 0 ? Math.min(1, head.t / head.dur) : 1;
      pos.x += (head.x - pos.x) * f;
      pos.y += (head.y - pos.y) * f;
      pos.z += (head.z - pos.z) * f;
      pos.e += (head.e - pos.e) * f;
      ext = head.ext * f;
    }
    const b = this._blocker;
    return {
      simTime: this.simTime,
      pos,
      moving: !!head && head.kind !== "set",
      moveFraction: f,
      nozzle: { temp: this.nozzle.cur, target: this.nozzle.target },
      bed: { temp: this.bed.cur, target: this.bed.target },
      fan: this.fan,
      fanPct: Math.round((this.fan * 100) / 255),
      feed: this.feed,
      bufferUsed: this._slots,
      bufferSize: this.opts.bufferSize,
      queued: this.pending.length,
      blocked: b ? b.name : this.pending.length && !this._slotFree() ? "buffer" : null,
      linesReceived: this.linesReceived,
      linesCompleted: this.planner.length ? this.planner[0].seq - 1 : this.linesParsed,
      moveIndex: this.moveIndex,
      movesQueued: this.movesQueued,
      extrudedMm: this.extrudedMm + ext,
      bytes: this.bytes,
      fnv1a32: this.hash.toString(16).padStart(8, "0"),
      replies: this.replies,
      idle: this.isIdle(),
    };
  }
}

/**
 * Host side for a G-code line array: sends lines with up to "window" lines waiting for their ok,
 * like the ESP32 does, and steps the printer. Lines may hold several lines (start / end text).
 */
/** v105: the first non-zero nozzle (M104 / M109) and bed (M140 / M190) setpoints of a G-code stream: {nozzle, bed}. */
export function preheatFromLines(lines, maxLines = 2000) {
  const out = { nozzle: 0, bed: 0 };
  let i = 0;
  for (const l of lines) {
    if (++i > maxLines || (out.nozzle && out.bed)) break;
    const p = parseGcodeLine(l);
    const v = p.w.S !== undefined ? p.w.S : p.w.R;
    if (!(v > 0)) continue;
    if ((p.cmd === "M104" || p.cmd === "M109") && !out.nozzle) out.nozzle = v;
    else if ((p.cmd === "M140" || p.cmd === "M190") && !out.bed) out.bed = v;
  }
  return out;
}

export class GcodePlayer {
  constructor(lines, simOpts = {}, { window = 4 } = {}) {
    this.lines = [];
    for (const l of lines) for (const p of String(l).split(/\r?\n/)) this.lines.push(p);
    this.window = window;
    this.lineOfMove = []; // line index of the k-th G0/G1
    for (let i = 0; i < this.lines.length; i++) {
      const c = parseGcodeLine(this.lines[i]).cmd;
      if (c === "G0" || c === "G1") this.lineOfMove.push(i);
    }
    this.totalMoves = this.lineOfMove.length;
    this.totalLines = this.lines.length;
    this._userReply = simOpts.onReply || null;
    this._seeking = false;
    this.sim = new PrinterSim({
      ...simOpts,
      onReply: (t) => {
        if (t.startsWith("ok")) { this.outstanding--; if (!this._seeking) this._feed(); }
        if (this._userReply) this._userReply(t);
      },
    });
    this.fed = 0;
    this.outstanding = 0;
  }

  reset() {
    this.sim.reset();
    this.fed = 0;
    this.outstanding = 0;
  }

  _feed() {
    while (this.fed < this.totalLines && this.outstanding < this.window) {
      const l = this.lines[this.fed++];
      this.outstanding++;
      if (!this.sim.feedLine(l)) { this.fed--; this.outstanding--; break; }
    }
  }

  /** Everything sent and executed. */
  get done() {
    return this.fed >= this.totalLines && this.sim.isIdle();
  }

  /** Advance by dt simulated seconds (already multiplied by the speed factor). */
  update(dt) {
    this._feed();
    this.sim.step(dt);
    this._feed();
    return this.getState();
  }

  getState() {
    const s = this.sim.getState();
    s.totalMoves = this.totalMoves;
    s.totalLines = this.totalLines;
    s.fraction = this.totalMoves ? Math.min(1, s.moveIndex / this.totalMoves) : this.done ? 1 : 0;
    s.done = this.done;
    return s;
  }

  /** Jump to the state right after the idx-th G0/G1 move (0 = cold start). Temperatures jump. */
  seekToMove(idx) {
    idx = Math.max(0, Math.min(this.totalMoves, Math.round(idx)));
    if (idx === 0) { this.reset(); return this.getState(); }
    const limit = idx === this.totalMoves ? this.totalLines : this.lineOfMove[idx - 1] + 1; // lines to send
    this.reset(); // always replay from the start: the same state (and simTime) for the same position
    const sim = this.sim;
    const keep = sim.opts.instantTemp;
    sim.opts.instantTemp = true;
    this._seeking = true;
    try {
      for (;;) {
        let fedNow = 0;
        while (this.fed < limit) {
          this.outstanding++;
          if (!sim.feedLine(this.lines[this.fed])) { this.outstanding--; break; }
          this.fed++;
          fedNow++;
        }
        const t = sim.runUntilIdle();
        if (this.fed >= limit && sim.isIdle()) break;
        if (fedNow === 0 && t === 0) break; // stuck: should not happen
      }
    } finally {
      this._seeking = false;
      sim.opts.instantTemp = keep;
    }
    return this.getState();
  }

  /** f in 0..1 of the G0/G1 moves. */
  seekFraction(f) {
    return this.seekToMove(Math.round(Math.max(0, Math.min(1, f)) * this.totalMoves));
  }
}
