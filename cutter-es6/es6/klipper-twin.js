// K5b: interactive digital twin with probed endstop homing and coordinate setup.
import { KlipperMcuSim } from "./klipper-mcu-sim.js";
import { KlipperDriver } from "./klipper-driver.js";
import { KlipperHost, stepDistance, roundSteps } from "./klipper-host.js";
import { KlipperThermal } from "./klipper-thermal.js";
import { anchorKinematics } from "./hinge-kinematics.js";
// N4c: call String.prototype methods directly; text.charCodeAt(i) boxes the primitive (2 slots per call in XS).
const ARRAY_ITERATOR = Array.prototype[Symbol.iterator];
const charCodeAt = String.prototype.charCodeAt, indexOf = String.prototype.indexOf, lastIndexOf = String.prototype.lastIndexOf;

function opt(o, a, b, fallback) {
  if (o[a] !== undefined) return o[a];
  if (o[b] !== undefined) return o[b];
  return fallback;
}
function finite(v, name) {
  if (v === undefined || v === "" || !Number.isFinite(Number(v)))
    throw new RangeError("Invalid " + name);
  return Number(v);
}
function axisName(i) { return i === 0 ? "x" : i === 1 ? "y" : "z"; }
function c32(c) { return ((c % 4294967296) + 4294967296) % 4294967296; }

function clean(line) {
  let s = String(line);
  const semi = s.indexOf(";");
  if (semi >= 0) s = s.slice(0, semi);
  s = s.replace(/\([^)]*\)/g, " ");
  const star = s.indexOf("*");
  if (star >= 0) {
    let cs = 0;
    for (let i = 0; i < star; i++) cs ^= charCodeAt.call(s, i) & 255;
    if (cs !== Number(s.slice(star + 1).trim())) throw new Error("G-code checksum mismatch");
    s = s.slice(0, star);
  }
  return s.trim().toUpperCase().replace(/^N\d+\s+/, "");
}
// N12: one reusable cursor per twin. Lines stay ranges of the input chunk; only
// lines that need the full _control path are copied into a substring.
class TwinLines {
  constructor(twin) {
    this.twin = twin;
    this.it = null; this.host = null;
    this.text = ""; this.cached = null;
    this.start = 0; this.end = 0; this.len = 0;
    this.hasChunk = false; this.done = true;
    this.single = false; this.pending = ""; this.arrayIndex = -1;
    this.result = { value: null, done: false };
  }
  open(source) {
    this.done = false; this.hasChunk = false;
    this.single = typeof source === "string";
    if (this.single) this.pending = source;
    else {
      const iterate = source[Symbol.iterator];
      this.arrayIndex = -1;
      if (iterate === ARRAY_ITERATOR && Array.isArray(source)) {
        this.it = source; this.arrayIndex = 0;
      } else {
        this.it = iterate.call(source);
        if (this.it === null || (typeof this.it !== "object" && typeof this.it !== "function"))
          throw new TypeError("Result of the Symbol.iterator method is not an object");
      }
    }
    this.advance();
  }
  clear() {
    this.it = null; this.host = null;
    this.text = ""; this.cached = null; this.pending = "";
    this.single = false; this.hasChunk = false; this.done = true;
    this.result.value = null;
  }
  advance() {
    this.cached = null;
    if (this.hasChunk && this.end < this.len) {
      this.start = this.end + 1;
    } else {
      let chunk;
      if (this.single) {
        chunk = this.pending; this.pending = ""; this.single = false;
      } else {
        if (this.it === null) { this.done = true; this.hasChunk = false; this.text = ''; return; }
        if (this.arrayIndex >= 0) {
          if (this.arrayIndex >= this.it.length) { this.done = true; this.hasChunk = false; this.text = ""; return; }
          chunk = this.it[this.arrayIndex++];
        } else {
          const r = this.it.next();
          if (r === null || (typeof r !== "object" && typeof r !== "function"))
            throw new TypeError("Iterator result is not an object");
          if (r.done) { this.done = true; this.hasChunk = false; this.text = ""; return; }
          chunk = r.value;
        }
      }
      try {
        this.text = String(chunk);
      } catch (e) {
        const it = this.arrayIndex < 0 ? this.it : null;
        if (it !== null) {
          try { const close = it.return; if (close != null) close.call(it); } catch (ignored) { }
        }
        throw e;
      }
      this.start = 0;
      this.len = lastIndexOf.call(this.text, ""); // N17: string length without boxing in XS.
      this.hasChunk = true;
    }
    const end = indexOf.call(this.text, "\n", this.start);
    this.end = end < 0 ? this.len : end;
  }
  control(checkOnly) {
    const twin = this.twin;
    if (twin._fastControl(this.text, checkOnly, this.start, this.end) >= 0) return false;
    if (this.cached === null)
      this.cached = this.start === 0 && this.end === this.len ? this.text : this.text.slice(this.start, this.end);
    return twin._control(this.cached, checkOnly);
  }
  [Symbol.iterator]() { return this; }
  next() {
    const twin = this.twin, h = this.host, r = this.result;
    while (!this.done && !this.control(true)) {
      const text = this.text, start = this.start, end = this.end, len = this.len;
      let cached = this.cached;
      this.advance();
      if (twin.requireHomed && twin._fastControl(text, false, start, end) < 0) {
        if (cached === null) cached = start === 0 && end === len ? text : text.slice(start, end);
        twin._control(cached, false);
      }
      if (h._parseLine(text, start, end) !== 0) {
        r.value = h.input; r.done = false;
        return r;
      }
    }
    r.value = null; r.done = true;
    return r;
  }
}

