// Benchmark cases, engine-neutral (Node, xst, Moddable device): the REPL examples without UI calls.
//   buildDuck()  = Examples/duckCookieCutter (SPINE_PRINT_SCRIPT in ../../es6/drawing-repl.js)
//   buildSpoke() = Examples/spokeCam (SPOKE_CAM_SCRIPT), H = 10
import { Arc, Seq, Scale, Reverse, Mirror, Repeat, Offset } from "../es6/blocks.js";
import { biarc } from "../es6/connector.js";
import { ata } from "../es6/ata.js"; // v98: the REPL's ata (oo = true straight side)
import { arrange, place, plateCenter, stack } from "../es6/place.js";
import { spine as spinePart, blade } from "../es6/brickwork.js";
import { printerDefaults } from "../es6/gcode.js";

const deg = Math.PI / 180, oo = Infinity;
const seg = (s, d, f) => new Arc(s, d, f || undefined);
const turn = (d) => new Arc(0, d);
const seq = (...a) => new Seq(a.flat());
const repeat = (b, n) => new Repeat(b, n);
const scale = (b, k) => new Scale(b, k);
const offset = (b, d) => new Offset(b, d);
const reverse = (b) => new Reverse(b);
const mirror = (b, a) => new Mirror(b, a ?? 0);

export function buildDuck() {
  const hs = 5.0, wst = 1.2, w = 0.71, hl = 0.2;
  const duckData = [
    [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
    [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
    [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
  ];
  const open = seq(...duckData.map((s) => seg(...s)));
  const closed = seq(open, biarc(open.interface(), [0, 0, 0]));
  const duck = scale(closed, Math.sqrt(2000 / Math.abs(closed.area())));
  let outerHalf = seq(ata([0, 0, 0], [2.5, 1.8, 90 * deg], oo, 3, 0.5));
  outerHalf = seq(outerHalf, ata(outerHalf.interface(), [0.5 * wst, hs, 180 * deg], 1.5, 0, oo), seg(0.5 * wst));
  const spineOutline = seq(outerHalf, reverse(outerHalf));
  const voidHalf = seq(
    ata([0, w, 0], [2.5 - w, 1.8, 90 * deg], oo, 3 - w, 0.5),
    ata([2.5 - w, 1.8, 90 * deg], [0.25, hs - 1.2 * w, 180 * deg], 1.5 - w, 0, oo),
    seg(0.25, 0),
  );
  const spineVoid = mirror(seq(voidHalf, reverse(voidHalf)));
  const spineBeam = repeat(seq(seg(0.25), turn(90 * deg), seg(hs - 2.2 * w), turn(90 * deg), seg(0.25)), 2);
  const spine = arrange([place(spineOutline, [0, 0, 0]), place(spineVoid, [0, w, 180 * deg]), place(spineBeam, [0, w, 0])]);
  const cutter = stack(
    spinePart(duck, spine, { hl, wmin: 0.5, wmax: 1.0, z0: 0, z1: hs, rampLen: 10, overlap: 10, wipe: 5, transition: 5 }),
    blade(duck, { hl, H: 10, ew_bottom: 1.0, ew_top: 0.5 }),
  );
  const printer = printerDefaults({ tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 });
  return { block: arrange([place(cutter, plateCenter(duck))]), printer, cutter };
}

/** spokeCam; MeshClass = SpokeMesh (generator) or SpokeMeshCb (callback). */
export function buildSpoke(MeshClass, H = 10) {
  const wo = 1.0, wh = 0.5, r1 = 10, r2 = 5, r3 = 30, r4 = -30, e = 5, rh = 2.5, d = 0.5;
  const oline = offset(seq(
    ata([0, 0, 0], [0, 2 * r1 + e, Math.PI], r1, r2, r3, { width: wo }),
    ata([0, 2 * r1 + e, Math.PI], [0, 0, 0], r2, r1, r4, { width: wo })), wo / 2);
  const hh = ata([0, 0, 0], [0, 2 * rh - d, Math.PI], rh, oo, 0, { width: wh });
  const iline = offset(seq(hh, reverse(hh)), -wh / 2);
  const block = new MeshClass({ ostart: [0, -r1 + wo / 2, 0, 0], oline, istart: [0, -rh - wh / 2, 0, 0], iline,
    H, hl: 0.2, n: 17, m: 5, rfo: 1, rfi: 0.5, sa: 45 * deg, wo, wi: wh });
  return { block, printer: printerDefaults({}) };
}
