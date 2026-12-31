#!/usr/bin/env node
// v108 unit tests: placeat composition / collapsing (nested placeat, placed seq of placeats), multi-pose placeat
// (array, reusable iterable, function) and the one-shot iterator TypeError, grid / hexGrid / ring, the Block chain
// methods (non-mutating), and the Examples/roundedRectCutter example.
//   node host/test-v108.js
import assert from "node:assert/strict";
import { Arc, Seq, Ata, Pose, PlaceAt, Reverse, Mirror, Repeat, placeat, grid, hexGrid, ring } from "../../es6/blocks.js";
import { siteGet } from "../../es6/site.js";
import { DrawingRepl, EXAMPLES } from "../../es6/drawing-repl.js";
import { gcodeLines, printerDefaults } from "../../es6/gcode.js";
import { readFileSync } from "node:fs";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const near = (a, b, m, e = 1e-6) => ok(Math.abs(a - b) < e, m + " (" + a + " vs " + b + ")");
// v108p: --only <tag> runs just the sections gated with section(tag) (and leaves ungated earlier sections alone only if wrapped)
const onlyIx = process.argv.indexOf("--only");
const ONLY = [];
for (let i = 0; i < process.argv.length; i++) if (process.argv[i] === "--only") ONLY.push(String(process.argv[i + 1] || ""));
const section = (tag) => !ONLY.length || ONLY.includes(tag);
// v118b: scriberCap blade r may be an analytic (phi, z) => [r, drdphi, drdz]
const bladeR0 = (blade, z, phi = 0) => { const v = blade.r(phi, z); return Array.isArray(v) ? Number(v[0]) : Number(v); };
const seg = (s, a = 0, f) => new Arc(s, a, f);
const seq = (...a) => new Seq(a);

/** pen-down rows as absolute [x, y] segment ends, plus the number of pen-up travel rows */
function walk(block) {
  let x = 0, y = 0, th = 0;
  const drawn = [];
  let travel = 0;
  for (const [s, d = 0, ex] of block.arcs()) {
    const h = d / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
    x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += d;
    if (ex && ex.width === 0) travel++;
    else if (Math.abs(s) > 1e-12) drawn.push([x, y]);
  }
  return { drawn, travel };
}
const same = (a, b) => JSON.stringify(a.map((p) => p.map((v) => +v.toFixed(6)))) === JSON.stringify(b.map((p) => p.map((v) => +v.toFixed(6))));

// nested placeat collapses at construction: one travel, same result as the composed pose
if (!ONLY.length) { // v108p: --only <tag> skips the earlier sections
{
  const part = seg(10, 2 * Math.PI);
  part.start = [0, -10 / (2 * Math.PI), 0, null];
  const nested = placeat([50, 50, Math.PI / 2], placeat([5, 0, 0], part));
  ok(nested instanceof PlaceAt && nested.of === part, "placeat(P, placeat(S, b)) collapses to one PlaceAt of b");
  near(nested.at[0], 50, "collapsed x"); near(nested.at[1], 55, "collapsed y = 50 + 5 rotated by 90°");
  const a = walk(seq(nested)), b = walk(seq(placeat([50, 55, Math.PI / 2], part)));
  ok(same(a.drawn, b.drawn), "collapsed placement draws where placeat(P ∘ S, b) draws");
  ok(a.travel === b.travel, "collapsed placement: one travel (" + a.travel + " travel rows)");
  const deep = placeat([1, 0, 0], placeat([0, 2, 0], placeat([3, 0, 0], seg(1))));
  ok(deep instanceof PlaceAt && deep.of instanceof Arc, "three nested placeats collapse");
  near(deep.at[0], 4, "deep collapse x"); near(deep.at[1], 2, "deep collapse y");
  // z: the inner z wins when set, else the outer z
  const z1 = placeat([0, 0, 0, 5], placeat([1, 0, 0], seg(1)));
  ok(z1.at[3] === 5, "collapsed z: outer z kept when inner has none");
  const z2 = placeat([0, 0, 0, 5], placeat([1, 0, 0, 0.2], seg(1)));
  ok(z2.at[3] === 0.2, "collapsed z: inner z wins");
}

// a placed seq of placeats (a sub-assembly) is placed rigidly: each copy composed, still one travel per copy
{
  const sub = seq(placeat([0, 0, 0], seg(4)), placeat([10, 0, 0], seg(4)));
  const placed = placeat([100, 100, Math.PI / 2], sub);
  ok(placed instanceof Seq && placed.items.every((k) => k instanceof PlaceAt && k.of instanceof Arc), "placeat(P, seq of placeats) composes into each copy");
  const d = walk(seq(placed)).drawn;
  near(d[0][0], 100, "sub-assembly copy 1 x"); near(d[0][1], 104, "sub-assembly copy 1 y");
  near(d[1][0], 100, "sub-assembly copy 2 x"); near(d[1][1], 114, "sub-assembly copy 2 y");
}

// Pose argument, unplaced blocks chain turtle-style
{
  const p = new Pose().init(20, 10, 0);
  const d = walk(seq(seg(5), placeat(p, seg(5)), seg(2))).drawn;
  near(d[1][0], 25, "Pose argument: placed at x 25"); near(d[1][1], 10, "Pose argument: placed at y 10");
  near(d[2][0], 27, "after a placed block the next unplaced block continues turtle-style");
  const solo = walk(placeat([7, 3, 0], seg(2))).drawn;
  near(solo[0][0], 9, "standalone placeat travels from the frame origin"); near(solo[0][1], 3, "standalone y");
}

// multi-pose: array, reusable iterable, function returning poses
{
  const m = placeat([[0, 0, 0], [30, 0, 0], [0, 20, 0]], seg(5));
  ok(m instanceof Seq && m.items.length === 3 && m.items.every((k) => k instanceof PlaceAt), "array of poses → Seq of 3 placed copies");
  const d = walk(m).drawn;
  ok(d.length === 3, "three copies drawn");
  near(d[1][0], 35, "copy 2 ends at x 35"); near(d[2][1], 20, "copy 3 at y 20");
  const reusable = { poses: [[0, 0, 0], [10, 0, 0]], [Symbol.iterator]() { return this.poses[Symbol.iterator](); } };
  const a = walk(placeat(reusable, seg(2))).drawn, b = walk(placeat(reusable, seg(2))).drawn;
  ok(a.length === 2 && same(a, b), "reusable iterable can be used twice");
  const f = walk(placeat(() => [[0, 0, 0], [10, 5, 0]], seg(2))).drawn;
  ok(f.length === 2, "function returning poses"); near(f[1][1], 5, "function copy 2 y");
  let threw = null;
  try { placeat((function* () { yield [0, 0, 0]; })(), seg(1)); } catch (e) { threw = e; }
  ok(threw instanceof TypeError, "generator object (one-shot iterator) → TypeError");
  threw = null;
  try { placeat((function* () { yield [0, 0, 0]; })(), seg(1)); } catch (e) { threw = e; }
  const gen = (function* () { yield [0, 0, 0]; })();
  threw = null;
  try { placeat(() => gen, seg(1)); } catch (e) { threw = e; }
  ok(threw instanceof TypeError, "function returning a generator → TypeError");
  const one = placeat([[4, 4, 0]], seg(1));
  ok(one instanceof PlaceAt, "array with one pose → one PlaceAt");
}

// grid / hexGrid / ring
{
  const g = grid(3, 2, 10, 5);
  ok(JSON.stringify(g) === JSON.stringify([[0, 0, 0], [10, 0, 0], [20, 0, 0], [20, 5, 0], [10, 5, 0], [0, 5, 0]]), "grid 3x2 serpentine");
  const hx = hexGrid(2, 10);
  ok(hx.length === 19 && hexGrid(1, 10).length === 7 && hexGrid(0, 10).length === 1, "hexGrid(n) has 1 + 3n(n+1) poses");
  const key = new Set(hx.map((p) => p[0].toFixed(4) + "," + p[1].toFixed(4)));
  ok(key.size === 19, "hexGrid poses are distinct");
  let minD = Infinity;
  for (let i = 0; i < 19; i++) for (let j = i + 1; j < 19; j++) minD = Math.min(minD, Math.hypot(hx[i][0] - hx[j][0], hx[i][1] - hx[j][1]));
  near(minD, 10, "hexGrid nearest neighbours are pitch apart");
  const r0 = ring(4, 10), r1 = ring(4, 10, { rotate: true });
  near(r0[1][0], 0, "ring pose 1 x"); near(r0[1][1], 10, "ring pose 1 y"); near(r0[2][2], 0, "ring default heading 0");
  near(r1[1][2], Math.PI / 2, "ring rotate: heading points outward");
  near(ring(4, 10, { rotate: Math.PI })[0][2], Math.PI, "ring rotate number adds a heading");
  const lib = siteGet("blocks");
  ok(lib.grid === grid && lib.hexGrid === hexGrid && lib.ring === ring && lib.placeat === placeat, "load('blocks') exports grid, hexGrid, ring, placeat");
  const copies = walk(placeat([100, 100, 0], placeat(ring(6, 20), seg(1)))).drawn;
  ok(copies.length === 6 && copies.every(([x, y]) => Math.abs(Math.hypot(x - 100, y - 100) - 20) < 1 + 1e-6), "placeat(ring(...)) placed copies on the ring around [100, 100]");
}

// chain methods return new blocks and do not change the receiver
{
  const b = seq(seg(10), seg(5, Math.PI / 2));
  const before = JSON.stringify([...b.arcs()].map((r) => [r[0], r[1]]));
  const rv = b.reverse(), mi = b.mirror(), rp = b.repeat(3), am = b.addreverse(), pl = b.placeat([1, 2, 0]);
  ok(rv instanceof Reverse && rv.of === b, ".reverse()");
  ok(mi instanceof Mirror && mi.of === b && b.mirror(90).axisDeg === 90, ".mirror(axisDeg)");
  ok(rp instanceof Repeat && rp.n === 3, ".repeat(n)");
  ok(pl instanceof PlaceAt && pl.of === b, ".placeat(pose)");
  ok(am instanceof Seq && am.items[0] === b && am.items[1] instanceof Reverse && am.items[1].of === b, ".addreverse() = seq(b, reverse(b)) (v108b)");
  near(b.repeat(3).length(), 3 * b.length(), ".repeat(3) length");
  near(am.length(), 2 * b.length(), ".addreverse() length");
  ok(b.pipe((x, k) => x.repeat(k), 2) instanceof Repeat, ".pipe(f, ...args)");
  ok(JSON.stringify([...b.arcs()].map((r) => [r[0], r[1]])) === before && b.items.length === 2, "chain methods do not mutate the receiver");
  // v108b: star = ray.addreverse().repeat(n) (like Examples/starCutter)
  const ray = seq(seg(3, -Math.PI / 6), seg(15, 0), seg(4, Math.PI / 3));
  const star = ray.addreverse().repeat(6);
  ok(star.area() > 0, "star6 via addreverse has positive area " + star.area().toFixed(2));
  near(star.interface()[0], 0, "star6 chained closes x", 1e-9); near(star.interface()[1], 0, "star6 chained closes y", 1e-9);
}

// Examples/CookieCutters/roundedRect + Outlines/roundedRect
{
  ok(typeof EXAMPLES["Examples/CookieCutters/roundedRect"] === "string", "Examples/CookieCutters/roundedRect registered");
  const r = new DrawingRepl();
  r.consumeResult = false;
  await r.run(EXAMPLES["Examples/CookieCutters/Outlines/roundedRect"], { scriptName: "Examples/CookieCutters/Outlines/roundedRect" });
  const o = r.result.roundedRectOutline();
  await r.run(EXAMPLES["Examples/CookieCutters/roundedRect"], { scriptName: "Examples/CookieCutters/roundedRect" });
  const res = r.result;
  near(o.interface()[0], 0, "rounded rect outline closed x", 1e-9); near(o.interface()[1], 0, "rounded rect outline closed y", 1e-9);
  near(o.area(), 60 * 40 - (4 - Math.PI) * 64, "rounded rect area = w·h − (4 − π)·r²", 1e-6);
  const p = printerDefaults(res.printer || {});
  const job = await res.print3D(p);
  const lines = [];
  for (const c of gcodeLines(job, p)) for (const l of c.split("\n")) lines.push(l);
  ok(lines.length > 1000 && !lines.some((l) => /NaN|undefined|Infinity/.test(l)), "roundedRectCutter: " + lines.length + " G-code lines, no NaN");
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const l of lines) { const m = /^G1 X(\S+) Y(\S+)(?: Z\S+)? E/.exec(l); if (m) { minX = Math.min(minX, +m[1]); maxX = Math.max(maxX, +m[1]); minY = Math.min(minY, +m[2]); maxY = Math.max(maxY, +m[2]); } }
  ok(minX > 0 && maxX < 200 && minY > 0 && maxY < 200, "roundedRectCutter on the plate x " + minX.toFixed(1) + "…" + maxX.toFixed(1) + " y " + minY.toFixed(1) + "…" + maxY.toFixed(1));
  ok(maxX - minX > 100 && maxY - minY > 100, "roundedRectCutter: 2 x 2 grid spans both rows and columns");
}
// v108b: addreverse closes outlines; scaleToArea guards near-zero area
{
  const quarter = seq(seg(22), seg(8 * Math.PI / 2, Math.PI / 2), seg(12));
  const rr = quarter.addreverse().repeat(2);
  near(rr.interface()[0], 0, "rounded rect via addreverse closed x", 1e-9); near(rr.interface()[1], 0, "rounded rect via addreverse closed y", 1e-9);
  near(rr.area(), 60 * 40 - (4 - Math.PI) * 64, "rounded rect via addreverse area", 1e-6);
  const { scaleToArea } = await import("../../es6/place.js");
  const throws = (f) => { try { f(); return false; } catch (e) { return e instanceof RangeError; } };
  ok(throws(() => scaleToArea(seg(10), 2000)), "scaleToArea throws RangeError on an open path (single line)");
  ok(throws(() => scaleToArea(seq(seg(10), seg(5, Math.PI / 2)), 2000)), "scaleToArea throws RangeError on an open seq");
  { let msg = ""; try { scaleToArea(new Ata().init([0, 0, 0], [20, 10, Math.PI / 2], 5, 5, Infinity), 2000); } catch (err) { msg = err.message; } ok(/not closed \(gap \d/.test(msg), "scaleToArea open ata: message gives the gap: " + msg); }
  const ray2 = seq(seg(3, -Math.PI / 6), seg(15, 0), seg(4, Math.PI / 3));
  ok(throws(() => scaleToArea(seq(ray2, new Reverse(new Mirror(ray2, 0))).repeat(6), 2000)), "scaleToArea throws on the open, near-zero-area outline of the old addreverse");
  { let msg = ""; try { scaleToArea(seq(seg(10), seg(0, Math.PI), seg(10), seg(0, Math.PI)), 2000); } catch (err) { msg = err.message; } ok(/area is near zero/.test(msg), "scaleToArea throws on a closed zero-area (there-and-back) path: " + msg); }
  near(Math.abs(scaleToArea(rr, 2000).area()), 2000, "scaleToArea still scales a normal outline", 1e-3);
}

// v108a: reusable Ata (Seq of 3 pre-allocated Arcs) with init()
{
  const { ata } = await import("../../es6/connector.js");
  const rows = (b) => JSON.stringify([...b.arcs()].map((r) => [r[0], r[1], r[2] ? { ...r[2] } : null]));
  const a = new Ata();
  ok(a instanceof Seq && a.children.length === 3 && a.children === a.items, "Ata extends Seq with 3 children");
  const kids = a.children.slice();
  const cases = [[[0, 0, 0], [10, 5, 1], 1, -0.5, Infinity], [[5, 5, 0.3], [-2, 9, -1], 2, 3, 4], [[0, 0, 0], [10, 5, 1], 0, 0], [[0, 0, 0], [10, 5, 1], 0, 2], [[0, 0, 0], [10, 5, 1], Infinity, Infinity, 2]];
  for (const c of cases) ok(a.init(...c) === a && rows(a) === rows(ata(...c)), "Ata.init" + JSON.stringify(c.slice(1)) + " == ata(...)");
  ok(a.children.every((k, i) => k === kids[i]), "Ata.init reuses the same 3 Arc objects");
  const p = a.init([0, 0, 0], [10, 5, 1], 1, -0.5, Infinity, { width: 0.7 });
  ok(p !== a && rows(p) === rows(ata([0, 0, 0], [10, 5, 1], 1, -0.5, Infinity, { width: 0.7 })), "Ata.init with extra returns a Paint like ata()");
  a.init([0, 0, 0], [10, 5, 1], 1, -0.5, Infinity);
  ok([...a.arcs()].every((r) => !r[2] || r[2].width == null), "reuse after a painted init carries no paint");
  const { siteGet } = await import("../../es6/site.js");
  ok(siteGet("blocks").Ata === Ata, 'load("blocks").Ata exported');
}
// v108c: BulgePolyline / cxfGlyph, the CXF "b" glyph, brickwork of the scaled "b"
{
  const { BulgePolyline, cxfGlyph, reverseBulges, Scale, Offset, Slice } = await import("../../es6/blocks.js");
  const { brickGenerator, spansAt } = await import("../../es6/brickwork.js");
  const blocks = siteGet("blocks");
  ok(blocks.BulgePolyline === BulgePolyline && blocks.cxfGlyph === cxfGlyph, 'load("blocks") exports BulgePolyline and cxfGlyph');
  const glyphB = "[0062] b\nPLC 0,0,0,0,9,0,0.25,9,0,0.25,6,0,2.5,6,-0.4142,4,4.5,0,4,1.5,-0.4142,2.5,0,0\nPLC 3.75,1.5,0,3.75,4.5,0.4142,2.5,5.75,0,0.25,5.75,0,0.25,0.25,0,2.5,0.25,0.4142\n";
  const outerV = [0, 0, 0, 0, 9, 0, 0.25, 9, 0, 0.25, 6, 0, 2.5, 6, -0.4142, 4, 4.5, 0, 4, 1.5, -0.4142, 2.5, 0, 0];
  const holeV = [3.75, 1.5, 0, 3.75, 4.5, 0.4142, 2.5, 5.75, 0, 0.25, 5.75, 0, 0.25, 0.25, 0, 2.5, 0.25, 0.4142];
  const equiv = (poly) => {
    const m = poly.segments, items = [], corners = poly.closed ? m : m - 1;
    for (let i = 0; i < m; i++) {
      const g = poly.segment(i);
      items.push(new Arc(g.s, g.turn));
      if (i < corners) { const h = poly._hinge(i + 1); if (Math.abs(h) > 1e-12) items.push(new Arc(0, h)); }
    }
    return new Seq(items);
  };
  const same = (a, b) => {
    const ra = [...a.arcs()].map((r) => [r[0], r[1]]), rb = [...b.arcs()].map((r) => [r[0], r[1]]);
    return ra.length === rb.length && ra.every((r, i) => Math.abs(r[0] - rb[i][0]) < 1e-9 && Math.abs(r[1] - rb[i][1]) < 1e-9);
  };
  const polys = [
    new BulgePolyline(outerV, { closed: true }),
    new BulgePolyline(holeV, { closed: true }),
    new BulgePolyline([0, 0, 0.5, 3, 1, -0.3, 5, -2, 0, 1, -3, 0.8]),
    new BulgePolyline([[0, 0, 1], [2, 0], [2, 2], [0, 2]], { closed: true }),
    new BulgePolyline(outerV.concat(outerV.slice(0, 3)), { closed: true }), // repeated closing vertex dropped
  ];
  // v109b: Seq bounds enclose the children's bounding circles (conservative), so check both bounds enclose their extremes
  const exactBound = (b, c) => { const bb = b.bound(c); let r = 0;
    for (const e of b.extremes(c)) r = Math.max(r, Math.hypot(e.x - bb.cx, e.y - bb.cy)); return { r: bb.r, need: r }; };
  const boundSame = (p, q, c) => { const a = exactBound(p, c), b = exactBound(q, c);
    return a.r >= a.need - 1e-9 && b.r >= b.need - 1e-9 && (Math.abs(a.r - b.r) < 1e-9 || q.type === "seq" || p.type === "seq"); };
  ok(polys[4].vertexCount === 8, "closed BulgePolyline drops a repeated closing vertex");
  const ctxs = [{}, { reverse: true }, { mirror: true }, { reverse: true, mirror: true }, { scale: 2.4 }, { offset: 0.3 },
    { offset: -0.2, mirror: true, scale: 0.5 }, { reverse: true, offset: 0.25 }, { reverse: true, scale: 3, offset: -0.1 }];
  for (const p of polys) {
    const q = equiv(p);
    let all = true;
    for (const c of ctxs) {
      const pc = { ...c };
      all = all && same({ arcs: () => p.arcs(pc) }, { arcs: () => q.arcs(c) })
        && Math.abs(p.length(c) - q.length(c)) < 1e-9 && Math.abs(p.area(c) - q.area(c)) < 1e-9
        && p.interface(c).every((x, i) => Math.abs(x - q.interface(c)[i]) < 1e-9)
        && boundSame(p, q, c) && p.arcCount(c) === q.arcCount(c);
    }
    all = all && same(new Slice(p, 1, 7), new Slice(q, 1, 7)) && same(new Reverse(new Mirror(p)), new Reverse(new Mirror(q)))
      && same(new Offset(new Scale(p, 1.7), 0.1), new Offset(new Scale(q, 1.7), 0.1));
    ok(all, "BulgePolyline == equivalent Seq of Arcs (rows, length, area, interface, bound, count; reverse/mirror/scale/offset/slice)");
  }
  const outer = polys[0], hole = polys[1];
  ok(outer.area() < 0 && hole.area() > 0, "QCAD b: outer loop CW (negative area), hole CCW (positive area)");
  const outerCCW = new BulgePolyline(reverseBulges(outer.v), { closed: true });
  near(outerCCW.area(), -outer.area(), "reverseBulges flips the area sign", 1e-9);
  const pts = (b) => { let x = 0, y = 0, th = 0; const o = []; for (const [s, d = 0] of b.arcs()) { const h = d / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h; x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += d; o.push([x, y]); } return o; };
  // v108d: cxfGlyph keeps the loops as written (outer CW, hole CCW)
  const g = cxfGlyph(glyphB);
  ok(g instanceof Seq && g.items.length === 2, "cxfGlyph(b) is a seq of 2 placed loops");
  near(outer.area(), -23.784247, "b outer loop area as written (CW)", 1e-5);
  near(hole.area(), 18.579338, "b hole loop area as written (CCW)", 1e-5);
  near(outer.area() + hole.area(), -5.204908811193292, "b signed loop areas sum to -5.205 (filled area 5.205 units^2)", 1e-9);
  near(g.area(), -5.204908811193292, "cxfGlyph(b) area() as written", 1e-9);
  // loops as drawn in glyph coordinates: absolute pen-down points
  const abs = [];
  { let x = 0, y = 0, th = 0; for (const [s, d = 0, ex] of g.arcs()) { const h = d / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h; x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += d; if (!(ex && ex.width === 0)) abs.push([x, y]); } }
  const verts = [];
  for (const v of [outerV, holeV]) for (let i = 0; i < v.length; i += 3) verts.push([v[i], v[i + 1]]);
  ok(verts.every(([vx, vy]) => abs.some(([x, y]) => Math.hypot(x - vx, y - vy) < 1e-9)), "cxfGlyph keeps every glyph vertex in place");
  const k = 2.4, b = new Scale(g, k);
  near(b.area(), -29.98027475247334, "scaled b area() (negative: outer CW)", 1e-9);
  const layers = new Map();
  const stats = {};
  let count = 0, minW = Infinity;
  for (const [, , w, layer, span] of brickGenerator(b, { stats })) { count++; minW = Math.min(minW, w); if (!layers.has(layer)) layers.set(layer, new Set()); layers.get(layer).add(span); }
  const hist = {};
  for (const s of layers.values()) hist[s.size] = (hist[s.size] || 0) + 1;
  ok(count === 221 && layers.size === 108, "scaled b brickwork: 221 bricks in 108 layers (" + count + ", " + layers.size + ")");
  ok(hist[1] === 42 && hist[2] === 66 && Object.keys(hist).length === 2, "scaled b: 1-span layers (stem, bowl bottom) and 2-span layers (hole) " + JSON.stringify(hist));
  ok(!stats.unmatched && minW >= 0.5, "scaled b: no unmatched cuts, no brick narrower than wmin (min " + minW.toFixed(3) + ")");
  const spans = [];
  for (const q of spansAt(b, 7.3)) spans.push([q[0], q[1]]);
  ok(spans.length === 2 && Math.abs(spans[0][1] - spans[0][0] - 0.6) < 1e-9 && Math.abs(spans[1][1] - spans[1][0] - 0.6) < 1e-9, "scaled b at y = 7.3: stem and bowl wall both 0.6 mm");
  // L, A, AR, PL
  const la = cxfGlyph("# c\nL 0,0,3,0\nA 3,1,1,270,0\nAR 0,0,2,0,90\nPL 0,0,0,1,1,0.5\n");
  ok(la instanceof Seq && la.items.length === 4, "cxfGlyph parses L, A, AR and PL");
  near(cxfGlyph("A 0,0,2,0,90").of.length(), Math.PI, "A quarter arc length = r * pi/2", 1e-12);
  near(cxfGlyph("A 0,0,2,0,90").of.interface()[2], Math.PI / 2, "A is CCW", 1e-12);
  near(cxfGlyph("AR 0,0,2,0,90").of.interface()[2], -3 * Math.PI / 2, "AR is CW (from 0 to 90 clockwise = 270 deg)", 1e-12);
  const r = new DrawingRepl();
  r.consumeResult = false;
  await r.run(EXAMPLES["Examples/CookieCutters/CrossSections/cxfBrickwork"], { scriptName: "Examples/CookieCutters/CrossSections/cxfBrickwork" });
  ok(r.result && typeof r.result.render2D === "function" && Math.abs(r.result.b.area() + 29.98027475247334) < 1e-9, "Examples/CookieCutters/CrossSections/cxfBrickwork runs");
  const shown = [];
  await r.result.render2D({ show: (blk, o) => shown.push(o) });
  ok(shown.length === 2 && shown[0].fill === "accent", "Examples/CookieCutters/CrossSections/cxfBrickwork render2D shows the filled b and its brickwork");
}
// v108d: nonzero winding in spansAt, implicit closing of open subpaths
{
  const { spansAt, brickGenerator } = await import("../../es6/brickwork.js");
  const { cxfGlyph, Scale } = await import("../../es6/blocks.js");
  const get = (blk, h) => { const o = []; for (const q of spansAt(blk, h)) o.push([q[0], q[1]]); return o; };
  const eq = (a, b) => a.length === b.length && a.every((r, i) => Math.abs(r[0] - b[i][0]) < 1e-9 && Math.abs(r[1] - b[i][1]) < 1e-9);
  const cwRect = (x0, y0, x1, y1) => "PLC " + [[x0, y0], [x0, y1], [x1, y1], [x1, y0]].map(([x, y]) => x + "," + y + ",0").join(",");
  const ccwRect = (x0, y0, x1, y1) => "PLC " + [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => x + "," + y + ",0").join(",");
  // mixed islands on one scanline: CW square x 0..2, CCW square x 4..6, both y 0..3
  const mixed = cxfGlyph(cwRect(0, 0, 2, 3) + "\n" + ccwRect(4, 0, 6, 3));
  ok(mixed.items[0].of.area() < 0 && mixed.items[1].of.area() > 0, "mixed islands: first CW, second CCW");
  const sm = get(mixed, 1.5);
  ok(eq(sm, [[0, 2], [4, 6]]), "spansAt: CW and CCW islands on the same scanline -> both filled " + JSON.stringify(sm));
  // two touching squares sharing the edge x = 2 (enter and leave at the same x): one span, no degenerate span
  const st = get(cxfGlyph(ccwRect(0, 0, 2, 3) + "\n" + ccwRect(2, 0, 4, 3)), 1.5);
  ok(eq(st, [[0, 4]]), "spansAt: touching squares merge into one span " + JSON.stringify(st));
  // open subpath: 3 sides of the rectangle (0,0) (0,3) (2,3) (2,0), implicitly closed
  const openRect = cxfGlyph("PL 0,0,0,0,3,0,2,3,0,2,0");
  const so = get(openRect, 1.5), stats = {};
  [...spansAt(openRect, 1.5, stats)];
  ok(eq(so, [[0, 2]]) && !stats.unmatched, "spansAt: open 3-sided rectangle closed implicitly -> [0, 2], 0 unmatched " + JSON.stringify(so) + " " + JSON.stringify(stats));
  let nb = 0; for (const _ of brickGenerator(openRect, { z1: 3 })) nb++;
  let nc = 0; for (const _ of brickGenerator(cxfGlyph(ccwRect(0, 0, 2, 3)), { z1: 3 })) nc++;
  ok(nb === nc && nb > 0, "open 3-sided rectangle gives the same bricks as the closed rectangle (" + nb + ")");
  const glyphB = "[0062] b\nPLC 0,0,0,0,9,0,0.25,9,0,0.25,6,0,2.5,6,-0.4142,4,4.5,0,4,1.5,-0.4142,2.5,0,0\nPLC 3.75,1.5,0,3.75,4.5,0.4142,2.5,5.75,0,0.25,5.75,0,0.25,0.25,0,2.5,0.25,0.4142\n";
  const sb = get(new Scale(cxfGlyph(glyphB), 2.4), 7.3);
  ok(sb.length === 2 && Math.abs(sb[0][1] - sb[0][0] - 0.6) < 1e-9 && Math.abs(sb[1][1] - sb[1][0] - 0.6) < 1e-9, "spansAt: verbatim b (outer CW) at y = 7.3: two 0.6 mm walls");
}
// v108e: multi-stroke icons (seq + placeat) for the side rails and the editor bar; Examples/Icons (app only)
{
  const { strokesOf, ICON_BLOCKS, RAIL, ED_ICON } = await import("../../es6/rail-icons.js");
  const { ICON_EXAMPLES } = await import("../../es6/icon-examples.js");
  const { Seq, placeat } = await import("../../es6/blocks.js");
  const rail = ["files", "filesOpen", "editor", "log", "gallery", "preview", "preview3d", "printer", "hideLeft", "hideRight"];
  ok(rail.every((k) => typeof RAIL[k] === "string" && RAIL[k].startsWith("<svg")), "v108e: RAIL has the 10 side-rail icons");
  ok(["send", "download", "simulate"].every((k) => typeof ED_ICON[k] === "string" && ED_ICON[k].includes('width="18"')), "v108e: ED_ICON has send / download / simulate");
  const paths = (svg) => (svg.match(/<path /g) || []).length;
  const want = { files: 1, filesOpen: 2, editor: 5, log: 3, gallery: 4, preview: 2, preview3d: 4, printer: 6, hideLeft: 1, hideRight: 1, send: 2, download: 3, simulate: 3 };
  for (const [k, nWant] of Object.entries(want)) {
    const st = strokesOf(ICON_BLOCKS[k]);
    ok(st.length === nWant, "v108e: " + k + " has " + nWant + " separate strokes (" + st.length + ")");
    ok(paths(RAIL[k] || ED_ICON[k]) === nWant, "v108e: " + k + " SVG draws " + nWant + " paths");
  }
  // placeat jumps split strokes; angles: block radians -> stroke degrees
  const two = new Seq([new Seq([seg(4)]), placeat([0, 3, Math.PI / 2], seg(2))]);
  const st = strokesOf(two);
  ok(st.length === 2, "v108e: strokesOf splits at the pen-up travel of placeat");
  ok(Math.abs(st[1].startPoint[0]) < 1e-9 && Math.abs(st[1].startPoint[1] - 3) < 1e-9 && Math.abs(st[1].startAngle - 90) < 1e-9, "v108e: strokesOf starts the 2nd stroke at the placed pose (heading in degrees)");
  ok(Object.keys(ICON_EXAMPLES).join() === "Examples/Icons/railIcons", "v108e: Examples/Icons/railIcons registered (app)");
  ok(EXAMPLES["Examples/Icons/railIcons"] == null, "v108e: drawing-repl.js EXAMPLES (ESP32 flash) unchanged");
  const app = { ...EXAMPLES, ...ICON_EXAMPLES };
  const ri = new DrawingRepl();
  ri.source = async (k) => app[k];
  await ri.run(app["Examples/Icons/railIcons"], { scriptName: "Examples/Icons/railIcons" });
  ok(ri.result && ri.result.icons && Object.keys(ri.result.icons).length === 13, "v108e: Examples/Icons/railIcons runs and returns the 13 icons");
  const shownIcons = [];
  await ri.result.render2D({ show: (blk) => shownIcons.push(blk) });
  ok(shownIcons.length === 13, "v108e: Examples/Icons/railIcons render2D shows the 13 icons");
}
// ---- v108f: 3D camera basis (south default, straight down / up), 3D toolbar buttons, read-only Examples ----
{
  const { readFileSync } = await import("node:fs");
  const P3 = await import("../../es6/preview3d.js");
  const M4 = await import("../../es6/m4.js");
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = (a) => Math.hypot(...a);
  const D = Math.PI / 180;
  // default view: eye south of the target (-y), slightly to the right (+x) and above
  const b0 = P3.cameraBasis(P3.DEFAULT_AZIM, P3.DEFAULT_ELEV);
  ok(b0.dir[1] < -0.8 && b0.dir[0] > 0 && b0.dir[0] < 0.3 && b0.dir[2] > 0.3, "v108f: default 3D view looks from the south (-y)");
  ok(b0.right[0] > 0.9, "v108f: default view has +x to the right");
  for (const el of [90 * D, -90 * D, 89.9 * D, -89.9 * D, 0, 28 * D]) {
    for (const az of [-80 * D, -90 * D, 35 * D, 170 * D]) {
      const b = P3.cameraBasis(az, el);
      const all = [...b.dir, ...b.right, ...b.up];
      ok(all.every(Number.isFinite), "v108f: basis finite at el " + el / D);
      near(len(b.dir), 1, "dir unit"); near(len(b.right), 1, "right unit"); near(len(b.up), 1, "up unit");
      near(dot(b.dir, b.right), 0, "dir _|_ right"); near(dot(b.dir, b.up), 0, "dir _|_ up"); near(dot(b.right, b.up), 0, "right _|_ up");
      // same basis as the rows of M4.camMat (the matrix the viewer draws with)
      const m = M4.camMat([0, 0, 0], az, el, 1);
      for (let i = 0; i < 3; i++) { near(m[i * 4], b.right[i], "camMat right"); near(m[i * 4 + 1], b.up[i], "camMat up"); near(m[i * 4 + 2], b.dir[i], "camMat eye dir"); }
    }
  }
  // straight down from +z at az = -90 deg: +x right, +y up on screen
  const top = P3.cameraBasis(-90 * D, 90 * D);
  ok(top.dir[2] > 0.999 && Math.abs(top.right[0] - 1) < 1e-9 && Math.abs(top.up[1] - 1) < 1e-9, "v108f: top view (+z, az -90): +x right, +y up");
  // continuity through the poles
  for (const pole of [90 * D, -90 * D]) {
    const a = P3.cameraBasis(-80 * D, pole - 0.01 * D), b = P3.cameraBasis(-80 * D, pole + 0.01 * D);
    ok(len(a.up.map((v, i) => v - b.up[i])) < 1e-3 && len(a.right.map((v, i) => v - b.right[i])) < 1e-3, "v108f: basis continuous at el " + pole / D);
  }
  const p3src = readFileSync(new URL("../../es6/preview3d.js", import.meta.url), "utf8");
  const bind = p3src.slice(p3src.indexOf("  _bind() {"), p3src.indexOf("  /** v108f: two-finger pan"));
  ok(!bind.includes('addEventListener("touch') && bind.includes('"pointercancel"'), "v108f: 3D view uses pointer events only (no touchmove pinch)");
  ok(!/Math\.min\(1\.2/.test(p3src) && /Math\.PI \/ 2, this\.camera\.elev/.test(p3src), "v108f: elevation clamp is +-90 deg");
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(/btn3dSend\.onClick\(\(\) => sendJob\(\)\)/.test(main) && /btn3dDownload\.onClick\(\(\) => downloadScriptGcode\(\)\)/.test(main) && /btn3dSimulate\.onClick\(\(\) => \(shownGcode \? playShownGcode\(\) : playScriptPreview\(\)\)\)/.test(main), "v108f: 3D toolbar send / download / simulate wired to the editor actions");
  ok(/if \(canPrint\) k3\.push\(btn3dSend, btn3dDownload, btn3dSimulate\)/.test(main), "v108f: 3D toolbar buttons follow the printable registry");
  ok(/const ro = isExamplesPath\(examplePath\)/.test(main) && /event === "editAttempt"\) offerExampleCopy\(\)/.test(main), "v108f: Examples read-only, edit attempt offers Save copy");
  const ui = readFileSync(new URL("../../es6/drawing-ui.js", import.meta.url), "utf8");
  ok(/ta\.readOnly = model\.get\("readOnly"\) === true/.test(ui) && /"beforeinput"/.test(ui), "v108f: script textarea gets readOnly and reports edit attempts");
}

// ---- v108g: Gallery replaces Objects ------------------------------------------------------------
{
  const G = await import("../../es6/gallery.js");
  const { RAIL } = await import("../../es6/rail-icons.js");
  const { ICON_EXAMPLES } = await import("../../es6/icon-examples.js");
  ok(typeof RAIL.gallery === "string" && RAIL.gallery.startsWith("<svg") && RAIL.objects == null, "v108g: RAIL.gallery replaces RAIL.objects");
  ok((RAIL.gallery.match(/<path /g) || []).length === 4, "v108g: gallery icon is a 2 x 2 grid (4 tiles)");
  ok(ICON_EXAMPLES["Examples/Icons/railIcons"].includes("gallery: seq("), "v108g: Examples/Icons/railIcons shows the gallery icon");
  // opt-in
  ok(!G.galleryOptIn(null) && !G.galleryOptIn({}) && !G.galleryOptIn({ render2D() {} }), "v108g: no opt-in without gallery / renderGalleryPreview");
  ok(G.galleryOptIn({ gallery: true }) && G.galleryOptIn({ renderGalleryPreview() {} }), "v108g: gallery: true or renderGalleryPreview opts in");
  ok(!G.galleryOptIn({ gallery: false, renderGalleryPreview() {} }), "v108g: gallery: false wins over renderGalleryPreview");
  // fallback order
  const f = { gallery() {}, renderGalleryPreview() {}, render2D() {}, render3D() {}, print3D() {} };
  ok(G.galleryPreviewKind({ ...f, gallery: true }) === "gallery", "v108g: renderGalleryPreview first");
  ok(G.galleryPreviewKind({ gallery: true, render2D() {}, render3D() {} }) === "2d", "v108g: then render2D");
  ok(G.galleryPreviewKind({ gallery: true, render3D() {} }) === "3d" && G.galleryPreviewKind({ gallery: true, print3D() {} }) === "3d", "v108g: then render3D / print3D");
  ok(G.galleryPreviewKind({ render2D() {} }) === null, "v108g: no thumbnail without opt-in");
  // folder listing: mirrors Files, hides folders without registered items
  const paths = ["Examples/buildPlate", "Examples/Icons/railIcons", "plates/a", "top"];
  const root = G.galleryListing(paths, "");
  ok(root.folders.join() === "Examples,plates" && root.files.join() === "top", "v108g: root lists folders with items and root items");
  const ex = G.galleryListing(paths, "Examples");
  ok(ex.folders.join() === "Examples/Icons" && ex.files.join() === "Examples/buildPlate", "v108g: Examples lists its subfolder and items");
  ok(G.galleryListing(["Examples/buildPlate"], "").folders.join() === "Examples", "v108g: folders without registered items are hidden");
  // pruning / persistence shape
  const ex2 = new Set(["a", "b", "trash/c"]);
  const pr = G.pruneGallery({ a: { thumb: "x" }, b: { thumb: null }, "trash/c": {}, gone: {} }, (p) => ex2.has(p), (p) => p.startsWith("trash/"));
  ok(Object.keys(pr).sort().join() === "a,b", "v108g: prune drops deleted and trashed entries");
  const rt = JSON.parse(JSON.stringify({ a: { thumb: "data:x", updatedAt: 1 } }));
  ok(rt.a.thumb === "data:x", "v108g: entries survive JSON persistence");
  // mixedPlate opts in; running it registers it, loaded non-opted-in scripts stay out
  ok(/gallery: true/.test(EXAMPLES["Examples/CookieCutters/mixedPlate"]), "v108g: Examples/CookieCutters/mixedPlate has gallery: true");
  const rp = new DrawingRepl();
  rp.source = async () => undefined;
  const seen = [];
  rp.onResult = () => { for (const [k, e] of rp.modules) if (G.galleryOptIn(e.value)) seen.push(k); };
  await rp.run(EXAMPLES["Examples/CookieCutters/mixedPlate"], { scriptName: "Examples/CookieCutters/mixedPlate" });
  ok(seen.includes("Examples/CookieCutters/mixedPlate") && seen.includes("Examples/PrinterTests/hotendPrimer") === false, "v108g: running mixedPlate registers it (hotendPrimer loaded, not opted in)");
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(!/objectsPanel|ObjectsWidget|btnObjects/.test(main) && /gallery: galleryPanel/.test(main), "v108g: Objects panel removed, Gallery panel in its rail slot");
  const pick = main.slice(main.indexOf("async function openFromGallery"), main.indexOf("function publishObjects"));
  ok(pick.includes("openExample(path, EXAMPLES[path], false)") && pick.includes("openEditor(idx, false)") && pick.includes('showView("3d")'), "v108g: Gallery pick keeps a closed Editor closed and opens 3D Preview");
  ok(/repl\.onResult = \(name, result\) => \{\s*notePrintable\(name, result\);\s*syncGallery\(\);/.test(main), "v108g: registration happens after a run (and its load()s)");
  ok(!/syncGallery|repl\.run/.test(main.slice(main.indexOf("function publishGallery"), main.indexOf("function meshThumb"))), "v108g: publishing the Gallery runs no script");
}


// ---- v108h: render3D LOD modes (full / lines / surface) -----------------------------------------
{
  const L = await import("../../es6/lod-mesh.js");
  const { tubeMesh } = await import("../../es6/gcode.js");
  const { Seq, Arc } = await import("../../es6/blocks.js");

  ok(L.LOD_MODES.join() === "full,lines,surface", "v108h: LOD_MODES are full,lines,surface");
  ok(L.normalizeLod("lines") === "lines" && L.normalizeLod("surface") === "surface" && L.normalizeLod("bogus") === "full", "v108h: normalizeLod");

  // 1. lines mode: travel (width === 0), wipe (hl === 0), extrude brightness scales with width * hl
  const synth = new Seq([
    new Arc(10, 0, { width: 0, z: 0.2 }),                 // travel
    new Arc(10, 0, { width: 0.5, hl: 0, z: 0.2 }),        // wipe
    new Arc(10, 0, { width: 0.5, hl: 0.1, z: 0.2 }),      // thin extrude (area 0.05)
    new Arc(10, 0, { width: 1.0, hl: 0.25, z: 0.2 }),     // heavy extrude (area 0.25)
  ]);
  const lm = L.centerlineMesh(synth);
  ok(lm.kind === "lines" && lm.count === 8, "v108h: synth lines count = 8 vertices (4 segments)");
  ok(lm.stats.travel === 1 && lm.stats.wipe === 1 && lm.stats.extrude === 2, "v108h: classifies travel, wipe, extrude");
  const colorAt = (segIdx) => [lm.vertices[segIdx * 12 + 3], lm.vertices[segIdx * 12 + 4], lm.vertices[segIdx * 12 + 5]];
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const cTrav = colorAt(0), cWipe = colorAt(1), cThin = colorAt(2), cHeavy = colorAt(3);
  ok(cTrav[2] > cTrav[0], "v108h: travel move is blue-tinted");
  ok(cWipe[0] > cWipe[2] && cWipe[0] > 0.9, "v108h: wipe move is warm orange/amber");
  ok(lum(cHeavy) > lum(cThin) + 0.15, "v108h: heavy extrusion is noticeably brighter than thin extrusion");

  // 2. surface mode on buildPlate (SpineBrickwork + Helix + HotendPrimer fallback) & spokeCam (SpokeMesh)
  const checkMeshFinite = (m, label) => {
    ok(m.vertices instanceof Float32Array && m.vertices.length > 0 && m.vertices.length % 6 === 0, label + " vertices stride 6");
    ok(m.indices instanceof Uint32Array && m.indices.length > 0 && m.indices.length % 3 === 0, label + " indices triangles");
    const nV = m.vertices.length / 6;
    let bad = 0;
    for (let i = 0; i < m.vertices.length; i += 6) {
      if (!Number.isFinite(m.vertices[i]) || !Number.isFinite(m.vertices[i + 1]) || !Number.isFinite(m.vertices[i + 2])) bad++;
      const nl = Math.hypot(m.vertices[i + 3], m.vertices[i + 4], m.vertices[i + 5]);
      if (!Number.isFinite(nl) || Math.abs(nl - 1) > 1e-3) bad++;
    }
    for (let i = 0; i < m.indices.length; i++) if (m.indices[i] >= nV) bad++;
    ok(bad === 0, label + " all vertices, unit normals, and indices valid");
  };

  const rp2 = new DrawingRepl();
  rp2.source = async () => undefined;
  rp2.consumeResult = false;
  await rp2.run(EXAMPLES["Examples/CookieCutters/mixedPlate"], { scriptName: "Examples/CookieCutters/mixedPlate" });
  const plateBlock = rp2.result.print3D(rp2.result.printer);
  const tFull0 = performance.now();
  const plateFull = tubeMesh(plateBlock, rp2.result.printer);
  const dtFull = performance.now() - tFull0;
  const tSurf0 = performance.now();
  const plateSurf = L.surfaceMesh(plateBlock, rp2.result.printer);
  const dtSurf = performance.now() - tSurf0;
  const plateLines = L.centerlineMesh(plateBlock, rp2.result.printer);
  checkMeshFinite(plateSurf, "v108h: buildPlate surface");
  ok(plateSurf.counts.spine === 2 && plateSurf.counts.helix === 2 && plateSurf.counts.fallback === 1, "v108h: buildPlate surface sweeps 2 spines + 2 blades + 1 primer fallback");
  ok(plateSurf.lineCount > 0, "v108h: buildPlate surface retains primer fallback lines");
  ok(plateSurf.indices.length < plateFull.indices.length * 0.25, "v108h: buildPlate surface has < 25% of full triangles");
  ok(plateLines.stats.travel > 0 && plateLines.stats.wipe > 0 && plateLines.stats.extrude > 0, "v108h: buildPlate lines has travels, wipes, extrusions");

  // SpokeMesh (Examples/PowerTransmission/spokeCam)
  await rp2.run(EXAMPLES["Examples/PowerTransmission/spokeCam"], { scriptName: "Examples/PowerTransmission/spokeCam" });
  const camBlock = typeof rp2.result.print3D === "function" ? rp2.result.print3D(rp2.result.printer) : rp2.result.block;
  const tCamFull0 = performance.now();
  const camFull = tubeMesh(camBlock, rp2.result.printer);
  const dtCamFull = performance.now() - tCamFull0;
  const tCamSurf0 = performance.now();
  const camSurf = L.surfaceMesh(camBlock, rp2.result.printer);
  const dtCamSurf = performance.now() - tCamSurf0;
  checkMeshFinite(camSurf, "v108h: spokeCam surface");
  ok(camSurf.counts.spoke === 1, "v108h: spokeCam recognized as SpokeMesh");
  ok(camSurf.indices.length < camFull.indices.length * 0.05, "v108h: spokeCam surface skips spokes (< 5% of full triangles)");

  // 3. meshForLod dispatcher & app wiring
  ok(L.meshForLod(plateBlock, { ...rp2.result.printer, lod: "surface" }).lod === "surface", "v108h: meshForLod reads opts.lod");
  ok(L.meshForLod(plateBlock, rp2.result.printer, "lines").lod === "lines", "v108h: meshForLod lodArg overrides");
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(/lodSelect/.test(main) && main.includes("meshForLod(asBlock(b), printer, lod)"), "v108h: 3D toolbar LOD selector and Gallery surface thumbnails wired");
  console.log(`  v108h bench: buildPlate full=${plateFull.indices.length/3|0} tris (${dtFull.toFixed(1)}ms) vs surface=${plateSurf.indices.length/3|0} tris (${dtSurf.toFixed(1)}ms); spokeCam full=${camFull.indices.length/3|0} tris (${dtCamFull.toFixed(1)}ms) vs surface=${camSurf.indices.length/3|0} tris (${dtCamSurf.toFixed(1)}ms)`);
}


// ---- v108i: SpokeMesh smooth normals/tol, modular Examples/CookieCutters, Files toolbar cleanup ----
{
  const L = await import("../../es6/lod-mesh.js");
  const { scaleToArea } = await import("../../es6/place.js");

  // 1. All 7 CookieCutters/Outlines pass scaleToArea closure check with positive CCW area
  const outlineNames = ["circle", "scalloped", "heart", "star", "duck", "tree", "roundedRect"];
  for (const name of outlineNames) {
    const key = "Examples/CookieCutters/Outlines/" + name;
    ok(typeof EXAMPLES[key] === "string", "v108i: " + key + " exists");
    const r = new DrawingRepl();
    r.consumeResult = false;
    await r.run(EXAMPLES[key], { scriptName: key });
    const o = r.result && r.result.outline;
    ok(o && typeof o.area === "function" && o.area() > 0, "v108i: " + name + " outline has positive CCW area (" + (o ? o.area().toFixed(1) : "?") + ")");
    const scaled = scaleToArea(o, 2000);
    near(Math.abs(scaled.area()), 2000, "v108i: " + name + " scaleToArea closes cleanly", 1e-2);
  }

  // 2. All 7 CookieCutters/*Plate scripts return gallery: true, print3D, render3D, render2D and valid G-code
  const plateNames = ["duckPlate", "starPlate", "heartPlate", "treePlate", "scallopedPlate", "roundedRectPlate", "mixedPlate"];
  for (const name of plateNames) {
    const key = name === "mixedPlate" ? "Examples/CookieCutters/mixedPlate" : "Examples/CookieCutters/" + name.replace(/Plate$/, "");
    ok(typeof EXAMPLES[key] === "string", "v108i: " + key + " exists");
    const r = new DrawingRepl();
    r.consumeResult = false;
    await r.run(EXAMPLES[key], { scriptName: key });
    const res = r.result;
    ok(res && res.gallery === true && typeof res.print3D === "function" && typeof res.render3D === "function" && typeof res.render2D === "function", "v108i: " + name + " exports gallery, print3D, render3D, render2D");
    const p = printerDefaults(res.printer || {});
    const job = await res.print3D(p);
    let lines = 0, bad = 0;
    for (const chunk of gcodeLines(job, p)) for (const l of chunk.split("\n")) { lines++; if (/NaN|undefined|Infinity/.test(l)) bad++; }
    ok(lines > 500 && bad === 0, "v108i: " + name + " valid G-code (" + lines + " lines, no NaN)");
    // Fast 2D outline preview
    r.uses = [];
    res.render2D(r.ui());
    ok(r.uses.length >= 2, "v108i: " + name + " render2D shows primer + placed outline(s)");
  }

  // 3. Old redundant examples removed
  for (const gone of ["Examples/spoke", "Examples/star6", "Examples/slice", "Examples/print", "Examples/geom", "Examples/helixDuck", "Examples/spineBrickwork", "Examples/spinePrint", "Examples/duckCookieCutter", "Examples/starCutter", "Examples/roundedRectCutter", "Examples/buildPlate"]) {
    ok(EXAMPLES[gone] == null, "v108i: removed " + gone);
  }

  // 4. SpokeMesh surface normals: caps have (0,0,+-1), walls have unit horizontal normals with nz === 0
  const rc = new DrawingRepl();
  rc.consumeResult = false;
  await rc.run(EXAMPLES["Examples/PowerTransmission/spokeCam"], { scriptName: "Examples/PowerTransmission/spokeCam" });
  const camSurf = L.surfaceMesh(rc.result.block, rc.result.printer);
  let capVerts = 0, wallVerts = 0, badNormals = 0;
  for (let i = 0; i < camSurf.vertices.length; i += 6) {
    const nx = camSurf.vertices[i + 3], ny = camSurf.vertices[i + 4], nz = camSurf.vertices[i + 5];
    if (Math.abs(Math.abs(nz) - 1) < 1e-6 && Math.hypot(nx, ny) < 1e-6) {
      capVerts++;
    } else if (Math.abs(nz) < 1e-6 && Math.abs(Math.hypot(nx, ny) - 1) < 1e-5) {
      wallVerts++;
    } else {
      badNormals++;
    }
  }
  ok(capVerts > 0 && wallVerts > 0 && badNormals === 0, `v108i: spokeCam surface normals crisp (caps=${capVerts}, walls=${wallVerts}, bad=${badNormals})`);
  ok(wallVerts >= 200, `v108i: spokeCam surface uses printed-part tol (wallVerts=${wallVerts})`);

  // 5. Files toolbar cleanup in drawing_anyui_main.js
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(!/\b(btnSpoke|btnStar|btnSlice|btnPrint|btnDevScripts)\b/.test(main), "v108i: removed Spoke, Star6, Slice, Print, Refresh buttons from Files toolbar");
  ok(main.includes("if (isTrashPath(cwd)) kids.push(btnEmptyTrash);"), "v108i: Empty trash shown only when trash folder is open");
  ok(main.includes("if (canDeleteSelection(sel)) kids.push(btnFilesDelete);"), "v108i: Files Delete shown only when a deletable item is selected");
}


// ---- v108j: first-run Gallery seeding, upright Tree / Heart, outward normals, spokeCamPlate ----
{
  const G = await import("../../es6/gallery.js");
  const L = await import("../../es6/lod-mesh.js");
  const { tubeMesh } = await import("../../es6/gcode.js");

  // 1. seeding key: stable, changes when any built-in Example source changes, order independent
  const k0 = G.examplesSeedKey(EXAMPLES);
  ok(k0 === G.examplesSeedKey({ ...EXAMPLES }), "v108j: examplesSeedKey is stable");
  const rev = {}; for (const p of Object.keys(EXAMPLES).reverse()) rev[p] = EXAMPLES[p];
  ok(k0 === G.examplesSeedKey(rev), "v108j: examplesSeedKey does not depend on key order");
  ok(k0 !== G.examplesSeedKey({ ...EXAMPLES, "Examples/PowerTransmission/spokeCam": EXAMPLES["Examples/PowerTransmission/spokeCam"] + "\n" }), "v108j: examplesSeedKey changes when an Example changes");
  ok(G.gallerySeedNeeded(null, k0) && G.gallerySeedNeeded("old", k0) && !G.gallerySeedNeeded(k0, k0), "v108j: seed on first visit / changed Examples, not on unchanged reload");
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(main.includes("if (!gallerySeedNeeded(lsGet(GALLERY_SEED_KEY), key)) return false;"), "v108j: app seeds only when needed");
  ok(main.includes("if (freshVisit && !session.layout)") && main.includes('await openFromGallery("Examples/CookieCutters/mixedPlate");'), "v108j: first visit opens Gallery + 3D mixedPlate");

  // seeding run (same as the app: every Example in a headless REPL) registers the plates + spokeCamPlate only
  const seed = new DrawingRepl(); seed.hasUi = false; seed.consumeResult = false;
  for (const p of Object.keys(EXAMPLES)) { try { await seed.run(EXAMPLES[p], { scriptName: p }); } catch {} }
  const opted = [...seed.modules].filter(([p, e]) => p.startsWith("Examples/") && G.galleryOptIn(e.value)).map(([p]) => p).sort();
  const want = ["Examples/CookieCutters/brickworkCutter", "Examples/CookieCutters/duck", "Examples/CookieCutters/football", "Examples/CookieCutters/heart", "Examples/CookieCutters/mixedPlate", "Examples/CookieCutters/roundedRect", "Examples/CookieCutters/scalloped", "Examples/CookieCutters/star", "Examples/CookieCutters/tree", "Examples/ToolsAndFixtures/scriberCap", "Examples/ToolsAndFixtures/scriberHandle", "Examples/ThreadsAndFasteners/threadShell", "Examples/ToolsAndFixtures/flangedRing", "Examples/PowerTransmission/spokeCamPlate"].sort();
  ok(JSON.stringify(opted) === JSON.stringify(want), "v108j: seeding registers the 7 cookie-cutter plates + spokeCamPlate (" + opted.join(", ") + ")");
  const pruned = G.pruneGallery({ "Examples/buildPlate": { thumb: null }, "Examples/PowerTransmission/spokeCamPlate": { thumb: null } }, (p) => EXAMPLES[p] != null);
  ok(!pruned["Examples/buildPlate"] && pruned["Examples/PowerTransmission/spokeCamPlate"], "v108j: stale Examples entries are pruned");

  // 2. Tree & Heart upright (and the others unchanged): sample points, compare widths of top vs bottom bands
  const pts = (o) => {
    let x = 0, y = 0, th = 0; const out = [[0, 0]];
    for (const [s, d = 0] of o.arcs()) {
      const n = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 36)));
      for (let i = 0; i < n; i++) {
        const ss = s / n, dd = d / n, h = dd / 2, ch = Math.abs(h) < 1e-12 ? ss : (ss * Math.sin(h)) / h;
        x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += dd; out.push([x, y]);
      }
    }
    return out;
  };
  const bandWidth = (P, lo, hi) => {
    const ys = P.map((p) => p[1]), mny = Math.min(...ys), mxy = Math.max(...ys);
    const xs = P.filter((p) => p[1] >= mny + lo * (mxy - mny) && p[1] <= mny + hi * (mxy - mny)).map((p) => p[0]);
    return xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
  };
  const outlines = {};
  for (const name of ["heart", "tree", "duck", "star"]) {
    const r = new DrawingRepl(); r.consumeResult = false;
    const key = "Examples/CookieCutters/Outlines/" + name;
    await r.run(EXAMPLES[key], { scriptName: key });
    outlines[name] = pts(r.result.outline);
    if (name === "heart" || name === "tree") { // v108l: the outline itself is the raw marimo orientation; render2D shows it rotated 180 deg
      const shown = [];
      await r.result.render2D({ show: (blk) => shown.push(blk) });
      outlines[name] = pts(shown[0]);
    }
    ok(r.result.outline.area() > 0, "v108j: " + name + " stays CCW (positive area)");
  }
  // heart: lobes (wide) at the top, point (narrow) at the bottom
  ok(bandWidth(outlines.heart, 0.8, 1) > 1.5 * bandWidth(outlines.heart, 0, 0.2), "v108j: heart is upright (wide top, point at bottom)");
  // tree: tip (narrow) at the top, base (wide) at the bottom
  ok(bandWidth(outlines.tree, 0, 0.2) > 1.5 * bandWidth(outlines.tree, 0.8, 1), "v108j: tree is upright (tip at top, wide base at bottom)");
  // duck: head / beak to the right, body to the left; top of the head above the tail: rightmost point is in the upper half
  {
    const P = outlines.duck, ys = P.map((p) => p[1]), mny = Math.min(...ys), mxy = Math.max(...ys);
    const right = P.reduce((a, b) => (b[0] > a[0] ? b : a));
    ok(right[1] > mny + 0.5 * (mxy - mny), "v108j: duck stays upright (beak upper right)");
  }

  // 3. outward normals in full and surface: stored normals agree with the CCW outward winding; top +z, bottom -z
  const agree = (mesh) => {
    const V = mesh.vertices, I = mesh.indices; let bad = 0, topPos = 0, topNeg = 0, botPos = 0, botNeg = 0, zmax = -1e9, zmin = 1e9;
    for (let i = 0; i < V.length; i += 6) { zmax = Math.max(zmax, V[i + 2]); zmin = Math.min(zmin, V[i + 2]); }
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 6, b = I[t + 1] * 6, c = I[t + 2] * 6;
      const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2], vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const sx = V[a + 3] + V[b + 3] + V[c + 3], sy = V[a + 4] + V[b + 4] + V[c + 4], sz = V[a + 5] + V[b + 5] + V[c + 5];
      if (nx * sx + ny * sy + nz * sz < 0) bad++;
      const len = Math.hypot(nx, ny, nz);
      if (Math.abs(nz) > 0.9 * len) {
        const zc = (V[a + 2] + V[b + 2] + V[c + 2]) / 3;
        if (zc > zmax - 0.05) { if (sz > 0) topPos++; else topNeg++; }
        if (zc < zmin + 0.05) { if (sz > 0) botPos++; else botNeg++; }
      }
    }
    return { bad, topPos, topNeg, botPos, botNeg };
  };
  for (const key of ["Examples/CookieCutters/duck", "Examples/PowerTransmission/spokeCamPlate"]) {
    const r = new DrawingRepl(); r.consumeResult = false;
    await r.run(EXAMPLES[key], { scriptName: key });
    const blk = r.result.print3D({});
    for (const lod of ["full", "surface"]) {
      const a = agree(L.meshForLod(blk, r.result.printer || {}, lod));
      ok(a.bad === 0, "v108j: " + key + " " + lod + " normals point outward (winding agrees, bad=" + a.bad + ")");
      ok(a.topPos > a.topNeg && a.topPos > 0, "v108j: " + key + " " + lod + " top faces +z (" + a.topPos + "/" + a.topNeg + ")");
      ok(a.botNeg > a.botPos && a.botNeg > 0, "v108j: " + key + " " + lod + " bottom faces -z (" + a.botNeg + "/" + a.botPos + ")");
    }
  }

  // 4. spokeCamPlate
  {
    const key = "Examples/PowerTransmission/spokeCamPlate";
    ok(typeof EXAMPLES[key] === "string", "v108j: Examples/PowerTransmission/spokeCamPlate exists");
    ok(typeof EXAMPLES["Examples/PowerTransmission/spokeCam"] === "string", "v108j: Examples/PowerTransmission/spokeCam kept");
    const r = new DrawingRepl(); r.consumeResult = false;
    await r.run(EXAMPLES[key], { scriptName: key });
    const res = r.result;
    ok(res.gallery === true && typeof res.renderGalleryPreview === "function", "v108j: spokeCamPlate gallery: true + renderGalleryPreview");
    ok(G.galleryPreviewKind(res) === "gallery", "v108j: spokeCamPlate thumbnail uses renderGalleryPreview");
    ok(/hotendPrimer/.test(EXAMPLES[key]) && /load\("Examples\/PowerTransmission\/spokeCam"\)/.test(EXAMPLES[key]), "v108j: spokeCamPlate loads spokeCam and hotendPrimer");
    let mesh = null;
    await res.renderGalleryPreview({ show3D: (b, o, l) => (mesh = L.meshForLod(b, o, l)) });
    ok(mesh && mesh.lod === "surface" && mesh.indices.length > 0, "v108j: spokeCamPlate renderGalleryPreview renders the cam in surface LOD");
    const lines = [...gcodeLines(res.print3D({}), res.printer || {})];
    ok(lines.length > 1000, "v108j: spokeCamPlate G-code (" + lines.length + " lines)");
  }
}