class TwinAxis {
  constructor(i, cfg, initial) {
    this.name = axisName(i);
    const def = i === 2 ? 8 : 40;
    this.dist = stepDistance(
      opt(cfg, "rotationDistance", "rotation_distance", def),
      cfg.microsteps === undefined ? 16 : cfg.microsteps,
      opt(cfg, "fullStepsPerRotation", "full_steps_per_rotation", 200),
      opt(cfg, "gearRatio", "gear_ratio", 1));
    // Default switches are at the positive travel limit, away from [0, 0, 0].
    this.positionEndstop = finite(opt(cfg, "positionEndstop", "position_endstop", 200), "position_endstop");
    this.min = finite(opt(cfg, "positionMin", "position_min", Math.min(0, this.positionEndstop)), "position_min");
    this.max = finite(opt(cfg, "positionMax", "position_max", Math.max(200, this.positionEndstop)), "position_max");
    const inferred = this.positionEndstop > (this.min + this.max) / 2;
    this.positive = !!opt(cfg, "homingPositiveDir", "homing_positive_dir", inferred);
    this.speed = finite(opt(cfg, "homingSpeed", "homing_speed", i === 2 ? 10 : 50), "homing_speed");
    if (this.speed <= 0) throw new RangeError("homing_speed must be positive");
    this.retract = finite(opt(cfg, "homingRetractDist", "homing_retract_dist", 5), "homing_retract_dist");
    if (this.retract <= 0) throw new RangeError("homing_retract_dist must be positive");
    this.activeLow = !!opt(cfg, "activeLow", "active_low", false);
    this.physical = finite(opt(cfg, "physicalEndstop", "physical_endstop", this.positionEndstop), "physical_endstop");
    this.offset = initial;
    this.workOffset = 0;
    this.homed = false;
  }
}

// N5b: host-side view of the twin's cable kinematics: stepper positions relative to the
// cable offsets that SET_KINEMATIC_POSITION assigns (sim step count * step distance).
class KinematicsOffset {
  constructor(kin) {
    this.kin = kin; this.off0 = 0; this.off1 = 0;
    // N8: evaluate one cable at a time when the kinematics offers stepperPosition (HingeKinematics does).
    this.one = typeof kin.stepperPosition === "function";
  }
  inverse(x, y, out) {
    this.kin.inverse(x, y, out);
    out[0] -= this.off0; out[1] -= this.off1;
    return out;
  }
  stepperPosition(i, x, y) {
    const v = this.one ? this.kin.stepperPosition(i, x, y) : this.kin.inverse(x, y, [0, 0])[i];
    return v - (i === 0 ? this.off0 : this.off1);
  }
}

const SEGMENT_OPTIONS = Object.freeze("maxVelocity max_velocity maxAccel max_accel squareCornerVelocity square_corner_velocity minimumCruiseRatio minimum_cruise_ratio maxZVelocity max_z_velocity maxZAccel max_z_accel lookahead clockFreq clock_freq maxError max_error extruder compressBuffer x y z e sequence releaseTime release_time onStep segment kinematics kinSegment bounds".split(" "));

