// Milestone 3 tests: Hingebot Tripod port (es6/tripod.js) + Python reference comparison.
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-tripod.js
//   T=$(mktemp -d); printf 'await import("%s/cutter-es6/esp32-stream/host/test-tripod.js");\n' "$(pwd)" > $T/w.mjs; /workspace/esp32-work/xst64/bin/lin/release/xst $T/w.mjs; rm -rf $T

import {
  Tripod, tripod, TRIPOD_DEFAULTS, tripodOutlines, isoThread, Calibrator, calibrator,
} from "../../es6/tripod.js";
import { siteGet, siteHas } from "../../es6/site.js";
import { gcodeLines, gcodeStats, stepPose } from "../../es6/gcode.js";
import { SpokeMesh } from "../../es6/spoke-mesh.js";

const log = typeof print === "function" ? print : console.log;
const now = () => (typeof performance !== "undefined" && typeof performance.now === "function")
  ? performance.now()
  : Date.now();

let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-6) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");

// ---------- 1. Defaults & XS flash safety ----------
{
  ok(Object.isFrozen(TRIPOD_DEFAULTS), "TRIPOD_DEFAULTS is frozen (XS flash-safe)");
  ok(TRIPOD_DEFAULTS.n_spokes === 63 && TRIPOD_DEFAULTS.n_strands === 5, "default n_spokes=63, n_strands=5");
  ok(TRIPOD_DEFAULTS.L === 35 && TRIPOD_DEFAULTS.R1 === 11 && TRIPOD_DEFAULTS.R2 === 4, "default L=35, R1=11, R2=4");
  ok(TRIPOD_DEFAULTS.R3 === 8 && TRIPOD_DEFAULTS.R4 === 8 && TRIPOD_DEFAULTS.R5 === 26, "default R3=8, R4=8, R5=26");
  ok(TRIPOD_DEFAULTS.H === 8 && TRIPOD_DEFAULTS.hl === 0.2 && TRIPOD_DEFAULTS.hl_start === 0.05, "default H=8, hl=0.2, hl_start=0.05");
  ok(TRIPOD_DEFAULTS.w_chamfer === 1.0 && TRIPOD_DEFAULTS.w_chamfer1 === 6.5 && TRIPOD_DEFAULTS.w_chamfer1_bottom === 0.3, "default chamfers");
  ok(TRIPOD_DEFAULTS.R1_tolerance === 0.2 && TRIPOD_DEFAULTS.R2_tolerance === 0.40 && TRIPOD_DEFAULTS.R2_thread_pitch === 1.25, "default tolerances & M8 pitch");
  ok(TRIPOD_DEFAULTS.ew_rim === 1.0 && TRIPOD_DEFAULTS.ew_hub === 0.5 && TRIPOD_DEFAULTS.ew_factor === 0.5, "default extrusion widths");
}

// ---------- 2. ISO_thread(Pitch=1.25) vs Python CELL 9 ----------
{
  const fnInt = isoThread(1.25, false);
  const fnExt = isoThread(1.25, true);
  // Exact Python CELL 9 reference values for Pitch=1.25
  const pyRef = [
    [0.0, 0.04510548978043952, 0.0],
    [0.05, 0.029981265598477552, 0.0],
    [0.078125, -0.0, -0.0],
    [0.2, -0.21109369217245683, -0.21109369217245683],
    [0.4, -0.5575038536862322, -0.5575038536862322],
    [0.46875, -0.6765823467065927, -0.6765823467065927],
    [0.625, -0.6765823467065926, -0.7667933262674717],
    [1.0, -0.2976962325509008, -0.2976962325509008],
  ];
  for (const [z, expInt, expExt] of pyRef) {
    near(fnInt(z, 0), expInt, "isoThread internal z=" + z, 1e-11);
    near(fnExt(z, 0), expExt, "isoThread external z=" + z, 1e-11);
  }
  // Helical phase shift phi: internal(z + phi*P, phi) === internal(z, 0)
  near(fnInt(0.4 + 0.37 * 1.25, 0.37), fnInt(0.4, 0), "isoThread helical phase shift", 1e-11);
  // Negative z modulo matches Python %
  near(fnInt(-0.25, 0), fnInt(1.0, 0), "isoThread negative z periodicity", 1e-11);
}

