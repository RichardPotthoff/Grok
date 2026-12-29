// N5a: KlipperHost with hingebot cable kinematics on steppers 0/1.
import { KlipperHost, roundSteps } from "../../es6/klipper-host.js";
import { hingeKinematics, anchorKinematics } from "../../es6/hinge-kinematics.js";
const log = typeof print === "function" ? print : console.log;
let fails = 0, checks = 0;
function ok(c, m) { checks++; if (!c) { fails++; log("FAIL " + m); } }
const lines = ["G90", "G1 F3000", "G1 X120 Y100", "G1 X120 Y140 F1200", "G1 X60 Y140", "G1 X60 Y60 Z30.5", "G1 X100 Y100 F6000", "G1 E2 F300", "G1 Z31"];
for (let a = 0; a <= 72; a++) { const t = a * 5 * Math.PI / 180; lines.push("G1 X" + (100 + 30 * Math.cos(t)).toFixed(3) + " Y" + (100 + 30 * Math.sin(t)).toFixed(3) + " E" + (2 + a * 0.05).toFixed(3) + " F2400"); }
lines.push("G1 X-150 Y100 F6000", "G1 X100 Y-150", "G1 X100 Y100");
function run(kin, seg, rec) {
  const steps = [[], [], [], []];
  const h = new KlipperHost({ kinematics: kin, kinSegment: seg, x: { rotation_distance: 120 }, y: { rotation_distance: 120 },
    onStep: rec ? (k, t, d) => { steps[k].push(t * d); } : null });
  h.setInitialState(100, 100, 30, 0);
  let blocks = 0, bytes = 0;
  for (const b of h.gcode(lines)) { blocks++; bytes += b.length; }
  return { h, steps, blocks, bytes };
}
for (const [name, mk] of [["hinge", hingeKinematics], ["anchor", () => anchorKinematics()]]) {
  const kin = mk();
  const ref = run(mk(), 0.01, true), r = run(kin, 1, true);
  const out = [0, 0]; kin.inverse(100, 100, out);
  for (let i = 0; i < 2; i++) {
    const sd = r.h.axes[i].stepDist;
    ok(r.h.axes[i].position === roundSteps(out[i] / sd), name + " final cable steps axis " + i + ": " + r.h.axes[i].position + " vs " + roundSteps(out[i] / sd));
    ok(ref.h.axes[i].position === r.h.axes[i].position, name + " ref final axis " + i);
    const a = r.steps[i], b = ref.steps[i];
    ok(a.length === b.length, name + " axis " + i + " step count " + a.length + " vs ref " + b.length);
    let worst = 0, rev = 0;
    for (let j = 0; j < Math.min(a.length, b.length); j++) {
      ok(Math.sign(a[j]) === Math.sign(b[j]), name + " dir " + i + "/" + j);
      const e = Math.abs(Math.abs(a[j]) - Math.abs(b[j])); if (e > worst) worst = e;
      if (j && Math.sign(a[j]) !== Math.sign(a[j - 1])) rev++;
    }
    ok(worst < 16, name + " axis " + i + " worst step-time error " + worst + " ticks");
    ok(rev >= 1, name + " axis " + i + " has direction reversals");
    log(name + " axis " + i + ": steps " + a.length + ", reversals " + rev + ", worst vs 0.01mm ref " + (worst / 16).toFixed(3) + " us");
  }
  for (let i = 2; i < 4; i++) ok(r.steps[i].length === ref.steps[i].length && r.steps[i].every((v, j) => v === ref.steps[i][j]), name + " cartesian axis " + i + " unchanged");
  log(name + ": blocks " + r.blocks + " bytes " + r.bytes + " (ref " + ref.blocks + "/" + ref.bytes + ")");
}
// Cartesian host must be unaffected by the option machinery.
const c1 = new KlipperHost({}), c2 = new KlipperHost({ kinematics: null });
let h1 = 0, h2 = 0;
for (const b of c1.gcode(lines.slice(0, 9))) for (let i = 0; i < b.length; i++) h1 = Math.imul(h1 ^ b[i], 16777619) >>> 0;
for (const b of c2.gcode(lines.slice(0, 9))) for (let i = 0; i < b.length; i++) h2 = Math.imul(h2 ^ b[i], 16777619) >>> 0;
ok(h1 === h2, "cartesian null kinematics identical");
let threw = false; try { new KlipperHost({ kinematics: {} }); } catch (e) { threw = true; } ok(threw, "bad kinematics rejected");
log("test-klipper-hinge " + (checks - fails) + "/" + checks + (fails ? " FAILED" : " passed"));
