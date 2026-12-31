// Milestone 2 tests: variable spoke spacing in SpokeMesh via PathWeight.fromStretch + cursor(true).
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-spoke-weight.js
//   T=$(mktemp -d); printf 'await import("%s/cutter-es6/esp32-stream/host/test-spoke-weight.js");\n' "$(pwd)" > $T/w.mjs; /workspace/esp32-work/xst64/bin/lin/release/xst $T/w.mjs; rm -rf $T

import { Arc, Seq, Repeat } from "../../es6/blocks.js";
import { PathWeight, fromStretch } from "../../es6/path-weight.js";
import { SpokeMesh } from "../../es6/spoke-mesh.js";
import { siteGet, siteHas } from "../../es6/site.js";
import { gcodeLines, printerDefaults } from "../../es6/gcode.js";

const log = typeof print === "function" ? print : console.log;
let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-11) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");

const DEG = Math.PI / 180;

// Helper: build Hingebot Tripod outline (18 arcs) & inline (30 arcs, incl. 12 zero-len 90° hinges)
// Exact parameters from hingebot.ipynb (cells.txt CELL 23).
function buildTripodGeometry() {
  const L = 35, R1 = 11, R2 = 4, R3 = 8, R4 = 8, R5 = 26;
  const sL = 1.0, sR1 = 1.5, sR2 = 0.45, sR3 = 1.0, sR4 = 0.7, sR5 = 0.8;
  const sss = (c, a, b) => Math.acos((a * a + b * b - c * c) / (2 * a * b));
  const phi3 = 180 * DEG - sss(R5 + R4, L, R3 + R4);
  const phi4 = sss(L, R5 + R4, R3 + R4);
  const phi5 = 60 * DEG - sss(R3 + R4, L, R5 + R4);

  const o6 = [
    new Arc(R3 * phi3, phi3),
    new Arc(R4 * phi4, -phi4),
    new Arc(R5 * phi5, phi5),
    new Arc(R5 * phi5, phi5),
    new Arc(R4 * phi4, -phi4),
    new Arc(R3 * phi3, phi3),
  ];
  const oline = new Repeat(new Seq(o6), 3);
  const ostretch1 = [sR3, sR4, sR5, sR5, sR4, sR3];
  const ostretch = [...ostretch1, ...ostretch1, ...ostretch1];

  const i10 = [
    new Arc(R2 * 180 * DEG, 180 * DEG),
    new Arc(0, -90 * DEG),
    new Arc(L - R2 - R1, 0),
    new Arc(0, -90 * DEG),
    new Arc(R1 * 60 * DEG, 60 * DEG),
    new Arc(R1 * 60 * DEG, 60 * DEG),
    new Arc(0, -90 * DEG),
    new Arc(L - R2 - R1, 0),
    new Arc(0, -90 * DEG),
    new Arc(R2 * 180 * DEG, 180 * DEG),
  ];
  const iline = new Repeat(new Seq(i10), 3);
  const istretch1 = [sR2, 1, sL, 1, sR1, sR1, 1, sL, 1, sR2];
  const istretch = [...istretch1, ...istretch1, ...istretch1];

  return {
    ostart: [L + R3, 0, Math.PI / 2, 0],
    oline,
    ostretch,
    istart: [L + R2, 0, Math.PI / 2, 0],
    iline,
    istretch,
    n: 63,
    m: 5,
    phi3, phi4, phi5,
  };
}

// Helper: Hingebot Python mesh_transformer reference (cumsum(l/s) + interp)
function pythonRefMap(block, stretch) {
  const lens = [];
  for (const a of block.arcs()) lens.push(Math.abs(a[0]));
  const un = [0];
  const st = [0];
  for (let i = 0; i < lens.length; i++) {
    un.push(un[i] + lens[i]);
    st.push(st[i] + lens[i] / stretch[i]);
  }
  const Ltot = un[un.length - 1];
  const Wtot = st[st.length - 1];
  const unN = un.map((x) => x / Ltot);
  const stN = st.map((x) => x / Wtot);
  const interp = (u) => {
    let lo = 1, hi = stN.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (u < stN[mid]) hi = mid; else lo = mid + 1;
    }
    const idx = lo;
    return (unN[idx - 1] + ((u - stN[idx - 1]) / (stN[idx] - stN[idx - 1])) * (unN[idx] - unN[idx - 1])) * Ltot;
  };
  return { Ltot, Wtot, interp };
}