export class KlipperTwin {
  // Initial coordinates are assigned without moving. Bare SET_KINEMATIC_POSITION
  // assigns [100, 100, 30] and marks xyz homed, as Richard's manual setup does.
  constructor(options = null) {
    const o = options || {};
    const initial = o.initialPosition || [100, 100, 30];
    if (initial.length !== 3) throw new RangeError("initialPosition requires three coordinates");
    this.options = o;
    // N5b: optional nonlinear XY kinematics (e.g. HingeKinematics: steppers 0/1 drive cables).
    // X/Y then have no endstops (use SET_KINEMATIC_POSITION); Z and E stay Cartesian.
    this.kin = null; this.kinView = null;
    if (o.kinematics) {
      const k = o.kinematics;
      if (typeof k.inverse !== "function" || typeof k.forward !== "function")
        throw new TypeError("kinematics must have inverse(x, y, out) and forward(a, b, gx, gy, out)");
      this.kin = k; this.kinView = new KinematicsOffset(k);
      this.kinX = finite(initial[0], "initial position"); this.kinY = finite(initial[1], "initial position");
      this.kinOut = [0, 0];
      k.inverse(this.kinX, this.kinY, this.kinOut);
      this.kinView.off0 = this.kinOut[0]; this.kinView.off1 = this.kinOut[1];
    }
    this.axes = new Array(3);
    for (let i = 0; i < 3; i++)
      this.axes[i] = new TwinAxis(i, (i === 0 ? o.x : i === 1 ? o.y : o.z) || {}, finite(initial[i], "initial position"));
    if (this.kin !== null) { this.axes[0].offset = 0; this.axes[1].offset = 0; } // N5b: machine X/Y come from the cables
    this.axisCount = o.extruder === false ? 3 : 4;
    this.sim = new KlipperMcuSim({
      clockFreq: o.clockFreq || 16000000,
      initialClock: o.initialClock || 0,
      moveCount: o.moveCount || o.move_count || 1024,
      strictTiming: true,
      exactEndstops: true
    });
    this.driver = new KlipperDriver(this.sim, o.driver || null);
    this.endstopBase = this.axisCount;
    this.trsync = this.axisCount + 3;
    this.extraOidBase = this.axisCount + 4;
    this.feed = o.feed || 1500;
    this.absXYZ = true; this.absE = true;
    this.extruderOffset = 0;
    this.homingCount = 0; this.skippedHoming = 0;
    this.requireHomed = !!o.requireHomed;
    this._plannedMoves = null; this._stepBuffers = null;
    this._segmentHost = null; this._hostOptions = null; this._hostBounds = null;
    this.skipHomed = o.skipHomed !== false;
    this.running = false;
    this._lines = null;
    const d = this.driver;
    this.thermal = null;
    const extra = (o.extraOids || 0) + (o.thermal ? 2 : 0);
    d.command("allocate_oids", this.extraOidBase + extra);
    for (let i = 0; i < this.axisCount; i++) d.command("config_stepper", i, 2 * i + 1, 2 * i + 2, 0, 2);
    for (let i = 0; i < 3; i++) d.command("config_endstop", this.endstopBase + i, 20 + i, 1);
    d.command("config_trsync", this.trsync);
    d.flush();
    for (let i = this.kin !== null ? 2 : 0; i < 3; i++) {
      const a = this.axes[i];
      const threshold = roundSteps((a.physical - a.offset) / a.dist);
      this.sim.linkEndstop(this.endstopBase + i, i, threshold, a.positive ? 1 : -1, a.activeLow);
    }
    if (o.initialHomed) for (let i = 0; i < 3; i++) this.axes[i].homed = true;
    this.finalized = false;
    if (o.thermal) {
      KlipperThermal.configure(d, this.extraOidBase + (o.extraOids || 0));
    }
    // Additional devices can be configured before finalize(); by default finalize now.
    if (!o.deferFinalize) this.finalize();
    if (o.thermal && this.finalized) this._attachThermal();
  }

  finalize() {
    if (this.finalized) return;
    this.driver.command("finalize_config", 0);
    this.driver.flush();
    this.finalized = true;
    if (this.options.thermal && !this.thermal) this._attachThermal();
  }
  _attachThermal() {
    const o = this.options;
    const cfg = typeof o.thermal === "object" ? Object.assign({}, o.thermal) : {};
    cfg.sim = this.sim; cfg.driver = this.driver;
    cfg.firstOid = this.extraOidBase + (o.extraOids || 0);
    const thermal = this.thermal = new KlipperThermal(cfg);
    // N2: keep heater control (and the MCU heater watchdog) alive during long moves.
    this.driver.setTicker(() => thermal.tick(), thermal.period);
  }

