// K5c: scheduled heater PWM and thermal control.
import { KlipperThermal } from "../../es6/klipper-thermal.js";
import { KlipperTwin } from "../../es6/klipper-twin.js";
const log = typeof print === "function" ? print : console.log;
let n = 0, fails = 0;
function ok(c, m) { if (c) n++; else { fails++; log("FAIL: " + m); } }
function near(a, b, m, eps = 1e-7) { ok(Number.isFinite(a) && Math.abs(a-b) <= eps, m+" ("+a+" vs "+b+")"); }

{
  const h = new KlipperThermal();
  const s = h.sim, d = h.driver;
  near(s.temperature(0), 25, "initial ambient");
  d.command("queue_digital_out", 0, s.clockFreq, h.cycle);
  d.flush();
  d.advanceTo(s.clockFreq - 1);
  near(s.temperature(0), 25, "PWM waits for scheduled clock");
  d.advanceTo(2 * s.clockFreq);
  near(s.temperature(0), 25 + 300 * (1 - Math.exp(-1 / 60)), "first-order heating");
  d.advanceTo(5 * s.clockFreq);
  near(s.oids[0].duty, 0, "heater watchdog turns output off");
  const peak = s.temperature(0);
  d.advance(10);
  near(s.temperature(0), 25 + (peak - 25) * Math.exp(-10 / 60), "first-order cooling");
}
{
  const t = new KlipperTwin({ thermal: true });
  t.gcode(["SET_KINEMATIC_POSITION", "M104 S210", "M140 S60", "M109 S210", "M190 S60"]);
  const h = t.thermal, s = t.sim;
  let maxE = 0, maxB = 0;
  for (let i = 0; i < 120; i++) {
    h.advance(1);
    maxE = Math.max(maxE, s.temperature(h.extruder.oid));
    maxB = Math.max(maxB, s.temperature(h.bed.oid));
  }
  near(s.temperature(h.extruder.oid), 210, "extruder reaches target", 1);
  near(s.temperature(h.bed.oid), 60, "bed reaches target", 1);
  ok(maxE < 225 && maxB < 70, "limited overshoot");
  ok(s.oids[h.extruder.oid].duty >= 0 && s.oids[h.extruder.oid].duty <= 1, "PWM bounded");
  log("thermal: extruder " + s.temperature(h.extruder.oid).toFixed(2) +
      " C, bed " + s.temperature(h.bed.oid).toFixed(2) +
      " C, elapsed " + (s.clock / s.clockFreq).toFixed(1) + " s");
  t.gcode(["G1 X101 F1200"]);
  ok(s.position(0) === 80, "motion coexists with heaters");

  let rejected = false;
  try { t.gcode(["M104 S300"]); } catch (e) { rejected = true; }
  ok(rejected, "out of range target rejected");

  t.gcode(["TURN_OFF_HEATERS"]);
  h.advance(1);
  near(s.oids[h.extruder.oid].duty, 0, "extruder off");
  near(s.oids[h.bed.oid].duty, 0, "bed off");
  ok(s.temperature(h.extruder.oid) < 210, "extruder cools after off");

  h.setTarget(0, 200);
  h.advance(2);
  s.shutdown("Command request");
  near(s.oids[h.extruder.oid].duty, 0, "shutdown disables heater");
}
{
  const h = new KlipperThermal();
  h.setTarget(1, 60);
  let timedOut = false;
  try { h.wait(1, 2); } catch (e) { timedOut = e.message.includes("Timed out"); }
  ok(timedOut, "temperature wait timeout");
  h.sim.oids[0].temperature = 260;
  let stopped = false;
  try { h.advance(1); } catch (e) { stopped = e.message.includes("Temperature out of range"); }
  ok(stopped && h.sim.shutdownReason !== null, "overtemperature shutdown");
}
{
  // N2: heater control keeps running (no 3 s watchdog cut-off) during long moves.
  const t = new KlipperTwin({ thermal: true });
  t.gcode(["SET_KINEMATIC_POSITION", "M104 S210", "M140 S60", "M109 S210", "M190 S60"]);
  const s = t.sim, h = t.thermal, c0 = s.clock;
  let minE = Infinity, minB = Infinity;
  const probe = function* () {
    for (const line of ["G1 X150 F60", "G1 Y150 F120", "G1 X100 Y100 F300"]) {
      minE = Math.min(minE, s.temperature(h.extruder.oid)); minB = Math.min(minB, s.temperature(h.bed.oid));
      yield line;
    }
  };
  t.gcode(probe());
  const secs = (s.clock - c0) / s.clockFreq;
  ok(secs > 80, "long moves took " + secs.toFixed(1) + " s");
  near(s.temperature(h.extruder.oid), 210, "extruder held during long moves", 1);
  near(s.temperature(h.bed.oid), 60, "bed held during long moves", 1);
  ok(minE > 205 && minB > 57, "no heater dropout while streaming (" + minE.toFixed(2) + ", " + minB.toFixed(2) + ")");
  ok(s.shutdownReason === null && s.oids[h.extruder.oid].duty > 0, "heater output still active");
  near(t.position(0), 100, "X back at 100", 1e-6);
  near(t.position(1), 100, "Y back at 100", 1e-6);
}
log((fails ? "FAIL" : "PASS") + " test-klipper-thermal: " + n + " checks, " + fails + " failures");
if (fails) throw new Error("test-klipper-thermal failed");
