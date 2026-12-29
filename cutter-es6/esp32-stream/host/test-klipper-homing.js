// K5b: probed homing, G28 macro, and SET_KINEMATIC_POSITION.
import { KlipperTwin } from "../../es6/klipper-twin.js";
const log = typeof print === "function" ? print : console.log;
let n = 0, fails = 0;
function ok(c, m) { if (c) n++; else { fails++; log("FAIL: " + m); } }
function eq(a, b, m) { ok(a === b, m + ": " + a + " != " + b); }
function near(a, b, m, eps = 1e-9) { ok(Number.isFinite(a) && Math.abs(a - b) <= eps, m + " (" + a + " vs " + b + ")"); }
function steps(t) { return [t.sim.position(0), t.sim.position(1), t.sim.position(2)].join(","); }

{
  const t = new KlipperTwin();
  eq(steps(t), "0,0,0", "constructor does not move");
  eq([t.position(0), t.position(1), t.position(2)].join(","), "100,100,30", "safe initial coordinates");
  t.gcode(["SET_KINEMATIC_POSITION","G28","G28 X Y"]);
  eq(steps(t), "0,0,0", "default coordinate setup and skipped homing do not move");
  eq(t.homedAxes, "xyz", "default setup marks axes homed");
  eq(t.skippedHoming, 2, "G28 macro skips already homed axes");
  t.gcode(["G91", "G1 X2 Y-3 Z1 F1800", "G90"]);
  near(t.position(0), 102, "relative X after manual setup");
  near(t.position(1), 97, "relative Y after manual setup");
  near(t.position(2), 31, "relative Z after manual setup");

  const before = steps(t);
  t.gcode("SET_KINEMATIC_POSITION X=70 CLEAR=Z");
  eq(steps(t), before, "SET_KINEMATIC_POSITION never moves");
  near(t.position(0), 70, "partial coordinate assignment");
  near(t.position(1), 97, "unspecified coordinate retained");
  eq(t.homedAxes, "xy", "clear Z homing");
  t.gcode("G28 Z");
  near(t.position(2), 200, "Z probes its configured positive endstop");
  eq(t.homedAxes, "xyz", "Z homed");
}

{
  const cfg = {
    x: { position_endstop: -2, position_min: -2, position_max: 200 },
    y: { position_endstop: 8, position_min: 8, position_max: 220 },
    z: { position_endstop: 250, position_min: 0, position_max: 250, homing_positive_dir: true, active_low: true }
  };
  const t = new KlipperTwin(cfg);
  let homingCommands = 0;
  const original = t.sim._command;
  // Count homing commands without changing protocol behavior.
  t.sim._command = function(name, args) {
    if (name === "endstop_home" && args[3] > 0) homingCommands++;
    return original.call(this, name, args);
  };
  t.gcode(["G0 X110 F3000","G28","G1 X10 Y20 Z240 F1800"]);
  eq(homingCommands, 3, "three endstop_home probes");
  eq(t.homingCount, 3, "three axes homed");
  near(t.machinePosition(0), 10, "move after X homing");
  near(t.machinePosition(1), 20, "move after Y homing");
  near(t.machinePosition(2), 240, "move after Z homing");
  eq(t.sim.usedMoves, 0, "homing released move queue");
  eq(t.driver.heapSize, 0, "driver released homing queue");
  eq(t.sim.shutdownReason, null, "no shutdown");
  t.home(1, true);
  near(t.position(0), -2, "forced X home stops at position_endstop");
  eq(t.sim.position(0), t.sim.oids[t.endstopBase].threshold, "X stops on physical switch");
  t.home(1, true);
  near(t.position(0), -2, "retract and rehome already triggered axis");
  eq(t.sim.position(0), t.sim.oids[t.endstopBase].threshold, "repeated X switch position");

  t.gcode(["G92 X0", "G1 X2 F1200", "M400"]);
  near(t.position(0), 2, "G92 retained across subsequent stream");
  t.gcode(["G1 X3"]);
  near(t.machinePosition(0), 1, "work offset persists across calls");
}

{
  // The physical switch, not the configured coordinate alone, determines stopping.
  const t = new KlipperTwin({
    x: { position_endstop: 180, physical_endstop: 175, homing_positive_dir: true },
    moveCount: 32
  });
  t.driver.injectFault("drop", "up");
  t.gcode(["G28 X"]);
  const expected = Math.round((175 - 100) / t.axes[0].dist);
  eq(t.sim.position(0), expected, "stops at actual simulated switch");
  near(t.position(0), 180, "trigger position becomes position_endstop");
  eq(t.sim.position(1), 0, "selective homing leaves Y still");
  eq(t.sim.position(2), 0, "selective homing leaves Z still");
  eq(t.homedAxes, "x", "only X homed");
}

{
  const t = new KlipperTwin({ requireHomed: true });
  let error = "";
  try { t.gcode(["G1 X101"]); } catch (e) { error = e.message; }
  ok(error.includes("Must home"), "require homing option");
  t.sim.setEndstop(t.endstopBase + 1, 0);
  error = "";
  try { t.gcode(["G28 Y"]); } catch (e) { error = e.message; }
  ok(error.includes("No trigger on y"), "missing endstop fails homing: " + error);
  eq(t.axes[1].homed, false, "failed homing leaves axis unhomed");
  eq(t.sim.usedMoves, 0, "failed homing stops motion");
}

log((fails ? "FAIL" : "PASS") + " test-klipper-homing: " + n + " checks, " + fails + " failures");
if (fails) throw new Error("test-klipper-homing failed");