  get homedAxes() {
    let s = "";
    for (let i = 0; i < 3; i++) if (this.axes[i].homed) s += axisName(i);
    return s;
  }
  raw(axis) {
    if (this.kin !== null && axis < 2) return this._kinXY(axis);
    return this.sim.position(axis) * this.axes[axis].dist;
  }
  // N5b: Cartesian machine X/Y from the cable step counts (forward kinematics, last XY as guess).
  _kinXY(axis) {
    const v = this.kinView, out = this.kinOut;
    const a = this.sim.position(0) * this.axes[0].dist + v.off0;
    const b = this.sim.position(1) * this.axes[1].dist + v.off1;
    this.kin.forward(a, b, this.kinX, this.kinY, out, 20, 1e-9);
    if (!Number.isFinite(out[0]) || !Number.isFinite(out[1])) throw new RangeError("Forward kinematics failed");
    this.kinX = out[0]; this.kinY = out[1];
    return axis === 0 ? out[0] : out[1];
  }
  machinePosition(axis) { return this.raw(axis) + this.axes[axis].offset; }
  position(axis) { return this.machinePosition(axis) - this.axes[axis].workOffset; }

  // Set the coordinate reference without commanding any motor movement.
  setKinematicPosition(x = 100, y = 100, z = 30, setHomed = "xyz", clearHomed = "") {
    x = finite(x, "X"); y = finite(y, "Y"); z = finite(z, "Z");
    this.driver.finish();
    for (let i = 0; i < 3; i++) {
      const v = i === 0 ? x : i === 1 ? y : z;
      const a = this.axes[i];
      const logical = this.position(i);
      // Preserve unrelated work offsets only for axes whose value is unchanged.
      if (v !== logical) {
        a.offset = this.kin !== null && i < 2 ? 0 : v - this.raw(i);
        a.workOffset = 0;
      }
    }
    if (this.kin !== null) {
      // Machine XY = logical XY + work offsets; re-anchor the cables there without moving.
      const mx = x + this.axes[0].workOffset, my = y + this.axes[1].workOffset;
      const out = this.kinOut;
      this.kin.inverse(mx, my, out);
      this.kinView.off0 = out[0] - this.sim.position(0) * this.axes[0].dist;
      this.kinView.off1 = out[1] - this.sim.position(1) * this.axes[1].dist;
      this.kinX = mx; this.kinY = my;
    }
    for (let i = 0; i < 3; i++) {
      const n = axisName(i);
      if (setHomed.indexOf(n) >= 0) this.axes[i].homed = true;
      if (clearHomed.indexOf(n) >= 0) this.axes[i].homed = false;
    }
  }

  _moveAxis(axis, steps, speed) {
    if (!steps) return this.driver.clock;
    const d = this.driver, f = this.sim.clockFreq;
    const start = d.clock + Math.round(0.03 * f);
    const interval = Math.max(1, Math.round(f * this.axes[axis].dist / speed));
    d.command("reset_step_clock", axis, c32(start));
    d.command("set_next_step_dir", axis, steps > 0 ? 1 : 0);
    let remaining = Math.abs(steps);
    while (remaining > 0) {
      if (d.homingStopped) break;
      const count = Math.min(remaining, 256);
      d.command("queue_step", axis, interval, count, 0);
      remaining -= count;
    }
    return start + Math.abs(steps) * interval;
  }

  _triggered(axis) {
    const d = this.driver;
    d.query("endstop_query_state", this.endstopBase + axis);
    const a = this.axes[axis];
    return d.endstopValue === (a.activeLow ? 0 : 1);
  }