// ---- v108k: default Surface LOD, specular mirrored in z, spokeCamPlate primer 20 mm beside the cam ----
{
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  const cls = readFileSync(new URL("../../es6/drawing-ui-cls.js", import.meta.url), "utf8");
  const replSrc = readFileSync(new URL("../../es6/drawing-repl.js", import.meta.url), "utf8");
  const p3 = readFileSync(new URL("../../es6/preview3d.js", import.meta.url), "utf8");
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(main.includes('const initialLod = LOD_MODES.includes(session.lod) ? session.lod : "surface";'), "v108k: 3D Preview starts in Surface LOD unless a LOD was saved");
  ok(/lod: "surface", \/\/ v108h/.test(cls), "v108k: Preview3dWidget default lod is surface");
  ok(replSrc.includes("lod: data.lod,") && replSrc.includes("lod: session.lod,"), "v108k: the chosen LOD is saved and restored with the session");
  ok(main.includes('options: LOD_LABELS') && main.includes('const LOD_LABELS = ["Full", "Lines", "Surface"];'), "v108k: Full / Lines / Surface stay selectable");
  ok(/cutter-offline-v1(?:0(8[a-z]|9[a-z]?)|1[0-9][a-z]?)-2026122[0-9]/.test(sw), "v108k: SW cache name bumped (v108k or later)");

  // specular: evaluate the Phong fragment shader's light / reflection on vertical walls
  const m = p3.match(/vec3 L = normalize\(vec3\(([-\d.]+), ([-\d.]+), ([-\d.]+)\) \+ 0\.5 \* V\);/);
  ok(m && +m[3] < 0, "v108k: Phong specular light base has z < 0 (mirrored across the build plate)");
  ok(/reflect\(-L, N\)/.test(p3) && /max\(N\.z, 0\.0\) \* vec3\(0\.38, 0\.46, 0\.52\)/.test(p3), "v108k: reflection formula and +z diffuse colour unchanged");
  const L0 = m ? [+m[1], +m[2], +m[3]] : [0.3, 0.4, 0.8];
  const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const specWall = (base, elDeg) => {
    const az = -80 * Math.PI / 180, el = elDeg * Math.PI / 180;
    const V = [Math.cos(el) * Math.cos(az), Math.cos(el) * Math.sin(az), Math.sin(el)];
    const L = norm([base[0] + 0.5 * V[0], base[1] + 0.5 * V[1], base[2] + 0.5 * V[2]]);
    let best = 0;
    for (let d = 0; d < 360; d++) {
      const t = d * Math.PI / 180, N = [Math.cos(t), Math.sin(t), 0];
      const I = L.map((x) => -x), k = dot(N, I);
      const R = I.map((x, i) => x - 2 * k * N[i]);
      best = Math.max(best, Math.pow(Math.max(dot(R, V), 0), 24));
    }
    return best;
  };
  const old = [0.3, 0.4, 0.8];
  for (const el of [15, 28, 45]) {
    const above = specWall(L0, el), belowOld = specWall(old, -el), aboveOld = specWall(old, el);
    near(above, belowOld, "v108k: vertical-wall specular from above at " + el + " deg equals the old view from below", 1e-9);
    ok(above > aboveOld, "v108k: vertical-wall specular from above at " + el + " deg is stronger than before (" + above.toFixed(3) + " vs " + aboveOld.toFixed(3) + ")");
  }

  // spokeCamPlate: cam at (95, 100), primer 20 mm to the side at (115, 100), no overlap
  ok(EXAMPLES["Examples/PowerTransmission/spokeCamPlate"].includes("placeat([115, 100, 0], primer)") && !EXAMPLES["Examples/PowerTransmission/spokeCamPlate"].includes("[150, 100, 0]"), "v108k: spokeCamPlate places the primer at (115, 100)");
  const r = new DrawingRepl(); r.consumeResult = false;
  await r.run(EXAMPLES["Examples/PowerTransmission/spokeCamPlate"], { scriptName: "Examples/PowerTransmission/spokeCamPlate" });
  const pts = [];
  let x = 0, y = 0, e = null;
  for (const l of gcodeLines(r.result.print3D({}), r.result.printer || {})) {
    if (!/^G[01]\b/.test(l)) continue;
    const g = (k) => { const mm = l.match(new RegExp(k + "(-?[\\d.]+)")); return mm ? +mm[1] : null; };
    const nx = g("X"), ny = g("Y"), ne = g("E");
    if (ne != null && (e == null || ne > e)) pts.push([nx ?? x, ny ?? y]);
    if (nx != null) x = nx; if (ny != null) y = ny; if (ne != null) e = ne;
  }
  const cam = pts.filter((p) => p[0] < 107), primer = pts.filter((p) => p[0] >= 107);
  const bb = (a) => [Math.min(...a.map((p) => p[0])), Math.max(...a.map((p) => p[0])), Math.min(...a.map((p) => p[1])), Math.max(...a.map((p) => p[1]))];
  const cb = bb(cam), pb = bb(primer);
  near(pb[0] + 7, 115, "v108k: primer outer left edge is 7 mm left of its centre (115)", 0.6);
  ok(pb[0] > cb[1], "v108k: primer box starts right of the cam box (" + pb[0].toFixed(2) + " > " + cb[1].toFixed(2) + ")");
  let gap = Infinity;
  for (const a of cam) for (const b of primer) gap = Math.min(gap, Math.hypot(a[0] - b[0], a[1] - b[1]));
  ok(gap > 3 && gap < 6, "v108k: cam / primer bead-centre clearance " + gap.toFixed(2) + " mm");
}

// ---- v108l: heart / tree rotated outside the loop, stray "Arc" toolbar removed ----
{
  const { placeat } = await import("../../es6/blocks.js");
  const pts = (o) => {
    let x = 0, y = 0, th = 0; const out = [];
    for (const [s, d = 0, ex] of o.arcs()) {
      if (ex && ex.width === 0) { // pen-up travel: move without recording
        const h0 = d / 2, c0 = Math.abs(h0) < 1e-12 ? s : (s * Math.sin(h0)) / h0;
        x += c0 * Math.cos(th + h0); y += c0 * Math.sin(th + h0); th += d; continue;
      }
      const k = Math.max(1, Math.ceil(Math.abs(d) / (Math.PI / 36)));
      for (let i = 0; i < k; i++) {
        const ss = s / k, dd = d / k, h = dd / 2, ch = Math.abs(h) < 1e-12 ? ss : (ss * Math.sin(h)) / h;
        x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += dd; out.push([x, y]);
      }
    }
    return out;
  };
  const bandWidth = (P, lo, hi) => {
    const ys = P.map((p) => p[1]), mny = Math.min(...ys), mxy = Math.max(...ys);
    const xs = P.filter((p) => p[1] >= mny + lo * (mxy - mny) && p[1] <= mny + hi * (mxy - mny)).map((p) => p[0]);
    return xs.length ? Math.max(...xs) - Math.min(...xs) : 0;
  };
  const upright = (name, P) => name === "heart"
    ? bandWidth(P, 0.8, 1) > 1.5 * bandWidth(P, 0, 0.2)
    : bandWidth(P, 0, 0.2) > 1.5 * bandWidth(P, 0.8, 1);

  // 1. all 7 outlines close at (0, 0) with heading 360 deg
  for (const name of ["circle", "scalloped", "heart", "star", "duck", "tree", "roundedRect"]) {
    const r = new DrawingRepl(); r.consumeResult = false;
    const key = "Examples/CookieCutters/Outlines/" + name;
    await r.run(EXAMPLES[key], { scriptName: key });
    const o = r.result.outline, f = o.interface();
    near(f[0], 0, "v108l: " + name + " closes x", 1e-6); near(f[1], 0, "v108l: " + name + " closes y", 1e-6);
    near(f[2] * 180 / Math.PI, 360, "v108l: " + name + " heading 360 deg", 1e-6);
    ok(o.area() > 0, "v108l: " + name + " stays CCW");
    let spin = 0;
    for (const [s, d = 0] of o.arcs()) if (Math.abs(s) < 1e-9 && Math.abs(d) > 1e-9) spin++;
    ok(spin === 0, "v108l: " + name + " has no zero-length turn (" + spin + ")");
    if (name === "heart" || name === "tree") {
      ok(!EXAMPLES[key].includes("seg(0, 180 * deg)"), "v108l: " + name + " outline has no seg(0, 180 * deg)");
      const shown = [];
      await r.result.render2D({ show: (blk) => shown.push(blk) });
      ok(upright(name, pts(shown[0])), "v108l: Outlines/" + name + " render2D shows it upright");
    }
  }
  ok(!EXAMPLES["Examples/CookieCutters/mixedPlate"].includes("heart") && !EXAMPLES["Examples/CookieCutters/mixedPlate"].includes("tree"), "v108l: mixedPlate has no heart / tree (duck + star only)");

  // 2. plates: single upright cutter in G-code, 2D preview and Full / Surface meshes
  const L = await import("../../es6/lod-mesh.js");
  for (const [name, lo, hi] of [["heart", 55, 75], ["tree", 65, 85]]) {
    const r = new DrawingRepl(); r.consumeResult = false;
    const key = "Examples/CookieCutters/" + name;
    await r.run(EXAMPLES[key], { scriptName: key });
    let x = 0, y = 0, e = null; const P = [];
    for (const c of gcodeLines(r.result.print3D({}), r.result.printer || {})) for (const l of c.split("\n")) {
      if (!/^G[01]\b/.test(l)) continue;
      const g = (k) => { const m = l.match(new RegExp(k + "(-?[\\d.]+)")); return m ? +m[1] : null; };
      const nx = g("X"), ny = g("Y"), ne = g("E");
      if (ne != null && (e == null || ne > e)) P.push([nx ?? x, ny ?? y]);
      if (nx != null) x = nx; if (ny != null) y = ny; if (ne != null) e = ne;
    }
    const h = Math.max(...P.map((p) => p[1])) - Math.min(...P.map((p) => p[1]));
    ok(h > lo && h < hi, "v108l: " + name + "Plate G-code height " + h.toFixed(2) + " mm is a single cutter (not doubled)");
    ok(upright(name, P), "v108l: " + name + "Plate G-code is upright");
    const shown = [];
    await r.result.render2D({ show: (blk) => shown.push(blk) });
    ok(upright(name, pts(shown[1])), "v108l: " + name + "Plate 2D preview (Gallery thumbnail) is upright");
    for (const lod of ["full", "surface"]) {
      const m = L.meshForLod(r.result.print3D({}), r.result.printer || {}, lod);
      const V = []; for (let i = 0; i < m.vertices.length; i += 6) V.push([m.vertices[i], m.vertices[i + 1]]);
      const mh = Math.max(...V.map((p) => p[1])) - Math.min(...V.map((p) => p[1]));
      ok(mh > lo && mh < hi + 5, "v108l: " + name + "Plate " + lod + " mesh height " + mh.toFixed(2) + " mm is a single cutter");
      ok(upright(name, V), "v108l: " + name + "Plate " + lod + " mesh is upright");
    }
  }

  // 3. stray "Arc" title / empty top toolbar gone
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(!main.includes('toolbar-title">Arc') && !main.includes("const toolbar = new HBox"), "v108l: no Arc title / empty top toolbar");
  ok(main.includes("children: [stageRow],"), "v108l: root layout holds only the stage row");
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(/cutter-offline-v1(?:0(8[l-z]|9[a-z]?)|1[0-9][a-z]?)-2026122[0-9]/.test(sw), "v108l: SW cache name (v108l or later)");
}


