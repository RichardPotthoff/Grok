#!/usr/bin/env node
// Tests for es6/path-weight.js (weighted path integral: variable spoke spacing + extruded volume).
//   node cutter-es6/esp32-stream/host/test-path-weight.js
import assert from "node:assert/strict";
import { statSync } from "node:fs";
import { PathWeight, fromSegments, fromStretch, fromBlockVolume } from "../../es6/path-weight.js";
import { Arc, Seq, Helix } from "../../es6/blocks.js";
import { gcodeStats, printerDefaults } from "../../es6/gcode.js";

let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; console.log("FAIL", m); } };
const near = (a, b, m, e = 1e-12) => ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");
const finite = (x) => Number.isFinite(x);

// ---------- 1. piecewise-constant weights, jumps, zero-length segments ----------
{
  const pw = fromSegments([2, 0, 3, 1], [1, 5, 0.5, 2]); // zero-length segment with its own weight
  ok(pw.s instanceof Float64Array && pw.W instanceof Float64Array && pw.w0 instanceof Float64Array, "typed array storage");
  near(pw.length, 6, "length");
  near(pw.totalWeight, 2 * 1 + 3 * 0.5 + 1 * 2, "totalWeight ignores zero-length segment");
  near(pw.weightAt(0), 0, "W(0)");
  near(pw.weightAt(1), 1, "W(1)");
  near(pw.weightAt(2), 2, "W(2) at jump");
  near(pw.weightAt(3.5), 2 + 0.75, "W(3.5)");
  near(pw.weightAt(5), 3.5, "W(5)");
  near(pw.weightAt(6), 5.5, "W(6)");
  near(pw.weightAt(7), 5.5, "W beyond L clamps");
  near(pw.weightAt(-1), 0, "W below 0 clamps");
  near(pw.sAt(1), 1, "s(1)");
  near(pw.sAt(2), 2, "s(2) at jump");
  near(pw.sAt(2.75), 3.5, "s(2.75)");
  near(pw.sAt(3.5), 5, "s(3.5)");
  near(pw.sAt(5.5), 6, "s(total)");
  near(pw.sAt(9), 6, "s beyond total clamps");
  // discontinuous jump in weight: 0.5 → 2 at s = 5, W continuous
  near(pw.weightAt(5 - 1e-9), 3.5 - 0.5e-9, "left of jump");
  near(pw.weightAt(5 + 1e-9), 3.5 + 2e-9, "right of jump");

  // zero-weight flat spot: inverse returns the left end, no NaN
  const flat = PathWeight.fromSegments([1, 2, 1], [1, 0, 1]);
  near(flat.totalWeight, 2, "flat total");
  near(flat.sAt(1), 1, "s at flat start");
  near(flat.sAt(1.0 + 0), 1, "s at flat value");
  near(flat.sAt(1.5), 3.5, "s after flat");
  near(flat.weightAt(2), 1, "W inside flat");
  ok(finite(flat.sAt(1)) && finite(flat.cursor(false).sAt(1)), "flat finite");
  const allZero = PathWeight.fromSegments([1, 1], [0, 0]);
  ok(allZero.sAt(0) === 0 && allZero.sAt(1, true) === 0 && finite(allZero.weightAt(0.5)), "all-zero weight safe");
  const onlyZeroLen = PathWeight.fromSegments([0, 0], [1, 1]);
  ok(onlyZeroLen.sAt(0.5) === 0 && onlyZeroLen.weightAt(0) === 0, "only zero-length segments safe");
  const empty = PathWeight.fromSegments([], []);
  ok(empty.sAt(1) === 0 && empty.weightAt(1) === 0, "empty safe");
  // leading / trailing zero-length and leading flat
  const lead = PathWeight.fromSegments([0, 1, 1, 0], [3, 0, 2, 3]);
  near(lead.sAt(0), 0, "leading zero query");
  near(lead.sAt(1), 1.5, "after leading flat");
  near(lead.weightAt(1), 0, "W in leading flat");
  near(lead.sAt(2), 2, "end");
}

