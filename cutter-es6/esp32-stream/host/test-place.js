#!/usr/bin/env node
// v106/v107 unit tests: seq + placeat placement (blocks.js / place.js), block.start, rigid nesting, arrange compatibility,
// walk-time travel from the TRACKED head pose (blocks that end early), centroid / scaleToArea / centerOn, the examples
// (hotendPrimer, duckCookieCutter, starCutter, buildPlate) as jobs, and the job-cursor (generator) G-code == gcodeLines through seq + placeat.
//   node host/test-place.js
import assert from "node:assert/strict";
import { Arc, Block, Helix, Seq, Scale } from "../../es6/blocks.js";
import * as PL from "../../es6/place.js";
import { place, arrange, placeat, centroid, scaleToArea, centerOn } from "../../es6/place.js";
import { DrawingRepl, EXAMPLES } from "../../es6/drawing-repl.js";
import { gcodeLines, printerDefaults, tubeMesh, gcodeToMesh } from "../../es6/gcode.js";
import { gcodeRing, DONE } from "../../es6-cb/gcode-ring.js";
import { makeJobRunner } from "../job-runner.js";
import { jobCursor } from "../job-cursor.js";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; if (process.env.V) console.log("ok  ", m); };
const near = (a, b, m, e = 1e-6) => ok(Math.abs(a - b) < e, m + " (" + a + " vs " + b + ")");
const seg = (s, a = 0, f) => new Arc(s, a, f);
const seq = (...a) => new Seq(a);

/** world points [x, y, θ, drawn] after every row, starting at pose0 */
function walk(block, pose0 = [0, 0, 0]) {
  let [x, y, th] = pose0;
  const out = [];
  for (const [s, d = 0, ex] of block.arcs()) {
    const h = d / 2, ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
    x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += d;
    out.push([x, y, th, !(ex && ex.width === 0) && Math.abs(s) > 1e-12]);
  }
  return out;
}
const drawn = (pts) => pts.filter((p) => p[3]);

