/**
 * G1 biarc. Symbols (stripped by IIFE minify):
 * θ heading, Δθ turn, s length, p family, Pm junction, T tangent (complex).
 */

import { DEG } from "./path-utils.js";
import { poseBefore, stepArc, wrapPi } from "./close-path.js";

const τ = Math.PI * 2;
const inf = Infinity;

const C = (x, y = 0) => ({ x, y });
const add = (a, b) => C(a.x + b.x, a.y + b.y);
const sub = (a, b) => C(a.x - b.x, a.y - b.y);
const mul = (a, b) => C(a.x * b.x - a.y * b.y, a.x * b.y + a.y * b.x);
const div = (a, b) => {
  const d = b.x * b.x + b.y * b.y;
  return C((a.x * b.x + a.y * b.y) / d, (a.y * b.x - a.x * b.y) / d);
};
const conj = (a) => C(a.x, -a.y);
const abs = (a) => Math.hypot(a.x, a.y);
const arg = (a) => Math.atan2(a.y, a.x);
const fromPolar = (r, θ) => C(r * Math.cos(θ), r * Math.sin(θ));
const unit = (a) => {
  const r = abs(a);
  return r < 1e-16 ? C(1, 0) : C(a.x / r, a.y / r);
};
const isInf = (a) => !Number.isFinite(a.x) || !Number.isFinite(a.y);

function mt(z, a, b, c, d) {
  const den = add(mul(c, z), d);
  if (abs(den) < 1e-16) return C(inf, inf);
  return div(add(mul(a, z), b), den);
}
function mti(z, a, b, c, d) {
  return mt(z, C(-d.x, -d.y), b, c, C(-a.x, -a.y));
}
function dmt(z, a, b, c, d) {
  const den = add(mul(c, z), d);
  const det = sub(mul(a, d), mul(b, c));
  if (abs(den) < 1e-16) return C(inf, inf);
  return div(det, mul(den, den));
}
function dmti(z, a, b, c, d) {
  return dmt(z, C(-d.x, -d.y), b, c, C(-a.x, -a.y));
}
function mm(A, B) {
  const [a, b, c, d] = A;
  const [e, f, g, h] = B;
  return [add(mul(a, e), mul(b, g)), add(mul(a, f), mul(b, h)), add(mul(c, e), mul(d, g)), add(mul(c, f), mul(d, h))];
}

export function arcFromChord(P0, T0, P1) {
  const ch = sub(P1, P0);
  const Lch = abs(ch);
  if (Lch < 1e-12) return { s: 0, Δθ: 0 };
  const ph = unit(div(ch, T0));
  const α = arg(ph);
  if (Math.PI - Math.abs(α) < 1e-6) return { s: -Lch, Δθ: 0 };
  const s = Math.abs(ph.y) < 1e-16 ? Lch : Lch * (α / ph.y);
  return { s, Δθ: 2 * α };
}

function sqrtC(z, branch = 0) {
  const r = abs(z);
  const θ = arg(z) / 2 + branch * Math.PI;
  return fromPolar(Math.sqrt(r), θ);
}

function scorePair(a0, a1, hint) {
  if (hint) {
    const d0 = hint.d0 ?? 0;
    const d1 = hint.d1 ?? 0;
    const s0 = hint.s0 ?? 0;
    const s1 = hint.s1 ?? 0;
    return (a0.Δθ - d0) ** 2 + (a1.Δθ - d1) ** 2 + 0.04 * ((a0.s - s0) ** 2 + (a1.s - s1) ** 2);
  }
  return Math.abs(a0.Δθ) + Math.abs(a1.Δθ) + 0.02 * (Math.abs(a0.s) + Math.abs(a1.s));
}

function computeBiarcBranch(P0, T0, P1, T1, { p = null, P = null } = {}, branch = 0) {
  const m = [C(2), C(-(P0.x + P1.x), -(P0.y + P1.y)), C(0), sub(P1, P0)];
  const phl = unit(sqrtC(mul(T1, conj(T0)), branch));
  const ml = [add(phl, C(1)), sub(phl, C(1)), sub(phl, C(1)), add(phl, C(1))];
  const mn = mm(ml, m);
  const [a, b, c, d] = mn;
  const phj = mul(T0, dmt(P0, a, b, c, d));

  let p̂ = p == null ? 1 : p;
  if (P) {
    const pn = mt(P, a, b, c, d);
    if (pn.y > 0) {
      const w = div(add(pn, C(1)), add(C(-pn.x, -pn.y), C(1)));
      p̂ = w.x + (Math.abs(phj.y) < 1e-14 ? 0 : (w.y / phj.y) * phj.x);
    } else {
      const w = div(sub(pn, C(1)), add(pn, C(1)));
      const u = w.x + (Math.abs(phj.y) < 1e-14 ? 0 : (w.y / phj.y) * phj.x);
      p̂ = Math.abs(u) < 1e-14 ? inf : -1 / u;
    }
  }
  if (!Number.isFinite(p̂)) p̂ = 1e6;
  if (Math.abs(p̂) < 1e-4) p̂ = p̂ < 0 ? -1e-4 : 1e-4;
  if (Math.abs(p̂ + 1) < 1e-4) p̂ = p̂ < -1 ? -1.0001 : -0.9999;
  const xj = C((p̂ - 1) / (p̂ + 1));
  const Pm = mti(xj, a, b, c, d);
  let Tm = mul(conj(phj), dmti(xj, a, b, c, d));
  Tm = unit(Tm);
  let Tl = dmti(xj, a, b, c, d);
  Tl = unit(Tl);
  const Popp = abs(xj) < 1e-16 ? C(inf, inf) : mti(C(-1 / xj.x, 0), a, b, c, d);
  return { Pm, Tm, Tl, Popp, p: p̂, branch };
}

