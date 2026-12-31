// Milestone 8 tests: iterative (non-recursive) Welzl minimum enclosing circle for Block.bound() / mec().
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-bound.js
//   T=$(mktemp -d); printf 'await import("%s/cutter-es6/esp32-stream/host/test-bound.js");\n' "$(pwd)" > $T/w.mjs; /workspace/esp32-work/xst64/bin/lin/release/xst $T/w.mjs; rm -rf $T

import { mec, Arc, Seq } from "../../es6/blocks.js";
import { tripod } from "../../es6/tripod.js";
import { capstan } from "../../es6/capstan.js";

const log = typeof print === "function" ? print : console.log;
const now = () => (typeof performance !== "undefined" && typeof performance.now === "function")
  ? performance.now()
  : Date.now();

let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-9) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");

const P = (arr) => arr.map(([x, y]) => ({ x, y }));
function outside(pts, c) {
  let w = -Infinity;
  for (const p of pts) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    w = Math.max(w, Math.hypot(p.x - c.cx, p.y - c.cy) - c.r);
  }
  return w;
}

// ---------- 1. Small known cases ----------
{
  const e = mec([]);
  ok(e.cx === 0 && e.cy === 0 && e.r === 0, "empty set -> {0, 0, 0}");
  const bad = mec([null, { x: NaN, y: 1 }, { x: 1, y: Infinity }]);
  ok(bad.cx === 0 && bad.cy === 0 && bad.r === 0, "only invalid points -> {0, 0, 0}");

  const one = mec(P([[2, 3]]));
  near(one.cx, 2, "1 point cx"); near(one.cy, 3, "1 point cy"); near(one.r, 0, "1 point r");

  const two = mec(P([[0, 0], [4, 0]]));
  near(two.cx, 2, "2 points cx"); near(two.cy, 0, "2 points cy"); near(two.r, 2, "2 points r");
  const twoD = mec(P([[1, 1], [4, 5]]));
  near(twoD.cx, 2.5, "2 diagonal points cx"); near(twoD.cy, 3, "2 diagonal points cy"); near(twoD.r, 2.5, "2 diagonal points r");

  const tri = mec(P([[0, 0], [4, 0], [2, 2 * Math.sqrt(3)]]));
  near(tri.cx, 2, "equilateral cx", 1e-9); near(tri.cy, 2 / Math.sqrt(3), "equilateral cy", 1e-9);
  near(tri.r, 4 / Math.sqrt(3), "equilateral r = side / sqrt(3)", 1e-9);

  const right = mec(P([[0, 0], [6, 0], [0, 8]]));
  near(right.cx, 3, "right triangle cx"); near(right.cy, 4, "right triangle cy"); near(right.r, 5, "right triangle r = hypotenuse / 2");

  const obt = mec(P([[0, 0], [10, 0], [5, 1]]));
  near(obt.cx, 5, "obtuse triangle cx"); near(obt.cy, 0, "obtuse triangle cy"); near(obt.r, 5, "obtuse triangle r = longest side / 2");

  for (const order of [[[0, 0], [1, 0], [10, 0]], [[10, 0], [1, 0], [0, 0]], [[1, 0], [10, 0], [0, 0]]]) {
    const c = mec(P(order));
    near(c.cx, 5, "collinear 3 cx " + JSON.stringify(order)); near(c.cy, 0, "collinear 3 cy"); near(c.r, 5, "collinear 3 r");
  }
  const col = P([[0, 0], [3, 0], [1, 0], [2, 0], [-4, 0], [-1, 0], [0.5, 0]]);
  const cc = mec(col);
  near(cc.cx, -0.5, "collinear 7 cx"); near(cc.cy, 0, "collinear 7 cy"); near(cc.r, 3.5, "collinear 7 r");
  ok(outside(col, cc) <= 1e-9, "collinear 7 enclosed");
  const diag = [];
  for (let i = -5; i <= 7; i++) diag.push({ x: i * 0.6, y: i * 0.8 });
  const dc = mec(diag);
  near(dc.r, 6, "collinear diagonal r = 12 / 2"); near(dc.cx, 0.6, "collinear diagonal cx"); near(dc.cy, 0.8, "collinear diagonal cy");

  const dup = mec(P([[1, 1], [1, 1], [1, 1], [1, 1]]));
  near(dup.cx, 1, "duplicates cx"); near(dup.cy, 1, "duplicates cy"); near(dup.r, 0, "duplicates r = 0");
  const dup2 = mec(P([[0, 0], [0, 0], [4, 0], [4, 0], [2, 0], [0, 0]]));
  near(dup2.cx, 2, "duplicates + segment cx"); near(dup2.r, 2, "duplicates + segment r");

  const sq = P([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]]);
  const sc = mec(sq);
  near(sc.cx, 0.5, "square cx"); near(sc.cy, 0.5, "square cy"); near(sc.r, Math.SQRT1_2, "square r");

  const mixed = mec([{ x: 0, y: 0 }, null, { x: 4, y: 0 }, { x: NaN, y: 0 }]);
  near(mixed.r, 2, "invalid points are skipped");
}

