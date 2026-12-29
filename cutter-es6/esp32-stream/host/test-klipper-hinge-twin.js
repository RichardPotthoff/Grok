// N5b: KlipperTwin with hingebot cable kinematics (steppers 0/1), Z/E Cartesian.
import { KlipperTwin } from "../../es6/klipper-twin.js";
import { hingeKinematics } from "../../es6/hinge-kinematics.js";
const log = typeof print === "function" ? print : console.log;
let fails = 0, checks = 0;
function ok(c, m) { checks++; if (!c) { fails++; log("FAIL " + m); } }
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const kin = hingeKinematics();
const xy = [0, 0];
const ab = [0, 0];
const tw = new KlipperTwin({ kinematics: hingeKinematics(), x: { rotation_distance: 120 }, y: { rotation_distance: 120 }, thermal: false });
const step = 120 / 3200; // cable step; XY tolerance 0.04 mm is about one cable step
ok(near(tw.position(0), 100, 1e-6) && near(tw.position(1), 100, 1e-6) && tw.position(2) === 30, "initial [100,100,30] " + [tw.position(0), tw.position(1), tw.position(2)]);
tw.gcode("SET_KINEMATIC_POSITION\nG90\nG1 X120 Y110 F3000\nG1 X80 Y90\nG91\nG1 X5 Y5\nG90\nG1 Z31\nG1 X100 Y100 E1 F1200");
ok(near(tw.position(0), 100, 0.04) && near(tw.position(1), 100, 0.04) && near(tw.position(2), 31, 1e-9), "back at 100,100,31: " + [tw.position(0), tw.position(1), tw.position(2)]);
ok(tw.sim.position(0) === 0 && tw.sim.position(1) === 0, "cables return to the start step counts " + tw.sim.position(0) + "," + tw.sim.position(1));
tw.gcode("G1 X85 Y95 F3000");
kin.inverse(85, 95, ab); const a0 = [0, 0]; kin.inverse(100, 100, a0);
const e0 = Math.round((ab[0] - a0[0]) / step), e1 = Math.round((ab[1] - a0[1]) / step);
ok(Math.abs(tw.sim.position(0) - e0) <= 1 && Math.abs(tw.sim.position(1) - e1) <= 1, "cable steps at 85,95: " + tw.sim.position(0) + "/" + e0 + " " + tw.sim.position(1) + "/" + e1);
ok(near(tw.position(0), 85, 0.04) && near(tw.position(1), 95, 0.04), "reads 85,95: " + tw.position(0) + "," + tw.position(1));
// Re-anchor without motion.
const s0 = tw.sim.position(0), s1 = tw.sim.position(1);
tw.gcode("SET_KINEMATIC_POSITION X=50 Y=60 Z=30");
ok(tw.sim.position(0) === s0 && tw.sim.position(1) === s1, "SET_KINEMATIC_POSITION does not move cables");
ok(near(tw.position(0), 50, 1e-6) && near(tw.position(1), 60, 1e-6), "re-anchored 50,60: " + tw.position(0) + "," + tw.position(1));
tw.gcode("G1 X70 Y60 F3000");
ok(near(tw.position(0), 70, 0.04) && near(tw.position(1), 60, 0.04), "move after re-anchor: " + tw.position(0) + "," + tw.position(1));
// G92 work offset on a cable axis.
tw.gcode("G92 X0 Y0\nG1 X10 Y-10");
ok(near(tw.position(0), 10, 0.04) && near(tw.position(1), -10, 0.04), "G92 then move: " + tw.position(0) + "," + tw.position(1));
ok(near(tw.machinePosition(0), 80, 0.04) && near(tw.machinePosition(1), 50, 0.04), "machine 80,50: " + tw.machinePosition(0) + "," + tw.machinePosition(1));
// Homing a cable axis is refused when it is not skipped.
const t2 = new KlipperTwin({ kinematics: hingeKinematics(), skipHomed: false });
let msg = ""; try { t2.gcode("G28 X"); } catch (e) { msg = String(e.message); }
ok(msg.indexOf("cable kinematics") >= 0, "G28 X refused: " + msg);
let threw = false; try { new KlipperTwin({ kinematics: {} }); } catch (e) { threw = true; } ok(threw, "bad kinematics rejected");
ok(tw.driver.underruns === undefined || tw.driver.underruns === 0, "no underruns");
log("test-klipper-hinge-twin " + (checks - fails) + "/" + checks + (fails ? " FAILED" : " passed"));