/** Distance from Q to the drawn arc (not the whole circle). */
function arcSegDist(x, y, T, a, Q) {
  const s = a.s, da = a.Δθ;
  const dx = Q.x - x, dy = Q.y - y;
  if (Math.abs(da) < 1e-12) {
    const d = s < 0 ? -1 : 1;
    const t = Math.max(0, Math.min(Math.abs(s), d * (dx * T.x + dy * T.y)));
    return Math.hypot(dx - d * t * T.x, dy - d * t * T.y);
  }
  const R = s / da;
  // center -> start vector
  const ux = R * T.y, uy = -R * T.x;
  const vx = dx + ux, vy = dy + uy;
  let ang = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (da < 0) ang = -ang;
  if (ang < 0) ang += τ;
  const eps = 1e-7;
  if (ang <= Math.abs(da) + eps || ang >= τ - eps) return Math.abs(Math.hypot(vx, vy) - Math.abs(R));
  const cd = Math.cos(da), sd = Math.sin(da);
  // center -> end vector
  const ex = ux * cd - uy * sd, ey = ux * sd + uy * cd;
  return Math.min(Math.hypot(dx, dy), Math.hypot(vx - ex, vy - ey));
}

function biarcPointDist(P0, T0, P1, c, P) {
  if (!c || isInf(c.Pm)) return Infinity;
  const a0 = arcFromChord(P0, T0, c.Pm), a1 = arcFromChord(c.Pm, c.Tm, P1);
  return Math.min(arcSegDist(P0.x, P0.y, T0, a0, P), arcSegDist(c.Pm.x, c.Pm.y, c.Tm, a1, P));
}

function looping(P0, T0, P1, c) {
  if (!c || isInf(c.Pm)) return true;
  const a0 = arcFromChord(P0, T0, c.Pm), a1 = arcFromChord(c.Pm, c.Tm, P1);
  return Math.abs(a0.Δθ) > Math.PI + 1e-9 || Math.abs(a1.Δθ) > Math.PI + 1e-9 || a0.s < -1e-9 || a1.s < -1e-9;
}

function throughP(P0, T0, P1, T1, opts, branch) {
  const base = computeBiarcBranch(P0, T0, P1, T1, opts, branch);
  if (!opts || !opts.P) return base;
  const P = opts.P;
  const tol = 1e-6 + 1e-7 * Math.hypot(P1.x - P0.x, P1.y - P0.y);
  const d0 = biarcPointDist(P0, T0, P1, base, P);
  const loop0 = looping(P0, T0, P1, base);
  if (d0 <= tol && !loop0) return base;
  // The forward solve puts P on the first circle. Solve the reversed problem for the second arc;
  // reversing the biarc replaces p by 1 / p.
  const rev = computeBiarcBranch(P1, C(-T1.x, -T1.y), P0, C(-T0.x, -T0.y), { P }, branch);
  if (!rev || !Number.isFinite(rev.p) || Math.abs(rev.p) < 1e-12) return base;
  const other = computeBiarcBranch(P0, T0, P1, T1, { p: 1 / rev.p }, branch);
  const d1 = biarcPointDist(P0, T0, P1, other, P);
  const loop1 = looping(P0, T0, P1, other);
  if (loop0 !== loop1) return loop0 ? other : base;
  return d1 < d0 ? other : base;
}

/**
 * One-parameter G1 family from (P0,T0) to (P1,T1).
 * sqrt(T1 conj(T0)) has two branches — one is the short pair, the other
 * the long-way-around pair. Both are tried; `hint` (previous s, Δθ)
 * picks continuity, otherwise the shorter total turn wins.
 */
export function computeBiarc(P0, T0, P1, T1, opts = {}) {
  const { hint = null } = opts;
  let best = null;
  let bestScore = Infinity;
  for (const br of [0, 1]) {
    let cand;
    try {
      cand = opts.P ? throughP(P0, T0, P1, T1, opts, br) : computeBiarcBranch(P0, T0, P1, T1, opts, br);
    } catch (_) {
      continue;
    }
    if (!cand || isInf(cand.Pm) || abs(cand.Tm) < 1e-12) continue;
    const a0 = arcFromChord(P0, T0, cand.Pm);
    const a1 = arcFromChord(cand.Pm, cand.Tm, P1);
    if (![a0.s, a0.Δθ, a1.s, a1.Δθ].every(Number.isFinite)) continue;
    let score = scorePair(a0, a1, hint);
    if (opts.P) {
      const miss = biarcPointDist(P0, T0, P1, cand, opts.P);
      if (miss > 1e-6 + 1e-7 * Math.hypot(P1.x - P0.x, P1.y - P0.y)) score += 1e6 + Math.min(miss, 1e6);
      if (looping(P0, T0, P1, cand)) score += 1e7;
    }
    if (score < bestScore) {
      best = { ...cand, a0, a1 };
      bestScore = score;
    }
  }
  return best || throughP(P0, T0, P1, T1, opts, 0);
}

