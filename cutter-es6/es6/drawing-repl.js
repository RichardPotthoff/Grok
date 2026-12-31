/**
 * Constrained JS REPL over lazy blocks.
 *
 * The script is the document. v107l: a script's globals are only load and print; its return value is its
 * default export, which load(path) returns (like an ES6 import). The library functions come from load of site
 * paths ("blocks", "spoke", "path-weight", "gcode", "geom", "brickwork"); the app's drawing functions are the ui object passed to
 * render2D(ui) / render3D(ui, p) (and the body's third parameter). Flatten happens at show / paint only.
 */

import { Block, asBlock, isBlock } from "./blocks.js";
import { siteGet, siteHas, siteList } from "./site.js";
import { downloadLines, gcodeLines, printerDefaults, tubeMesh, gcodeToMesh } from "./gcode.js";

export const STORAGE_KEY = "arc-drawing-repl-v2";

/** v98: a script's returned object {print3D?, render3D?, render2D?, info?, printer?, name?} (v105: print → print3D) */
export function isScriptResult(r) {
  return !!r && typeof r === "object" && ["print3D", "render3D", "render2D", "info"].some((k) => typeof r[k] === "function");
}
/** v105: a printable script result (the board and the Editor's Send / Download / Simulate use print3D(p)) */
export function isPrintable(r) {
  return !!r && typeof r === "object" && typeof r.print3D === "function";
}

// ---- v108i: Modular Examples/CookieCutters (Outlines, CrossSections, ready-to-print plates) --------

export const OUTLINE_CIRCLE_SCRIPT = `// Circle cookie-cutter outline (from cookiecutter_marimo.py: PlainSegments).
const { seg, deg } = await load("blocks");
function circleOutline({ c = 50 } = {}) {
  return seg(c, 360 * deg);
}
const outline = circleOutline();
return {
  name: "circleOutline",
  circleOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(outline, { name: "circle", stroke: "ink" }),
};
`;

export const OUTLINE_SCALLOPED_SCRIPT = `// Scalloped cookie-cutter outline (from cookiecutter_marimo.py: ScallopedSegments).
const { seq, seg, repeat, deg } = await load("blocks");
function scallopedOutline({ n = 9, a = 150 } = {}) {
  return repeat(seq(seg(1.0, (360 / n - a) * deg), seg(2, a * deg)), n);
}
const outline = scallopedOutline();
return {
  name: "scallopedOutline",
  scallopedOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(outline, { name: "scalloped", stroke: "ink" }),
};
`;

export const OUTLINE_HEART_SCRIPT = `// Heart cookie-cutter outline (from cookiecutter_marimo.py: HeartSegments, exact symmetric closure).
const { seq, seg, deg, placeat } = await load("blocks");
function heartOutline({ lobe = 10 } = {}) {
  const half = (L) => seq(
    seg(0.45, -45 * deg),
    seg(lobe, 180 * deg),
    seg(L, -10 * deg),
    seg(0.55, 55 * deg),
  );
  const x0 = half(6.91).interface()[0], x1 = half(7.91).interface()[0];
  // v108l: no 180 deg turn inside the loop (it flipped every other lap); plates / render2D rotate it with placeat(..., Math.PI)
  return half(6.91 - x0 / (x1 - x0)).addreverse();
}
const outline = heartOutline();
return {
  name: "heartOutline",
  heartOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(placeat([0, 0, Math.PI], outline), { name: "heart", stroke: "ink" }), // v108l: upright display
};
`;

export const OUTLINE_STAR_SCRIPT = `// Parametric star cookie-cutter outline (from cookiecutter_marimo.py: StarSegments).
const { seq, seg, repeat, deg } = await load("blocks");
function starOutline({ n = 5, a = 130, side = 8, rTip = 2, rValley = 3.2 } = {}) {
  return repeat(seq(
    seg(rTip, -(a - 360 / n) * deg),
    seg(side, 0),
    seg(rValley, a * deg),
    seg(side, 0),
  ), n);
}
const outline = starOutline();
return {
  name: "starOutline",
  starOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(outline, { name: "star", stroke: "ink" }),
};
`;

export const OUTLINE_DUCK_SCRIPT = `// Duck cookie-cutter outline (closed CCW with G1 biarc).
const { seq, seg, biarc, deg } = await load("blocks");
function duckOutline() {
  const data = [
    [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
    [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
    [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
  ];
  const open = seq(...data.map((s) => seg(...s)));
  return seq(open, biarc(open.interface(), [0, 0, 0]));
}
const outline = duckOutline();
return {
  name: "duckOutline",
  duckOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(outline, { name: "duck", stroke: "ink" }),
};
`;

export const OUTLINE_TREE_SCRIPT = `// Tree cookie-cutter outline (from cookiecutter_marimo.py: TreeSegments, exact symmetric closure).
const { seq, seg, deg, placeat } = await load("blocks");
function treeOutline({ n = 4, a = 140 } = {}) {
  const items = [seg(0.75, 40 * deg)];
  for (let i = 0; i < n; i++) {
    items.push(seg(3, 0));
    if (i < n - 1) items.push(seg(1.5, a * deg), seg(0.6, 0), seg(1.0, -a * deg));
  }
  items.push(seg(1.5, a * deg));
  const branch = seq(...items);
  // v108l: no 180 deg turn inside the loop (it flipped every other lap); plates / render2D rotate it with placeat(..., Math.PI)
  return seq(branch, seg(branch.interface()[0], 0)).addreverse();
}
const outline = treeOutline();
return {
  name: "treeOutline",
  treeOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(placeat([0, 0, Math.PI], outline), { name: "tree", stroke: "ink" }), // v108l: upright display
};
`;

export const OUTLINE_ROUNDED_RECT_SCRIPT = `// Rounded-rectangle cookie-cutter outline (quarter + .addreverse().repeat(2)).
const { seq, seg } = await load("blocks");
function roundedRectOutline({ w = 60, h = 40, r = 8 } = {}) {
  const quarter = seq(seg(w / 2 - r), seg(r * Math.PI / 2, Math.PI / 2), seg(h / 2 - r));
  return quarter.addreverse().repeat(2);
}
const outline = roundedRectOutline();
return {
  name: "roundedRectOutline",
  roundedRectOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(outline, { name: "roundedRect", stroke: "ink" }),
};
`;

export const OUTLINE_FOOTBALL_SCRIPT = `// Football cookie-cutter outline (from an old Pascal version): lace seam + ata connector around the tip, mirrored with .addreverse().
const { seq, seg, deg } = await load("blocks");
function footballOutline({ a = 3, d = 25, D = 28, r0 = 30, r1 = 30, rt = 3.5 } = {}) {
  return seq(
    seg(a / 2, -(45 - d / 6) * deg),
    seq(seg(a, -(-90 - d / 6) * deg), seg(a, -(90 - d / 6) * deg)).repeat(2),
    seg(a / 2, -(-45 - d / 6) * deg),
  )
    .ataTo([0, D, 180 * deg], r0, r1, rt) // from the seam's end to [0, D, 180 deg] in this outline's frame
    .addreverse();
}
const outline = footballOutline();
return {
  name: "footballOutline",
  footballOutline,
  outline,
  block: outline,
  render2D: (ui) => ui.show(outline, { name: "football", stroke: "ink" }),
};
`;

export const CROSS_STANDARD_SCRIPT = `// Standard cookie-cutter cross-section: brickwork spine (outer + void + centre beam) + tapered blade.
// Reuse: const { standardCross, makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard")
const { seq, seg, turn, ata, reverse, mirror, repeat, placeat, deg } = await load("blocks");
const { cookieCutter, brickPreview } = await load("brickwork");
const oo = Infinity;

function standardCross({ hs = 5.0, wst = 1.2, w = 0.71 } = {}) {
  const half1 = seq(ata([0, 0, 0], [2.5, 1.8, 90 * deg], oo, 3, 0.5));
  const outerHalf = seq(half1, ata(half1.interface(), [0.5 * wst, hs, 180 * deg], 1.5, 0, oo), seg(0.5 * wst));
  const outer = seq(outerHalf, reverse(outerHalf));
  const voidHalf = seq(
    ata([0, w, 0], [2.5 - w, 1.8, 90 * deg], oo, 3 - w, 0.5),
    ata([2.5 - w, 1.8, 90 * deg], [0.25, hs - 1.2 * w, 180 * deg], 1.5 - w, 0, oo),
    seg(0.25, 0),
  );
  const hole = mirror(seq(voidHalf, reverse(voidHalf)));
  const beam = repeat(seq(seg(0.25), turn(90 * deg), seg(hs - 2.2 * w), turn(90 * deg), seg(0.25)), 2);
  return seq(placeat([0, 0, 0], outer), placeat([0, w, 180 * deg], hole), placeat([0, w, 0], beam));
}

// Build a centred cookie cutter and attach .preview (centroid-aligned 2D outline for fast 2D / Gallery views)
function makeCutter(outline, o = {}) {
  const cross = o.cross || standardCross(o);
  const cutter = cookieCutter(outline, { area: 2500, hs: 5.0, H: 10, hl: 0.2, ...o, cross });
  const preview = seq(cutter.outline);
  preview.start = cutter.start;
  cutter.preview = preview;
  return cutter;
}

const PRINTER = { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 };
const cross = standardCross();
const opts = { hl: 0.2, wmin: 0.5, wmax: 1.0, z0: 0, z1: 5.0 };

return {
  name: "standardCross",
  standardCross,
  makeCutter,
  PRINTER,
  cross,
  opts,
  render2D: (ui) => ui.show(brickPreview(cross, opts), { name: "standardCross", width: 0.05 }),
};
`;








export const MIXED_PLATE_SCRIPT = `// Mixed build plate (200 x 200 mm): duck + hotend primer on the left, star on the right.
// Loads outlines, cross-section, and primer from Examples; runs identically on the app and the ESP32.
const { seq, placeat, deg } = await load("blocks");
const { printInfo } = await load("brickwork");
const { duckOutline } = await load("Examples/CookieCutters/Outlines/duck");
const { starOutline } = await load("Examples/CookieCutters/Outlines/star");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");
const { HotendPrimer } = await load("Examples/PrinterTests/hotendPrimer");

const primer = new HotendPrimer(7, 1, 4);
const duck = makeCutter(duckOutline(), { area: 2500 });
const star = makeCutter(starOutline({ n: 5 }), { area: 2500 });

const duckWithPrimer = seq(placeat([0, 0, 0], primer), placeat([0, 0, 0], duck));
const plate = seq(
  placeat([52, 100, 0], duckWithPrimer),
  placeat([150, 100, 90 * deg, 0.2], star),
);

return {
  name: "mixedPlate",
  gallery: true,
  HotendPrimer,
  duckWithPrimer,
  plate,
  block: plate,
  printer: PRINTER,
  print3D: (p) => plate,
  render3D: (ui, p) => ui.show3D(plate, p),
  render2D: (ui) => {
    ui.show(placeat([52, 100, 0], primer), { stroke: "muted", width: 0.8 });
    ui.show(placeat([52, 100, 0], duck.preview), { name: "duck", stroke: "ink", width: 2.5 });
    ui.show(placeat([150, 100, 90 * deg], star.preview), { name: "star", stroke: "ink", width: 2.5 });
  },
  info: (p) => printInfo(plate, p),
};
`;

export const DEFAULT_SCRIPT = MIXED_PLATE_SCRIPT;

export const HOTEND_PRIMER_SCRIPT = `// Hotend primer: a flat spiral, n turns inward, one bead of width w (Richard's script).
// v106: this.start puts the part's origin at the spiral centre, so
// placeat([x, y, 0], new HotendPrimer()) centres it on (x, y), e.g. inside a cookie cutter.
// Reuse: const { HotendPrimer } = await load("Examples/PrinterTests/hotendPrimer")
const { Block, placeat } = await load("blocks");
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
  render2D: (ui) => ui.show(hp),
  render3D: (ui, p) => ui.show3D(job, p),
};
`;

export const SPOKE_CAM_SCRIPT = `// Cam outlines woven into a spoke mesh.
const { seq, ata, offset, reverse, deg, Block } = await load("blocks");
const { spokeMesh } = await load("spoke");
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
return {
  Cam,
  cam,
  mesh,
  block: mesh,
  render3D: (ui) => ui.show3D(mesh),
};
`;

export const CXF_BRICKWORK_SCRIPT = `// CXF glyph "b" (QCAD font format) as a filled 2D shape and as a brickwork cross-section.
// PLC = closed bulge polyline (x, y, bulge per vertex, bulge = tan(turn / 4)). QCAD draws the outer
// loop CW and the hole CCW; brickwork fills by the nonzero winding rule, so the loops are used as written.
// The loops are placed with placeat, joined by pen-up travels (no connector).
const { cxfGlyph, scale } = await load("blocks");
const { brickPreview, brickStats } = await load("brickwork");

const glyphB = \`[0062] b
PLC 0,0,0,0,9,0,0.25,9,0,0.25,6,0,2.5,6,-0.4142,4,4.5,0,4,1.5,-0.4142,2.5,0,0
PLC 3.75,1.5,0,3.75,4.5,0.4142,2.5,5.75,0,0.25,5.75,0,0.25,0.25,0,2.5,0.25,0.4142\`;

const glyph = cxfGlyph(glyphB);          // as written: outer CW, hole CCW
const k = 2.4;                          // wall 0.25 units -> 0.6 mm
const b = scale(glyph, k);
const opts = { hl: 0.2, wmin: 0.5, wmax: 1.0 };

return {
  name: "cxf b",
  glyphB,
  glyph,
  b,
  block: b,
  render2D(ui) {
    const st = brickStats(b, opts);
    print("b wall", 0.25 * k, "mm, area", b.area().toFixed(3), "mm^2, bricks", st.count);
    ui.show(b, { name: "b", fill: "accent", stroke: "ink", width: 0.05 });
    ui.show(brickPreview(b, opts), { at: [6 * k, 0], name: "b brickwork", width: 0.05 });
  },
};
`;

export const SPOKE_CAM_PLATE_SCRIPT = `// Spoke-cam plate (ready to print, with hotend primer beside the cam).
const { seq, placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { mesh } = await load("Examples/PowerTransmission/spokeCam");
const { HotendPrimer } = await load("Examples/PrinterTests/hotendPrimer");

const primer = new HotendPrimer(7, 1, 4);
const cam = placeat([95, 100, 0], mesh);
const plate = seq(placeat([115, 100, 0], primer), cam); // v108k: primer 20 mm beside the cam; v108p: primer first

return {
  name: "spokeCamPlate",
  gallery: true,
  mesh,
  plate,
  block: plate,
  print3D: (p) => plate,
  render3D: (ui, p) => ui.show3D(plate, p),
  render2D: (ui) => {
    ui.show(cam, { name: "spokeCam", stroke: "ink" });
    ui.show(placeat([115, 100, 0], primer), { stroke: "muted", width: 0.8 });
  },
  // Gallery thumbnail: the cam alone, as a small 3D "surface" rendering
  renderGalleryPreview: (ui) => ui.show3D(mesh, { lod: "surface" }),
  info: (p) => printInfo(plate, p),
};
`;