// placeat: travel in the seq's local frame, then the part
ok(!("goto" in PL) && !("Goto" in PL), "goto is removed");
{
  const b = seq(placeat([10, 5, Math.PI / 2], seg(4)));
  const I = b.interface();
  near(I[0], 10, "placeat x"); near(I[1], 9, "placeat y + part along θ = 90°"); near(I[2], Math.PI / 2, "placeat θ (wrapped turns)");
  const pts = drawn(walk(b));
  near(pts[0][0], 10, "first drawn row ends at x 10"); near(pts[0][1], 9, "… y 9");
  const fast = seq(seg(3), seg(4, Math.PI));
  ok(!fast._hasPlaceat() && fast._kids({}) === fast.items, "seq without placeat: untouched fast path");
}
// block.start: placeat puts the part's origin on the target
{
  const part = seg(10, 2 * Math.PI); // circle, start at the bottom
  part.start = [0, -10 / (2 * Math.PI), 0, null];
  const b = placeat([50, 50, 0], part); // alone (no enclosing seq): travels from [0, 0, 0]
  const pts = drawn(walk(b));
  const r = 10 / (2 * Math.PI);
  near(pts[0][0], 50, "start: closed circle ends where it starts, x 50"); near(pts[0][1], 50 - r, "… y 50 - r (origin = centre)");
  const rot = drawn(walk(seq(placeat([50, 50, Math.PI / 2], part))));
  near(rot[0][0], 50 + r, "rotated 90°: start at x 50 + r"); near(rot[0][1], 50, "… y 50");
}
// rigid nesting: placing a sub-assembly = transforming all its points
{
  const A = seq(seg(10), seg(5, Math.PI / 2), seg(3));
  const B = seg(8, Math.PI);
  B.start = [1, -2, 0.3, null];
  const sub = seq(placeat([0, 0, 0], A), placeat([20, 5, Math.PI / 4], B), placeat([-3, 7, 1], A));
  const P = [100, 100, Math.PI / 3];
  const placed = placeat(P, sub);
  const p0 = walk(sub), p1 = walk(placed);
  const off = p1.length - p0.length;
  ok(off >= 0, "placed walk has the extra travel rows");
  const c = Math.cos(P[2]), s = Math.sin(P[2]);
  let worst = 0;
  for (let i = 0; i < p0.length; i++) {
    const [x, y] = p0[i], q = p1[i + off];
    worst = Math.max(worst, Math.hypot(P[0] + c * x - s * y - q[0], P[1] + s * x + c * y - q[1]));
  }
  near(worst, 0, "every point of the placed sub-assembly is the rigid image", 1e-9);
  const Is = sub.interface(), Ip = placed.interface();
  near(Ip[0], P[0] + c * Is[0] - s * Is[1], "interface x composes"); near(Ip[1], P[1] + s * Is[0] + c * Is[1], "interface y composes");
  near(Ip[2], P[2] + Is[2], "interface θ composes", 1e-9);
  const last = p0[p0.length - 1];
  near(Is[0], last[0], "interface = final local pose x", 1e-9); near(Is[1], last[1], "… y", 1e-9);
  let L = 0; for (const r of sub.arcs()) L += Math.abs(r[0]);
  near(sub.length(), L, "length() matches the rows (travels included)", 1e-9);
}
// z: higher → Z up first, lower → Z down last (absolute extra.z)
{
  const b = seq(placeat([0, 0, 0, 5], seg(1)), placeat([10, 0, 0, 0.2], seg(1)));
  const rows = []; for (const r of b.arcs()) rows.push([r[0], r[1], r[2] && r[2].z, r[2] && r[2].width]);
  ok(rows[0][0] === 0 && rows[0][2] === 5, "Z up first");
  const down = rows.findIndex((r, i) => i > 1 && r[2] === 0.2);
  ok(down > 0 && rows[down][0] === 0 && rows[down - 1][2] === 5, "XY at z 5, then Z down to 0.2");
}
// arrange compatibility: same rows as seq + placeat; place = placeat(pose, block)
{
  const a = seg(5, 1), b = seg(7, -0.5);
  const x = arrange([place(a, [10, 0, 0]), place(b, [20, 10, 1.2])]);
  const y = seq(placeat([10, 0, 0], a), placeat([20, 10, 1.2], b));
  const wx = walk(x), wy = walk(y);
  ok(wx.length === wy.length && wx.every((p, i) => Math.hypot(p[0] - wy[i][0], p[1] - wy[i][1]) < 1e-12), "arrange == seq + placeat");
  const wb = drawn(wx);
  const ib = a.interface();
  // the second part starts at (20, 10) whatever the first part's end heading (v105 Arrange composed in the wrong frame)
  near(wb[1][0], 20 + Math.cos(1.2 + -0.25) * 7 * Math.sin(0.25) / 0.25, "second part placed absolutely (x)", 1e-9);
}
// area scaling + centroid handle
{
  const sq = seq(seg(10), seg(0, Math.PI / 2), seg(20), seg(0, Math.PI / 2), seg(10), seg(0, Math.PI / 2), seg(20), seg(0, Math.PI / 2));
  const c = centroid(sq);
  near(c.area, 200, "centroid(): rectangle area"); near(c.cx, 5, "cx"); near(c.cy, 10, "cy");
  const big = scaleToArea(sq, 3000);
  ok(Math.abs(Math.abs(big.area()) - 3000) / 3000 < 0.01, "scaleToArea: |area| within 1 % of 3000 mm²");
  centerOn(big, big);
  for (const th of [0, 0.7]) {
    const pts = drawn(walk(seq(placeat([100, 100, th], big))));
    const poly = pts.map((p) => [p[0], p[1]]);
    let A = 0, X = 0, Y = 0;
    for (let i = 0; i < poly.length; i++) { const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length]; const k = x0 * y1 - x1 * y0; A += k; X += (x0 + x1) * k; Y += (y0 + y1) * k; }
    near(X / (3 * A), 100, "centroid lands on the target x (θ " + th + ")", 1e-6); near(Y / (3 * A), 100, "… y", 1e-6);
  }
}

// v107: the travel starts from where the head REALLY is (blocks that end earlier than their interface() says)
{
  // claims a 10 mm line, draws 4 mm (like a helix that breaks when it reaches its z)
  class Early extends Block {
    constructor() { super("early"); }
    computeInterface() { return { dx: 10, dy: 0, dtheta: 0, dz: 0 }; }
    *arcs() { yield [4, 0, undefined]; }
  }
  const b = seq(placeat([0, 0, 0], new Early()), placeat([30, 5, 0], seg(1)));
  const rows = []; for (const r of b.arcs()) rows.push([r[0], r[1]]);
  const line = rows.find((r, i) => i > 0 && r[0] > 0 && r[0] !== 1);
  near(line[0], Math.hypot(26, 5), "travel line starts at the real end (4, 0), not the predicted (10, 0)", 1e-12);
  const w = walk(b);
  near(w[w.length - 1][0], 31, "and the next part still lands at the target x", 1e-9); near(w[w.length - 1][1], 5, "… y", 1e-9);
  near(b.length(), 4 + Math.hypot(20, 5) + 1, "planning (length) uses the predicted end: documented limit", 1e-9);
  // a real Helix cut off at z = 2 (stand-in for a break on reaching a z); H = 10 is its interface dz
  class HelixTo extends Helix {
    *arcs(ctx, row) { let z = 0; for (const r of super.arcs(ctx, row)) { yield r; z += r[2].dz; if (z >= 2 - 1e-9) return; } }
  }
  const hx = new HelixTo(new Arc(20, 2 * Math.PI), { hl: 0.2, H: 10 });
  const c = seq(placeat([0, 0, 0, 0], hx), placeat([30, 5, 0, 3], seg(1)));
  const R = []; for (const r of c.arcs()) R.push([r[0], r[1], r[2] && r[2].z, r[2] && r[2].width]);
  const nh = R.findIndex((r) => r[3] === 0); // the first travel row
  ok(nh === 10, "helix stopped after 10 rows (z 2.0): " + nh);
  ok(R[nh][0] === 0 && R[nh][2] === 3, "travel from z 2 to 3: Z up first (z 10 was predicted: it would go down)");
  // scaled seq: targets scale with the rows
  const sc = walk(new Scale(seq(placeat([10, 0, 0], seg(1))), 2));
  near(sc[sc.length - 1][0], 22, "scale 2: target (10, 0) -> 20, part 1 -> 2", 1e-12);
}