export function xy(p) {
  return C(p[0], p[1]);
}
export function arr(z) {
  return [z.x, z.y];
}
export function Tθ(θ) {
  return fromPolar(1, θ);
}

export function pairIdx(j, n) {
  if (n < 2) return null;
  if (j === 0 || j === n) return [n - 1, 0];
  return [j - 1, j];
}

export function quadIdx(j, n) {
  if (n < 4) return null;
  const i = j === n ? 0 : ((j % n) + n) % n;
  const m = (k) => ((k % n) + n) % n;
  return [m(i - 2), m(i - 1), i, m(i + 1)];
}

function poseToCT(pose) {
  return { P: xy(pose.point), T: Tθ(pose.heading), θ: pose.heading };
}

function writePair(src, i0, i1, a0, a1) {
  const segs = src.turtlePath.map((s) => [s[0], s[1]]);
  segs[i0] = [round5(a0.s), round4(a0.Δθ / DEG)];
  segs[i1] = [round5(a1.s), round4(a1.Δθ / DEG)];
  const out = { ...src, turtlePath: segs };
  if (i1 === 0) {
    const pre = poseBefore(src, i0);
    const end = stepArc(pre.point, pre.heading, a0.s, a0.Δθ);
    out.startPoint = end.point.slice();
    out.startAngle = wrapPi(end.heading) / DEG;
  }
  return out;
}

/** Replace two arcs around joint j with a biarc. */
export function applyBiarc(outline, j, opts = {}) {
  const n = (outline.turtlePath || []).length;
  const idx = pairIdx(j, n);
  if (!idx) return outline;
  const [i0, i1] = idx;
  const A = poseToCT(poseBefore(outline, i0));
  const B = poseToCT(poseBefore(outline, i1 + 1));
  const segs = outline.turtlePath;
  const hint = {
    s0: Number(segs[i0][0]),
    d0: Number(segs[i0][1]) * DEG,
    s1: Number(segs[i1][0]),
    d1: Number(segs[i1][1]) * DEG,
  };
  const { Pm, Tm, p } = computeBiarc(A.P, A.T, B.P, B.T, { ...opts, hint });
  if (isInf(Pm) || abs(Tm) < 1e-12) return outline;
  const a0 = arcFromChord(A.P, A.T, Pm);
  const a1 = arcFromChord(Pm, Tm, B.P);
  const next = writePair(outline, i0, i1, a0, a1);
  next._biarc = { p, Pm: arr(Pm), Tm: arr(Tm), j, i0, i1 };
  return next;
}

/** Dual biarc around joint j. Keeps each pair's p. */
export function applyVertex(outline, j, P, θ, pL, pR) {
  const n = (outline.turtlePath || []).length;
  const q = quadIdx(j, n);
  if (!q) return outline;
  const [a, b, c, d] = q;
  const T = Tθ(θ);
  const Pm = xy(P);
  const A = poseToCT(poseBefore(outline, a));
  const endI = d + 1 > n ? n : d + 1;
  const B = poseToCT(poseBefore(outline, endI));
  const segs = outline.turtlePath;
  const hintL = {
    s0: Number(segs[a][0]),
    d0: Number(segs[a][1]) * DEG,
    s1: Number(segs[b][0]),
    d1: Number(segs[b][1]) * DEG,
  };
  const hintR = {
    s0: Number(segs[c][0]),
    d0: Number(segs[c][1]) * DEG,
    s1: Number(segs[d][0]),
    d1: Number(segs[d][1]) * DEG,
  };
  const left = computeBiarc(A.P, A.T, Pm, T, { p: pL ?? 1, hint: hintL });
  const right = computeBiarc(Pm, T, B.P, B.T, { p: pR ?? 1, hint: hintR });
  if (isInf(left.Pm) || isInf(right.Pm) || abs(left.Tm) < 1e-12 || abs(right.Tm) < 1e-12) {
    return outline;
  }
  const a0 = arcFromChord(A.P, A.T, left.Pm);
  const a1 = arcFromChord(left.Pm, left.Tm, Pm);
  const b0 = arcFromChord(Pm, T, right.Pm);
  const b1 = arcFromChord(right.Pm, right.Tm, B.P);
  let out = writePair(outline, a, b, a0, a1);
  out = writePair(out, c, d, b0, b1);
  // Only the seam pose is (P, θ). Arc 0 sitting in the quad is not the seam.
  if (j === 0 || j === n) {
    out.startPoint = P.slice();
    out.startAngle = θ / DEG;
  }
  out._biarc = { pL: left.p, pR: right.p, P, θ, j };
  return out;
}