// ---------- 3. Calibrator vs Python CELL 20 ----------
{
  const cal = calibrator({ cx: 35, cy: 0, rRef: 4, drOffset: 0.4, ewFactor: 0.5, meshCompression: 2.0 });
  // Point right on rRef=4 with ew=0.5 => dr = 0.4 + 0.25 = 0.65 => rNew = 4.65
  const pOn = [39, 0, 2.0, 0.5];
  cal.apply(pOn);
  near(pOn[0], 39.65, "Calibrator at rRef shifts by exact dr", 1e-12);
  near(pOn[1], 0, "Calibrator preserves radial direction", 1e-12);

  // Point far outside [rMin, rMax] is untouched (rMax = 4 + 0.325 + 0.65*1.5 = 5.3)
  const pOut = [41, 0, 2.0, 0.5];
  cal.apply(pOut);
  near(pOut[0], 41, "Calibrator outside rMax untouched", 1e-12);

  // Point halfway between rRef (4.0) and rMax (5.3): r=4.65 => x=0.5 => shift = 0.5*dr = 0.325 => rNew = 4.975
  const pMid = [39.65, 0, 2.0, 0.5];
  cal.apply(pMid);
  near(pMid[0], 35 + 4.975, "Calibrator midpoint linear ramp", 1e-12);
}

// ---------- 4. tripodOutlines() vs Python CELL 23 ----------
{
  const g = tripodOutlines();
  near(g.Lo, 247.1251482662356, "Tripod Lo matches Python", 1e-10);
  near(g.Wo, 298.50732091966995, "Tripod Wo matches Python", 1e-10);
  near(g.Li, 264.51326206513056, "Tripod Li matches Python", 1e-10);
  near(g.Wi, 333.62830044410595, "Tripod Wi matches Python", 1e-10);
  ok(g.ostretch.length === 18, "outer outline has 18 stretch entries");
  ok(g.istretch.length === 30, "inner outline has 30 stretch entries");
  ok(g.r2Centers.length === 3, "3 R2 hole centers");
  near(g.r2Centers[0][0], 35, "R2[0] x = L", 1e-12);
  near(g.r2Centers[0][1], 0, "R2[0] y = 0", 1e-12);
  near(g.r2Centers[1][0], -17.5, "R2[1] x = -L/2", 1e-12);
  near(g.r2Centers[1][1], 35 * Math.sqrt(3) / 2, "R2[1] y = L*sqrt(3)/2", 1e-11);
  near(g.r2Centers[2][0], -17.5, "R2[2] x = -L/2", 1e-12);
  near(g.r2Centers[2][1], -35 * Math.sqrt(3) / 2, "R2[2] y = -L*sqrt(3)/2", 1e-11);
}