// Helper: collect all emitted arcs (copied, since SpokeMesh reuses its result array & extra object)
function collectArcs(block) {
  const out = [];
  for (const [s, d, ex] of block.arcs()) {
    out.push([s, d, ex ? ex.width ?? 0 : 0, ex ? ex.dw ?? 0 : 0, ex ? ex.hl ?? 0 : 0, ex ? ex.dhl ?? 0 : 0, ex ? ex.dz ?? 0 : 0]);
  }
  return out;
}

// ---------- 1. Uniform SpokeMesh == all-1 stretch == PathWeight(all-1) ----------
{
  const oline = new Repeat(new Seq([new Arc(15, Math.PI / 2), new Arc(10, 0)]), 4);
  const iline = new Repeat(new Seq([new Arc(6, Math.PI / 2), new Arc(4, 0)]), 4);
  const baseOpts = {
    ostart: [20, 0, Math.PI / 2],
    oline,
    istart: [8, 0, Math.PI / 2],
    iline,
    H: 0.8,
    hl: 0.2,
    n: 17,
    m: 5,
    rfo: 0.8,
    rfi: 0.4,
    gfo: 0.5,
    gfi: 0.5,
    sa: 0.05,
    wo: 0.8,
    wi: 0.5,
  };
  const ones8 = [1, 1, 1, 1, 1, 1, 1, 1];
  const a0 = collectArcs(new SpokeMesh(baseOpts));
  const a1 = collectArcs(new SpokeMesh({ ...baseOpts, ostretch: ones8, istretch: ones8 }));
  const a2 = collectArcs(new SpokeMesh({
    ...baseOpts,
    ostretch: fromStretch(oline, ones8),
    istretch: fromStretch(iline, ones8),
  }));
  ok(a0.length > 100, "uniform mesh emits arcs (" + a0.length + ")");
  ok(a0.length === a1.length && a0.length === a2.length, "uniform vs all-1 stretch same arc count");
  let maxDiff1 = 0, maxDiff2 = 0;
  for (let i = 0; i < a0.length; i++) {
    for (let j = 0; j < 7; j++) {
      maxDiff1 = Math.max(maxDiff1, Math.abs(a0[i][j] - a1[i][j]));
      maxDiff2 = Math.max(maxDiff2, Math.abs(a0[i][j] - a2[i][j]));
    }
  }
  ok(maxDiff1 < 1e-12, "uniform vs all-1 array max diff < 1e-12 (" + maxDiff1 + ")");
  ok(maxDiff2 < 1e-12, "uniform vs all-1 PathWeight max diff < 1e-12 (" + maxDiff2 + ")");
}

// ---------- 2. Existing Examples/PowerTransmission/spokeCam G-code byte-identical & REPL site wiring ----------
{
  ok(siteHas("path-weight"), 'site has "path-weight"');
  ok(siteHas("path-weight/PathWeight"), 'site has "path-weight/PathWeight"');
  ok(siteHas("path-weight/fromStretch"), 'site has "path-weight/fromStretch"');
  const pwBag = siteGet("path-weight");
  ok(pwBag && pwBag.PathWeight === PathWeight && typeof pwBag.fromStretch === "function" && typeof pwBag.fromSegments === "function" && typeof pwBag.fromBlockVolume === "function",
    'load("path-weight") exports PathWeight, fromSegments, fromStretch, fromBlockVolume');
  const spokeBag = siteGet("spoke");
  ok(spokeBag && spokeBag.PathWeight === PathWeight && typeof spokeBag.fromStretch === "function",
    'load("spoke") also exposes PathWeight and fromStretch');

  // drawing-repl.js embeds large example template literals that exceed xst's dynamic parser buffer
  // (on ESP32 it is precompiled by xsc); run the DrawingRepl + Examples/PowerTransmission/spokeCam checks under Node.
  if (typeof process !== "undefined") {
  const { DrawingRepl, EXAMPLES } = await import("../../es6/drawing-repl.js");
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

  // Verify REPL script can load("path-weight") and pass ostretch/istretch to spokeMesh
  const r2 = new DrawingRepl();
  r2.consumeResult = false;
  await r2.run(`
    const { seg, seq, repeat } = await load("blocks");
    const { spokeMesh } = await load("spoke");
    const { PathWeight, fromStretch } = await load("path-weight");
    const oline = repeat(seq(seg(15, Math.PI / 2), seg(10, 0)), 4);
    const iline = repeat(seq(seg(6, Math.PI / 2), seg(4, 0)), 4);
    const pw = fromStretch(oline, [1.5, 0.7, 1.5, 0.7, 1.5, 0.7, 1.5, 0.7]);
    const m = spokeMesh({ ostart: [20, 0, Math.PI/2], oline, istart: [8, 0, Math.PI/2], iline, H: 0.4, hl: 0.2, n: 12, m: 5, ostretch: pw });
    return { name: "pwTest", ok: pw instanceof PathWeight, count: [...m.arcs()].length, info: () => "ok" };
  `, { scriptName: "pwTest" });
  ok(r2.result && r2.result.ok && r2.result.count > 50, "REPL load('path-weight') + spokeMesh(ostretch) works");
  }
}