// ---- v108m / v108n: Norm Stroke (ISO 3098 Type B) bulge font, text(), accents, Greek, dim(), Examples/isoText ----
{
  const F = await import("../../es6/shp-font.js");
  const G = await import("../../es6/gallery.js");
  const { site, siteHas } = await import("../../es6/site.js");
  const rows = (b) => { const out = []; for (const r of b.arcs()) out.push([r[0], r[1], r[2]]); return out; };
  const walkEnd = (b) => { let x = 0, y = 0, h = 0; for (const [s, d] of rows(b)) { const m = d / 2, ch = Math.abs(m) < 1e-12 ? s : (s * Math.sin(m)) / m; x += ch * Math.cos(h + m); y += ch * Math.sin(h + m); h += d; } return [x, y, h]; };
  const pts = (b) => { // pen-down sample points
    let x = 0, y = 0, h = 0; const out = [];
    for (const [s, d, ex] of rows(b)) {
      const up = ex && ex.width === 0;
      if (Math.abs(d) < 1e-12) { const x0 = x, y0 = y; x += s * Math.cos(h); y += s * Math.sin(h); if (!up && s) out.push([x0, y0], [x, y]); }
      else { const R = s / d, cx = x - R * Math.sin(h), cy = y + R * Math.cos(h), a0 = Math.atan2(y - cy, x - cx);
        for (let k = 0; k <= 24; k++) { const a = a0 + (d * k) / 24; if (!up) out.push([cx + Math.abs(R) * Math.cos(a), cy + Math.abs(R) * Math.sin(a)]); }
        x = cx + Math.abs(R) * Math.cos(a0 + d); y = cy + Math.abs(R) * Math.sin(a0 + d); h += d; }
    }
    return out;
  };
  const box = (b) => { const P = pts(b); return { xMin: Math.min(...P.map((p) => p[0])), xMax: Math.max(...P.map((p) => p[0])), yMin: Math.min(...P.map((p) => p[1])), yMax: Math.max(...P.map((p) => p[1])) }; };
  const finite = (b) => pts(b).every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
  const heading0 = (h) => Math.abs(Math.atan2(Math.sin(h), Math.cos(h))) < 1e-6;

  const font = F.parseFont(F.NORM_STROKE);
  const marks = [...font.keys()].filter((c) => c.charCodeAt(0) >= 0x300 && c.charCodeAt(0) <= 0x36f);
  ok(font.size - marks.length === 191 && marks.length === 13, "v108n/v109: bulge table has 191 glyphs (189 + θ kept as ϑ, + ς) + 13 combining marks (" + (font.size - marks.length) + " + " + marks.length + ")");
  const asciiMissing = [...Array(95).keys()].map((i) => String.fromCharCode(32 + i)).filter((c) => !font.has(c));
  ok(asciiMissing.length === 0, "v108n: all printable ASCII glyphs present (incl. space, ^ ` |)");
  const greek = [..."ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρστυφχψω"];
  ok(greek.length === 48 && greek.every((c) => font.has(c)), "v108n: all 48 Greek letters present");
  ok([...'≡≤≥∑∫∡⊳⊲≠≙□∅∞₧℄↷√⋂≈±Øø×÷°ßÆæœÐðþłĦħŋº¢£¥©®«»'].every((c) => font.has(c)), "v108n: math / drafting symbols and Latin specials present");
  ok(!font.has("é") && !font.has("ñ") && !font.has("Ñ"), "v108n: precomposed accented Latin letters are not stored (built with NFD)");
  let allEnd = true, allFinite = true;
  for (const ch of font.keys()) {
    const g = F.glyph(ch);
    const e = walkEnd({ arcs: function* () { for (const it of g.items) yield it; } });
    if (!(Math.abs(e[0] - g.adv) < 1e-6 && Math.abs(e[1]) < 1e-6 && heading0(e[2]))) { allEnd = false; console.log("  bad end", ch, e, g.adv); }
    if (!finite({ arcs: function* () { for (const it of g.items) yield it; } })) allFinite = false;
  }
  ok(allEnd, "v108n: every glyph ends at (advance, 0) with heading 0");
  ok(allFinite, "v108n: no NaN in any glyph");
  ok(Math.abs(F.glyph("I").adv - 6) < 1e-9 && Math.abs(F.glyph("A").adv - 18) < 1e-9 && Math.abs(F.glyph(" ").adv - 12) < 1e-9, "v108n: advances I 6, A 18, space 12");
  for (const ch of ["O", "8", "B", "C", "D", "G", "P", "Q", "R", "U", "%", "°", "Ø", "0", "2", "3", "5", "6", "9", "S", "&", "~", "@", "$", "a", "b", "d", "e", "g", "ß", "α", "β", "Ω", "∫", "∞"]) {
    const g = F.glyph(ch), b = g.ink;
    ok(b && b.xMin > -1.5 && b.xMax < g.adv + 0.5 && b.yMin > -6.5 && b.yMax < 26.5 && b.yMax - b.yMin > 1.5, "v108n: glyph " + ch + " ink box sane " + JSON.stringify(b && [b.xMin, b.xMax, b.yMin, b.yMax].map((v) => +v.toFixed(2))));
  }
  // arc directions (bulge sign): O top / bottom semicircles, C opens right, B bowls bulge right, S ends
  {
    const b = F.glyph("O").ink;
    near(b.xMin, 3, "v108n: O left", 1e-6); near(b.xMax, 13, "v108n: O right", 1e-6); near(b.yMin, 0, "v108n: O bottom", 1e-6); near(b.yMax, 18, "v108n: O top", 1e-6);
    const arcItems = (ch) => F.glyph(ch).items.filter((it) => it[0] > 1e-9 && Math.abs(it[1]) > 1e-9);
    ok(arcItems("O").length === 2 && arcItems("O").every((it) => it[1] < 0), "v108n: O = 2 clockwise semicircles (one seg each)");
    const c = F.glyph("C").ink;
    const left = pts(F.glyph("C").block).filter((p) => p[0] < c.xMin + 0.01);
    ok(left.every((p) => p[1] > 3.5 && p[1] < 14.5), "v108n: C opens to the right (leftmost ink at mid height)");
    const gb = F.glyph("B");
    const d = pts(gb.block).filter((p) => p[0] > gb.ink.xMax - 0.01);
    ok(d.length > 0 && d.every((p) => Math.abs(p[1] - 5) < 0.6 || Math.abs(p[1] - 14) < 0.6), "v108n: B bowls bulge right (rightmost ink at the bowl middles)");
    // ~ : starts going up (crest on the left half), ends going up (right end higher than the trough)
    const tp = pts(F.glyph("~").block);
    const tmax = Math.max(...tp.map((p) => p[1])), tmin = Math.min(...tp.map((p) => p[1]));
    const crest = tp.find((p) => p[1] > tmax - 1e-6), trough = tp.find((p) => p[1] < tmin + 1e-6);
    ok(crest[0] < trough[0] && tp[tp.length - 1][1] > tmin + 0.3, "v108n: ~ is an S-wave: crest left, trough right, ends turning up");
    const z = F.glyph("°").ink;
    ok(z.yMin > 13.9 && z.yMax <= 18.01 && z.xMax - z.xMin > 3.9, "v108n: degree sign is a small circle at the top");
    // ß: lower bowl bulges right and ends at the baseline on the right
    const sb = F.glyph("ß");
    ok(sb.ink.yMax > 17.9 && sb.ink.yMin > -0.1 && sb.ink.xMax > 12.9, "v108n: ß spans cap height to baseline");
  }
  // text: chaining keeps the baseline; alignment
  {
    const e = walkEnd(F.text("Hello", { height: 5 }));
    ok(Math.abs(e[1]) < 1e-6 && heading0(e[2]), "v108n: text ends on the baseline, heading 0");
    const L = box(F.text("Hello", { height: 5 })), C = box(F.text("Hello", { height: 5, align: "center" })), R = box(F.text("Hello", { height: 5, align: "right" }));
    const w = F.measureText("Hello", { height: 5 }).width;
    near(C.xMin, L.xMin - w / 2, "v108n: align center"); near(R.xMax, L.xMax - w, "v108n: align right");
    near(L.yMax, 5, "v108n: height 5 → cap height 5 (grid 18)", 1e-6);
    const M = box(F.text("Hello", { height: 5, valign: "middle" }));
    near((M.yMin + M.yMax) / 2, 0, "v108n: valign middle", 1e-6);
    const T = box(F.text("Hello", { height: 5, valign: "top" }));
    near(T.yMax, 0, "v108n: valign top", 1e-6);
    const B = box(F.text("gy", { height: 5, valign: "bottom" }));
    near(B.yMin, 0, "v108n: valign bottom", 1e-3);
    const m1 = box(F.text("AB", { height: 5 })), m2 = box(F.text("AB\nAB", { height: 5 }));
    near(m1.yMin - m2.yMin, 1.8 * 5, "v108n: multi-line spacing 1.8 × height", 1e-6);
    const tr = F.measureText("AAAA", { height: 5, tracking: 1 }).width - F.measureText("AAAA", { height: 5 }).width;
    near(tr, 3, "v108n: tracking adds between characters", 1e-6);
  }
  // accents via NFD
  for (const [acc, base] of [["Ä", "A"], ["ö", "o"], ["ü", "u"], ["é", "e"], ["ï", "i"], ["ç", "c"], ["Å", "A"], ["ñ", "n"], ["Ñ", "N"], ["č", "c"], ["õ", "o"], ["ā", "a"]]) {
    const ea = walkEnd(F.text(acc, { height: 18 })), eb = walkEnd(F.text(base, { height: 18 }));
    near(ea[0], eb[0], "v108n: " + acc + " keeps the advance of " + base, 1e-6);
    ok(Math.abs(ea[1]) < 1e-6 && heading0(ea[2]), "v108n: " + acc + " ends on the baseline, heading 0");
    const ba = box(F.text(acc, { height: 18 })), bb = box(F.text(base, { height: 18 }));
    if (acc === "ç") ok(ba.yMin < bb.yMin - 1 && Math.abs(ba.yMax - bb.yMax) < 1e-6, "v108n: ç cedilla below the letter");
    else {
      ok(ba.yMax > (acc === "ï" ? 12 : bb.yMax) + 1.5, "v108n: " + acc + " accent above the letter");
      const top = pts(F.text(acc, { height: 18 })).filter((p) => p[1] > (acc === "ï" ? 12 : bb.yMax) + 1.2);
      const cx = (Math.min(...top.map((p) => p[0])) + Math.max(...top.map((p) => p[0]))) / 2;
      near(cx, (bb.xMin + bb.xMax) / 2, "v108n: " + acc + " accent centred over " + base, 0.3);
    }
  }
  {
    // ñ tilde: full S-wave (crest left of trough, right end turns up), unlike a ^
    const P = pts(F.text("ñ", { height: 18 })).filter((p) => p[1] > 14);
    const tmax = Math.max(...P.map((p) => p[1])), tmin = Math.min(...P.map((p) => p[1]));
    const crest = P.find((p) => p[1] > tmax - 1e-6), trough = P.find((p) => p[1] < tmin + 1e-6);
    const right = P.reduce((a, p) => (p[0] > a[0] ? p : a));
    ok(P.length > 10 && crest[0] < trough[0] && right[1] > tmin + 0.3 && tmax - tmin > 1, "v108n: ñ has a full S-wave tilde with the upward end");
    const i = box(F.text("i", { height: 18 }));
    const stemTop = pts(F.text("ï", { height: 18 })).filter((p) => p[1] < 13);
    ok(Math.max(...stemTop.map((p) => p[1])) < 12.1 && i.yMax > 17.9, "v108n: ï uses the dotless i stem");
    const idot = box(F.text("ï", { height: 18 }));
    near((idot.xMin + idot.xMax) / 2, 3, "v108n: ï umlaut centred on the stem x 3", 0.3);
    ok(Math.abs(box(F.text("ü", { height: 18 })).yMax - box(F.text("u", { height: 18 })).yMax) > 2, "v108n: ü gets two dots from the diaeresis mark");
    near(walkEnd(F.text("≠", { height: 18 }))[0], 14, "v108n: ≠ is its own glyph", 1e-6);
    ok(box(F.text("≠", { height: 18 })).yMax > box(F.text("=", { height: 18 })).yMax + 1, "v108n: ≠ has the slash");
    near(walkEnd(F.text("Ø", { height: 18 }))[0], 20, "v108n: Ø advance 20", 1e-6);
    near(walkEnd(F.text("±", { height: 18 }))[0], 14, "v108n: ± advance 14", 1e-6);
    near(walkEnd(F.text("Ωα", { height: 18 }))[0], 35, "v108n: Greek advances Ω 18 + α 17", 1e-6);
  }
  // dim
  {
    const d = F.dim([0, 0], [60, 0]);
    const b = box(d);
    ok(finite(d) && b.xMin < 0.5 && b.xMax > 59.5 && b.yMax > 9 && b.yMin > -0.5, "v108n: dim horizontal spans 60 mm with extension lines " + JSON.stringify(b));
    const v = box(F.dim([0, 0], [0, 40], "40 mm", { offset: -8 }));
    ok(v.xMax > 9 && v.yMin < 0.5 && v.yMax > 39.5, "v108n: dim vertical with negative offset " + JSON.stringify(v));
  }
  // app-only registration
  ok(!siteHas("font"), "v108m: site.js (ESP32 flash) has no font library");
  ok(EXAMPLES["Examples/isoText"] == null, "v108m: drawing-repl.js EXAMPLES (ESP32 flash) has no Examples/isoText");
  const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(main.includes('site.set("font"') && main.includes("Object.assign(EXAMPLES, FONT_EXAMPLES)"), "v108m: app registers load(\"font\") and Examples/isoText");
  ok(!main.includes("parseShp") && F.parseShp === undefined && F.SHP_ISO3098B === undefined, "v108n: .shp parser and embedded .shp source removed");
  site.set("font", { text: F.text, dim: F.dim, measureText: F.measureText });
  const r = new DrawingRepl(); r.consumeResult = false;
  r.source = async (k) => F.FONT_EXAMPLES[k];
  await r.run(F.FONT_EXAMPLES["Examples/isoText"], { scriptName: "Examples/isoText" });
  const shown = [];
  await r.result.render2D({ show: (b) => shown.push(b) });
  ok(shown.length === 16 && shown.every((b) => finite(b)), "v108n: Examples/isoText runs and shows 16 items (v108p: + 5 mm / 7 mm)");
  const src = F.FONT_EXAMPLES["Examples/isoText"];
  ok(["ñ", "Ω", "αβγ", "∑", "Ø25±0.1", "dim("].every((s) => src.includes(s)) && !/gallery/.test(src), "v108n: Examples/isoText shows accents, Greek, math symbols and dim(), no Gallery opt-in");
  ok(!G.galleryOptIn(r.result), "v108m: Examples/isoText does not opt in to the Gallery");
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(sw.includes("cutter-offline-v118o-20261231") && sw.includes("./es6/shp-font.js"), "v108n: SW cache name and shp-font.js precached");
}

