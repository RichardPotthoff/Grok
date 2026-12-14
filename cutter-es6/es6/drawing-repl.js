/**
 * Constrained JS REPL over lazy blocks.
 *
 * The script is the document. `define` publishes a named block.
 * `show` places a use on the page (pose + paint + root).
 * Flatten happens at show / paint, not inside seq / repeat.
 */

import {
  Ah,
  Arc,
  Block,
  Helix,
  Mirror,
  Orbit,
  Ref,
  Repeat,
  Reverse,
  Scale,
  Seq,
  Slice,
  Offset,
  Paint,
  asBlock,
  isBlock,
} from "./blocks.js";
import { asPose, ataArcs, biarc, line } from "./connector.js";
import { ata } from "./ata.js"; // v98: oo is a true straight side (see ata.js)
import { SpokeMesh } from "./spoke-mesh.js";
import { arrange as arrangeParts, place as placePart, plateCenter as plateCenterOf, stack as stackParts, placeat as placeatBlock, centroid as centroidOf, scaleToArea as scaleToAreaOf, centerOn as centerOnOf } from "./place.js";
import { siteGet, siteHas, siteList } from "./site.js";
import { downloadLines, gcodeLines, gcodeStats, printerDefaults, tubeMesh, gcodeToMesh } from "./gcode.js";

export const STORAGE_KEY = "arc-drawing-repl-v2";

/** v98: a script's returned object {print3D?, render3D?, render2D?, info?, printer?, name?} (v105: print → print3D) */
export function isScriptResult(r) {
  return !!r && typeof r === "object" && ["print3D", "render3D", "render2D", "info"].some((k) => typeof r[k] === "function");
}
/** v105: a printable script result (the board and the Editor's Send / Download / Simulate use print3D(p)) */
export function isPrintable(r) {
  return !!r && typeof r === "object" && typeof r.print3D === "function";
}

export const DEFAULT_SCRIPT = `// Spoke × 4  (same moves as the Forth pan example)
const spoke = seq(
  seg(1, 0),
  ah(1, -2),
  seg(0, Math.PI),
  seg(1, 0),
  seg(0, Math.PI / 2),
);
store("spoke", spoke);
show(repeat(spoke, 4));
`;

export const STAR6_SCRIPT = `// 1/12 of the outline, then reverse + repeat 6
const star6_ray = seq(
  seg(3, -Math.PI / 6),
  seg(15, 0),
  seg(4, Math.PI / 3),
);
store("star6_ray", star6_ray);
const star6 = repeat(seq(star6_ray, reverse(star6_ray)), 6);
store("star6", star6);
show(star6);
`;

export const PRINT_SCRIPT = `// Print a stored path. Change the key to the object you want.
const part = await load("MeshCam/camMesh");
if (!part) {
  print("load failed — run MeshCam once, then load the full key");
} else {
  const p = printer({
    temp: 200,
    bed: 60,
    fan: 255,
    nominalWidth: 0.75, // speed = min(maxSpeed, nominalSpeed * nominalWidth / width)
    nominalSpeed: 20,   // mm/s at the nominal width
    maxSpeed: 30,       // mm/s
    layer: 0.2,
    width: 0.45,
    pitch: 0,
    seg: 1,
  });
  const asked = await form("Print", [
    { key: "temp", label: "Hotend C", value: p.temp },
    { key: "bed", label: "Bed C", value: p.bed },
    { key: "fan", label: "Fan 0-255", value: p.fan },
    { key: "nominalSpeed", label: "Speed at nominal width mm/s", value: p.nominalSpeed },
    { key: "maxSpeed", label: "Max speed mm/s", value: p.maxSpeed },
    { key: "nominalWidth", label: "Nominal width mm", value: p.nominalWidth },
    { key: "pitch", label: "Z per mm", value: p.pitch },
    { key: "width", label: "Bead width", value: p.width },
  ]);
  if (!asked) {
    print("cancelled");
  } else {
    Object.assign(p, asked);
    const stats = gcodeStats(part, p);
    print("length", stats.length.toFixed(1), "filament", stats.filament.toFixed(1), "min", stats.minutes.toFixed(1));
    show3D(part, p);
    const how = await downloadGcode("part.gcode", part, p);
    print("gcode", how);
  }
}
`;

export const GEOM_SCRIPT = `// Built-ins live under site/ and are loaded directly.
// User scripts with the same path shadow them.
const { ataSigned, ataBest, intersectCC } = await load("geom");
print("which", which("geom/ataSigned"), which("geom"));
print("help", help("geom/ataSigned"));
print("site", help());
`;

export const SLICE_SCRIPT = `// Rounded square, a slice of it, and a parallel offset.
const side = seq(seg(20, 0), seg(Math.PI / 2, Math.PI / 2));
const roundSq = repeat(side, 4);
store("roundSq", roundSq);
print("roundSq", roundSq);

show(roundSq, { name: "roundSq", stroke: "ink" });

const part = slice(roundSq, 10, 40);
store("slice", part);
print("slice", part);
show(part, { at: [36, 0], name: "slice", stroke: "accent" });

const rim = offset(roundSq, 3);
store("offset", rim);
print("offset", rim);
show(rim, { at: [0, -36], name: "offset", stroke: "danger" });

const c = circle(roundSq);
print("bound", c.cx, c.cy, c.r);
show(c.path, { at: c.at, name: "bound", stroke: "muted" });
print("nearest", nearest(roundSq, 8, 6));
`;