// ---------- 3. Hingebot Tripod spoke distribution matches Python reference ----------
{
  const tri = buildTripodGeometry();
  const pwO = fromStretch(tri.oline, tri.ostretch);
  const pwI = fromStretch(tri.iline, tri.istretch);
  const refO = pythonRefMap(tri.oline, tri.ostretch);
  const refI = pythonRefMap(tri.iline, tri.istretch);

  // Exact Python-computed totals from hingebot.ipynb CELL 23
  near(pwO.length, 247.1251482662356, "Tripod Lo matches Python", 1e-11);
  near(pwO.totalWeight, 298.50732091966995, "Tripod Wo matches Python", 1e-11);
  near(pwI.length, 264.51326206513056, "Tripod Li matches Python", 1e-11);
  near(pwI.totalWeight, 333.62830044410595, "Tripod Wi matches Python", 1e-11);

  // Exact Python-computed first 6 outer & inner spoke positions (no fillet gaps)
  const pyOuter6 = [2.369105721584682, 22.71861747933627, 41.18752471103928, 59.65643194274229, 80.00594370049389, 101.77691889119627];
  const pyInner6 = [4.766118577772942, 21.71091374290612, 55.86879899486418, 78.63885019949761, 90.55414664392997, 104.58631378931301];
  const curO = pwO.cursor(true);
  const curI = pwI.cursor(true);
  const dwo = pwO.totalWeight / tri.n;
  const dwi = pwI.totalWeight / tri.n;
  for (let i = 0; i < 6; i++) {
    const so = curO.sAt((i * tri.m + 0.5) * dwo) % pwO.length;
    const si = curI.sAt((i * tri.m + 2.0) * dwi) % pwI.length;
    near(so, pyOuter6[i], "Tripod outer spoke " + i + " vs Python", 1e-11);
    near(si, pyInner6[i], "Tripod inner spoke " + i + " vs Python", 1e-11);
  }

  // All 63 spokes of one full pattern vs Python reference interp
  curO.reset(); curI.reset();
  let maxErrO = 0, maxErrI = 0;
  for (let i = 0; i < tri.n; i++) {
    const uo = ((i * tri.m + 0.5) / tri.n) % 1;
    const ui = ((i * tri.m + 2.0) / tri.n) % 1;
    const so = curO.sAt((i * tri.m + 0.5) * dwo) % pwO.length;
    const si = curI.sAt((i * tri.m + 2.0) * dwi) % pwI.length;
    maxErrO = Math.max(maxErrO, Math.abs(so - refO.interp(uo)));
    maxErrI = Math.max(maxErrI, Math.abs(si - refI.interp(ui)));
  }
  ok(maxErrO < 1e-11, "All 63 Tripod outer spokes match Python interp (maxErr=" + maxErrO + ")");
  ok(maxErrI < 1e-11, "All 63 Tripod inner spokes match Python interp (maxErr=" + maxErrI + ")");

  // Verify physical fillet gaps go/gi are subtracted AFTER sAt(...) inside SpokeMesh
  const go = 0.6 * 0.5, gi = 0.4 * 0.5;
  class SpySpokeMesh extends SpokeMesh {
    constructor(opts) {
      super(opts);
      this.oPositions = [];
      this.iPositions = [];
      this.rewinds = 0;
    }
    _poseAt(w, start, s, z, out, ctx) {
      if (s < w.s) this.rewinds++;
      if (w.outline === this.oline) this.oPositions.push({ s, z });
      else this.iPositions.push({ s, z });
      return super._poseAt(w, start, s, z, out, ctx);
    }
  }

  const spy = new SpySpokeMesh({
    ostart: tri.ostart,
    oline: tri.oline,
    ostretch: tri.ostretch,
    istart: tri.istart,
    iline: tri.iline,
    istretch: tri.istretch,
    H: 0.6,
    hl: 0.2,
    n: tri.n,
    m: tri.m,
    rfo: 0.6,
    rfi: 0.4,
    gfo: 0.5,
    gfi: 0.5,
    wo: 1.0,
    wi: 0.5,
  });
  let arcCount = 0, badFinite = 0;
  for (const [s, d, ex] of spy.arcs()) {
    arcCount++;
    const isTravel = ex && ex.width === 0;
    if (!Number.isFinite(s) || !Number.isFinite(d) || (!isTravel && ex && (!Number.isFinite(ex.dz) || !Number.isFinite(ex.hl)))) badFinite++;
  }
  ok(arcCount > 1000 && badFinite === 0, "Tripod SpokeMesh emits " + arcCount + " finite arcs");
  ok(spy.rewinds === 0, "Tripod outlineWalker strictly monotone (rewinds=" + spy.rewinds + ")");

  // Check first 10 spoke endpoints match sAt(w) ± physical gap
  curO.reset(); curI.reset();
  for (let i = 0; i < 10; i++) {
    const expO1 = curO.sAt((i * tri.m + 0.5) * dwo) - go;
    const expO2 = curO.sAt(((i + 1) * tri.m - 0.5) * dwo) + go;
    const expI1 = curI.sAt((i * tri.m + 2.0) * dwi) + gi;
    const expI2 = curI.sAt((i * tri.m + 3.0) * dwi) - gi;
    near(spy.oPositions[2 * i].s, expO1, "Spoke " + i + " outer start = sAt(w) - go", 1e-10);
    near(spy.oPositions[2 * i + 1].s, expO2, "Spoke " + i + " outer return = sAt(w) + go", 1e-10);
    near(spy.iPositions[2 * i].s, expI1, "Spoke " + i + " inner arrive = sAt(w) + gi", 1e-10);
    near(spy.iPositions[2 * i + 1].s, expI2, "Spoke " + i + " inner depart = sAt(w) - gi", 1e-10);
  }

  // Check z synchronization between outer and inner spoke ends (within 1/20 of a layer)
  let maxDzSpoke = 0;
  for (let k = 0; k < spy.oPositions.length; k++) {
    maxDzSpoke = Math.max(maxDzSpoke, Math.abs(spy.oPositions[k].z - spy.iPositions[k].z));
  }
  ok(maxDzSpoke < 0.02, "Tripod outer/inner spoke z synchronized (max |zO - zI| = " + maxDzSpoke.toFixed(5) + " mm)");

  // Check physical spacing ratio on R2 (sR2=0.45) vs R1 (sR1=1.5): ratio should be ~1.5/0.45 = 3.333x
  const dsR2 = pwI.sAt(pwI.weightAt(2) + dwi) - pwI.sAt(pwI.weightAt(2));
  const sR1mid = 4 * Math.PI + 20 + 2;
  const dsR1 = pwI.sAt(pwI.weightAt(sR1mid) + dwi) - pwI.sAt(pwI.weightAt(sR1mid));
  near(dsR1 / dsR2, 1.5 / 0.45, "Tripod physical spacing ratio R1/R2 = sR1/sR2", 1e-11);
}