export const CROSS_ONE_PIECE_SCRIPT = `// v109: one-piece cookie-cutter cross-section (spine + tapered blade in one outline).
// Reuse: const { onePieceCross, makeOnePieceCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/onePiece")
const { brickPreview, onePieceCross, onePieceCutter } = await load("brickwork");

// One-piece cutter on an outline (regular brickwork layers).
function makeOnePieceCutter(outline, o = {}) {
  const cross = o.cross || onePieceCross(o);
  return onePieceCutter(outline, { area: 2500, hs: 5.0, H: 10, hl: 0.2, ...o, cross });
}

const PRINTER = { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 };
const cross = onePieceCross();
const opts = { hl: 0.2, wmin: 0.5, wmax: 1.0, z0: 0 };

return {
  name: "onePieceCross",
  onePieceCross,
  makeOnePieceCutter,
  PRINTER,
  cross,
  opts,
  render2D: (ui) => ui.show(brickPreview(cross, opts), { name: "onePieceCross", width: 0.05 }),
};
`;

export const BRICKWORK_CUTTER_SCRIPT = `// v109a: duck cookie cutter from the one-piece cross-section, regular brickwork layers all the way up
// for comparison with the 2-piece duckPlate.
const { seq, placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { duckOutline } = await load("Examples/CookieCutters/Outlines/duck");
const { makeOnePieceCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/onePiece");
const { HotendPrimer } = await load("Examples/PrinterTests/hotendPrimer");

const primer = new HotendPrimer(7, 1, 4);
const cutter = makeOnePieceCutter(duckOutline(), { area: 2500 });
const plate = seq(placeat([100, 100, 0], primer), placeat([100, 100, 0], cutter));

return {
  name: "brickworkCutter",
  gallery: true,
  cutter,
  plate,
  block: plate,
  printer: PRINTER,
  print3D: (p) => plate,
  render3D: (ui, p) => ui.show3D(plate, p),
  render2D: (ui) => {
    ui.show(placeat([100, 100, 0], primer), { stroke: "muted", width: 0.8 });
    ui.show(placeat([100, 100, 0], cutter.preview), { name: "brickwork", stroke: "ink", width: 2.5 });
  },
  info: (p) => printInfo(plate, p),
};
`;

export const FLANGED_SCRIPT = `// v109b: flanged ring from 3 stacked parts (not a cookie cutter): brickwork bottom flange (z 0…2),
// revolvedHelix sleeve (z 2…10, radius and wall width vary with z), brickwork top flange (z 10…14,
// v109c: starts on the sleeve's top bead and flares out at 45°).
// Ring centred at (100, 100); the 7 mm primer sits beside it (the ring hole is too small for it).
const blocks = await load("blocks");
const { seq, placeat, centerOn, seg, turn } = blocks;
const { printInfo, spine, revolvedHelix } = await load("brickwork");
const { circleOutline } = await load("Examples/CookieCutters/Outlines/circle");
const { HotendPrimer } = await load("Examples/PrinterTests/hotendPrimer");

const hl = 0.2;
const ringOutline = circleOutline();
const R = 50 / (2 * Math.PI); // radius of the circle outline (circumference 50)

// rectangular flange cross-section: x = offset from the outline, y = z (absolute)
function flangeCross(x0, x1, z0, z1) {
  const pts = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
  // start at the origin: pen-up move to the first corner (absolute x, z), so y = z can start above 0
  const items = [turn(Math.atan2(z0, x0)), seg(Math.hypot(x0, z0), 0, { width: 0 }), turn(-Math.atan2(z0, x0))];
  let h = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 4];
    const a = Math.atan2(by - ay, bx - ax);
    items.push(turn(a - h), seg(Math.hypot(bx - ax, by - ay)));
    h = a;
  }
  return seq(...items);
}
// closed polygon cross-section through pts ([x = offset, y = z]), starting at the origin like flangeCross
function polyCross(pts) {
  const [x0, z0] = pts[0];
  const items = [turn(Math.atan2(z0, x0)), seg(Math.hypot(x0, z0), 0, { width: 0 }), turn(-Math.atan2(z0, x0))];
  let h = 0;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
    const a = Math.atan2(by - ay, bx - ax);
    items.push(turn(a - h), seg(Math.hypot(bx - ax, by - ay)));
    h = a;
  }
  return seq(...items);
}

const bottom = spine(ringOutline, flangeCross(-3, 3, 0, 2), { hl, wmin: 0.5, wmax: 1.0, z0: 0, z1: 2 });
centerOn(bottom, ringOutline);
// sleeve: cone from the ring radius R at z 2 to R + 2 at z 10, wall 0.9 → 0.7 mm
const sleeve = revolvedHelix((z) => R + 2 * (z - 2) / 8, 8, { z0: 2, hl, width: (z) => 0.9 - 0.2 * (z - 2) / 8 });
// v109c: the top flange starts on the sleeve's top bead (offsets 1.65…2.35 at z 10) and flares out at 45°
// to offsets -1…3 at z 12.65 / 10.65, then straight up to the flat top at z 14 (no unsupported overhang)
// (the spine mirrors the cross-section x, so the polygon is written with negated offsets)
const topCross = polyCross([[-1.65, 10], [1, 12.65], [1, 14], [-3, 14], [-3, 10.65], [-2.35, 10]]);
const top = spine(ringOutline, topCross, { hl, wmin: 0.5, wmax: 1.0, z0: 10, z1: 14 });
centerOn(top, ringOutline);
// the 3 parts placed in the ring's own frame (centres at (0, 0)); a seq of placeats is not placed again as a whole
const ringPart = seq(placeat([0, 0, 0], bottom), placeat([0, 0, 0, 2], sleeve), placeat([0, 0, 0, 10], top));
const ringPreview = seq(ringOutline); // centred 2D outline
ringPreview.start = bottom.start;

const primer = new HotendPrimer(7, 1, 4);
const plate = seq(placeat([128, 100, 0], primer), placeat([100, 100, 0], bottom), placeat([100, 100, 0, 2], sleeve), placeat([100, 100, 0, 10], top));
const PRINTER = { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 };

return {
  name: "flangedRing",
  gallery: true,
  bottom,
  sleeve,
  top,
  ringPart,
  ringPreview,
  plate,
  block: plate,
  printer: PRINTER,
  print3D: (p) => plate,
  render3D: (ui, p) => ui.show3D(plate, p),
  render2D: (ui) => {
    ui.show(placeat([128, 100, 0], primer), { stroke: "muted", width: 0.8 });
    ui.show(placeat([100, 100, 0], ringPreview), { name: "flanged", stroke: "ink", width: 2.5 });
  },
  // Gallery thumbnail: the flanged ring as a small 3D "surface" rendering
  renderGalleryPreview: (ui) => ui.show3D(ringPart, { lod: "surface" }),
  info: (p) => printInfo(plate, p),
};
`;


export const THREAD_SHELL_SCRIPT = `// v110b: parametric single-wall thread shell designer (threadShell): fundamental-triangle profile
// with standard Thread calculator (ISO, Acme, Printable 45°), Copy snippet, and Add to Plate.
// Open the Params pane on either side rail to populate from a standard or tune parameters live.
const { placeat } = await load("blocks");
const { printInfo, threadShell } = await load("brickwork");

const DEFAULTS = {
  majorDia: 18.95, pitch: 2.5, threadAngle: 60,
  majorFlat: 0.125, majorFillet: 0, minorFlat: 0, minorFillet: 0.144,
  starts: 1, leftHand: false, height: 12, hl: 0.2, width: 0.75,
};
const params = {
  majorDia:    { label: "Major dia",       value: DEFAULTS.majorDia,    min: 4,    max: 60,   step: 0.05,  unit: "mm" },
  pitch:       { label: "Pitch",           value: DEFAULTS.pitch,       min: 0.5,  max: 10,   step: 0.05,  unit: "mm" },
  threadAngle: { label: "Thread angle",    value: DEFAULTS.threadAngle, min: 15,   max: 120,  step: 1,     unit: "°" },
  majorFlat:   { label: "Major flat",      value: DEFAULTS.majorFlat,   min: 0,    max: 0.45, step: 0.005, unit: "×P" },
  majorFillet: { label: "Major fillet",    value: DEFAULTS.majorFillet, min: 0,    max: 0.3,  step: 0.002, unit: "×P" },
  minorFlat:   { label: "Minor flat",      value: DEFAULTS.minorFlat,   min: 0,    max: 0.45, step: 0.005, unit: "×P" },
  minorFillet: { label: "Minor fillet",    value: DEFAULTS.minorFillet, min: 0,    max: 0.3,  step: 0.002, unit: "×P" },
  starts:      { label: "Starts",          value: DEFAULTS.starts,      min: 1,    max: 6,    step: 1 },
  leftHand:    { label: "Left-hand",       value: DEFAULTS.leftHand,    type: "bool" },
  height:      { label: "Height",          value: DEFAULTS.height,      min: 2,    max: 40,   step: 0.5,   unit: "mm" },
  hl:          { label: "Layer height",    value: DEFAULTS.hl,          min: 0.08, max: 0.4,  step: 0.01,  unit: "mm" },
  width:       { label: "Extrusion width", value: DEFAULTS.width,       min: 0.3,  max: 1.2,  step: 0.01,  unit: "mm" },
};

const SIZES = { M8: 8, M10: 10, M12: 12, M16: 16, M20: 20, M24: 24, M30: 30 };
const PITCHES = {
  "ISO":           { M8: 1.25, M10: 1.5, M12: 1.75, M16: 2.0, M20: 2.5, M24: 3.0, M30: 3.5 },
  "Acme":          { M8: 2.0,  M10: 2.5, M12: 3.0,  M16: 4.0, M20: 4.0, M24: 5.0, M30: 6.0 },
  "Printable 45°": { M8: 2.0,  M10: 2.5, M12: 3.0,  M16: 3.5, M20: 4.0, M24: 5.0, M30: 6.0 },
};

const calculator = {
  title: "Thread calculator",
  fields: {
    standard:  { type: "select", label: "Standard",  options: ["ISO", "Acme", "Printable 45°"], value: "ISO" },
    kind:      { type: "select", label: "Thread",    options: ["Outside (bolt)", "Inside (nut)"], value: "Outside (bolt)" },
    size:      { type: "select", label: "Size",      options: ["M8", "M10", "M12", "M16", "M20", "M24", "M30"], value: "M20" },
    tolerance: { type: "float",  label: "Tolerance", value: 0.3, min: 0, max: 1.0, step: 0.05, unit: "mm" },
  },
  apply(c = {}, cur = {}) {
    const std = PITCHES[c.standard] ? c.standard : "ISO";
    const sz = SIZES[c.size] ? c.size : "M20";
    const D = SIZES[sz];
    const w = Number.isFinite(Number(cur.width)) ? Number(cur.width) : DEFAULTS.width;
    const tol = Number.isFinite(Number(c.tolerance)) ? Number(c.tolerance) : 0.3;
    const isNut = c.kind === "Inside (nut)";
    const round3 = (x) => Math.round(x * 1000) / 1000;
    const majorDia = round3(isNut ? D + w + tol : D - w - tol);
    const pitch = PITCHES[std][sz];
    if (std === "Acme") {
      return { majorDia, pitch, threadAngle: 29, majorFlat: 0.3707, majorFillet: 0, minorFlat: 0.3707, minorFillet: 0.1 };
    }
    if (std === "Printable 45°") {
      return { majorDia, pitch, threadAngle: 90, majorFlat: 0.15, majorFillet: 0.05, minorFlat: 0.15, minorFillet: 0.05 };
    }
    // ISO 68-1 metric (60°): external bolt vs internal nut
    return isNut
      ? { majorDia, pitch, threadAngle: 60, majorFlat: 0, majorFillet: 0.072, minorFlat: 0.25, minorFillet: 0 }
      : { majorDia, pitch, threadAngle: 60, majorFlat: 0.125, majorFillet: 0, minorFlat: 0, minorFillet: 0.144 };
  },
};

const PRINTER = { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 };

function snippet(vals = {}) {
  const o = { ...DEFAULTS, ...vals };
  const keys = Object.keys(DEFAULTS);
  const parts = keys.map((k) => k + ": " + (typeof o[k] === "boolean" ? String(o[k]) : String(Number(Number(o[k]).toPrecision(12)))));
  return "threadShell({ " + parts.join(", ") + " })";
}

function build(vals = {}) {
  const o = { ...DEFAULTS, ...vals };
  const shell = threadShell(o);
  const part = placeat([100, 100, 0], shell);
  return {
    name: "threadShell",
    gallery: true,
    params,
    calculator,
    build,
    snippet,
    shell,
    block: part,
    printer: PRINTER,
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => {
      ui.show(part, { name: "thread", stroke: "ink", width: 1.2 });
    },
    // Gallery thumbnail: the thread shell as a small 3D "surface" rendering
    renderGalleryPreview: (ui) => ui.show3D(shell, { lod: "surface" }),
    info: (p) => {
      const pi = shell.profileInfo();
      return {
        ...printInfo(part, p),
        detail: "major " + pi.majorDia.toFixed(2) + " / pitch " + pi.pitchDia.toFixed(2) + " / minor " + pi.minorDia.toFixed(2) + " mm",
      };
    },
  };
}

return build(DEFAULTS);
`;