export function spanLength(outline, idx) {
  const segs = outline.turtlePath || [];
  let s = 0;
  for (const i of idx || []) {
    if (segs[i]) s += Math.abs(Number(segs[i][0]));
  }
  return s;
}

/** p≈0 and p≈−1 are poles; same-circle recoveries often land there. */
export function saneP(p) {
  if (!Number.isFinite(p) || Math.abs(p) > 1e5) return 1;
  if (Math.abs(p) < 2e-3 || Math.abs(p + 1) < 2e-3) return 1;
  return p;
}

/** True when a rewrite collapsed, exploded, or flipped to the long way around. */
export function spanCollapsed(before, after, idx) {
  if (!after?.turtlePath) return true;
  const segs = after.turtlePath;
  const prev = before?.turtlePath || [];
  for (const i of idx || []) {
    const row = segs[i];
    if (!row || !Number.isFinite(row[0]) || !Number.isFinite(row[1])) return true;
    const d1 = Number(row[1]) * DEG;
    const d0 = prev[i] ? Number(prev[i][1]) * DEG : 0;
    if (Math.abs(d1) > Math.PI * 1.4 && Math.abs(d0) < Math.PI * 0.85) return true;
  }
  const L0 = spanLength(before, idx);
  const L1 = spanLength(after, idx);
  if (L0 > 1e-4 && L1 < L0 * 0.08) return true;
  if (L1 > Math.max(L0, 1) * 3.5) return true;
  return false;
}

/**
 * Move/Tan: keep each pair's p. Do not fall back to p=1 — that swap is
 * what made the junction flicker between two geometries mid-drag.
 * If keep-p is singular, return the incoming outline (caller rejects).
 */
export function applyVertexStable(outline, j, P, θ, pL, pR) {
  const n = (outline.turtlePath || []).length;
  const q = quadIdx(j, n);
  if (!q) return outline;
  const aKeep = saneP(Number.isFinite(pL) ? pL : 1);
  const bKeep = saneP(Number.isFinite(pR) ? pR : 1);
  const next = applyVertex(outline, j, P, θ, aKeep, bKeep);
  if (next === outline || spanCollapsed(outline, next, q)) return outline;
  if (next._biarc) {
    next._biarc.pL = aKeep;
    next._biarc.pR = bKeep;
  }
  return next;
}

export function cloneOutline(o = {}) {
  return {
    name: o.name || "Custom",
    startPoint: (o.startPoint || [0, 0]).slice(),
    startAngle: o.startAngle ?? 0,
    turtlePath: (o.turtlePath || []).map((s) => [Number(s[0]), Number(s[1])]),
  };
}

/** Lift 2 or 4 parent arcs into a linear snippet (wrap becomes in-order). */
export function extractSpan(outline, indices) {
  const n = (outline.turtlePath || []).length;
  if (!indices?.length || !n) return null;
  const start = poseBefore(outline, indices[0]);
  const last = indices[indices.length - 1];
  const end = poseBefore(outline, last + 1 > n ? n : last + 1);
  return {
    name: "span",
    startPoint: start.point.slice(),
    startAngle: start.heading / DEG,
    turtlePath: indices.map((i) => {
      const s = outline.turtlePath[i];
      return [Number(s[0]), Number(s[1])];
    }),
    indices: indices.slice(),
    endPoint: end.point.slice(),
    endAngle: end.heading / DEG,
  };
}

/** Write snippet arcs back. Parent start updates only if segment 0 is in the span. */
export function commitSpan(parent, snippet) {
  if (!snippet?.indices) return parent;
  const out = cloneOutline(parent);
  snippet.indices.forEach((pi, k) => {
    const row = snippet.turtlePath[k];
    if (row) out.turtlePath[pi] = [Number(row[0]), Number(row[1])];
  });
  const slot0 = snippet.indices.indexOf(0);
  if (slot0 === 0) {
    out.startPoint = snippet.startPoint.slice();
    out.startAngle = snippet.startAngle;
  } else if (slot0 > 0) {
    const pre = {
      startPoint: snippet.startPoint.slice(),
      startAngle: snippet.startAngle,
      turtlePath: snippet.turtlePath.slice(0, slot0),
    };
    const pose = poseBefore(pre, slot0);
    out.startPoint = pose.point.slice();
    out.startAngle = wrapPi(pose.heading) / DEG;
  }
  if (snippet._biarc) out._biarc = snippet._biarc;
  return out;
}

export function jointPose(outline, j) {
  const n = (outline.turtlePath || []).length;
  if (j <= 0 || j >= n) return poseBefore(outline, 0);
  return poseBefore(outline, j);
}