// ---------- 4. Extreme stretch + large gaps + seam drift: monotonic walker, no NaN ----------
{
  const oline = new Repeat(new Seq([new Arc(12, Math.PI / 2), new Arc(8, 0)]), 4);
  const iline = new Repeat(new Seq([new Arc(5, Math.PI / 2), new Arc(4, 0)]), 4);
  class MonoSpy extends SpokeMesh {
    constructor(opts) { super(opts); this.rewinds = 0; }
    _poseAt(w, start, s, z, out, ctx) {
      if (s < w.s) this.rewinds++;
      return super._poseAt(w, start, s, z, out, ctx);
    }
  }
  const extreme = new MonoSpy({
    ostart: [16, 0, Math.PI / 2],
    oline,
    ostretch: [0.15, 4.0, 0.2, 3.0, 0.15, 4.0, 0.2, 3.0],
    istart: [6, 0, Math.PI / 2],
    iline,
    istretch: [0.1, 5.0, 0.1, 5.0, 0.1, 5.0, 0.1, 5.0],
    H: 0.6,
    hl: 0.2,
    n: 19,
    m: 5,
    rfo: 0.5,
    rfi: 0.3,
    gfo: 2.5,
    gfi: 2.5,
    sa: 0.12,
  });
  let cnt = 0, bad = 0;
  for (const [s, d, ex] of extreme.arcs()) {
    cnt++;
    const isTravel = ex && ex.width === 0;
    if (!Number.isFinite(s) || !Number.isFinite(d) || (!isTravel && ex && !Number.isFinite(ex.dz))) bad++;
  }
  ok(cnt > 100 && bad === 0, "extreme stretch + large gaps + sa emits finite arcs (" + cnt + ")");
  ok(extreme.rewinds === 0, "extreme stretch keeps outlineWalker strictly monotone (rewinds=" + extreme.rewinds + ")");
}