export const SCRIBER_HANDLE_SCRIPT = `// Examples/ToolsAndFixtures/scriberHandle — hexagonal parametric scriber handle (v118: bore radii are plastic IDs, wi down to 0.35)
// 85 mm body flipped wide-side down on the build plate with a 45° bottom chamfer (anti-Elephant's-Foot),
// flush 3-layer annulus base cap, hexagonal Fourier grip (n=18, m=5, 3 spokes per flat),
// flared cap opening + smooth inner detent groove from detentZ (7.5 mm) over detentH (3.5 mm, to 11.0 mm), stepped metal-insert bore (6.5 mm Ø x 12 mm knurled
// section inside the spoke mesh + 8.0 mm Ø x 6 mm flush conical solid annulus shoulder collar).

const {
  profiledSpokeMesh, annulus, fourierProfile,
  spokeCountForSides, smoothstep, lerp,
} = await load("spoke");
const { placeat, stack } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = {
  height:      85,
  rGrip:       9.5,
  rNeck:       6.0,
  sides:       6,
  facetAmp:    0.55,
  rStorage:    4.5,
  rKnurl:      3.25,
  knurlLen:    12,
  rShoulder:   4.0,
  shoulderLen: 6,
  entryFlare:  0.8,
  detentZ:     7.5,
  detentDepth: 0.4,
  detentH:     3.5,
  capLayers:   3,
  targetN:     18,
  m:           5,
  hl:          0.2,
  wo:          0.85,
  wi:          0.55,
};

const params = {
  height:      { label: "Total height",    value: DEFAULTS.height,      min: 50,   max: 140,  step: 1,    unit: "mm" },
  rGrip:       { label: "Grip radius",     value: DEFAULTS.rGrip,       min: 6.5,  max: 16,   step: 0.2,  unit: "mm" },
  rNeck:       { label: "Collar outer R",  value: DEFAULTS.rNeck,       min: 5.0,  max: 12,   step: 0.2,  unit: "mm" },
  sides:       { label: "Grip sides",      value: DEFAULTS.sides,       min: 3,    max: 12,   step: 1 },
  facetAmp:    { label: "Facet depth",     value: DEFAULTS.facetAmp,    min: 0,    max: 1.2,  step: 0.05, unit: "mm" },
  rStorage:    { label: "Storage bore R",  value: DEFAULTS.rStorage,    min: 3.0,  max: 9.0,  step: 0.1,  unit: "mm" },
  rKnurl:      { label: "Knurl bore R",    value: DEFAULTS.rKnurl,      min: 2.0,  max: 6.0,  step: 0.05, unit: "mm" },
  knurlLen:    { label: "Knurl length",    value: DEFAULTS.knurlLen,    min: 4,    max: 30,   step: 0.5,  unit: "mm" },
  rShoulder:   { label: "Shoulder bore R", value: DEFAULTS.rShoulder,   min: 2.5,  max: 7.0,  step: 0.05, unit: "mm" },
  shoulderLen: { label: "Shoulder length", value: DEFAULTS.shoulderLen, min: 2,    max: 14,   step: 0.5,  unit: "mm" },
  entryFlare:  { label: "Opening chamfer", value: DEFAULTS.entryFlare,  min: 0,    max: 1.5,  step: 0.05, unit: "mm" },
  detentZ:     { label: "Detent start Z",  value: DEFAULTS.detentZ,     min: 4,    max: 14,   step: 0.5,  unit: "mm" },
  detentDepth: { label: "Detent depth",    value: DEFAULTS.detentDepth, min: 0,    max: 1.0,  step: 0.05, unit: "mm" },
  detentH:     { label: "Detent width",    value: DEFAULTS.detentH,     min: 1.0,  max: 5.0,  step: 0.25, unit: "mm" },
  capLayers:   { label: "Base cap layers", value: DEFAULTS.capLayers,   min: 0,    max: 5,    step: 1 },
  targetN:     { label: "Target spokes",   value: DEFAULTS.targetN,     min: 9,    max: 30,   step: 1 },
  m:           { label: "Target turns m",  value: DEFAULTS.m,           min: 3,    max: 9,    step: 1 },
  hl:          { label: "Layer height",    value: DEFAULTS.hl,          min: 0.1,  max: 0.35, step: 0.02, unit: "mm" },
  wo:          { label: "Outer width",     value: DEFAULTS.wo,          min: 0.5,  max: 1.0,  step: 0.05, unit: "mm" },
  wi:          { label: "Inner width",     value: DEFAULTS.wi,          min: 0.35,  max: 1.0,  step: 0.05, unit: "mm" },
};

const PRINTER = { tol: 0.05, nominalWidth: 0.7, nominalSpeed: 20, maxSpeed: 30 };

function makeParts(v = {}) {
  const o = { ...DEFAULTS, ...v };
  const H = o.height;
  const hl = o.hl;
  const capLayers = Math.max(0, Math.round(o.capLayers));
  const capH = capLayers * hl;
  const collarLayers = Math.max(1, Math.round(o.shoulderLen / hl));
  const collarH = collarLayers * hl;
  const meshH = Math.max(hl * 4, H - capH - collarH);
  const zCollar = capH + meshH;
  const chamferZ = 2 * hl; // 45° bottom chamfer (~2 layer heights) against Elephant's Foot
  const neckH = Math.min(meshH * 0.30, Math.max(10, meshH * 0.24));
  const baseRim = Math.min(8, H * 0.10);
  const sides = Math.max(3, Math.round(o.sides));
  const rSh = Math.min(o.rShoulder, o.rNeck - 1.1);
  const rNeck = Math.max(o.rNeck, rSh + 1.1);
  const rGrip = Math.max(o.rGrip, rNeck + 0.5);
  const rKnurl = Math.min(o.rKnurl, rNeck - 1.2);
  const rSto = Math.min(o.rStorage, rGrip - o.facetAmp - 1.8);
  const knurlLen = Math.min(o.knurlLen, meshH - 16);
  const boreTrans = Math.max(1.5, Math.abs(rSto - rKnurl));
  const { n, m } = spokeCountForSides(sides, o.targetN, o.m);
  const cooling = true; // v117: bed-conduction + ASA surface-area cooling

  // Outer profile via Fourier harmonics + z-envelopes (wide hex grip at bottom z=0 -> collar at zCollar)
  const rBase = (z) => {
    const tTip = smoothstep(zCollar - neckH, zCollar, z);
    const swell = Math.sin(Math.PI * smoothstep(0, zCollar - neckH * 0.5, z)) * (rGrip * 0.05);
    const baseTaper = 1 - 0.03 * (1 - smoothstep(0, baseRim * 1.6, z));
    const ch = Math.max(0, chamferZ - z);
    return Math.max(rKnurl + 1.2, lerp(rGrip * baseTaper, rNeck, tTip) + swell - ch);
  };
  const facetEnv = (z) => {
    const on = smoothstep(baseRim * 0.6, baseRim * 1.5, z);
    const off = 1 - smoothstep(zCollar - neckH * 1.3, zCollar - neckH * 0.45, z);
    return o.facetAmp * on * off;
  };
  const rOuter = fourierProfile({
    base: rBase,
    harmonics: [
      { k: sides, amp: (z) => -facetEnv(z) },
      { k: 2 * sides, amp: (z) => 0.18 * facetEnv(z) },
    ],
  });

  // Inner bore: flared opening (z=0..2), smooth bell detent groove from detentZ (7.5 mm) over detentH (3.5 mm, to 11.0 mm),
  // 45° internal transition to 6.5 mm Ø x 12 mm knurled metal-insert bore at top of mesh.
  const zKnurlStart = zCollar - knurlLen;
  const detentGroove = (z) => {
    if (!(o.detentDepth > 0) || !(o.detentH > 0)) return 0;
    const u = (z - o.detentZ) / o.detentH;
    if (u <= 0 || u >= 1) return 0;
    const s = Math.sin(Math.PI * u);
    return o.detentDepth * s * s;
  };
  // v118: rStorage / rKnurl are the wanted plastic bore radii. rInner is the inner bead centerline,
  // so shift it outward by half the effective inner width at that height (autoWidth may thin wi).
  const borePlastic = (z) => {
    const tBore = smoothstep(zKnurlStart - boreTrans, zKnurlStart, z);
    const bore = lerp(rSto, rKnurl, tBore);
    const flare = o.entryFlare * Math.max(0, 1 - z / 2.0);
    return bore + flare + detentGroove(z);
  };
  const rInnerFor = (wf) => (_phi, z) => Math.max(1.0, Math.min(rBase(z) - 1.2, borePlastic(z) + 0.5 * wf(z)));
  const meshOpts = {
    rOuter,
    H: meshH, hl, z0: capH, n, m,
    rfo: 1.0, rfi: 0.5, gfo: 0.5, gfi: 0.5,
    wo: o.wo, wi: o.wi, autoWidth: true, cooling,
  };
  // Tabulate wi(z) once per pass: evaluating layerWidths inside rInner on every arc sample is far too slow.
  const wiTable = (src) => {
    const N = 256, zA = capH, zB = capH + meshH;
    const ws = new Float64Array(N + 1);
    for (let i = 0; i <= N; i++) ws[i] = src ? src.layerWidths(zA + ((zB - zA) * i) / N).wi : o.wi;
    return (z) => {
      const u = Math.max(0, Math.min(N, ((z - zA) / (zB - zA)) * N));
      const i = Math.min(N - 1, Math.floor(u));
      return ws[i] + (ws[i + 1] - ws[i]) * (u - i);
    };
  };
  let mesh = profiledSpokeMesh({ ...meshOpts, rInner: rInnerFor(() => o.wi) });
  for (let it = 0; it < 3; it++) {
    mesh = profiledSpokeMesh({ ...meshOpts, rInner: rInnerFor(wiTable(mesh)) });
  }
  // Flush outer/inner plastic edges where annulus caps meet ProfiledSpokeMesh.
  // v115: use the autoWidth-effective widths (the narrow top neck scales wo below o.wo).
  const wBot = mesh.layerWidths(capH);
  const wTop = mesh.layerWidths(zCollar);
  const rBotOut = rOuter(0, capH) + wBot.wo * 0.5;
  const rBotIn = Math.max(1.0, Math.min(rBotOut - 1.4, mesh.rInner(0, capH) - wBot.wi * 0.5));
  const rCollarOut = rOuter(0, zCollar) + wTop.wo * 0.5;
  const rCollarTop = Math.min(rCollarOut - 0.5, Math.max(rSh + 1.0, rSh + 1.4));

  const parts = [];
  if (capLayers > 0) {
    parts.push(annulus({
      R: rBotOut, rIn: rBotIn, layers: capLayers, hl, z0: 0,
      w: o.wo, chamferBottom: chamferZ, cooling,
    }));
  }
  parts.push(mesh);
  // Full-height conical solid annulus collar for the 8.0 mm Ø x 6 mm smooth metal-insert shoulder
  parts.push(annulus({
    R: rCollarOut, rTop: rCollarTop, rIn: rSh, layers: collarLayers, hl, z0: zCollar,
    w: 0.65, cooling,
  }));
  return { handle: stack(...parts), mesh, n, m, rSto, rKnurl, rSh, rCollarOut, rCollarTop, chamferZ, capLayers, collarLayers };
}

function snippet(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const f = (x) => String(Number(Number(x).toPrecision(6)));
  const H = o.height, hl = o.hl;
  const capLayers = Math.max(0, Math.round(o.capLayers));
  const capH = capLayers * hl;
  const collarLayers = Math.max(1, Math.round(o.shoulderLen / hl));
  const collarH = collarLayers * hl;
  const meshH = Math.max(hl * 4, H - capH - collarH);
  const zCollar = capH + meshH;
  const chamferZ = 2 * hl;
  const neckH = Math.min(meshH * 0.30, Math.max(10, meshH * 0.24));
  const baseRim = Math.min(8, H * 0.10);
  const sides = Math.max(3, Math.round(o.sides));
  const rSh = Math.min(o.rShoulder, o.rNeck - 1.1);
  const rNeck = Math.max(o.rNeck, rSh + 1.1);
  const rGrip = Math.max(o.rGrip, rNeck + 0.5);
  const rKnurl = Math.min(o.rKnurl, rNeck - 1.2);
  const rSto = Math.min(o.rStorage, rGrip - o.facetAmp - 1.8);
  const knurlLen = Math.min(o.knurlLen, meshH - 16);
  const boreTrans = Math.max(1.5, Math.abs(rSto - rKnurl));
  const { n, m } = spokeCountForSides(sides, o.targetN, o.m);
  const zKnurlStart = zCollar - knurlLen;
  const rBotCenter = rGrip * (1 - 0.03 * (1 - smoothstep(0, baseRim * 1.6, capH))) + Math.sin(Math.PI * smoothstep(0, zCollar - neckH * 0.5, capH)) * (rGrip * 0.05);
  // v115: match the autoWidth-effective bead widths of the mesh at each joint
  let probe = profiledSpokeMesh({
    H: meshH, hl, z0: capH, n, m, wo: o.wo, wi: o.wi, autoWidth: true,
    rOuter: fourierProfile({
      base: (z) => lerp(rGrip * (1 - 0.03 * (1 - smoothstep(0, baseRim * 1.6, z))), rNeck, smoothstep(zCollar - neckH, zCollar, z)) + Math.sin(Math.PI * smoothstep(0, zCollar - neckH * 0.5, z)) * (rGrip * 0.05) - Math.max(0, chamferZ - z),
      harmonics: [
        { k: sides, amp: (z) => -o.facetAmp * smoothstep(baseRim * 0.6, baseRim * 1.5, z) * (1 - smoothstep(zCollar - neckH * 1.3, zCollar - neckH * 0.45, z)) },
        { k: 2 * sides, amp: (z) => 0.18 * o.facetAmp * smoothstep(baseRim * 0.6, baseRim * 1.5, z) * (1 - smoothstep(zCollar - neckH * 1.3, zCollar - neckH * 0.45, z)) },
      ],
    }),
    rInner: (_phi, z) => lerp(rSto, rKnurl, smoothstep(zKnurlStart - boreTrans, zKnurlStart, z)) + o.entryFlare * Math.max(0, 1 - z / 2) + ((z) => { const u = o.detentH > 0 ? (z - o.detentZ) / o.detentH : -1; if (!(o.detentDepth > 0) || u <= 0 || u >= 1) return 0; const s = Math.sin(Math.PI * u); return o.detentDepth * s * s; })(z),
  });
  // v118: plastic bore -> centerline offset = wi(z) / 2, iterated like makeParts
  const boreOf = probe.rInner;
  const probeOpts = {
    H: meshH, hl, z0: capH, n, m, wo: o.wo, wi: o.wi, autoWidth: true,
    rOuter: probe.rOuter,
  };
  for (let it = 0; it < 3; it++) {
    const src = probe;
    probe = profiledSpokeMesh({ ...probeOpts, rInner: (phi, z) => boreOf(phi, z) + 0.5 * src.layerWidths(z).wi });
  }
  const wBot = probe.layerWidths(capH);
  const wTop = probe.layerWidths(zCollar);
  const rBotOut = rBotCenter + wBot.wo * 0.5;
  const rBotIn = Math.max(1.0, Math.min(rBotOut - 1.4, rSto + o.entryFlare * Math.max(0, 1 - capH / 2.0) - wBot.wi * 0.5));
  const rCollarOut = rNeck + wTop.wo * 0.5;
  const rCollarTop = Math.min(rCollarOut - 0.5, Math.max(rSh + 1.0, rSh + 1.4));
  return [
    "stack(",
    ...(capLayers > 0 ? ["  annulus({ R: " + f(rBotOut) + ", rIn: " + f(rBotIn) + ", layers: " + capLayers + ", hl: " + f(hl) + ", z0: 0, w: " + f(o.wo) + ", chamferBottom: " + f(chamferZ) + ", cooling: true }),"] : []),
    "  profiledSpokeMesh({",
    "    H: " + f(meshH) + ", hl: " + f(hl) + ", z0: " + f(capH) + ", n: " + n + ", m: " + m + ", wo: " + f(o.wo) + ", wi: " + f(o.wi) + ", autoWidth: true, cooling: true,",
    "    rOuter: fourierProfile({",
    "      base: (z) => lerp(" + f(rGrip) + " * (1 - 0.03 * (1 - smoothstep(0, " + f(baseRim * 1.6) + ", z))), " + f(rNeck) + ", smoothstep(" + f(zCollar - neckH) + ", " + f(zCollar) + ", z)) + Math.sin(Math.PI * smoothstep(0, " + f(zCollar - neckH * 0.5) + ", z)) * " + f(rGrip * 0.05) + " - Math.max(0, " + f(chamferZ) + " - z),",
    "      harmonics: [",
    "        { k: " + sides + ", amp: (z) => -" + f(o.facetAmp) + " * smoothstep(" + f(baseRim * 0.6) + ", " + f(baseRim * 1.5) + ", z) * (1 - smoothstep(" + f(zCollar - neckH * 1.3) + ", " + f(zCollar - neckH * 0.45) + ", z)) },",
    "        { k: " + (2 * sides) + ", amp: (z) => " + f(0.18 * o.facetAmp) + " * smoothstep(" + f(baseRim * 0.6) + ", " + f(baseRim * 1.5) + ", z) * (1 - smoothstep(" + f(zCollar - neckH * 1.3) + ", " + f(zCollar - neckH * 0.45) + ", z)) },",
    "      ],",
    "    }),",
    "    rInner: (_phi, z) => lerp(" + f(rSto + 0.5 * probe.layerWidths(0.5 * (capH + zKnurlStart - boreTrans)).wi) + ", " + f(rKnurl + 0.5 * wTop.wi) + ", smoothstep(" + f(zKnurlStart - boreTrans) + ", " + f(zKnurlStart) + ", z)) + " + f(o.entryFlare) + " * Math.max(0, 1 - z / 2) + " + f(o.detentDepth) + " * 0.5 * (1 - Math.cos(2 * Math.PI * ((z > " + f(o.detentZ) + " && z < " + f(o.detentZ + o.detentH) + ") ? (z - " + f(o.detentZ) + ") / " + f(o.detentH) + " : 0))),",
    "  }),",
    "  annulus({ R: " + f(rCollarOut) + ", rTop: " + f(rCollarTop) + ", rIn: " + f(rSh) + ", layers: " + collarLayers + ", hl: " + f(hl) + ", z0: " + f(zCollar) + ", w: 0.65, cooling: true }),",
    ")",
  ].join("\\n");
}

function build(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const { handle, n, m, rSto, rKnurl, rSh, rCollarOut, rCollarTop, capLayers, collarLayers } = makeParts(o);
  const part = placeat([100, 100, 0], handle);
  return {
    name: "scriberHandle",
    gallery: true,
    params,
    build,
    snippet,
    handle,
    block: part,
    print3D: () => part, // v116: job-runner print contract
    printer: PRINTER,
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => {
      ui.show(part, { name: "scriberHandle", stroke: "ink", width: 1.0 });
    },
    renderGalleryPreview: (ui) => ui.show3D(handle, { lod: "surface" }),
    info: (p) => ({
      ...printInfo(part, p),
      detail: "H " + o.height + " mm, " + Math.round(o.sides) + "-sided (n=" + n + "/m=" + m + "), Ø" + (2 * (o.rGrip + o.wo * 0.5)).toFixed(1) + "→cone Ø" + (2 * rCollarOut).toFixed(1) + "→Ø" + (2 * rCollarTop).toFixed(1) + ", bore Ø" + (2 * rSto).toFixed(1) + "→Ø" + (2 * rKnurl).toFixed(1) + "→Ø" + (2 * rSh).toFixed(1) + " mm (" + capLayers + "/" + collarLayers + "L)",
    }),
  };
}

return build(DEFAULTS);
`;