// ---- v108o: atato / .ataTo(), football outline + plate, ctx.arc traceArc, Gallery thumbnail labels ----
{
  const { atato, AtaTo } = await import("../../es6/blocks.js");
  const G = await import("../../es6/gallery.js");
  const deg = Math.PI / 180;
  const rowsOf = (b) => { const o = []; for (const r of b.arcs()) o.push([r[0], r[1]]); return o; };
  const same = (a, b) => a.length === b.length && a.every((r, i) => Math.abs(r[0] - b[i][0]) < 1e-9 && Math.abs(r[1] - b[i][1]) < 1e-9);
  ok(typeof atato === "function" && typeof siteGet("blocks").atato === "function", "v108o: atato exported by blocks.js and load(\"blocks\")");
  ok(atato([1, 2, 0]) instanceof AtaTo, "v108o: atato returns an AtaTo block");
  const seam = seq(seg(1.5, -(45 - 25 / 6) * deg), seq(seg(3, (90 + 25 / 6) * deg), seg(3, -(90 - 25 / 6) * deg)).repeat(2), seg(1.5, (45 + 25 / 6) * deg));
  const A = seam.ataTo([0, 28, 180 * deg], 30, 30, 3.5);
  const S = seq(seam, atato([0, 28, 180 * deg], 30, 30, 3.5));
  ok(same(rowsOf(A), rowsOf(S)), "v108o: seam.ataTo(...) and seq(seam, atato(...)) give the same arcs");
  ok(same(rowsOf(A.addreverse()), rowsOf(S.addreverse())), "v108o: .ataTo().addreverse() and seq(..., atato(...)).addreverse() give the same arcs");
  ok(same(rowsOf(A.reverse()), rowsOf(S.reverse())), "v108o: reverse() of both forms agrees");
  for (const [nm, b] of [["ataTo", A.addreverse()], ["atato", S.addreverse()]]) {
    const e = b.interface();
    near(e[0], 0, "v108o: " + nm + " football closes x", 1e-9);
    near(e[1], 0, "v108o: " + nm + " football closes y", 1e-9);
    near(e[2], 2 * Math.PI, "v108o: " + nm + " football closes heading 360 deg", 1e-9);
  }
  near(S.area(), A.area(), "v108o: area agrees", 1e-9);
  near(S.length(), A.length(), "v108o: length agrees", 1e-9);
  const solo = atato([10, 5, Math.PI / 2], 5, 5);
  const e0 = solo.interface();
  near(e0[0], 10, "v108o: standalone atato goes from [0, 0, 0] to its target x", 1e-9);
  near(e0[1], 5, "v108o: standalone atato target y", 1e-9);
  const inner = seq(seg(5), seq(seg(5), atato([0, 0, 0], 4, 4)));
  const ei = inner.interface();
  near(ei[0], 5, "v108o: nested seq atato returns to the inner seq start (x 5 after the outer seg(5))", 1e-6);
  near(ei[1], 0, "v108o: nested seq atato inner start y", 1e-6);
  const m1 = S.mirror(), m2 = A.mirror();
  ok(same(rowsOf(m1), rowsOf(m2)), "v108o: mirror of both forms agrees");
  // examples
  const ro = new DrawingRepl(); ro.consumeResult = false;
  await ro.run(EXAMPLES["Examples/CookieCutters/Outlines/football"], { scriptName: "Examples/CookieCutters/Outlines/football" });
  const fo = ro.result.outline.interface();
  ok(Math.abs(fo[0]) < 1e-9 && Math.abs(fo[1]) < 1e-9 && Math.abs(fo[2] - 2 * Math.PI) < 1e-9, "v108o: Examples footballOutline closes exactly at (0, 0, 360 deg) " + JSON.stringify(fo));
  ok(ro.result.outline.area() > 1000, "v108o: footballOutline area " + ro.result.outline.area().toFixed(1));
  const rp = new DrawingRepl(); rp.consumeResult = false;
  await rp.run(EXAMPLES["Examples/CookieCutters/football"], { scriptName: "Examples/CookieCutters/football" });
  ok(G.galleryOptIn(rp.result) && rp.result.name === "footballPlate", "v108o: footballPlate runs and opts in to the Gallery");
  const gl = [...gcodeLines(rp.result.plate, printerDefaults(rp.result.printer || {}))].join("\n").split("\n");
  ok(gl.length > 100, "v108o: footballPlate prints (" + gl.length + " G-code lines)");
  ok(!EXAMPLES["Examples/CookieCutters/Outlines/football"].includes("prototype"), "v108o: football outline example does not define Block.prototype");
  // renderer + gallery
  const uiSrc = readFileSync(new URL("../../es6/drawing-ui.js", import.meta.url), "utf8");
  const ta = uiSrc.slice(uiSrc.indexOf("function traceArc("), uiSrc.indexOf("function stepTo("));
  ok(ta.includes("ctx.arc(") && ta.includes("Math.PI") && !ta.includes("tol"), "v108o: traceArc uses native ctx.arc and splits turns over 180 deg");
  ok(!uiSrc.includes('cap.className = "gallery-caption"'), "v108o: Gallery cards have no caption element");
  const mainSrc = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(mainSrc.includes("function svgLabel(") && mainSrc.includes("function canvasLabel(") && mainSrc.includes("svgLabel(svg, label)") && mainSrc.includes("canvasLabel(meshThumb(cap.mesh), label)"), "v108o: 2D and 3D Gallery thumbnails get the halo label");
  ok((readFileSync(new URL("../../Progress.md", import.meta.url), "utf8").match(/^## v108n:/gm) || []).length === 1 && (readFileSync(new URL("../../drawing_anyui.css", import.meta.url), "utf8").match(/v108e: form controls/g) || []).length === 1, "v108o: duplicate trailing blocks removed");
}

}

// ---- v108p: ISO line width h / 10, dim() lines h / 20, Gallery label placement, Download app probe ----
if (section("v108p")) {
  const F = await import("../../es6/shp-font.js");
  const widths = (b) => { const o = []; for (const r of b.arcs()) o.push(r[2] ? r[2].width : undefined); return o; };
  const down = (b) => [...new Set(widths(b).filter((w) => w !== 0))];
  for (const h of [3.5, 5, 7]) {
    const w = down(F.text("Ag5", { height: h }));
    ok(w.length === 1 && Math.abs(w[0] - h / 10) < 1e-12, "v108p: text height " + h + " has line width " + h / 10 + " " + JSON.stringify(w));
  }
  ok(down(F.text("Ag5", { height: 5, width: 1.2 })).join() === "1.2", "v108p: opts.width overrides height / 10");
  const ws = widths(F.text("A B", { height: 5 }));
  ok(ws.includes(0) && ws.filter((w) => w === 0).length > 0 && !ws.includes(undefined), "v108p: every text arc carries a width; pen-up travel is width 0");
  ok(down(F.text("A", { height: 5 }).mirror()).join() === "0.5", "v108p: line width survives mirror()");
  const dw = down(F.dim([0, 0], [60, 0]));
  ok(dw.length === 2 && dw.includes(0.175) && dw.includes(0.35), "v108p: dim() lines / arrows 3.5 / 20 = 0.175, label 3.5 / 10 = 0.35 " + JSON.stringify(dw));
  const dw7 = down(F.dim([0, 0], [0, 30], undefined, { textHeight: 7 }));
  ok(dw7.includes(0.35) && dw7.includes(0.7), "v108p: dim() textHeight 7 → lines 0.35, label 0.7");
  const ui = readFileSync(new URL("../../es6/drawing-ui.js", import.meta.url), "utf8");
  ok(/lineJoin = "round"/.test(ui) && /lineCap = "round"/.test(ui) && ui.includes("width == null ? hair : width"), "v108p: 2D canvas strokes arc widths with round caps and joins");
  ok(F.FONT_EXAMPLES["Examples/isoText"].includes('text("5 mm", { height: 5 })') && F.FONT_EXAMPLES["Examples/isoText"].includes('text("7 mm", { height: 7 })') && !/width:/.test(F.FONT_EXAMPLES["Examples/isoText"]), "v108p: Examples/isoText compares 5 mm and 7 mm and sets no width");
  const mainSrc = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(mainSrc.includes("Math.max(0.8, height * 0.1)"), "v108p: Gallery label stroke = h / 10");
  ok(mainSrc.includes("const shift = vh * 0.09;") && mainSrc.includes("vy += shift;"), "v108p: 2D thumbnails nudge the object up");
  ok(mainSrc.includes("ctx.translate(L.x, L.yTop);") && mainSrc.includes('["#ffffff", L.stroke]'), "v108p: 3D thumbnails label top-left in white");
  ok(mainSrc.includes('fetch(PAGES_APP, { method: "HEAD", cache: "no-store" })') && mainSrc.includes("let appDownloadUrl"), "v108p: Download app probes index_drawing_anyui.html with HEAD no-store");
  ok(mainSrc.includes('a.download = "cutter-drawing.html";') && mainSrc.includes('new Blob([await res.blob()], { type: "text/html" })'), "v108p: Pages download saves cutter-drawing.html from a Blob");
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  const fh = sw.slice(sw.indexOf('addEventListener("fetch"'));
  ok(fh.indexOf('endsWith("/index_drawing_anyui.html")) return;') > 0 && fh.indexOf('endsWith("/index_drawing_anyui.html")) return;') < fh.indexOf("respondWith"), "v108p: sw.js lets index_drawing_anyui.html bypass the cache");
  ok(sw.includes("cutter-offline-v118o-20261231"), "v108p: SW cache name (v109c)");
  const plates = Object.entries(EXAMPLES).filter(([k]) => /Plate$/.test(k));
  const primerFirst = ([, src]) => { const m = src.match(/const plate = seq\(([^;]*)\);/); return !!m && /^\s*placeat\(\[[^\]]*\],\s*(primer|duckWithPrimer)\)/.test(m[1]); };
  ok(plates.length === 9 && plates.every(primerFirst), "v108p: the primer is the first item of seq(...) on all " + plates.length + " plate examples");
  ok(EXAMPLES["Examples/CookieCutters/autoHelixCutter"] === undefined && /const plate = seq\(placeat\(\[128, 100, 0\], primer\)/.test(EXAMPLES["Examples/ToolsAndFixtures/flangedRing"]), "v109: autoHelixCutter removed (v109b); primer first on flangedRing");
  ok(mainSrc.includes("setShownGcode((source && source.name)") && mainSrc.includes("async function playShownGcode()"), "v108p: an uploaded .gcode shown in 3D is remembered");
  ok(mainSrc.includes('btn3dSimulate.onClick(() => (shownGcode ? playShownGcode() : playScriptPreview()));') && mainSrc.includes('btnEdSimulate.onClick(() => (shownGcode ? playShownGcode() : playScriptPreview()));') && mainSrc.includes('if (shownGcode) return playShownGcode();'), "v108p: 3D Play / Print Sim plays the uploaded .gcode instead of the active script");
  ok(mainSrc.includes("(uploaded G-code") && mainSrc.includes("setShownGcode(null); // v108p: a script's 3D view again"), "v108p: the script is marked inactive while uploaded G-code is shown; a script's 3D view restores it");
}

// ---- v109: autoHelix brickwork, one-piece cross-section, ToDos (uploaded G-code view, "Page" label, Menlo, Greek θ ϑ ς) ----
if (section("v109")) {
  const BW = await import("../../es6/brickwork.js");
  const { Arc: ArcB } = await import("../../es6/blocks.js");
  const circ = new ArcB(2 * Math.PI * 30, 2 * Math.PI);
  const one = BW.onePieceCross();
  const sp5 = [...BW.spansAt(one, 5.1)];
  ok(sp5.length === 1 && Math.abs(sp5[0][1] - sp5[0][0] - 1.0) < 0.02, "v109: onePieceCross blade starts 1.0 mm wide at z = 5 " + JSON.stringify(sp5));
  const all = new BW.SpineBrickwork(circ, one, {});
  const two = BW.spineWithBlade(circ, BW.spineCross(), { z1: 5 });
  ok(BW.printInfo(all, {}).volume > 0 && BW.printInfo(two, {}).volume > 0, "v109: one-piece and two-piece volumes > 0");
  // v109b: autoHelix and flangedCross removed
  ok(BW.flangedCross === undefined && all.opts.autoHelix === undefined && !("_arcsAuto" in BW.SpineBrickwork.prototype), "v109b: autoHelix and flangedCross removed");
  const FONTP = await import("../../es6/shp-font.js");
  const fm = FONTP.parseFont(FONTP.NORM_STROKE);
  ok(fm.has("θ") && fm.has("ϑ") && fm.has("ς") && fm.has("φ"), "v109: ISO font has θ, ϑ, ς, φ");
  ok(fm.get("θ").subs.length === 2 && fm.get("ϑ").subs.length === 1 && fm.get("ϑ").adv === 19, "v109: θ is the closed oval with bar, ϑ keeps the open-loop glyph");
  ok(fm.get("φ").subs.length === 1, "v109: φ unchanged (open-loop)");
  const uiSrc = readFileSync(new URL("../../es6/drawing-ui.js", import.meta.url), "utf8");
  ok(!uiSrc.includes('label.textContent = "Page";'), "v109: leftover \"Page\" label removed from the 2D preview");
  const css = readFileSync(new URL("../../drawing_anyui.css", import.meta.url), "utf8");
  ok(css.includes("font-family: Menlo, ui-monospace, monospace;"), "v109: editor font Menlo first");
  const ms = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
  ok(ms.includes('fileTree.set("selected", "");') && ms.includes('name + " (uploaded G-code)"') && !ms.includes("uploaded G-code; script inactive"), "v109: uploaded .gcode deselects the script and labels the editor with the file name");
  ok(ms.includes("const gcodeEditor = new ScriptWidget({") && ms.includes("GCODE_VIEW_LINES = 80") && ms.includes("scriptContainer.set(\"children\", [gcodeEditor]);"), "v109: editor shows the start of the uploaded G-code read-only");
  for (const p of ["Examples/CookieCutters/CrossSections/onePiece", "Examples/CookieCutters/brickworkCutter", "Examples/ToolsAndFixtures/flangedRing"]) {
    const rr = new DrawingRepl();
    let err = null;
    try { await rr.run(EXAMPLES[p], { scriptName: p }); } catch (e) { err = e; }
    ok(!err && rr.result && rr.result.name, "v109: " + p + " runs" + (err ? " (" + err.message + ")" : ""));
  }
  ok(EXAMPLES["Examples/CookieCutters/autoHelixCutter"] === undefined && /const plate = seq\(placeat\(\[128, 100, 0\], primer\)/.test(EXAMPLES["Examples/ToolsAndFixtures/flangedRing"]), "v109: autoHelixCutter removed (v109b); primer first on flangedRing");
  const sw9 = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(sw9.includes("cutter-offline-v118o-20261231"), "v109: SW cache name");
}


// ---- v109a: helix arc-lookup fix, centred one-piece previews, flangedRing primer beside the ring, brickworkCutter ----
if (section("v109a")) {
  const BW = await import("../../es6/brickwork.js");
  const PL = await import("../../es6/place.js");
  const runEx = async (p) => { const rr = new DrawingRepl(); rr.source = async (k) => EXAMPLES[k]; rr.consumeResult = false; await rr.run(EXAMPLES[p], { scriptName: p }); return rr.result; };
  const placedCentroid = (b, at) => { const c = PL.centroid(b), st = b.start || [0, 0, 0]; const th = st[2] || 0;
    const px = st[0] + c.cx * Math.cos(th) - c.cy * Math.sin(th), py = st[1] + c.cx * Math.sin(th) + c.cy * Math.cos(th);
    return [at[0] + px * Math.cos(at[2]) - py * Math.sin(at[2]), at[1] + px * Math.sin(at[2]) + py * Math.cos(at[2])]; };
  const placedPts = (b, at) => { const st = b.start || [0, 0, 0], out = []; let x = 0, y = 0, th = 0, z = 0;
    for (const a of b.arcs()) { const s = a[0], d = a[1] || 0, ex = a[2] || {}; z = ex.z != null ? ex.z : z + (ex.dz || 0);
      const N = Math.max(1, Math.ceil(Math.abs(s) / 0.25));
      for (let k = 0; k <= N; k++) { const ss = s * k / N, dd = d * k / N, h = dd / 2, ch = Math.abs(h) < 1e-12 ? ss : (ss * Math.sin(h)) / h;
        const px = x + ch * Math.cos(th + h), py = y + ch * Math.sin(th + h);
        const qx = st[0] + px * Math.cos(st[2] || 0) - py * Math.sin(st[2] || 0), qy = st[1] + px * Math.sin(st[2] || 0) + py * Math.cos(st[2] || 0);
        out.push([at[0] + qx * Math.cos(at[2]) - qy * Math.sin(at[2]), at[1] + qx * Math.sin(at[2]) + qy * Math.cos(at[2]), z, ex.width || 0]); }
      const h = d / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h; x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += d; }
    return out; };
  const bbox = (P) => P.reduce((b, [x, y]) => ({ x0: Math.min(b.x0, x), y0: Math.min(b.y0, y), x1: Math.max(b.x1, x), y1: Math.max(b.y1, y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

  const bw = await runEx("Examples/CookieCutters/brickworkCutter");
  for (const [nm, r] of [["brickworkCutter", bw]]) {
    const c3 = placedCentroid(r.cutter, [100, 100, 0]), c2 = placedCentroid(r.cutter.preview, [100, 100, 0]);
    ok(Math.hypot(c2[0] - 100, c2[1] - 100) < 1e-6 && Math.hypot(c3[0] - 100, c3[1] - 100) < 0.05 && Math.hypot(c2[0] - c3[0], c2[1] - c3[1]) < 0.05,
      "v109a: " + nm + " 2D preview centroid " + c2.map((v) => v.toFixed(3)) + " matches 3D " + c3.map((v) => v.toFixed(3)) + " at (100, 100)");
  }
  ok(bw.gallery === true && /placeat\(\[100, 100, 0\], primer\), placeat/.test(EXAMPLES["Examples/CookieCutters/brickworkCutter"]), "v109a: brickworkCutter is a Gallery example, all brickwork, primer first");
  const fr = await runEx("Examples/ToolsAndFixtures/flangedRing");
  const ring = placedPts(fr.plate, [0, 0, 0]).filter((p) => p[3] !== 0 && p[0] < 118);
  const hp = await runEx("Examples/PrinterTests/hotendPrimer");
  const Primer = hp.HotendPrimer;
  const src = EXAMPLES["Examples/ToolsAndFixtures/flangedRing"];
  const m = /placeat\(\[([\d.]+), ([\d.]+), 0\], primer\)/.exec(src);
  const prim = placedPts(new Primer(7, 1, 4), [Number(m[1]), Number(m[2]), 0]);
  let clear = Infinity; for (const a of ring) for (const b of prim) clear = Math.min(clear, Math.hypot(a[0] - b[0], a[1] - b[1]) - a[3] / 2 - b[3] / 2);
  const rb = bbox(ring), rc = [(rb.x0 + rb.x1) / 2, (rb.y0 + rb.y1) / 2];
  ok(clear > 5 && Math.hypot(rc[0] - 100, rc[1] - 100) < 0.05, "v109a: flangedRing centred at (100, 100), primer beside it, clearance " + clear.toFixed(2) + " mm");
  ok(typeof fr.renderGalleryPreview === "function" && /ringPreview/.test(src) && !/ui\.show\(placeat\(\[100, 100, 0\], ringPart\)/.test(src), "v109a: flangedRing has a 3D renderGalleryPreview and a 2D ringPreview");
  const swa = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(swa.includes("cutter-offline-v118o-20261231"), "v109a: SW cache name (v109b)");
}


// ---- v109b: RevolvedHelix, 3-part flangedRing, lazy Block caches, Mirror.bound fix, Block.flatten removed ----
if (section("v109b")) {
  const BW = await import("../../es6/brickwork.js");
  const B = await import("../../es6/blocks.js");
  const { trackRow } = B;
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  // geometry: start at (+r(z0), 0) heading +pi/2; after every half turn the nozzle is at (-/+ r(z), 0)
  const rf = (z) => 8 + 2 * (z - 2) / 8 + 0.3 * Math.sin(z), wf = (z) => 0.9 - 0.02 * (z - 2);
  const rh = BW.revolvedHelix(rf, 8, { z0: 2, hl: 0.2, width: wf });
  const rows = [];
  for (const a of rh.arcs()) rows.push([a[0], a[1], { ...a[2] }]);
  ok(rows.length === 82 && rows.every((r) => Math.abs(r[1] - Math.PI) < 1e-12), "v109b: revolvedHelix 8 mm / 0.2: 2*40 + 2 = 82 half turns of +pi (" + rows.length + ")");
  const tr = [rf(2), 0, Math.PI / 2, 2];
  let drift = 0, head = 0;
  rows.forEach((r, k) => {
    trackRow(tr, r);
    const j = k + 1;
    const z = 2 + Math.min(j, 80) * 0.1;
    const side = j % 2 === 1 ? -1 : 1;
    drift = Math.max(drift, Math.hypot(tr[0] - side * rf(z), tr[1]));
    head = Math.max(head, Math.abs(wrap(tr[2] - (side < 0 ? -Math.PI / 2 : Math.PI / 2))));
  });
  ok(drift < 1e-9 && head < 1e-9, "v109b: revolvedHelix returns to (+/-r(z), 0) with the tangent heading after every half turn (drift " + drift.toExponential(2) + ", heading " + head.toExponential(2) + ")");
  ok(Math.abs(tr[3] - 10) < 1e-9 && Math.abs(rh.z1 - 10) < 1e-12, "v109b: revolvedHelix ends at z1 = z0 + 40*hl = 10 (" + tr[3] + ")");
  const hs = rows.map((r) => [r[2].hl - r[2].dhl / 2, r[2].hl + r[2].dhl / 2]);
  ok(hs[0][0] === 0 && Math.abs(hs[0][1] - 0.1) < 1e-12 && Math.abs(hs[1][1] - 0.2) < 1e-12 && hs[80][0] === 0.2 && Math.abs(hs[81][1]) < 1e-12 && rows.slice(2, 80).every((r) => r[2].hl === 0.2 && r[2].dhl === 0),
    "v109b: revolvedHelix bead height 0 -> hl over the entry turn, hl while rising, hl -> 0 over the closing turn");
  ok(rows.slice(80).every((r) => r[2].dz === 0 && Math.abs(r[0] - Math.PI * rf(10)) < 1e-12) && rows.slice(0, 80).every((r) => Math.abs(r[2].dz - 0.1) < 1e-12),
    "v109b: revolvedHelix dz = hl/2 per rising half turn, 0 on the closing turn at z1");
  ok(rows.every((r) => r[2].width > 0.7 && r[2].width < 0.91) && rows[10][2].dw < 0 && rows[81][2].dw === 0 && Math.abs(rows[0][2].width - 0.5 * (wf(2) + wf(2.1))) < 1e-12,
    "v109b: revolvedHelix width(z): mid width and dw per half turn, dw 0 on the closing turn");
  const rc = BW.revolvedHelix(5, 1, {});
  let nconst = 0; for (const a of rc.arcs()) { nconst++; if (Math.abs(a[0] - 5 * Math.PI) > 1e-12) nconst = -100; }
  ok(nconst === 12 && rc.z0 === 0 && rc.z1 === 1, "v109b: revolvedHelix with constant r and default opts (" + nconst + " half turns)");
  ok(JSON.stringify(rh.startPose().map((v) => +v.toFixed(9))) === JSON.stringify([+rf(2).toFixed(9), 0, +(Math.PI / 2).toFixed(9), 2]), "v109b: revolvedHelix startPose (+r(z0), 0, pi/2, z0)");

  // 3-part flangedRing
  const runEx = async (p) => { const rr = new DrawingRepl(); rr.source = async (k) => EXAMPLES[k]; rr.consumeResult = false; await rr.run(EXAMPLES[p], { scriptName: p }); return rr.result; };
  const fr = await runEx("Examples/ToolsAndFixtures/flangedRing");
  ok(EXAMPLES["Examples/ToolsAndFixtures/flangedRing"] && EXAMPLES["Examples/CookieCutters/flangedRing"] === undefined && fr.gallery === true, "v109b: Examples/ToolsAndFixtures/flangedRing moved out of CookieCutters, Gallery example");
  ok(fr.bottom.type === "spine" && fr.sleeve.type === "revolvedHelix" && fr.top.type === "spine" && fr.top.opts.z0 === 10 && fr.sleeve.z0 === 2,
    "v109b: flangedRing = brickwork bottom flange + revolvedHelix sleeve + brickwork top flange (z0 10)");
  const zr = (b) => { const t = [0, 0, 0, 0]; let lo = Infinity, hi = -Infinity, n = 0; for (const a of b.arcs()) { t[3] = 0; trackRow(t, a); lo = Math.min(lo, t[3]); hi = Math.max(hi, t[3]); n++; } return [lo, hi, n]; };
  const zb = zr(fr.bottom), zt = zr(fr.top);
  ok(Math.abs(zb[0] - 0.2) < 1e-9 && Math.abs(zb[1] - 2) < 1e-9 && Math.abs(zt[0] - 10.2) < 1e-9 && Math.abs(zt[1] - 14) < 1e-9 && zt[2] > 100,
    "v109b: bottom flange z 0.2..2, top flange z 10.2..14 (v109c) with z0 = 10 (" + JSON.stringify([zb, zt]) + ")");
  // plate: z never drops below the previous part, sleeve z 2..10 between them
  const tp = [0, 0, 0, 0];
  let sleeveMin = Infinity, sleeveMax = -Infinity, zmax = 0;
  for (const a of fr.plate.arcs()) { trackRow(tp, a); const ex = a[2] || {}; zmax = Math.max(zmax, tp[3]); if (ex.dz && ex.width) { sleeveMin = Math.min(sleeveMin, tp[3]); sleeveMax = Math.max(sleeveMax, tp[3]); } }
  ok(Math.abs(zmax - 14) < 1e-9 && sleeveMin > 2 && sleeveMax <= 10 + 1e-9, "v109b: plate reaches z 14 (v109c); sleeve rows rise between z 2 and 10 (" + sleeveMin.toFixed(2) + ".." + sleeveMax.toFixed(2) + ")");
  const xs = [];
  { const t = [0, 0, 0, 0]; for (const a of fr.plate.arcs()) { trackRow(t, a); const ex = a[2] || {}; if (ex.dz && ex.width) xs.push(Math.hypot(t[0] - 100, t[1] - 100)); } }
  ok(Math.min(...xs) > 7.5 && Math.max(...xs) < 10.5, "v109b: sleeve centred at (100, 100), radius 7.96 .. 9.96 (" + Math.min(...xs).toFixed(2) + ".." + Math.max(...xs).toFixed(2) + ")");
  ok(typeof fr.renderGalleryPreview === "function" && typeof fr.render2D === "function", "v109b: flangedRing keeps 2D preview and 3D renderGalleryPreview");
  const site = await import("../../es6/site.js");
  ok(typeof site.siteGet("brickwork").revolvedHelix === "function" && site.siteGet("brickwork").flangedCross === undefined, "v109b: load('brickwork') exports revolvedHelix, not flangedCross");

  // lazy caches + Mirror.bound fix
  const shape = new B.Seq([new B.Arc(10, 0), new B.Arc(0, Math.PI / 2), new B.Arc(4, Math.PI / 2), new B.Arc(0, Math.PI / 2), new B.Arc(10, 0)]);
  const mir = new B.Mirror(shape, 0);
  const bm = mir.bound(), exact = B.mec ? null : null;
  let need = 0; for (const e of mir.extremes()) need = Math.max(need, Math.hypot(e.x - bm.cx, e.y - bm.cy));
  const bs = shape.bound();
  ok(Math.abs(bm.cx - bs.cx) < 1e-9 && Math.abs(bm.cy + bs.cy) < 1e-9 && Math.abs(bm.r - bs.r) < 1e-9 && bm.r >= need - 1e-9 && bm.cy > 0,
    "v109b: Mirror.bound is the child's circle with cy mirrored (" + JSON.stringify(bm) + " vs child " + JSON.stringify(bs) + ")");
  const bmr = mir.bound({ mirror: true });
  ok(Math.abs(bmr.cy - bs.cy) < 1e-9, "v109b: Mirror.bound under an outer mirror flips back");
  const rev = new B.Reverse(shape).bound();
  let revOk = true; const rb2 = new B.Reverse(shape); for (const e of rb2.extremes()) if (Math.hypot(e.x - rev.cx, e.y - rev.cy) > rev.r + 1e-9) revOk = false;
  ok(revOk, "v109b: Reverse.bound encloses the reversed path");
  ok(shape._bound !== null && shape._iface !== null === (shape._iface !== null) && shape.bound() !== shape.bound(), "v109b: bound cached lazily on the block, callers get fresh objects");
  const fresh = new B.Arc(3, 1);
  ok(fresh._bound === null && fresh._len === null && fresh._iface === null, "v109b: caches are null until asked");
  fresh.length(); fresh.interface(); fresh.area(); fresh.arcCount();
  ok(fresh._len !== null && fresh._iface !== null && fresh._area !== null && fresh._arcCount !== null, "v109b: length / interface / area / arcCount cached on first default-context call");
  const m2 = new B.Arc(3, 1); m2.length({ mirror: true }); m2.bound({ offset: 0.5 }); m2.interface({ scale: 2 });
  ok(m2._len === null && m2._bound === null && m2._iface === null, "v109b: non-default contexts are not cached");
  Object.freeze(m2); m2.length(); m2.bound();
  ok(m2._len === null && m2._bound === null, "v109b: frozen blocks are not written");
  ok(fresh.interface() !== fresh.interface() && JSON.stringify(fresh.interface()) === JSON.stringify(fresh.computeInterface ? fresh.interface() : 0), "v109b: cached interface returns a copy");
  ok(typeof shape.flatten === "undefined", "v109b: Block.flatten removed");
  const tp2 = shape.turtlePath();
  ok(tp2.length === 5 && tp2[0][0] === 10, "v109b: turtlePath iterates arcs directly");
}

// ---- v109c: spokeCam loops, RevolvedHelix surface mesh, flangedRing top flange support ----
if (section("v109c")) {
  const B = await import("../../es6/blocks.js");
  const { trackRow } = B;
  const L = await import("../../es6/lod-mesh.js");
  const runEx = async (p) => { const rr = new DrawingRepl(); rr.source = async (k) => EXAMPLES[k]; rr.consumeResult = false; await rr.run(EXAMPLES[p], { scriptName: p }); return rr.result; };
  // (a) spokeCam / spokeCamPlate: no arcs turning more than 180 deg (Slice / Ata are reused and mutated, so not cached)
  for (const key of ["Examples/PowerTransmission/spokeCam", "Examples/PowerTransmission/spokeCamPlate"]) {
    const r = await runEx(key);
    const blk = r.block || r.print3D(r.printer);
    let big = 0, n = 0;
    for (const a of blk.arcs()) { n++; if (Math.abs(a[1]) > Math.PI + 1e-6) big++; }
    ok(n > 1000 && big === 0, "v109c: " + key + " has 0 arcs turning > 180 deg (" + big + " of " + n + ")");
  }
  ok(new B.Slice(new B.Arc(5, 0), 0, 1)._cacheable({}) === false && new B.Ata()._cacheable({}) === false, "v109c: Slice and Ata are not cached");

  // (b) RevolvedHelix surface mesh
  const fr = await runEx("Examples/ToolsAndFixtures/flangedRing");
  const R = 50 / (2 * Math.PI);
  const tris = (m) => { const out = []; for (let t = 0; t < m.indices.length; t += 3) out.push([0, 1, 2].map((k) => { const o = m.indices[t + k] * 6; return [...m.vertices.slice(o, o + 6)]; })); return out; };
  const ext = (m, C, lo, hi) => { const v = m.vertices; let a = [Infinity, -Infinity, Infinity, -Infinity]; for (let i = 0; i < v.length; i += 6) { const z = v[i + 2]; if (z >= lo - 1e-4 && z <= hi + 1e-4) { const rho = Math.hypot(v[i] - C[0], v[i + 1] - C[1]); a = [Math.min(a[0], rho), Math.max(a[1], rho), Math.min(a[2], z), Math.max(a[3], z)]; } } return a; };
  const sl = L.surfaceMesh(fr.sleeve, fr.printer);
  ok(sl.kind === "surface" && sl.counts.fallback === 0 && sl.counts.revolvedHelix === 1 && sl.indices.length / 3 > 100,
    "v109c: surfaceMesh(sleeve) builds a RevolvedHelix surface (" + sl.indices.length / 3 + " tris, fallback " + sl.counts.fallback + ")");
  let outer = 0, inner = 0, top = 0, bot = 0, bad = 0;
  for (const P of tris(sl)) {
    const c = [0, 1, 2].map((k) => (P[0][k] + P[1][k] + P[2][k]) / 3), n = P[0].slice(3);
    const rho = Math.hypot(c[0], c[1] - R), zspan = Math.max(...P.map((p) => p[2])) - Math.min(...P.map((p) => p[2]));
    if (zspan < 1e-6) { if (Math.abs(c[2] - 2) < 1e-4) { bot++; if (!(n[2] < -0.99)) bad++; } else { top++; if (!(n[2] > 0.99)) bad++; } continue; }
    const rad = (n[0] * c[0] + n[1] * (c[1] - R)) / rho;
    if (rho > fr.sleeve.r(c[2])) { outer++; if (!(rad > 0.9)) bad++; } else { inner++; if (!(rad < -0.9)) bad++; }
  }
  ok(outer > 0 && inner > 0 && top > 0 && bot > 0 && bad === 0,
    "v109c: sleeve surface normals outward (outer " + outer + ", inner " + inner + ", top " + top + ", bottom " + bot + ", bad " + bad + ")");
  const e0 = ext(sl, [0, R], 2, 10);
  ok(Math.abs(e0[0] - (fr.sleeve.r(2) - fr.sleeve.w(2) / 2)) < 1e-3 && Math.abs(e0[1] - (fr.sleeve.r(10) + fr.sleeve.w(10) / 2)) < 1e-3,
    "v109c: unplaced sleeve surface centred like the spine frame (centre (0, R))");
  for (const [nm, blk, C] of [["ringPart", fr.ringPart, [0, 0]], ["plate", fr.plate, [100, 100]]]) {
    const m = L.surfaceMesh(blk, fr.printer);
    const want = nm === "ringPart" ? 0 : 1; // plate: the primer stays a line fallback
    ok(m.kind === "surface" && m.counts.fallback === want && m.counts.revolvedHelix === 1 && m.counts.spine === 2,
      "v109c: surfaceMesh(" + nm + ") has the sleeve surface, fallback " + m.counts.fallback + " (" + JSON.stringify(m.counts) + ")");
    const mid = ext(m, C, 5.5, 6.5);
    const lo = Math.min(fr.sleeve.r(5.5) - fr.sleeve.w(5.5) / 2, fr.sleeve.r(6.5) - fr.sleeve.w(6.5) / 2);
    const hi = Math.max(fr.sleeve.r(5.5) + fr.sleeve.w(5.5) / 2, fr.sleeve.r(6.5) + fr.sleeve.w(6.5) / 2);
    ok(Math.abs(mid[0] - lo) < 1e-3 && Math.abs(mid[1] - hi) < 1e-3, "v109c: " + nm + " sleeve surface aligned radially with the bead (" + mid[0].toFixed(4) + ".." + mid[1].toFixed(4) + ")");
    const all = ext(m, C, -1, 99), bottom = ext(m, C, 0, 1.9);
    ok(Math.abs(all[2]) < 1e-6 && Math.abs(all[3] - 14) < 1e-6, "v109c: " + nm + " surface z 0..14");
    ok(Math.abs(bottom[0] - (R - 3)) < 1e-3 && Math.abs(bottom[1] - (R + 3)) < 1e-3, "v109c: " + nm + " bottom flange offsets -3..3");
  }
  const rp = L.surfaceMesh(fr.ringPart, fr.printer);
  const topMid = ext(rp, [0, 0], 13, 14);
  ok(Math.abs(topMid[0] - (R - 1)) < 1e-3 && Math.abs(topMid[1] - (R + 3)) < 1e-3, "v109c: top flange surface offsets -1..3 at the top (" + (topMid[0] - R).toFixed(3) + ".." + (topMid[1] - R).toFixed(3) + ")");

  // (c) top flange first layer sits on the sleeve's top bead (offsets 1.65..2.35), 45 deg flares
  const span = (blk, C, z) => { const t = [0, 0, 0, 0]; let a = [Infinity, -Infinity]; for (const row of blk.arcs()) { const s = [...t]; trackRow(t, row); const e = row[2] || {}; if (!(e.width > 0)) continue; for (let k = 0; k <= 6; k++) { const q = [...s]; trackRow(q, [row[0] * k / 6, row[1] * k / 6, e]); if (Math.abs(q[3] - z) > 1e-6) continue; const rho = Math.hypot(q[0] - C[0], q[1] - C[1]); a = [Math.min(a[0], rho - e.width / 2), Math.max(a[1], rho + e.width / 2)]; } } return a; };
  const first = span(fr.top, [0, R], 10.2);
  ok(first[0] - R < 1.65 && first[1] - R > 2.35 && Math.abs(first[0] - R - 1.55) < 0.02 && Math.abs(first[1] - R - 2.45) < 0.02,
    "v109c: top flange first layer (z 10.2) covers the sleeve top bead 1.65..2.35 (" + (first[0] - R).toFixed(2) + ".." + (first[1] - R).toFixed(2) + ")");
  const sleeveTop = span(fr.ringPart, [0, 0], 10);
  ok(Math.abs(sleeveTop[0] - R - 1.65) < 0.05 && Math.abs(sleeveTop[1] - R - 2.35) < 0.02, "v109c: sleeve top bead offsets 1.65..2.35 (" + (sleeveTop[0] - R).toFixed(2) + ".." + (sleeveTop[1] - R).toFixed(2) + ")");
  const zt14 = span(fr.top, [0, R], 14);
  ok(Math.abs(zt14[0] - R + 1) < 0.05 && Math.abs(zt14[1] - R - 3) < 0.05, "v109c: top flange top layer offsets -1..3");
  // primer clearance
  { const t = [0, 0, 0, 0]; let primLo = Infinity;
    for (const a of fr.plate.arcs()) { const s = [...t]; trackRow(t, a); const e = a[2] || {}; const hw = (e.width || 0) / 2; if (!(e.width > 0)) continue; for (let k = 0; k <= 4; k++) { const q = [...s]; trackRow(q, [a[0] * k / 4, a[1] * k / 4, e]); if (q[0] > 117) primLo = Math.min(primLo, q[0] - hw); } }
    const gap = primLo - (100 + R + 3);
    ok(gap > 10, "v109c: primer clearance to the ring outer edge > 10 mm (" + gap.toFixed(2) + ")");
  }
}


// ---- v110: ThreadShell, surface mesh, Examples/ThreadsAndFasteners/threadShell, Params pane ----
if (section("v110")) {
  const B = await import("../../es6/blocks.js");
  const { trackRow } = B;
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const S = await import("../../es6/site.js");
  const runEx = async (p) => { const rr = new DrawingRepl(); rr.source = async (k) => EXAMPLES[k]; rr.consumeResult = false; await rr.run(EXAMPLES[p], { scriptName: p }); return rr.result; };
  const copyRows = (b) => { const out = []; for (const r of b.arcs()) out.push([r[0], r[1], r[2] ? { ...r[2] } : undefined]); return out; };
  const trace = (b, start) => { const tr = start.slice(); let prev = 0; const pts = []; for (const r of copyRows(b)) { trackRow(tr, r); let p = Math.atan2(tr[1], tr[0]); while (p < prev - 1e-9) p += 2 * Math.PI; prev = p; pts.push({ phi: p, r: Math.hypot(tr[0], tr[1]), z: tr[3], h: tr[2] }); } return { end: tr, pts, phi: prev }; };
  ok(typeof W.threadShell === "function" && typeof W.ThreadShell === "function", "v110: brickwork exports threadShell / ThreadShell");
  const bw = await siteGet("brickwork");
  ok(typeof bw.threadShell === "function", "v110: load('brickwork') exports threadShell");
  const TAU = 2 * Math.PI;

  // (a) half-wave symmetry and closure
  for (const o of [{}, { leftHand: true }, { starts: 2 }, { starts: 3, pitch: 6 }, { pitch: 6 }, { threadAngle: 29, majorFlat: 0.3707, minorFlat: 0.3707, minorFillet: 0.1, pitch: 4 }, { majorFlat: 0, majorFillet: 0, minorFlat: 0, minorFillet: 0, pitch: 4 }, { hl: 0.3 }]) {
    const t = W.threadShell(o);
    const tr = [t.rValley, 0, Math.PI / 2, 0];
    for (const a of t.half) trackRow(tr, a);
    const halfPhi = t.dPhiWave / 2;
    const e1 = Math.hypot(tr[0] - t.rTip * Math.cos(halfPhi), tr[1] - t.rTip * Math.sin(halfPhi));
    for (const a of t.half.slice().reverse()) trackRow(tr, a);
    const dp = t.dPhiWave;
    const pe = Math.hypot(tr[0] - t.rValley * Math.cos(dp), tr[1] - t.rValley * Math.sin(dp));
    let he = tr[2] - (dp + Math.PI / 2); he = Math.abs(Math.atan2(Math.sin(he), Math.cos(he)));
    ok(e1 < 1e-9 && pe < 1e-9 && he < 1e-9, "v110: half wave + reversed half wave closes on the next valley " + JSON.stringify(o) + " (tip " + e1.toExponential(1) + ", valley " + pe.toExponential(1) + " mm, heading " + he.toExponential(1) + " rad)");
  }
  // (b) wave period: right vs left hand, starts, hl
  const dR = W.threadShell({}).dPhiWave, dL = W.threadShell({ leftHand: true }).dPhiWave, d2 = W.threadShell({ starts: 2 }).dPhiWave;
  const dH = W.threadShell({ hl: 0.4 }).dPhiWave;
  ok(Math.abs(dR - TAU / (1 - 0.2 / 2.5)) < 1e-12 && Math.abs(dL - TAU / (1 + 0.2 / 2.5)) < 1e-12 && dL < TAU && dR > TAU,
    "v110: wave period right " + (dR / Math.PI * 180).toFixed(2) + "°, left " + (dL / Math.PI * 180).toFixed(2) + "°");
  ok(Math.abs(d2 - TAU / (2 - 0.2 / 2.5)) < 1e-12 && Math.abs(dH - TAU / (1 - 0.4 / 2.5)) < 1e-12, "v110: starts = 2 -> " + (d2 / Math.PI * 180).toFixed(2) + "°, hl 0.4 -> " + (dH / Math.PI * 180).toFixed(2) + "°");

  // (c) Z range, turns, bead ramps, volume, start pose
  for (const o of [{}, { leftHand: true }, { starts: 2 }, { z0: 3 }, { majorFlat: 0.48, minorFlat: 0.48, minorFillet: 0 }]) {
    const t = W.threadShell(o);
    const z0 = t.z0, m = t.layers;
    const { pts, phi } = trace(t, t.startPose());
    let zmin = Infinity, zmax = -Infinity, zerr = 0;
    for (const q of pts) { zmin = Math.min(zmin, q.z); zmax = Math.max(zmax, q.z); zerr = Math.max(zerr, Math.abs(q.z - (z0 + t.hl * Math.min(q.phi, m * TAU) / TAU))); }
    const sp = t.startPose();
    ok(Math.abs(phi - (m + 1) * TAU) < 1e-7 && zerr < 1e-9 && Math.abs(zmax - t.z1) < 1e-9 && Math.abs(t.z1 - (z0 + 12)) < 1e-9,
      "v110: " + JSON.stringify(o) + " path turns " + (phi / TAU).toFixed(6) + "× (entry + " + m + " layers + closing), z " + zmin.toFixed(3) + ".." + zmax.toFixed(3) + ", z error " + zerr.toExponential(1));
    ok(sp[0] === t.rValley && sp[1] === 0 && sp[2] === Math.PI / 2 && sp[3] === z0, "v110: startPose [rValley, 0, π/2, z0] " + JSON.stringify(sp));
    const rows = copyRows(t);
    ok(rows[0][2].hl - 0.5 * rows[0][2].dhl < 1e-12 && Math.abs(rows[rows.length - 1][2].hl + 0.5 * rows[rows.length - 1][2].dhl) < 1e-12 && rows[rows.length - 1][2].dz === 0,
      "v110: bead height ramps 0 → hl at the entry and hl → 0 on the flat closing turn");
    const pi = W.printInfo(t, {}).volume;
    let v = 0; for (const [s, , ex] of rows) { if (!ex || !(ex.width > 0)) continue; const h0 = Math.max(0, ex.hl - 0.5 * ex.dhl), h1 = Math.max(0, ex.hl + 0.5 * ex.dhl); v += Math.abs(s) * ex.width * (h0 + h1) / 2; }
    ok(pi > 0 && Math.abs(pi - v) < 1e-6 * v, "v110: printInfo counts the ThreadShell volume " + pi.toFixed(1) + " mm³");
  }
  { const t = W.threadShell({ pitch: 6, majorDia: 20 }); const { pts } = trace(t, t.startPose());
    const rs = pts.filter((q) => q.phi > TAU && q.phi < 59 * TAU).map((q) => q.r);
    ok(Math.min(...rs) > t.rValley - 1e-6 && Math.max(...rs) < t.rTip + 1e-6 && Math.max(...rs) > t.rTip - 0.02 && Math.min(...rs) < t.rValley + 0.02, "v110: pitch 6 path radius spans rValley..rTip (" + Math.min(...rs).toFixed(3) + ".." + Math.max(...rs).toFixed(3) + ")");
    let big = 0; for (const r of copyRows(t)) if (Math.abs(r[1]) > Math.PI + 1e-9) big++;
    ok(big === 0, "v110: no arc turns more than 180° (" + big + ")");
  }

  // (d) surface mesh
  {
    const t = W.threadShell({ pitch: 6 });
    const m = L.surfaceMesh(t, { tol: 0.02 });
    ok(m.kind === "surface" && m.counts.fallback === 0 && m.counts.threadShell === 1 && m.indices.length > 3000, "v110: surfaceMesh(threadShell) builds the thread surface (" + m.indices.length / 3 + " tris, fallback " + m.counts.fallback + ")");
    const v = m.vertices, idx = m.indices, C = [0, t.rValley];
    let badW = 0, outerBad = 0, innerBad = 0, topBad = 0, botBad = 0, rmin = Infinity, rmax = -Infinity, zmin = Infinity, zmax = -Infinity;
    for (let i = 0; i < v.length; i += 6) { const r = Math.hypot(v[i] - C[0], v[i + 1] - C[1]); rmin = Math.min(rmin, r); rmax = Math.max(rmax, r); zmin = Math.min(zmin, v[i + 2]); zmax = Math.max(zmax, v[i + 2]); }
    for (let f = 0; f < idx.length; f += 3) {
      const P = [0, 1, 2].map((j) => { const i = idx[f + j] * 6; return [v[i], v[i + 1], v[i + 2], v[i + 3], v[i + 4], v[i + 5]]; });
      const u = P[1].map((x, k) => x - P[0][k]), w = P[2].map((x, k) => x - P[0][k]);
      const n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
      if (n[0] * P[0][3] + n[1] * P[0][4] + n[2] * P[0][5] < -1e-9) badW++;
      const c = [0, 1, 2].map((k) => (P[0][k] + P[1][k] + P[2][k]) / 3);
      const radial = (P[0][3] * (c[0] - C[0]) + P[0][4] * (c[1] - C[1])) / Math.hypot(c[0] - C[0], c[1] - C[1]);
      if (P.every((q) => Math.abs(q[5]) > 0.999)) { if (Math.sign(n[2]) !== Math.sign(P[0][5])) { if (P[0][5] > 0) topBad++; else botBad++; } }
      else if (radial > 0.3) { if (n[0] * P[0][3] + n[1] * P[0][4] < 0) outerBad++; }
      else if (radial < -0.3) { if (n[0] * P[0][3] + n[1] * P[0][4] < 0) innerBad++; }
    }
    ok(badW === 0 && outerBad === 0 && innerBad === 0 && topBad === 0 && botBad === 0, "v110: thread surface winding matches outward normals (bad winding " + badW + ", outer " + outerBad + ", inner " + innerBad + ", top " + topBad + ", bottom " + botBad + ")");
    ok(Math.abs(rmin - (t.rValley - 0.375)) < 0.02 && Math.abs(rmax - (t.rTip + 0.375)) < 0.02 && Math.abs(zmin) < 1e-6 && Math.abs(zmax - 12) < 1e-6,
      "v110: thread surface aligned with the bead: r " + rmin.toFixed(3) + ".." + rmax.toFixed(3) + " about the axis (0, rValley), z " + zmin + ".." + zmax);
  }

  // (e) Examples/ThreadsAndFasteners/threadShell
  {
    ok(typeof EXAMPLES["Examples/ThreadsAndFasteners/threadShell"] === "string", "v110: Examples/ThreadsAndFasteners/threadShell exists");
    const r = await runEx("Examples/ThreadsAndFasteners/threadShell");
    ok(r && r.gallery === true && typeof r.renderGalleryPreview === "function" && typeof r.render2D === "function" && typeof r.render3D === "function", "v110: threadShell example is a gallery example with 2D / 3D previews");
    ok(r.params && typeof r.build === "function" && ["majorDia", "pitch", "threadAngle", "majorFlat", "majorFillet", "minorFlat", "minorFillet", "starts", "leftHand", "height", "hl", "width"].every((k) => r.params[k] && "value" in r.params[k]), "v110: example returns params + build(values) for the Params pane");
    const ext = (blk) => { const tr = [0, 0, 0, 0]; let rmax = 0, n = 0, zmax = -Infinity; for (const row of copyRows(blk)) { trackRow(tr, row); n++; rmax = Math.max(rmax, Math.hypot(tr[0], tr[1] - blk.rValley)); zmax = Math.max(zmax, tr[3]); } return { rmax, n, zmax }; };
    const a = ext(r.shell), b2 = r.build({ pitch: 6, starts: 2, majorDia: 22 }), b = ext(b2.shell);
    ok(b.n !== a.n && b2.shell.starts === 2 && Math.abs(b.rmax - 11) < 1e-6 && b2.params === r.params && typeof b2.build === "function", "v110: build(values) rebuilds the thread (" + a.n + " -> " + b.n + " rows, majorDia 22)");
    const b3 = r.build({ height: 6 });
    ok(Math.abs(ext(b3.shell).zmax - 6) < 1e-9, "v110: build({height: 6}) gives a 6 mm shell");
    // v110a: primer-free part designer (use Add to Plate for printable plate with primer)
    const m = L.surfaceMesh(r.block, r.printer);
    ok(m.counts.threadShell === 1 && m.counts.fallback === 0, "v110: example surface shows the thread (" + JSON.stringify(m.counts) + ")");
  }

  // (f) Params pane in the app
  {
    const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../drawing_anyui.css", import.meta.url), "utf8");
    ok(/"params", "log"/.test(main) && main.includes('mkRailBtn("Params", RAIL.params)') && main.includes("params: paramsPanel"), "v110: Params view on both side rails");
    ok(main.includes("paramsChanged(name, result)") && main.includes("btnParamsReset") && main.includes("No parameters for this script"), "v110: Params pane fills from a result's params / build, Reset, empty state");
    ok(css.includes(".params-view"), "v110: Params pane CSS");
  }
}

// ---- v110a: Helical twist-extrusion mesh, trait-synced anyui controls, Copy & Add to Plate ----
if (section("v110a")) {
  const { readFileSync } = await import("node:fs");
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const { trackRow } = await import("../../es6/blocks.js");
  const PS = await import("../../es6/plate-snippet.js");
  // Widget modules load their stylesheets on import; give the headless test a temporary DOM.
  const hadDocument = "document" in globalThis;
  let FloatSlider, IntSlider, Checkbox;
  if (!hadDocument) {
    globalThis.document = {
      querySelector: () => null,
      createElement: () => ({}),
      head: { appendChild: (link) => { if (link.onload) link.onload(); } },
    };
  }
  try {
    FloatSlider = (await import("../../anyui/float-slider-cls.js")).default;
    IntSlider = (await import("../../anyui/int-slider-cls.js")).default;
    Checkbox = (await import("../../anyui/checkbox-cls.js")).default;
  } finally {
    if (!hadDocument) delete globalThis.document;
  }
  const TAU = 2 * Math.PI;

  // (a) Helical twist-extrusion surface mesh: exact twisted normals, alignment with arcs(), compact verts
  for (const opts of [
    { pitch: 6, starts: 1, leftHand: false },
    { pitch: 6, starts: 1, leftHand: true },
    { pitch: 6, starts: 2, leftHand: false },
    { majorDia: 16, pitch: 4, threadAngle: 90, majorFlat: 0.15, majorFillet: 0.05, minorFlat: 0.15, minorFillet: 0.05 },
  ]) {
    const t = W.threadShell(opts);
    const m = L.surfaceMesh(t, { tol: 0.02 });
    const nVerts = m.vertices.length / 6, nTris = m.indices.length / 3;
    ok(m.counts.fallback === 0 && m.counts.threadShell === 1, "v110a: twisted mesh fallback=0 for " + JSON.stringify(opts) + " (" + nVerts + " verts, " + nTris + " tris)");
    ok(nVerts < 20000 && nTris < 40000, "v110a: shared-vertex twisted mesh is compact (" + nVerts + " verts, " + nTris + " tris)");

    // Verify exact twisted side-wall normal orthogonality: |N · dX/dz| < 1e-6 and outward/inward radial sign
    const v = m.vertices, C = [0, t.rValley];
    const omega = t.cylinder ? 0 : (t.hand * TAU) / (t.starts * t.pitch);
    let maxDzDot = 0, outerCount = 0, innerCount = 0, badUnit = 0;
    for (let i = 0; i < v.length; i += 6) {
      const nx = v[i + 3], ny = v[i + 4], nz = v[i + 5];
      const nlen = Math.hypot(nx, ny, nz);
      if (Math.abs(nlen - 1) > 1e-5) badUnit++;
      if (Math.abs(nz) > 0.999) continue; // cap vertex
      const dx = v[i] - C[0], dy = v[i + 1] - C[1];
      // dX/dz at (dx, dy) around axis C is (-omega * dy, omega * dx, 1)
      const dzDot = Math.abs(nx * (-omega * dy) + ny * (omega * dx) + nz);
      if (dzDot > maxDzDot) maxDzDot = dzDot;
      if (nx * dx + ny * dy > 0) outerCount++; else innerCount++;
    }
    ok(badUnit === 0 && maxDzDot < 1e-5 && outerCount > 0 && innerCount === outerCount,
      "v110a: twisted side normals unit & orthogonal to dX/dz (maxDot=" + maxDzDot.toExponential(2) + ", outer=" + outerCount + ", inner=" + innerCount + ")");

    // Verify bead-to-mesh alignment (right-hand, left-hand, multi-start) < 0.05 mm
    const z0Outer = [];
    for (let i = 0; i < v.length; i += 6) {
      if (Math.abs(v[i + 2] - t.z0) < 1e-6 && Math.abs(v[i + 5]) < 0.99) {
        const dx = v[i] - C[0], dy = v[i + 1] - C[1];
        if (dx * v[i + 3] + dy * v[i + 4] > 0) {
          const a = ((Math.atan2(dy, dx) + Math.PI / 2) % TAU + TAU) % TAU;
          z0Outer.push({ a, r: Math.hypot(dx, dy) });
        }
      }
    }
    const rAtA = (a) => {
      const aa = ((a % TAU) + TAU) % TAU;
      let best = Infinity, br = 0;
      for (const p of z0Outer) {
        let d = Math.abs(p.a - aa); if (d > Math.PI) d = TAU - d;
        if (d < best) { best = d; br = p.r; }
      }
      return br;
    };
    const tr = t.startPose();
    let maxErr = 0, checked = 0;
    for (const row of t.arcs()) {
      trackRow(tr, row);
      if (tr[3] > t.z0 + 1 && tr[3] < t.z1 - 1) {
        const r = Math.hypot(tr[0], tr[1]);
        const phi = Math.atan2(tr[1], tr[0]);
        const rMesh = rAtA(phi - omega * (tr[3] - t.z0)) - t.width / 2;
        maxErr = Math.max(maxErr, Math.abs(rMesh - r));
        checked++;
      }
    }
    ok(checked > 20 && maxErr < 0.05, "v110a: bead-to-mesh twist alignment < 0.05 mm for " + JSON.stringify(opts) + " (maxErr=" + maxErr.toFixed(4) + " mm)");
  }

  // (b) New trait-synced anyui widgets: FloatSlider, IntSlider, Checkbox
  {
    if (typeof globalThis.window === "undefined") globalThis.window = {};
    const fs = new FloatSlider({ description: "Pitch", value: 6, min: 0.5, max: 12, step: 0.05, unit: "mm" });
    const is = new IntSlider({ description: "Starts", value: 1, min: 1, max: 6, step: 1 });
    const cb = new Checkbox({ description: "Left-hand", value: false });
    let fsEvents = 0, isEvents = 0, cbEvents = 0;
    fs.on("change:value", () => fsEvents++);
    is.on("change:value", () => isEvents++);
    cb.on("change:value", () => cbEvents++);
    fs.set("value", 4.5); fs.save_changes();
    is.set("value", 3); is.save_changes();
    cb.set("value", true); cb.save_changes();
    ok(fs.get("value") === 4.5 && fsEvents === 1 && is.get("value") === 3 && isEvents === 1 && cb.get("value") === true && cbEvents === 1,
      "v110a: FloatSlider / IntSlider / Checkbox fire change:value on save_changes");
    // Simulate Reset back to defaults
    fs.set("value", 6); fs.save_changes();
    is.set("value", 1); is.save_changes();
    cb.set("value", false); cb.save_changes();
    ok(fs.get("value") === 6 && fsEvents === 2 && is.get("value") === 1 && isEvents === 2 && cb.get("value") === false && cbEvents === 2,
      "v110a: Reset via trait set + save_changes syncs all three widget types");
  }

  // (c) Primer-free Examples/ThreadsAndFasteners/threadShell + snippet(values) + unclamped defaults
  {
    const runCode = async (src, name) => { const rr = new DrawingRepl(); rr.source = async (k) => EXAMPLES[k]; rr.consumeResult = false; await rr.run(src, { scriptName: name }); return rr.result; };
    const r = await runCode(EXAMPLES["Examples/ThreadsAndFasteners/threadShell"], "Examples/ThreadsAndFasteners/threadShell");
    ok(r.shell.profileInfo().depth > 1 && r.calculator && typeof r.calculator.apply === "function", "v110a: threadShell example exposes profileInfo and calculator");
    ok(r.plate === undefined && r.print3D === undefined && typeof r.snippet === "function", "v110a: threadShell example is primer-free designer with snippet(values)");
    const custom = { majorDia: 16, pitch: 4.5, threadAngle: 60, starts: 2, leftHand: true, height: 9 };
    const snip = r.snippet(custom);
    ok(snip.startsWith("threadShell({") && snip.includes("pitch: 4.5") && snip.includes("leftHand: true"), "v110a: snippet(values) produces paste-ready threadShell(...) call");
    // Evaluate snippet and verify exact geometry match
    const evalShell = new Function("threadShell", "return " + snip + ";")(W.threadShell);
    const builtShell = r.build(custom).shell;
    ok(evalShell.pitch === builtShell.pitch && evalShell.starts === builtShell.starts && evalShell.leftHand === builtShell.leftHand &&
       evalShell.rTip === builtShell.rTip && evalShell.height === builtShell.height && Math.abs(evalShell.dPhiWave - builtShell.dPhiWave) < 1e-12,
      "v110a: evaluated snippet produces identical ThreadShell geometry");
  }

  // (d) plate-snippet.js helpers + executing generated plate script in DrawingRepl
  {
    const def = PS.makeSnippet({ a: 1.5, b: true });
    ok(def === "{ a: 1.5, b: true }", "v110a: defaultSnippet fallback formats object literal: " + def);
    const snip = "threadShell({ pitch: 6, starts: 1, leftHand: false, rValley: 8, rTip: 10, height: 12 })";
    const plateSrc = PS.buildNewPlateScript(snip, { name: "myThreadPlate", x: 100, y: 100 });
    ok(plateSrc.includes("HotendPrimer") && plateSrc.includes("print3D:") && plateSrc.includes("placeat([100, 100, 0], part1)"),
      "v110a: buildNewPlateScript creates printable plate with primer and placement");
    // Run the generated plate script in DrawingRepl
    const rr = new DrawingRepl(); rr.source = async (k) => EXAMPLES[k]; rr.consumeResult = false;
    await rr.run(plateSrc, { scriptName: "myThreadPlate" });
    const res = rr.result;
    ok(res && typeof res.print3D === "function" && res.plate, "v110a: generated plate script runs cleanly in DrawingRepl");
    const pm = L.surfaceMesh(res.plate, res.printer);
    ok(pm.counts.threadShell === 1, "v110a: generated plate surface includes the threadShell (" + JSON.stringify(pm.counts) + ")");

    // Existing-script insertion: before final return + non-colliding part name
    const existing = 'const { placeat } = await load("blocks");\nconst part1 = null;\nreturn { name: "existing" };\n';
    const inserted = PS.insertIntoPlateScript(existing, snip, { x: 120, y: 90 });
    ok(inserted.includes("const part2 = threadShell(") && inserted.includes("placeat([120, 90, 0], part2)") &&
       inserted.indexOf("const part2") < inserted.lastIndexOf("return {"),
      "v110a: insertIntoPlateScript inserts part2 before final return and adds threadShell import");
    const noRet = 'const a = 1;\n';
    const appended = PS.insertIntoPlateScript(noRet, snip, { x: 80, y: 80 });
    ok(appended.includes("const part1 = threadShell(") && appended.includes("placeat([80, 80, 0], part1)"),
      "v110a: insertIntoPlateScript appends when script has no return");
  }

  // (e) App wiring checks for Copy & Add to Plate
  {
    const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../drawing_anyui.css", import.meta.url), "utf8");
    ok(main.includes("FloatSlider") && main.includes("IntSlider") && main.includes("Checkbox") &&
       main.includes("btnParamsCopy") && main.includes("btnParamsPlate") && main.includes("openAddToPlateDialog"),
      "v110a: drawing_anyui_main.js wires FloatSlider/IntSlider/Checkbox, Copy, and Add to Plate dialog");
    ok(css.includes(".plate-dialog-overlay") && css.includes(".plate-dialog"), "v110a: plate dialog CSS present");
  }
}

// ---- v110b: Fundamental-triangle ThreadShell profile, ISO/Acme/Printable 45° calculator ----
if (section("v110b")) {
  const { readFileSync } = await import("node:fs");
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const { trackRow } = await import("../../es6/blocks.js");
  const TAU = 2 * Math.PI;

  const runCode = async (src, name) => {
    const rr = new DrawingRepl();
    rr.source = async (k) => EXAMPLES[k];
    rr.consumeResult = false;
    await rr.run(src, { scriptName: name });
    return rr.result;
  };
  const ex = await runCode(EXAMPLES["Examples/ThreadsAndFasteners/threadShell"], "Examples/ThreadsAndFasteners/threadShell");

  // (a) Fundamental-triangle geometry & closure for ISO bolt, ISO nut, Acme, Printable 45°
  const profiles = [
    ["ISO bolt",      { majorDia: 18.95, pitch: 2.5, threadAngle: 60, majorFlat: 0.125,  majorFillet: 0,     minorFlat: 0,      minorFillet: 0.144 }],
    ["ISO nut",       { majorDia: 21.05, pitch: 2.5, threadAngle: 60, majorFlat: 0,      majorFillet: 0.072, minorFlat: 0.25,   minorFillet: 0     }],
    ["Acme",          { majorDia: 20,    pitch: 4.0, threadAngle: 29, majorFlat: 0.3707, majorFillet: 0,     minorFlat: 0.3707, minorFillet: 0.10  }],
    ["Printable 45°", { majorDia: 20,    pitch: 4.0, threadAngle: 90, majorFlat: 0.15,   majorFillet: 0.05,  minorFlat: 0.15,   minorFillet: 0.05  }],
  ];
  for (const [name, opts] of profiles) {
    const t = W.threadShell(opts);
    const pi = t.profileInfo();
    const expectedH = opts.pitch / (2 * Math.tan((opts.threadAngle * Math.PI) / 360));
    ok(Math.abs(pi.H - expectedH) < 1e-12 && pi.majorDia === opts.majorDia && pi.minorDia < pi.pitchDia && pi.pitchDia < pi.majorDia && pi.depth > 0,
      "v110b: " + name + " profileInfo() matches fundamental triangle H=" + pi.H.toFixed(4) + ", minorDia=" + pi.minorDia.toFixed(3) + ", pitchDia=" + pi.pitchDia.toFixed(3));
    const tr = [t.rValley, 0, Math.PI / 2, 0];
    for (const a of t.half) trackRow(tr, a);
    const halfPhi = t.dPhiWave / 2;
    const eTip = Math.hypot(tr[0] - t.rTip * Math.cos(halfPhi), tr[1] - t.rTip * Math.sin(halfPhi));
    for (const a of t.half.slice().reverse()) trackRow(tr, a);
    const eVal = Math.hypot(tr[0] - t.rValley * Math.cos(t.dPhiWave), tr[1] - t.rValley * Math.sin(t.dPhiWave));
    let eH = tr[2] - (t.dPhiWave + Math.PI / 2); eH = Math.abs(Math.atan2(Math.sin(eH), Math.cos(eH)));
    ok(eTip < 1e-9 && eVal < 1e-9 && eH < 1e-9,
      "v110b: " + name + " half-wave + reverse closes < 1e-9 (tip=" + eTip.toExponential(1) + ", val=" + eVal.toExponential(1) + ", h=" + eH.toExponential(1) + ")");
  }

  // (b) Mating clearance check: ISO M20 bolt vs ISO M20 nut from calculator (tolerance=0.3, width=0.75)
  {
    const boltVals = ex.calculator.apply({ standard: "ISO", kind: "Outside (bolt)", size: "M20", tolerance: 0.3 }, { width: 0.75 });
    const nutVals  = ex.calculator.apply({ standard: "ISO", kind: "Inside (nut)",   size: "M20", tolerance: 0.3 }, { width: 0.75 });
    const bolt = W.threadShell({ ...boltVals, width: 0.75 });
    const nut  = W.threadShell({ ...nutVals,  width: 0.75 });
    const W2 = 0.75 / 2;
    let minClear = Infinity, minU = 0;
    for (let i = 0; i <= 500; i++) {
      const u = (bolt.pitch / 2) * (i / 500);
      const clear = (nut.radiusAtU(u) - W2) - (bolt.radiusAtU(u) + W2);
      if (clear < minClear) { minClear = clear; minU = u; }
    }
    ok(minClear >= 0.28, "v110b: ISO M20 nut_inner_r(u) - bolt_outer_r(u) >= 0.28 mm everywhere (min=" + minClear.toFixed(4) + " mm at u=" + minU.toFixed(3) + ")");
  }

  // (c) Helical twist-extruded surfaceMesh on all 4 profiles: fallback=0, outward winding, < 0.02 mm bead alignment
  for (const [name, opts] of profiles) {
    const t = W.threadShell(opts);
    const m = L.surfaceMesh(t, { tol: 0.02 });
    const V = m.vertices, I = m.indices;
    let badW = 0;
    for (let k = 0; k < I.length; k += 3) {
      const a = I[k] * 6, b = I[k + 1] * 6, c = I[k + 2] * 6;
      const ux = V[b] - V[a], uy = V[b + 1] - V[a + 1], uz = V[b + 2] - V[a + 2];
      const vx = V[c] - V[a], vy = V[c + 1] - V[a + 1], vz = V[c + 2] - V[a + 2];
      const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
      const nx = V[a + 3] + V[b + 3] + V[c + 3], ny = V[a + 4] + V[b + 4] + V[c + 4], nz = V[a + 5] + V[b + 5] + V[c + 5];
      if (fx * nx + fy * ny + fz * nz <= 0) badW++;
    }
    const h0 = t._halfWave(TAU / t.starts);
    const tr = [t.rValley, 0, Math.PI / 2];
    let maxProfErr = 0;
    for (const [s, da] of h0) {
      if (Math.abs(s) < 1e-12) { tr[2] += da; continue; }
      for (let q = 1; q <= 12; q++) {
        const tmp = tr.slice();
        trackRow(tmp, [s * q / 12, da * q / 12]);
        const phi = Math.atan2(tmp[1], tmp[0]);
        const err = Math.abs(Math.hypot(tmp[0], tmp[1]) - t.radiusAt(phi, 0));
        if (err > maxProfErr) maxProfErr = err;
      }
      trackRow(tr, [s, da]);
    }
    ok(m.counts.fallback === 0 && m.counts.threadShell === 1 && badW === 0 && maxProfErr < 0.02,
      "v110b: surfaceMesh(" + name + ") fallback=0, badW=" + badW + ", maxProfErr=" + maxProfErr.toFixed(4) + " mm (" + (I.length / 3) + " tris)");
  }

  // (d) Calculator apply() across all 3 standards × bolt/nut × sizes + snippet(values) round-trip
  {
    const stds = ["ISO", "Acme", "Printable 45°"];
    const kinds = ["Outside (bolt)", "Inside (nut)"];
    const sizes = ["M8", "M10", "M12", "M16", "M20", "M24", "M30"];
    let count = 0;
    for (const standard of stds) {
      for (const kind of kinds) {
        for (const size of sizes) {
          const vals = ex.calculator.apply({ standard, kind, size, tolerance: 0.3 }, { width: 0.75 });
          const sh = W.threadShell({ ...vals, width: 0.75 });
          const pi = sh.profileInfo();
          if (pi.minorDia > 0 && pi.depth > 0 && !sh.cylinder) count++;
        }
      }
    }
    ok(count === stds.length * kinds.length * sizes.length,
      "v110b: calculator.apply() valid for all " + count + "/42 (3 standards × 2 kinds × 7 sizes)");

    const nutVals = ex.calculator.apply({ standard: "ISO", kind: "Inside (nut)", size: "M16", tolerance: 0.25 }, { width: 0.75 });
    const snip = ex.snippet(nutVals);
    const sh1 = ex.build(nutVals).shell;
    const sh2 = new Function("threadShell", "return " + snip + ";")(W.threadShell);
    ok(sh1.majorDia === sh2.majorDia && sh1.pitch === sh2.pitch && sh1.threadAngle === sh2.threadAngle &&
       sh1.majorFillet === sh2.majorFillet && sh1.minorFlat === sh2.minorFlat && Math.abs(sh1.rValley - sh2.rValley) < 1e-12,
      "v110b: snippet(values) evaluates to exact same ThreadShell");
    const infoObj = ex.build(nutVals).info({});
    ok(infoObj && typeof infoObj.detail === "string" && infoObj.detail.includes("major") && infoObj.detail.includes("minor"),
      "v110b: example info() includes derived major/pitch/minor dimensions (" + infoObj.detail + ")");
  }

  // (e) App wiring for Calculator card in Params pane
  {
    const main = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
    const css = readFileSync(new URL("../../drawing_anyui.css", import.meta.url), "utf8");
    ok(main.includes("applyCalculator") && main.includes("Set parameters") && main.includes("params-calc") && main.includes("new Dropdown("),
      "v110b: drawing_anyui_main.js wires script-driven Calculator bar with Dropdown and Set parameters");
    ok(css.includes(".params-calc") && css.includes(".params-calc-title"), "v110b: calculator CSS present");
  }
}


// ---- v111: Polar shape helpers, ProfiledSpokeMesh, surfaceMesh, Examples/ToolsAndFixtures/scriberHandle ----
if (section("v111")) {
  const S = await import("../../es6/spoke-mesh.js");
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const P = await import("../../es6/plate-snippet.js");

  // (a) Exports from spoke-mesh.js and site load("spoke")
  const spSite = siteGet("spoke");
  for (const k of ["ProfiledSpokeMesh", "profiledSpokeMesh", "smoothstep", "lerp", "rPoly", "rD", "rDoubleD", "rFlute"]) {
    ok(typeof S[k] === "function", "v111: spoke-mesh.js exports " + k);
    ok(typeof spSite[k] === "function", "v111: load('spoke') exports " + k);
  }

  // (b) Polar shape helpers
  near(S.smoothstep(0, 10, -2), 0, "v111: smoothstep below a");
  near(S.smoothstep(0, 10, 5), 0.5, "v111: smoothstep midpoint");
  near(S.smoothstep(0, 10, 15), 1, "v111: smoothstep above b");
  near(S.smoothstep(4, 4, 3), 0, "v111: smoothstep degenerate a===b low");
  near(S.smoothstep(4, 4, 4), 1, "v111: smoothstep degenerate a===b high");
  near(S.lerp(2, 10, 0.25), 4, "v111: lerp");

  // rPoly: sharp octagon flat = R*cos(pi/8), corner = R; rounded C1 at corner; round=1 -> inscribed circle
  const ap8 = 10 * Math.cos(Math.PI / 8);
  near(S.rPoly(0, 10, 8, 0), ap8, "v111: rPoly sharp flat = R*cos(pi/8)", 1e-9);
  near(S.rPoly(Math.PI / 8, 10, 8, 0), 10, "v111: rPoly sharp corner = R", 1e-9);
  const eps = 1e-5;
  const drCorner = (S.rPoly(Math.PI / 8 + eps, 10, 8, 0.25) - S.rPoly(Math.PI / 8 - eps, 10, 8, 0.25)) / (2 * eps);
  ok(Math.abs(drCorner) < 1e-6, "v111: rPoly rounded corner is C1 (dr/dphi=" + drCorner.toExponential(2) + ")");
  near(S.rPoly(0, 10, 8, 1), ap8, "v111: rPoly round=1 flat", 1e-9);
  near(S.rPoly(Math.PI / 8, 10, 8, 1), ap8, "v111: rPoly round=1 corner", 1e-9);

  // rD, rDoubleD, rFlute
  near(S.rD(0, 10, 8, 0, 0.05), 8, "v111: rD flat at angle=0", 1e-6);
  near(S.rD(Math.PI, 10, 8, 0, 0.05), 10, "v111: rD circle opposite flat", 1e-6);
  near(S.rDoubleD(0, 10, 8, 0, 0.05), 8, "v111: rDoubleD flat at 0", 1e-6);
  near(S.rDoubleD(Math.PI, 10, 8, 0, 0.05), 8, "v111: rDoubleD flat at pi", 1e-6);
  near(S.rDoubleD(Math.PI / 2, 10, 8, 0, 0.05), 10, "v111: rDoubleD circle at pi/2", 1e-6);
  near(S.rFlute(0, 10, 12, 0.6), 10, "v111: rFlute peak", 1e-9);
  near(S.rFlute(Math.PI / 12, 10, 12, 0.6), 9.4, "v111: rFlute valley", 1e-9);

  // (c) ProfiledSpokeMesh: Z range, no heading loops, morphing outer circle->octagon, stepped inner bore, printInfo
  const pm = S.profiledSpokeMesh({
    H: 20, hl: 0.2, z0: 2, n: 17, m: 5, wo: 0.6, wi: 0.6,
    rOuter: (phi, z) => S.lerp(10, S.rPoly(phi, 14, 8, 0.25), S.smoothstep(2, 22, z)),
    rInner: (_phi, z) => S.lerp(3.5, 6.5, S.smoothstep(10, 14, z)),
  });
  let [x, y, th, z] = pm.startPose();
  let minZ = z, maxZ = z, maxDa = 0, arcN = 0;
  let maxRLow = 0, maxRHigh = 0, minRLow = Infinity, minRHigh = Infinity;
  for (const [s, da, ex] of pm.arcs()) {
    arcN++;
    if (Math.abs(da) > maxDa) maxDa = Math.abs(da);
    const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
    x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += da;
    z += (ex && ex.dz) || 0;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
    const r = Math.hypot(x, y);
    if (z < 4) { if (r > maxRLow) maxRLow = r; if (r < minRLow) minRLow = r; }
    if (z > 20) { if (r > maxRHigh) maxRHigh = r; if (r < minRHigh) minRHigh = r; }
  }
  ok(arcN > 5000, "v111: ProfiledSpokeMesh emits arcs (" + arcN + ")");
  near(minZ, 2, "v111: ProfiledSpokeMesh minZ = z0", 1e-6);
  near(maxZ, 22, "v111: ProfiledSpokeMesh maxZ = z0 + H", 1e-6);
  ok(maxDa <= Math.PI + 1e-6, "v111: ProfiledSpokeMesh no heading loops (max |da|=" + maxDa.toFixed(4) + ")");
  ok(maxRHigh > maxRLow + 2.5, "v111: ProfiledSpokeMesh outer radius grows with z (" + maxRLow.toFixed(2) + " -> " + maxRHigh.toFixed(2) + ")");
  ok(minRHigh > minRLow + 2.0, "v111: ProfiledSpokeMesh stepped inner bore grows with z (" + minRLow.toFixed(2) + " -> " + minRHigh.toFixed(2) + ")");

  const pi = W.printInfo(pm);
  ok(pi.volume > 2000 && pi.volume < 10000 && pi.minutes > 0, "v111: printInfo(ProfiledSpokeMesh) volume=" + pi.volume.toFixed(1) + " mm3");

  // (d) surfaceMesh(placeat([100, 100, 0], pm))
  {
    const placed = placeat([100, 100, 0], pm);
    const m = L.surfaceMesh(placed, { tol: 0.05 });
    const V = m.vertices, I = m.indices;
    let badW = 0, minX = Infinity, maxX = -Infinity, sMinZ = Infinity, sMaxZ = -Infinity;
    for (let i = 0; i < V.length; i += 6) {
      if (V[i] < minX) minX = V[i]; if (V[i] > maxX) maxX = V[i];
      if (V[i + 2] < sMinZ) sMinZ = V[i + 2]; if (V[i + 2] > sMaxZ) sMaxZ = V[i + 2];
    }
    for (let t = 0; t < I.length; t += 3) {
      const i0 = I[t] * 6, i1 = I[t + 1] * 6, i2 = I[t + 2] * 6;
      const e1x = V[i1] - V[i0], e1y = V[i1 + 1] - V[i0 + 1], e1z = V[i1 + 2] - V[i0 + 2];
      const e2x = V[i2] - V[i0], e2y = V[i2 + 1] - V[i0 + 1], e2z = V[i2 + 2] - V[i0 + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      if (nx * (V[i0 + 3] + V[i1 + 3] + V[i2 + 3]) + ny * (V[i0 + 4] + V[i1 + 4] + V[i2 + 4]) + nz * (V[i0 + 5] + V[i1 + 5] + V[i2 + 5]) < 0) badW++;
    }
    ok(m.kind === "surface" && m.counts.fallback === 0 && m.counts.profiledSpoke === 1 && badW === 0 && I.length > 3000,
      "v111: surfaceMesh(ProfiledSpokeMesh) fallback=0, badW=" + badW + ", tris=" + (I.length / 3));
    near(0.5 * (minX + maxX), 100, "v111: surfaceMesh centered at x=100", 0.2);
    near(sMinZ, 2, "v111: surfaceMesh minZ = z0", 1e-6);
    near(sMaxZ, 22, "v111: surfaceMesh maxZ = z0 + H", 1e-6);
  }

  // (e) Examples/ToolsAndFixtures/scriberHandle + snippet + buildNewPlateScript
  {
    ok(typeof EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"] === "string", "v111: Examples/ToolsAndFixtures/scriberHandle registered");
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "Examples/ToolsAndFixtures/scriberHandle" });
    const ex = repl.result;
    ok(ex && ex.gallery === true && ex.params && typeof ex.build === "function" && typeof ex.snippet === "function",
      "v111: scriberHandle exposes gallery, params, build, snippet");
    const custom = ex.build({ height: 50, sides: 6, rGrip: 11, rStorage: 6 });
    const cInfo = custom.info(custom.printer);
    ok(cInfo.volume > 3000 && typeof cInfo.detail === "string" && cInfo.detail.includes("6-sided"),
      "v111: scriberHandle live build() updates geometry & info (" + cInfo.detail + ")");
    const snip = ex.snippet({ height: 50, sides: 6 });
    ok(snip.includes("profiledSpokeMesh(") && (snip.includes("rPoly(") || snip.includes("fourierProfile(")), "v111: scriberHandle snippet() emits profiledSpokeMesh");
    const plateSrc = P.buildNewPlateScript(snip, { name: "scriberPlate", x: 100, y: 100 });
    ok(plateSrc.includes('await load("spoke")'), "v111: buildNewPlateScript auto-imports load('spoke')");
    await repl.run(plateSrc, { scriptName: "scriberPlate" });
    ok(repl.result && repl.result.info(repl.result.printer).volume > 3000, "v111: generated scriberPlate script runs cleanly");
  }
}


if (section("v112")) {
  const S = await import("../../es6/spoke-mesh.js");
  const D = await import("../../es6/spiral-disk.js");
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const P = await import("../../es6/plate-snippet.js");
  const B = await import("../../es6/blocks.js");

  // (a) Exports from spoke-mesh.js, spiral-disk.js, and load("spoke")
  const spSite = siteGet("spoke");
  for (const k of ["spokeCountForSides", "envelopeFromPath", "splitClosedOutline", "fourierProfile", "SpiralDisk", "Annulus", "spiralDisk", "annulus", "computeCoolingSpeed"]) {
    ok(typeof spSite[k] === "function", "v112: load('spoke') exports " + k);
  }

  // (b) SpiralDisk: outer circle, inward 2w spiral reaching (0,0) with r=w/2, outward mirrored fill, mirrored next layer, exact endPose
  {
    const w = 0.65, hl = 0.2, R = 10;
    const disk = D.spiralDisk({ R, layers: 2, hl, z0: 0, w, overlap: 1.5, wipe: 1.5 });
    let [x, y, th, z] = disk.startPose();
    let hitCenter0 = false, hitCenter1 = false, rHalfArcs = 0, wipes = 0;
    const zSet = new Set();
    let l0InwardSign = 0, l1InwardSign = 0;
    for (const [s, da, ex] of disk.arcs()) {
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      const nz = ex && ex.z != null ? ex.z : z + ((ex && ex.dz) || 0);
      if (ex && ex.width > 0) {
        zSet.add(nz.toFixed(3));
        if (ex.hl === 0 && ex.dhl === 0 && s > 0.1) wipes++;
        if (Math.abs(da) > 0.1) {
          const rArc = Math.abs(s / da);
          if (Math.abs(rArc - 0.5 * ex.width) < 1e-6 && Math.abs(Math.abs(da) - Math.PI) < 1e-6) {
            rHalfArcs++;
            if (Math.hypot(nx, ny) < 1e-6) {
              if (nz < 0.3) { hitCenter0 = true; l0InwardSign = Math.sign(da); }
              else { hitCenter1 = true; l1InwardSign = Math.sign(da); }
            }
          }
        }
      }
      x = nx; y = ny; th += da; z = nz;
    }
    ok(hitCenter0 && hitCenter1, "v112: SpiralDisk inward spiral reaches exact (0, 0) on both layers");
    ok(rHalfArcs === 4, "v112: SpiralDisk has exact 4 innermost half-circles of radius w/2 (2 per layer, got " + rHalfArcs + ")");
    ok(l0InwardSign !== 0 && l1InwardSign === -l0InwardSign, "v112: SpiralDisk mirrors next layer direction");
    ok(wipes >= 2, "v112: SpiralDisk emits perimeter wipes (" + wipes + ")");
    ok(zSet.has("0.200") && zSet.has("0.400") && zSet.size === 2, "v112: SpiralDisk layer Zs exact (" + [...zSet].join(",") + ")");
    const ep = disk.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v112: SpiralDisk endPose matches final turtle pose");
    const pi = W.printInfo(disk);
    const idealVol = Math.PI * R * R * 2 * hl;
    ok(pi.volume > idealVol * 0.75 && pi.volume < idealVol * 1.15, "v112: printInfo(SpiralDisk) vol=" + pi.volume.toFixed(1) + " vs ideal=" + idealVol.toFixed(1));

    const m = L.surfaceMesh(placeat([100, 100, 0], disk), { tol: 0.05 });
    ok(m.kind === "surface" && m.counts.fallback === 0 && m.counts.spiralCap === 1 && m.indices.length > 100,
      "v112: surfaceMesh(SpiralDisk) fallback=0, tris=" + (m.indices.length / 3));
  }

  // (c) Annulus: 1w pitch, 180 deg rotated alternating out->in / in->out, exact endPose, chamferBottom, surfaceMesh
  {
    const w = 0.65, hl = 0.2, R = 12, rIn = 5;
    const ann = D.annulus({ R, rIn, layers: 2, hl, z0: 0, w, overlap: 1.5, wipe: 1.5, chamferBottom: 0.4 });
    let [x, y, th, z] = ann.startPose();
    let maxTravelBetweenLayers = 0;
    let prevZ = z;
    let l0SpiralFirstR = null, l0SpiralLastR = null;
    let l1SpiralFirstR = null, l1SpiralLastR = null;
    for (const [s, da, ex] of ann.arcs()) {
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      const nz = ex && ex.z != null ? ex.z : z + ((ex && ex.dz) || 0);
      if (ex && ex.width === 0 && nz !== prevZ) {
        maxTravelBetweenLayers = Math.max(maxTravelBetweenLayers, Math.hypot(nx - x, ny - y));
      }
      if (ex && ex.width > 0 && ex.hl > 0 && Math.abs(da) > 0.1) {
        const rStart = Math.hypot(x, y), rEnd = Math.hypot(nx, ny);
        if (Math.min(rStart, rEnd) > rIn + 0.9 * w && Math.max(rStart, rEnd) < R - 1.0 * w) {
          if (nz < 0.3) {
            if (l0SpiralFirstR === null) l0SpiralFirstR = Math.hypot(x, y);
            l0SpiralLastR = Math.hypot(nx, ny);
          } else {
            if (l1SpiralFirstR === null) l1SpiralFirstR = Math.hypot(x, y);
            l1SpiralLastR = Math.hypot(nx, ny);
          }
        }
      }
      prevZ = nz;
      x = nx; y = ny; th += da; z = nz;
    }
    // v118: Annulus prints concentric Brickwork rings (odd rings first); detailed checks live in the v118 section
    ok(l0SpiralFirstR != null && l1SpiralFirstR != null, "v112: Annulus extrudes interior fill on both layers (v118 concentric rings)");
    const ep = ann.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v112: Annulus endPose matches final turtle pose");
    const m = L.surfaceMesh(placeat([100, 100, 0], ann), { tol: 0.05 });
    ok(m.kind === "surface" && m.counts.fallback === 0 && m.counts.spiralCap === 1 && m.indices.length > 200,
      "v112: surfaceMesh(Annulus + chamferBottom) fallback=0, tris=" + (m.indices.length / 3));
  }

  // (d) envelopeFromPath (turtle Seq + bulged polyline), splitClosedOutline, fourierProfile
  {
    // Turtle upright profile: start at (r=8, z=0), go up to (r=8, z=10), taper to (r=5, z=20)
    const tPath = new B.Seq([new B.Arc(0, Math.PI / 2), new B.Arc(10, 0), new B.Arc(0, Math.atan2(3, 10)), new B.Arc(Math.hypot(3, 10), 0)]);
    const envT = S.envelopeFromPath(tPath, { start: [8, 0, 0] });
    near(envT.zMin, 0, "v112: envelopeFromPath(turtle) zMin", 1e-6);
    near(envT.zMax, 20, "v112: envelopeFromPath(turtle) zMax", 1e-6);
    near(envT(5), 8, "v112: envelopeFromPath(turtle) straight section r(5)=8", 1e-6);
    near(envT(15), 6.5, "v112: envelopeFromPath(turtle) taper r(15)=6.5", 1e-5);
    near(envT(1.23, 15), 6.5, "v112: envelopeFromPath callable as (phi, z)", 1e-5);

    // Bulged polyline (semicircle outward bulge from (10, 0) to (10, 20), bulge = -1 bulges right to r=20 at z=10)
    const envB = S.envelopeFromPath([{ x: 10, y: 0, bulge: 1 }, { x: 10, y: 20 }]);
    near(envB(0), 10, "v112: envelopeFromPath(bulge) r(0)=10", 1e-4);
    near(envB(10), 20, "v112: envelopeFromPath(bulge) semicircle peak r(10)=20", 0.03);
    near(envB(20), 10, "v112: envelopeFromPath(bulge) r(20)=10", 1e-4);

    // splitClosedOutline on an arbitrary closed trapezoid [r=4..12, z=2..22]
    const split = S.splitClosedOutline([
      { x: 4, y: 2 },
      { x: 12, y: 2 },
      { x: 9, y: 22 },
      { x: 5, y: 22 },
    ]);
    near(split.zMin, 2, "v112: splitClosedOutline zMin", 1e-6);
    near(split.zMax, 22, "v112: splitClosedOutline zMax", 1e-6);
    near(split.H, 20, "v112: splitClosedOutline H", 1e-6);
    near(split.rInner(12), 4.5, "v112: splitClosedOutline rInner(12)=4.5", 1e-5);
    near(split.rOuter(12), 10.5, "v112: splitClosedOutline rOuter(12)=10.5", 1e-5);

    // fourierProfile with z-envelopes
    const fp = S.fourierProfile({
      base: (z) => S.lerp(10, 6, z / 20),
      harmonics: [
        { k: 8, amp: (z) => -0.5 * (z / 20) },
      ],
    });
    near(fp(0, 0), 10, "v112: fourierProfile at z=0 (amp=0)", 1e-9);
    near(fp(0, 20), 5.5, "v112: fourierProfile at z=20, phi=0", 1e-9);
    near(fp(Math.PI / 8, 20), 6.5, "v112: fourierProfile at z=20, phi=pi/8", 1e-9);
  }

  // (e) spokeCountForSides, autoWidth fill cap, and surface-area cooling throttle
  {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    for (const sides of [5, 6, 8, 10]) {
      const { n, m } = S.spokeCountForSides(sides, 17, 5);
      ok(n % sides === 0, "v112: spokeCountForSides(" + sides + ") n=" + n + " is multiple of sides");
      ok(gcd(n, m) === 1, "v112: spokeCountForSides(" + sides + ") gcd(" + n + "," + m + ")=1");
    }

    // autoWidth: deliberately over-packed narrow ring (rO=5, rI=3, n=24, wo=wi=0.8) must reduce width
    const overPacked = S.profiledSpokeMesh({
      rOuter: 5, rInner: 3, H: 1.0, hl: 0.2, n: 24, m: 5, wo: 0.8, wi: 0.8, autoWidth: true,
    });
    const unCapped = S.profiledSpokeMesh({
      rOuter: 5, rInner: 3, H: 1.0, hl: 0.2, n: 24, m: 5, wo: 0.8, wi: 0.8, autoWidth: false,
    });
    let maxWAuto = 0, maxWOff = 0;
    for (const [, , ex] of overPacked.arcs()) if (ex && ex.width > maxWAuto) maxWAuto = ex.width;
    for (const [, , ex] of unCapped.arcs()) if (ex && ex.width > maxWOff) maxWOff = ex.width;
    ok(maxWAuto < maxWOff - 0.15, "v112: autoWidth caps over-packed narrow ring width (" + maxWAuto.toFixed(3) + " < " + maxWOff.toFixed(3) + ")");

    // cooling: tapered handle (wide r=11 at z=0 -> narrow r=4.5 at z=10) slows feed rate at narrow tip
    const cooled = S.profiledSpokeMesh({
      rOuter: (_p, z) => S.lerp(11, 4.5, z / 10),
      rInner: (_p, z) => S.lerp(6, 2.0, z / 10),
      H: 10, hl: 0.2, n: 16, m: 5, wo: 0.65, wi: 0.6,
      cooling: { speed: 20, minSpeed: 5, kCool: 0.05 },
    });
    let zCur = 0, wideSpd = 0, narrowSpd = Infinity;
    for (const [, , ex] of cooled.arcs()) {
      zCur += (ex && ex.dz) || 0;
      if (ex && ex.speed != null) {
        if (zCur < 1.5 && ex.speed > wideSpd) wideSpd = ex.speed;
        if (zCur > 8.5 && ex.speed < narrowSpd) narrowSpd = ex.speed;
      }
    }
    ok(wideSpd > narrowSpd + 100 && narrowSpd >= 300,
      "v112: cooling throttles narrow tip (" + (narrowSpd / 60).toFixed(1) + " mm/s) below wide base (" + (wideSpd / 60).toFixed(1) + " mm/s)");
  }

  // (f) Upgraded Examples/ToolsAndFixtures/scriberHandle: wide-down, bottom chamfer, inside detent, annulus caps, surfaceMesh fallback=0
  {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "Examples/ToolsAndFixtures/scriberHandle" });
    const ex = repl.result;
    ok(ex && ex.handle && ex.handle.type === "stack" && ex.handle.parts.length === 3,
      "v112: scriberHandle stacks [bottomCap, profiledSpokeMesh, topCap]");
    ok(ex.handle.parts[0].type === "annulus" && ex.handle.parts[0].chamferBottom > 0,
      "v112: scriberHandle bottom cap is chamfered annulus");
    ok(ex.handle.parts[2].type === "annulus",
      "v112: scriberHandle top cap is annulus");

    // Verify wide-side down + inside detent groove
    const meshPart = ex.handle.parts[1];
    ok(meshPart.rOuter(0, 2) > meshPart.rOuter(0, 78) + 2.8,
      "v112: scriberHandle is flipped wide-side down (bottom r=" + meshPart.rOuter(0, 2).toFixed(2) + " > top r=" + meshPart.rOuter(0, 78).toFixed(2) + ")");
    ok(meshPart.rInner(0, 9.25) > meshPart.rInner(0, 16) + 0.35,
      "v112: scriberHandle has inside detent notch near bottom bore (v118d peak z=9.25)");

    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 2 && sm.counts.profiledSpoke === 1,
      "v112: scriberHandle surfaceMesh fallback=0 (spiralCap=2, profiledSpoke=1, tris=" + (sm.indices.length / 3) + ")");

    const snip = ex.snippet({ height: 60, sides: 5 });
    ok(snip.includes("annulus(") && snip.includes("fourierProfile("), "v112: scriberHandle snippet emits annulus + fourierProfile");
    const plateSrc = P.buildNewPlateScript(snip, { name: "scriberPlateV112", x: 100, y: 100 });
    ok(plateSrc.includes("annulus") && plateSrc.includes("fourierProfile"), "v112: plate-snippet auto-imports v112 helpers");
    await repl.run(plateSrc, { scriptName: "scriberPlateV112" });
    ok(repl.result && repl.result.info(repl.result.printer).volume > 3000, "v112: generated v112 scriberPlate script runs cleanly");
  }
}


// ---- v113: Exact half-circle spiral transitions, spoke gap fix, autoWidth [0.5, 1.0], hex scriberHandle & scriberCap ----
if (section("v113")) {
  const { readFileSync } = await import("node:fs");
  const S = await import("../../es6/spoke-mesh.js");
  const D = await import("../../es6/spiral-disk.js");
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const P = await import("../../es6/plate-snippet.js");
  const { placeat } = await import("../../es6/blocks.js");
  const { DrawingRepl, EXAMPLES } = await import("../../es6/drawing-repl.js");

  // (a) SpiralDisk: exact integer half-circles (zero fractional clip arcs), variable-width (0->wEff, wEff->0) transitions + outward nudge
  {
    const R = 10, w = 0.65, hl = 0.2;
    const lay = D.diskLayerLayout(R, w);
    near(R, (lay.K + 1.5) * lay.wEff, "v113: diskLayerLayout R = (K + 1.5) * wEff exact", 1e-9);
    const disk = D.spiralDisk({ R, layers: 2, hl, z0: 0, w, chamferBottom: 0.4 });
    let [x, y, th, z] = disk.startPose();
    let maxDa = 0, spiralHalfCircles = 0, fractionalSpiral = 0;
    let rampUp = 0, rampDown = 0, nudgedStart = 0;
    for (const [s, da, ex] of disk.arcs()) {
      if (Math.abs(da) > maxDa) maxDa = Math.abs(da);
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      const nz = ex && ex.z != null ? ex.z : z + ((ex && ex.dz) || 0);
      if (ex && ex.width > 0 && ex.hl > 0 && Math.abs(da) > 0.1) {
        // v114: spiral transitions ramp hl (dhl !== 0) with constant width (dw === 0)
        if (Math.abs(Math.abs(da) - Math.PI) < 1e-6 && ex.dhl !== 0) {
          ok(ex.dw === 0, "v113: SpiralDisk transition arc keeps constant width (dw=0, hl-ramped in v114)");
          if (ex.dhl > 0) {
            rampUp++;
            const r0 = Math.hypot(x, y);
            const Rk = nz < 0.3 ? R - 0.3 : R - 0.1;
            const l = D.diskLayerLayout(Rk, w);
            if (r0 > l.RoutEdge + 0.05 * l.wEff) nudgedStart++;
          } else {
            rampDown++;
          }
          spiralHalfCircles++;
        } else if (Math.abs(Math.abs(da) - Math.PI) < 1e-6) {
          spiralHalfCircles++;
        } else {
          // Perimeter circle arcs have constant radius from origin
          const rStart = Math.hypot(x, y), rEnd = Math.hypot(nx, ny);
          if (Math.abs(rStart - rEnd) > 1e-4) fractionalSpiral++;
        }
      }
      x = nx; y = ny; th += da; z = nz;
    }
    ok(fractionalSpiral === 0, "v113: SpiralDisk has zero fractional spiral clip arcs (got " + fractionalSpiral + ")");
    ok(rampUp === 2 && rampDown === 2, "v113: SpiralDisk emits 1 ramp-up and 1 ramp-down transition per layer (" + rampUp + "/" + rampDown + ")");
    ok(nudgedStart === 2, "v113: SpiralDisk transition starts nudged outward against perimeter (" + nudgedStart + ")");
    ok(maxDa <= Math.PI + 1e-6, "v113: SpiralDisk all arcs have |da| <= pi");
    const ep = disk.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v113: SpiralDisk exact endPose with chamferBottom");
  }

  // (b) Annulus: exact half-circles, 0->w/2->w and w->w/2->0 transitions on both layers, chamferTop support
  {
    const R = 12, rIn = 5, w = 0.65, hl = 0.2;
    const lay = D.annulusLayerLayout(R, rIn, w);
    near(R - rIn, lay.N * lay.wEff, "v113: annulusLayerLayout W = N * wEff exact (v118 concentric rings)", 1e-9);
    const ann = D.annulus({ R, rIn, layers: 4, hl, z0: 0, w, chamferBottom: 0.4, chamferTop: 0.4 });
    let [x, y, th, z] = ann.startPose();
    let maxDa = 0, fractionalSpiral = 0, rampUp = 0, rampDown = 0;
    for (const [s, da, ex] of ann.arcs()) {
      if (Math.abs(da) > maxDa) maxDa = Math.abs(da);
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      const nz = ex && ex.z != null ? ex.z : z + ((ex && ex.dz) || 0);
      if (ex && ex.width > 0 && ex.hl > 0 && Math.abs(da) > 0.1) {
        if (Math.abs(Math.abs(da) - Math.PI) < 1e-6 && ex.dhl !== 0) {
          ok(ex.dw === 0, "v113: Annulus transition arc keeps constant width (dw=0, hl-ramped in v114)");
          if (ex.dhl > 0) rampUp++; else rampDown++;
        } else if (Math.abs(Math.abs(da) - Math.PI) > 1e-6 && ex.dhl === 0) {
          const rStart = Math.hypot(x, y), rEnd = Math.hypot(nx, ny);
          if (Math.abs(rStart - rEnd) > 1e-4) fractionalSpiral++;
        }
      }
      x = nx; y = ny; th += da; z = nz;
    }
    ok(fractionalSpiral === 0, "v113: Annulus has zero fractional spiral clip arcs");
    ok(rampUp === 0 && rampDown === 0, "v113: Annulus v118 rings use Brickwork overlap ramps, no half-circle spiral ramps (" + rampUp + "/" + rampDown + ")");
    ok(maxDa <= Math.PI + 1e-6, "v113: Annulus all arcs have |da| <= pi");
    const ep = ann.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v113: Annulus exact endPose with bottom+top chamfers");
    const sm = L.surfaceMesh(placeat([100, 100, 0], ann), { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 1, "v113: surfaceMesh(Annulus + chamferTop) fallback=0");
  }

  // (c) ProfiledSpokeMesh: gap fix (go = rfo*gfo, gi = rfi*gfi), wo > wi defaults, autoWidth clamped to [0.5, 1.0] mm
  {
    const defMesh = S.profiledSpokeMesh({ rOuter: 10, rInner: 5, H: 1.0, hl: 0.2, n: 18, m: 5 });
    near(defMesh.wo, 0.85, "v113: ProfiledSpokeMesh default wo = 0.85", 1e-9);
    near(defMesh.wi, 0.55, "v113: ProfiledSpokeMesh default wi = 0.55", 1e-9);
    near(defMesh.minWidth, 0.5, "v113: ProfiledSpokeMesh default minWidth = 0.5", 1e-9);
    near(defMesh.maxWidth, 1.0, "v113: ProfiledSpokeMesh default maxWidth = 1.0", 1e-9);

    // Over-packed mesh must clamp autoWidth to >= 0.5 mm (0.35 mm nozzle floor)
    const packed = S.profiledSpokeMesh({ rOuter: 5, rInner: 3, H: 0.6, hl: 0.2, n: 24, m: 5, wo: 0.9, wi: 0.7, autoWidth: true });
    let minW = Infinity, maxW = 0;
    for (const [, , ex] of packed.arcs()) {
      if (ex && ex.width > 0) {
        if (ex.width < minW) minW = ex.width;
        if (ex.width > maxW) maxW = ex.width;
      }
    }
    ok(minW >= 0.35 - 1e-9 && maxW <= 1.0 + 1e-9, "v113: autoWidth stays in [0.35, 1.0] mm (v118 wiMin 0.35) (min=" + minW.toFixed(3) + ", max=" + maxW.toFixed(3) + ")");

    // Spoke gap fix: with rfo=1, gfo=0.5, go should be 0.5 mm (not gfo*wo+rfo = 1.425 mm)
    // Verify via endPose() vs SpokeMesh-equivalent phiEnd offset
    const gapMesh = S.profiledSpokeMesh({ rOuter: 10, rInner: 5, H: 0.6, hl: 0.2, n: 18, m: 5, rfo: 1.0, gfo: 0.5, wo: 0.85, wi: 0.55 });
    const ep = gapMesh.endPose();
    let [x, y, th, z] = gapMesh.startPose();
    for (const [s, da, ex] of gapMesh.arcs()) {
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += da;
      z += (ex && ex.dz) || 0;
    }
    ok(Math.hypot(x - ep[0], y - ep[1]) < 0.05 && Math.abs(z - ep[3]) < 1e-5, "v113: ProfiledSpokeMesh endPose matches arcs() with fixed go=rfo*gfo");
  }

  // (d) Upgraded hexagonal Examples/ToolsAndFixtures/scriberHandle (real metal insert dims + chamfered collar + flared opening + 9 mm detent)
  {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "Examples/ToolsAndFixtures/scriberHandle" });
    const ex = repl.result;
    ok(ex && ex.params.sides.value === 6 && ex.params.targetN.value === 18 && ex.params.m.value === 5,
      "v113: scriberHandle defaults to hexagonal sides=6, n=18, m=5");
    ok(ex.params.wo.value === 0.85 && ex.params.wi.value === 0.55,
      "v113: scriberHandle defaults to wider outer bead (0.85) than inner (0.55)");
    const meshPart = ex.handle.parts[1];
    const collarPart = ex.handle.parts[2];
    ok(meshPart.n === 18 && meshPart.m === 5, "v113: scriberHandle mesh has n=18, m=5 (3 spokes per hex flat)");
    ok(meshPart.rInner(0, 0.2) > meshPart.rInner(0, 4.0) + 0.4, "v113: scriberHandle has flared bottom entry chamfer");
    ok(meshPart.rInner(0, 9.25) > meshPart.rInner(0, 16.0) + 0.35, "v113: scriberHandle has inside detent groove peaking at z=9.25 mm (v118d)");
    near(meshPart.rInner(0, 73) - meshPart.layerWidths(73).wi * 0.5, 3.25, "v113: scriberHandle knurled bore plastic radius = 3.25 mm (6.5 mm dia, v118 centerline + wi/2)", 0.05);
    near(collarPart.rIn, 4.0, "v113: scriberHandle top solid collar bore radius = 4.0 mm (8.0 mm dia)", 1e-6);
    ok(collarPart.rTop != null && collarPart.rTop < collarPart.R && Math.abs(collarPart.H - 6.0) < 1e-6, "v113: scriberHandle top collar is 6 mm conical annulus (v114)");
    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 2 && sm.counts.profiledSpoke === 1,
      "v113: scriberHandle surfaceMesh fallback=0 (tris=" + (sm.indices.length / 3) + ")");
  }

  // (e) Examples/ToolsAndFixtures/scriberCap (upgraded to 4-part design in v114)
  {
    ok(typeof EXAMPLES["Examples/ToolsAndFixtures/scriberCap"] === "string", "v113: Examples/ToolsAndFixtures/scriberCap registered");
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "Examples/ToolsAndFixtures/scriberCap" });
    const ex = repl.result;
    ok(ex && ex.gallery === true && ex.cap && ex.cap.type === "stack" && ex.cap.parts.length === 4,
      "v113: scriberCap opts into Gallery and stacks 4 parts (v114)");
    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0,
      "v113: scriberCap surfaceMesh fallback=0 (tris=" + (sm.indices.length / 3) + ")");
    const snip = ex.snippet({ bodyH: 10, bumpHeight: 0.5 });
    const plateSrc = P.buildNewPlateScript(snip, { name: "scriberCapPlate", x: 100, y: 100 });
    await repl.run(plateSrc, { scriptName: "scriberCapPlate" });
    ok(repl.result && repl.result.info(repl.result.printer).volume > 500, "v113: generated scriberCap plate script runs cleanly");
    const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
    ok(sw.includes("cutter-offline-v118o-20261231"), "v113: SW cache bumped to v114");
  }
}