// ---------- 2. Determinism and brute-force agreement on random small sets ----------
{
  let seed = 99;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  let detOk = true, encOk = true, bruteOk = true, trials = 0;
  for (let t = 0; t < 300; t++) {
    const m = 1 + Math.floor(rnd() * 14);
    const pts = [];
    for (let i = 0; i < m; i++) {
      const mode = t % 3;
      if (mode === 0) pts.push({ x: rnd() * 20 - 10, y: rnd() * 20 - 10 });
      else if (mode === 1) { const a = rnd() * 2 * Math.PI; pts.push({ x: 5 * Math.cos(a), y: 5 * Math.sin(a) }); }
      else pts.push({ x: Math.round(rnd() * 4), y: Math.round(rnd() * 4) });
    }
    const c1 = mec(pts);
    // reversed and rotated input orders must give the same circle (deterministic shuffle is internal)
    const c2 = mec(pts.slice().reverse());
    const c3 = mec(pts);
    if (c1.r !== c3.r || c1.cx !== c3.cx || c1.cy !== c3.cy) detOk = false;
    if (Math.abs(c1.r - c2.r) > 1e-9 || Math.abs(c1.cx - c2.cx) > 1e-9 || Math.abs(c1.cy - c2.cy) > 1e-9) detOk = false;
    if (outside(pts, c1) > 1e-8) encOk = false;
    // brute force: minimal radius over all pair diameters and circumcircles
    let best = Infinity;
    if (m === 1) best = 0;
    for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
      const cx = (pts[i].x + pts[j].x) / 2, cy = (pts[i].y + pts[j].y) / 2;
      const r = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) / 2;
      if (outside(pts, { cx, cy, r }) <= 1e-9 && r < best) best = r;
      for (let k = j + 1; k < m; k++) {
        const d = 2 * (pts[i].x * (pts[j].y - pts[k].y) + pts[j].x * (pts[k].y - pts[i].y) + pts[k].x * (pts[i].y - pts[j].y));
        if (Math.abs(d) < 1e-12) continue;
        const a2 = pts[i].x ** 2 + pts[i].y ** 2, b2 = pts[j].x ** 2 + pts[j].y ** 2, c2q = pts[k].x ** 2 + pts[k].y ** 2;
        const ux = (a2 * (pts[j].y - pts[k].y) + b2 * (pts[k].y - pts[i].y) + c2q * (pts[i].y - pts[j].y)) / d;
        const uy = (a2 * (pts[k].x - pts[j].x) + b2 * (pts[i].x - pts[k].x) + c2q * (pts[j].x - pts[i].x)) / d;
        const rr = Math.hypot(pts[i].x - ux, pts[i].y - uy);
        if (outside(pts, { cx: ux, cy: uy, r: rr }) <= 1e-9 && rr < best) best = rr;
      }
    }
    if (!(Math.abs(best - c1.r) <= 1e-7)) bruteOk = false;
    trials++;
  }
  ok(trials === 300, "300 random small sets tried");
  ok(detOk, "mec deterministic (repeat calls and reversed input agree within 1e-9)");
  ok(encOk, "mec encloses every point of the random sets");
  ok(bruteOk, "mec radius equals brute-force minimum over pairs/triples");
}