export const HELIX_DUCK_SCRIPT = `// Duck outline as a helix. Bottom ramps up, top tapers at H.
const duckData = [
  [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
  [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
  [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
];
const duck = seq(...duckData.map((s) => seg(...s)));
duck.items.push(biarc(duck.interface(), [0, 0, 0]));
const duck3D = helix(duck, { hl: 0.2, H: 10, ew_bottom: 1.0, ew_top: 0.5 });
show(duck);
show3D(duck3D);
`;

export const SPOKE_CAM_SCRIPT = `// Cam outlines woven into a spoke mesh.
const oo = Infinity;
class Cam extends Block {
  constructor(r1, r2, r3, r4, e, rh, d = 0, wo = 0.5, wh = 0.1) {
    super();
    this.ostart = [0, -r1 + wo / 2, 0, 0];
    this.oline = offset(seq(
      ata([0, 0, 0], [0, 2 * r1 + e, Math.PI], r1, r2, r3, { width: wo }),
      ata([0, 2 * r1 + e, Math.PI], [0, 0, 0], r2, r1, r4, { width: wo }),
    ), wo / 2);
    this.istart = [0, -rh - wh / 2, 0, 0];
    this.wo = wo;
    this.wi = wh;
    const hh = ata([0, 0, 0], [0, 2 * rh - d, Math.PI], rh, oo, 0, { width: wh });
    this.iline = offset(seq(hh, reverse(hh)), -wh / 2);
  }
}
const cam = new Cam(10, 5, 30, -30, 5, 2.5, 0.5, 1.0, 0.5);
const mesh = spokeMesh({
  ostart: cam.ostart,
  oline: cam.oline,
  istart: cam.istart,
  iline: cam.iline,
  H: 10,
  hl: 0.2,
  n: 17,
  m: 5,
  rfo: 1,
  rfi: 0.5,
  sa: 45 * deg,
  wo: cam.wo,
  wi: cam.wi,
});
show3D(mesh);
`;

export const SPINE_BRICKWORK_SCRIPT = `// Cookie-cutter spine: cross-section outline and its brickwork.
// Frame: x = offset from the cutter outline, y = z. Solid lies to the left of
// the walking direction: outer outline CCW, void CW (mirror), beam CCW.
const { brickGenerator, brickPreview } = await load("brickwork");
const oo = Infinity;
const hs = 5.0;   // spine height
const wst = 1.2;  // width of the neck at the top
const w = 0.71;   // wall thickness
const hl = 0.2;   // layer height

let outerHalf = seq(ata([0, 0, 0], [2.5, 1.8, 90 * deg], oo, 3, 0.5));
outerHalf = seq(
  outerHalf,
  ata(outerHalf.interface(), [0.5 * wst, hs, 180 * deg], 1.5, 0, oo),
  seg(0.5 * wst),
);
const spineOutline = seq(outerHalf, reverse(outerHalf));

const voidHalf = seq(
  ata([0, w, 0], [2.5 - w, 1.8, 90 * deg], oo, 3 - w, 0.5),
  ata([2.5 - w, 1.8, 90 * deg], [0.25, hs - 1.2 * w, 180 * deg], 1.5 - w, 0, oo),
  seg(0.25, 0),
);
const spineVoid = mirror(seq(voidHalf, reverse(voidHalf)));
const spineBeam = repeat(
  seq(seg(0.25), turn(90 * deg), seg(hs - 2.2 * w), turn(90 * deg), seg(0.25)),
  2,
);

// the whole cross-section: outer outline + void + beam
const spine = seq(
  placeat([0, 0, 0], spineOutline),
  placeat([0, w, 180 * deg], spineVoid),
  placeat([0, w, 0], spineBeam),
);
store("spine", spine);

// bricks: [x_center (offset), z_top (nozzle), width, layer, span, brick]
const opts = { hl, wmin: 0.5, wmax: 1.0, z0: 0, z1: hs };

// v98 script interface: nothing above walks the bricks; the app calls render2D() for the preview
return {
  render2D() {
    let count = 0;
    for (const [x, z, bw, layer, span, i] of brickGenerator(spine, opts)) {
      if (layer < 6) print(layer, span, i, x.toFixed(3), z.toFixed(2), bw.toFixed(3));
      count++;
    }
    print("bricks", count);
    show(brickPreview(spine, opts), { width: 0.05 });
  },
};
`;

export const SPINE_PRINT_SCRIPT = `// Duck cookie cutter: the spine, then the blade on top of it (v107: placeat placement).
// Every brick of every layer is one bead along the outline, offset by the brick's x
// (ramp in, one lap, complementary ramp + wipe; the seam moves on per bead). After the
// last bead the nozzle follows the outline at z = hs to its start, where the blade
// (a helix on the outline) begins: cookieCutter = stack(spine, blade).
// The script only DEFINES the job; the app / the board call print3D(p) etc.
// Reuse: load this script's result in your own script (DuckCutter({area}) is a printable
// block whose start pose is the cookie centroid: placeat([x, y, θ], cutter)).
const { cookieCutter, spineCross, brickPreview, printInfo } = await load("brickwork");

// the cutter outline: duck (closed, CCW)
const duckData = [
  [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
  [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
  [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
];
const open = seq(...duckData.map((s) => seg(...s)));
const closed = seq(open, biarc(open.interface(), [0, 0, 0]));
const duck = scale(closed, Math.sqrt(2000 / Math.abs(closed.area()))); // 2000 mm² = 20 cm²

// parametric cutter: area = cookie area in mm² (2000 mm² = 20 cm²), hs = spine height,
// H = blade height, hl = layer height; see help("brickwork/cookieCutter")
const DuckCutter = (o = {}) => cookieCutter(duck, { area: 2000, ...o });
const cutter = DuckCutter({ area: 2000, hs: 5, H: 10, hl: 0.2 });
store("cutter", cutter);

// plate placement: the cookie centroid at the centre of the 200 mm plate
const job = placeat([100, 100, 0], cutter);

return {
  name: "cutter",
  DuckCutter,
  duckOutline: duck,
  block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job,
  render3D: (p) => show3D(job, p),
  render2D: () => {
    show(cutter.outline, { name: "duck", stroke: "ink" });
    show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 });
  },
  info: (p) => printInfo(job, p),
};
`;