// ---------- 2. piecewise-linear ramps ----------
{
  const pw = PathWeight.fromSegments([2, 1, 3, 2, 1], [[0, 2], [2, 2], [1, 0], [0.5, 0.5 + 1e-13], [0, 0]]);
  // analytic: seg0 ∫ 0→2 over 2: W = t²/2 ; at t=2: 2
  near(pw.weightAt(1), 0.5, "ramp from 0, W(1)");
  near(pw.weightAt(2), 2, "ramp from 0, W(2)");
  near(pw.sAt(0.5), 1, "ramp from 0 inverse");
  near(pw.sAt(0.5), 1, "ramp from 0 inverse sqrt", 1e-12);
  near(pw.sAt(0.125), 0.5, "ramp from 0 inverse quarter", 1e-12);
  // seg2 from s=3..6, w 1→0: W = 3 + t − t²/6 ; end adds 1.5
  near(pw.weightAt(4.5), 2 + 2 + 1.5 - 1.5 * 1.5 / 6, "ramp to 0 forward");
  near(pw.totalWeight, 2 + 2 + 1.5 + 2 * 0.5 + 0, "ramp total", 1e-12);
  let maxErr = 0;
  for (let k = 0; k <= 2000; k++) {
    const s = (pw.length * k) / 2000;
    const back = pw.sAt(pw.weightAt(s));
    // inside the trailing zero-weight flat the inverse is the left end: skip
    if (s > 8) continue;
    maxErr = Math.max(maxErr, Math.abs(back - s));
  }
  ok(maxErr < 1e-11, "ramp round trip max err " + maxErr);
  // tiny dw stability
  const tiny = PathWeight.fromSegments([1], [[1, 1 + 1e-14]]);
  let e2 = 0;
  for (let k = 1; k < 100; k++) { const s = k / 100; e2 = Math.max(e2, Math.abs(tiny.sAt(tiny.weightAt(s)) - s)); }
  ok(e2 < 1e-14, "tiny dw round trip " + e2);
  near(tiny.sAt(0.3), 0.3, "tiny dw inverse ~ linear", 1e-12);
  // decreasing tiny dw
  const tiny2 = PathWeight.fromSegments([1], [[1, 1 - 1e-13]]);
  near(tiny2.sAt(0.7), 0.7, "tiny negative dw inverse", 1e-12);
  // w0 → 0 exactly at end: discriminant 0
  const toZero = PathWeight.fromSegments([4], [[3, 0]]);
  near(toZero.sAt(toZero.totalWeight * (1 - 1e-15)), 4, "ramp to zero near end", 1e-6);
  near(toZero.sAt(6), 4, "ramp to zero end");
  // 0 → w1
  const fromZero = PathWeight.fromSegments([4], [[0, 3]]);
  near(fromZero.sAt(0), 0, "from zero");
  near(fromZero.sAt(1.5), 4 * Math.sqrt(1.5 / 6), "0→w1 inverse");
  ok(finite(fromZero.sAt(1e-300)), "0→w1 tiny finite");
}

// ---------- 3. periodic wrapping ----------
{
  const pw = PathWeight.fromSegments([1, 2, 1], [1, [0.5, 1.5], 2]);
  const L = pw.length, T = pw.totalWeight;
  for (const k of [-3, -2, -1, 0, 1, 2, 5]) {
    for (const r of [0, 0.3, 1, 1.7, 2.999]) {
      near(pw.weightAt(k * L + r, true), k * T + pw.weightAt(r), "periodic W k=" + k + " r=" + r, 1e-12);
    }
    for (const r of [0.1, 1, 2.5, 3.9]) {
      near(pw.sAt(k * T + r, true), k * L + pw.sAt(r), "periodic s k=" + k + " r=" + r, 1e-12);
    }
  }
  near(pw.weightAt(-L, true), -T, "W(-L)");
  near(pw.weightAt(k0(L), true), 0, "W(0) periodic");
  near(pw.sAt(T, true), L, "s(T) periodic lands at L (start of next turn)");
  function k0() { return 0; }
}