// the examples as jobs (the board's path: job-runner + DrawingRepl + print3D)
const runner = makeJobRunner({ DrawingRepl, printerDefaults, store: null, log: () => {} });
const fnvOf = (block, printer) => {
  const jc = jobCursor(block);
  jc.reset();
  const g = gcodeRing(printer, jc.cursor, { next: jc.next, now: Date.now });
  let h = 0x811c9dc5;
  for (;;) {
    const st = g.produce(Date.now() + 1000);
    let k = g.ready();
    while (k > 0) { const pos = g.pos(), m = Math.min(k, g.R - pos); for (let i = 0; i < m; i++) { h ^= g.buf[pos + i]; h = Math.imul(h, 16777619) >>> 0; } g.consume(m); k -= m; }
    if (st === DONE) break;
  }
  return { kind: jc.kind, fnv: h.toString(16) };
};
const jobs = {};
for (const [name, want] of [["Examples/PrinterTests/hotendPrimer", "HotendPrimer"], ["Examples/CookieCutters/duck", "cutter"], ["Examples/CookieCutters/star", "cutter"], ["Examples/CookieCutters/mixedPlate", "plate"]]) {
  const r = await runner.run({ script: EXAMPLES[name] });
  ok(r.ok && r.via === "print3D", name + " runs, via print3D " + JSON.stringify(r.error || ""));
  const repl = new DrawingRepl();
  repl.consumeResult = false;
  await repl.run(EXAMPLES[name], { scriptName: name });
  repl.result.render2D(repl.ui());
  ok(repl.uses.length > 0, name + ": render2D() shows " + repl.uses.length + " use(s)");
  ok(repl.result && want in repl.result && typeof repl.result.render2D === "function" && typeof repl.result.render3D === "function", name + " returns " + want + " + render2D / render3D");
  let lines = 0, bad = 0, ext = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity;
  for (const chunk of gcodeLines(r.block, r.printer)) for (const l of chunk.split("\n")) {
    lines++;
    if (/NaN|undefined|Infinity/.test(l)) bad++;
    const m = /^G1 X(\S+) Y(\S+)(?: Z(\S+))?(?: E(\S+))?/.exec(l);
    if (m && m[4]) { ext++; const x = +m[1], y = +m[2]; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  }
  ok(bad === 0 && ext > 10, name + ": " + lines + " G-code lines, " + ext + " extruding, no NaN");
  ok(minX > 0 && maxX < 200 && minY > 0 && maxY < 200, name + ": on the 200 mm plate x " + minX.toFixed(1) + "…" + maxX.toFixed(1) + " y " + minY.toFixed(1) + "…" + maxY.toFixed(1));
  const mesh = tubeMesh(r.block, r.printer);
  const pos = mesh.positions || mesh.pos || mesh.vertices;
  ok(pos && pos.length > 0 && [...pos].every(Number.isFinite), name + ": tubeMesh " + (pos ? pos.length / 3 : 0) + " vertices, finite");
  const text = [...gcodeLines(r.block, r.printer)].join("\n");
  const gm = await gcodeToMesh(text, r.printer);
  const gpos = gm && (gm.positions || gm.pos || gm.vertices);
  ok(gpos && gpos.length > 0, name + ": gcodeToMesh " + (gpos ? gpos.length / 3 : 0) + " vertices");
  let h = 0x811c9dc5, tl = 0;
  for (const chunk of gcodeLines(r.block, r.printer)) for (const l of chunk.split("\n")) { const s = l + "\n"; tl++; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } }
  const b = fnvOf(r.block, r.printer);
  ok(b.fnv === h.toString(16), name + ": " + b.kind + " ring fnv " + b.fnv + " == gcodeLines " + h.toString(16));
  jobs[name] = { r, minX, maxX, kind: b.kind };
}
ok(Object.values(jobs).every((j) => j.kind === "generator"), "every job streams through the generator cursor");
ok(jobs["Examples/CookieCutters/mixedPlate"].r.devScripts.includes("Examples/PrinterTests/hotendPrimer") && jobs["Examples/CookieCutters/mixedPlate"].r.devScripts.includes("Examples/CookieCutters/Outlines/duck"), "v108i: mixedPlate as a board job loads outlines, cross-section, and HotendPrimer from built-in Examples");