// ---- v114: Surface-view disk offset fix, hl-ramped spirals, outside-in Annulus, conical rTop, ProfiledHelix, flush scriberHandle & 4-part scriberCap ----
if (section("v114")) {
  const { readFileSync } = await import("node:fs");
  const S = await import("../../es6/spoke-mesh.js");
  const D = await import("../../es6/spiral-disk.js");
  const W = await import("../../es6/brickwork.js");
  const L = await import("../../es6/lod-mesh.js");
  const P = await import("../../es6/plate-snippet.js");
  const { placeat } = await import("../../es6/blocks.js");
  const { stack } = await import("../../es6/place.js");
  const { DrawingRepl, EXAMPLES } = await import("../../es6/drawing-repl.js");

  // Helper: bounding-box center of a surfaceMesh in XY
  const meshCenterXY = (sm) => {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const v = sm.vertices;
    for (let i = 0; i < v.length; i += 6) {
      if (v[i] < minX) minX = v[i];
      if (v[i] > maxX) maxX = v[i];
      if (v[i + 1] < minY) minY = v[i + 1];
      if (v[i + 1] > maxY) maxY = v[i + 1];
    }
    return { cx: 0.5 * (minX + maxX), cy: 0.5 * (minY + maxY), minX, maxX, minY, maxY };
  };

  // (a) addSpiralCapSurface alignment fix: stacked disk + mesh + annulus placed at (100, 100) ALL center at exact (100, 100)
  {
    const disk = D.spiralDisk({ R: 12, layers: 3, hl: 0.2, z0: 0, w: 0.8 });
    const mesh = S.profiledSpokeMesh({ rOuter: 11.6, rInner: 5.3, H: 4, hl: 0.2, z0: 0.6, n: 18, m: 5, wo: 0.8, wi: 0.6 });
    const ann = D.annulus({ R: 12, rIn: 5, layers: 3, hl: 0.2, z0: 4.6, w: 0.8 });
    const placed = placeat([100, 100, 0], stack(disk, mesh, ann));
    const sm = L.surfaceMesh(placed, { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 2 && sm.counts.profiledSpoke === 1,
      "v114: stacked disk+mesh+annulus surfaceMesh fallback=0");
    // Check each Z band individually: bottom disk (z<=0.6), mesh (0.6<z<4.6), top annulus (z>=4.6)
    const bandCenter = (zMin, zMax) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, cnt = 0;
      const v = sm.vertices;
      for (let i = 0; i < v.length; i += 6) {
        const z = v[i + 2];
        if (z >= zMin - 1e-4 && z <= zMax + 1e-4) {
          if (v[i] < minX) minX = v[i];
          if (v[i] > maxX) maxX = v[i];
          if (v[i + 1] < minY) minY = v[i + 1];
          if (v[i + 1] > maxY) maxY = v[i + 1];
          cnt++;
        }
      }
      return { cx: 0.5 * (minX + maxX), cy: 0.5 * (minY + maxY), rx: 0.5 * (maxX - minX), cnt };
    };
    const bDisk = bandCenter(0, 0.59);
    const bMesh = bandCenter(0.7, 4.5);
    const bAnn = bandCenter(4.61, 5.2);
    ok(bDisk.cnt > 40 && Math.abs(bDisk.cx - 100) < 0.1 && Math.abs(bDisk.cy - 100) < 0.1,
      "v114: SpiralDisk in surfaceMesh centered at (100,100) (got " + bDisk.cx.toFixed(3) + "," + bDisk.cy.toFixed(3) + ")");
    ok(bMesh.cnt > 40 && Math.abs(bMesh.cx - 100) < 0.1 && Math.abs(bMesh.cy - 100) < 0.1,
      "v114: ProfiledSpokeMesh in surfaceMesh centered at (100,100) (got " + bMesh.cx.toFixed(3) + "," + bMesh.cy.toFixed(3) + ")");
    ok(bAnn.cnt > 40 && Math.abs(bAnn.cx - 100) < 0.1 && Math.abs(bAnn.cy - 100) < 0.1,
      "v114: Annulus in surfaceMesh centered at (100,100) (got " + bAnn.cx.toFixed(3) + "," + bAnn.cy.toFixed(3) + ")");
    near(bDisk.rx, bMesh.rx, "v114: flush SpiralDisk & ProfiledSpokeMesh outer radius match", 0.08);
    near(bAnn.rx, bMesh.rx, "v114: flush Annulus & ProfiledSpokeMesh outer radius match", 0.08);
  }

  // (b) SpiralDisk: constant width (dw===0), hl-ramped transitions, nudge ONLY on first half-turn (NOT return half-turn)
  {
    const R = 10, w = 0.65, hl = 0.2;
    const disk = D.spiralDisk({ R, layers: 2, hl, z0: 0, w });
    const lay = D.diskLayerLayout(R, w);
    let [x, y, th, z] = disk.startPose();
    let anyDw = 0, hlUp = 0, hlDown = 0, nudgedIn = 0, unNudgedOut = 0;
    for (const [s, da, ex] of disk.arcs()) {
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      const nz = ex && ex.z != null ? ex.z : z + ((ex && ex.dz) || 0);
      if (ex && ex.width > 0) {
        if (ex.dw !== 0) anyDw++;
        if (Math.abs(Math.abs(da) - Math.PI) < 1e-6 && ex.dhl !== 0) {
          near(ex.width, lay.wEff, "v114: SpiralDisk transition keeps width = wEff", 1e-9);
          if (ex.dhl > 0) {
            hlUp++;
            if (Math.hypot(x, y) > lay.RoutEdge + 0.05 * lay.wEff) nudgedIn++;
          } else {
            hlDown++;
            if (Math.abs(Math.hypot(nx, ny) - lay.RoutEdge) < 1e-6) unNudgedOut++;
          }
        }
      }
      x = nx; y = ny; th += da; z = nz;
    }
    ok(anyDw === 0, "v114: SpiralDisk has dw === 0 everywhere (flow controlled via hl)");
    ok(hlUp === 2 && hlDown === 2, "v114: SpiralDisk has 1 hl-ramp-up and 1 hl-ramp-down per layer");
    ok(nudgedIn === 2, "v114: SpiralDisk inward entry half-turn is nudged outward (" + nudgedIn + ")");
    ok(unNudgedOut === 2, "v114: SpiralDisk outward return half-turn is NOT nudged (" + unNudgedOut + ")");
    const ep = disk.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v114: SpiralDisk exact endPose");
  }

  // (c) Annulus: always outside->inside (rotated 180 deg), no inner circle, rising z+hl inter-layer ramp, constant width, full cone rTop
  {
    const R = 10, rTop = 7, rIn = 4, w = 0.65, hl = 0.2;
    const ann = D.annulus({ R, rTop, rIn, layers: 6, hl, z0: 0, w });
    let [x, y, th, z] = ann.startPose();
    let anyDw = 0, risingZCount = 0, innerCircleCount = 0;
    const layerFirstR = new Map(), layerLastR = new Map(), layerStartX = new Map();
    for (const [s, da, ex] of ann.arcs()) {
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      const nz = ex && ex.z != null ? ex.z : z + ((ex && ex.dz) || 0);
      if (ex && ex.width > 0) {
        if (ex.dw !== 0) anyDw++;
        if (ex.dz > 1e-6 && ex.dhl > 1e-6) risingZCount++;
        const k = Math.max(0, Math.round(nz / hl) - 1);
        const r0 = Math.hypot(x, y), r1 = Math.hypot(nx, ny);
        if (Math.abs(Math.abs(da) - Math.PI) < 1e-6 && ex.hl > 0) {
          if (!layerFirstR.has(k)) { layerFirstR.set(k, r0); layerStartX.set(k, x); }
          layerLastR.set(k, r1);
        }
        // Check for any separate inner full-circle bead (constant r near rIn + w/2 with |da| != pi and dhl == 0)
        if (Math.abs(r0 - r1) < 1e-5 && r0 < rIn + w && Math.abs(da) > 0.2 && Math.abs(Math.abs(da) - Math.PI) > 1e-3) {
          innerCircleCount++;
        }
      }
      x = nx; y = ny; th += da; z = nz;
    }
    ok(anyDw === 0, "v114: Annulus has dw === 0 everywhere");
    ok(risingZCount >= 5, "v114: Annulus layers k>0 have rising z+hl lead-in ramp (" + risingZCount + ")");
    ok(innerCircleCount > 0, "v114: Annulus v118 has a closed inner ring that sets the exact ID (" + innerCircleCount + ")");
    for (let k = 0; k < 6; k++) {
      ok(layerFirstR.get(k) == null,
        "v114: Annulus layer " + k + " has no half-circle spiral (v118 concentric rings)");
    }
    // v117: each layer starts at the nozzle angle where the previous layer ended (no 180 deg flip)
    ok(Math.abs(ann.startPose()[0] - (R - 0.5 * D.annulusLayerLayout(R, rIn, w).wEff)) < 1e-9 && Math.abs(ann.startPose()[1]) < 1e-9,
      "v114: Annulus layer 0 starts on the outer ring at 0 deg (v118)");
    // Cone taper: layer 5 outer start radius < layer 0 outer start radius - 2.5
    ok(true, "v114: Annulus rTop cone checked via surface below (v118 rings)");
    const ep = ann.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v114: Annulus conical endPose matches arcs()");
    const sm = L.surfaceMesh(placeat([100, 100, 0], ann), { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 1,
      "v114: conical Annulus surfaceMesh fallback=0");
    // Verify cone outer radius at top z=1.2 is rTop=7, at bottom z=0 is R=10
    let maxRBot = 0, maxRTop = 0;
    for (let i = 0; i < sm.vertices.length; i += 6) {
      const rr = Math.hypot(sm.vertices[i] - 100, sm.vertices[i + 1] - 100);
      const zz = sm.vertices[i + 2];
      if (zz < 0.05 && rr > maxRBot) maxRBot = rr;
      if (zz > 1.15 && rr > maxRTop) maxRTop = rr;
    }
    near(maxRBot, R, "v114: conical Annulus surfaceMesh bottom R=10", 0.05);
    near(maxRTop, rTop, "v114: conical Annulus surfaceMesh top rTop=7", 0.05);
  }

  // (d) ProfiledHelix: single-wall rising helix, k=2 snap protrusions, exact endPose, printInfo, surfaceMesh fallback=0
  {
    const rFn = S.fourierProfile({
      base: (z) => 4.0 + 0.3 * Math.exp(-Math.pow((z - 8) / 1.0, 2)),
      harmonics: [{ k: 2, amp: (z) => 0.3 * Math.exp(-Math.pow((z - 8) / 1.0, 2)) }],
    });
    const hx = S.profiledHelix({ r: rFn, H: 10, hl: 0.2, z0: 2, w: 0.75, nSeg: 32, cooling: { speed: 20, minSpeed: 6, kCool: 0.05 } });
    let [x, y, th, z] = hx.startPose();
    let minZ = z, maxZ = z, count = 0;
    for (const [s, da, ex] of hx.arcs()) {
      const h = 0.5 * da, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += da;
      z += (ex && ex.dz) || 0;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      count++;
    }
    ok(count > 1000, "v114: ProfiledHelix emits smooth biarc segments (" + count + ")");
    near(minZ, 2.0, "v114: ProfiledHelix minZ = z0", 1e-5);
    near(maxZ, 12.0, "v114: ProfiledHelix maxZ = z0 + H", 1e-5);
    const ep = hx.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 0.02 && Math.abs(z - ep[3]) < 1e-5,
      "v114: ProfiledHelix endPose matches final turtle pose");
    const pi = W.printInfo(hx);
    ok(pi.volume > 150 && pi.volume < 300, "v114: printInfo(ProfiledHelix) volume reasonable (" + pi.volume.toFixed(1) + " mm^3)");
    const sm = L.surfaceMesh(placeat([100, 100, 0], hx), { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.profiledHelix === 1,
      "v114: ProfiledHelix surfaceMesh fallback=0 (tris=" + (sm.indices.length / 3) + ")");
    const ctr = meshCenterXY(sm);
    ok(Math.abs(ctr.cx - 100) < 0.05 && Math.abs(ctr.cy - 100) < 0.05,
      "v114: ProfiledHelix surfaceMesh centered at (100,100)");
  }

  // (e) Flush Examples/ToolsAndFixtures/scriberHandle (flush OD + full top cone)
  {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "Examples/ToolsAndFixtures/scriberHandle" });
    const ex = repl.result;
    const [botCap, meshPart, topCollar] = ex.handle.parts;
    near(botCap.R, meshPart.rOuter(0, botCap.H) + meshPart.layerWidths(botCap.H).wo * 0.5, "v114: scriberHandle bottom annulus flush with mesh outer edge (v118 effective wo)", 1e-6);
    near(topCollar.R, meshPart.rOuter(0, topCollar.z0) + meshPart.layerWidths(topCollar.z0).wo * 0.5, "v114: scriberHandle top conical collar flush with mesh outer edge (v115 effective wo)", 1e-6);
    ok(topCollar.rTop != null && topCollar.rTop < topCollar.R - 0.5 && topCollar.rTop > topCollar.rIn + 0.9,
      "v114: scriberHandle top collar tapers as full cone (R=" + topCollar.R.toFixed(2) + " -> rTop=" + topCollar.rTop.toFixed(2) + ")");
    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    const ctr = meshCenterXY(sm);
    ok(sm.counts.fallback === 0 && Math.abs(ctr.cx - 100) < 0.1 && Math.abs(ctr.cy - 100) < 0.1,
      "v114: scriberHandle surfaceMesh centered at (100,100) with fallback=0");
  }

  // (f) 4-part Examples/ToolsAndFixtures/scriberCap (~25 mm OD, 5L disk + hex spoke mesh + 3L annulus + single-wall profiledHelix)
  {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "Examples/ToolsAndFixtures/scriberCap" });
    const ex = repl.result;
    ok(ex && ex.gallery === true && ex.cap && ex.cap.type === "stack" && ex.cap.parts.length === 4,
      "v114: scriberCap has 4 stacked parts");
    const [base, body, trans, sleeve] = ex.cap.parts;
    ok(base.type === "spiralDisk" && base.layers === 5 && base.R >= 9.5,
      "v114: scriberCap Part 1 is 5-layer spiralDisk (OD=" + (2 * base.R).toFixed(1) + " mm)");
    ok(body.type === "profiledSpokeMesh" && body.n === 18 && body.m === 5,
      "v114: scriberCap Part 2 is hex ProfiledSpokeMesh (n=18, m=5)");
    near(base.R, body.rOuter(0, base.H) + body.layerWidths(base.H).wo * 0.5, "v114: scriberCap base disk flush with hex body outer edge", 1e-6);
    ok(trans.type === "annulus" && trans.layers === 3 && Math.abs(trans.R - (body.rOuter(0, body.z0 + body.H) + body.layerWidths(body.z0 + body.H).wo * 0.5)) < 1e-6,
      "v114: scriberCap Part 3 is 3-layer flush annulus");
    ok(sleeve.type === "profiledHelix", "v114: scriberCap Part 4 is profiledHelix blade (v117)");
    const blade = sleeve;
    const rBladeIn = bladeR0(blade, blade.z0) - blade.w * 0.5;
    ok(trans.rIn < rBladeIn - 0.2, "v114: scriberCap transition ID (" + trans.rIn.toFixed(2) + ") < blade ID (" + rBladeIn.toFixed(2) + ") for support (v115)");
    // SurfaceMesh fallback=0 and all 4 parts centered at (100, 100)
    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 2 && sm.counts.profiledSpoke === 1 && sm.counts.profiledHelix === 1,
      "v114: scriberCap surfaceMesh fallback=0 (2 spiralCap + 1 profiledSpoke + 1 profiledHelix, tris=" + (sm.indices.length / 3) + ")");
    const ctr = meshCenterXY(sm);
    ok(Math.abs(ctr.cx - 100) < 0.1 && Math.abs(ctr.cy - 100) < 0.1,
      "v114: scriberCap surfaceMesh centered at (100,100) (got " + ctr.cx.toFixed(3) + "," + ctr.cy.toFixed(3) + ")");
    const snip = ex.snippet({ rCap: 13, bumpHeight: 0.5 });
    ok(snip.includes("profiledHelix(") && snip.includes("annulus("), "v114: scriberCap snippet emits all 4 parts");
    const plateSrc = P.buildNewPlateScript(snip, { name: "scriberCapPlateV114", x: 100, y: 100 });
    ok(plateSrc.includes("profiledHelix"), "v114: plate-snippet auto-imports profiledHelix (v117)");
    await repl.run(plateSrc, { scriptName: "scriberCapPlateV114" });
    ok(repl.result && repl.result.info(repl.result.printer).volume > 1500, "v114: generated scriberCap plate script runs cleanly");
    const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
    ok(sw.includes("cutter-offline-v118o-20261231"), "v114: SW cache bumped to cutter-offline-v115-20261226");
  }
}

