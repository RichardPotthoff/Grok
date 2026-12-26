/**
 * Built-in (site) libraries. Read-only. v107l: a script's only globals are load and print; everything else is
 * `const { seq, placeat } = await load("blocks")`. load() looks here first (site paths cannot be shadowed),
 * then Examples/..., then the user's / the device's scripts.
 *
 *   load("blocks")     path building blocks, connectors, placement, deg, Block, asPose
 *   load("spoke")      spokeMesh
 *   load("gcode")      printer, gcode, gcodeStats
 *   load("geom")       analytic ata / intersections
 *   load("brickwork")  cookieCutter, printInfo, brick preview, …
 *
 * On the ESP32 this module is preloaded: the bags below are built once at preload and frozen into flash with
 * everything else in it. They are never written to, so the same paths work unchanged in a board job.
 */

import { ataSigned, ataBest } from "./ata.js";
import {
  intersectCircleCircle,
  intersectCircleLine,
  intersectLineLine,
  intersect,
} from "./intersect.js";
import * as brickwork from "./brickwork.js";
import { Ah, Arc, Ata, atato, Block, Helix, Mirror, Orbit, Repeat, Reverse, Scale, Seq, Slice, Offset, Paint, asBlock, BulgePolyline, cxfGlyph } from "./blocks.js";
import { asPose, ataArcs, biarc, line } from "./connector.js";
import { ata } from "./ata.js";
import {
  SpokeMesh, ProfiledSpokeMesh, profiledSpokeMesh, ProfiledHelix, profiledHelix,
  smoothstep, lerp, rPoly, rD, rDoubleD, rFlute,
  spokeCountForSides, envelopeFromPath, splitClosedOutline, fourierProfile,
} from "./spoke-mesh.js";
import { SpiralDisk, SpiralAnnulus, spiralDisk, spiralAnnulus, computeCoolingSpeed } from "./spiral-disk.js";
import { arrange, place, plateCenter, stack, placeat, centroid, scaleToArea, centerOn } from "./place.js";
import { grid, hexGrid, ring } from "./blocks.js";
import { gcodeLines, gcodeStats as gcodeStatsOf, printerDefaults } from "./gcode.js";

/** path → value. Paths use the same slash form as user scripts. */
export const site = new Map();

function add(path, value, help = "") {
  site.set(path, value);
  if (help && typeof value === "function") value.help = help;
}

// geom/
add("geom/ataSigned", ataSigned,
  "ataSigned(from, to, r0, rt, r1) — arc-tangent-arc, senses from radius signs");
add("geom/ataBest", ataBest,
  "ataBest(from, to, r0, rt, r1) — each spec a number, 0, ±Infinity or a list of signed radii ([-3, 1]: right 3 or left 1; [2]: left 2 only); tries only those combinations, minimal total |Δθ|");
add("geom/intersectCC", intersectCircleCircle,
  "intersectCircleCircle(cx0,cy0,r0, cx1,cy1,r1, buf?) → hit count");
add("geom/intersectCL", intersectCircleLine,
  "intersectCircleLine(cx,cy,r, px,py,dx,dy, buf?) → hit count");
add("geom/intersectLL", intersectLineLine,
  "intersectLineLine(p0x,p0y,d0x,d0y, p1x,p1y,d1x,d1y, buf?) → hit count");
add("geom/intersect", intersect,
  "intersect(c0, c1, buf?) — dispatcher for circle/line/point");

/** Module bag for load("geom") */
site.set("geom", {
  ataSigned,
  ataBest,
  intersectCC: intersectCircleCircle,
  intersectCL: intersectCircleLine,
  intersectLL: intersectLineLine,
  intersect,
});

// brickwork/
add("brickwork/brickGenerator", brickwork.brickGenerator,
  "brickGenerator(outline, {hl, wmin, wmax, z0, z1}) — yields [x, z_top, width, layer, span, brick]");
add("brickwork/brickPreview", brickwork.brickPreview,
  "brickPreview(outline, opts) — outline plus brick rectangles, for show()");
