// N5c: printer.cfg -> KlipperTwin options; hingebot kinematics vs Klipper's kin_hingebot.c formula.
import { KlipperTwin, parsePrinterConfig, twinOptionsFromConfig } from "../../es6/klipper-twin.js";
const log = typeof print === "function" ? print : console.log;
let fails = 0, checks = 0;
function ok(c, m) { checks++; if (!c) { fails++; log("FAIL " + m); } }
// Excerpt of RichardPotthoff/hingebot (generators) printer.cfg; pins and unrelated sections trimmed.
const CFG = [
  "[include mainsail.cfg]", "", "[gcode_macro SET_KIN_HOME]", "description: set kinematic position to x=100 y=100 z=0", "gcode:",
  "  SET_KINEMATIC_POSITION x=100 y=100 z=0.125", "",
  "[stepper_x]", "step_pin: PF0", "microsteps: 16", "rotation_distance: 60.00", "anchor: -350", "",
  "[stepper_y]", "step_pin: PF6", "microsteps: 16", "rotation_distance: 60.00", "anchor: 350  # tangent at origin", "",
  "[stepper_z]", "microsteps: 16", "rotation_distance: 1.25", "",
  "[extruder]", "microsteps: 16", "rotation_distance: 6.15", "nozzle_diameter: 0.350", "",
  "[printer]", "kinematics: hingebot", "max_velocity: 300", "max_accel: 3000", "max_z_velocity: 25", "max_z_accel: 30", "",
  "[board_pins]", "aliases:", "    EXP1_1=PC0, EXP1_3=PH0,", "    EXP2_1=PB3", "",
  "#*# <---------------------- SAVE_CONFIG ---------------------->", "#*# [bltouch]"].join("\n");
const c = parsePrinterConfig(CFG);
ok(c.stepper_y.anchor === "350", "inline comment stripped: " + c.stepper_y.anchor);
ok(c.board_pins.aliases === "EXP1_1=PC0, EXP1_3=PH0,\nEXP2_1=PB3", "continuation lines: " + JSON.stringify(c.board_pins.aliases));
ok(c["gcode_macro set_kin_home"].gcode.indexOf("SET_KINEMATIC_POSITION") >= 0, "macro body kept");
ok(c.bltouch === undefined, "SAVE_CONFIG block ignored");
const o = twinOptionsFromConfig(CFG, { thermal: false });
ok(o.maxVelocity === 300 && o.maxAccel === 3000 && o.maxZVelocity === 25 && o.maxZAccel === 30, "printer limits");
ok(o.x.rotationDistance === 60 && o.z.rotationDistance === 1.25 && o.e.rotationDistance === 6.15 && o.x.microsteps === 16, "stepper options");
ok(o.thermal === false && !!o.kinematics, "extra + kinematics");
// Klipper kin_hingebot.c + kinematics/hingebot.py, transcribed independently.
function klipperStepper(anchor, isX, ax, ay, rd) {
  let rx = rd / (2 * Math.PI), ry = rx;
  if ((ax < 0) === (ay < 0)) rx = -rx; else ry = -ry;
  const r = isX ? rx : ry;
  const cx = isX ? ax : Math.sign(ax) * Math.abs(ry), cy = isX ? Math.sign(ay) * Math.abs(rx) : ay;
  const ang0 = Math.atan2(-cy, -cx);
  return (x, y) => {
    const dx = cx - x, dy = cy - y, ucl = Math.sqrt(dx * dx + dy * dy - r * r);
    let d = Math.atan2(-dy, -dx) - ang0;
    if (d < -Math.PI) d += 2 * Math.PI; else if (d > Math.PI) d -= 2 * Math.PI;
    return r * (d + Math.atan2(r, ucl)) + ucl;
  };
}
const kx = klipperStepper(-350, true, -350, 350, 60), ky = klipperStepper(350, false, -350, 350, 60);
const out = [0, 0];
let worst = 0;
for (const [x, y] of [[0, 0], [100, 100], [-120, 200], [250, -80], [37.5, -150]]) {
  o.kinematics.inverse(x, y, out);
  worst = Math.max(worst, Math.abs(out[0] - kx(x, y)), Math.abs(out[1] - ky(x, y)));
}
ok(worst < 1e-9, "cable positions match kin_hingebot.c: " + worst);
// Twin from the config: SET_KINEMATIC_POSITION, move, step counts as Klipper would compute them.
const tw = new KlipperTwin(o);
tw.gcode("SET_KINEMATIC_POSITION X=100 Y=100 Z=30\nG1 X120 Y80 Z30.2 F3000\nG1 X150 Y60");
const sd = 60 / 3200;
const ex = Math.round((kx(150, 60) - kx(100, 100)) / sd), ey = Math.round((ky(150, 60) - ky(100, 100)) / sd);
ok(Math.abs(tw.sim.position(0) - ex) <= 1 && Math.abs(tw.sim.position(1) - ey) <= 1, "cable steps " + tw.sim.position(0) + "/" + ex + ", " + tw.sim.position(1) + "/" + ey);
ok(Math.abs(tw.position(0) - 150) < 0.03 && Math.abs(tw.position(1) - 60) < 0.03 && Math.abs(tw.position(2) - 30.2) < 1e-9, "position " + [tw.position(0), tw.position(1), tw.position(2)]);
tw.gcode("SET_KIN_HOME");
ok(Math.abs(tw.position(0) - 100) < 1e-6 && Math.abs(tw.position(2) - 0.125) < 1e-12, "SET_KIN_HOME re-anchors");
const cart = twinOptionsFromConfig("[printer]\nkinematics: cartesian\nmax_velocity: 200\nmax_accel: 1500\n[stepper_x]\nrotation_distance: 40\nposition_endstop: 210\nposition_max: 210\n[stepper_y]\nrotation_distance: 40\n[stepper_z]\nrotation_distance: 8\ngear_ratio: 80:16\n");
ok(cart.kinematics === undefined && cart.extruder === false && cart.x.positionEndstop === 210 && cart.z.gearRatio === 5, "cartesian config");
let msg = ""; try { twinOptionsFromConfig("[printer]\nkinematics: delta\n[stepper_x]\n[stepper_y]\n[stepper_z]\n"); } catch (e) { msg = e.message; }
ok(msg.indexOf("Unsupported kinematics") >= 0, "unsupported kinematics rejected");
log("test-klipper-config " + (checks - fails) + "/" + checks + (fails ? " FAILED" : " passed"));