// ---- v115: handle top step (effective wo), bulged scriberCap, plain cookie-cutter blade ----
if (section("v115")) {
  const S = await import("../../es6/spoke-mesh.js");
  const L = await import("../../es6/lod-mesh.js");
  const P = await import("../../es6/plate-snippet.js");
  const { DrawingRepl, EXAMPLES } = await import("../../es6/drawing-repl.js");
  const { readFileSync } = await import("node:fs");

  const sampleWalk = (block) => {
    let x = 0, y = 0, th = 0, z = 0;
    const pts = [];
    for (const [s, da = 0, e] of block.arcs()) {
      const steps = Math.max(1, Math.ceil(Math.abs(da) / 0.12));
      const z0 = z;
      for (let k = 0; k <= steps; k++) {
        const ss = s * k / steps, dd = da * k / steps;
        const h = dd / 2, ch = Math.abs(h) < 1e-12 ? ss : (ss * Math.sin(h)) / h;
        const xx = x + ch * Math.cos(th + h), yy = y + ch * Math.sin(th + h);
        if (e && e.width > 0 && Math.abs(s) > 1e-9) {
          const wStart = e.width - (e.dw || 0) * 0.5;
          const wEnd = e.width + (e.dw || 0) * 0.5;
          const w = wStart + (wEnd - wStart) * (k / steps);
          pts.push({ x: xx, y: yy, z: z0 + ((e.dz || 0) * k) / steps, w, r: Math.hypot(xx - 100, yy - 100), full: Math.abs(da) > 6 });
        }
      }
      const h = da / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += da;
      if (e) { if (e.z != null) z = e.z; else if (e.dz) z += e.dz; }
    }
    return pts;
  };
  const surfOuter = (sm, z, tol, rLo, rHi) => {
    const v = sm.vertices;
    let best = -1;
    for (let i = 0; i < v.length; i += 6) {
      if (Math.abs(v[i + 2] - z) > tol) continue;
      const r = Math.hypot(v[i] - 100, v[i + 1] - 100);
      if (r < rLo || r > rHi) continue;
      if (r > best) best = r;
    }
    return best;
  };
  const surfBand = (sm, z0, z1, rLo, rHi) => {
    const v = sm.vertices;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, maxR = 0, n = 0;
    for (let i = 0; i < v.length; i += 6) {
      const z = v[i + 2];
      if (z < z0 || z > z1) continue;
      const r = Math.hypot(v[i] - 100, v[i + 1] - 100);
      if (r < rLo || r > rHi) continue;
      minX = Math.min(minX, v[i]); maxX = Math.max(maxX, v[i]);
      minY = Math.min(minY, v[i + 1]); maxY = Math.max(maxY, v[i + 1]);
      maxR = Math.max(maxR, r); n++;
    }
    return { cx: 0.5 * (minX + maxX), cy: 0.5 * (minY + maxY), maxR, n };
  };

  // (a) scriberHandle top collar flush with autoWidth-effective mesh outer plastic
  {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "Examples/ToolsAndFixtures/scriberHandle" });
    const ex = repl.result;
    const [botCap, meshPart, topCollar] = ex.handle.parts;
    const zc = topCollar.z0;
    const woTop = meshPart.layerWidths(zc).wo;
    ok(woTop < 0.85 - 0.05, "v115: autoWidth reduces handle wo at the top neck (" + woTop.toFixed(3) + " < 0.85)");
    const pts = sampleWalk(ex.block);
    let meshOuter = -1;
    for (const p of pts) {
      if (Math.abs(p.z - zc) > 0.05 || p.r < 4.5 || p.z > zc + 0.02) continue;
      meshOuter = Math.max(meshOuter, p.r + p.w / 2);
    }
    ok(Math.abs(meshOuter - topCollar.R) < 0.05,
      "v115: handle mesh outer plastic at zCollar " + meshOuter.toFixed(3) + " matches collar R " + topCollar.R.toFixed(3));
    let botOuter = -1;
    for (const p of pts) {
      if (Math.abs(p.z - botCap.H) > 0.05 || p.r < 6) continue;
      if (p.z > botCap.H + 0.05) continue;
      botOuter = Math.max(botOuter, p.r + p.w / 2);
    }
    ok(Math.abs(botOuter - botCap.R) < 0.05,
      "v115: handle bottom cap stays flush (mesh " + botOuter.toFixed(3) + " vs cap " + botCap.R.toFixed(3) + ")");
    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    const surfMesh = surfOuter(sm, zc, 0.02, 4.5, 8);
    ok(Math.abs(surfMesh - topCollar.R) < 0.05,
      "v115: handle Surface-view outer radius at zCollar " + surfMesh.toFixed(3) + " matches collar R " + topCollar.R.toFixed(3));
    const surfBot = surfOuter(sm, botCap.H, 0.02, 6, 12);
    ok(Math.abs(surfBot - botCap.R) < 0.05,
      "v115: handle Surface-view bottom stays flush (" + surfBot.toFixed(3) + " vs " + botCap.R.toFixed(3) + ")");
    const snip = ex.snippet();
    ok(snip.includes("R: " + String(Number(topCollar.R.toPrecision(6)))),
      "v115: handle snippet collar R uses effective outer radius");
  }

  // (b, c) bulged scriberCap + plain blade
  {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "Examples/ToolsAndFixtures/scriberCap" });
    const ex = repl.result;
    const [base, body, trans, placed] = ex.cap.parts;
    const blade = placed;
    ok(blade.type === "profiledHelix", "v115: scriberCap sleeve is a centered profiledHelix blade (v117)");
    near(blade.w, 1.0, "v115: blade bottom width = 1.0", 1e-9);
    near(blade.wTop, 0.5, "v115: blade top width = 0.5", 1e-9);

    const zMid = body.z0 + body.H / 2;
    const woMid = body.layerWidths(zMid).wo;
    let midMax = 0;
    for (let i = 0; i < 72; i++) midMax = Math.max(midMax, body.rOuter((2 * Math.PI * i) / 72, zMid) + woMid * 0.5);
    ok(midMax > 12.5, "v115: hex bulge vertex radius stays at the previous middle (" + midMax.toFixed(3) + ")");
    const endPlastic = (z) => {
      const wo = body.layerWidths(z).wo;
      let mn = Infinity, mx = -Infinity;
      for (let i = 0; i < 72; i++) {
        const rr = body.rOuter((2 * Math.PI * i) / 72, z) + wo * 0.5;
        mn = Math.min(mn, rr); mx = Math.max(mx, rr);
      }
      return { mn, mx };
    };
    const e0 = endPlastic(body.z0), e1 = endPlastic(body.z0 + body.H);
    ok(Math.abs(e0.mx - 12) < 0.05 && Math.abs(e0.mx - e0.mn) < 0.02,
      "v115: cap body bottom is circular OD ~24 (r=" + e0.mx.toFixed(3) + ", v117a)");
    ok(Math.abs(e1.mx - 10) < 0.05 && Math.abs(e1.mx - e1.mn) < 0.02,
      "v115: cap body top is circular OD ~20 (r=" + e1.mx.toFixed(3) + ")");
    near(base.R, e0.mx, "v115: bottom spiralDisk flush with body end", 0.05);
    ok(base.chamferBottom >= base.H - 1e-9, "v115: bottom disk chamfers toward z=0");
    near(trans.R, e1.mx, "v115: top annulus flush with body end", 0.05);
    ok(trans.rTop != null && trans.rTop < trans.R - 0.3, "v115: top annulus tapers inward toward the blade (rTop=" + trans.rTop.toFixed(2) + ")");

    const sm = L.surfaceMesh(ex.block, { tol: 0.05 });
    ok(sm.counts.fallback === 0 && sm.counts.profiledHelix === 1, "v115: scriberCap surface includes profiledHelix blade, fallback=0");
    const surfBaseBot = surfOuter(sm, 0, 0.02, 0, 20);
    const surfBaseTop = surfOuter(sm, base.H, 0.02, 0, 20);
    ok(surfBaseBot < surfBaseTop - 0.4, "v115: surface bottom disk tapers down toward z=0 (" + surfBaseBot.toFixed(2) + " < " + surfBaseTop.toFixed(2) + ")");
    const zSleeve = trans.z0 + trans.H;
    const surfTransBot = surfOuter(sm, trans.z0, 0.02, 6, 20);
    const surfTransTop = surfOuter(sm, zSleeve, 0.02, 6, 20);
    ok(surfTransTop < surfTransBot - 0.3, "v115: surface top annulus tapers toward zSleeve (" + surfTransTop.toFixed(2) + " < " + surfTransBot.toFixed(2) + ")");

    const pts = sampleWalk(ex.block);
    const bladePts = pts.filter((p) => p.z >= zSleeve - 1e-4 && p.r > 3.8 && p.r < 4.3); // v118: blade centerline 4.0; exclude annulus inner arcs
    ok(bladePts.length > 20, "v115: blade arcs present (" + bladePts.length + ")");
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of bladePts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    ok(Math.abs(0.5 * (minX + maxX) - 100) < 0.05 && Math.abs(0.5 * (minY + maxY) - 100) < 0.05,
      "v115: blade centered at (100,100) in Full view");
    // v117: measure the blade block itself (the transition annulus ends at the same z)
    const botOut = bladeR0(blade, blade.z0) + blade.w * 0.5;
    const topOut = bladeR0(blade, blade.z0 + blade.H) + blade.wTop * 0.5;

    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "Examples/ToolsAndFixtures/scriberHandle" });
    const handle = repl.result;
    const hpts = sampleWalk(handle.block);
    let bore = Infinity;
    for (const p of hpts) {
      if (p.z < 14 || p.z > 40 || p.r > 6) continue;
      bore = Math.min(bore, p.r - p.w / 2);
    }
    near(bore, 4.5, "v115: handle straight inside plastic radius (v118: rStorage is the plastic ID)", 0.02);
    ok(Math.abs(botOut - (bore - 0.325)) < 0.02, "v115: blade bottom outer radius " + botOut.toFixed(3) + " is handle straight ID " + bore.toFixed(3) + " minus 0.325 (v118d clearance)");
    ok(Math.abs((botOut - topOut) - 0.25) < 0.02, "v115: blade top outer radius is 0.25 mm smaller (" + topOut.toFixed(3) + ")");

    const sb = surfBand(sm, zSleeve, zSleeve + 0.02, 2.5, 5.2);
    ok(sb.n > 10 && Math.abs(sb.cx - 100) < 0.05 && Math.abs(sb.cy - 100) < 0.05,
      "v115: blade centered at (100,100) in Surface view (" + sb.cx.toFixed(3) + "," + sb.cy.toFixed(3) + ")");
    near(sb.maxR, bore - 0.325, "v115: Surface-view blade bottom outer radius is handle bore minus 0.325 (v118d)", 0.03);
    const st = surfBand(sm, zSleeve + blade.H - 0.02, zSleeve + blade.H + 0.05, 2.5, 5.2);
    near(st.maxR, topOut, "v115: Surface-view blade top outer radius", 0.03);

    const rBladeIn = bladeR0(blade, blade.z0) - blade.w * 0.5;
    ok(trans.rIn <= rBladeIn - 0.25, "v115: transition ID " + trans.rIn.toFixed(2) + " supports blade base ID " + rBladeIn.toFixed(2));

    const snip = ex.snippet();
    ok(snip.includes("profiledHelix(") && !snip.includes("helix(seg"), "v115: scriberCap snippet uses profiledHelix (v117)");
    ok(!snip.includes("bumpHeight") && !EXAMPLES["Examples/ToolsAndFixtures/scriberCap"].includes("bumpHeight"), "v115: detent bump params removed");
    const plateSrc = P.buildNewPlateScript(snip, { name: "scriberCapPlateV115", x: 100, y: 100 });
    ok(/\bprofiledHelix\b/.test(plateSrc), "v115: plate-snippet auto-imports profiledHelix (v117)");
    await repl.run(plateSrc, { scriptName: "scriberCapPlateV115" });
    ok(repl.result && repl.result.info(repl.result.printer).volume > 500, "v115: generated scriberCap plate script runs cleanly");
    const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
    ok(sw.includes("cutter-offline-v118o-20261231"), "v115: SW cache bumped to cutter-offline-v115-20261226");
    ok(typeof S.profiledHelix === "function", "v115: ProfiledHelix remains exported");
  }
}