add("brickwork/brickRects", brickwork.brickRects,
  "brickRects(bricks, {hl, fills, stroke, lineWidth}) — rectangle block for a brick stream");
add("brickwork/spansAt", brickwork.spansAt,
  "spansAt(outline, h) — solid spans [x0, x1] of the line y = h (leapfrog over enter/leave heaps)");
add("brickwork/walkArrange", brickwork.walkArrange,
  "walkArrange(block, start?) — absolute arc rows [x, y, θ, s, dθ], pen-up moves skipped");
add("brickwork/cutsY", brickwork.cutsY,
  "cutsY(x, y, θ, s, dθ, h, buf) — cuts of y = h with one arc, triples [s, Δθ, x]");
add("brickwork/extrusionOrder", brickwork.extrusionOrder,
  "extrusionOrder(n) — print order of n lines side by side");
add("brickwork/MinHeap", brickwork.MinHeap, "MinHeap — numbers in a Float64Array: push, pop, peek, clear, length");
add("brickwork/SpineBrickwork", brickwork.SpineBrickwork,
  "new SpineBrickwork(outline, crossSection, {hl, wmin, wmax, z0, z1, rampLen, overlap, wipe, transition, seam0, speed}) — printable beads of every brick, one lap each; ends at the outline start, z = z1");
add("brickwork/spineBrickwork", brickwork.spineBrickwork,
  "spineBrickwork(outline, crossSection, opts) — the spine block alone");
add("brickwork/spineWithBlade", brickwork.spineWithBlade,
  "spineWithBlade(outline, crossSection, {…spine opts, blade:{H, ew_bottom, ew_top, hl}}) — stack(spine, blade), with .spine and .helix");
add("brickwork/spine", brickwork.spine, "spine(outline, crossSection, opts) — the spine part (v98)");
add("brickwork/blade", brickwork.blade, "blade(outline, {H=10, ew_bottom=1.0, ew_top=0.5, hl}) — the helix part on the outline (v98)");
add("brickwork/spineCross", brickwork.spineCross, "spineCross({hs=5, wst=1.2, w=0.71}) — the spine cross-section (outline + void + beam, seq + placeat) (v106)");
add("brickwork/cookieCutter", brickwork.cookieCutter,
  "cookieCutter(outline, {area=2000 mm², hs, wst, w, hl, H, ew_bottom, ew_top}) — spine + blade, start = centroid: placeat([x, y, θ], cutter) (v106)");
add("brickwork/onePieceCross", brickwork.onePieceCross, "onePieceCross({hs=5, wst=1.2, w=0.71, H=10, wb0=1.0, wb=0.5}) — v109: one-piece cookie-cutter cross-section, spine + tapered blade");
add("brickwork/onePieceCutter", brickwork.onePieceCutter, "onePieceCutter(outline, {area, …}) — v109: one-piece cutter printed as regular brickwork layers");
add("brickwork/revolvedHelix", brickwork.revolvedHelix, "revolvedHelix(r, height, {hl=0.2, width=0.75, z0=0, speed}) — v109b: single-wall helix on a surface of revolution, r(z) and width(z) numbers or functions; shifted half circles");
add("brickwork/threadShell", brickwork.threadShell, "threadShell({pitch=3, starts=1, leftHand=false, rValley=8, rTip=10, valleyFlat=0.15, tipFlat=0.15, flankAngle=45, height=12, hl=0.2, width=0.75, z0=0, speed, p=1}) — v110: single-wall symmetric thread shell; half wave = flats + 2 biarcs, repeated and reversed");
add("brickwork/ThreadShell", brickwork.ThreadShell, "ThreadShell — class of threadShell (v110)");
add("brickwork/RevolvedHelix", brickwork.RevolvedHelix, "RevolvedHelix — class of revolvedHelix (v109b)");
add("brickwork/printInfo", brickwork.printInfo, "printInfo(block, printer) — {volume mm³, minutes, rate} without walking the rows (v98)");