export const SCRIBER_CAP_SCRIPT = `// Examples/ToolsAndFixtures/scriberCap — 4-part end cap for scriberHandle (v117a: rCapBot 12.0, bodyH 6.5, short bottom morph)
// Hex bulge in the middle (rCap = 12.5 mm, ~25 mm OD). Bottom circle rCapBot = 12 mm (24 mm OD) matches the hex flats,
// so the flats rise straight up; top circle rCapTop = 10 mm (20 mm OD) tapers to meet the handle:
//   1. 5-layer (1.0 mm) solid spiralDisk base, R = rCapBot, 45° bottom chamfer (z=0 starts at 11 mm R)
//   2. ProfiledSpokeMesh body: circular rCapBot -> hex bulge -> circular rCapTop
//   3. 3-layer (0.6 mm) annulus transition, R = rCapTop, 45° taper toward the top, ID smaller than the blade for support
//   4. Cookie-cutter helix blade, ew_bottom = 1.0 mm, ew_top = 0.5 mm,
//      bottom outside radius = handle straight-section inside plastic radius - wiHandle / 2 - bladeClearance (0.05 mm),
//      nominal OD 8.35 -> 7.85 mm. Two opposite detent bumps (detentAmp = 0.65 mm radial) centered detentPos = 8.0 mm
//      above the blade base, detentH = 2.0 mm tall (7.0..9.0 mm); the handle groove spans 7.5..11.0 mm

const {
  profiledSpokeMesh, profiledHelix, spiralDisk, annulus,
  fourierProfile, spokeCountForSides, smoothstep, lerp,
} = await load("spoke");
const { placeat, stack } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = {
  rCap:        12.5,
  rCapBot:     12.0,
  rCapTop:     10.0,
  baseLayers:  5,
  bodyH:       6.5,
  transLayers: 3,
  rCapInner:   2.9,
  sides:       6,
  facetAmp:    0.7,
  morphBot:    1.5,
  morphTop:    3.0,
  sleeveLen:   11.0,
  rStorage:    4.5,
  wiHandle:    0.55,
  ewBottom:    1.0,
  ewTop:       0.5,
  targetN:     18,
  m:           5,
  hl:          0.2,
  wo:          0.85,
  wi:          0.50,
  bladeClearance: 0.05,
  detentPos:   8.0,
  detentH:     2.0,
  detentAmp:   0.65,
  detentHalfDeg: 25,
};

const params = {
  rCap:        { label: "Hex bulge R",     value: DEFAULTS.rCap,        min: 9.0,  max: 18,   step: 0.25, unit: "mm" },
  rCapBot:     { label: "Bottom radius",   value: DEFAULTS.rCapBot,     min: 7.0,  max: 16,   step: 0.25, unit: "mm" },
  rCapTop:     { label: "Top radius",      value: DEFAULTS.rCapTop,     min: 7.0,  max: 16,   step: 0.25, unit: "mm" },
  baseLayers:  { label: "Base disk layers",value: DEFAULTS.baseLayers,  min: 2,    max: 10,   step: 1 },
  bodyH:       { label: "Hex body height", value: DEFAULTS.bodyH,       min: 6.0,  max: 24,   step: 0.5,  unit: "mm" },
  transLayers: { label: "Transition layers",value: DEFAULTS.transLayers,min: 1,    max: 6,    step: 1 },
  rCapInner:   { label: "Cap inner bore R",value: DEFAULTS.rCapInner,   min: 1.8,  max: 5.0,  step: 0.1,  unit: "mm" },
  sides:       { label: "Grip sides",      value: DEFAULTS.sides,       min: 3,    max: 12,   step: 1 },
  facetAmp:    { label: "Facet depth",     value: DEFAULTS.facetAmp,    min: 0,    max: 1.4,  step: 0.05, unit: "mm" },
  morphBot:    { label: "Bottom morph H",  value: DEFAULTS.morphBot,    min: 0.5,  max: 5,    step: 0.1,  unit: "mm" },
  morphTop:    { label: "Top morph H",     value: DEFAULTS.morphTop,    min: 0.5,  max: 6,    step: 0.1,  unit: "mm" },
  sleeveLen:   { label: "Blade length",    value: DEFAULTS.sleeveLen,   min: 6.0,  max: 18,   step: 0.5,  unit: "mm" },
  rStorage:    { label: "Handle bore R",   value: DEFAULTS.rStorage,    min: 3.0,  max: 9.0,  step: 0.1,  unit: "mm" },
  wiHandle:    { label: "Handle inner w",  value: DEFAULTS.wiHandle,    min: 0.4,  max: 1.0,  step: 0.05, unit: "mm" },
  ewBottom:    { label: "Blade base width",value: DEFAULTS.ewBottom,    min: 0.5,  max: 1.4,  step: 0.05, unit: "mm" },
  ewTop:       { label: "Blade top width", value: DEFAULTS.ewTop,       min: 0.4,  max: 1.2,  step: 0.05, unit: "mm" },
  targetN:     { label: "Target spokes",   value: DEFAULTS.targetN,     min: 9,    max: 30,   step: 1 },
  m:           { label: "Target turns m",  value: DEFAULTS.m,           min: 3,    max: 9,    step: 1 },
  hl:          { label: "Layer height",    value: DEFAULTS.hl,          min: 0.1,  max: 0.3,  step: 0.02, unit: "mm" },
  wo:          { label: "Outer width",     value: DEFAULTS.wo,          min: 0.5,  max: 1.0,  step: 0.05, unit: "mm" },
  wi:          { label: "Inner width",     value: DEFAULTS.wi,          min: 0.5,  max: 1.0,  step: 0.05, unit: "mm" },
  bladeClearance: { label: "Blade clearance", value: DEFAULTS.bladeClearance, min: -0.3, max: 0.5, step: 0.05, unit: "mm" },
  detentPos:   { label: "Detent Z (from base)", value: DEFAULTS.detentPos, min: 3.0, max: 14.0, step: 0.25, unit: "mm" },
  detentH:     { label: "Detent height",   value: DEFAULTS.detentH,     min: 1.0,  max: 5.0,  step: 0.25, unit: "mm" },
  detentAmp:   { label: "Detent bump R",   value: DEFAULTS.detentAmp,   min: 0,    max: 1.0,  step: 0.05, unit: "mm" },
  detentHalfDeg: { label: "Detent half-angle", value: DEFAULTS.detentHalfDeg, min: 10, max: 45, step: 1, unit: "deg" },
};

const PRINTER = { tol: 0.05, nominalWidth: 0.7, nominalSpeed: 20, maxSpeed: 30 };

function makeParts(v = {}) {
  const o = { ...DEFAULTS, ...v };
  const hl = o.hl;
  const baseLayers = Math.max(1, Math.round(o.baseLayers));
  const baseH = baseLayers * hl;
  const bodyH = Math.max(o.morphBot + o.morphTop, o.bodyH);
  const zTrans = baseH + bodyH;
  const transLayers = Math.max(1, Math.round(o.transLayers));
  const transH = transLayers * hl;
  const zSleeve = zTrans + transH;
  const sides = Math.max(3, Math.round(o.sides));
  const { n, m } = spokeCountForSides(sides, o.targetN, o.m);
  const cooling = true; // v117: full speed for z <= 2 mm, slower above; small blade slows most

  // v118: handle rStorage is the plastic bore ID (centerline shifted out by wi/2), so the blade OD matches rStorage
  // v118d: bladeClearance shrinks the blade (0.05 mm radial clearance); wiHandle is the handle's inner bead width
  const rHandleBoreIn = Math.max(1.5, o.rStorage - o.wiHandle * 0.5 - o.bladeClearance);
  const rBladeCenter = Math.max(1.0, rHandleBoreIn - o.ewBottom * 0.5);
  const rBladeIn = rBladeCenter - o.ewBottom * 0.5;
  const rCapInner = Math.max(1.2, Math.min(o.rCapInner, rBladeIn - 0.3));
  const rMidCenter = Math.max(rCapInner + 2.0, o.rCap - o.wo * 0.5);
  const rBotGuess = Math.max(rCapInner + 1.6, o.rCapBot - o.wo * 0.5);
  const rTopGuess = Math.max(rCapInner + 1.6, o.rCapTop - o.wo * 0.5);
  const rBodyInCenter = rCapInner + o.wi * 0.5;
  // v117a: independent bottom/top morphs. Harmonics follow tBot * tTop (0 at both ends, 1 in the full-hex zone).
  const morphBot = Math.min(Math.max(0.2, o.morphBot), bodyH);
  const morphTop = Math.min(Math.max(0.2, o.morphTop), Math.max(0.2, bodyH - morphBot));
  const tBot = (z) => smoothstep(baseH, baseH + morphBot, z);
  const tTop = (z) => 1 - smoothstep(zTrans - morphTop, zTrans, z);
  const morphEnv = (z) => tBot(z) * tTop(z);
  const facetEnv = (z) => o.facetAmp * morphEnv(z);
  // Exact whenever morphBot + morphTop <= bodyH: plastic/centerline is rCapBot at z1, rCap in the middle, rCapTop at z2.
  const outerOf = (rBotCenter, rTopCenter) => fourierProfile({
    base: (z) => rMidCenter + (rBotCenter - rMidCenter) * (1 - tBot(z)) + (rTopCenter - rMidCenter) * (1 - tTop(z)),
    harmonics: [
      { k: sides, amp: (z) => -facetEnv(z) },
      { k: 2 * sides, amp: (z) => 0.18 * facetEnv(z) },
    ],
  });

  const bodyOpts = {
    rInner: rBodyInCenter,
    H: bodyH, hl, z0: baseH, n, m,
    rfo: 1.0, rfi: 0.5, gfo: 0.5, gfi: 0.5,
    wo: o.wo, wi: o.wi, autoWidth: true, cooling,
  };
  let body = profiledSpokeMesh({ ...bodyOpts, rOuter: outerOf(rBotGuess, rTopGuess) });
  // Match each circular end to the actual effective outer bead (autoWidth may thin it)
  const woBot0 = body.layerWidths(baseH).wo;
  const woTop0 = body.layerWidths(zTrans).wo;
  const rBotCenter = Math.max(rCapInner + 1.6, o.rCapBot - woBot0 * 0.5);
  const rTopCenter = Math.max(rCapInner + 1.6, o.rCapTop - woTop0 * 0.5);
  body = profiledSpokeMesh({ ...bodyOpts, rOuter: outerOf(rBotCenter, rTopCenter) });
  const woBot = body.layerWidths(baseH).wo;
  const woTop = body.layerWidths(zTrans).wo;
  const rBaseOut = body.rOuter(0, baseH) + woBot * 0.5;
  const rTransOut = body.rOuter(0, zTrans) + woTop * 0.5;

  const base = spiralDisk({
    R: rBaseOut, layers: baseLayers, hl, z0: 0, w: o.wo, chamferBottom: baseH, cooling,
  });
  const trans = annulus({
    R: rTransOut, rTop: Math.max(rCapInner + 0.6, rTransOut - transH), rIn: rCapInner,
    layers: transLayers, hl, z0: zTrans, w: o.wo, cooling,
  });
  // v117: profiledHelix (cooling-aware) with the v115 blade geometry: constant centerline
  // rBladeCenter, width ewBottom -> ewTop. Unlike helix(seg(...)), it is already centered on the axis.
  // v118b: two opposite C1-smooth detent bumps at phi = 0 and phi = PI, centered detentPos above the blade base
  const bumps = o.detentAmp > 0 && o.detentH > 0;
  let bladeR = rBladeCenter;
  if (bumps) {
    const zBump0 = zSleeve + o.detentPos - 0.5 * o.detentH;
    const wPhi = o.detentHalfDeg * Math.PI / 180;
    bladeR = (phi, z) => {
      const u = (z - zBump0) / o.detentH;
      if (u <= 0 || u >= 1) return [rBladeCenter, 0, 0];
      let a = ((phi % Math.PI) + Math.PI) % Math.PI;
      if (a > Math.PI * 0.5) a -= Math.PI;
      if (Math.abs(a) >= wPhi) return [rBladeCenter, 0, 0];
      const sz = 0.5 * (1 - Math.cos(2 * Math.PI * u));
      const dsz = (Math.PI / o.detentH) * Math.sin(2 * Math.PI * u);
      const sp = 0.5 * (1 + Math.cos(Math.PI * a / wPhi));
      const dsp = -(0.5 * Math.PI / wPhi) * Math.sin(Math.PI * a / wPhi);
      return [rBladeCenter + o.detentAmp * sz * sp, o.detentAmp * sz * dsp, o.detentAmp * dsz * sp];
    };
  }
  const blade = profiledHelix({
    r: bladeR, w: o.ewBottom, wTop: o.ewTop, H: o.sleeveLen, hl, z0: zSleeve, nSeg: 64, cooling,
  });

  return {
    cap: stack(base, body, trans, blade),
    base, body, trans, blade,
    baseH, bodyH, transH, rCapInner, rHandleBoreIn, rBladeCenter, rBladeIn, rBaseOut, rTransOut, n, m,
  };
}

function snippet(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const f = (x) => String(Number(Number(x).toPrecision(6)));
  const { baseH, bodyH, rCapInner, rBladeCenter, rBaseOut, rTransOut, n, m, body } = makeParts(o);
  const hl = o.hl;
  const baseLayers = Math.max(1, Math.round(o.baseLayers));
  const transLayers = Math.max(1, Math.round(o.transLayers));
  const transH = transLayers * hl;
  const zTrans = baseH + bodyH;
  const zSleeve = zTrans + transH;
  const sides = Math.max(3, Math.round(o.sides));
  const morphBot = Math.min(Math.max(0.2, o.morphBot), bodyH);
  const morphTop = Math.min(Math.max(0.2, o.morphTop), Math.max(0.2, bodyH - morphBot));
  const rMidCenter = Math.max(rCapInner + 2.0, o.rCap - o.wo * 0.5);
  const rBotCenter = body.rOuter(0, baseH);
  const rTopCenter = body.rOuter(0, zTrans);
  const rTransTop = Math.max(rCapInner + 0.6, rTransOut - transH);
  // v118b: same blade as makeParts(): nSeg 64, analytic detent bumps (no Math.pow)
  const bumps = o.detentAmp > 0 && o.detentH > 0;
  let bladeLine;
  if (bumps) {
    const zBump0 = zSleeve + o.detentPos - 0.5 * o.detentH;
    const rc = f(rBladeCenter), amp = f(o.detentAmp), dh = f(o.detentH);
    bladeLine = [
      "  profiledHelix({",
      "    r: (phi, z) => {",
      "      const u = (z - " + f(zBump0) + ") / " + dh + ";",
      "      if (u <= 0 || u >= 1) return [" + rc + ", 0, 0];",
      "      let a = ((phi % Math.PI) + Math.PI) % Math.PI;",
      "      if (a > Math.PI * 0.5) a -= Math.PI;",
      "      if (Math.abs(a) >= " + f(o.detentHalfDeg * Math.PI / 180) + ") return [" + rc + ", 0, 0];",
      "      const sz = 0.5 * (1 - Math.cos(2 * Math.PI * u));",
      "      const dsz = (" + f(Math.PI / o.detentH) + ") * Math.sin(2 * Math.PI * u);",
      "      const sp = 0.5 * (1 + Math.cos(Math.PI * a / " + f(o.detentHalfDeg * Math.PI / 180) + "));",
      "      const dsp = -(" + f(0.5 * Math.PI / (o.detentHalfDeg * Math.PI / 180)) + ") * Math.sin(Math.PI * a / " + f(o.detentHalfDeg * Math.PI / 180) + ");",
      "      return [" + rc + " + " + amp + " * sz * sp, " + amp + " * sz * dsp, " + amp + " * dsz * sp];",
      "    },",
      "    w: " + f(o.ewBottom) + ", wTop: " + f(o.ewTop) + ", H: " + f(o.sleeveLen) + ", hl: " + f(hl) + ", z0: " + f(zSleeve) + ", nSeg: 64, cooling: true,",
      "  }),",
    ].join("\\n");
  } else {
    bladeLine = "  profiledHelix({ r: " + f(rBladeCenter) + ", w: " + f(o.ewBottom) + ", wTop: " + f(o.ewTop) + ", H: " + f(o.sleeveLen) + ", hl: " + f(hl) + ", z0: " + f(zSleeve) + ", nSeg: 64, cooling: true }),";
  }
  const tBotS = "smoothstep(" + f(baseH) + ", " + f(baseH + morphBot) + ", z)";
  const tTopS = "(1 - smoothstep(" + f(zTrans - morphTop) + ", " + f(zTrans) + ", z))";
  const env = tBotS + " * " + tTopS;
  return [
    "stack(",
    "  spiralDisk({ R: " + f(rBaseOut) + ", layers: " + baseLayers + ", hl: " + f(hl) + ", z0: 0, w: " + f(o.wo) + ", chamferBottom: " + f(baseH) + ", cooling: true }),",
    "  profiledSpokeMesh({",
    "    H: " + f(bodyH) + ", hl: " + f(hl) + ", z0: " + f(baseH) + ", n: " + n + ", m: " + m + ", wo: " + f(o.wo) + ", wi: " + f(o.wi) + ", autoWidth: true, cooling: true,",
    "    rOuter: fourierProfile({",
    "      base: (z) => " + f(rMidCenter) + " + (" + f(rBotCenter) + " - " + f(rMidCenter) + ") * (1 - " + tBotS + ") + (" + f(rTopCenter) + " - " + f(rMidCenter) + ") * (1 - " + tTopS + "),",
    "      harmonics: [",
    "        { k: " + sides + ", amp: (z) => -" + f(o.facetAmp) + " * " + env + " },",
    "        { k: " + (2 * sides) + ", amp: (z) => " + f(0.18 * o.facetAmp) + " * " + env + " },",
    "      ],",
    "    }),",
    "    rInner: " + f(rCapInner + o.wi * 0.5) + ",",
    "  }),",
    "  annulus({ R: " + f(rTransOut) + ", rTop: " + f(rTransTop) + ", rIn: " + f(rCapInner) + ", layers: " + transLayers + ", hl: " + f(hl) + ", z0: " + f(zTrans) + ", w: " + f(o.wo) + ", cooling: true }),",
    bladeLine,
    ")",
  ].join("\\n");
}

function build(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const { cap, baseH, bodyH, transH, rCapInner, rHandleBoreIn, n, m } = makeParts(o);
  const part = placeat([100, 100, 0], cap);
  return {
    name: "scriberCap",
    gallery: true,
    params,
    build,
    snippet,
    cap,
    block: part,
    print3D: () => part, // v116: job-runner print contract
    printer: PRINTER,
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => {
      ui.show(part, { name: "scriberCap", stroke: "ink", width: 1.0 });
    },
    renderGalleryPreview: (ui) => ui.show3D(cap, { lod: "surface" }),
    info: (p) => ({
      ...printInfo(part, p),
      detail: "Cap bulge Ø" + (2 * o.rCap).toFixed(1) + " → bottom Ø" + (2 * o.rCapBot).toFixed(1) + " / top Ø" + (2 * o.rCapTop).toFixed(1) + " mm (" + baseH.toFixed(1) + " disk + " + bodyH.toFixed(1) + " hex n=" + n + "/m=" + m + " + " + transH.toFixed(1) + " ann ID Ø" + (2 * rCapInner).toFixed(1) + ") + blade Ø" + (2 * rHandleBoreIn).toFixed(2) + "×" + o.sleeveLen + " mm (" + o.ewBottom + "→" + o.ewTop + ")" + (o.detentAmp > 0 && o.detentH > 0 ? " + 2 detent bumps +" + o.detentAmp + " mm R at " + o.detentPos + " mm from blade base, " + o.detentH + " mm high, ±" + o.detentHalfDeg + "°" : ""),
    }),
  };
}

return build(DEFAULTS);
`;