export function recoverP(outline, j, preferP = null) {
  const n = (outline.turtlePath || []).length;
  const idx = pairIdx(j, n);
  if (!idx) return Number.isFinite(preferP) ? preferP : 1;
  const [i0, i1] = idx;
  const A = poseToCT(poseBefore(outline, i0));
  const B = poseToCT(poseBefore(outline, i1 + 1));
  const Pm = xy(jointPose(outline, j === n ? 0 : j).point);
  const segs = outline.turtlePath;
  const hint = {
    s0: Number(segs[i0][0]),
    d0: Number(segs[i0][1]) * DEG,
    s1: Number(segs[i1][0]),
    d1: Number(segs[i1][1]) * DEG,
  };
  const cands = [];
  for (const br of [0, 1]) {
    let cand;
    try {
      cand = throughP(A.P, A.T, B.P, B.T, { P: Pm }, br);
    } catch (_) {
      continue;
    }
    if (!cand || !Number.isFinite(cand.p) || isInf(cand.Pm)) continue;
    const a0 = arcFromChord(A.P, A.T, cand.Pm);
    const a1 = arcFromChord(cand.Pm, cand.Tm, B.P);
    if (![a0.s, a0.Δθ, a1.s, a1.Δθ].every(Number.isFinite)) continue;
    cands.push({ p: cand.p, g: scorePair(a0, a1, hint) });
  }
  if (!cands.length) return Number.isFinite(preferP) ? saneP(preferP) : 1;
  const bestG = Math.min(...cands.map((c) => c.g));
  const viable = cands.filter((c) => c.g <= bestG + 0.35);
  const pref = Number.isFinite(preferP) ? preferP : null;
  viable.sort((a, b) => {
    if (pref != null) {
      const da = Math.abs(a.p - pref);
      const db = Math.abs(b.p - pref);
      if (da !== db) return da - db;
    }
    return a.g - b.g;
  });
  return saneP(viable[0].p);
}

export function pairPoses(outline, j) {
  const n = (outline.turtlePath || []).length;
  const idx = pairIdx(j, n);
  if (!idx) return null;
  const [i0, i1] = idx;
  return {
    i0,
    i1,
    A: poseToCT(poseBefore(outline, i0)),
    B: poseToCT(poseBefore(outline, i1 + 1)),
    J: poseToCT(jointPose(outline, j === n ? 0 : j)),
  };
}

export function locusCircle(outline, j) {
  const pr = pairPoses(outline, j);
  if (!pr) return null;
  const { Pm, Tl, Popp } = computeBiarc(pr.A.P, pr.A.T, pr.B.P, pr.B.T, { p: 1 });
  if (isInf(Popp)) return { c: null, r: inf, Pm, Popp, Tl, ...pr };
  const nrm = C(-Tl.y, Tl.x);
  const v = sub(Pm, Popp);
  const vn = v.x * nrm.x + v.y * nrm.y;
  if (Math.abs(vn) < 1e-12) return { c: null, r: inf, Pm, Popp, Tl, ...pr };
  const ρ = -(v.x * v.x + v.y * v.y) / (2 * vn);
  return { c: add(Pm, C(nrm.x * ρ, nrm.y * ρ)), r: Math.abs(ρ), Pm, Popp, Tl, ...pr };
}

export function projectToCircle(c, r, P) {
  const v = sub(P, c);
  const L = abs(v);
  if (L < 1e-12) return add(c, C(r, 0));
  return add(c, C((v.x / L) * r, (v.y / L) * r));
}

export function splitSeg(outline, i) {
  const segs = (outline.turtlePath || []).map((s) => [Number(s[0]), Number(s[1])]);
  if (i < 0 || i >= segs.length) return outline;
  const [s, Δ] = segs[i];
  segs.splice(i, 1, [s / 2, Δ / 2], [s / 2, Δ / 2]);
  return { ...outline, turtlePath: segs };
}

function round5(v) {
  return Math.round(v * 1e5) / 1e5;
}
function round4(v) {
  return Math.round(v * 1e4) / 1e4;
}

/**
 * v118c: allocation-free biarc for the hot path (ProfiledSpokeMesh rims, ProfiledHelix segments).
 * Same floating-point operations in the same order as computeBiarc(P0, T0, P1, T1, { p }) with no
 * hint and no P, but every complex value lives in local numbers instead of { x, y } objects, and
 * the two arc results are written into the caller's local `out` = { ok, s0, d0, s1, d1 }.
 * out.ok is true exactly when computeBiarc(...) returns an object with a0 and a1 (i.e. a best
 * candidate was found); otherwise the caller takes the same chord fallback as before.
 */