/** Module bag for load("brickwork") */
site.set("brickwork", {
  brickGenerator: brickwork.brickGenerator,
  brickPreview: brickwork.brickPreview,
  brickRects: brickwork.brickRects,
  brickStats: brickwork.brickStats,
  spansAt: brickwork.spansAt,
  walkArrange: brickwork.walkArrange,
  cutsY: brickwork.cutsY,
  extrusionOrder: brickwork.extrusionOrder,
  MinHeap: brickwork.MinHeap,
  SpineBrickwork: brickwork.SpineBrickwork,
  spineBrickwork: brickwork.spineBrickwork,
  spineWithBlade: brickwork.spineWithBlade,
  spine: brickwork.spine,
  blade: brickwork.blade,
  printInfo: brickwork.printInfo,
  spineCross: brickwork.spineCross,
  onePieceCross: brickwork.onePieceCross,
  onePieceCutter: brickwork.onePieceCutter,
  revolvedHelix: brickwork.revolvedHelix,
  threadShell: brickwork.threadShell,
  ThreadShell: brickwork.ThreadShell,
  RevolvedHelix: brickwork.RevolvedHelix,
  cookieCutter: brickwork.cookieCutter,
});

// v107l: load("blocks") — the former script globals (DrawingRepl.api() up to v107k)
function seg(s, dtheta, fields) { return new Arc(s, dtheta, fields || undefined); }
function turn(dtheta) { return new Arc(0, dtheta); }
function ah(w, l) { return new Ah(w, l); }
function seq(...items) { return new Seq(items.flat()); }
function repeat(b, n) { return new Repeat(b, n); }
function circle(b) {
  const bound = asBlock(b).bound();
  return { cx: bound.cx, cy: bound.cy, r: bound.r, path: new Arc(2 * Math.PI * bound.r, 2 * Math.PI), at: [bound.cx, bound.cy - bound.r] };
}
site.set("blocks", {
  seg, turn, ah, seq, cat: seq, repeat, loop: repeat,
  scale: (b, k) => new Scale(b, k),
  offset: (b, d) => new Offset(b, d),
  helix: (outline, opts) => new Helix(outline, opts),
  paint: (b, style) => new Paint(b, style),
  slice: (b, from, to) => new Slice(b, from, to),
  reverse: (b) => new Reverse(b),
  mirror: (b, axisDeg) => new Mirror(b, axisDeg ?? 0),
  orbit: (b, n, d) => new Orbit(b, n, d),
  circle,
  nearest: (b, x, y) => asBlock(b).nearest(Number(x) || 0, Number(y) || 0),
  line, biarc, ata, ataArcs, asPose, asBlock, Ata, atato, // v108o
  placeat, grid, hexGrid, ring, place, arrange, stack, centroid, scaleToArea, centerOn, plateCenter,
  deg: Math.PI / 180,
  Block,
  BulgePolyline, cxfGlyph, // v108c
});

/** load("spoke") */
site.set("spoke", {
  spokeMesh: (opts) => new SpokeMesh(opts),
  SpokeMesh,
  profiledSpokeMesh,
  ProfiledSpokeMesh,
  profiledHelix,
  ProfiledHelix,
  spokeCountForSides,
  envelopeFromPath,
  splitClosedOutline,
  fourierProfile,
  SpiralDisk,
  SpiralAnnulus,
  spiralDisk,
  spiralAnnulus,
  computeCoolingSpeed,
  smoothstep,
  lerp,
  rPoly,
  rD,
  rDoubleD,
  rFlute,
});

/** load("gcode"): G-code of a block without the UI (the Editor's Download / Send job use print3D instead) */
site.set("gcode", {
  printer: (over) => printerDefaults(over),
  gcode: (block, p) => gcodeLines(asBlock(block), p),
  gcodeStats: (block, p) => gcodeStatsOf(asBlock(block), p),
});

export function siteHas(key) {
  return site.has(key);
}

export function siteGet(key) {
  return site.get(key);
}

export function siteList() {
  return [...site.keys()].sort();
}