export const POLAR_THREAD_MESH_SCRIPT = `// Examples/ThreadsAndFasteners/polarThreadMesh — v118l experiment: direct-pose spoke mesh.
// Rim/hub sections are built from samples of r(phi, z) instead of slices.
// method: "arc" = one three-point arc per section, "circle" = one eccentric circle per thread period,
// "biarc" = three biarcs per section, "profiled" = current ProfiledSpokeMesh biarcs (baseline), "profiled3" = ProfiledSpokeMesh biarcs through the middle sample.
// kind: "bolt" (thread on the outer wall) or "nut" (thread on the inner wall).
const { polarThreadMesh, polarThreadSpec, POLAR_THREAD_DEFAULTS } = await load("polar-spoke");
const { profiledSpokeMesh } = await load("spoke");
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = { ...POLAR_THREAD_DEFAULTS };
const params = {
  kind:      { label: "Kind",            type: "select", options: ["bolt", "nut"], value: DEFAULTS.kind },
  method:    { label: "Method",          type: "select", options: ["arc", "circle", "biarc", "profiled", "profiled3"], value: DEFAULTS.method },
  majorDia:  { label: "Major dia",       value: DEFAULTS.majorDia, min: 4, max: 60, step: 0.05, unit: "mm" },
  pitch:     { label: "Pitch",           value: DEFAULTS.pitch, min: 0.5, max: 10, step: 0.05, unit: "mm" },
  threadAngle: { label: "Thread angle",  value: DEFAULTS.threadAngle, min: 15, max: 120, step: 1, unit: "°" },
  starts:    { label: "Starts",          value: DEFAULTS.starts, min: 1, max: 6, step: 1, type: "int" },
  leftHand:  { label: "Left-hand",       value: DEFAULTS.leftHand, type: "bool" },
  wall:      { label: "Wall",            value: DEFAULTS.wall, min: 1, max: 10, step: 0.1, unit: "mm" },
  height:    { label: "Height",          value: DEFAULTS.height, min: 2, max: 40, step: 0.5, unit: "mm" },
  hl:        { label: "Layer height",    value: DEFAULTS.hl, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
  width:     { label: "Extrusion width", value: DEFAULTS.width, min: 0.3, max: 1.2, step: 0.01, unit: "mm" },
  n:         { label: "Spokes",          value: DEFAULTS.n, min: 5, max: 48, step: 1, type: "int" },
  m:         { label: "Strands",         value: DEFAULTS.m, min: 3, max: 12, step: 1, type: "int" },
  round:     { label: "Round corners",   value: DEFAULTS.round, type: "bool" },
};

function snippet(values = {}) {
  const changed = Object.keys(values).filter((k) => k in DEFAULTS && DEFAULTS[k] !== values[k]);
  return "polarThreadMesh({" + changed.map((k) => k + ": " + JSON.stringify(values[k])).join(", ") + "})";
}

function build(values = {}) {
  const o = { ...DEFAULTS, ...values };
  let mesh;
  if (o.method === "profiled" || o.method === "profiled3") {
    const s = polarThreadSpec(o);
    mesh = profiledSpokeMesh({
      rOuter: s.rOuter, rInner: s.rInner, H: o.height, hl: o.hl, n: o.n, m: o.m,
      wo: o.width, wi: Math.max(0.35, 0.75 * o.width), autoWidth: false,
      rfo: Math.max(0.5, 0.5 * o.width + 0.2), rfi: Math.max(0.4, 0.5 * o.width),
      mid3: o.method === "profiled3",
    });
  } else {
    mesh = polarThreadMesh(o);
  }
  const part = placeat([100, 100, 0], mesh);
  return {
    name: "polarThreadMesh",
    gallery: true,
    params,
    build,
    snippet,
    mesh,
    block: part,
    print3D: () => part,
    printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => ui.show(part, { name: "polarThreadMesh", stroke: "ink", width: 0.8 }),
    renderGalleryPreview: (ui) => ui.show3D(mesh, { lod: "surface" }),
    info: (p) => printInfo(part, p),
  };
}

return build(DEFAULTS);
`;

export const SLICED_THREAD_MESH_SCRIPT = `// Examples/ThreadsAndFasteners/slicedThreadMesh — v118m: slice-based threaded spoke mesh.
// The threaded wall repeats ThreadShell's wave; the other wall is a circle. Spokes are spaced by arc length.
const { slicedThreadMesh, POLAR_THREAD_DEFAULTS } = await load("polar-spoke");
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = { ...POLAR_THREAD_DEFAULTS, round: false };
delete DEFAULTS.method;
delete DEFAULTS.sub;
const params = {
  kind:      { label: "Kind",            type: "select", options: ["bolt", "nut"], value: DEFAULTS.kind },
  majorDia:  { label: "Major dia",       value: DEFAULTS.majorDia, min: 4, max: 60, step: 0.05, unit: "mm" },
  pitch:     { label: "Pitch",           value: DEFAULTS.pitch, min: 0.5, max: 10, step: 0.05, unit: "mm" },
  threadAngle: { label: "Thread angle",  value: DEFAULTS.threadAngle, min: 15, max: 120, step: 1, unit: "°" },
  starts:    { label: "Starts",          value: DEFAULTS.starts, min: 1, max: 6, step: 1, type: "int" },
  leftHand:  { label: "Left-hand",       value: DEFAULTS.leftHand, type: "bool" },
  wall:      { label: "Wall",            value: DEFAULTS.wall, min: 1, max: 10, step: 0.1, unit: "mm" },
  height:    { label: "Height",          value: DEFAULTS.height, min: 2, max: 40, step: 0.5, unit: "mm" },
  hl:        { label: "Layer height",    value: DEFAULTS.hl, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
  width:     { label: "Extrusion width", value: DEFAULTS.width, min: 0.3, max: 1.2, step: 0.01, unit: "mm" },
  n:         { label: "Spokes",          value: DEFAULTS.n, min: 5, max: 48, step: 1, type: "int" },
  m:         { label: "Strands",         value: DEFAULTS.m, min: 3, max: 12, step: 1, type: "int" },
};

function snippet(values = {}) {
  const changed = Object.keys(values).filter((k) => k in DEFAULTS && DEFAULTS[k] !== values[k]);
  return "slicedThreadMesh({" + changed.map((k) => k + ": " + JSON.stringify(values[k])).join(", ") + "})";
}

function build(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const mesh = slicedThreadMesh({ ...o, round: false });
  const part = placeat([100, 100, 0], mesh);
  return {
    name: "slicedThreadMesh",
    gallery: true,
    params,
    build,
    snippet,
    mesh,
    block: part,
    print3D: () => part,
    printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => ui.show(part, { name: "slicedThreadMesh", stroke: "ink", width: 0.8 }),
    renderGalleryPreview: (ui) => ui.show3D(mesh, { lod: "surface" }),
    info: (p) => printInfo(part, p),
  };
}

return build(DEFAULTS);
`;