// ---------- 4. cursor vs binary search ----------
{
  const pw = PathWeight.fromSegments([1, 0, 2, 1.5, 0, 3, 1], [1, 4, [0.2, 1.2], 0, 2, [2, 0.3], 1]);
  const c = pw.cursor(true);
  const L = pw.length, T = pw.totalWeight;
  let eS = 0, eW = 0;
  for (let k = 0; k <= 10000; k++) {
    const s = -1.3 * L + (3.7 * L * k) / 10000; // forward across negative and positive turns
    eW = Math.max(eW, Math.abs(c.weightAt(s) - pw.weightAt(s, true)));
    const q = -1.3 * T + (3.7 * T * k) / 10000;
    eS = Math.max(eS, Math.abs(c.sAt(q) - pw.sAt(q, true)));
  }
  ok(eW <= 1e-12, "cursor weightAt forward max err " + eW);
  ok(eS <= 1e-12, "cursor sAt forward max err " + eS);
  // non-monotone jumps and backward
  let e2 = 0;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let k = 0; k < 5000; k++) {
    const s = (rnd() - 0.3) * 3 * L;
    e2 = Math.max(e2, Math.abs(c.weightAt(s) - pw.weightAt(s, true)), Math.abs(c.weightAt(s, false) - pw.weightAt(s)));
    const q = (rnd() - 0.3) * 3 * T;
    e2 = Math.max(e2, Math.abs(c.sAt(q) - pw.sAt(q, true)), Math.abs(c.sAt(q, false) - pw.sAt(q)));
  }
  ok(e2 <= 1e-12, "cursor random access max err " + e2);
  c.reset();
  near(c.sAt(0.5, false), pw.sAt(0.5), "cursor after reset");
  // exact breakpoints in order
  let e3 = 0;
  const c2 = pw.cursor(false);
  for (let i = 0; i <= pw.n; i++) {
    e3 = Math.max(e3, Math.abs(c2.weightAt(pw.s[i]) - pw.W[i]), Math.abs(c2.sAt(pw.W[i]) - pw.sAt(pw.W[i])));
  }
  ok(e3 <= 1e-12, "cursor at breakpoints err " + e3);
}