  homeAxis(axis) {
    if (!Number.isInteger(axis) || axis < 0 || axis > 2) throw new RangeError("Invalid homing axis");
    if (this.kin !== null && axis < 2) throw new Error("Cannot home " + axisName(axis) + " with cable kinematics; use SET_KINEMATIC_POSITION");
    this.finalize();
    const d = this.driver, a = this.axes[axis], f = this.sim.clockFreq;
    d.finish();
    a.homed = false;
    const dir = a.positive ? 1 : -1;
    if (this._triggered(axis)) {
      this._moveAxis(axis, -dir * Math.max(1, Math.ceil(a.retract / a.dist)), a.speed);
      d.finish();
      if (this._triggered(axis)) throw new Error("Endstop " + a.name + " still triggered after retract");
    }

    const travel = Math.max(1, a.max - a.min + 5);
    const steps = Math.ceil(travel / a.dist);
    const interval = Math.max(2, Math.round(f * a.dist / a.speed));
    const duration = steps * interval;
    if (duration >= 2147483648) throw new RangeError("Homing duration exceeds MCU clock range");
    const start = d.clock + Math.round(0.02 * f);
    const endstop = this.endstopBase + axis;
    d.trsyncReason = 0;
    d.command("trsync_start", this.trsync, 0, 0, 2);
    d.command("stepper_stop_on_trigger", axis, this.trsync);
    d.command("endstop_home", endstop, c32(start), 0, 1,
      Math.max(1, Math.floor(interval / 2)), a.activeLow ? 0 : 1, this.trsync, 1);
    d.command("trsync_set_timeout", this.trsync, c32(start + Math.round(0.04 * f) + duration));
    d.flush();
    d.beginHoming(axis, this.trsync);
    try {
      const end = this._moveAxis(axis, dir * steps, f * a.dist / interval);
      d.flush();
      while (!d.homingStopped && d.clock < end + Math.round(0.05 * f)) {
        // Advance in bounded intervals to receive the trigger promptly.
        const next = Math.min(end + Math.round(0.05 * f), d.clock + Math.round(0.01 * f));
        d.advanceTo(next);
      }
      d.advance(0.005 + 2 * d.latency / f);
      d.flush();
    } finally {
      d.endHoming();
    }
    const reason = d.trsyncReason;
    d.command("endstop_home", endstop, 0, 0, 0, 0, 0, 0, 0);
    d.command("trsync_trigger", this.trsync, 3);
    d.flush();
    if (reason !== 1) {
      // Ensure motion has stopped before reporting failure.
      d.finish();
      throw new Error("No trigger on " + a.name + " after full movement");
    }
    d.query("stepper_get_position", axis);
    const stopped = d.stepperPosition;
    a.offset = a.positionEndstop - stopped * a.dist;
    a.workOffset = 0;
    a.homed = true;
    this.homingCount++;
    d.command("reset_step_clock", axis, c32(d.clock));
    d.flush();
    return true;
  }

  // mask: bit 0 = X, bit 1 = Y, bit 2 = Z.
  home(mask = 7, force = false) {
    if (!force && this.skipHomed && this.homedAxes === "xyz") {
      this.skippedHoming++;
      return false;
    }
    // Probe X, then Y, then Z, one axis at a time.
    for (let i = 0; i < 3; i++) if (mask & (1 << i)) this.homeAxis(i);
    return true;
  }

  _control(line, checkOnly = false) {
    // N4c: zero-alloc fast path for plain G lines (no N, comment parens or checksum).
    const fast = typeof line === "string" ? this._fastControl(line, checkOnly) : -1;
    if (fast >= 0) return false;
    const s0 = String(line).trim();
    if (!s0 || charCodeAt.call(s0, 0) === 59) return false;
    // Normal motion lines are passed unchanged to KlipperHost.
    const s = clean(s0);
    if (!s) return false;
    const parts = s.split(/\s+/);
    let cmd = parts[0];
    let rest = parts.slice(1);
    if (/^G0*28(?:[XYZ].*)?$/.test(cmd)) {
      if (cmd.length > 3 && !/^G0*28$/.test(cmd)) {
        const m = cmd.match(/^G0*28/);
        rest.unshift(cmd.slice(m[0].length));
      }
      cmd = "G28";
    }
    if (this.options.thermal && (/^M(104|109|140|190)(?:\s|$)/.test(cmd) || cmd === "TURN_OFF_HEATERS")) {
      if (!checkOnly) {
        this.driver.finish();
        this.thermal.gcode(s);
      }
      return true;
    }
    if (cmd !== "G28" && cmd !== "SET_KINEMATIC_POSITION" &&
        cmd !== "SET_KIN_XYZ100" && cmd !== "SET_KIN_HOME") {
      if (!checkOnly && this.requireHomed && /^(G0*1|G0)([XYZEF].*)?$/.test(cmd)) {
        if (!this._canMove(s)) throw new Error("Must home axis first");
      }
      return false;
    }
    if (checkOnly) return true;
    if (cmd === "G28") {
      let mask = 0;
      for (const token of rest) {
        const matches = token.match(/[XYZ]/g);
        if (!matches || !/^(?:[XYZ](?:[-+]?\d*\.?\d*)?)+$/.test(token))
          throw new Error("Invalid G28 argument: " + token);
        for (const ch of matches) mask |= ch === "X" ? 1 : ch === "Y" ? 2 : 4;
      }
      this.home(mask || 7);
      return true;
    }
    if (cmd === "SET_KIN_XYZ100") { this.setKinematicPosition(100, 100, 100); return true; }
    if (cmd === "SET_KIN_HOME") { this.setKinematicPosition(100, 100, 0.125); return true; }
    if (!rest.length) { this.setKinematicPosition(100, 100, 30); return true; }
    let x = this.position(0), y = this.position(1), z = this.position(2);
    let setHomed = "xyz", clearHomed = "";
    for (const token of rest) {
      const eq = token.indexOf("=");
      if (eq < 1) throw new Error("Invalid SET_KINEMATIC_POSITION argument: " + token);
      const key = token.slice(0, eq), value = token.slice(eq + 1);
      if (key === "X") x = finite(value, "X");
      else if (key === "Y") y = finite(value, "Y");
      else if (key === "Z") z = finite(value, "Z");
      else if (key === "SET_HOMED") setHomed = value.toLowerCase();
      else if (key === "CLEAR" || key === "CLEAR_HOMED") clearHomed = value.toLowerCase();
      else throw new Error("Unknown SET_KINEMATIC_POSITION parameter: " + key);
    }
    this.setKinematicPosition(x, y, z, setHomed, clearHomed);
    return true;
  }

