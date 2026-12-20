/**
 * Constrained JS REPL over lazy blocks.
 *
 * The script is the document. v107l: a script's globals are only load and print; its return value is its
 * default export, which load(path) returns (like an ES6 import). The library functions come from load of site
 * paths ("blocks", "spoke", "gcode", "geom", "brickwork"); the app's drawing functions are the ui object passed to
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

export const DEFAULT_SCRIPT = `// Spoke × 4  (same moves as the Forth pan example)
// v107l: a script's globals are only load and print. Library functions come from load("blocks") etc.;
// the app's drawing functions arrive as ui in render2D(ui) / render3D(ui, p). The returned object is
// what another script gets from load("Examples/spoke").
const { seq, seg, ah, repeat } = await load("blocks");
const spoke = seq(
  seg(1, 0),
  ah(1, -2),
  seg(0, Math.PI),
  seg(1, 0),
  seg(0, Math.PI / 2),
);
return {
  spoke,
  render2D: (ui) => ui.show(repeat(spoke, 4)),
};
`;

export const STAR6_SCRIPT = `// 1/12 of the outline, then reverse + repeat 6
const { seq, seg, reverse, repeat } = await load("blocks");
const star6_ray = seq(
  seg(3, -Math.PI / 6),
  seg(15, 0),
  seg(4, Math.PI / 3),
);
const star6 = repeat(seq(star6_ray, reverse(star6_ray)), 6);
return {
  star6_ray,
  star6,
  render2D: (ui) => ui.show(star6),
};
`;

export const PRINT_SCRIPT = `// Print another script's part: load its result, ask for the printer settings, download the G-code.
// Change the path to the script you want (any printable script: its result has print3D(p)).
// This one works at the top level, so it uses ui, the body's third parameter (app only).
const { printer, gcodeStats } = await load("gcode");
const lib = await load("Examples/hotendPrimer");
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
  ...(lib.printer || {}),
});
const asked = await ui.form("Print", [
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
  const part = await lib.print3D(p);
  const stats = gcodeStats(part, p);
  print("length", stats.length.toFixed(1), "filament", stats.filament.toFixed(1), "min", stats.minutes.toFixed(1));
  ui.show3D(part, p);
  const how = await ui.downloadGcode("part.gcode", part, p);
  print("gcode", how);
}
`;

export const GEOM_SCRIPT = `// Built-in libraries are site paths: load("geom") returns the whole set,
// load("geom/ataSigned") one function. Site paths cannot be shadowed by a script.
const { ataSigned, ataBest, intersectCC } = await load("geom");
print("same function", (await load("geom/ataSigned")) === ataSigned);
print("help", ui.help("geom/ataSigned"));
print("libraries", ui.help("blocks"));
`;

export const SLICE_SCRIPT = `// Rounded square, a slice of it, and a parallel offset.
const { seq, seg, repeat, slice, offset, circle, nearest } = await load("blocks");
const side = seq(seg(20, 0), seg(Math.PI / 2, Math.PI / 2));
const roundSq = repeat(side, 4);
print("roundSq", roundSq);

const part = slice(roundSq, 10, 40);
print("slice", part);

const rim = offset(roundSq, 3);
print("offset", rim);

const c = circle(roundSq);
print("bound", c.cx, c.cy, c.r);
print("nearest", nearest(roundSq, 8, 6));

return {
  roundSq,
  slice: part,
  offset: rim,
  render2D(ui) {
    ui.show(roundSq, { name: "roundSq", stroke: "ink" });
    ui.show(part, { at: [36, 0], name: "slice", stroke: "accent" });
    ui.show(rim, { at: [0, -36], name: "offset", stroke: "danger" });
    ui.show(c.path, { at: c.at, name: "bound", stroke: "muted" });
  },
};
`;

export const HELIX_DUCK_SCRIPT = `// Duck outline as a helix. Bottom ramps up, top tapers at H.
const { seq, seg, biarc, helix, deg } = await load("blocks");
const duckData = [
  [94 / 6, 94 * deg], [5, -90 * deg], [5, 20 * deg], [3, 170 * deg],
  [2, -20 * deg], [3, -90 * deg], [15, 220 * deg], [5.4, -135 * deg],
  [13.297, 25 * deg], [3, -80 * deg], [4, 160 * deg],
];
const duck = seq(...duckData.map((s) => seg(...s)));
duck.items.push(biarc(duck.interface(), [0, 0, 0]));
const duck3D = helix(duck, { hl: 0.2, H: 10, ew_bottom: 1.0, ew_top: 0.5 });
return {
  duck,
  block: duck3D,
  render2D: (ui) => ui.show(duck),
  render3D: (ui) => ui.show3D(duck3D),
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

export const SPINE_BRICKWORK_SCRIPT = `// Cookie-cutter spine: cross-section outline and its brickwork.
// Frame: x = offset from the cutter outline, y = z. Solid lies to the left of
// the walking direction: outer outline CCW, void CW (mirror), beam CCW.
const { seq, seg, turn, ata, reverse, mirror, repeat, placeat, deg } = await load("blocks");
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

// bricks: [x_center (offset), z_top (nozzle), width, layer, span, brick]
const opts = { hl, wmin: 0.5, wmax: 1.0, z0: 0, z1: hs };

// nothing above walks the bricks; the app calls render2D(ui) for the preview
return {
  spine,
  opts,
  render2D(ui) {
    let count = 0;
    for (const [x, z, bw, layer, span, i] of brickGenerator(spine, opts)) {
      if (layer < 6) print(layer, span, i, x.toFixed(3), z.toFixed(2), bw.toFixed(3));
      count++;
    }
    print("bricks", count);
    ui.show(brickPreview(spine, opts), { width: 0.05 });
  },
};
`;

export const SPINE_PRINT_SCRIPT = `// Duck cookie cutter: the spine, then the blade on top of it (v107: placeat placement).
// Every brick of every layer is one bead along the outline, offset by the brick's x
// (ramp in, one lap, complementary ramp + wipe; the seam moves on per bead). After the
// last bead the nozzle follows the outline at z = hs to its start, where the blade
// (a helix on the outline) begins: cookieCutter = stack(spine, blade).
// The script only DEFINES the job; the app / the board call print3D(p) etc.
// Reuse: const { DuckCutter } = await load("Examples/duckCookieCutter") in your own script
// (DuckCutter({area}) is a printable block whose start pose is the cookie centroid: placeat([x, y, θ], cutter)).
const { seq, seg, biarc, scale, placeat, deg } = await load("blocks");
const { cookieCutter, brickPreview, printInfo } = await load("brickwork");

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

// plate placement: the cookie centroid at the centre of the 200 mm plate
const job = placeat([100, 100, 0], cutter);

return {
  name: "cutter",
  DuckCutter,
  duckOutline: duck,
  block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job,
  render3D: (ui, p) => ui.show3D(job, p),
  render2D: (ui) => {
    ui.show(cutter.outline, { name: "duck", stroke: "ink" });
    ui.show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 });
  },
  info: (p) => printInfo(job, p),
};
`;

export const HOTEND_PRIMER_SCRIPT = `// Hotend primer: a flat spiral, n turns inward, one bead of width w (Richard's script).
// v106: this.start puts the part's origin at the spiral centre, so
// placeat([x, y, 0], new HotendPrimer()) centres it on (x, y), e.g. inside a cookie cutter.
// Reuse: const { HotendPrimer } = await load("Examples/hotendPrimer")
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

export const STAR_CUTTER_SCRIPT = `// Parametric star cookie cutter: one 3-segment ata ray (valley arc, straight, tip arc),
// mirrored (reverse) and repeated n times. All parameters adjustable; area scales it.
const { seq, ata, reverse, repeat, placeat, deg } = await load("blocks");
const { cookieCutter, brickPreview, printInfo } = await load("brickwork");
const oo = Infinity;

// n points; R = tip radius, r = valley radius (before area scaling), rTip / rValley fillets, mm
function starOutline({ n = 5, R = 30, r = 14, rTip = 2, rValley = 4 } = {}) {
  const a = Math.PI / n;
  // from the valley middle (heading CCW) to the tip middle: right turn rValley, straight, left turn rTip
  const ray = ata([r, 0, 90 * deg], [R * Math.cos(a), R * Math.sin(a), a + 90 * deg], -rValley, rTip, oo);
  return ray.addreverse().repeat(n);
}

// area: cookie area in mm² (2500 mm² = 25 cm²); null keeps R / r as given
const StarCutter = (o = {}) => cookieCutter(starOutline(o), { area: 2500, ...o });
const cutter = StarCutter({ n: 5, R: 30, r: 14, rTip: 2, rValley: 4, area: 2500 });

const job = placeat([100, 100, 0], cutter); // centroid at the plate centre

return {
  name: "star",
  StarCutter,
  starOutline,
  block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job,
  render3D: (ui, p) => ui.show3D(job, p),
  render2D: (ui) => {
    ui.show(cutter.outline, { name: "star", stroke: "ink" });
    ui.show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 });
  },
  info: (p) => printInfo(job, p),
};
`;

export const BUILD_PLATE_SCRIPT = `// Build plate (200 x 200 mm): a hotend primer spiral inside a duck cutter, and a star
// cutter beside it, each placed with seq + placeat. The whole plate is one printable job;
// this one script also runs on the board (Send job): the board has the Examples too.
const { seq, seg, ata, biarc, reverse, repeat, placeat, deg } = await load("blocks");
const { cookieCutter, printInfo } = await load("brickwork");
const { HotendPrimer } = await load("Examples/hotendPrimer");
const oo = Infinity;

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
  return ray.addreverse().repeat(n);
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

return {
  name: "plate",
  gallery: true,   // v108g: ready-to-print plate, shown in the Gallery
  HotendPrimer,      // re-exported: load("Examples/buildPlate") also gives the class
  duckWithPrimer,
  plate,
  block: plate,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => plate,
  render3D: (ui, p) => ui.show3D(plate, p),
  render2D: (ui) => ui.show(plate, { name: "plate", stroke: "ink" }),
  info: (p) => printInfo(plate, p),
};
`;

export const ROUNDED_RECT_SCRIPT = `// Rounded-rectangle cookie cutters built with the v108 chain methods.
// A quarter of the outline (half bottom side, corner arc, half right side), closed with
// .addreverse() into the right half, then .repeat(2) for the full outline.
// Copies are placed on a serpentine grid: placeat(grid(...), cutter).
const { seq, seg, placeat, grid } = await load("blocks");
const { cookieCutter, brickPreview, printInfo } = await load("brickwork");

// outer size w x h, corner radius r (before area scaling), mm
function roundedRectOutline({ w = 60, h = 40, r = 8 } = {}) {
  const quarter = seq(seg(w / 2 - r), seg(r * Math.PI / 2, Math.PI / 2), seg(h / 2 - r));
  return quarter.addreverse().repeat(2);
}

// area: cookie area in mm² (2000 mm² = 20 cm²)
// cookie options (area, hs, H, hl, …); w is the spine bead width there, so the size stays in the outline
const RoundedRectCutter = ({ w = 60, h = 40, r = 8, ...o } = {}) =>
  cookieCutter(roundedRectOutline({ w, h, r }), { area: 2000, ...o });
const cutter = RoundedRectCutter({ w: 60, h: 40, r: 8, area: 2000 });

// four copies, 2 x 2 serpentine grid with 80 mm spacing, the grid centred on the 200 mm plate
const job = cutter.placeat(grid(2, 2, 80, 80)).placeat([60, 60, 0]);

return {
  name: "roundedRect",
  RoundedRectCutter,
  roundedRectOutline,
  block: cutter,
  printer: { tol: 0.02, nominalWidth: 0.75, nominalSpeed: 20, maxSpeed: 30 },
  print3D: (p) => job,
  render3D: (ui, p) => ui.show3D(job, p),
  render2D: (ui) => {
    ui.show(cutter.outline, { name: "roundedRect", stroke: "ink" });
    ui.show(brickPreview(cutter.cross, cutter.opts), { width: 0.05 });
  },
  info: (p) => printInfo(job, p),
};
`;

export const CXF_BRICKWORK_SCRIPT = `// CXF glyph "b" (QCAD font format) as a filled 2D shape and as a brickwork cross-section.
// PLC = closed bulge polyline (x, y, bulge per vertex, bulge = tan(turn / 4)). QCAD draws the outer
// loop CW and the hole CCW; brickwork fills by the nonzero winding rule, so the loops are used as written.
// The loops are placed with placeat, joined by pen-up travels (no connector).
const { cxfGlyph, scale, placeat } = await load("blocks");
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
  // v108: chain methods (.reverse(), .repeat()) and placeat(grid(...), cutter)
  "Examples/roundedRectCutter": ROUNDED_RECT_SCRIPT,
  "Examples/cxfBrickwork": CXF_BRICKWORK_SCRIPT,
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
  "load('spoke')        spokeMesh({ostart, oline, istart, iline, H, hl, n, m, rfo, rfi, sa, pitchO, pitchI, wo, wi}), SpokeMesh",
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
  "load('Examples/hotendPrimer')  another script's result, e.g. const { HotendPrimer } = await load('Examples/buildPlate')",
  "",
  "ui.show(b, {at, heading, stroke, width, fill, name})  2D page; call again to add",
  "ui.show3D(b, printer?)  3D tube of the same path",
  "ui.showGcode(source, printer?)  3D preview from G-code stream/File/text (width from E)",
  "ui.size(w, h)        Fit window in world units. omit to fit the path",
  "ui.clear()           clear the 2D page",
  "ui.shown()           blocks on the page",
  "ui.help(path?)       help for a site path, or this list",
  "ui.form(title, fields)  ask for values (dialog); ui.downloadGcode(name, block, p); ui.tube(block, p)",
].join("\n");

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
    const key = normPath(path);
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
        this.note("volume " + i.volume.toFixed(0) + " mm³" + (Number.isFinite(i.minutes) ? " · about " + i.minutes.toFixed(1) + " min" : ""));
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