// ---------- 5. Full default Tripod geometry & Python reference comparison ----------
{
  const t0 = now();
  const tri = tripod();
  const g = tri.geom;

  // Helical spoke phase angle matches +1/n_spokes turn over H
  near(tri.sa, Math.atan(g.Lo / (63 * 8)), "helical spoke phase angle sa = atan(Lo/(n*H))", 1e-12);
  ok(tripod({ helical: false }).sa === 0, "helical: false sets sa = 0");

  const sampleZs = [0.2, 0.5, 1.0, 4.0, 7.0, 7.5, 7.8, 8.0];
  const zStats = {};
  for (const sz of sampleZs) zStats[sz] = { rmax: 0, r1_min: 1e9, r2_min: 1e9, r1_ew_max: 0 };

  const pose = [0, 0, 0];
  let z = 0, arcCount = 0, bad = 0;
  let xmin = 1e9, xmax = -1e9, ymin = 1e9, ymax = -1e9, zmin = 1e9, zmax = -1e9;
  const r2c = g.r2Centers;

  for (const [s, da, ex] of tri.arcs()) {
    arcCount++;
    const dz = ex && ex.dz != null ? ex.dz : 0;
    const isTravel = Math.abs(s) < 1e-9 || (ex && ex.width === 0);
    if (!Number.isFinite(s) || !Number.isFinite(da) || !Number.isFinite(dz)) bad++;
    stepPose(pose, s, da);
    z += dz;
    if (isTravel) continue;
    const x = pose[0], y = pose[1];
    const ew = ex && ex.width != null ? ex.width : 0;
    if (x < xmin) xmin = x;
    if (x > xmax) xmax = x;
    if (y < ymin) ymin = y;
    if (y > ymax) ymax = y;
    if (z < zmin) zmin = z;
    if (z > zmax) zmax = z;
    const r = Math.hypot(x, y);
    for (let k = 0; k < sampleZs.length; k++) {
      const sz = sampleZs[k];
      if (Math.abs(z - sz) < 0.06) {
        const st = zStats[sz];
        if (r > st.rmax) st.rmax = r;
        if (r < st.r1_min) st.r1_min = r;
        if (r < 18.0 && ew > st.r1_ew_max) st.r1_ew_max = ew;
        for (let j = 0; j < 3; j++) {
          const d2 = Math.hypot(x - r2c[j][0], y - r2c[j][1]);
          if (d2 < st.r2_min) st.r2_min = d2;
        }
      }
    }
  }
  const tArcsMs = now() - t0;

  ok(arcCount > 50000 && bad === 0, "default Tripod emits " + arcCount + " finite arcs (" + tArcsMs.toFixed(1) + " ms)");

  // Bounds vs Python CELL 23 reference: xmin=-26, xmax=43, ymin=-38.3109, ymax=38.3109, zmin=0.05, zmax=8.0
  near(xmin, -26.0, "xmin vs Python (-R5)", 0.02);
  near(xmax, 43.0, "xmax vs Python (L+R3)", 0.02);
  near(ymin, -38.3109, "ymin vs Python", 0.02);
  near(ymax, 38.3109, "ymax vs Python", 0.02);
  near(zmin, 0.05, "zmin vs Python (hl_start)", 0.005);
  near(zmax, 8.0, "zmax vs Python (H)", 1e-6);

  // Outer chamfer profile at 8 heights vs Python CELL 23 reference
  const pyRmax = { 0.2: 42.2490, 0.5: 42.5121, 1.0: 42.9946, 4.0: 42.9891, 7.0: 42.9937, 7.5: 42.5324, 7.8: 42.2033, 8.0: 42.0040 };
  for (const sz of sampleZs) {
    near(zStats[sz].rmax, pyRmax[sz], "outer chamfer rmax at z=" + sz, 0.03);
  }

  // R2 hole countersink + M8 ISO thread + R2_tolerance=0.40 + ew_factor=0.5 vs Python CELL 23
  const pyR2Min = { 0.2: 4.7514, 0.5: 4.4403, 1.0: 3.9734, 4.0: 3.9734, 7.0: 3.9734, 7.5: 4.4514, 7.8: 4.7403, 8.0: 4.9403 };
  for (const sz of sampleZs) {
    near(zStats[sz].r2_min, pyR2Min[sz], "R2 hole min radius at z=" + sz, 0.02);
  }

  // R1 center hole chamfer & doubled hub wall thickness (2 * ew_hub = 1.0)
  near(zStats[1.0].r1_min, 11.7000, "R1 min radius at z=1.0", 0.05);
  near(zStats[4.0].r1_min, 13.9498, "R1 chamfer radius at z=4.0", 0.05);
  near(zStats[7.0].r1_min, 16.9498, "R1 chamfer radius at z=7.0", 0.05);
  near(zStats[8.0].r1_min, 17.9498, "R1 chamfer radius at z=8.0", 0.10);
  near(zStats[4.0].r1_ew_max, 1.0, "R1 hub wall thickened to 2*ew_hub=1.0", 1e-9);

  // G-code generation & stats
  const t1 = now();
  let gLines = 0;
  for (const _ of gcodeLines(tri)) gLines++;
  const tGcodeMs = now() - t1;
  const stats = gcodeStats(tri);
  ok(gLines > 50000, "gcodeLines emits " + gLines + " lines (" + tGcodeMs.toFixed(1) + " ms)");
  ok(stats.length > 50000 && stats.filament > 1000 && stats.minutes > 20, "gcodeStats finite & physical");
  log("INFO: default Tripod arcs=" + arcCount + " (" + tArcsMs.toFixed(1) + " ms), gcode=" + gLines + " lines (" + tGcodeMs.toFixed(1) + " ms), len=" + stats.length.toFixed(1) + " mm");
}