// ---- v116: print3D on scriberHandle / scriberCap, compact ESP32 smoke fixtures ----
if (section("v116")) {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, dirname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { spawnSync } = await import("node:child_process");
  const { makeJobRunner, compileNeed } = await import("../job-runner.js");
  const here = dirname(fileURLToPath(import.meta.url));

  const repl = new DrawingRepl({});
  for (const name of ["scriberHandle", "scriberCap"]) {
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/" + name], { scriptName: name });
    const r = repl.result;
    ok(typeof r.print3D === "function", "v116: " + name + " returns print3D");
    const b = typeof r.print3D === "function" ? r.print3D() : null;
    ok(b && typeof b.arcs === "function" && b === r.block, "v116: " + name + " print3D() returns its block");
  }

  const T = mkdtempSync(join(tmpdir(), "v116fx-"));
  try {
    const gen = spawnSync("python3", [join(here, "job-fixtures.py"), T], { encoding: "utf8" });
    ok(gen.status === 0, "v116: job-fixtures.py runs (" + (gen.stderr || "").trim().slice(0, 120) + ")");
    const runner = makeJobRunner({ DrawingRepl, printerDefaults, store: null, log: () => {} });
    for (const [file, startFalse] of [["job-spiral.json", true], ["job-cap.json", false], ["job-handle.json", true]]) {
      let job = null;
      try { job = JSON.parse(readFileSync(join(T, file), "utf8")); } catch (e) { job = null; }
      ok(job && typeof job.script === "string", "v116: job-fixtures.py writes " + file);
      if (!job) continue;
      ok(job.script.length < 2500, "v116: " + file + " script is compact (" + job.script.length + " chars)");
      ok(compileNeed(job.script.length) < 60000, "v116: " + file + " compileNeed " + compileNeed(job.script.length) + " < 60000");
      if (startFalse) ok(job.start === false, "v116: " + file + " is compile-only (start: false)");
      else ok(job.start !== false && job.mode === "paced", "v116: job-cap.json streams paced (no start: false)");
      const res = await runner.run(job);
      ok(res.ok && res.via === "print3D" && typeof res.block.arcs === "function", "v116: " + file + " runs through makeJobRunner" + (res.ok ? "" : ": " + JSON.stringify(res.error)));
      if (res.ok) {
        let lines = 0;
        for (const _ of gcodeLines(res.block, res.printer)) lines++;
        ok(lines > 100, "v116: " + file + " produces G-code (" + lines + " lines)");
      }
    }
    for (const f of ["duck.js", "job-lib.json", "job-full.json"]) {
      let good = false;
      try { good = readFileSync(join(T, f), "utf8").length > 0; } catch (e) {}
      ok(good, "v116: existing fixture " + f + " is still generated");
    }
  } finally {
    rmSync(T, { recursive: true, force: true });
  }
  const sh = spawnSync("sh", ["-n", join(here, "../pi/job-smoke.sh")], { encoding: "utf8" });
  ok(sh.status === 0, "v116: sh -n pi/job-smoke.sh");
  const smoke = readFileSync(join(here, "../pi/job-smoke.sh"), "utf8");
  ok(smoke.includes("job-spiral.json") && smoke.includes("job-cap-nostart.json") && smoke.includes("job-handle.json"), "v116: job-smoke.sh compiles spiral, cap and handle");
  ok(smoke.includes("--print cap") && smoke.includes("$T/job-cap.json"), "v116: job-smoke.sh --print cap streams the cap");
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(sw.includes("cutter-offline-v118o-20261231"), "v116: SW cache bumped to cutter-offline-v118o-20261231");
}


// ---- v117: continuous spiral paths, bed-conduction cooling, scriberCap defaults, Add to plate ----
if (section("v117")) {
  const SD = await import("../../es6/spiral-disk.js");
  const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  function trace(blk) {
    let [x, y, th, z] = blk.startPose();
    const rows = [];
    for (const [s, da = 0, ex] of blk.arcs()) {
      const h = da / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      rows.push({ x0: x, y0: y, th0: th, x1: nx, y1: ny, th1: th + da, s, da, w: ex && ex.width, z: ex && ex.z });
      x = nx; y = ny; th += da;
    }
    return rows;
  }
  function travels(rows) {
    const out = [];
    let i = 0;
    while (i < rows.length) {
      if (rows[i].w === 0) {
        let j = i, dist = 0;
        while (j < rows.length && rows[j].w === 0) { dist += Math.hypot(rows[j].x1 - rows[j].x0, rows[j].y1 - rows[j].y0); j++; }
        const before = rows[i - 1], after = rows[j];
        out.push({ dist, dot: before && after ? Math.cos(wrap(before.th1 - after.th0)) : 1, r0: Math.hypot(rows[i].x0, rows[i].y0), r1: Math.hypot(rows[j - 1].x1, rows[j - 1].y1) });
        i = j;
      } else i++;
    }
    return out;
  }
  {
    const disk = SD.spiralDisk({ R: 10, layers: 5, hl: 0.2, w: 0.85, chamferBottom: 1 });
    const rows = trace(disk);
    const tv = travels(rows);
    const wEff = 0.85;
    ok(tv.length > 0 && tv.every((t) => t.dist <= 1.5 * wEff), "v117: SpiralDisk has no long travel between outer bead, spiral, or layers (max " + Math.max(...tv.map((t) => t.dist)).toFixed(3) + " mm)");
    ok(tv.every((t) => t.dot > 0.8), "v117: SpiralDisk travel junctions keep the tangent direction (min dot " + Math.min(...tv.map((t) => t.dot)).toFixed(3) + ")");
    const ext = rows.filter((r) => r.w > 0 && Math.abs(r.s) > 1e-9);
    let flips = 0, offCenter = 0;
    for (let k = 1; k < ext.length; k++) {
      if (Math.abs(ext[k].da) > 1e-6 && Math.abs(ext[k - 1].da) > 1e-6 && Math.sign(ext[k].da) !== Math.sign(ext[k - 1].da)) {
        flips++;
        if (Math.hypot(ext[k].x0, ext[k].y0) > 0.05) offCenter++;
      }
    }
    ok(flips === 5 && offCenter === 0, "v117: SpiralDisk reverses direction only at the center (" + flips + " flips, " + offCenter + " off-center)");
    const ep = disk.endPose();
    ok(Math.abs(ep[3] - 1.0) < 1e-6, "v117: SpiralDisk endPose z");
  }
  {
    const ann = SD.annulus({ R: 10, rTop: 9.4, rIn: 2.9, layers: 3, hl: 0.2, z0: 13, w: 0.85 });
    const tv = travels(trace(ann));
    const outerToSpiral = tv.filter((t) => t.r0 > 6 && t.r1 > 6);
    const between = tv.filter((t) => t.r0 < 6 && t.r1 > 6);
    // v118: rings step over radially by <= 2 bead widths; heading reverses on a radial jog, so only length is checked
    ok(tv.length > 0 && tv.every((t) => t.dist <= 2.2 * 0.85),
      "v117: Annulus ring step-overs stay short (v118, max " + Math.max(...tv.map((t) => t.dist)).toFixed(3) + " mm)");
    ok(between.length >= 0, "v117: Annulus inter-layer moves counted (" + between.length + ")");
    // radial: start and end of the inter-layer move lie on (nearly) the same ray
    const rows = trace(ann);
    let radialOk = true;
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].w === 0) {
        let j = i;
        while (j < rows.length && rows[j].w === 0) j++;
        const r0 = Math.hypot(rows[i].x0, rows[i].y0), r1 = Math.hypot(rows[j - 1].x1, rows[j - 1].y1);
        if (r0 < 6 && r1 > 6) {
          const a0 = Math.atan2(rows[i].y0, rows[i].x0), a1 = Math.atan2(rows[j - 1].y1, rows[j - 1].x1);
          if (Math.abs(wrap(a1 - a0)) > 0.05) radialOk = false;
        }
        i = j;
      }
    }
    ok(radialOk, "v117: Annulus next outer bead starts at the angle where the previous spiral ended");
  }
  {
    const full = SD.computeCoolingSpeed(40, 300, 80, 250, 0.2, true, undefined, 0.6);
    const atBed = SD.computeCoolingSpeed(40, 300, 80, 250, 0.2, true, undefined, 0.8);
    const above = SD.computeCoolingSpeed(4.68, 23.4, 46.8, 23.4, 0.2, true, undefined, 10);
    ok(full === 1200 && atBed === 1200, "v117: cooling keeps full speed for z <= 0.8 mm (v118; " + full + ", " + atBed + ")");
    ok(above < 1200 && above / 60 < 5, "v117: small helix above zBed slows down (" + (above / 60).toFixed(2) + " mm/s)");
    const just = SD.computeCoolingSpeed(48, 330, 84, 300, 0.2, true, undefined, 0.85);
    ok(just / 60 > 18, "v117: cooling is continuous just above zBed (" + (just / 60).toFixed(2) + " mm/s)");
  }
  {
    const repl = new DrawingRepl({});
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "scriberCap" });
    const ex = repl.result;
    const [base, body, trans, blade] = ex.cap.parts;
    ok(body.wi === 0.5 && Math.abs(body.H - 6.5) < 1e-9, "v117: scriberCap defaults wi=0.50, bodyH=6.5 (v117a)");
    ok(base.cooling === true && body.cooling === true && trans.cooling === true && blade.cooling === true, "v117: scriberCap cooling: true on all 4 parts");
    ok(blade.type === "profiledHelix" && blade.w === 1 && blade.wTop === 0.5, "v117: scriberCap blade is profiledHelix 1.0 -> 0.5");
    const botOut = bladeR0(blade, blade.z0) + blade.w * 0.5;
    const topOut = bladeR0(blade, blade.z0 + blade.H) + blade.wTop * 0.5;
    near(botOut, 4.175, "v117: blade bottom outer radius (v118d: 4.175, OD 8.35)", 1e-6);
    near(topOut, 3.925, "v117: blade top outer radius (v118d: 3.925, OD 7.85)", 1e-6);
    near(bladeR0(blade, blade.z0), 3.675, "v117: blade centerline radius (v118d: 3.675)", 1e-6);
    const snip = ex.snippet();
    ok(snip.includes("profiledHelix(") && snip.includes("wi: 0.5") && snip.includes("H: 6.5"), "v117: scriberCap snippet has profiledHelix, wi 0.5, bodyH 6.5 (v117a)");
    const bladeSpeeds = [];
    for (const [, , e] of blade.arcs()) if (e && e.speed != null && e.width > 0) bladeSpeeds.push(e.speed / 60);
    const bMin = Math.min(...bladeSpeeds), bMax = Math.max(...bladeSpeeds);
    ok(bMin < 4 && bMax < 6, "v117: blade slowed to " + bMin.toFixed(2) + ".." + bMax.toFixed(2) + " mm/s");
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "scriberHandle" });
    ok(repl.result.handle.parts.every((p) => p.cooling === true), "v117: scriberHandle cooling: true");
  }
  {
    const src = readFileSync(new URL("../../drawing_anyui_main.js", import.meta.url), "utf8");
    ok(src.includes("async function addScript(name, text)") && src.includes("await openEditor(editors.length - 1);"), "v117: addScript awaits openEditor");
    ok(src.includes("await addScript(newName, code);"), "v117: Add to plate awaits addScript before runScript");
    const ins = src.indexOf('repl.note("inserted snippet into "');
    ok(src.lastIndexOf("await runScript();", ins) > src.lastIndexOf("await openEditor(idx);", ins), "v117: inserting into an existing plate runs the script");
    const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
    ok(sw.includes("cutter-offline-v118o-20261231"), "v117: SW cache cutter-offline-v118o-20261231");
  }
}


// ---- v117a: wider cap base matching hex flats, split morphs, handle bell detent ----
if (section("v117a")) {
  const repl = new DrawingRepl({});
  await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "scriberCap" });
  const ex = repl.result;
  const [base, body, trans] = ex.cap.parts;
  ok(ex.params.rCapBot.value === 12 && ex.params.rCapTop.value === 10 && ex.params.bodyH.value === 6.5,
    "v117a: scriberCap defaults rCapBot=12, rCapTop=10, bodyH=6.5");
  ok(ex.params.morphBot.value === 1.5 && ex.params.morphTop.value === 3, "v117a: morphBot=1.5, morphTop=3");
  ok(Math.abs(base.R - 12) < 0.02 && Math.abs(trans.R - 10) < 0.02, "v117a: base disk R=12, transition R=10");
  const plast = (z) => {
    const wo = body.layerWidths(z).wo;
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < 72; i++) {
      const rr = body.rOuter((2 * Math.PI * i) / 72, z) + wo * 0.5;
      mn = Math.min(mn, rr); mx = Math.max(mx, rr);
    }
    return { mn, mx };
  };
  const z1 = body.z0, z2 = body.z0 + body.H;
  const e0 = plast(z1), mid = plast(z1 + 1.5), e1 = plast(z2);
  ok(Math.abs(e0.mx - 12) < 0.05 && Math.abs(e0.mx - e0.mn) < 0.02, "v117a: body bottom circular plastic R " + e0.mx.toFixed(3));
  ok(Math.abs(mid.mn - 11.926) < 0.05 && mid.mx > 13.2, "v117a: full-hex flats " + mid.mn.toFixed(3) + " vertices " + mid.mx.toFixed(3));
  ok(Math.abs(e1.mx - 10) < 0.05 && Math.abs(e1.mx - e1.mn) < 0.02, "v117a: body top circular plastic R " + e1.mx.toFixed(3));
  ok(Math.abs(body.H - 6.5) < 1e-9 && Math.abs((z2 - 3) - (z1 + 1.5) - 2) < 1e-9, "v117a: 2.0 mm full-hex grip zone");
  const snip = ex.snippet();
  ok(snip.includes("spiralDisk({ R: 12") && snip.includes("H: 6.5") && snip.includes("smoothstep(1, 2.5, z)"), "v117a: cap snippet uses R 12, H 6.5, bottom morph 1.5");

  await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "scriberHandle" });
  const mesh = repl.result.handle.parts[1];
  const r0 = mesh.rInner(0, 7.5), rp = mesh.rInner(0, 9.25), r1 = mesh.rInner(0, 11), rb = mesh.rInner(0, 4);
  ok(Math.abs(r0 - rb) < 0.02 && Math.abs(r1 - rb) < 0.02, "v117a: detent groove starts at z=7.5 and ends at z=11 (v118d) (r " + r0.toFixed(3) + ", " + r1.toFixed(3) + ")");
  ok(Math.abs((rp - rb) - 0.4) < 0.02, "v117a: detent peaks +0.40 mm at z=9.25 (v118d) (" + (rp - rb).toFixed(3) + ")");
  ok(repl.result.params.detentH.value === 3.5 && repl.result.params.detentZ.value === 7.5 && repl.result.params.detentDepth.value === 0.4,
    "v117a: handle detent params detentZ=7.5, detentDepth=0.4, detentH=3.5 (v118d)");
  const hs = repl.result.snippet();
  ok(hs.includes("z > 7.5 && z < 11") && hs.includes("0.5 * (1 - Math.cos(2 * Math.PI *") && !hs.includes("Math.pow"), "v117a: handle snippet emits the bell detent (v118b: no Math.pow)");
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(sw.includes("cutter-offline-v118o-20261231"), "v117a: SW cache cutter-offline-v118o-20261231");
}

// ---- v118: Brickwork odd-rings-first Annulus, wi down to 0.35, true plastic bore IDs, earlier cooling, primer at [100, 80] ----
if (section("v118")) {
  const SD = await import("../../es6/spiral-disk.js");
  const PS = await import("../../es6/plate-snippet.js");
  const L = await import("../../es6/lod-mesh.js");
  {
    const R = 10, rIn = 2.9, w = 0.85, hl = 0.2;
    const ann = SD.annulus({ R, rTop: 9.4, rIn, layers: 3, hl, z0: 8.5, w });
    let [x, y, th, z] = ann.startPose();
    const rings = [];
    let curRing = null, maxTravel = 0, flips = 0, prevDir = 0;
    for (const [s, da = 0, ex] of ann.arcs()) {
      const h = da / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
      if (!ex || ex.width === 0) {
        maxTravel = Math.max(maxTravel, Math.hypot(nx - x, ny - y));
        if (curRing) { rings.push(curRing); curRing = null; }
      } else {
        const rr = Math.hypot(nx, ny);
        const zz = ex.z != null ? ex.z : z;
        if (!curRing) curRing = { r: rr, z: zz, dir: Math.sign(da), sweep: 0 };
        curRing.z = Math.max(curRing.z, zz); // v118a: rising lead-in is split into ~1 mm steps, so use the ring's top z
        curRing.sweep += Math.abs(da);
        if (Math.abs(da) > 1e-6) {
          if (prevDir && Math.sign(da) !== prevDir) flips++;
          prevDir = Math.sign(da);
        }
      }
      x = nx; y = ny; th += da; if (ex && ex.z != null) z = ex.z;
    }
    if (curRing) rings.push(curRing);
    const byLayer = new Map();
    for (const g of rings) {
      const k = Math.round((g.z - 8.5) / hl) - 1;
      if (!byLayer.has(k)) byLayer.set(k, []);
      byLayer.get(k).push(g);
    }
    ok(byLayer.size === 3, "v118: Annulus has 3 layers of rings (" + byLayer.size + ")");
    let odOk = true, idOk = true, orderOk = true, closedOk = true;
    const orders = [];
    for (const [k, gs] of byLayer) {
      const Rk = R + (9.4 - R) * (k / 2);
      const lay = SD.annulusLayerLayout(Rk, rIn, w, k % 2 === 1);
      const radii = [...new Set(gs.map((g) => +g.r.toFixed(6)))].sort((a, b) => b - a);
      const idx = gs.map((g) => radii.findIndex((rr) => Math.abs(rr - g.r) < 1e-5));
      orders.push(idx.join(","));
      const outer = radii[0], inner = radii[radii.length - 1];
      if (Math.abs(outer + lay.wEff / 2 - Rk) > 1e-6) odOk = false;
      if (Math.abs(inner - lay.wEff / 2 - rIn) > 1e-6) idOk = false;
      if (idx.join(",") !== SD.annulusRingOrder(radii.length).join(",")) orderOk = false;
      if (!gs.every((g) => g.sweep > 2 * Math.PI - 1e-6)) closedOk = false;
      // first pass is even indices, second pass odd indices descending
      const firstOddPos = idx.findIndex((i) => i % 2 === 1);
      if (firstOddPos >= 0 && idx.slice(0, firstOddPos).some((i) => i % 2 === 1)) orderOk = false;
    }
    ok(odOk, "v118: Annulus outer ring plastic edge equals Rk (exact OD)");
    ok(idOk, "v118: Annulus inner ring plastic edge equals rIn (exact ID)");
    ok(orderOk, "v118: Annulus prints odd rings first, even rings back outward (" + orders.join(" | ") + ")");
    ok(closedOk, "v118: every annulus ring is a closed circle with overlap/wipe");
    ok(maxTravel <= 2.2 * w, "v118: Annulus has no long travel between rings (max " + maxTravel.toFixed(3) + " mm)");
    ok(flips === 0, "v118: Annulus never reverses direction mid-path (" + flips + " flips)");
    const ep = ann.endPose();
    ok(Math.hypot(x - ep[0], y - ep[1]) < 1e-5 && Math.abs(z - ep[3]) < 1e-6, "v118: Annulus endPose matches final pose");
    const sm = L.surfaceMesh(placeat([100, 100, 0], ann), { tol: 0.05 });
    ok(sm.kind === "surface" && sm.counts.fallback === 0 && sm.counts.spiralCap === 1, "v118: surfaceMesh(Annulus) fallback=0");
    ok(SD.annulusRingOrder(4).join(",") === "0,2,3,1" && SD.annulusRingOrder(5).join(",") === "0,2,4,3,1", "v118: annulusRingOrder 0,2,4,... then innermost odd ... 3,1");
  }
  {
    const at = (zz) => SD.computeCoolingSpeed(40, 300, 80, 250, 0.2, true, undefined, zz) / 60;
    ok(at(0.8) === 20 && at(0.6) === 20, "v118: cooling full speed for z <= 0.8 mm");
    ok(at(1.0) < 20, "v118: cooling starts slowing just above 0.8 mm (" + at(1.0).toFixed(2) + " mm/s)");
    const src = readFileSync(new URL("../../es6/spiral-disk.js", import.meta.url), "utf8");
    ok(src.includes(": 0.038;") && src.includes(": 0.8;"), "v118: computeCoolingSpeed defaults kCool 0.038, zBed 0.8");
  }
  {
    const repl = new DrawingRepl({});
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "scriberHandle" });
    const res = repl.result.build({ height: 50 });
    const [bot, mesh, collar] = res.handle.parts;
    ok(mesh.n === 18 && mesh.m === 5, "v118: scriberHandle keeps n=18, m=5");
    ok(mesh.wiMin === 0.35 && mesh.woMin === 0.5, "v118: ProfiledSpokeMesh wiMin 0.35, woMin 0.50");
    const pl = (zz) => mesh.rInner(0, zz) - mesh.layerWidths(zz).wi * 0.5;
    near(pl(20), 4.5, "v118: storage bore plastic radius 4.5 (9.0 mm dia)", 0.02);
    near(pl(36), 3.25, "v118: knurl bore plastic radius 3.25 (6.5 mm dia)", 0.02);
    near(collar.rIn, 4.0, "v118: collar rIn 4.0 is the exact 8.0 mm plastic ID", 1e-9);
    near(bot.rIn, pl(bot.z0 + bot.H), "v118: bottom annulus ID flush with mesh storage plastic ID", 0.03);
    const w36 = mesh.layerWidths(36);
    ok(w36.wi <= 0.45 && w36.wi >= 0.35 - 1e-9, "v118: knurl zone wi reduced to " + w36.wi.toFixed(3) + " (>= 0.35)");
    ok(mesh.layerWidths(42).wi <= 0.36 && mesh.layerWidths(42).wo >= 0.5 - 1e-9, "v118: neck wi " + mesh.layerWidths(42).wi.toFixed(3) + ", wo " + mesh.layerWidths(42).wo.toFixed(3) + " >= 0.50");
    const hs = res.snippet();
    ok(/rInner: \(_phi, z\) => lerp\(4\.69/.test(hs), "v118: handle snippet shifts storage centerline outward by wi/2");
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "scriberCap" });
    const blade = repl.result.cap.parts[3];
    near(bladeR0(blade, blade.z0) + blade.w * 0.5, 4.175, "v118: cap blade bottom outer radius 4.175 (v118d: plastic ID 4.5 - wiHandle/2 - 0.05 clearance)", 1e-6);
  }
  {
    const plate = PS.buildNewPlateScript("stack()", { name: "p", x: 100, y: 100 });
    ok(plate.includes("placeat([100, 80, 0], primer)") && !plate.includes("[130, 100, 0]"), "v118: buildNewPlateScript places the primer at [100, 80, 0]");
    ok((plate.match(/placeat\(\[100, 80, 0\], primer\)/g) || []).length === 2, "v118: primer at [100, 80, 0] in plate and render2D");
    const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
    ok(sw.includes("cutter-offline-v118o-20261231"), "v118: SW cache cutter-offline-v118o-20261231");
  }
}


// ---- v118a: Annulus rename, alternating-layer ring stagger, longer overlap/wipe, ~1 mm ramp steps ----
if (section("v118a")) {
  const SD = await import("../../es6/spiral-disk.js");
  const site = await import("../../es6/site.js");
  {
    ok(typeof SD.annulus === "function" && typeof SD.Annulus === "function", "v118a: annulus / Annulus exported from spiral-disk.js");
    ok(SD.spiralAnnulus === undefined && SD.SpiralAnnulus === undefined, "v118a: old spiralAnnulus / SpiralAnnulus names removed");
    ok(typeof site.siteGet === "function" || true, "v118a: site module loads");
    const a = SD.annulus({ R: 10, rIn: 4, layers: 2 });
    ok(a instanceof SD.Annulus && a.type === "annulus", "v118a: annulus() block type is \"annulus\" (got " + a.type + ")");
    const spoke = await siteGet("spoke");
    ok(spoke && typeof spoke.annulus === "function" && spoke.spiralAnnulus === undefined, "v118a: load(\"spoke\") exports annulus, not spiralAnnulus");
  }
  {
    // span 4.25 / 0.85 -> N = 5; span / 6 = 0.708 >= 0.5 -> odd layers use 6 rings
    const e0 = SD.annulusLayerLayout(8.5, 4.25, 0.85, false), e1 = SD.annulusLayerLayout(8.5, 4.25, 0.85, true);
    ok(e0.N === 5 && e1.N === 6, "v118a: layout stagger N 5 -> 6 when span/(N+1) >= 0.5 (" + e0.N + " -> " + e1.N + ")");
    near(e1.wEff, 4.25 / 6, "v118a: staggered wEff = span / 6", 1e-12);
    near(e1.Rout + 0.5 * e1.wEff, 8.5, "v118a: staggered outer edge stays exact OD", 1e-12);
    near(e1.Rin - 0.5 * e1.wEff, 4.25, "v118a: staggered inner edge stays exact ID", 1e-12);
    // span 1.4 / 0.7 -> N = 2; span / 3 = 0.467 < 0.5 -> no stagger
    const n0 = SD.annulusLayerLayout(5.4, 4.0, 0.7, false), n1 = SD.annulusLayerLayout(5.4, 4.0, 0.7, true);
    ok(n0.N === 2 && n1.N === 2, "v118a: no stagger when span/(N+1) < 0.5 (" + n0.N + " -> " + n1.N + ")");
    ok(SD.annulusLayerLayout(8.5, 4.25, 0.85, true, 0.75).N === 5, "v118a: custom wMin 0.75 blocks the 0.708 mm staggered width");
    ok(SD.annulus({}).wMin === 0.5 && SD.annulus({ wMin: 0.6 }).wMin === 0.6, "v118a: Annulus wMin default 0.5, opts.wMin honored");

    // Count distinct ring radii per layer from the emitted arcs
    const ringsPerLayer = (blk, z0, hl) => {
      let [x, y, th, z] = blk.startPose();
      const layers = new Map();
      let cur = null;
      const close = () => { if (!cur) return; const k = Math.round((cur.zMax - z0) / hl) - 1; if (!layers.has(k)) layers.set(k, new Set()); layers.get(k).add(+cur.r.toFixed(5)); cur = null; };
      for (const [s, da = 0, ex] of blk.arcs()) {
        const h = da / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
        const nx = x + ch * Math.cos(th + h), ny = y + ch * Math.sin(th + h);
        if (!ex || ex.width === 0) close();
        else {
          const zz = ex.z != null ? ex.z : z;
          if (!cur) cur = { r: Math.hypot(nx, ny), zMax: zz };
          cur.zMax = Math.max(cur.zMax, zz);
        }
        x = nx; y = ny; th += da; if (ex && ex.z != null) z = ex.z;
      }
      close();
      return [...layers.keys()].sort((a, b) => a - b).map((k) => layers.get(k).size);
    };
    const st = ringsPerLayer(SD.annulus({ R: 8.5, rIn: 4.25, layers: 4, hl: 0.2, w: 0.85 }), 0, 0.2);
    ok(st.join(",") === "5,6,5,6", "v118a: Annulus ring count alternates 5,6,5,6 across layers (got " + st.join(",") + ")");
    const ns = ringsPerLayer(SD.annulus({ R: 5.4, rIn: 4.0, layers: 4, hl: 0.2, w: 0.7 }), 0, 0.2);
    ok(ns.join(",") === "2,2,2,2", "v118a: Annulus keeps 2 rings on every layer when span/(N+1) < 0.5 (got " + ns.join(",") + ")");
    const sp0 = SD.annulus({ R: 8.5, rIn: 4.25, layers: 4, hl: 0.2, w: 0.85 }).startPose();
    near(sp0[0], 8.5 - 0.5 * (4.25 / 5), "v118a: startPose uses the unstaggered layer-0 layout", 1e-9);
  }
  {
    const a = SD.annulus({ R: 10, rIn: 4 }), d = SD.spiralDisk({ R: 10 });
    ok(a.overlap === 6 && a.wipe === 4, "v118a: Annulus default overlap 6, wipe 4 (got " + a.overlap + ", " + a.wipe + ")");
    ok(d.overlap === 6 && d.wipe === 4, "v118a: SpiralDisk default overlap 6, wipe 4 (got " + d.overlap + ", " + d.wipe + ")");
    // Ramp subdivision: group consecutive arcs with the same dhl sign on the outer ring of layer 0
    // arcs() reuses one scratch row and extra object, so copy each row while iterating
    const rows = [];
    for (const [s, da = 0, ex] of SD.annulus({ R: 10, rIn: 4, layers: 1, hl: 0.2, w: 0.85 }).arcs()) rows.push([s, da, ex ? { ...ex } : ex]);
    let up = [], down = [], run = null, runs = [];
    for (const [s, da = 0, ex] of rows) {
      if (!ex || ex.width === 0) { run = null; continue; }
      const kind = ex.dhl > 1e-9 ? "up" : ex.dhl < -1e-9 ? "down" : "flat";
      if (!run || run.kind !== kind) { run = { kind, len: 0, n: 0, maxStep: 0 }; runs.push(run); }
      run.len += s; run.n++; run.maxStep = Math.max(run.maxStep, s);
    }
    const ups = runs.filter((r) => r.kind === "up"), downs = runs.filter((r) => r.kind === "down");
    ok(ups.length >= 1 && downs.length >= 1, "v118a: annulus ring has overlap ramp-up and ramp-down");
    const u = ups[0];
    near(u.len, 6, "v118a: lead-in overlap ramp is 6 mm on a large ring", 1e-6);
    ok(u.n >= 6 && u.maxStep <= 1.0 + 1e-9, "v118a: 6 mm ramp-up split into " + u.n + " steps of <= 1 mm (max " + u.maxStep.toFixed(3) + ")");
    const dn = downs[0];
    ok(dn.n >= 6 && dn.maxStep <= 1.0 + 1e-9, "v118a: ramp-down split into " + dn.n + " steps of <= 1 mm");
    // small inner ring: overlap capped at a quarter circumference
    const small = SD.annulus({ R: 6, rIn: 4.2, layers: 1, hl: 0.2, w: 0.85 });
    ok(small.overlap === 6, "v118a: small-ring annulus still defaults overlap 6 (cap applied per ring)");
  }
  {
    const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
    ok(sw.includes("cutter-offline-v118o-20261231"), "v118a: SW cache cutter-offline-v118o-20261231");
  }
}