export const HOTEND_PRIMER_SCRIPT = `// Hotend primer: a flat spiral, n turns inward, one bead of width w (Richard's script).
// v106: this.start puts the part's origin at the spiral centre, so
// placeat([x, y, 0], new HotendPrimer()) centres it on (x, y), e.g. inside a cookie cutter.
class HotendPrimer extends Block {
  constructor(r = 10, w = 1, n = 5, hl = 0.2) {
    super("primer");
    this.r = r;    // outer radius (bead centre), mm
    this.w = w;    // bead width = pitch per turn, mm
    this.n = n;    // turns
    this.hl = hl;  // layer height = nozzle z, mm
    this.start = [0, -r, 0, null]; // path start relative to the centre (first half turn is CCW)
  }
  *arcs(ctx = {}, result) {
    if (result === undefined) result = [0.0, 0.0, undefined];
    result[2] = { width: this.w, z: this.hl };
    const ang = Math.PI; // half circle
    const dl = 0.5 * this.w * ang; // the radius shrinks by w / 2 per half turn
    let l = this.r * Math.PI;
    result[1] = ang;
    for (let i = 0; i < 2 * this.n; i++) {
      result[0] = l;
      l -= dl;
      yield result;
    }
  }
}

const hp = new HotendPrimer();
const job = placeat([100, 100, 0], hp);

return {
  name: "primer",
  HotendPrimer,
  block: hp,
  print3D: (p) => job,
  render2D: () => show(hp),
  render3D: (p) => show3D(job, p),
};
`;

export const STAR_CUTTER_SCRIPT = `// Parametric star cookie cutter: one 3-segment ata ray (valley arc, straight, tip arc),
// mirrored (reverse) and repeated n times. All parameters adjustable; area scales it.
const { cookieCutter, brickPreview, printInfo } = await load("brickwork");
const oo = Infinity;

// n points; R = tip radius, r = valley radius (before area scaling), rTip / rValley fillets, mm
function starOutline({ n = 5, R = 30, r = 14, rTip = 2, rValley = 4 } = {}) {
  const a = Math.PI / n;
  // from the valley middle (heading CCW) to the tip middle: right turn rValley, straight, left turn rTip
  const ray = ata([r, 0, 90 * deg], [R * Math.cos(a), R * Math.sin(a), a + 90 * deg], -rValley, rTip, oo);
  return repeat(seq(ray, reverse(ray)), n);
}

// area: cookie area in mm² (2500 mm² = 25 cm²); null keeps R / r as given
const StarCutter = (o = {}) => cookieCutter(starOutline(o), { area: 2500, ...o });
const cutter = StarCutter({ n: 5, R: 30, r: 14, rTip: 2, rValley: 4, area: 2500 });
store("star", cutter);

const job = placeat([100, 100, 0], cutter); // centroid at the plate centre

return {
  name: "star",
  StarCutter,
  starOutline,
  block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job,
  render3D: (p) => show3D(job, p),
  render2D: () => {
    show(cutter.outline, { name: "star", stroke: "ink" });
    show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 });
  },
  info: (p) => printInfo(job, p),
};
`;

export const BUILD_PLATE_SCRIPT = `// Build plate (200 x 200 mm): a hotend primer spiral inside a duck cutter, and a star
// cutter beside it, laid out with seq + placeat. Each part's start pose is its origin
// (spiral centre, cookie centroid), so placeat([x, y, θ], part) puts that origin at (x, y).
// The parts are copies of Examples/hotendPrimer, duckCookieCutter and starCutter, so
// this one script also runs on the board (Send job).
const { cookieCutter, printInfo } = await load("brickwork");
const oo = Infinity;

class HotendPrimer extends Block {
  constructor(r = 10, w = 1, n = 5, hl = 0.2) {
    super("primer");
    Object.assign(this, { r, w, n, hl });
    this.start = [0, -r, 0, null]; // origin = spiral centre
  }
  *arcs(ctx = {}, result) {
    if (result === undefined) result = [0.0, 0.0, undefined];
    result[2] = { width: this.w, z: this.hl };
    let l = this.r * Math.PI;
    result[1] = Math.PI;
    for (let i = 0; i < 2 * this.n; i++) {
      result[0] = l;
      l -= 0.5 * this.w * Math.PI;
      yield result;
    }
  }
}

const duckData = [
  [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
  [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
  [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
];
const open = seq(...duckData.map((s) => seg(...s)));
const duckOutline = seq(open, biarc(open.interface(), [0, 0, 0]));

function starOutline({ n = 5, R = 30, r = 14, rTip = 2, rValley = 4 } = {}) {
  const a = Math.PI / n;
  const ray = ata([r, 0, 90 * deg], [R * Math.cos(a), R * Math.sin(a), a + 90 * deg], -rValley, rTip, oo);
  return repeat(seq(ray, reverse(ray)), n);
}

// parts (areas in mm²)
const primer = new HotendPrimer(7, 1, 4);           // 7.5 mm outer radius: fits inside the duck
const duck = cookieCutter(duckOutline, { area: 2500 });
const star = cookieCutter(starOutline({ n: 5 }), { area: 2500 });

// a rigid sub-assembly: primer centred on the duck's centroid; place it like one part
const duckWithPrimer = seq(placeat([0, 0, 0], primer), placeat([0, 0, 0], duck));

// the plate: travel at the blade top (z 15) to the star, then Z down to its first layer
const plate = seq(
  placeat([52, 100, 0], duckWithPrimer),       // duck x ≈ 8…100 mm
  placeat([150, 100, 90 * deg, 0.2], star),   // star x ≈ 106…186 mm (6 mm gap)
);
store("plate", plate);

return {
  name: "plate",
  HotendPrimer,
  duckWithPrimer,
  plate,
  block: plate,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => plate,
  render3D: (p) => show3D(plate, p),
  render2D: () => show(plate, { name: "plate", stroke: "ink" }),
  info: (p) => printInfo(plate, p),
};
`;