  // Returns 0 when line is a plain G command other than G28 that _control would
  // pass through (after the homing check when !checkOnly), -1 for the full path.
  _fastControl(line, checkOnly, i = 0, n = line.length) {
    while (i < n) { const w = charCodeAt.call(line, i); if (w !== 32 && (w < 9 || w > 13)) break; i++; }
    if (i >= n) return -1;
    let c = charCodeAt.call(line, i);
    if (c !== 71 && c !== 103) return -1;
    const first = i++;
    let digits = 0, value = 0;
    while (i < n && digits < 6) {
      const d = charCodeAt.call(line, i);
      if (d < 48 || d > 57) break;
      value = value * 10 + d - 48; digits++; i++;
    }
    if (!digits || digits >= 6 || value === 28) return -1;
    let mask = 0;
    for (let j = first + 1; j < n; j++) {
      const d = charCodeAt.call(line, j);
      if (d === 59) break;
      if (d === 40 || d === 42 || d > 126 || (d < 32 && (d < 9 || d > 13))) return -1;
      const u = d >= 97 && d <= 122 ? d - 32 : d;
      if (u === 88) mask |= 1; else if (u === 89) mask |= 2; else if (u === 90) mask |= 4;
    }
    if (checkOnly || !this.requireHomed) return 0;
    // /^(G0*1|G0)([XYZEF].*)?$/ on the first token.
    if (value !== (digits === 1 && charCodeAt.call(line, first + 1) === 48 ? 0 : 1)) return 0;
    if (value === 0 && digits !== 1) return 0;
    if (i < n) {
      let u = charCodeAt.call(line, i);
      if (u >= 97 && u <= 122) u -= 32;
      if (u !== 32 && (u < 9 || u > 13) && u !== 59 && u !== 88 && u !== 89 && u !== 90 && u !== 69 && u !== 70) return 0;
    }
    for (let k = 0; k < 3; k++)
      if ((mask & (1 << k)) && !this.axes[k].homed) throw new Error("Must home axis first");
    return 0;
  }

  _canMove(s) {
    for (let i = 0; i < 3; i++) {
      const ch = i === 0 ? "X" : i === 1 ? "Y" : "Z";
      if (s.indexOf(ch, 1) >= 0 && !this.axes[i].homed) return false;
    }
    return true;
  }

