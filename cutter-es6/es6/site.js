/**
 * Built-in (site) modules. Read-only.
 * load() checks the user store first, then this map.
 * A user script with the same path shadows the site version.
 */

import { ataSigned, ataBest } from "./ata.js";
import {
  intersectCircleCircle,
  intersectCircleLine,
  intersectLineLine,
  intersect,
} from "./intersect.js";
import * as brickwork from "./brickwork.js";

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
  cookieCutter: brickwork.cookieCutter,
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