export const EXAMPLES = {
  "Examples/spoke": DEFAULT_SCRIPT,
  "Examples/star6": STAR6_SCRIPT,
  "Examples/slice": SLICE_SCRIPT,
  "Examples/print": PRINT_SCRIPT,
  "Examples/geom": GEOM_SCRIPT,
  "Examples/helixDuck": HELIX_DUCK_SCRIPT,
  "Examples/spokeCam": SPOKE_CAM_SCRIPT,
  "Examples/spineBrickwork": SPINE_BRICKWORK_SCRIPT,
  "Examples/spinePrint": SPINE_PRINT_SCRIPT,
  // Same script as spinePrint: the complete duck cookie cutter (spine + Helix blade).
  "Examples/duckCookieCutter": SPINE_PRINT_SCRIPT,
  // v107: parts and a whole plate placed with seq + placeat
  "Examples/hotendPrimer": HOTEND_PRIMER_SCRIPT,
  "Examples/starCutter": STAR_CUTTER_SCRIPT,
  "Examples/buildPlate": BUILD_PLATE_SCRIPT,
};

export const API_HELP = [
  "Block                base class for custom generators",
  "  width*hl*length is the extruded volume. width 0 is a move",
  "turn(dθ)             hinge, s = 0",
  "ah(w, l)             arrowhead (Python AH)",
  "seq(a, b, …) / cat   relative concatenate",
  "repeat(b, n) / loop  replay moves n times",
  "scale(b, k)          scale lengths",
  "offset(b, d)         parallel curve, d to the right",
  "helix(outline, {hl, H, ew_bottom, ew_top})  helical extrusion, mid+gradient extras",
  "spokeMesh({ostart, oline, istart, iline, H, hl, n, m, rfo, rfi, sa, pitchO, pitchI, wo, wi})",
  "placeat([x, y, θ, z?], block)  pen-up travel from where the head is NOW (tracked while the seq is walked, so",
  "                     early-ending blocks are fine) to that pose in the enclosing seq's frame, aiming at",
  "                     pose ∘ block.start, then print block; z = absolute travel height (omit: keep z) (v107)",
  "block.start = [x, y, θ, z?]  where the part's path starts relative to its origin (default 0)",
  "place(block, pose)   = placeat(pose, block)",
  "centroid(b)          {area, cx, cy, length} of a closed path (mm², mm)",
  "scaleToArea(b, mm2)  uniform scale to |area| = mm2 (2000 mm² = 20 cm²)",
  "centerOn(part, outline)  part.start = −centroid: placeat puts the centroid on the target",
  "load('brickwork')           {brickGenerator, brickPreview, brickRects, spansAt, walkArrange, cutsY, MinHeap, extrusionOrder, spine, blade, printInfo}",
  "  brickGenerator(outline, {hl, wmin, wmax, z0, z1}) yields [x, z_top, width, layer, span, brick]",
  "  brickPreview(outline, opts)  outline + brick rectangles, for show()",
  "  spine(outline, cross, {hl, wmin, wmax, z0, z1=hs, rampLen=10, overlap=10, wipe=5, transition=5, seam0, speed})",
  "    printable spine part: one closed bead per brick (hl 0→full over rampLen, full lap, complementary",
  "    ramp over the overlap, zero-flow wipe), seam + overlap+wipe+transition per bead; ends at the outline start, z = hs",
  "  blade(outline, {H=10, ew_bottom=1.0, ew_top=0.5, hl})  helix part on the outline (offset 0), its own widths",
  "  spineWithBlade(outline, cross, {…spine opts, blade:{H, ew_bottom, ew_top}})  = stack(spine, blade), .spine .helix",
  "  printInfo(block, printer) {volume mm³, minutes} without walking the rows",
  "  cookieCutter(outline, {area=2000 mm², hs, H, hl, …}) spine + blade, start = centroid (v106); spineCross({hs, wst, w})",
  "stack(a, b, …)       parts in one frame, one after the other; a pen-up move between them (none if poses match)",
  "script result        return {print3D(p) → block, render3D(p), render2D(), info(p) → {volume, minutes}, printer, block?, classes / factories}",
  "                     the board calls only print3D(); old scripts (stream / downloadGcode / show3D) still work",
  "printer({nominalWidth=0.75, nominalSpeed=20, maxSpeed=30, speed, travel, tol, seg, flow, …})",
  "  bead speed v = min(maxSpeed, nominalSpeed*nominalWidth/width) mm/s; nominalSpeed 0 uses speed (mm/min)",
  "  arc extra {z, hl, dhl, width, dw, speed}: E = ∫ width*hl ds, speed in mm/min overrides the rule",
  "arrange([place, …])  old form of seq(placeat, placeat, …)",
  "plateCenter(block, plate?)   pose that centers the bound on the plate",
  "circle(b)            bounding circle {cx, cy, r, path, at}",
  "nearest(b, x, y)     nearest point on the path",
  "reverse(b)           leaf arcs last-to-first, same turns",
  "mirror(b, axisDeg?)  flip handedness across start axis",
  "orbit(b, n, deg)     n rotated copies, joined",
  "ref(name)            stored block only — load() for a class or function",
  "store(name, value)   register anything; relative name → script/name",
  "load(path)           user store first, then site/ (built-in)",
  "which(path)          'user' | 'site' | undefined",
  "help(path?)          help for a site/user value, or this list",
  "script               this script's path",
  "define(name, b)      same as store",
  "forget(name)         drop one stored name",
  "paint(b, {stroke, width, fill})  restyle; width 0 is a move",
  "show(b, {at, heading, stroke, width, fill, name})  page. call again to add",
  "show3D(b, printer?)  3D tube of the same path",
  "showGcode(source, printer?)  3D preview from G-code stream/File/text (width from E)",
  "size(w, h)          Fit window in world units. omit to fit the path",
  "line(from, to, extra?)     turn-line-turn",
  "biarc(from, to, p=1, extra?)  G1 biarc",
  "ata(from, to, r0=0, r1=0, rt?, extra?)  arc-tangent-arc",
  "  analytic: await load('geom') or load('geom/ataSigned')  (site/, user shadows)",
  "  r0/r1 undefined or ±Infinity: that side is a true straight line, rt is the fillet (v98: solved directly)",
  "  from/to = [x, y, θ] or interface(); extra = {stroke, width, fill, dash}",
  "clear()              clear the 2D page. store stays",
  "resetStore()         drop all stored names",
  "list()               stored names",
  "print(...)           log pane",
].join("\n");