  _host(reuse = false) {
    let o;
    if (reuse) {
      // N13: copy only the options read by KlipperHost into one reusable object.
      if (this._hostOptions === null) this._hostOptions = {};
      o = this._hostOptions;
      const src = this.options;
      for (let i = 0; i < SEGMENT_OPTIONS.length; i++) {
        const k = SEGMENT_OPTIONS[i];
        o[k] = src[k];
      }
    } else o = Object.assign({}, this.options);
    o.configure = false;
    o.dictionary = this.sim.dict;
    o.clockFreq = this.sim.clockFreq;
    o.startClock = this.driver.clock + Math.round(0.1 * this.sim.clockFreq);
    o.feed = this.feed;
    if (this.kinView !== null) o.kinematics = this.kinView;
    if (this.options.checkBounds) {
      const a = this.axes;
      // Host coordinates are raw (steps * dist); Klipper limits are toolhead coordinates.
      if (reuse) {
        let b = this._hostBounds;
        if (b === null) b = this._hostBounds = { min: [0, 0, 0], max: [0, 0, 0] };
        for (let i = 0; i < 3; i++) { b.min[i] = a[i].min - a[i].offset; b.max[i] = a[i].max - a[i].offset; }
        o.bounds = b;
      } else o.bounds = { min: [a[0].min - a[0].offset, a[1].min - a[1].offset, a[2].min - a[2].offset],
        max: [a[0].max - a[0].offset, a[1].max - a[1].offset, a[2].max - a[2].offset] };
    }
    // N4d: segments run one after another, so each new host reuses the previous
    // host's planner records and step buffers (~25 KB on ESP32) instead of reallocating.
    o.plannedMoves = this._plannedMoves; o.stepBuffers = this._stepBuffers;
    let h = reuse ? this._segmentHost : null;
    // A failed reset must not leave a partially initialized host cached.
    if (reuse) this._segmentHost = null;
    if (h !== null && !h.running && !o.sequence && h.axisCount === (o.extruder === false ? 3 : 4)) h._init(o, true);
    else h = new KlipperHost(o);
    if (reuse && !o.sequence) this._segmentHost = h;
    if (this._plannedMoves === null) {
      this._plannedMoves = h.planner.queue;
      this._stepBuffers = new Array(h.axisCount);
      for (let i = 0; i < h.axisCount; i++) this._stepBuffers[i] = h.axes[i].comp.times;
    }
    const ex = this.axisCount > 3 ? this.sim.position(3) * h.axes[3].stepDist : 0;
    h.setInitialState(
      this.position(0), this.position(1), this.position(2), ex - this.extruderOffset,
      this.raw(0) - this.position(0), this.raw(1) - this.position(1),
      this.raw(2) - this.position(2), this.extruderOffset);
    for (let i = 0; i < this.axisCount; i++) {
      h.axes[i].position = this.sim.position(i);
      h.axes[i].target = this.sim.position(i);
    }
    h.absXYZ = this.absXYZ; h.absE = this.absE;
    return h;
  }

  _save(h) {
    this.feed = h.feed;
    this.absXYZ = h.absXYZ; this.absE = h.absE;
    for (let i = 0; i < 3; i++) {
      const off = i === 0 ? h.ox : i === 1 ? h.oy : h.oz;
      this.axes[i].workOffset = this.axes[i].offset + off;
    }
    this.extruderOffset = h.oe;
  }

  // Streaming execution. Homing and coordinate commands are synchronization barriers.
  gcode(source) {
    if (this.running) throw new Error("KlipperTwin is already running");
    this.finalize();
    this.running = true;
    try {
      let lines = this._lines;
      if (!lines) lines = this._lines = new TwinLines(this);
      lines.open(source);
      while (!lines.done) {
        if (lines.control(true)) {
          lines.control(false);
          lines.advance();
          continue;
        }
        const h = this._host(true);
        lines.host = h;
        this.driver.run(h, lines, true);
        this._save(h);
      }
    } finally {
      this.running = false;
      if (this._lines) this._lines.clear();
    }
    return this;
  }
}

