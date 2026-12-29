// N7: opt-in Klipper "Move out of range" checks in KlipperHost/KlipperTwin.
import { KlipperTwin, twinOptionsFromConfig } from "../../es6/klipper-twin.js";
import { KlipperHost } from "../../es6/klipper-host.js";
const log = typeof print === "function" ? print : console.log;
let fails = 0, checks = 0;
function ok(c, m) { checks++; if (!c) { fails++; log("FAIL " + m); } }
function err(fn) { try { fn(); return ""; } catch (e) { return String(e.message); } }
function drain(it) { for (const b of it) {} }
// Host
const h = new KlipperHost({ bounds: { min: [0, 0, 0], max: [200, 200, 100] } });
h.setInitialState(100, 100, 30, 0);
ok(err(() => drain(h.gcode(["G1 X150 Y20 F3000", "G1 X10"]))) === "", "in-range host moves");
const h2 = new KlipperHost({ bounds: { min: [0, 0, 0], max: [200, 200, 100] } });
h2.setInitialState(100, 100, 30, 0);
ok(err(() => drain(h2.gcode(["G1 X250 F3000"]))).indexOf("Move out of range: 250.000 100.000 30.000") === 0, "host X out of range");
const h3 = new KlipperHost({ bounds: { min: [0, 0, 0], max: [200, 200, 100] } });
h3.setInitialState(300, 100, 30, 0);
ok(err(() => drain(h3.gcode(["G1 Y120 F3000"]))) === "", "unmoved out-of-range axis is not checked (Klipper check_move)");
// Cartesian twin: opt-in only; limits follow SET_KINEMATIC_POSITION.
const t0 = new KlipperTwin({ thermal: false });
ok(err(() => t0.gcode("SET_KINEMATIC_POSITION\nG1 X250 F3000")) === "", "default twin unchecked");
const t1 = new KlipperTwin({ thermal: false, checkBounds: true });
ok(err(() => t1.gcode("SET_KINEMATIC_POSITION\nG1 X180 Y20 F3000")) === "", "checked twin in range");
ok(err(() => t1.gcode("G1 X210")).indexOf("Move out of range") === 0, "checked twin X210 > 200");
const t2 = new KlipperTwin({ thermal: false, checkBounds: true });
ok(err(() => t2.gcode("SET_KINEMATIC_POSITION X=10 Y=10 Z=5\nG1 X195 Y199 Z30 F3000\nG1 Z0.2")) === "", "limits after re-anchor");
ok(err(() => t2.gcode("G1 Y-1")).indexOf("Move out of range") === 0, "Y below 0 after re-anchor");
ok(err(() => t2.gcode("G92 X0\nG1 X-5")) === "" && Math.abs(t2.machinePosition(0) - 190) < 1e-9, "G92 shifts logical coords, limits stay machine: " + t2.machinePosition(0));
// Hingebot from printer.cfg: hingebot.py limits +-|anchor|, z -1..1000.
const cfg = "[stepper_x]\nrotation_distance: 60\nanchor: -350\n[stepper_y]\nrotation_distance: 60\nanchor: 350\n[stepper_z]\nrotation_distance: 1.25\n[printer]\nkinematics: hingebot\nmax_velocity: 300\nmax_accel: 3000\n";
const o = twinOptionsFromConfig(cfg, { thermal: false });
ok(o.checkBounds === true && o.x.positionMin === -350 && o.y.positionMax === 350 && o.z.positionMin === -1, "hingebot limits in options");
const hb = new KlipperTwin(o);
ok(err(() => hb.gcode("SET_KINEMATIC_POSITION\nG1 X-300 Y300 F3000\nG1 X100 Y100")) === "", "hingebot in range");
ok(err(() => hb.gcode("G1 X360")).indexOf("Move out of range") === 0, "hingebot X360 > 350");
log("test-klipper-bounds " + (checks - fails) + "/" + checks + (fails ? " FAILED" : " passed"));
