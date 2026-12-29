// K5c: first-order extruder and bed heaters controlled through scheduled PWM.
import { KlipperMcuSim } from "./klipper-mcu-sim.js";
import { KlipperDriver } from "./klipper-driver.js";

function c32(c) { return ((c % 4294967296) + 4294967296) % 4294967296; }

export class Heater {
  constructor(name, oid, options, extruder) {
    const o = options || {};
    this.name = name; this.oid = oid;
    this.ambient = o.ambient === undefined ? 25 : o.ambient;
    this.gain = o.gain === undefined ? (extruder ? 300 : 120) : o.gain;
    this.tau = o.tau === undefined ? (extruder ? 60 : 180) : o.tau;
    this.minTemp = o.minTemp === undefined ? 0 : o.minTemp;
    this.maxTemp = o.maxTemp === undefined ? (extruder ? 250 : 130) : o.maxTemp;
    this.kp = o.kp === undefined ? 0.04 : o.kp;
    this.ki = o.ki === undefined ? 0.001 : o.ki;
    this.kd = o.kd === undefined ? 0.01 : o.kd;
    this.maxPower = o.maxPower === undefined ? 1 : o.maxPower;
    this.target = 0; this.integral = 0;
    this.previous = this.ambient; this.pwm = 0;
  }
}

export class KlipperThermal {
  // If sim and driver are supplied, they must be finalized and the two heater
  // outputs configured with KlipperThermal.configure(). Otherwise creates a
  // standalone simulated MCU with extruder oid 0 and bed oid 1.
  constructor(options = null) {
    const o = options || {};
    this.sim = o.sim || new KlipperMcuSim({ clockFreq: o.clockFreq || 16000000, strictTiming: true });
    this.driver = o.driver || new KlipperDriver(this.sim, o.driverOptions || null);
    const first = o.firstOid === undefined ? 0 : o.firstOid;
    this.extruder = new Heater("extruder", first, o.extruder, true);
    this.bed = new Heater("heater_bed", first + 1, o.bed, false);
    this.heaters = [this.extruder, this.bed];
    this.period = o.period === undefined ? 0.5 : o.period;
    this.lastControl = this.sim.clock;
    if (!(this.period > 0) || this.period > 2) throw new RangeError("Thermal control period must be > 0 and <= 2 seconds");
    this.cycle = Math.max(1, Math.round(this.sim.clockFreq * 0.1));
    if (!o.sim) {
      this.driver.command("allocate_oids", 2);
      KlipperThermal.configure(this.driver, 0);
      this.driver.command("finalize_config", 0);
      this.driver.flush();
    }
    for (let i = 0; i < 2; i++) {
      const h = this.heaters[i];
      this.sim.attachHeater(h.oid, h.ambient, h.gain, h.tau);
    }
  }

  static configure(driver, first) {
    const cycle = Math.max(1, Math.round(driver.sim.clockFreq * 0.1));
    const watchdog = Math.round(driver.sim.clockFreq * 3);
    driver.command("config_digital_out", first, 30, 0, 0, watchdog);
    driver.command("set_digital_out_pwm_cycle", first, cycle);
    driver.command("config_digital_out", first + 1, 31, 0, 0, watchdog);
    driver.command("set_digital_out_pwm_cycle", first + 1, cycle);
  }

  setTarget(heater, temperature) {
    const h = heater === 0 || heater === "extruder" ? this.extruder :
      heater === 1 || heater === "heater_bed" || heater === "bed" ? this.bed : null;
    if (!h) throw new RangeError("Unknown heater");
    if (!Number.isFinite(temperature) || (temperature !== 0 && (temperature < h.minTemp || temperature > h.maxTemp)))
      throw new RangeError("Requested temperature outside " + h.name + " limits");
    h.target = temperature;
    h.integral = 0;
    h.previous = this.sim.temperature(h.oid);
  }