// N5c: Klipper printer.cfg -> KlipperTwin options. Sections become plain objects of
// lower-case keys to raw strings; indented lines continue the previous value.
export function parsePrinterConfig(text) {
  const out = {};
  let sec = null, key = null;
  const lines = String(text).split("\n");
  for (let n = 0; n < lines.length; n++) {
    let line = lines[n];
    if (line.length && line.charCodeAt(line.length - 1) === 13) line = line.slice(0, -1);
    const t = line.trim();
    if (t.startsWith("#*#")) break; // SAVE_CONFIG block
    if (!t.length || t[0] === "#" || t[0] === ";") continue;
    if (t[0] === "[") {
      const end = t.indexOf("]");
      if (end < 0) throw new Error("Bad section header on line " + (n + 1));
      sec = t.slice(1, end).trim().toLowerCase();
      key = null;
      if (out[sec] === undefined) out[sec] = {};
      continue;
    }
    if (sec === null) throw new Error("Option outside a section on line " + (n + 1));
    const cut = (s) => { const h = s.search(/\s[#;]/); return (h >= 0 ? s.slice(0, h) : s).trim(); };
    if ((line[0] === " " || line[0] === "\t") && key !== null) {
      const v = cut(t);
      out[sec][key] = out[sec][key] ? out[sec][key] + "\n" + v : v;
      continue;
    }
    const m = /^([^:=]+?)\s*[:=]\s*(.*)$/.exec(t);
    if (!m) throw new Error("Bad option on line " + (n + 1));
    key = m[1].trim().toLowerCase();
    out[sec][key] = cut(m[2]);
  }
  return out;
}

function cfgNumber(s, k, name) {
  const v = Number(s[k]);
  if (s[k] === "" || !Number.isFinite(v)) throw new RangeError("Bad number for " + name + " " + k + ": " + s[k]);
  return v;
}
function gearRatio(s) {
  if (!s) return 1;
  let r = 1;
  for (const part of s.split(",")) {
    const ab = part.split(":");
    if (ab.length !== 2) throw new RangeError("Bad gear_ratio: " + s);
    r *= Number(ab[0]) / Number(ab[1]);
  }
  if (!Number.isFinite(r) || r <= 0) throw new RangeError("Bad gear_ratio: " + s);
  return r;
}
function configKeys(keys) {
  return Object.freeze(keys.split(" ").map(k => Object.freeze([k, k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())])));
}
const STEPPER_KEYS = configKeys("rotation_distance microsteps full_steps_per_rotation position_endstop position_min position_max homing_speed homing_retract_dist");
const PRINTER_KEYS = configKeys("max_velocity max_accel square_corner_velocity minimum_cruise_ratio max_z_velocity max_z_accel");

// Twin options from printer.cfg text (or parsePrinterConfig output). Supports
// kinematics: cartesian and hingebot (stepper_x/stepper_y "anchor", capstan
// circumference = rotation_distance, as klippy/kinematics/hingebot.py). extra overrides.
export function twinOptionsFromConfig(cfg, extra = null) {
  const c = typeof cfg === "string" ? parsePrinterConfig(cfg) : cfg;
  const p = c.printer;
  if (!p) throw new Error("printer.cfg has no [printer] section");
  const kind = (p.kinematics || "cartesian").toLowerCase();
  const o = {};
  for (const [k, ok] of PRINTER_KEYS) if (p[k] !== undefined) o[ok] = cfgNumber(p, k, "printer");
  const names = ["stepper_x", "stepper_y", "stepper_z", "extruder"];
  for (let i = 0; i < 4; i++) {
    const s = c[names[i]];
    if (!s) { if (i === 3) { o.extruder = false; continue; } throw new Error("printer.cfg has no [" + names[i] + "]"); }
    const a = {};
    for (const [k, ok] of STEPPER_KEYS) if (s[k] !== undefined) a[ok] = cfgNumber(s, k, names[i]);
    if (s.gear_ratio !== undefined) a.gearRatio = gearRatio(s.gear_ratio);
    if (s.homing_positive_dir !== undefined) a.homingPositiveDir = /^(true|1|yes)$/i.test(s.homing_positive_dir);
    o[i === 0 ? "x" : i === 1 ? "y" : i === 2 ? "z" : "e"] = a;
  }
  if (kind === "hingebot") {
    const ax = cfgNumber(c.stepper_x, "anchor", "stepper_x"), ay = cfgNumber(c.stepper_y, "anchor", "stepper_y");
    if (o.x.rotationDistance === undefined || o.y.rotationDistance === undefined) throw new Error("hingebot needs rotation_distance (capstan circumference) for stepper_x and stepper_y");
    o.kinematics = anchorKinematics(ax, ay, o.x.rotationDistance, o.y.rotationDistance);
    // klippy/kinematics/hingebot.py limits.
    o.x.positionMin = -Math.abs(ax); o.x.positionMax = Math.abs(ax);
    o.y.positionMin = -Math.abs(ay); o.y.positionMax = Math.abs(ay);
    o.z.positionMin = -1; o.z.positionMax = 1000;
  } else if (kind !== "cartesian") throw new Error("Unsupported kinematics: " + kind);
  o.checkBounds = true;
  if (extra) Object.assign(o, extra);
  return o;
}