// ---------- 5. Interleaved runs / zero module-level mutable state ----------
{
  const oline = new Repeat(new Seq([new Arc(15, Math.PI / 2), new Arc(10, 0)]), 4);
  const iline = new Repeat(new Seq([new Arc(6, Math.PI / 2), new Arc(4, 0)]), 4);
  const mA = new SpokeMesh({ ostart: [20, 0, Math.PI / 2], oline, istart: [8, 0, Math.PI / 2], iline, H: 0.4, hl: 0.2, n: 11, m: 3, ostretch: [0.5, 2, 0.5, 2, 0.5, 2, 0.5, 2] });
  const mB = new SpokeMesh({ ostart: [20, 0, Math.PI / 2], oline, istart: [8, 0, Math.PI / 2], iline, H: 0.4, hl: 0.2, n: 11, m: 3 });
  const refA = collectArcs(mA);
  const refB = collectArcs(mB);
  const gA = mA.arcs(), gB = mB.arcs();
  const intA = [], intB = [];
  for (;;) {
    const a = gA.next(), b = gB.next();
    if (!a.done) { const [s, d, ex] = a.value; intA.push([s, d, ex ? ex.width ?? 0 : 0, ex ? ex.dw ?? 0 : 0, ex ? ex.hl ?? 0 : 0, ex ? ex.dhl ?? 0 : 0, ex ? ex.dz ?? 0 : 0]); }
    if (!b.done) { const [s, d, ex] = b.value; intB.push([s, d, ex ? ex.width ?? 0 : 0, ex ? ex.dw ?? 0 : 0, ex ? ex.hl ?? 0 : 0, ex ? ex.dhl ?? 0 : 0, ex ? ex.dz ?? 0 : 0]); }
    if (a.done && b.done) break;
  }
  ok(intA.length === refA.length && intB.length === refB.length, "interleaved generators same arc count");
  let diff = 0;
  for (let i = 0; i < refA.length; i++) for (let j = 0; j < 7; j++) diff = Math.max(diff, Math.abs(intA[i][j] - refA[i][j]));
  for (let i = 0; i < refB.length; i++) for (let j = 0; j < 7; j++) diff = Math.max(diff, Math.abs(intB[i][j] - refB[i][j]));
  ok(diff === 0, "interleaved stretched & uniform SpokeMesh runs bit-identical (diff=" + diff + ")");
}

log((fails === 0 ? "PASS " : "FAIL ") + n + " checks" + (fails ? " (" + fails + " failed)" : ""));
if (fails > 0) throw new Error("test-spoke-weight failed: " + fails + " failures");