export class DrawingRepl {
  constructor() {
    this.dict = new Map();
    this.owners = new Map();
    this.uses = [];
    this.log = [];
    this._scriptId = "";
    this._scriptName = "";
    this._quiet = false;
    this._replaceOnShow = false;
    this.viewSize = null;
  }

  reset() {
    this.dict = new Map();
    this.owners = new Map();
    this.uses = [];
  }

  note(msg) {
    const line = String(msg);
    this.log.push(line);
    if (this.log.length > 80) this.log.splice(0, this.log.length - 80);
    return line;
  }

  /**
   * Register any value. A relative name is stored under the script path.
   * A name that already contains / is used as given.
   */
  qualify(name, scriptName = this._scriptName) {
    const n = String(name || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!n) throw new Error("store: empty name");
    if (n.includes("/")) return n;
    const script = String(scriptName || "").replace(/\\/g, "/").replace(/\/+$/g, "");
    return script ? script + "/" + n : n;
  }

  store(name, value) {
    const key = this.qualify(name);
    if (isBlock(value)) value.name = key;
    this.dict.set(key, value);
    if (this._scriptId) this.owners.set(key, this._scriptId);
    return value;
  }

  define(name, value) {
    return this.store(name, value);
  }

  /**
   * User store first, then built-in site/.
   * A user value with the same path shadows the site version.
   */
  async load(path) {
    const key = String(path || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!key) return undefined;
    if (!(await this._fresh(key))) {
      const importer = this._import;
      if (importer) await importer(key);
    }
    const user = this._lookup(key);
    if (user !== undefined) return user;
    if (siteHas(key)) return siteGet(key);
    // site bag: load("geom") already handled if present;
    // also accept load("geom/ataSigned") via the map above.
    return undefined;
  }