// ---------- 6. R2_tolerance override (0.25 vs 0.40) ----------
{
  const tri25 = tripod({ H: 2.0, R2_tolerance: 0.25 });
  const r2c = tri25.geom.r2Centers;
  const pose = [0, 0, 0];
  let z = 0, r2MinMid = 1e9;
  for (const [s, da, ex] of tri25.arcs()) {
    const dz = ex && ex.dz != null ? ex.dz : 0;
    stepPose(pose, s, da);
    z += dz;
    if (Math.abs(s) < 1e-9 || (ex && ex.width === 0)) continue;
    if (Math.abs(z - 1.0) < 0.06) {
      for (let j = 0; j < 3; j++) {
        const d2 = Math.hypot(pose[0] - r2c[j][0], pose[1] - r2c[j][1]);
        if (d2 < r2MinMid) r2MinMid = d2;
      }
    }
  }
  near(r2MinMid, 3.8234, "R2_tolerance=0.25 shifts mid-height R2 min to 3.8234", 0.02);
}

// ---------- 7. Interleaved runs / zero module-level mutable state ----------
{
  const tA = tripod({ H: 0.4, R2_tolerance: 0.40 });
  const tB = tripod({ H: 0.4, R2_tolerance: 0.25, helical: false });
  const snap = (blk) => {
    const out = [];
    for (const [s, da, ex] of blk.arcs()) {
      out.push([s, da, ex ? ex.width ?? 0 : 0, ex ? ex.dz ?? 0 : 0]);
    }
    return out;
  };
  const refA = snap(tA);
  const refB = snap(tB);
  const gA = tA.arcs(), gB = tB.arcs();
  const intA = [], intB = [];
  for (;;) {
    const a = gA.next(), b = gB.next();
    if (!a.done) { const [s, da, ex] = a.value; intA.push([s, da, ex ? ex.width ?? 0 : 0, ex ? ex.dz ?? 0 : 0]); }
    if (!b.done) { const [s, da, ex] = b.value; intB.push([s, da, ex ? ex.width ?? 0 : 0, ex ? ex.dz ?? 0 : 0]); }
    if (a.done && b.done) break;
  }
  ok(intA.length === refA.length && intB.length === refB.length, "interleaved Tripod generators same arc count");
  let diff = 0;
  for (let i = 0; i < refA.length; i++) for (let j = 0; j < 4; j++) diff = Math.max(diff, Math.abs(intA[i][j] - refA[i][j]));
  for (let i = 0; i < refB.length; i++) for (let j = 0; j < 4; j++) diff = Math.max(diff, Math.abs(intB[i][j] - refB[i][j]));
  ok(diff === 0, "interleaved Tripod runs bit-identical (diff=" + diff + ")");
}