export const CAPSTAN_SCRIPT = `// Hingebot parametric Capstan (ported from hingebot.ipynb CELL 20, 28, 30).
// D / O / DD motor shaft, helical cable groove on the outer wall, helical mesh twist,
// spoke midpoints pushed out to the cable return tunnels, shaft countersinks.
// Options: shaft_type "D" | "O" | "DD", left_handed, n_cable_tunnels 1 | 2, l_tot, ...
const { capstan, CAPSTAN_DEFAULTS } = await load("capstan");
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = CAPSTAN_DEFAULTS;
let params;
function getParams() {
  if (params) return params;
  params = {};
  const labels = { l_turn: "circumference", l_tot: "cable groove length", n_cable_tunnels: "cable tunnels", d_shaft: "shaft diameter", hl: "layer height" };
  const table = "n_spokes 8 24 1;n_strands 3 7 1;phi_rim 0.02 0.3 0.01;r_fillet_rim 0.01 0.2 0.01;phi_hub 0.02 0.3 0.01;r_fillet_hub 0.01 0.3 0.01;" +
    "ew_rim 0.5 1 0.05 mm;ew_fillet_rim 0.35 1 0.05 mm;ew_spokes 0.35 1 0.05 mm;ew_fillet_hub 0.35 1 0.05 mm;ew_hub 0.35 1 0.05 mm;spoke_midpoint 0.1 0.9 0.01;" +
    "mesh_twist_pitch -120 -20 5 mm;l_turn 50 90 1 mm;l_tot 180 720 30 mm;d_cable 0.6 1.3 0.05 mm;groove_pitch 1 2 0.05 mm;left_handed bool;" +
    "n_cable_tunnels = 1 2;tunnel_pos 0.1 0.9 0.05;hub_squeezeout_factor 0 4 0.1;shaft_type = O D DD;d_shaft 3 7 0.1 mm;D_key 0.1 1 0.05 mm;" +
    "shaft_tolerance 0 0.4 0.05 mm;countersink_chamfer 0 1.5 0.05 mm;hl 0.1 0.3 0.01 mm;hl_start 0.01 0.3 0.01 mm";
  for (const row of table.split(";")) {
    const [key, min, max, step, unit] = row.split(" ");
    const value = DEFAULTS[key];
    const p = { label: labels[key] || key, value };
    if (min === "bool") p.type = "bool";
    else if (min === "=") {
      p.type = "select";
      p.options = row.split(" ").slice(2).map((v) => typeof value === "number" ? Number(v) : v);
    } else {
      p.min = Number(min); p.max = Number(max); p.step = Number(step);
      if (unit) p.unit = unit;
      if (key === "n_spokes" || key === "n_strands") p.type = "int";
    }
    params[key] = p;
  }
  return params;
}

function snippet(values = {}) {
  const changed = Object.keys(values).filter((k) => DEFAULTS[k] !== values[k]);
  return "capstan({" + changed.map((k) => k + ": " + JSON.stringify(values[k])).join(", ") + "})";
}

function build(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const mesh = capstan(o);
  const part = placeat([100, 100, 0], mesh);
  return {
    name: "capstan",
    gallery: true,
    get params() { return getParams(); },
    build,
    snippet,
    mesh,
    part,
    block: part,
    print3D: () => part,
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => ui.show(part, { name: "capstan", stroke: "ink", width: 0.8 }),
    renderGalleryPreview: (ui) => ui.show3D(mesh, { lod: "surface" }),
    info: (p) => printInfo(part, p),
  };
}

return build(DEFAULTS);
`;

export const LINEAR_MESH_SCRIPT = `// Hingebot linear mesh (ported from hingebot.ipynb CELL 16).
// Staggered strands zig-zag between two parallel lines.
// l1, r1, l2, r2 are fractions of the distance between the lines; scale is that distance in mm.
const { linearMesh, LINEAR_MESH_DEFAULTS } = await load("linear-mesh");
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = { ...LINEAR_MESH_DEFAULTS };

function build(o) {
  const mesh = linearMesh(o);
  const part = placeat([100, 100, 0], mesh);
  return {
    name: "linear-mesh",
    mesh,
    part,
    block: part,
    print3D: () => part,
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => ui.show(part, { name: "linear-mesh", stroke: "ink", width: 0.8 }),
    info: (p) => printInfo(part, p),
  };
}

return build(DEFAULTS);
`;

export const TRIPOD_SCRIPT = `// Hingebot parametric Tripod (ported from hingebot.ipynb CELL 23).
// Stretched SpokeMesh + helical spoke phase rotation + top/bottom outer chamfers
// + 3x M8 ISO threaded/countersunk R2 holes + thickened/chamfered R1 center hub.
const { tripod, TRIPOD_DEFAULTS } = await load("tripod");
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");

const DEFAULTS = TRIPOD_DEFAULTS;
let params;
function getParams() {
  if (params) return params;
  params = {};
  const labels = { hl: "layer height" };
  const table = "R_rim 20 50 1 mm;R_hub 20 45 1 mm;n_spokes 36 81 3;n_strands 3 7 1;r_fillet_rim 0.01 0.2 0.01;r_fillet_hub 0.01 0.3 0.01;" +
    "ew_rim 0.5 1 0.05 mm;ew_hub 0.35 1 0.05 mm;L 32 42 1 mm;R1 8 13 0.5 mm;R2 3 5 0.1 mm;R3 6 10 0.5 mm;" +
    "R4 6 10 0.5 mm;R5 22 30 0.5 mm;sL 0.25 3 0.05;sR1 0.25 3 0.05;sR2 0.1 3 0.05;sR3 0.25 3 0.05;" +
    "sR4 0.25 3 0.05;sR5 0.25 3 0.05;H 3 12 0.2 mm;w_chamfer 0 2 0.1 mm;w_chamfer1 0 8 0.1 mm;w_chamfer1_bottom 0 2 0.1 mm;" +
    "R1_tolerance -0.5 1 0.05 mm;ew_factor 0 1 0.05;R2_thread_pitch 0.5 2 0.05 mm;R2_tolerance -0.5 1 0.05 mm;hl 0.1 0.3 0.01 mm;hl_start 0.01 0.3 0.01 mm";
  for (const row of table.split(";")) {
    const [key, min, max, step, unit] = row.split(" ");
    const value = DEFAULTS[key];
    const p = { label: labels[key] || key, value };
    if (min === "bool") p.type = "bool";
    else if (min === "=") {
      p.type = "select";
      p.options = row.split(" ").slice(2).map((v) => typeof value === "number" ? Number(v) : v);
    } else {
      p.min = Number(min); p.max = Number(max); p.step = Number(step);
      if (unit) p.unit = unit;
      if (key === "n_spokes" || key === "n_strands") p.type = "int";
    }
    params[key] = p;
  }
  return params;
}

function snippet(values = {}) {
  const changed = Object.keys(values).filter((k) => DEFAULTS[k] !== values[k]);
  return "tripod({" + changed.map((k) => k + ": " + JSON.stringify(values[k])).join(", ") + "})";
}

function build(values = {}) {
  const o = { ...DEFAULTS, ...values };
  const mesh = tripod(o);
  const part = placeat([100, 100, 0], mesh);
  return {
    name: "tripod",
    gallery: true,
    get params() { return getParams(); },
    build,
    snippet,
    mesh,
    part,
    block: part,
    print3D: () => part,
    render3D: (ui, p) => ui.show3D(part, p),
    render2D: (ui) => ui.show(part, { name: "tripod", stroke: "ink", width: 0.8 }),
    renderGalleryPreview: (ui) => ui.show3D(o.H > 1 ? tripod({ ...o, H: 1 }) : mesh, { lod: "surface" }),
    info: (p) => printInfo(part, p),
  };
}

return build(DEFAULTS);
`;

export const DUCK_CUTTER_SCRIPT = `// duck cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/duck stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { duckOutline } = await load("Examples/CookieCutters/Outlines/duck");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { area: 2500, hs: 5, H: 10, hl: 0.2 };
const params = {
  area: { label: "Cookie area", value: 2500, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function duckCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(duckOutline(), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/duck')).duckCutter({ area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = duckCutter(vals);
  const job = placeat([100, 100, 0], cutter);
  return {
    name: "duck",
    gallery: true,
    params,
    build,
    snippet,
    duckCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, 0], cutter.preview), { name: "duck", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const FOOTBALL_CUTTER_SCRIPT = `// football cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/football stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { footballOutline } = await load("Examples/CookieCutters/Outlines/football");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { a: 3, d: 25, D: 28, r0: 30, r1: 30, rt: 3.5, area: 2500, hs: 5, H: 10, hl: 0.2 };