// v118q: successive additions stay in one plate file and all parts are printed without overlapping.
{
  const PS = await import("../../es6/plate-snippet.js");
  const run = async (text) => {
    const r = new DrawingRepl(); r.consumeResult = false; r.hasUi = false;
    await r.run(text);
    ok(r.result, "v118q: plate script runs");
    return r.result;
  };
  const sample = async (path) => {
    const v = await new DrawingRepl().load(path);
    const values = {};
    for (const [k, p] of Object.entries(v.params || {})) values[k] = p.value;
    return PS.makeSnippet(values, v.snippet);
  };
  const duck = await sample("Examples/CookieCutters/duck");
  const star = await sample("Examples/CookieCutters/star");
  const cam = "(await load('Examples/PowerTransmission/spokeCam')).mesh";
  const flat = (b) => b.type === "seq" ? b.items.flatMap(flat) : [b];
  const files = new Map([["duckPlate", PS.buildNewPlateScript(duck, { name: "duckPlate" })]]);
  const check = async (count) => {
    ok(files.size === 1, "v118q: one plate file after " + count + " parts");
    const result = await run(files.get("duckPlate"));
    const items = flat(await result.print3D(result.printer));
    ok(items.length === count + 1, "v118q: plate contains primer and " + count + " parts");
    const boxes = items.map(PS.placedBounds);
    for (let i = 1; i < boxes.length; i++) {
      const a = boxes[i];
      ok(a.xmin >= 0 && a.ymin >= 0 && a.xmax <= 200 && a.ymax <= 200, "v118q: part " + i + " is on the plate");
      for (let j = 0; j < i; j++) {
        if (j === 0 && i === 1) continue; // the initial primer is printed inside the first cutter
        const b = boxes[j];
        ok(a.xmax <= b.xmin || b.xmax <= a.xmin || a.ymax <= b.ymin || b.ymax <= a.ymin,
          "v118q: plate items " + j + " and " + i + " do not overlap");
      }
    }
    let lines = 0;
    for (const l of gcodeLines(result.plate, result.printer)) {
      lines++;
      if (/NaN|undefined|Infinity/.test(l)) throw new Error("v118q: invalid G-code");
    }
    ok(lines > 0, "v118q: plate with " + count + " parts produces G-code");
    if (process.env.V) console.log(JSON.stringify(boxes.map((b) => [b.xmin,b.xmax,b.ymin,b.ymax].map((v)=>+v.toFixed(1)))));
  };
  files.set("duckPlate", await PS.appendToPlateScript(files.get("duckPlate"), star, { x: 100, y: 100 }, DrawingRepl));
  await check(2);
  files.set("duckPlate", await PS.appendToPlateScript(files.get("duckPlate"), cam, { x: 100, y: 100 }, DrawingRepl));
  await check(3);

  // Repeated library functions and different module functions are imported only as needed.
  let mixed = PS.buildNewPlateScript(await sample("Examples/ThreadsAndFasteners/polarThreadMesh"));
  for (const path of ["Examples/ThreadsAndFasteners/polarThreadMesh", "Examples/ThreadsAndFasteners/slicedThreadMesh", "Examples/CookieCutters/duck"]) {
    mixed = await PS.appendToPlateScript(mixed, await sample(path), { x: 100, y: 100 }, DrawingRepl);
  }
  const imports = mixed.split("\n").filter((l) => /^const \{.*\} = await load\(/.test(l));
  for (const name of ["placeat", "seq", "polarThreadMesh", "slicedThreadMesh"]) {
    ok(imports.filter((l) => new RegExp("\\b" + name + "\\b").test(l.split("}")[0])).length === 1,
      "v118q: " + name + " is imported once");
  }
  ok(flat((await run(mixed)).plate).length === 5, "v118q: mixed thread and cutter plate contains all parts");
  const copied = await PS.appendToPlateScript(EXAMPLES["Examples/PowerTransmission/spokeCamPlate"],
    await sample("Examples/CookieCutters/roundedRect"), { x: 100, y: 100 }, DrawingRepl);
  const copiedResult = await run(copied);
  ok(flat(copiedResult.plate).length === 3, "v118q: a cutter can be added to a copy of spokeCamPlate");
}

console.log("place v107: all " + n + " checks passed");