// ---------- 8. site.js wiring & DrawingRepl integration ----------
{
  ok(siteHas("tripod"), "site exposes 'tripod' bag");
  ok(siteHas("tripod/tripod") && siteHas("tripod/isoThread") && siteHas("tripod/Calibrator"), "site exposes tripod/* paths");
  const bag = siteGet("tripod");
  ok(bag.tripod === tripod && bag.Tripod === Tripod && bag.TRIPOD_DEFAULTS === TRIPOD_DEFAULTS, "site tripod bag exports match");

  // DrawingRepl exceeds uncompiled xst dynamic parser buffer; gate behind Node check
  if (typeof process !== "undefined") {
    const { DrawingRepl, EXAMPLES, API_HELP } = await import("../../es6/drawing-repl.js");
    ok(typeof EXAMPLES["Examples/ToolsAndFixtures/tripod"] === "string", "EXAMPLES includes Examples/ToolsAndFixtures/tripod");
    ok(API_HELP.includes("load('tripod')"), "API_HELP documents load('tripod')");

    const repl = new DrawingRepl();
    repl.consumeResult = false;
    await repl.run(`
      const { tripod, TRIPOD_DEFAULTS, isoThread } = await load("tripod");
      const m = tripod({ H: 0.4 });
      let c = 0;
      for (const _ of m.arcs()) c++;
      return { name: "triTest", ok: TRIPOD_DEFAULTS.n_spokes === 63 && c > 500, count: c, th: isoThread(1.25)(0.5), info: () => "ok" };
    `, { scriptName: "triTest" });
    ok(repl.result && repl.result.ok && repl.result.count > 500, "REPL load('tripod') works (" + (repl.result && repl.result.count) + " arcs)");

    // Also verify Examples/ToolsAndFixtures/tripod loads cleanly via DrawingRepl
    const repl2 = new DrawingRepl();
    repl2.consumeResult = false;
    await repl2.run(EXAMPLES["Examples/ToolsAndFixtures/tripod"], { scriptName: "Examples/ToolsAndFixtures/tripod" });
    ok(repl2.result && repl2.result.name === "tripod" && typeof repl2.result.print3D === "function", "Examples/ToolsAndFixtures/tripod loads & exposes print3D");
  }
}