// ---------- 3. Block.bound() on simple blocks (values unchanged from the recursive version) ----------
{
  const a = new Arc(10, 0).bound();
  near(a.cx, 5, "Arc(10, 0) bound cx"); near(a.r, 5, "Arc(10, 0) bound r");
  const c = new Arc(2 * Math.PI * 10, 2 * Math.PI).bound();
  near(c.r, 10, "full circle arc bound r", 1e-6);
  const s = new Seq([new Arc(10, 0), new Arc(0, Math.PI / 2), new Arc(10, 0)]).bound();
  ok(Number.isFinite(s.r) && s.r > 0, "Seq bound finite");
}

// ---------- 4. Tripod / Capstan sized meshes ----------
{
  let t = now();
  const tp = tripod();
  const tb = tp.bound();
  const tms = now() - t;
  const tex = tp.extremes();
  log("tripod: bound " + JSON.stringify(tb) + " over " + tex.length + " extremes; tripod()+bound() " + tms.toFixed(1) + " ms");
  ok(Number.isFinite(tb.cx) && Number.isFinite(tb.cy) && Number.isFinite(tb.r), "tripod().bound() succeeds (no stack overflow)");
  near(tb.r, 43, "tripod bound radius ~ 43 (x max 43)", 1e-3);
  near(tb.cx, 0, "tripod bound centre x ~ 0", 1e-6);
  near(tb.cy, 0, "tripod bound centre y ~ 0", 1e-6);
  ok(outside(tex, tb) <= 1e-8, "tripod bound encloses all extremes (max outside " + outside(tex, tb) + ")");
  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (const p of tex) { xmin = Math.min(xmin, p.x); xmax = Math.max(xmax, p.x); ymin = Math.min(ymin, p.y); ymax = Math.max(ymax, p.y); }
  near(xmin, -26, "tripod extremes xmin -26", 1e-6); near(xmax, 43, "tripod extremes xmax 43", 1e-6);
  near(ymin, -38.3109, "tripod extremes ymin -38.3109", 1e-3); near(ymax, 38.3109, "tripod extremes ymax 38.3109", 1e-3);
  ok(tb.r >= (xmax - xmin) / 2 - 1e-9 && tb.r >= (ymax - ymin) / 2 - 1e-9, "tripod radius >= half bbox extent");
  const tb2 = tripod().bound();
  ok(tb2.cx === tb.cx && tb2.cy === tb.cy && tb2.r === tb.r, "tripod bound deterministic across instances");

  t = now();
  const cp = capstan();
  const cb = cp.bound();
  const cms = now() - t;
  const cex = cp.extremes();
  log("capstan: bound " + JSON.stringify(cb) + " over " + cex.length + " extremes; capstan()+bound() " + cms.toFixed(1) + " ms");
  ok(Number.isFinite(cb.cx) && Number.isFinite(cb.cy) && Number.isFinite(cb.r), "capstan().bound() succeeds (no stack overflow)");
  near(cb.r, 9.4972, "capstan bound radius ~ 9.4972", 1e-3);
  near(cb.cx, 0, "capstan bound centre x ~ 0", 1e-6);
  near(cb.cy, 0, "capstan bound centre y ~ 0", 1e-6);
  ok(outside(cex, cb) <= 1e-8, "capstan bound encloses all extremes (max outside " + outside(cex, cb) + ")");
  xmin = Infinity; xmax = -Infinity; ymin = Infinity; ymax = -Infinity;
  for (const p of cex) { xmin = Math.min(xmin, p.x); xmax = Math.max(xmax, p.x); ymin = Math.min(ymin, p.y); ymax = Math.max(ymax, p.y); }
  near(xmin, -9.4972, "capstan extremes xmin", 1e-3); near(xmax, 9.4972, "capstan extremes xmax", 1e-3);
  near(ymin, -9.4972, "capstan extremes ymin", 1e-3); near(ymax, 9.4972, "capstan extremes ymax", 1e-3);
}