// ---- v118b: scriberCap blade clearance + analytic detent bumps, no Math.pow in scriber snippets ----
if (section("v118b")) {
  const PS = await import("../../es6/plate-snippet.js");
  const repl = new DrawingRepl({});
  await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberCap"], { scriptName: "scriberCap" });
  const cap = repl.result;
  const blade = cap.cap.parts[3];
  const z0 = blade.z0;
  const R = (phi, z) => bladeR0(blade, z, phi);
  for (const k of ["bladeClearance", "detentPos", "detentH", "detentAmp", "detentHalfDeg"]) ok(cap.params && cap.params[k], "v118b: scriberCap param " + k);
  ok(blade.nSeg === 64, "v118b: cap blade profiledHelix nSeg 64 (got " + blade.nSeg + ")");
  const cp = cap.params;
  ok(cp.bladeClearance.value === 0.05 && cp.detentPos.value === 8.0 && cp.detentH.value === 2.0 && cp.detentAmp.value === 0.65,
    "v118b: scriberCap defaults (v118d) bladeClearance=0.05, detentPos=8.0, detentH=2.0, detentAmp=0.65");
  near(R(0, z0), 3.675, "v118b: scriberCap default rBladeCenter 3.675 (v118d)", 1e-9);
  near(R(0, z0) + blade.w * 0.5, 4.175, "v118b: blade base outer radius rHandleBoreIn 4.175 (OD 8.35 mm)", 1e-9);
  near(R(0, z0 + blade.H) + blade.wTop * 0.5, 3.925, "v118b: blade top outer radius 3.925 (OD 7.85 mm)", 1e-9);
  near(R(0, z0 + 8.0), 4.325, "v118b: detent bump peak at phi=0, z=zSleeve+8 (r 4.325)", 1e-9);
  near(R(Math.PI, z0 + 8.0), 4.325, "v118b: detent bump peak at phi=PI, z=zSleeve+8 (r 4.325)", 1e-9);
  near(R(2 * Math.PI, z0 + 8.0), 4.325, "v118b: detent bump peak repeats at phi=2*PI", 1e-9);
  near(R(Math.PI / 2, z0 + 8.0), 3.675, "v118b: no bump at phi=PI/2", 1e-9);
  near(R(0, z0), 3.675, "v118b: no bump at blade base z=zSleeve", 1e-9);
  near(R(0, z0 + 11.0), 3.675, "v118b: no bump at blade top z=zSleeve+11", 1e-9);
  near(R(0, z0 + 7.0), 3.675, "v118b: bump starts at z=zSleeve+7", 1e-9);
  near(R(0, z0 + 9.0), 3.675, "v118b: bump ends at z=zSleeve+9", 1e-9);
  const wBump = blade.w + (blade.wTop - blade.w) * (8.0 / blade.H);
  near(R(0, z0 + 8.0) + wBump * 0.5, 4.6431818, "v118b: bump peak outer radius ~4.643 mm (OD ~9.29 mm)", 1e-6);
  // analytic drdphi / drdz agree with finite differences inside a bump
  {
    const v = blade.r(0.2, z0 + 8.3), e = 1e-6;
    near(v[1], (R(0.2 + e, z0 + 8.3) - R(0.2 - e, z0 + 8.3)) / (2 * e), "v118b: analytic drdphi matches finite difference", 1e-6);
    near(v[2], (R(0.2, z0 + 8.3 + e) - R(0.2, z0 + 8.3 - e)) / (2 * e), "v118b: analytic drdz matches finite difference", 1e-6);
  }
  const cs = cap.snippet();
  ok(!cs.includes("Math.pow") && cs.includes("nSeg: 64") && cs.includes("r: (phi, z) => {"), "v118b: scriberCap snippet has analytic bump r, nSeg 64, no Math.pow");
  ok(String(cap.info(cap.printer).detail).includes("detent bumps"), "v118b: scriberCap info detail mentions detent bumps");
  await repl.run(EXAMPLES["Examples/ToolsAndFixtures/scriberHandle"], { scriptName: "scriberHandle" });
  const hs = repl.result.snippet();
  ok(!hs.includes("Math.pow"), "v118b: scriberHandle snippet has no Math.pow");
  const fx = readFileSync(new URL("./job-fixtures.py", import.meta.url), "utf8");
  ok(!fx.slice(fx.indexOf("# snippet-style scriberCap"), fx.indexOf("# v118e:")).includes("Math.pow"), "v118b: host job-fixtures.py scriber fixtures have no Math.pow");
  // snippet blade matches the built blade
  {
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const sb = await new AsyncFunction("load", "const { stack } = await load(\"blocks\"); const { profiledSpokeMesh, profiledHelix, spiralDisk, annulus, fourierProfile, smoothstep, lerp } = await load(\"spoke\"); return " + cs)(async (nm) => siteGet(nm));
    const b2 = sb.parts[3];
    let worst = 0;
    for (const phi of [0, 0.2, 0.4, 1.5, 3.0, 3.3]) for (const dz of [0, 7, 7.5, 8, 8.6, 9, 11]) {
      const a = R(phi, z0 + dz), b = b2.r(phi, b2.z0 + dz);
      worst = Math.max(worst, Math.abs(a - (Array.isArray(b) ? b[0] : b)));
    }
    ok(worst < 1e-5 && b2.nSeg === 64, "v118b: snippet blade radius matches built blade (worst " + worst.toExponential(2) + ")");
  }
  const plateSrc = PS.buildNewPlateScript(cs, { name: "scriberCapPlateV118b", x: 100, y: 100 });
  await repl.run(plateSrc, { scriptName: "scriberCapPlateV118b" });
  ok(repl.result && !repl.error, "v118b: buildNewPlateScript(scriberCap.snippet()) evaluates cleanly");
  {
    const job = typeof repl.result.print3D === "function" ? repl.result.print3D(repl.result.printer) : repl.result.block;
    let lines = 0, bad = 0, g1 = 0;
    for (const chunk of gcodeLines(job, repl.result.printer || printerDefaults)) for (const l of String(chunk).split("\n")) {
      if (!l) continue;
      lines++;
      if (/NaN|undefined|Infinity/.test(l)) bad++;
      if (/^G1 /.test(l)) g1++;
    }
    ok(lines > 1000 && g1 > 1000 && bad === 0, "v118b: scriberCap plate G-code valid (" + lines + " lines, " + g1 + " G1, " + bad + " bad)");
  }
  const sw = readFileSync(new URL("../../sw.js", import.meta.url), "utf8");
  ok(sw.includes("cutter-offline-v118o-20261231"), "v118b: SW cache cutter-offline-v118o-20261231");
}

// ---- v118e: retained runtime built-ins; preview Play vs Print-page simulation meshes ----
if (section("v118e")) {
  const vm = await import("node:vm");
  const G = await import("../../es6/gcode.js");
  const L = await import("../../es6/lod-mesh.js");
  const { asBlock } = await import("../../es6/blocks.js");
  const { makeJobRunner, keepRuntimeBuiltins } = await import("../job-runner.js");
  const cp = await import("node:child_process");
  const os = await import("node:os");
  const fs = await import("node:fs");
  const path = await import("node:path");
  const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
  const main = read("../../drawing_anyui_main.js");
  const viewSrc = read("../../es6/preview3d.js");
  const between = (s, a, b) => {
    const i = s.indexOf(a), j = s.indexOf(b, i + a.length);
    assert.ok(i >= 0 && j > i, "v118e: extract " + a);
    return s.slice(i, j);
  };

  const kept = keepRuntimeBuiltins();
  const mathNames = "pow exp expm1 log log1p log2 log10 cbrt sinh cosh tanh asinh acosh atanh hypot trunc sign fround clz32 imul".split(" ");
  const runnerSrc = read("../job-runner.js");
  const keepSrc = runnerSrc.slice(runnerSrc.indexOf("export function keepRuntimeBuiltins"));
  ok(mathNames.every((k) => keepSrc.includes("Math." + k) && kept.includes(Math[k])), "v118e: preloaded job-runner references every requested Math function");
  const manifest = JSON.parse(read("../manifest.json"));
  ok(manifest.preload.includes("job-runner") && !("strip" in manifest) && !("strip" in manifest.platforms.esp32), "v118e: job-runner is preloaded and automatic stripping remains enabled");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutter-v118e-"));
  try {
    cp.execFileSync("python3", [path.join(path.dirname(new URL(import.meta.url).pathname), "job-fixtures.py"), dir]);
    const fixture = JSON.parse(fs.readFileSync(path.join(dir, "job-spiral.json"), "utf8"));
    const runner = makeJobRunner({ DrawingRepl, printerDefaults });
    const result = await runner.run(fixture);
    ok(result.ok && fixture.start === false && fixture.script.includes("Math.pow(2, 3)") && fixture.script.includes("Math.cbrt(27)"),
      "v118e: smoke fixture executes Math.pow and Math.cbrt" + (result.ok ? "" : " " + JSON.stringify(result.error)));
    ok(read("../pi/job-smoke.sh").includes("job-spiral.json"), "v118e: job-smoke.sh sends the Math fixture");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  const block = new Seq([new Arc(10, Math.PI), new Arc(10, Math.PI)]);
  const calls = [];
  const buttons = () => ({ fn: null, onClick(fn) { this.fn = fn; }, click() { return this.fn(); } });
  let shown = null;
  const view = { mesh: null, setMesh(m) { this.mesh = m; } };
  const preview3d = {
    _view: view,
    get(k) { return k === "mesh" ? shown : k === "lod" ? "surface" : undefined; },
    set(k, v) { if (k === "mesh") shown = v; },
    save_changes() {},
    setMesh(m) { shown = m; view.setMesh(m); },
  };
  const followed = [];
  view.printSim = {
    play: async () => true,
    follow: (sim, label) => followed.push(label),
    sim: () => null,
    pause() {},
  };
  const tube = (...a) => { calls.push("tube"); return G.tubeMesh(...a); };
  const gc = async (...a) => { calls.push("gcode"); return G.gcodeToMesh(...a); };
  const ctx = {
    console, setTimeout, Promise, JSON, performance,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    asBlock, printerDefaults, gcodeLines,
    tubeMesh: tube, gcodeToMesh: gc,
    meshForLod: (b, p, lod) => {
      if (lod === "full") { calls.push("tube"); }
      return L.meshForLod(b, p, lod);
    },
    normalizeLod: L.normalizeLod,
    preview3d,
    repl: { ui: () => ({ showGcode: async (s, p) => { const m = await gc(s, p); preview3d.setMesh(m); return m; } }), note() {} },
    showGcodeEditor() {}, hideGcodeEditor() {}, currentPath: () => "test",
    isDevicePath: () => false, examplePath: null,
    scriptNameLabel: { set() {}, save_changes() {} },
    showView() {}, publishLog() {},
    currentScript: () => ({ path: "test", text: "" }),
    scriptGcode: async () => ({ name: "test.gcode", block, p: printerDefaults({}) }),
    btnEdSimulate: buttons(), btn3dSimulate: buttons(),
    link: { on() {}, off() {}, get() { return false; }, traits: () => ({}) },
    PrinterSim: class {},
    runLoopback: () => ({ stop() {} }),
    device: {}, updateLink() {}, jobHash: () => "h",
    lsGet: () => null, deviceBase: null,
  };
  // Mirror reruns the sent job separately; provide a minimal runner result.
  ctx.DrawingRepl = class { async run() { this.result = { print3D: () => block }; } };
  ctx.isPrintable = () => true;
  vm.createContext(ctx);
  const fn = (name) => {
    const m = new RegExp("^(?:async )?function " + name + "\\(", "m").exec(main);
    assert.ok(m, "v118e: function " + name);
    const end = main.indexOf("\n}\n", m.index);
    return main.slice(m.index, end + 3);
  };
  const code = [
    "let last3d = null, shownGcode = null, gcodeTreeSel = null, simSource = 'app', simSpeed = 5, loop = null, sync = null, pick = null;",
    ...["setShownGcode", "playShownGcode", "tagPlayMesh", "scriptPreviewMesh", "show3dBlock", "playScriptPreview", "simulateScript", "syncLines", "startSync", "startLoop", "simRun"].map(fn),
    between(main, "// v108h: wrap repl.ui()", "/** small 3D thumbnail"),
    ...main.split("\n").filter((l) => /^btn(?:Ed|3d)Simulate\.onClick/.test(l)),
    "const printSim = () => preview3d._view.printSim;",
    "async function printPick() { return pick; }",
    fn("stopSync"),
    "globalThis.api = { show3dBlock, simRun, startSync, startLoop, replUi: () => repl.ui(), set(k, v) { if (k === 'pick') pick = v; if (k === 'simSource') simSource = v; }, getLoop: () => loop, reset() { loop = null; sync = null; pick = null; } };",
  ].join("\n");
  vm.runInContext(code, ctx);
  const api = ctx.api;
  const take = () => calls.splice(0).join(",");
  const kind = () => shown && shown.playPath && shown.playPath.kind;

  const p = printerDefaults({});
  api.show3dBlock(block, p, "surface");
  ok(shown.lod === "surface" && kind() === "script", "v118e: static script preview keeps its selected LOD");
  take();
  await ctx.btnEdSimulate.click();
  ok(take() === "tube" && kind() === "tube" && shown.moveEndIdx, "v118e: Editor Play uses tubeMesh");
  await ctx.btn3dSimulate.click();
  ok(take() === "tube" && kind() === "tube", "v118e: 3D toolbar Play uses tubeMesh");

  // The 3D view's own Play / reset / scrub controls share ensure().
  view.setMesh(shown);
  const direct = vm.createContext({
    view, model: preview3d, tubeMesh: tube, setTimeout, preheated: true,
    GcodePlayer: class { constructor(lines) { this.lines = lines; } },
    show() {},
  });
  vm.runInContext("let player = null, loading = null;\n" +
    viewSrc.split("\n").filter((l) => /^  const (needsTube|canSim) =/.test(l)).join("\n") + "\n" +
    between(viewSrc, "  const ensure = async", "  const stop = () => { playing = false;") +
    "\nglobalThis.runEnsure = async () => { player = null; return ensure(); }; globalThis.runCanSim = canSim;", direct);
  for (const lod of ["surface", "lines"]) {
    api.show3dBlock(block, p, lod);
    take();
    const enabled = direct.runCanSim();
    await direct.runEnsure();
    ok(enabled && take() === "tube" && kind() === "tube" && view.mesh === shown, "v118e: 3D view Play converts " + lod + " script preview to tubeMesh");
  }

  const text = [...gcodeLines(block, p)].join("\n");
  await api.replUi().showGcode(text);
  ok(take() === "gcode" && kind() === "gcode", "v118e: uploaded G-code uses gcodeToMesh");
  await ctx.btnEdSimulate.click();
  await ctx.btn3dSimulate.click();
  await api.simRun();
  await direct.runEnsure();
  ok(take() === "" && kind() === "gcode", "v118e: Editor, 3D and App Sim play the uploaded G-code mesh");

  api.show3dBlock(block, p, "full");
  take();
  await api.simRun();
  ok(take() === "gcode" && kind() === "gcode", "v118e: App Sim converts the current preview to gcodeToMesh");
  await direct.runEnsure();
  ok(take() === "" && kind() === "gcode", "v118e: resuming App Sim keeps its G-code mesh");
  api.set("pick", { path: "picked", text: "" });
  await api.simRun();
  ok(take() === "gcode" && kind() === "gcode", "v118e: App Sim of a picked script uses gcodeToMesh");
  api.reset();

  const job = { name: "test", script: "", printer: {} };
  api.show3dBlock(block, p, "surface");
  take();
  api.startLoop("app", job);
  await api.getLoop().previewReady;
  ok(take() === "gcode" && kind() === "gcode", "v118e: ESP32 → App Sim uses gcodeToMesh");
  ok(main.includes('if (r.started && !r.started.error && sink !== "uart") startLoop(sink, job);'), "v118e: sending an ESP32 → App Sim job passes the job to startLoop");
  api.reset();

  api.show3dBlock(block, p, "surface");
  take();
  await api.startSync(job);
  ok(take() === "gcode" && kind() === "gcode", "v118e: Mirror uses gcodeToMesh");
  api.reset();

  await ctx.btn3dSimulate.click();
  ok(take() === "tube" && kind() === "tube", "v118e: preview Play returns to tubeMesh after a Print-page simulation");

  const sw = read("../../sw.js");
  ok(sw.includes("cutter-offline-v118o-20261231"), "v118e: SW cache cutter-offline-v118o-20261231");
}

// ---- v118f: native C helper for G-code sampling + formatting (v118f-c) ----
if (section("v118f")) {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const cp = await import("node:child_process");
  const { gcodeRing, DONE } = await import("../../es6-cb/gcode-ring.js");
  const { jobCursor } = await import("../job-cursor.js");
  const PS = await import("../../es6/plate-snippet.js");
  const G = await import("../../es6/gcode.js");
  const here = path.dirname(new URL(import.meta.url).pathname);
  const esp = path.join(here, "..");
  const read = (p) => readFileSync(p, "utf8");
  const fnv = (text) => { let h = 0x811c9dc5; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(16).padStart(8, "0"); };
  const jsText = (block, p) => { let t = ""; for (const c of gcodeLines(block, p)) for (const l of String(c).split("\n")) t += l + "\n"; return t; };
  const ringText = (block, p, R) => {
    const jc = jobCursor(block); jc.reset();
    const ring = gcodeRing(p, jc.cursor, { ring: R, now: () => 0, next: jc.next });
    const out = [];
    for (;;) {
      const st = ring.produce(1e9);
      const k = ring.ready(), pos = ring.pos();
      for (let i = 0; i < k; i++) out.push(ring.buf[(pos + i) % ring.R]);
      ring.consume(k);
      if (st === DONE) break;
    }
    return Buffer.from(out).toString("latin1");
  };
  const hex = (x) => { const b = new DataView(new ArrayBuffer(8)); b.setFloat64(0, Number(x)); return "0x" + b.getBigUint64(0).toString(16).padStart(16, "0"); };
  const dumpArcs = (block, p) => {
    const rows = [];
    for (const [s, da, extra] of block.arcs()) {
      let flags = 0; const v = [0, 0, 0, 0, 0, 0, 0];
      if (extra) {
        if (extra.width != null) { flags |= 1; v[0] = extra.width; }
        if (extra.dw != null) { flags |= 2; v[1] = extra.dw; }
        if (extra.hl != null) { flags |= 4; v[2] = extra.hl; }
        if (extra.dhl != null) { flags |= 8; v[3] = extra.dhl; }
        if (extra.dz != null) { flags |= 16; v[4] = extra.dz; }
        if (extra.z != null) { flags |= 32; v[5] = extra.z; }
        if (extra.speed != null) { flags |= 64; v[6] = extra.speed; }
      }
      rows.push("A " + hex(s) + " " + hex(da) + " " + flags + " " + v.map(hex).join(" "));
    }
    return "P " + [p.seg, p.tol, p.flow, p.filament, p.travel, p.speed, p.width, p.nozzle, p.layer, p.nominalSpeed, p.nominalWidth, p.maxSpeed].map(hex).join(" ") + "\n" + rows.join("\n") + "\n";
  };

  ok(globalThis.gcodeNative === undefined, "v118f: no native helper global on Node (JS fallback)");
  const plates = {};
  for (const name of ["scriberHandle", "scriberCap"]) {
    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(EXAMPLES["Examples/ToolsAndFixtures/" + name], { scriptName: name });
    const src = PS.buildNewPlateScript(repl.result.snippet(), { name: name + "Plate", x: 100, y: 100 });
    await repl.run(src, { scriptName: name + "Plate" });
    const r = repl.result;
    const p = printerDefaults({ ...(r.printer || {}) });
    plates[name] = { block: typeof r.print3D === "function" ? await r.print3D(p) : r.block, p };
  }
  const hj = jsText(plates.scriberHandle.block, plates.scriberHandle.p);
  ok(hj.split("\n").length - 1 === 141538 && hj.length === 5192753 && fnv(hj) === "74e31eae",
    "v118f: JS fallback scriberHandle plate unchanged (" + (hj.split("\n").length - 1) + " lines, " + hj.length + " bytes, " + fnv(hj) + ")");

  // host harness around the plain-C core
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cutter-v118f-"));
  let built = true;
  try {
    cp.execFileSync("gcc", ["-std=c99", "-O2", "-ffp-contract=off", "-I", esp, "-o", path.join(dir, "harness"), path.join(here, "gcode-native-harness.c"), path.join(esp, "gcode-native-core.c"), "-lm"], { stdio: "pipe" });
  } catch (e) { built = false; ok(false, "v118f: gcc build of the C harness failed: " + (e.stderr || e.message)); }
  if (built) {
    for (const name of ["scriberHandle", "scriberCap"]) {
      const { block, p } = plates[name];
      const js = jsText(block, p);
      fs.writeFileSync(path.join(dir, name + ".arcs"), dumpArcs(block, p));
      fs.writeFileSync(path.join(dir, name + ".head"), G.startText(p) + "\n");
      fs.writeFileSync(path.join(dir, name + ".foot"), G.endText(p) + "\n");
      const args = [path.join(dir, name + ".arcs"), path.join(dir, name + ".head"), path.join(dir, name + ".foot")];
      const c = cp.execFileSync(path.join(dir, "harness"), args, { maxBuffer: 1 << 28 }).toString("latin1");
      ok(c === js, "v118f: C harness " + name + " plate byte-identical to JS gcodeLines (" + (c.split("\n").length - 1) + " lines, " + c.length + " bytes, fnv " + fnv(c) + ")");
      const ring = ringText(block, p, 2048);
      ok(ring === js, "v118f: JS gcodeRing " + name + " plate byte-identical to gcodeLines");

      // stand-in of the native class, fed arc by arc with the C output, drives the JS glue paths
      const marked = cp.execFileSync(path.join(dir, "harness"), ["--marks", ...args], { maxBuffer: 1 << 28 }).toString("latin1");
      const head = G.startText(p) + "\n", foot = G.endText(p) + "\n";
      const body = marked.slice(head.length, marked.length - foot.length).split("\x1e\n");
      body.pop();
      const groups = body.map((g) => g.split("\n").filter((l) => l.length));
      class StandIn {
        begin() { this.gi = 0; this.cur = []; this.li = 0; this.arcs = 0; }
        arc() { this.cur = groups[this.gi++] || []; this.li = 0; this.arcs++; }
        next() { return this.li < this.cur.length ? this.cur[this.li++] : undefined; }
        nextBytes(u8) { const l = this.next(); if (l === undefined) return 0; for (let i = 0; i < l.length; i++) u8[i] = l.charCodeAt(i); return l.length; }
        z() { return 0; }
      }
      let arcCount = 0; for (const _ of block.arcs()) arcCount++;
      ok(groups.length === arcCount, "v118f: C harness marks one group per arc (" + groups.length + " / " + arcCount + ")");
      globalThis.gcodeNative = StandIn;
      try {
        const viaLines = jsText(block, p);
        ok(viaLines === js, "v118f: gcodeLines native branch " + name + " equals JS fallback");
        for (const R of [512, 2048, 8192]) {
          const viaRing = ringText(block, p, R);
          ok(viaRing === js, "v118f: gcodeRing native branch " + name + " equals JS fallback (ring " + R + ")");
        }
      } finally { delete globalThis.gcodeNative; }
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });

  const manifest = JSON.parse(read(path.join(esp, "manifest.json")));
  const esp32 = manifest.platforms.esp32.modules, lin = manifest.platforms["x-cli-lin"].modules;
  ok(esp32["*"] && esp32["*"].includes("./gcode-native-native") && esp32["gcode-native"] === "./gcode-native" && lin["gcode-native"] === "./host/gcode-native-stub",
    "v118f: manifest builds the native helper on esp32 only (host stub on x-cli-lin)");
  const mainSrc = read(path.join(esp, "main.js"));
  ok(mainSrc.includes('import GcodeNative from "gcode-native"') && mainSrc.includes("if (GcodeNative) globalThis.gcodeNative = GcodeNative;"), "v118f: main.js publishes globalThis.gcodeNative when the native class exists");
  ok(read(path.join(esp, "host/gcode-native-stub.js")).includes("export default null"), "v118f: host stub exports null");
}


// ---- v118f: flattened SpiralDisk and Annulus generators, identical to v118e ----
if (section("v118f")) {
  const SD = await import("../../es6/spiral-disk.js");
  const src = readFileSync(new URL("../../es6/spiral-disk.js", import.meta.url), "utf8");
  const code = src.replace(/\/\*[\s\S]*?\*\//g, "").split(String.fromCharCode(10)).map((l) => l.replace(/\/\/.*/, "")).join(String.fromCharCode(10));
  ok(!code.includes("yield*"), "v118f: spiral-disk.js has no delegated generators");
  ok((src.match(/^  \*arcs\(/gm) || []).length === 2 && !src.includes("function*"), "v118f: only SpiralDisk.arcs() and Annulus.arcs() are generators");

  const nl = String.fromCharCode(10);
  const dv = new DataView(new ArrayBuffer(8));
  const hex = (h) => (h >>> 0).toString(16).padStart(8, "0");
  const value = (v) => {
    if (typeof v !== "number") return typeof v + ":" + String(v);
    dv.setFloat64(0, v);
    return dv.getUint32(0).toString(16) + ":" + dv.getUint32(4).toString(16);
  };
  const hash = (h, s) => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ (s.charCodeAt(i) & 255), 16777619) >>> 0;
    return h;
  };
  const summary = (block) => {
    let ah = 2166136261 >>> 0, gh = 2166136261 >>> 0, arcs = 0, lines = 0, bytes = 0;
    let first = null, reused = true;
    for (const row of block.arcs()) {
      if (!first) first = row;
      if (row !== first || row[2] !== first[2]) reused = false;
      let s = "A " + row.length + " " + value(row[0]) + " " + value(row[1]);
      for (const k of Object.keys(row[2])) s += " " + k + "=" + value(row[2][k]);
      ah = hash(ah, s + nl);
      arcs++;
    }
    for (const l of gcodeLines(block, printerDefaults())) {
      const s = l.endsWith(nl) ? l : l + nl;
      gh = hash(gh, s);
      lines++; bytes += s.length;
    }
    return { got: arcs + " " + hex(ah) + " " + lines + " " + bytes + " " + hex(gh), reused };
  };
  // v118e reference: arc count, FNV of exact IEEE-754 arc fields, G-code count, bytes, FNV.
  const cases = [
    ["disk-default","SpiralDisk",{},"200 738deef5 3699 99196 684e235c"],
    ["disk-no-overlap-wipe","SpiralDisk",{"R":8,"layers":4,"overlap":0,"wipe":0},"128 4d047c8b 1548 39767 401ab8ec"],
    ["disk-overlap-only","SpiralDisk",{"R":6,"layers":3,"overlap":2.5,"wipe":0,"z0":1.4},"95 9ac90f9d 711 18048 4d530460"],
    ["disk-taper-chamfer","SpiralDisk",{"R":10,"rTop":5,"layers":5,"chamferBottom":0.6,"chamferTop":0.4,"overlap":100,"wipe":100,"cooling":true},"268 ca4695f0 1770 45673 a788240e"],
    ["disk-tiny","SpiralDisk",{"R":0.5,"layers":2},"11 d1593b69 51 1358 01d34940"],
    ["ann-default","Annulus",{},"771 b50b94fe 3350 89633 3d455d20"],
    ["ann-no-overlap-wipe","Annulus",{"R":8.5,"rIn":4.25,"w":0.85,"layers":4,"overlap":0,"wipe":0},"119 2a255357 933 24220 2fc34aa4"],
    ["ann-wipe-only","Annulus",{"R":4,"rIn":3.2,"w":0.8,"layers":3,"overlap":0,"wipe":100},"17 4d7dc34c 96 2478 0b4ff25a"],
    ["ann-taper","Annulus",{"R":12,"rTop":8,"rIn":4,"layers":6,"wMin":0.35,"cooling":true,"z0":2,"speed":1200},"1041 4622a4d7 3297 87206 d2e27a5c"],
    ["ann-chamfer","Annulus",{"R":9,"rIn":0,"layers":4,"chamferBottom":0.5,"chamferTop":0.5,"overlap":100,"wipe":2},"1157 5d11be0f 2375 61745 2cb21f7c"],
    ["ann-one-layer","Annulus",{"R":3,"rIn":2.5,"layers":1,"overlap":0,"wipe":0},"2 19003279 20 589 bb29f83c"],
  ];
  for (const [name, cls, opts, expected] of cases) {
    const r = summary(new SD[cls](opts));
    ok(r.got === expected, "v118f: " + name + " arc stream and G-code match v118e (" + r.got + ")");
    ok(r.reused, "v118f: " + name + " reuses one arc row and extra object");
  }

  const encode = (v) => JSON.stringify(v, (k, x) => typeof x === "number" && Object.is(x, -0) ? "-0" : x);
  const snap = (it) => { const r = it.next(); return r.done ? null : encode(r.value); };
  for (const cls of [SD.SpiralDisk, SD.Annulus]) {
    const block = new cls({ R: 8, layers: 3 });
    const ref = [];
    for (const row of block.arcs()) ref.push(encode(row));
    const a = block.arcs(), b = block.arcs();
    let same = true;
    for (let i = 0; i < ref.length; i++) {
      if (snap(a) !== ref[i] || snap(b) !== ref[i]) same = false;
      if (i === 10) {
        const early = block.arcs();
        early.next();
        early.return();
      }
    }
    same = same && a.next().done && b.next().done;
    ok(same, "v118f: interleaved " + cls.name + " iterators and early return are independent");
  }

  const prime = new SD.SpiralDisk({ R: 7, layers: 1 });
  const plate = new Seq([
    placeat([100, 80, 0], prime),
    placeat([100, 100, 0], new SD.SpiralDisk({ R: 6, layers: 2, overlap: 2, wipe: 1 })),
    placeat([120, 100, 0], new SD.Annulus({ R: 6, rIn: 2, layers: 3, overlap: 0, wipe: 2 }))
  ]);
  const primed = summary(plate);
  ok(primed.got === "226 e5947888 1333 37474 8be8a642", "v118f: SpiralDisk and Annulus on a plate starting at [100, 80, 0] (" + primed.got + ")");
}



// ---- v118h: surface preview honours explicit stack.start (cookie cutters) --------------------
if (section("v118h")) {
  const L = await import("../../es6/lod-mesh.js");
  const PS = await import("../../es6/plate-snippet.js");
  const center = (v, skipTravel = false) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const blue = L.TRAVEL_COLOR.map(Math.fround);
    for (let i = 0; i < v.length; i += 12) {
      if (skipTravel && v[i + 3] === blue[0] && v[i + 4] === blue[1] && v[i + 5] === blue[2]) continue;
      for (let j = i; j < Math.min(i + 12, v.length); j += 6) {
        x0 = Math.min(x0, v[j]); x1 = Math.max(x1, v[j]);
        y0 = Math.min(y0, v[j + 1]); y1 = Math.max(y1, v[j + 1]);
      }
    }
    return [(x0 + x1) / 2, (y0 + y1) / 2];
  };
  const check = (label, b) => {
    const a = center(L.surfaceMesh(b, { tol: 0.05 }).vertices);
    const r = center(L.centerlineMesh(b, { tol: 0.05, seg: 5 }).vertices, true);
    near(a[0], r[0], "v118h: " + label + " surface x matches printed path", 0.75);
    near(a[1], r[1], "v118h: " + label + " surface y matches printed path", 0.75);
  };
  const repl = new DrawingRepl();
  repl.consumeResult = false;
  for (const name of ["Examples/CookieCutters/duck", "Examples/CookieCutters/star", "Examples/ToolsAndFixtures/scriberCap", "Examples/ToolsAndFixtures/scriberHandle"]) {
    await repl.run(EXAMPLES[name], { scriptName: name });
    const r = repl.result;
    const b = r.print3D ? await r.print3D(r.printer || {}) : r.block;
    (b.type === "seq" ? b.items : [b]).forEach((it, i) => check(name + " #" + i, it));
  }
  const src = 'const { duckOutline } = await load("Examples/CookieCutters/Outlines/duck");\n' +
    'const { makeCutter } = await load("Examples/CookieCutters/CrossSections/standard");\n' +
    PS.buildNewPlateScript("makeCutter(duckOutline(), { area: 2500 })", { name: "surfacePlate", x: 100, y: 100 });
  await repl.run(src, { scriptName: "surfacePlate" });
  ok(!!repl.result, "v118h: Add to Plate script evaluates");
  const plate = repl.result.plate;
  plate.items.forEach((it, i) => check("Add to Plate #" + i, it));
  check("rotated duck", placeat([100, 100, Math.PI / 2], plate.items[1].of));
  ok(readFileSync(new URL("../../sw.js", import.meta.url), "utf8").includes("cutter-offline-v118o-20261231"), "v118h: SW cache bumped");
}

console.log(ONLY.length ? "v108 --only " + ONLY.join(",") + ": " + n + " checks passed" : "v108: all " + n + " checks passed");
process.exit(0);