export function biarcArcsInto(P0, T0, P1, T1, p, out) {
  let bestScore = Infinity;
  let found = false;
  let bs0 = 0, bd0 = 0, bs1 = 0, bd1 = 0;
  for (let br = 0; br < 2; br++) {
    // computeBiarcBranch, P == null
    // m = [C(2), C(-(P0.x + P1.x), -(P0.y + P1.y)), C(0), sub(P1, P0)]
    const m0x = 2, m0y = 0;
    const m1x = -(P0.x + P1.x), m1y = -(P0.y + P1.y);
    const m2x = 0, m2y = 0;
    const m3x = P1.x - P0.x, m3y = P1.y - P0.y;
    // phl = unit(sqrtC(mul(T1, conj(T0)), br))
    const cjx = T0.x, cjy = -T0.y;
    const mux = T1.x * cjx - T1.y * cjy, muy = T1.x * cjy + T1.y * cjx;
    const sr = Math.hypot(mux, muy);
    const sth = Math.atan2(muy, mux) / 2 + br * Math.PI;
    const sqx = Math.sqrt(sr) * Math.cos(sth), sqy = Math.sqrt(sr) * Math.sin(sth);
    const ur = Math.hypot(sqx, sqy);
    let phlx, phly;
    if (ur < 1e-16) { phlx = 1; phly = 0; } else { phlx = sqx / ur; phly = sqy / ur; }
    // ml = [add(phl, C(1)), sub(phl, C(1)), sub(phl, C(1)), add(phl, C(1))]
    const l0x = phlx + 1, l0y = phly + 0;
    const l1x = phlx - 1, l1y = phly - 0;
    const l2x = phlx - 1, l2y = phly - 0;
    const l3x = phlx + 1, l3y = phly + 0;
    // mn = mm(ml, m): [add(mul(a,e),mul(b,g)), add(mul(a,f),mul(b,h)), add(mul(c,e),mul(d,g)), add(mul(c,f),mul(d,h))]
    const ax = (l0x * m0x - l0y * m0y) + (l1x * m2x - l1y * m2y), ay = (l0x * m0y + l0y * m0x) + (l1x * m2y + l1y * m2x);
    const bx = (l0x * m1x - l0y * m1y) + (l1x * m3x - l1y * m3y), by = (l0x * m1y + l0y * m1x) + (l1x * m3y + l1y * m3x);
    const cx = (l2x * m0x - l2y * m0y) + (l3x * m2x - l3y * m2y), cy = (l2x * m0y + l2y * m0x) + (l3x * m2y + l3y * m2x);
    const dx = (l2x * m1x - l2y * m1y) + (l3x * m3x - l3y * m3y), dy = (l2x * m1y + l2y * m1x) + (l3x * m3y + l3y * m3x);
    // phj = mul(T0, dmt(P0, a, b, c, d))
    let dmx, dmy;
    {
      const zx = P0.x, zy = P0.y;
      const dnx = (cx * zx - cy * zy) + dx, dny = (cx * zy + cy * zx) + dy;
      const dtx = (ax * dx - ay * dy) - (bx * cx - by * cy), dty = (ax * dy + ay * dx) - (bx * cy + by * cx);
      if (Math.hypot(dnx, dny) < 1e-16) { dmx = inf; dmy = inf; }
      else {
        const qx = dnx * dnx - dny * dny, qy = dnx * dny + dny * dnx;
        const dd = qx * qx + qy * qy;
        dmx = (dtx * qx + dty * qy) / dd; dmy = (dty * qx - dtx * qy) / dd;
      }
    }
    const phjx = T0.x * dmx - T0.y * dmy, phjy = T0.x * dmy + T0.y * dmx;

    let p̂ = p == null ? 1 : p;
    if (!Number.isFinite(p̂)) p̂ = 1e6;
    if (Math.abs(p̂) < 1e-4) p̂ = p̂ < 0 ? -1e-4 : 1e-4;
    if (Math.abs(p̂ + 1) < 1e-4) p̂ = p̂ < -1 ? -1.0001 : -0.9999;
    // xj = C((p̂ - 1) / (p̂ + 1))
    const xjx = (p̂ - 1) / (p̂ + 1), xjy = 0;
    // Pm = mti(xj, a, b, c, d) = mt(xj, C(-d.x,-d.y), b, c, C(-a.x,-a.y))
    let Pmx, Pmy;
    {
      const iax = -dx, iay = -dy, idx = -ax, idy = -ay;
      const dnx = (cx * xjx - cy * xjy) + idx, dny = (cx * xjy + cy * xjx) + idy;
      if (Math.hypot(dnx, dny) < 1e-16) { Pmx = inf; Pmy = inf; }
      else {
        const nx = (iax * xjx - iay * xjy) + bx, ny = (iax * xjy + iay * xjx) + by;
        const dd = dnx * dnx + dny * dny;
        Pmx = (nx * dnx + ny * dny) / dd; Pmy = (ny * dnx - nx * dny) / dd;
      }
    }
    // Tm = unit(mul(conj(phj), dmti(xj, a, b, c, d)))
    let ddx, ddy;
    {
      const iax = -dx, iay = -dy, idx = -ax, idy = -ay;
      const dnx = (cx * xjx - cy * xjy) + idx, dny = (cx * xjy + cy * xjx) + idy;
      const dtx = (iax * idx - iay * idy) - (bx * cx - by * cy), dty = (iax * idy + iay * idx) - (bx * cy + by * cx);
      if (Math.hypot(dnx, dny) < 1e-16) { ddx = inf; ddy = inf; }
      else {
        const qx = dnx * dnx - dny * dny, qy = dnx * dny + dny * dnx;
        const dd = qx * qx + qy * qy;
        ddx = (dtx * qx + dty * qy) / dd; ddy = (dty * qx - dtx * qy) / dd;
      }
    }
    const cpx = phjx, cpy = -phjy;
    const tmx0 = cpx * ddx - cpy * ddy, tmy0 = cpx * ddy + cpy * ddx;
    const tr = Math.hypot(tmx0, tmy0);
    let Tmx, Tmy;
    if (tr < 1e-16) { Tmx = 1; Tmy = 0; } else { Tmx = tmx0 / tr; Tmy = tmy0 / tr; }

    // if (!cand || isInf(cand.Pm) || abs(cand.Tm) < 1e-12) continue;
    if (!Number.isFinite(Pmx) || !Number.isFinite(Pmy)) continue;
    if (Math.hypot(Tmx, Tmy) < 1e-12) continue;

    // a0 = arcFromChord(P0, T0, Pm)
    let a0s, a0d;
    {
      const chx = Pmx - P0.x, chy = Pmy - P0.y;
      const Lch = Math.hypot(chx, chy);
      if (Lch < 1e-12) { a0s = 0; a0d = 0; }
      else {
        const dd = T0.x * T0.x + T0.y * T0.y;
        const dvx = (chx * T0.x + chy * T0.y) / dd, dvy = (chy * T0.x - chx * T0.y) / dd;
        const rr = Math.hypot(dvx, dvy);
        let phx, phy;
        if (rr < 1e-16) { phx = 1; phy = 0; } else { phx = dvx / rr; phy = dvy / rr; }
        const α = Math.atan2(phy, phx);
        if (Math.PI - Math.abs(α) < 1e-6) { a0s = -Lch; a0d = 0; }
        else { a0s = Math.abs(phy) < 1e-16 ? Lch : Lch * (α / phy); a0d = 2 * α; }
      }
    }
    // a1 = arcFromChord(Pm, Tm, P1)
    let a1s, a1d;
    {
      const chx = P1.x - Pmx, chy = P1.y - Pmy;
      const Lch = Math.hypot(chx, chy);
      if (Lch < 1e-12) { a1s = 0; a1d = 0; }
      else {
        const dd = Tmx * Tmx + Tmy * Tmy;
        const dvx = (chx * Tmx + chy * Tmy) / dd, dvy = (chy * Tmx - chx * Tmy) / dd;
        const rr = Math.hypot(dvx, dvy);
        let phx, phy;
        if (rr < 1e-16) { phx = 1; phy = 0; } else { phx = dvx / rr; phy = dvy / rr; }
        const α = Math.atan2(phy, phx);
        if (Math.PI - Math.abs(α) < 1e-6) { a1s = -Lch; a1d = 0; }
        else { a1s = Math.abs(phy) < 1e-16 ? Lch : Lch * (α / phy); a1d = 2 * α; }
      }
    }
    if (!(Number.isFinite(a0s) && Number.isFinite(a0d) && Number.isFinite(a1s) && Number.isFinite(a1d))) continue;
    const score = Math.abs(a0d) + Math.abs(a1d) + 0.02 * (Math.abs(a0s) + Math.abs(a1s));
    if (score < bestScore) {
      bs0 = a0s; bd0 = a0d; bs1 = a1s; bd1 = a1d;
      bestScore = score;
      found = true;
    }
  }
  out.ok = found;
  out.s0 = bs0; out.d0 = bd0; out.s1 = bs1; out.d1 = bd1;
  return out;
}
/** p of the biarc whose first circle passes through (px, py); scalar, for the hot path. */
function firstCircleP(x0, y0, t0x, t0y, x1, y1, t1x, t1y, px, py, br) {
  const m1x = -(x0 + x1), m1y = -(y0 + y1), m3x = x1 - x0, m3y = y1 - y0;
  const hx = t1x * t0x + t1y * t0y, hy = t1y * t0x - t1x * t0y;
  const sr = Math.hypot(hx, hy), sh = Math.atan2(hy, hx) / 2 + br * Math.PI;
  let lx = Math.sqrt(sr) * Math.cos(sh), ly = Math.sqrt(sr) * Math.sin(sh);
  const lr = Math.hypot(lx, ly);
  if (lr < 1e-16) { lx = 1; ly = 0; } else { lx /= lr; ly /= lr; }
  // p-branch matrix coefficients, as in biarcArcsInto
  const ax = 2 * (lx + 1), ay = 2 * ly;
  const cx = 2 * (lx - 1), cy = 2 * ly;
  const lmx = lx - 1, lpx = lx + 1;
  const bx = lpx * m1x - ly * m1y + lmx * m3x - ly * m3y;
  const by = lpx * m1y + ly * m1x + lmx * m3y + ly * m3x;
  const dx = lmx * m1x - ly * m1y + lpx * m3x - ly * m3y;
  const dy = lmx * m1y + ly * m1x + lpx * m3y + ly * m3x;

  const nx = ax * px - ay * py + bx, ny = ax * py + ay * px + by;
  const ex = cx * px - cy * py + dx, ey = cx * py + cy * px + dy;
  if (Math.hypot(ex, ey) < 1e-16) return NaN;
  const ee = ex * ex + ey * ey;
  const qx = (nx * ex + ny * ey) / ee, qy = (ny * ex - nx * ey) / ee;

  const sx = cx * x0 - cy * y0 + dx, sy = cx * y0 + cy * x0 + dy;
  if (Math.hypot(sx, sy) < 1e-16) return NaN;
  const ss = sx * sx + sy * sy;
  const qx2 = sx * sx - sy * sy, qy2 = 2 * sx * sy;
  const detx = ax * dx - ay * dy - (bx * cx - by * cy);
  const dety = ax * dy + ay * dx - (bx * cy + by * cx);
  const wx = (detx * qx2 + dety * qy2) / (ss * ss);
  const wy = (dety * qx2 - detx * qy2) / (ss * ss);
  const jx = t0x * wx - t0y * wy, jy = t0x * wy + t0y * wx;

  let p;
  if (qy > 0) {
    const den = (1 - qx) * (1 - qx) + qy * qy;
    const ux = ((1 + qx) * (1 - qx) - qy * qy) / den;
    const uy = (qy * (1 - qx) + (1 + qx) * qy) / den;
    p = ux + (Math.abs(jy) < 1e-14 ? 0 : (uy / jy) * jx);
  } else {
    const den = (qx + 1) * (qx + 1) + qy * qy;
    const ux = ((qx - 1) * (qx + 1) + qy * qy) / den;
    const uy = (qy * (qx + 1) - (qx - 1) * qy) / den;
    const u = ux + (Math.abs(jy) < 1e-14 ? 0 : (uy / jy) * jx);
    p = Math.abs(u) < 1e-14 ? Infinity : -1 / u;
  }
  return p;
}