  _control(dt) {
    const d = this.driver, sim = this.sim;
    this.lastControl = sim.clock;
    for (let i = 0; i < 2; i++) {
      const h = this.heaters[i];
      const t = sim.temperature(h.oid);
      if (t < h.minTemp || t > h.maxTemp) {
        sim.shutdown("Temperature out of range: " + h.name);
        throw new Error("Temperature out of range: " + h.name);
      }
      let pwm = 0;
      if (h.target > 0) {
        const error = h.target - t;
        const derivative = dt > 0 ? (t - h.previous) / dt : 0;
        const nextIntegral = Math.max(-1000, Math.min(1000, h.integral + error * dt));
        const base = (h.target - h.ambient) / h.gain + h.kp * error - h.kd * derivative;
        const candidate = base + h.ki * nextIntegral;
        if ((candidate >= 0 && candidate <= h.maxPower) ||
            (candidate > h.maxPower && error < 0) || (candidate < 0 && error > 0))
          h.integral = nextIntegral;
        pwm = Math.max(0, Math.min(h.maxPower, base + h.ki * h.integral));
      } else h.integral = 0;
      h.previous = t;
      h.pwm = pwm;
      const clock = sim.clock + Math.max(1, Math.round(sim.clockFreq * 0.02));
      d.command3("queue_digital_out", h.oid, c32(clock), Math.round(pwm * this.cycle));
    }
    d.flush();
  }

  // N2: periodic control while the driver streams motion.
  tick() {
    const dt = (this.sim.clock - this.lastControl) / this.sim.clockFreq;
    this._control(dt);
  }

  advance(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError("Invalid thermal duration");
    const end = this.sim.clock + Math.round(seconds * this.sim.clockFreq);
    while (this.sim.clock < end) {
      const step = Math.min(Math.max(1, Math.round(this.period * this.sim.clockFreq)), end - this.sim.clock);
      this._control(step / this.sim.clockFreq);
      this.driver.advanceTo(this.sim.clock + Math.max(0, Math.min(end, this.sim.clock + step) - this.sim.clock));
    }
  }

  wait(heater, timeout = 600, tolerance = 1) {
    const h = heater === 0 || heater === "extruder" ? this.extruder : this.bed;
    const end = this.sim.clock + Math.round(timeout * this.sim.clockFreq);
    while (Math.abs(this.sim.temperature(h.oid) - h.target) > tolerance) {
      if (this.sim.clock >= end) throw new Error("Timed out waiting for " + h.name);
      this.advance(Math.min(this.period, (end - this.sim.clock) / this.sim.clockFreq));
    }
    return this.sim.temperature(h.oid);
  }

  // M104/M109 extruder, M140/M190 bed, TURN_OFF_HEATERS.
  gcode(line, timeout = 600) {
    let s = String(line);
    const semi = s.indexOf(";");
    if (semi >= 0) s = s.slice(0, semi);
    s = s.trim().toUpperCase();
    if (s === "TURN_OFF_HEATERS") {
      this.setTarget(0, 0); this.setTarget(1, 0);
      this._control(0);
      return true;
    }
    let compact = s;
    const tokenEnd = compact.search(/\s/);
    const cmd = tokenEnd < 0 ? compact : compact.slice(0, tokenEnd);
    // Accept attached S/R parameters such as M104S200.
    const attached = /^M(104|109|140|190)([SR].*)$/.exec(cmd);
    let code = cmd;
    let rest = tokenEnd < 0 ? "" : compact.slice(tokenEnd + 1).trim();
    if (attached) { code = "M" + attached[1]; rest = attached[2] + " " + rest; }
    if (code !== "M104" && code !== "M109" && code !== "M140" && code !== "M190") return false;
    const heater = code === "M104" || code === "M109" ? 0 : 1;
    rest = rest.trim();
    if (rest) {
      const args = rest.split(/\s+/);
      let found = false;
      for (let k = 0; k < args.length; k++) {
        const a = args[k];
        if (a[0] === "S" || a[0] === "R") {
          let value = a.slice(1);
          if (!value && k + 1 < args.length) value = args[++k];
          if (value === "") throw new Error("Invalid heater command: " + s);
          this.setTarget(heater, Number(value));
          found = true;
        } else if (a[0] === "T" && a.length > 1 && Number(a.slice(1)) === 0) {
          // Single simulated extruder.
        } else throw new Error("Invalid heater command: " + s);
      }
      if (!found) throw new Error("Invalid heater command: " + s);
    }
    if (code === "M109" || code === "M190") {
      const h = this.heaters[heater];
      // A zero target turns the heater off; don't wait for an unreachable absolute zero.
      if (h.target !== 0) this.wait(heater, timeout);
    }
    return true;
  }
}