// ---------- 9. M7: inner ATA fillet return-dips at the -90° slit corners ----------
{
  // Return-dip (same metric as the M7 investigation): after rotating each arm so its
  // slit lies on y=0, a run of sampled points with y < -0.005 and 11.3 < x < 30.9 that
  // is entered from and left to y >= -0.005. Python CELL 23 reference: 0.
  const countDips = (blk) => {
    const res = [0, 0, 0]; // count, max depth, count within 0.8 mm of a corner
    for (let arm = 0; arm < 3; arm++) {
      const ang = -arm * 2 * Math.PI / 3;
      const c = Math.cos(ang), sn = Math.sin(ang);
      const pose = [0, 0, 0];
      let inRun = false, entered = false, ymin = 0, xmin = 0, xmax = 0;
      const feed = (x, y) => {
        const rx = x * c - y * sn, ry = x * sn + y * c;
        const inside = ry < -0.005 && rx > 11.3 && rx < 30.9 && ry > -1.2;
        const cont = ry < -0.005 && rx > 11.0 && rx < 31.2 && ry > -1.5;
        if (inRun && cont) {
          if (ry < ymin) ymin = ry;
          if (rx < xmin) xmin = rx;
          if (rx > xmax) xmax = rx;
        } else if (inside) {
          if (!inRun) { inRun = true; ymin = ry; xmin = rx; xmax = rx; }
          else { if (ry < ymin) ymin = ry; if (rx < xmin) xmin = rx; if (rx > xmax) xmax = rx; }
          // a run that leaves the x window sideways is not a return
          if (!(ry > -1.5 && rx > 11.0 && rx < 31.2)) { inRun = false; entered = false; }
        } else if (inRun) {
          const back = ry >= -0.005;
          if (entered && back) {
            res[0]++;
            if (-ymin > res[1]) res[1] = -ymin;
            const dc = Math.min(Math.abs(xmin - 11), Math.abs(31 - xmax), Math.abs(xmax - 11), Math.abs(31 - xmin));
            if (dc < 0.8) res[2]++;
          }
          inRun = false;
          entered = back;
        } else {
          entered = ry >= -0.005;
        }
      };
      for (const [s, da, ex] of blk.arcs()) {
        const travel = Math.abs(s) < 1e-9 || (ex && ex.width === 0);
        if (!travel) {
          feed(pose[0], pose[1]);
          const k = Math.abs(da) > 1e-9 ? Math.max(1, Math.floor(Math.abs(da) / 0.03) + 1) : 1;
          for (let j = 0; j < k; j++) {
            stepPose(pose, s / k, da / k);
            feed(pose[0], pose[1]);
          }
        } else {
          stepPose(pose, s, da);
          if (Math.abs(s) >= 1e-9) { inRun = false; entered = false; } // real travel breaks the path
        }
      }
    }
    return res;
  };
  const mkMesh = (snap) => {
    const t = new Tripod();
    const g = t.geom;
    return new SpokeMesh({
      ostart: g.ostart, oline: g.oline, ostretch: g.pwO,
      istart: g.istart, iline: g.iline, istretch: g.pwI,
      H: t.H, hl: t.hl, n: t.n_spokes, m: t.n_strands,
      rfo: t.rfo, rfi: t.rfi, gfo: t.gfo, gfi: t.gfi, sa: t.sa,
      wo: t.ew_rim, wi: t.ew_hub, innerCornerSnap: snap,
    });
  };
  const rawOff = countDips(mkMesh(false));
  const rawOn = countDips(mkMesh(true));
  const tri = countDips(tripod());
  log("INFO: M7 return-dips raw SpokeMesh off=" + rawOff[0] + " (max " + rawOff[1].toFixed(4) + "), on=" + rawOn[0] + ", Tripod=" + tri[0] + " (max " + tri[1].toFixed(4) + ")");
  ok(rawOff[0] === 18, "M7 metric: raw SpokeMesh without snap has 18 return-dips (" + rawOff[0] + ")");
  ok(rawOn[0] === 0, "M7: raw SpokeMesh with innerCornerSnap has 0 return-dips (" + rawOn[0] + ")");
  ok(tri[0] === 0, "M7: default Tripod has 0 slit return-dips like Python CELL 23 (" + tri[0] + ")");
  ok(tri[1] === 0, "M7: default Tripod max return-dip depth 0 (" + tri[1].toFixed(4) + ")");

  // Path stays continuous (position) and the outline between spokes stays connected
  const pose = [0, 0, 0];
  let px = 0, py = 0, gap = 0, first = true;
  for (const [s, da] of tripod().arcs()) {
    if (!first) gap = Math.max(gap, Math.hypot(pose[0] - px, pose[1] - py));
    stepPose(pose, s, da);
    px = pose[0]; py = pose[1];
    first = false;
  }
  ok(gap < 1e-6, "M7: Tripod path position-continuous (max gap " + gap + ")");
}