function segmentDist(x, y, th, s, da, qx, qy) {
  const ct = Math.cos(th), st = Math.sin(th);
  const dx = qx - x, dy = qy - y;
  if (Math.abs(da) < 1e-12) {
    const d = s < 0 ? -1 : 1;
    const t = Math.max(0, Math.min(Math.abs(s), d * (dx * ct + dy * st)));
    return Math.hypot(dx - d * t * ct, dy - d * t * st);
  }
  const R = s / da, ux = R * st, uy = -R * ct;
  const vx = dx + ux, vy = dy + uy;
  let ang = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (da < 0) ang = -ang;
  if (ang < 0) ang += τ;
  if (ang <= Math.abs(da) + 1e-7 || ang >= τ - 1e-7) return Math.abs(Math.hypot(vx, vy) - Math.abs(R));
  const ex = x + R * (Math.sin(th + da) - st), ey = y - R * (Math.cos(th + da) - ct);
  return Math.min(Math.hypot(dx, dy), Math.hypot(qx - ex, qy - ey));
}

/** v118n: low-allocation biarc through P. scratch and out are caller-owned { ok, s0, d0, s1, d1 }. */
export function biarcThroughInto(P0, T0, P1, T1, P, fallbackP, out, scratch) {
  let best = Infinity, bestScore = Infinity, found = false;
  const tol = 1e-6 + 1e-7 * Math.hypot(P1.x - P0.x, P1.y - P0.y);
  const th0 = Math.atan2(T0.y, T0.x);
  out.ok = false;
  for (let k = 0; k < 4; k++) {
    const br = k >> 1;
    let p;
    if ((k & 1) === 0) p = firstCircleP(P0.x, P0.y, T0.x, T0.y, P1.x, P1.y, T1.x, T1.y, P.x, P.y, br);
    else {
      const q = firstCircleP(P1.x, P1.y, -T1.x, -T1.y, P0.x, P0.y, -T0.x, -T0.y, P.x, P.y, br);
      p = Number.isFinite(q) && Math.abs(q) > 1e-12 ? 1 / q : NaN;
    }
    if (!Number.isFinite(p)) continue;
    biarcArcsInto(P0, T0, P1, T1, p, scratch);
    if (!scratch.ok) continue;
    const s = scratch.s0, da = scratch.d0;
    const mx = P0.x + (Math.abs(da) < 1e-12 ? s * Math.cos(th0) : s / da * (Math.sin(th0 + da) - Math.sin(th0)));
    const my = P0.y + (Math.abs(da) < 1e-12 ? s * Math.sin(th0) : s / da * (Math.cos(th0) - Math.cos(th0 + da)));
    const miss = Math.min(segmentDist(P0.x, P0.y, th0, s, da, P.x, P.y),
      segmentDist(mx, my, th0 + da, scratch.s1, scratch.d1, P.x, P.y));
    const score = Math.abs(scratch.d0) + Math.abs(scratch.d1) + 0.02 * (Math.abs(scratch.s0) + Math.abs(scratch.s1));
    const okSeg = Math.abs(scratch.d0) <= Math.PI && Math.abs(scratch.d1) <= Math.PI;
    const loop = !okSeg || scratch.s0 < -1e-9 || scratch.s1 < -1e-9;
    const bestLoop = found && (Math.abs(out.d0) > Math.PI || Math.abs(out.d1) > Math.PI || out.s0 < -1e-9 || out.s1 < -1e-9);
    const better = !found || (loop !== bestLoop ? !loop :
      miss <= tol ? (best > tol || score < bestScore) : (best > tol && miss < best));
    if (better) {
      out.ok = true; out.s0 = scratch.s0; out.d0 = scratch.d0; out.s1 = scratch.s1; out.d1 = scratch.d1;
      best = miss; bestScore = score; found = true;
    }
    // A valid forward solution on the short branch is sufficient.
    if (k === 0 && miss <= tol && !loop) break;
  }
  if (!found) return biarcArcsInto(P0, T0, P1, T1, fallbackP, out);
  return out;
}