const params = {
  a: { label: "Lace width", value: 3, min: 1, max: 12, step: 0.5, unit: "mm" },
  d: { label: "Lace angle", value: 25, min: 0, max: 60, step: 1, unit: "°" },
  D: { label: "Tip offset", value: 28, min: 5, max: 80, step: 1, unit: "mm" },
  r0: { label: "Side radius", value: 30, min: 5, max: 80, step: 1, unit: "mm" },
  r1: { label: "Tip radius", value: 30, min: 5, max: 80, step: 1, unit: "mm" },
  rt: { label: "Tip fillet", value: 3.5, min: 0.5, max: 15, step: 0.5, unit: "mm" },
  area: { label: "Cookie area", value: 2500, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function footballCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(footballOutline({ a: p.a, d: p.d, D: p.D, r0: p.r0, r1: p.r1, rt: p.rt }), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/football')).footballCutter({ a: " + fmt(p.a) + ", d: " + fmt(p.d) + ", D: " + fmt(p.D) + ", r0: " + fmt(p.r0) + ", r1: " + fmt(p.r1) + ", rt: " + fmt(p.rt) + ", area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = footballCutter(vals);
  const job = placeat([100, 100, 0], cutter);
  return {
    name: "football",
    gallery: true,
    params,
    build,
    snippet,
    footballCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, 0], cutter.preview), { name: "football", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const STAR_CUTTER_SCRIPT = `// star cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/star stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { starOutline } = await load("Examples/CookieCutters/Outlines/star");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { n: 5, a: 130, side: 8, rTip: 2, rValley: 3.2, area: 2500, hs: 5, H: 10, hl: 0.2 };
const params = {
  n: { label: "Points", value: 5, min: 3, max: 12, step: 1, type: "int" },
  a: { label: "Point angle", value: 130, min: 40, max: 170, step: 1, unit: "°" },
  side: { label: "Side", value: 8, min: 1, max: 30, step: 0.5, unit: "mm" },
  rTip: { label: "Tip radius", value: 2, min: 0.2, max: 10, step: 0.1, unit: "mm" },
  rValley: { label: "Valley radius", value: 3.2, min: 0.2, max: 12, step: 0.1, unit: "mm" },
  area: { label: "Cookie area", value: 2500, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function starCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(starOutline({ n: p.n, a: p.a, side: p.side, rTip: p.rTip, rValley: p.rValley }), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/star')).starCutter({ n: " + fmt(p.n) + ", a: " + fmt(p.a) + ", side: " + fmt(p.side) + ", rTip: " + fmt(p.rTip) + ", rValley: " + fmt(p.rValley) + ", area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = starCutter(vals);
  const job = placeat([100, 100, 0], cutter);
  return {
    name: "star",
    gallery: true,
    params,
    build,
    snippet,
    starCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, 0], cutter.preview), { name: "star", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const HEART_CUTTER_SCRIPT = `// heart cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/heart stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { heartOutline } = await load("Examples/CookieCutters/Outlines/heart");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { lobe: 10, area: 2500, hs: 5, H: 10, hl: 0.2 };
const params = {
  lobe: { label: "Lobe", value: 10, min: 3, max: 30, step: 0.5, unit: "mm" },
  area: { label: "Cookie area", value: 2500, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function heartCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(heartOutline({ lobe: p.lobe }), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/heart')).heartCutter({ lobe: " + fmt(p.lobe) + ", area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = heartCutter(vals);
  const job = placeat([100, 100, Math.PI], cutter);
  return {
    name: "heart",
    gallery: true,
    params,
    build,
    snippet,
    heartCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, Math.PI], cutter.preview), { name: "heart", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const TREE_CUTTER_SCRIPT = `// tree cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/tree stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { treeOutline } = await load("Examples/CookieCutters/Outlines/tree");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { n: 4, a: 140, area: 2500, hs: 5, H: 10, hl: 0.2 };
const params = {
  n: { label: "Branches", value: 4, min: 1, max: 10, step: 1, type: "int" },
  a: { label: "Branch angle", value: 140, min: 90, max: 170, step: 1, unit: "°" },
  area: { label: "Cookie area", value: 2500, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function treeCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(treeOutline({ n: p.n, a: p.a }), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/tree')).treeCutter({ n: " + fmt(p.n) + ", a: " + fmt(p.a) + ", area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = treeCutter(vals);
  const job = placeat([100, 100, Math.PI], cutter);
  return {
    name: "tree",
    gallery: true,
    params,
    build,
    snippet,
    treeCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, Math.PI], cutter.preview), { name: "tree", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const SCALLOPED_CUTTER_SCRIPT = `// scalloped cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/scalloped stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { scallopedOutline } = await load("Examples/CookieCutters/Outlines/scalloped");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { n: 9, a: 150, area: 2500, hs: 5, H: 10, hl: 0.2 };
const params = {
  n: { label: "Scallops", value: 9, min: 3, max: 24, step: 1, type: "int" },
  a: { label: "Scallop angle", value: 150, min: 20, max: 300, step: 1, unit: "°" },
  area: { label: "Cookie area", value: 2500, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function scallopedCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(scallopedOutline({ n: p.n, a: p.a }), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/scalloped')).scallopedCutter({ n: " + fmt(p.n) + ", a: " + fmt(p.a) + ", area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = scallopedCutter(vals);
  const job = placeat([100, 100, 0], cutter);
  return {
    name: "scalloped",
    gallery: true,
    params,
    build,
    snippet,
    scallopedCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, 0], cutter.preview), { name: "scalloped", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const ROUNDED_RECT_CUTTER_SCRIPT = `// roundedRect cookie cutter: one cutter at the plate centre, with editable size and cross-section.
// Outlines/roundedRect stays the reusable outline; this example builds the cutter from it.
const { placeat } = await load("blocks");
const { printInfo } = await load("brickwork");
const { roundedRectOutline } = await load("Examples/CookieCutters/Outlines/roundedRect");
const { makeCutter, PRINTER } = await load("Examples/CookieCutters/CrossSections/standard");

const DEFAULTS = { w: 60, h: 40, r: 8, area: 2000, hs: 5, H: 10, hl: 0.2 };
const params = {
  w: { label: "Width", value: 60, min: 10, max: 160, step: 1, unit: "mm" },
  h: { label: "Height", value: 40, min: 10, max: 160, step: 1, unit: "mm" },
  r: { label: "Corner radius", value: 8, min: 1, max: 40, step: 0.5, unit: "mm" },
  area: { label: "Cookie area", value: 2000, min: 200, max: 20000, step: 50, unit: "mm²" },
  hs:   { label: "Spine height", value: 5, min: 1, max: 20, step: 0.5, unit: "mm" },
  H:    { label: "Blade height", value: 10, min: 2, max: 30, step: 0.5, unit: "mm" },
  hl:   { label: "Layer height", value: 0.2, min: 0.08, max: 0.4, step: 0.01, unit: "mm" },
};

function roundedRectCutter(o = {}) {
  const p = { ...DEFAULTS, ...o };
  return makeCutter(roundedRectOutline({ w: p.w, h: p.h, r: p.r }), { area: p.area, hs: p.hs, H: p.H, hl: p.hl });
}

const fmt = (v) => String(Number(Number(v).toPrecision(12)));
function snippet(vals = {}) {
  const p = { ...DEFAULTS, ...vals };
  return "(await load('Examples/CookieCutters/roundedRect')).roundedRectCutter({ w: " + fmt(p.w) + ", h: " + fmt(p.h) + ", r: " + fmt(p.r) + ", area: " + fmt(p.area) + ", hs: " + fmt(p.hs) + ", H: " + fmt(p.H) + ", hl: " + fmt(p.hl) + " })";
}

function build(vals = {}) {
  const cutter = roundedRectCutter(vals);
  const job = placeat([100, 100, 0], cutter);
  return {
    name: "roundedRect",
    gallery: true,
    params,
    build,
    snippet,
    roundedRectCutter,
    cutter,
    block: job,
    printer: PRINTER,
    print3D: () => job,
    render3D: (ui, p) => ui.show3D(job, p),
    render2D: (ui) => ui.show(placeat([100, 100, 0], cutter.preview), { name: "roundedRect", stroke: "ink", width: 2.5 }),
    info: (p) => printInfo(job, p),
  };
}

return build(DEFAULTS);
`;

export const EXAMPLES = {
  // v118o: Examples grouped by function
  "Examples/CookieCutters/Outlines/circle": OUTLINE_CIRCLE_SCRIPT,
  "Examples/CookieCutters/Outlines/scalloped": OUTLINE_SCALLOPED_SCRIPT,
  "Examples/CookieCutters/Outlines/heart": OUTLINE_HEART_SCRIPT,
  "Examples/CookieCutters/Outlines/star": OUTLINE_STAR_SCRIPT,
  "Examples/CookieCutters/Outlines/duck": OUTLINE_DUCK_SCRIPT,
  "Examples/CookieCutters/Outlines/tree": OUTLINE_TREE_SCRIPT,
  "Examples/CookieCutters/Outlines/roundedRect": OUTLINE_ROUNDED_RECT_SCRIPT,
  "Examples/CookieCutters/Outlines/football": OUTLINE_FOOTBALL_SCRIPT, // v108o
  "Examples/CookieCutters/CrossSections/standard": CROSS_STANDARD_SCRIPT,
  "Examples/CookieCutters/CrossSections/onePiece": CROSS_ONE_PIECE_SCRIPT, // v109
  "Examples/CookieCutters/brickworkCutter": BRICKWORK_CUTTER_SCRIPT, // v109a
  "Examples/CookieCutters/CrossSections/cxfBrickwork": CXF_BRICKWORK_SCRIPT,
  "Examples/ThreadsAndFasteners/polarThreadMesh": POLAR_THREAD_MESH_SCRIPT, // v118l: direct-pose spoke mesh experiment
  "Examples/ThreadsAndFasteners/slicedThreadMesh": SLICED_THREAD_MESH_SCRIPT, // v118m: slice-based threaded spoke mesh
  "Examples/ThreadsAndFasteners/threadShell": THREAD_SHELL_SCRIPT, // v110: parametric thread shell (Params pane)
  "Examples/PowerTransmission/spokeCam": SPOKE_CAM_SCRIPT,
  "Examples/PowerTransmission/capstan": CAPSTAN_SCRIPT,              // hingebot-v118 M4: parametric Capstan
  "Examples/ToolsAndFixtures/flangedRing": FLANGED_SCRIPT, // v109b: 3 stacked parts, not a cookie cutter
  "Examples/ToolsAndFixtures/scriberHandle": SCRIBER_HANDLE_SCRIPT, // v115: flush hex scriber handle + conical top collar
  "Examples/ToolsAndFixtures/scriberCap": SCRIBER_CAP_SCRIPT,       // v115: bulged hex cap + plain cookie-cutter blade
  "Examples/ToolsAndFixtures/tripod": TRIPOD_SCRIPT,                // hingebot-v118 M3: parametric Tripod
  "Examples/PrinterTests/hotendPrimer": HOTEND_PRIMER_SCRIPT,
  "Examples/PrinterTests/linearMesh": LINEAR_MESH_SCRIPT,        // hingebot-v118 M18: linear mesh
  "Examples/CookieCutters/duck": DUCK_CUTTER_SCRIPT, // v118p: single cutter with Params and Add to Plate
  "Examples/CookieCutters/football": FOOTBALL_CUTTER_SCRIPT,
  "Examples/CookieCutters/star": STAR_CUTTER_SCRIPT,
  "Examples/CookieCutters/heart": HEART_CUTTER_SCRIPT,
  "Examples/CookieCutters/tree": TREE_CUTTER_SCRIPT,
  "Examples/CookieCutters/scalloped": SCALLOPED_CUTTER_SCRIPT,
  "Examples/CookieCutters/roundedRect": ROUNDED_RECT_CUTTER_SCRIPT,
  "Examples/CookieCutters/mixedPlate": MIXED_PLATE_SCRIPT,
  "Examples/PowerTransmission/spokeCamPlate": SPOKE_CAM_PLATE_SCRIPT, // v108j
};

export const API_HELP = [
  "v107l script model: a script's only globals are load and print. Its return value is its default export.",
  "load(path)           like an ES6 import: a site library, an Examples/... script, or one of your (or the device's) scripts;",
  "                     returns that script's whole return object. Run once and cached; re-run only when its source",
  "                     (or a script it loaded) changed. Examples never change. A load cycle throws.",
  "print(...)           log pane (on the board: the console)",
  "ui                   the app's drawing functions: render2D(ui), render3D(ui, p); also the body's 3rd parameter",
  "                     (undefined on the board, which never calls render2D / render3D)",
  "script result        return {print3D(p) → block, render3D(ui, p), render2D(ui), info(p) → {volume, minutes}, printer, block?, classes / factories}",
  "                     the board calls only print3D(p)",
  "",
  "load('blocks')       path building blocks:",
  "  Block              base class for custom generators",
  "    width*hl*length is the extruded volume. width 0 is a move",
  "  seg(s, dθ, extra?) arc; turn(dθ) hinge, s = 0; ah(w, l) arrowhead (Python AH)",
  "  seq(a, b, …) / cat relative concatenate",
  "  repeat(b, n) / loop  replay moves n times",
  "  scale(b, k)        scale lengths",
  "  offset(b, d)       parallel curve, d to the right",
  "  slice(b, from, to) part of a path by length",
  "  helix(outline, {hl, H, ew_bottom, ew_top})  helical extrusion, mid+gradient extras",
  "  reverse(b)         leaf arcs last-to-first, same turns",
  "  mirror(b, axisDeg?)  flip handedness across start axis",
  "  orbit(b, n, deg)   n rotated copies, joined",
  "  paint(b, {stroke, width, fill})  restyle; width 0 is a move",
  "  circle(b)          bounding circle {cx, cy, r, path, at}",
  "  nearest(b, x, y)   nearest point on the path",
  "  line(from, to, extra?)     turn-line-turn",
  "  biarc(from, to, p=1, extra?)  G1 biarc",
  "  ata(from, to, r0=0, r1=0, rt?, extra?)  arc-tangent-arc; ataArcs(from, to, r0, r1, rt, buf)",
  "  atato(to, r0, r1, rt?, extra?)  ata from the current pose of the enclosing seq to [x, y, theta] in that seq's frame; b.ataTo(to, ...) appends it",
  "    r0/r1 undefined or ±Infinity: that side is a true straight line, rt is the fillet",
  "    from/to = [x, y, θ] or interface(); extra = {stroke, width, fill, dash}; analytic: load('geom')",
  "  placeat([x, y, θ, z?], block)  pen-up travel from where the head is NOW (tracked while the seq is walked, so",
  "                     early-ending blocks are fine) to that pose in the enclosing seq's frame, aiming at",
  "                     pose ∘ block.start, then print block; z = absolute travel height (omit: keep z)",
  "  block.start = [x, y, θ, z?]  where the part's path starts relative to its origin (default 0)",
  "  place(block, pose) = placeat(pose, block); arrange([place, …]) old form of seq(placeat, …)",
  "  stack(a, b, …)     parts in one frame, one after the other; a pen-up move between them (none if poses match)",
  "  centroid(b)        {area, cx, cy, length} of a closed path (mm², mm)",
  "  scaleToArea(b, mm2)  uniform scale to |area| = mm2 (2000 mm² = 20 cm²)",
  "  centerOn(part, outline)  part.start = −centroid: placeat puts the centroid on the target",
  "  plateCenter(block, plate?)  pose that centers the bound on the plate",
  "  deg = π/180, asPose(p), asBlock(x)",
  "load('spoke')        spokeMesh({..., ostretch, istretch}), SpokeMesh, profiledSpokeMesh({rOuter, rInner, H, hl, z0, n, m, rfo, rfi, gfo, gfi, sa, wo, wi}), ProfiledSpokeMesh, smoothstep, lerp, rPoly, rD, rDoubleD, rFlute",
  "  streamBound(block) / block.boundStream()  {cx, cy, r, xmin, xmax, ymin, ymax, zmin, zmax}: exact streamed box, approximate enclosing circle; O(1) memory (bound() = minimum circle)",
  "load('path-weight')  PathWeight, fromSegments(lengths, weights), fromStretch(block, stretchFactors), fromBlockVolume(block, opts)",
  "  volume: v = fromBlockVolume(block, printer?) → v.totalVolume mm³, v.volumeAt(s), v.sAt(volume) (position where volume is reached)",
  "  dual dw+dhl ramps are integrated exactly; streamBlockVolume(block, opts) streams per-arc cumulative volume + z; volumeByZ(block, {layerHeight}) per-layer volume",
  "  low memory: use streamBlockVolume(block) or volumeByZ(block) instead of a whole-mesh fromBlockVolume; streamVolumeChunks(block, chunkSize) and streamStretchChunks(block, factors, chunkSize) yield PathWeight chunks (default 128 arcs, max 1024)",
  "  layer timing: layerTiming(block, printer?) per-layer volume mm³, time s, timePerMm3, flowRate mm³/s; streamLayerTiming(block, {minLayerTime}) yields one record per layer with coolingScale/coolingOk; streamArcTiming(block) per-arc dt, feed, layer",
  "load('tripod')       tripod(opts?), Tripod, TRIPOD_DEFAULTS, tripodOutlines(opts?), isoThread(pitch, external?), Calibrator, calibrator(opts)",
  "load('capstan')      capstan(opts?), Capstan, CAPSTAN_DEFAULTS, capstanGeometry(opts?), GroovePattern",
  "  tripod/capstan opts: cooling?: true or {speed?, minSpeed?, kCool?, topWeight?, zBed?, bedWeight?, bedRamp?} emits per-layer extra.speed (mm/min) via computeCoolingSpeed; default off; block.coolingTable() → per-layer volume, length, perimeter, area, speed",
  "load('linear-mesh')  linearMesh(opts?), LinearMesh, LINEAR_MESH_DEFAULTS, linearMeshArcs(opts?), calcTangent(...), segmentsLength(segs), segmentsArea(segs), polygonArea(pts), trapezoidBlend(x, y?, X?, Y?)",
  "  linear-mesh: l1, r1, l2, r2 are normalized to the distance between the two lines; scale (mm, default 10), strands, repeats, layers, hl, ew",
  "load('hinge-kinematics')  hingeKinematics(), anchorKinematics(anchorX?, anchorY?, lTurn?, lTurnY?), HingeKinematics, CableCapstan, HINGE_KINEMATICS_DEFAULTS, evolvent(t, t0?, r?, out?), intersectCircles(...), triangleCosine(c, a, b), streamInverse(kin, points, samplesPerSegment?)",
  "  hinge-kinematics: inverse(x, y, out?) → [cableA, cableB] in mm; forward(cableA, cableB, guessX?, guessY?, out?, maxIterations?, eps?) → [x, y]; angles in radians",
  "load('klipper-host')  KlipperHost, TrapezoidPlanner, StepCompressor, stepDistance(rotationDistance, microsteps?, fullSteps?, gearRatio?), klipperGcode(lines, options?)",
  "  klipper-host: new KlipperHost({configure: true, maxVelocity?, maxAccel?, squareCornerVelocity?, maxError?}); gcode(lines), moves(stream), arcs(block.arcs()) → encoded MCU blocks; copy a block to retain it",
  "load('klipper-mcu-sim')  KlipperMcuSim — receive(bytes), advance(ticks), advanceTo(clock), position(oid), twin",
  "load('klipper-proto')  DataDictionary, BlockParser, HostSequence, IdentifyReader — Klipper MCU binary protocol",
  "load('klipper-thermal')  KlipperThermal, Heater — extruder and bed temperature simulation",
  "load('klipper-twin')  KlipperTwin — new KlipperTwin(options).gcode(lines); endstop homing and SET_KINEMATIC_POSITION",
  "load('klipper-driver')  KlipperDriver — new KlipperDriver(sim, options); run(host, stream), gcode(host, lines)",
  "load('gcode')        printer({nominalWidth=0.75, nominalSpeed=20, maxSpeed=30, speed, travel, tol, seg, flow, …}),",
  "                     gcode(block, p) → lines, gcodeStats(block, p) → {length, filament, minutes}",
  "  bead speed v = min(maxSpeed, nominalSpeed*nominalWidth/width) mm/s; nominalSpeed 0 uses speed (mm/min)",
  "  arc extra {z, hl, dhl, width, dw, speed}: E = ∫ width*hl ds, speed in mm/min overrides the rule",
  "load('geom')         {ataSigned, ataBest, intersectCC, intersectCL, intersectLL, intersect}; also load('geom/ataSigned')",
  "load('brickwork')    {cookieCutter, spineCross, printInfo, brickGenerator, brickPreview, brickRects, spansAt, walkArrange,",
  "                     cutsY, MinHeap, extrusionOrder, spine, blade, spineWithBlade, SpineBrickwork, …}",
  "  cookieCutter(outline, {area=2000 mm², hs, H, hl, …}) spine + blade, start = centroid; spineCross({hs, wst, w})",
  "  brickGenerator(outline, {hl, wmin, wmax, z0, z1}) yields [x, z_top, width, layer, span, brick]",
  "  brickPreview(outline, opts)  outline + brick rectangles, for ui.show()",
  "  printInfo(block, printer) {volume mm³, minutes} without walking the rows",
  "load('Examples/PrinterTests/hotendPrimer')  another script's result, e.g. const { HotendPrimer } = await load('Examples/PrinterTests/hotendPrimer')",
  "",
  "ui.show(b, {at, heading, stroke, width, fill, name})  2D page; call again to add",
  "ui.show3D(b, printer?)  3D tube of the same path",
  "ui.showGcode(source, printer?)  3D preview from G-code stream/File/text (width from E)",
  "ui.size(w, h)        Fit window in world units. omit to fit the path",
  "ui.clear()           clear the 2D page",
  "ui.shown()           blocks on the page",
  "ui.help(path?)       help for a site path, or this list",
  "ui.form(title, fields)  ask for values (dialog); ui.downloadGcode(name, block, p); ui.tube(block, p)",
].join("\\n");

/** 32-bit FNV-1a over a string's UTF-16 code units: the source fingerprint of a cached load() result (v107l) */
export function textHash(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
const normPath = (p) => String(p || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * v107l script model: a script is an async function body with two globals, load and print (plus ui, the app's
 * drawing functions, as a third parameter; undefined on the board). Its return value is its default export:
 * load(path) returns it, like an ES6 import.
 *
 * load(path) resolves, in this order: a site library (site.js: blocks, spoke, gcode, geom, brickwork), an
 * Examples/... script (EXAMPLES, read-only), then this.source(path) (the app: the user's scripts and the device
 * copies; the board: its flash script store). A loaded script runs once; its result is cached with the hash of
 * its source and the paths it loaded. A later load() re-runs it only when its source or one of those
 * dependencies (recursively) changed. Examples never go stale. A cycle throws "load cycle: a → b → a".
 */
const EXAMPLE_ALIASES = { // v118p: saved scripts may still load v118n paths or the removed Examples/Plates paths
  "Examples/CookieCutters/duckPlate": "Examples/CookieCutters/duck",
  "Examples/CookieCutters/footballPlate": "Examples/CookieCutters/football",
  "Examples/CookieCutters/starPlate": "Examples/CookieCutters/star",
  "Examples/CookieCutters/heartPlate": "Examples/CookieCutters/heart",
  "Examples/CookieCutters/treePlate": "Examples/CookieCutters/tree",
  "Examples/CookieCutters/scallopedPlate": "Examples/CookieCutters/scalloped",
  "Examples/CookieCutters/roundedRectPlate": "Examples/CookieCutters/roundedRect",
  "Examples/Plates/duckPlate": "Examples/CookieCutters/duck",
  "Examples/Plates/footballPlate": "Examples/CookieCutters/football",
  "Examples/Plates/starPlate": "Examples/CookieCutters/star",
  "Examples/Plates/heartPlate": "Examples/CookieCutters/heart",
  "Examples/Plates/treePlate": "Examples/CookieCutters/tree",
  "Examples/Plates/scallopedPlate": "Examples/CookieCutters/scalloped",
  "Examples/Plates/roundedRectPlate": "Examples/CookieCutters/roundedRect",
  "Examples/Plates/mixedPlate": "Examples/CookieCutters/mixedPlate",
  "Examples/Plates/spokeCamPlate": "Examples/PowerTransmission/spokeCamPlate",
  "Examples/spokeCamPlate": "Examples/PowerTransmission/spokeCamPlate",
  "Examples/hotendPrimer": "Examples/PrinterTests/hotendPrimer",
  "Examples/Mechanical/linearMesh": "Examples/PrinterTests/linearMesh",
  "Examples/spokeCam": "Examples/PowerTransmission/spokeCam",
  "Examples/Mechanical/capstan": "Examples/PowerTransmission/capstan",
  "Examples/Mechanical/scriberHandle": "Examples/ToolsAndFixtures/scriberHandle",
  "Examples/Mechanical/scriberCap": "Examples/ToolsAndFixtures/scriberCap",
  "Examples/Mechanical/tripod": "Examples/ToolsAndFixtures/tripod",
  "Examples/flangedRing": "Examples/ToolsAndFixtures/flangedRing",
  "Examples/cxfBrickwork": "Examples/CookieCutters/CrossSections/cxfBrickwork",
  "Examples/NutsAndBolts/polarThreadMesh": "Examples/ThreadsAndFasteners/polarThreadMesh",
  "Examples/NutsAndBolts/slicedThreadMesh": "Examples/ThreadsAndFasteners/slicedThreadMesh",
  "Examples/NutsAndBolts/threadShell": "Examples/ThreadsAndFasteners/threadShell",
};

export class DrawingRepl {
  constructor() {
    this.uses = [];
    this.log = [];
    /** path → {value, hash, deps: [path], fixed}: cached load() results (fixed: Examples, never re-checked) */
    this.modules = new Map();
    /** async (path) → source text | undefined, for paths that are not site libraries or Examples */
    this.source = null;
    this.hasUi = true;   // the board sets false: script bodies get ui = undefined, render hooks are never called
    this._replaceOnShow = false;
    this.viewSize = null;
    this.result = null;
  }

  reset() {
    this.uses = [];
    this.modules = new Map();
  }

  note(msg) {
    const line = String(msg);
    this.log.push(line);
    if (this.log.length > 80) this.log.splice(0, this.log.length - 80);
    return line;
  }

  /** the script global print(...) (the board also sends it to the console) */
  print(...args) {
    return this.note(args.map(describe).join(" "));
  }

  /** source text of a non-site path, or undefined */
  async sourceOf(key) {
    if (hasOwn(EXAMPLES, key)) return EXAMPLES[key];
    const text = this.source ? await this.source(key) : undefined;
    return text == null ? undefined : String(text);
  }

  /**
   * load(path) as a script sees it. frame = {key, deps, chain} of the calling script: the path is recorded in
   * its deps (for the staleness check) and checked against its chain (cycles).
   */
  async load(path, frame = { key: "", deps: new Set(), chain: [] }) {
    let key = normPath(path);
    if (EXAMPLE_ALIASES[key]) key = EXAMPLE_ALIASES[key];
    if (!key) throw new Error("load: empty path");
    if (siteHas(key)) return siteGet(key);
    if (frame.chain.includes(key)) {
      const err = new Error("load cycle: " + [...frame.chain.slice(frame.chain.indexOf(key)), key].join(" → "));
      err.loadPath = key;
      throw err;
    }
    frame.deps.add(key);
    const entry = (await this._current(key)) || (await this._runModule(key, frame.chain));
    return entry.value;
  }

  /** the cached entry if its source and all its dependencies are unchanged, else null */
  async _current(key) {
    const e = this.modules.get(key);
    if (!e) return null;
    if (e.fixed) return e;
    const text = await this.sourceOf(key);
    if (text === undefined || textHash(text) !== e.hash) return null;
    for (const d of e.deps) if (!(await this._current(d))) return null;
    return e;
  }

  async _runModule(key, chain) {
    const text = await this.sourceOf(key);
    if (text === undefined) {
      const err = new Error('load("' + key + '"): no library, Example or script with that name');
      err.loadPath = key;
      throw err;
    }
    const frame = { key, deps: new Set(), chain: [...chain, key] };
    let value;
    try {
      value = await this._exec(text, frame, undefined);
    } catch (e) {
      throw this.loadError(e, key);
    }
    const entry = { value, hash: textHash(text), deps: [...frame.deps], fixed: isExamplesPath(key) };
    this.modules.set(key, entry);
    return entry;
  }

  /** the error a failed load(key) throws (the board adds the script line) */
  loadError(e, key) {
    if (e && (e.loadPath || e.memory)) return e;
    const err = new Error('in "' + key + '": ' + (e && e.message !== undefined ? e.message : String(e)));
    err.name = (e && e.name) || "Error";
    err.loadPath = key;
    return err;
  }

  /** compile a script body (the board overrides this to check memory first; key = the script's path, "" for the job) */
  compile(src, key) {
    return new Function("load", "print", "ui", '"use strict";\nreturn (async () => {\n' + src + "\n})();\n");
  }

  _exec(src, frame, ui) {
    const fn = this.compile(src, frame.key);
    return fn((path) => this.load(path, frame), (...args) => this.print(...args), ui);
  }

  /** "site" | "example" | "loaded" | undefined */
  which(path) {
    const key = normPath(path);
    if (siteHas(key)) return "site";
    if (hasOwn(EXAMPLES, key)) return "example";
    return this.modules.has(key) ? "loaded" : undefined;
  }

  help(path) {
    const key = normPath(path);
    if (!key) return siteList().join("\n");
    const v = siteGet(key);
    if (v && v.help) return v.help;
    if (v && typeof v === "object") return key + ": " + Object.keys(v).join(", ");
    return undefined;
  }

  /**
   * @param {Block} block
   * @param {object} [opts]
   */
  show(block, opts = {}) {
    if (this._replaceOnShow) {
      this.uses = [];
      this._replaceOnShow = false;
    }
    const root = block;
    if (!isBlock(root)) throw new Error("show: not a block");
    const use = {
      id: opts.id || "u" + (this.uses.length + 1),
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

  /**
   * v107l: the app's drawing functions, one object. Passed to render2D(ui), render3D(ui, p) and as the script
   * body's third parameter (undefined on the board, which never calls the render hooks).
   */
  ui() {
    const self = this;
    const hook = (k) => typeof window !== "undefined" && window.drawingRepl && window.drawingRepl[k];
    return {
      show(b, opts) {
        return self.show(b, opts);
      },
      show3D(b, printer) {
        const mesh = tubeMesh(asBlock(b), printer);
        const h = hook("show3d");
        if (h) h(mesh);
        return mesh;
      },
      async showGcode(source, printer) {
        const mesh = await gcodeToMesh(source, printer);
        const h = hook("show3d");
        if (h) h(mesh);
        return mesh;
      },
      size(w, h) {
        return self.size(w, h);
      },
      clear() {
        self.uses = [];
      },
      shown() {
        return self.uses.map((u) => u.root);
      },
      help(path) {
        const text = path ? self.help(path) : API_HELP;
        self.note(text || "(no help)");
        return text;
      },
      tube(block, printer) {
        return tubeMesh(asBlock(block), printer);
      },
      downloadGcode(name, block, printer) {
        return downloadLines(name || "part.gcode", gcodeLines(asBlock(block), printer));
      },
      form(title, fields) {
        const h = hook("form");
        if (!h) return Promise.resolve(Object.fromEntries((fields || []).map((f) => [f.key, f.value])));
        return h(title, fields);
      },
    };
  }

  /**
   * Run src as the Editor's script scriptName. Uses previously shown are replaced; on throw they are restored.
   * Its result is cached under scriptName like a load() (so another script's load of it does not re-run it).
   */
  async run(src, { scriptId = "", scriptName = "" } = {}) {
    const prevUses = this.uses.slice();
    this._replaceOnShow = true;
    const key = normPath(scriptName);
    const frame = { key, deps: new Set(), chain: key ? [key] : [] };
    const ui = this.hasUi ? this.ui() : undefined;
    const markedFrom = this.uses.length;
    try {
      const value = await this._exec(src, frame, ui);
      if (key) this.modules.set(key, { value, hash: textHash(src), deps: [...frame.deps], fixed: false });
      // v98: a script may return {print3D, render3D, render2D, info, printer}; nothing is computed until
      // one of them is called. The app calls the preview ones here; the board's job runner only print3D().
      this.result = isScriptResult(value) ? value : null;
      if (typeof this.onResult === "function") this.onResult(scriptName, this.result); // v105: Printable registry
      if (this.result && this.consumeResult !== false) await this.consume(this.result, ui);
      if (scriptId) {
        for (let i = markedFrom; i < this.uses.length; i++) this.uses[i].scriptId = scriptId;
      }
      this.note("ok · " + this.modules.size + " loaded · " + this.uses.length + " shown · " + this.totalArcs() + " arcs");
    } catch (err) {
      this.uses = prevUses;
      this.note("err " + (err && err.message ? err.message : String(err)));
      throw err;
    } finally {
      this._replaceOnShow = false;
    }
  }

  /**
   * v98: the app's use of a returned script object: render2D(ui), render3D(ui, p), info(p) (v107l: ui argument).
   * v105: the Editor shows Send job / Download G-code / Simulate G-code buttons for a printable script.
   */
  async consume(r, ui) {
    const p = printerDefaults(r.printer || {});
    if (typeof r.render2D === "function") await r.render2D(ui);
    if (typeof r.render3D === "function") await r.render3D(ui, p);
    if (typeof r.info === "function") {
      const i = await r.info(p);
      if (i && Number.isFinite(i.volume)) {
        this.note("volume " + i.volume.toFixed(0) + " mm³" + (Number.isFinite(i.minutes) ? " · about " + i.minutes.toFixed(1) + " min" : "") + (i.detail ? " · " + i.detail : ""));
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
    // v109b: Block.flatten removed; copy the reused rows (and their extra) while iterating
    const tagged = [];
    for (const r of use.root.arcs({ paint: usePaint(use) })) tagged.push([r[0], r[1], r[2] ? { ...r[2] } : r[2]]);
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

  /** v107l: the Objects panel lists the loaded scripts (path → result) */
  namedList() {
    return [...this.modules.entries()].map(([name, e]) => describeStored(name, e.value));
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
  const keys = type === "object" ? ": " + Object.keys(value).join(", ") : "";
  return {
    name,
    type: label,
    id: "",
    interface: null,
    arcs: "",
    length: "",
    text: `${label} ${name}${keys}`,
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
        scripts: [newScript("mixedPlate", DEFAULT_SCRIPT)],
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
      const scripts = migration.scripts.length ? migration.scripts : [newScript("mixedPlate", DEFAULT_SCRIPT)];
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
        lod: data.lod, // v108k: saved 3D LOD (undefined -> default "surface")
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
  return { scripts: [newScript("mixedPlate", DEFAULT_SCRIPT)], active: 0, shader: "phong", showPlate: true };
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
        clipCustom: session.clipCustom === true,
        lod: session.lod, // v108k: 3D LOD choice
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
  // v118o: older sessions saved their defaults too; only values differing from those defaults count as chosen.
  const oldDefault = (c) => c.slice(0, 3).every((v, i) => Math.round(v * 255) === Math.round(amber[i] * 255)) && c[3] === 1;
  out.clipCustom = typeof d.clipCustom === "boolean" ? d.clipCustom
    : !oldDefault(out.clipTop) || !oldDefault(out.clipBot) || out.clipDz !== 0.2 ||
      (d.clipOn === undefined && (d.clipMode === "solid" || d.clipMode === "depth" || d.clipMode === "seethrough"));
  return out;
}