// ---------- M17. Streaming bounds ----------
{
  const { BoundStream, streamBound, Seq: S17, Arc: A17, Scale, Repeat } = await import("../../es6/blocks.js");
  const { streamVolumeChunks, streamStretchChunks, PathWeight: PW17, fromBlockVolume, fromStretch } = await import("../../es6/path-weight.js");

  const empty = new S17([]).boundStream();
  ok(empty.r === 0 && empty.cx === 0 && empty.xmin === 0 && empty.ymax === 0 && empty.zmax === 0, "M17: empty block bounds are zero");

  const full = new A17(2 * Math.PI * 3, 2 * Math.PI, { dz: 0.4 }).boundStream();
  near(full.xmin, -3, "M17: full circle xmin", 1e-9);
  near(full.xmax, 3, "M17: full circle xmax", 1e-9);
  near(full.ymin, 0, "M17: full circle ymin", 1e-9);
  near(full.ymax, 6, "M17: full circle ymax from arc extrema", 1e-9);
  near(full.cx, 0, "M17: full circle cx", 1e-7);
  near(full.cy, 3, "M17: full circle cy", 1e-7);
  near(full.r, 3, "M17: full circle radius", 1e-7);
  near(full.zmin, 0, "M17: zmin");
  near(full.zmax, 0.4, "M17: zmax");

  const half = new A17(Math.PI * 2, -Math.PI).boundStream();
  near(half.xmax, 2, "M17: clockwise semicircle axis extremum", 1e-9);
  near(half.ymin, -4, "M17: clockwise semicircle ymin", 1e-9);
  ok(half.approximate === true, "M17: circle is marked approximate");

  const isolated = new S17([new A17(0, 0), new A17(4, 0, { z: 1.5 }), new A17(-2, 0, { dz: -0.5 })]).boundStream();
  near(isolated.xmin, 0, "M17: backward line xmin");
  near(isolated.xmax, 4, "M17: backward line xmax");
  near(isolated.ymin, 0, "M17: straight line ymin");
  near(isolated.ymax, 0, "M17: straight line ymax");
  near(isolated.zmax, 1.5, "M17: absolute z");
  near(isolated.r, 2, "M17: straight line radius");

  let seed17 = 12345;
  const rnd17 = () => { seed17 = (Math.imul(seed17, 1664525) + 1013904223) >>> 0; return seed17 / 4294967296; };
  let boxOk = true, encloseOk = true, radiusOk = true;
  for (let k = 0; k < 30; k++) {
    const items = [];
    for (let j = 0; j < 5; j++) items.push(new A17((rnd17() - 0.2) * 8, (rnd17() - 0.5) * 9));
    const blk = new S17(items);
    blk.flatten = () => { throw new Error("flatten must not be used"); };
    blk.extremes = () => { throw new Error("whole-mesh extremes must not be used"); };
    const sb = streamBound(blk);
    let x = 0, y = 0, th = 0;
    let loX = 0, hiX = 0, loY = 0, hiY = 0;
    for (const arc of blk.arcs()) {
      const s = arc[0], da = arc[1];
      for (let j = 1; j <= 40; j++) {
        const f = j / 40, h = da * f / 2;
        const ch = s * f * (Math.abs(h) < 1e-12 ? 1 : Math.sin(h) / h);
        const px = x + ch * Math.cos(th + h), py = y + ch * Math.sin(th + h);
        if (px < sb.xmin - 1e-8 || px > sb.xmax + 1e-8 || py < sb.ymin - 1e-8 || py > sb.ymax + 1e-8) boxOk = false;
        if (Math.hypot(px - sb.cx, py - sb.cy) > sb.r + 1e-8) encloseOk = false;
        loX = Math.min(loX, px); hiX = Math.max(hiX, px); loY = Math.min(loY, py); hiY = Math.max(hiY, py);
      }
      const h = da / 2;
      const ch = s * (Math.abs(h) < 1e-12 ? 1 : Math.sin(h) / h);
      x += ch * Math.cos(th + h); y += ch * Math.sin(th + h); th += da;
    }
    if (loX - sb.xmin > 0.08 || sb.xmax - hiX > 0.08 || loY - sb.ymin > 0.08 || sb.ymax - hiY > 0.08) boxOk = false;
    delete blk.extremes;
    const exact = mec(blk.extremes());
    if (!(sb.r >= exact.r - 1e-7)) radiusOk = false;
  }
  ok(boxOk, "M17: random arc stream box encloses and matches sampled path");
  ok(encloseOk, "M17: random arc stream circle encloses sampled path");
  ok(radiusOk, "M17: streamed radius is not smaller than minimum circle");

  const acc17 = new BoundStream();
  acc17.add(NaN, 1).add(1, 2).add(5, 2).add(1, Infinity);
  const ar17 = acc17.result();
  ok(acc17.count === 2, "M17: accumulator skips non-finite points");
  near(ar17.cx, 3, "M17: accumulator center");
  near(ar17.r, 2, "M17: accumulator radius");

  const base17 = new S17([new A17(5, 1.2), new A17(3, -2.1)]);
  const scaled17 = streamBound(new Scale(base17, 2));
  const scaledCtx = streamBound(base17, { scale: 2 });
  const simple17 = streamBound(base17);
  near(scaled17.r, simple17.r * 2, "M17: scaled block");
  near(scaledCtx.r, simple17.r * 2, "M17: scaled context");
  const rep17 = new Repeat(base17, 3).boundStream();
  let repInside = true;
  for (const p of new Repeat(base17, 3).extremes()) if (Math.hypot(p.x - rep17.cx, p.y - rep17.cy) > rep17.r + 1e-7) repInside = false;
  ok(repInside, "M17: repeated path enclosed");

  const models17 = [["tripod", tripod], ["capstan", capstan]];
  for (const [name, make] of models17) {
    const blk = make();
    const sb = blk.boundStream();
    const exact = make().bound();
    log("M17 " + name + " stream " + JSON.stringify(sb) + " exact r " + exact.r + " overshoot " + (sb.r - exact.r));
    ok(sb.r >= exact.r - 1e-6 && sb.r <= exact.r * 1.05, "M17: " + name + " approximate radius within 5% (" + sb.r + " vs " + exact.r + ")");
    if (name === "tripod") {
      near(sb.xmin, -26, "M17: tripod xmin", 1e-5);
      near(sb.xmax, 43, "M17: tripod xmax", 1e-5);
      near(sb.ymax, 38.3108868, "M17: tripod ymax", 1e-3);
    } else {
      near(sb.xmax, 9.4972, "M17: capstan xmax", 1e-3);
      near(sb.zmax, 13.9686, "M17: capstan zmax", 1e-3);
    }
  }

  // Chunked PathWeight: quadratic, linear, travel, hinge and partial final chunk.
  const pieces = [];
  for (let i = 0; i < 11; i++) {
    if (i === 3) pieces.push(new A17(0, -Math.PI / 2, { width: 0.5, hl: 0.2 }));
    else if (i === 6) pieces.push(new A17(2, 0, { width: 0, hl: 0.2 }));
    else if (i % 2) pieces.push(new A17(1 + i * 0.1, 0.2, { width: 0.6, dw: 0.1, hl: 0.2, dhl: 0.02 }));
    else pieces.push(new A17(-1.3, 0, { width: 0.5, hl: 0.2 }));
  }
  const cb17 = new S17(pieces);
  for (const opts of [{}, { flow: 0.9, chord: true }, { widthFn: (s) => 0.4 + s * 0.01 }]) {
    const ref = fromBlockVolume(cb17, opts);
    let count = 0, next = 0, sizes = true, diff = 0, total = 0;
    for (const c of streamVolumeChunks(cb17, 4, opts)) {
      count++;
      if (!(c.weight instanceof PW17) || c.weight.n > 4 || c.firstArc !== next) sizes = false;
      for (let j = 0; j < c.weight.n; j++) {
        const i = c.firstArc + j;
        diff = Math.max(diff, Math.abs(c.weight.w0[j] - ref.w0[i]), Math.abs(c.weight.w1[j] - ref.w1[i]),
          Math.abs((c.weight.q ? c.weight.q[j] || 0 : 0) - (ref.q ? ref.q[i] || 0 : 0)));
        const m = (c.weight.s[j] + c.weight.s[j + 1]) / 2;
        diff = Math.max(diff, Math.abs(c.v0 + c.weight.weightAt(m) - ref.weightAt(c.s0 + m)));
      }
      next += c.weight.n;
      total += c.weight.totalWeight;
    }
    ok(sizes && count === 3 && next === 11, "M17: volume chunks respect capacity and cover every arc");
    near(diff, 0, "M17: volume chunks match whole-mesh PathWeight", 1e-9);
    near(total, ref.totalWeight, "M17: volume chunks total", 1e-9);
  }
  {
    const factors = [1, 2, 0, 4, -1, 0.5, 3, 1.5];
    const ref = fromStretch(cb17, factors);
    let total = 0, last = 0, chunks = 0, max = 0;
    for (const c of streamStretchChunks(cb17, factors, 3)) {
      total += c.weight.totalWeight; last = c.v1; chunks++;
      max = Math.max(max, c.weight.n);
    }
    near(total, ref.totalWeight, "M17: stretch chunks total");
    near(last, ref.totalWeight, "M17: stretch chunks cumulative value");
    ok(chunks === 4 && max === 3, "M17: stretch chunks respect capacity");
  }
  let emptyChunks = 0;
  for (const c of streamVolumeChunks(new S17([]))) emptyChunks++;
  ok(emptyChunks === 0, "M17: empty block yields no chunks");
  let rejected = 0;
  for (const bad of [0, -1, 1.5, 1025, NaN, Infinity]) {
    try { for (const c of streamVolumeChunks(cb17, bad)) { /* drain */ } }
    catch (e) { if (e instanceof RangeError) rejected++; }
  }
  ok(rejected === 6, "M17: invalid or excessive chunk sizes rejected");
  {
    const early = streamVolumeChunks(cb17, 2);
    const first = early.next().value;
    const saved = first.weight;
    const before = saved.totalWeight;
    const second = early.next().value;
    ok(second.index === 1 && saved.totalWeight === before, "M17: previously yielded chunk weights remain independent");
    early.return();
    ok(early.next().done === true, "M17: chunk stream can stop early");
  }
}