// ---------- 5. hingebot mesh_transformer equivalence ----------
{
  const deg = Math.PI / 180;
  const L = 35, R1 = 11, R2 = 4, R3 = 8, R4 = 8, R5 = 26;
  const sL = 1, sR1 = 1.5, sR2 = 0.45, sR3 = 1, sR4 = 0.7, sR5 = 0.8;
  const sss = (c, a, b) => Math.acos((a * a + b * b - c * c) / (2 * a * b));
  const phi3 = 180 * deg - sss(R5 + R4, L, R3 + R4);
  const phi4 = sss(L, R5 + R4, R3 + R4);
  const phi5 = 60 * deg - sss(R3 + R4, L, R5 + R4);
  let outline = [[R3 * phi3, phi3], [R4 * phi4, -phi4], [R5 * phi5, phi5]];
  outline = outline.concat(outline.slice().reverse());
  outline = outline.concat(outline, outline);
  let inline = [[R2 * 180 * deg, 180 * deg], [0, -90 * deg], [L - R2 - R1, 0], [0, -90 * deg], [R1 * 60 * deg, 60 * deg]];
  inline = inline.concat(inline.slice().reverse());
  inline = inline.concat(inline, inline);
  let os = [sR3, sR4, sR5]; os = os.concat(os.slice().reverse()); os = os.concat(os, os);
  let is = [sR2, 1, sL, 1, sR1]; is = is.concat(is.slice().reverse()); is = is.concat(is, is);
  // Python reference (hingebot.md): cumsum + interp
  const cumsum = (x) => { const c = [0, ...x]; for (let i = 1; i < c.length; i++) c[i] += c[i - 1]; return c; };
  const bisectRight = (a, x, lo, hi) => { while (lo < hi) { const m = (lo + hi) >> 1; if (x < a[m]) hi = m; else lo = m + 1; } return lo; };
  const interp = (x, ax, ay) => { const i = bisectRight(ax, x, 1, ax.length - 1); return ay[i - 1] + ((x - ax[i - 1]) / (ax[i] - ax[i - 1])) * (ay[i] - ay[i - 1]); };
  const ref = (chain, st, T) => {
    let un = cumsum(chain.map((a) => a[0])); const Lu = un[un.length - 1]; un = un.map((x) => x / Lu);
    let sn = cumsum(chain.map((a, i) => a[0] / st[i])); const Ls = sn[sn.length - 1]; sn = sn.map((x) => x / Ls);
    return interp(T, sn, un);
  };
  // Arc takes the turn in the same unit the rows carry; lengths are what matters here.
  const toBlock = (chain) => new Seq(chain.map(([l, a]) => new Arc(l, a)));
  for (const [name, chain, st] of [["outline", outline, os], ["inline", inline, is]]) {
    const pw = fromStretch(toBlock(chain), st);
    const Lb = chain.reduce((a, b) => a + b[0], 0);
    near(pw.length, Lb, name + " length", 1e-12);
    ok(pw.n === chain.length, name + " keeps zero-length arcs (" + pw.n + ")");
    let err = 0;
    const cur = pw.cursor(false);
    for (let k = 0; k < 97; k++) {
      const u = k / 97;
      const want = ref(chain, st, u) * Lb;
      err = Math.max(err, Math.abs(pw.phaseAt(u) - want), Math.abs(cur.sAt(u * pw.totalWeight) - want));
    }
    ok(err < 1e-11, name + " matches hingebot interp, max err " + err + " mm");
    // stretch semantics: larger stretch → larger physical spacing per unit phase.
    // compare slope ds/du inside a segment = totalWeight / weight / ... = stretch · (L_s) ... just check monotone
    let mono = true, prev = -1;
    for (let k = 0; k <= 500; k++) { const v = pw.phaseAt(k / 500); if (v < prev - 1e-12) mono = false; prev = v; }
    ok(mono, name + " phase map monotone");
  }
  // explicit slope check on outline: within the sR4 arc, ds/dU = stretch · totalWeight_unnorm...
  {
    const pw = fromStretch(toBlock(outline), os);
    const a0 = pw.s[1], a1 = pw.s[2]; // second arc, stretch sR4 = 0.7
    const u0 = pw.weightAt(a0 + 0.1) / pw.totalWeight, u1 = pw.weightAt(a1 - 0.1) / pw.totalWeight;
    const slope = (pw.phaseAt(u1) - pw.phaseAt(u0)) / (u1 - u0);
    near(slope, sR4 * pw.totalWeight, "outline slope in sR4 arc = stretch · totalWeight", 1e-9);
  }
}