  /** "user" | "site" | undefined */
  which(path) {
    const key = String(path || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (this.dict.has(key) || this._lookup(key) !== undefined) return "user";
    if (siteHas(key)) return "site";
    return undefined;
  }

  help(path) {
    const key = String(path || "");
    const v = this.dict.get(key) ?? siteGet(key);
    if (v && v.help) return v.help;
    if (!path) return siteList().join("\n");
    return undefined;
  }

  _lookup(key) {
    if (this.dict.has(key)) return this.dict.get(key);
    const prefix = key + "/";
    const bag = {};
    let n = 0;
    for (const [k, v] of this.dict) {
      if (k === key || k.startsWith(prefix)) {
        bag[k.slice(prefix.length) || k] = v;
        n++;
      }
    }
    if (n) return bag;
    const bare = [];
    for (const [k, v] of this.dict) {
      if (k === key || k.endsWith("/" + key)) bare.push(v);
    }
    if (bare.length === 1) return bare[0];
    return undefined;
  }

  async _fresh(key) {
    if (!this.dict.has(key) && !this._lookup(key)) return false;
    const stale = this._stale;
    if (!stale) return true;
    return !(await stale(key));
  }

  forget(name) {
    const key = String(name);
    const ok = this.dict.delete(key);
    this.owners.delete(key);
    if (!ok) this.note("forget: no " + key);
    return ok;
  }

  dropOwned(scriptId) {
    if (!scriptId) return;
    for (const [k, owner] of [...this.owners]) {
      if (owner === scriptId) {
        this.dict.delete(k);
        this.owners.delete(k);
      }
    }
  }

  resetStore() {
    this.dict = new Map();
    this.owners = new Map();
  }

  /**
   * @param {Block | string} block
   * @param {object} [opts]
   */
  show(block, opts = {}) {
    if (this._quiet) return null;
    if (this._replaceOnShow) {
      this.uses = [];
      this._replaceOnShow = false;
    }
    const root = typeof block === "string" ? this._lookup(block) : block;
    if (!isBlock(root)) {
      throw new Error("show: not a block" + (typeof block === "string" ? " (" + block + ")" : ""));
    }
    const use = {
      id: opts.id || `u${this.uses.length + 1}`,
      name: opts.name || root.name || "",
      startPoint: Array.isArray(opts.at)
        ? opts.at.map(Number)
        : Array.isArray(opts.startPoint)
          ? opts.startPoint.map(Number)
          : [0, 0],
      startAngle: opts.heading ?? opts.startAngle ?? 0,
      stroke: opts.stroke || "ink",
      width: opts.width == null ? null : Number(opts.width),
      fill: opts.fill || null,
      root,
    };
    this.uses.push(use);
    return use;
  }

  /** World window for Fit, like matplotlib figsize. Null means fit the path. */
  size(w, h) {
    this.viewSize = { w: Number(w) || 10, h: Number(h) || Number(w) || 10 };
    return this.viewSize;
  }

  lookup(name) {
    return this.dict.get(String(name));
  }

  api() {
    const self = this;
    return {
      seg(s, dtheta, fields) {
        return new Arc(s, dtheta, fields || undefined);
      },
      turn(dtheta) {
        return new Arc(0, dtheta);
      },
      ah(w, l) {
        return new Ah(w, l);
      },
      seq(...items) {
        return new Seq(items.flat());
      },
      cat(...items) {
        return new Seq(items.flat());
      },
      repeat(b, n) {
        return new Repeat(b, n);
      },
      loop(b, n) {
        return new Repeat(b, n);
      },
      scale(b, k) {
        return new Scale(b, k);
      },
      offset(b, d) {
        return new Offset(b, d);
      },
      helix(outline, opts) {
        return new Helix(outline, opts);
      },
      spokeMesh(opts) {
        return new SpokeMesh(opts);
      },
      place(block, at) {
        return placePart(block, at);
      },
      arrange(items, opts) {
        return arrangeParts(items, opts);
      },
      placeat(at, block) {
        return placeatBlock(at, block);
      },
      centroid(b) {
        return centroidOf(b);
      },
      scaleToArea(b, area) {
        return scaleToAreaOf(b, area);
      },
      centerOn(part, outline) {
        return centerOnOf(part, outline);
      },
      stack(...parts) {
        return stackParts(...parts);
      },
      plateCenter(block, plate) {
        return plateCenterOf(block, plate);
      },
      paint(b, style) {
        return new Paint(b, style);
      },
      slice(b, from, to) {
        return new Slice(b, from, to);
      },
      circle(b) {
        const block = asBlock(b);
        const bound = block.bound();
        return {
          cx: bound.cx,
          cy: bound.cy,
          r: bound.r,
          path: new Arc(2 * Math.PI * bound.r, 2 * Math.PI),
          at: [bound.cx, bound.cy - bound.r],
        };
      },
      nearest(b, x, y) {
        return asBlock(b).nearest(Number(x) || 0, Number(y) || 0);
      },
      reverse(b) {
        return new Reverse(b);
      },
      mirror(b, axisDeg) {
        return new Mirror(b, axisDeg ?? 0);
      },
      orbit(b, n, deg) {
        return new Orbit(b, n, deg);
      },
      line(from, to, extra) {
        return line(from, to, extra);
      },
      biarc(from, to, p, extra) {
        return biarc(from, to, p, extra);
      },
      ata(from, to, r0, r1, rt, extra) {
        return ata(from, to, r0, r1, rt, extra);
      },
      ataArcs(from, to, r0, r1, rt, buf) {
        return ataArcs(from, to, r0, r1, rt, buf);
      },
      deg: Math.PI / 180,
      Block,
      asPose(p) {
        return asPose(p);
      },
      ref(name) {
        return new Ref(name, (n) => self.dict.get(n));
      },
      store(name, value) {
        return self.store(name, value);
      },
      define(name, value) {
        return self.store(name, value);
      },
      load(path) {
        return self.load(path);
      },
      which(path) {
        return self.which(path);
      },
      help(path) {
        const text = path ? self.help(path) : API_HELP;
        self.note(text || "(no help)");
        return text;
      },
      get script() {
        return self._scriptName;
      },
      forget(name) {
        return self.forget(name);
      },
      show(b, opts) {
        return self.show(b, opts);
      },
      show3D(b, printer) {
        if (self._quiet) return null;
        const mesh = tubeMesh(asBlock(b), printer);
        const hook = typeof window !== "undefined" && window.drawingRepl && window.drawingRepl.show3d;
        if (hook) hook(mesh);
        return mesh;
      },
      async showGcode(source, printer) {
        if (self._quiet) return null;
        const mesh = await gcodeToMesh(source, printer);
        const hook = typeof window !== "undefined" && window.drawingRepl && window.drawingRepl.show3d;
        if (hook) hook(mesh);
        return mesh;
      },
      size(w, h) {
        return self.size(w, h);
      },
      shown() {
        return self.uses.map((u) => u.root);
      },
      clear() {
        self.uses = [];
      },
      resetStore() {
        self.resetStore();
        self.note("store cleared");
      },
      list() {
        const names = [...self.dict.keys()];
        self.note(names.join(" ") || "(empty)");
        return names;
      },
      print(...args) {
        self.note(args.map(describe).join(" "));
      },
      printer(over) {
        return printerDefaults(over);
      },
      gcode(block, printer) {
        return gcodeLines(asBlock(block), printer);
      },
      gcodeStats(block, printer) {
        return gcodeStats(asBlock(block), printer);
      },
      tube(block, printer) {
        return tubeMesh(asBlock(block), printer);
      },
      downloadGcode(name, block, printer) {
        return downloadLines(name || "part.gcode", gcodeLines(asBlock(block), printer));
      },
      preview3d(block, printer) {
        return this.show3D(block, printer);
      },
      form(title, fields) {
        const hook = typeof window !== "undefined" && window.drawingRepl && window.drawingRepl.form;
        if (!hook) return Promise.resolve(Object.fromEntries((fields || []).map((f) => [f.key, f.value])));
        return hook(title, fields);
      },
    };
  }

  /**
   * Run `src` against the existing store.
   * Uses previously shown by this scriptId are replaced.
   * On throw, restore dict and uses.
   */
  async run(src, { scriptId = "", scriptName = "", quiet = false } = {}) {
    const prevDict = new Map(this.dict);
    const prevOwners = new Map(this.owners);
    const prevUses = this.uses.slice();
    const prevId = this._scriptId;
    const prevName = this._scriptName;
    const prevQuiet = this._quiet;
    this.dropOwned(scriptId);
    if (!quiet) this._replaceOnShow = true;
    else if (scriptId) this.uses = this.uses.filter((u) => u.scriptId !== scriptId);
    this._scriptId = scriptId;
    this._scriptName = scriptName;
    this._quiet = quiet;
    const api = this.api();
    const names = Object.keys(api);
    const markedFrom = this.uses.length;
    try {
      const fn = new Function(...names, `"use strict";\nreturn (async () => {\n${src}\n})();\n`);
      const result = await fn(...names.map((k) => api[k]));
      // v98: a script may return {print3D, render3D, render2D, info, printer}; nothing is computed until
      // one of them is called. The app calls the preview ones here; the board's job runner only print3D().
      if (!quiet) {
        this.result = isScriptResult(result) ? result : null;
        if (typeof this.onResult === "function") this.onResult(scriptName, this.result); // v105: Printable registry
        if (this.result && this.consumeResult !== false) await this.consume(this.result, api);
      }
      if (scriptId) {
        for (let i = markedFrom; i < this.uses.length; i++) {
          this.uses[i].scriptId = scriptId;
        }
      }
      this.note(
        `ok · ${this.dict.size} stored · ${this.uses.length} shown · ${this.totalArcs()} arcs`,
      );
    } catch (err) {
      this.dict = prevDict;
      this.owners = prevOwners;
      this.uses = prevUses;
      this._scriptId = prevId;
      this._scriptName = prevName;
      this.note("err " + (err && err.message ? err.message : String(err)));
      throw err;
    } finally {
      this._quiet = prevQuiet;
      this._replaceOnShow = false;
    }
  }

  /**
   * v98: the app's use of a returned script object: render2D(), render3D(p), info(p).
   * v105: no "Save G-code?" question any more: the Editor shows Send job / Download G-code / Simulate G-code
   * buttons for a printable script (print3D(p), p = printer(result.printer)).
   */
  async consume(r, api) {
    const p = printerDefaults(r.printer || {});
    if (typeof r.render2D === "function") await r.render2D();
    if (typeof r.render3D === "function") await r.render3D(p);
    if (typeof r.info === "function") {
      const i = await r.info(p);
      if (i && Number.isFinite(i.volume)) {
        this.note(`volume ${i.volume.toFixed(0)} mm³` + (Number.isFinite(i.minutes) ? ` · about ${i.minutes.toFixed(1)} min` : ""));
      }
    }
  }

  totalArcs() {
    let n = 0;
    for (const use of this.uses) {
      try {
        n += use.root.arcCount();
      } catch {
        /* ignore */
      }
    }
    return n;
  }

  flattenUse(use) {
    const tagged = use.root.flatten({ paint: usePaint(use) });
    return {
      id: use.id,
      name: use.name,
      startPoint: use.startPoint.slice(),
      startAngle: use.startAngle,
      stroke: use.stroke,
      width: use.width,
      fill: use.fill,
      turtlePath: tagged.map(([s, da]) => [s, da]),
      tagged,
      interface: use.root.interface(),
    };
  }

  flattened() {
    return this.uses.map((u) => this.flattenUse(u));
  }

  namedList() {
    return [...this.dict.entries()].map(([name, value]) => describeStored(name, value));
  }
}

function describeStored(name, value) {
  if (isBlock(value)) {
    return {
      name,
      type: value.type || (value.constructor && value.constructor.name) || "block",
      id: value.id,
      interface: value.interface(),
      arcs: value.arcCount(),
      length: value.length(),
      text: value.describe(),
    };
  }
  const type = value == null
    ? "null"
    : isBlock(value)
      ? value.type || value.constructor.name || "block"
      : Array.isArray(value)
        ? "array"
        : typeof value;
  const label = type === "function" ? value.name || "function" : type;
  return {
    name,
    type: label,
    id: "",
    interface: null,
    arcs: "",
    length: "",
    text: `${label} ${name}`,
  };
}

export function describe(v) {
  if (v == null) return String(v);
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  if (isBlock(v)) return v.describe();
  if (v && v.root instanceof Block) {
    return `use ${v.id} ${v.root.describe()}`;
  }
  if (v && typeof v === "object") {
    const bits = Object.entries(v)
      .filter(([, val]) => typeof val !== "object")
      .map(([k, val]) => `${k}=${typeof val === "number" ? Number(val.toFixed(4)) : val}`);
    if (bits.length) return bits.join(" ");
  }
  return String(v);
}

export function isExamplesPath(name) {
  const n = String(name || "").replace(/\\/g, "/");
  return n === "Examples" || n.startsWith("Examples/");
}

export function isTrashPath(name) {
  const n = String(name || "").replace(/\\/g, "/");
  return n === "trash" || n.startsWith("trash/");
}

function uniqueScriptName(name, taken) {
  if (!taken.has(name)) return name;
  let i = 2;
  while (taken.has(`${name}-${i}`)) i += 1;
  return `${name}-${i}`;
}

/**
 * Examples/ is a built-in read-only folder. Drop stored copies that still
 * match the JS string, and move any edited copy to trash/Examples/... so
 * the user's changes are not lost.
 */
export function migrateExampleScripts(scripts, examples = EXAMPLES) {
  const list = Array.isArray(scripts) ? scripts : [];
  const taken = new Set();
  for (const s of list) {
    const name = s && s.name != null ? String(s.name) : "";
    if (name && !isExamplesPath(name)) taken.add(name);
  }
  const kept = [];
  const moved = [];
  const dropped = [];
  for (const s of list) {
    const name = s && s.name != null ? String(s.name) : "";
    if (!isExamplesPath(name)) {
      kept.push(s);
      continue;
    }
    const builtin = Object.prototype.hasOwnProperty.call(examples, name) ? examples[name] : undefined;
    if (builtin != null && String(s.text || "") === String(builtin)) {
      dropped.push({ id: s && s.id, name });
      continue;
    }
    const dest = uniqueScriptName(name.startsWith("trash/") ? name : "trash/" + name, taken);
    taken.add(dest);
    kept.push({ ...s, name: dest });
    moved.push({ id: s && s.id, from: name, to: dest });
  }
  return { scripts: kept, moved, dropped };
}

export function newScript(name = "Script", text = "") {
  return {
    id: "s" + Math.random().toString(36).slice(2, 8),
    name,
    text,
    ok: false,
  };
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem("arc-drawing-repl-v1");
    if (!raw) {
      return {
        scripts: [newScript("spoke", DEFAULT_SCRIPT)],
        active: 0,
        shader: "phong",
        showPlate: true,
      };
    }
    const data = JSON.parse(raw);
    if (data && Array.isArray(data.scripts) && data.scripts.length) {
      const incoming = data.scripts.map((s, i) => ({
        id: s.id || "s" + i,
        name: s.name || "Script " + (i + 1),
        text: String(s.text || ""),
        ok: s.ok === true,
      }));
      const migration = migrateExampleScripts(incoming);
      const scripts = migration.scripts.length ? migration.scripts : [newScript("spoke", DEFAULT_SCRIPT)];
      let active = 0;
      const prev = incoming[clampIndex(data.active, incoming.length)];
      if (prev) {
        const idx = scripts.findIndex((s) => s.id === prev.id);
        active = idx >= 0 ? idx : 0;
      }
      return {
        scripts,
        active,
        shader: data.shader === "flat" ? "flat" : "phong",
        showPlate: data.showPlate !== false,
        ...clipSettings(data), // v102: clipOn, clipTop, clipBot, clipDz (migrates v100/v101 clipMode)
        layout: data.layout, // v101: {leftViews, rightViews, leftOpen, rightOpen}
        exampleMigration: { moved: migration.moved, dropped: migration.dropped },
      };
    }
    if (data && typeof data.script === "string") {
      return { scripts: [newScript("Script", data.script)], active: 0, shader: "phong", showPlate: true };
    }
  } catch {
    /* ignore */
  }
  return { scripts: [newScript("spoke", DEFAULT_SCRIPT)], active: 0, shader: "phong", showPlate: true };
}