// ---------- 5. Examples/PowerTransmission/spokeCam G-code byte-identical (Node only: drawing-repl exceeds xst parser) ----------
if (typeof process !== "undefined") {
  const { DrawingRepl, EXAMPLES } = await import("../../es6/drawing-repl.js");
  const { gcodeLines, printerDefaults } = await import("../../es6/gcode.js");
  const r = new DrawingRepl();
  r.source = async (k) => EXAMPLES[k];
  r.consumeResult = false;
  await r.run(EXAMPLES["Examples/PowerTransmission/spokeCam"], { scriptName: "Examples/PowerTransmission/spokeCam" });
  let gh = 0x811c9dc5, glines = 0;
  for (const line of gcodeLines(r.result.mesh, printerDefaults())) {
    glines++;
    for (let i = 0; i < line.length; i++) {
      gh ^= line.charCodeAt(i);
      gh = Math.imul(gh, 0x01000193);
    }
  }
  const ghash = (gh >>> 0).toString(16).padStart(8, "0");
  ok(glines === 17359, "Examples/PowerTransmission/spokeCam G-code line count unchanged (" + glines + ")");
  ok(ghash === "2a30fce1", "Examples/PowerTransmission/spokeCam G-code checksum byte-identical (" + ghash + ")");
  const sb = (r.result.block || r.result.mesh).bound();
  log("spokeCam bound " + JSON.stringify(sb));
  ok(Number.isFinite(sb.r) && sb.r > 0, "Examples/PowerTransmission/spokeCam bound() succeeds");
}

log((fails === 0 ? "PASS " : "FAIL ") + n + " checks" + (fails ? " (" + fails + " failed)" : ""));
if (fails > 0) throw new Error("test-bound failed: " + fails + " failures");