// ---------- 6. extrusion volume ----------
{
  const fil = Math.PI * (1.75 / 2) ** 2;
  const meanProduct = (a0, a1, b0, b1) => (a0 * b0 + a1 * b1) / 3 + (a0 * b1 + a1 * b0) / 6;
  // helix: width and hl both vary along arcs (quadratic product) — compare total with gcodeStats loosely
  const ring = new Seq([new Arc(10, 90), new Arc(10, 90), new Arc(10, 90), new Arc(10, 90)]);
  const hx = new Helix(ring, { hl: 0.2, H: 2, ew_bottom: 1, ew_top: 0.5 });
  const hv = PathWeight.fromBlockVolume(hx);
  const st = gcodeStats(hx, {});
  ok(hv.totalWeight > 0 && finite(hv.totalWeight), "helix volume finite " + hv.totalWeight);
  console.log("helix: chord volume " + hv.totalWeight.toFixed(6) + " mm³, gcodeStats " + (st.filament * fil).toFixed(6) + " mm³");

  // linear cases: constant hl, ramped width; ramped hl, constant width; travel
  const p = printerDefaults({});
  const blk = new Seq([
    new Arc(10, 0, { width: 0.8, dw: 0.4, hl: 0.2 }),          // width 0.6 → 1.0
    new Arc(5, 45, { width: 0.5, hl: 0.3, dhl: -0.2 }),        // hl 0.4 → 0.2
    new Arc(4, 0, { width: 0 }),                               // travel
    new Arc(0, 90),                                            // hinge, default width/hl
    new Arc(6, -30, { width: 0.6, hl: 0.25 }),
  ]);
  const pv = fromBlockVolume(blk);
  const exact = 10 * meanProduct(0.6, 1.0, 0.2, 0.2) + 5 * meanProduct(0.5, 0.5, 0.4, 0.2) + 0 + 6 * 0.6 * 0.25;
  near(pv.totalWeight, exact, "volume total analytic", 1e-12);
  const gs = gcodeStats(blk, {});
  near(gs.filament * fil / (p.flow || 1), exact, "gcodeStats agrees", 1e-9);
  near(pv.weightAt(5), 5 * meanProduct(0.6, 0.8, 0.2, 0.2), "volume at mid first arc", 1e-12);
  near(pv.weightAt(12.5), 10 * 0.16 + 2.5 * meanProduct(0.5, 0.5, 0.4, 0.3), "volume inside hl ramp", 1e-12);
  near(pv.weightAt(17), pv.weightAt(15), "travel adds no volume");
  // inverse: find s where volume = half of first arc
  const half = 0.5 * 10 * 0.16;
  const sHalf = pv.sAt(half);
  near(pv.weightAt(sHalf), half, "inverse volume lookup", 1e-12);
  // analytic inverse on first arc: w(t) = 0.6 + 0.4 t/10, hl 0.2 → V = 0.2 (0.6 t + 0.02 t²)
  {
    const V = 0.7, a = 0.2 * 0.6, b = 0.2 * 0.02;
    const t = (-a + Math.sqrt(a * a + 4 * b * V)) / (2 * b);
    near(pv.sAt(V), t, "inverse matches quadratic root", 1e-12);
  }
  near(pv.sAt(pv.weightAt(16)), 15, "inverse inside travel returns travel start", 1e-12);
  // defaults when no extra
  const plain = fromBlockVolume(new Seq([new Arc(10, 0)]), { width: 0.5, hl: 0.2 });
  near(plain.totalWeight, 1, "defaults width/hl");
  const fn = fromBlockVolume(new Seq([new Arc(10, 0)]), { widthFn: (s) => 0.4 + 0.02 * s, hl: 0.5 });
  near(fn.totalWeight, 10 * 0.5 * 0.5, "widthFn endpoints", 1e-12);
  const fl = fromBlockVolume(new Seq([new Arc(10, 0)]), { width: 0.5, hl: 0.2, flow: 0.9 });
  near(fl.totalWeight, 0.9, "flow");
}

// ---------- 7. benchmark + size ----------
{
  const lens = [], ws = [];
  for (let i = 0; i < 64; i++) { lens.push(i % 7 === 3 ? 0 : 0.5 + (i % 5)); ws.push(i % 3 === 0 ? [0.4 + 0.01 * i, 0.9] : 0.5 + 0.1 * (i % 4)); }
  const pw = PathWeight.fromSegments(lens, ws);
  const c = pw.cursor(false);
  const T = pw.totalWeight, M = 200000;
  let sink = 0;
  const bench = (f) => { for (let k = 0; k < 20000; k++) sink += f(k); const t0 = process.hrtime.bigint(); for (let k = 0; k < M; k++) sink += f(k); return Number(process.hrtime.bigint() - t0) / 1e9; };
  const t1 = bench((k) => pw.sAt(((k % 1000) / 1000) * T));
  const t2 = bench((k) => c.sAt(((k % 1000) / 1000) * T));
  c.reset();
  const t3 = bench((k) => { if (k % 1000 === 0) c.reset(); return c.sAt(((k % 1000) / 1000) * T); });
  const t4 = bench((k) => pw.weightAt(((k % 1000) / 1000) * pw.length));
  const bytes = statSync(new URL("../../es6/path-weight.js", import.meta.url)).size;
  console.log("bench 64 segments: sAt " + (M / t1 / 1e6).toFixed(2) + " M ops/s, cursor.sAt (random) " + (M / t2 / 1e6).toFixed(2) +
    " M ops/s, cursor.sAt (forward sweep) " + (M / t3 / 1e6).toFixed(2) + " M ops/s, weightAt " + (M / t4 / 1e6).toFixed(2) + " M ops/s; sink " + sink.toFixed(3));
  console.log("path-weight.js size: " + bytes + " bytes");
}

console.log((fails ? "FAILED " + fails + " / " : "PASS ") + n + " checks");
if (fails) process.exit(1);