export function saveSession(session) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        scripts: session.scripts.filter((s) => !isExamplesPath(s && s.name)).map((s) => ({
          id: s.id,
          name: s.name,
          text: s.text,
          ok: s.ok === true,
        })),
        active: session.active,
        shader: session.shader === "flat" ? "flat" : "phong",
        showPlate: session.showPlate !== false,
        clipOn: session.clipOn === true, // v102
        clipTop: session.clipTop,
        clipBot: session.clipBot,
        clipDz: +session.clipDz > 0 ? +session.clipDz : 0.2,
        layout: session.layout, // v101
        saved: Date.now(),
      }),
    );
  } catch {
    /* quota / private mode */
  }
}

function usePaint(use) {
  return {
    stroke: use.stroke || "ink",
    width: use.width == null ? 1.6 : use.width,
    fill: use.fill || null,
  };
}

function clampIndex(i, n) {
  const v = Number(i);
  if (!n) return 0;
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(n - 1, v | 0));
}

// v102: Z clip settings from a saved session. Older sessions (v100/v101) stored clipMode
// ("off" | "seethrough" | "solid" | "depth") and clipLayerH; map them to the matching RGBA / Δz.
export function clipSettings(data) {
  const d = data || {};
  const rgba = (v, fb) => (Array.isArray(v) && v.length >= 4 && v.slice(0, 4).every((x) => Number.isFinite(+x)) ? v.slice(0, 4).map((x) => Math.max(0, Math.min(1, +x))) : fb);
  const amber = [0.878, 0.478, 0.22, 1];
  let out = { clipOn: d.clipOn === true, clipTop: rgba(d.clipTop, amber), clipBot: rgba(d.clipBot, amber), clipDz: +d.clipDz > 0 ? +d.clipDz : 0.2 };
  if (d.clipOn === undefined && typeof d.clipMode === "string") {
    const old = {
      seethrough: { clipOn: true, clipTop: [0, 0, 0, 0], clipBot: [0, 0, 0, 0] },
      solid: { clipOn: true, clipTop: amber, clipBot: amber },
      depth: { clipOn: true, clipTop: [1, 0.722, 0.341, 1], clipBot: [0.239, 0.11, 0.051, 1] },
    }[d.clipMode] || { clipOn: false };
    out = { ...out, ...old, clipDz: +d.clipLayerH > 0 ? +d.clipLayerH : 0.2 };
  }
  return out;
}