// ---------- M16. Slice termination at tiny remainders ----------
{
  const { Slice, SpokeOutlineSlice } = await import("../../es6/blocks.js");
  const { Arc, Seq, Block } = await import("../../es6/blocks.js");

  // Count source walks so the old infinite loop fails instead of hanging (Node and XS).
  class GuardedSource extends Block {
    constructor(of) { super("guarded"); this.of = of; this.walks = 0; }
    computeLength(ctx) { return this.of.length(ctx); }
    *arcs(ctx = {}, row) {
      if (++this.walks > 64) throw new Error("M16 iteration guard");
      yield* this.of.arcs(ctx, row);
    }
  }
  const collect = (of, a, b, mode) => {
    const src = new GuardedSource(of);
    const out = [];
    let error = null;
    const t0 = now();
    try {
      let gen;
      if (mode < 2) {
        let s;
        if (mode === 0) s = new Slice(src, a, b);
        else {
          s = new SpokeOutlineSlice(src);
          s.from = a; s.to = b;
        }
        // The taped slice reads its source only once, so guard each pass as well.
        const once = Object.getPrototypeOf(s)._once;
        let passes = 0;
        s._once = function* (ctx, from, to) {
          if (++passes > 32) throw new Error("M16 iteration guard");
          return yield* once.call(this, ctx, from, to);
        };
        gen = s.arcs({});
      } else gen = src.arcsSlice(a, b, {});
      for (const arc of gen) {
        out.push([arc[0], arc[1]]);
        if (out.length > 1000 || now() - t0 > 5000) throw new Error("M16 output/time guard");
      }
    } catch (e) { error = e.message; }
    return { out, error };
  };

  const inner = new Tripod().geom.iline;
  const L = inner.length({});
  const start = 4 * Math.PI, corner = start + 20;
  const a = start + 31 * L, b = corner + 31 * L;
  const simple = new Seq([new Arc(10, 0), new Arc(0, -Math.PI / 2), new Arc(20, 0), new Arc(0, -Math.PI / 2)]);
  for (let mode = 0; mode < 3; mode++) {
    // Landing exactly on an inner -90 degree corner leaves a tiny remainder (> 1e-12).
    const r = collect(inner, a, b, mode);
    ok(r.error === null, "M16: Tripod inner -90 degree corner slice terminates, mode " + mode + " " + (r.error || ""));
    const total = r.out.reduce((s, x) => s + Math.abs(x[0]), 0);
    near(total, 20, "M16: Tripod corner slice keeps its length, mode " + mode, 1e-10);

    const tiny = collect(simple, 0, 30 + 1.48e-12, mode);
    ok(tiny.error === null, "M16: wrapped tiny remainder terminates, mode " + mode + " " + (tiny.error || ""));
    near(tiny.out.reduce((s, x) => s + Math.abs(x[0]), 0), 30, "M16: tiny remainder keeps previous pieces, mode " + mode, 1e-10);

    const only = collect(simple, 12, 12 + 1.48e-12, mode);
    ok(only.error === null, "M16: initially tiny window terminates, mode " + mode + " " + (only.error || ""));

    const normal = collect(simple, 5, 10, mode);
    ok(normal.error === null && JSON.stringify(normal.out) === JSON.stringify([[5, 0]]),
      "M16: normal slice ending on corner unchanged, mode " + mode + " " + JSON.stringify(normal.out));
    const wrap = collect(simple, 25, 65, mode);
    ok(wrap.error === null, "M16: multi-period slice terminates, mode " + mode);
    near(wrap.out.reduce((s, x) => s + Math.abs(x[0]), 0), 40, "M16: multi-period slice length, mode " + mode);

    // A tiny negative start rounds to the end of the period; the next pass must still start at 0.
    const edge = collect(simple, -1e-16, 5, mode);
    ok(edge.error === null, "M16: negative start terminates, mode " + mode);
    near(edge.out.reduce((s, x) => s + Math.abs(x[0]), 0), 5, "M16: negative start wraps to beginning, mode " + mode, 1e-10);
  }

  // Verify this corner window really leaves a remainder in the previously looping range.
  const it = new Slice(inner, a, b)._once({}, a % L, a % L + (b - a));
  let step;
  while (!(step = it.next()).done) {}
  const rem = (b - a) - step.value;
  log("M16 corner remainder " + rem);
  ok(rem > 1e-12 && rem <= 1e-12 * 4 * Math.PI, "M16: corner window leaves a tiny nonzero remainder (" + rem + ")");
}

log((fails === 0 ? "PASS " : "FAIL ") + n + " checks" + (fails ? " (" + fails + " failed)" : ""));
if (fails > 0) throw new Error("test-tripod failed: " + fails + " failures");
