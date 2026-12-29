/**
 * PathWeight — cumulative integral of a non-negative piecewise-linear weight w(s) along a path.
 *
 *   W(s) = ∫₀ˢ w(u) du          weightAt(s)
 *   s(W) = inverse of W(s)      sAt(W)
 *
 * Two uses share this primitive:
 *   - variable spoke spacing: w = 1 / stretch on each outline arc (hingebot mesh_transformer,
 *     cumsum(l / s) + interp). Larger stretch → smaller weight → wider spoke spacing.
 *     The outline position at mesh phase u is phaseAt(u) = sAt(u · totalWeight).
 *   - extruded volume: w = bead cross-section width · hl, so W(s) is the plastic volume (mm³)
 *     up to s, and sAt(V) is where the cumulative volume reaches V.
 *
 * N segments between breakpoints s[0..N] (s[0] = 0 ≤ s[i] ≤ s[i+1], s[N] = L). Segment i has
 * start weight w0[i] and end weight w1[i], so weights may jump between segments and zero-length
 * segments (hinges such as hingebot's (0, -90°)) are allowed. On a segment
 *   W = W[i] + w0·t + (w1 − w0)·t² / (2·ds),  t = s − s[i],
 * which is inverted in closed form with the numerically stable (citardauq) root.
 *
 * Storage is four Float64Arrays; queries and cursor steps allocate nothing.
 *
 * Quadratic segments (M5): when bead width and hl both ramp along one arc, the bead area
 * w(u) = width(u)·hl(u) is quadratic in u = (s − s[i]) / ds. Such a segment also carries a
 * quadratic term q[i]:
 *   w(u) = w0 + (w1 − w0)·u + q·u·(1 − u),   q = −flow·dw·dhl,
 *   ∫₀ᵘ w = w0·u + (w1 − w0)·u²/2 + q·(u²/2 − u³/3),   segment total ds·((w0 + w1)/2 + q/6).
 * q is allocated only when some segment needs it (null otherwise: linear behaviour unchanged).
 */

const EPS_FLAT = 1e-12;

/**
 * Growable Float64Array with doubling capacity (M6). XS grows large plain arrays very slowly
 * (the first ~750k-element growth in a host xst64 process took minutes), while doubling typed
 * buffers stay linear. Per-call instance; nothing module-level is mutated.
 */
class F64Buf {
  constructor(cap) {
    this.a = new Float64Array(cap);
    this.n = 0;
  }
  push(v) {
    let a = this.a;
    const n = this.n;
    if (n === a.length) {
      const b = new Float64Array(a.length * 2);
      b.set(a);
      this.a = a = b;
    }
    a[n] = v;
    this.n = n + 1;
  }
  /** Exact-length copy. */
  trim() {
    return this.a.slice(0, this.n);
  }
}

export class PathWeight {
  /**
   * @param {ArrayLike<number>} s   breakpoints s[0..N], non-decreasing, s[0] = 0
   * @param {ArrayLike<number>} w0  segment start weights, length N
   * @param {ArrayLike<number>} w1  segment end weights, length N
   * @param {ArrayLike<number>} [q] optional quadratic terms q[i] (see header); omitted → linear
   */
  constructor(s, w0, w1, q = null) {
    const n = w0 instanceof F64Buf ? w0.n : w0.length;
    this.n = n;
    this.s = copyF64(s);
    this.w0 = copyF64(w0);
    this.w1 = copyF64(w1);
    const W = new Float64Array(n + 1);
    let Q = null;
    if (q != null) {
      for (let i = 0; i < n; i++) if (q[i]) { Q = Float64Array.from(q); break; }
    }
    this.q = Q;
    for (let i = 0; i < n; i++) {
      const a = this.w0[i] > 0 ? this.w0[i] : 0, b = this.w1[i] > 0 ? this.w1[i] : 0;
      this.w0[i] = a; this.w1[i] = b;
      const ds = this.s[i + 1] - this.s[i];
      W[i + 1] = Q ? W[i] + (0.5 * (a + b) + (Q[i] || 0) / 6) * ds : W[i] + 0.5 * (a + b) * ds;
    }
    this.W = W;
    this.length = n > 0 ? this.s[n] : 0;
    this.totalWeight = W[n];
  }

  /** Largest j in [0, hi] with a[j] <= x (a non-decreasing); 0 if none. */
  static _upper(a, hi, x) {
    let lo = 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (a[mid] <= x) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** W on segment i at distance t from its start (0 ≤ t ≤ ds). */
  _segW(i, t) {
    const ds = this.s[i + 1] - this.s[i];
    if (!(ds > 0)) return this.W[i];
    const a = this.w0[i];
    const Q = this.q;
    if (Q !== null) {
      const q = Q[i];
      if (q) {
        const u = t / ds;
        return this.W[i] + ds * (a * u + 0.5 * (this.w1[i] - a) * u * u + q * (0.5 * u * u - (u * u * u) / 3));
      }
    }
    return this.W[i] + t * (a + 0.5 * (this.w1[i] - a) * (t / ds));
  }

  /**
   * Fraction u in [0, 1] of quadratic segment i where its cumulative weight reaches dW.
   * Safeguarded Newton (bisection bracket) on the monotone cubic; no allocation.
   */
  _quadU(i, dW, ds) {
    const a = this.w0[i], b = this.w1[i], q = this.q[i];
    const target = dW / ds;
    const total = 0.5 * (a + b) + q / 6;
    let lo = 0, hi = 1;
    let u = total > 0 ? target / total : 0.5;
    if (!(u > 0)) u = 0; else if (u > 1) u = 1;
    for (let it = 0; it < 60; it++) {
      const g = a * u + 0.5 * (b - a) * u * u + q * (0.5 * u * u - (u * u * u) / 3);
      const err = g - target;
      if (err > 0) hi = u; else lo = u;
      if (Math.abs(err) <= 1e-15 * (1 + Math.abs(target)) || hi - lo <= 1e-16) break;
      const wp = a + (b - a) * u + q * u * (1 - u);
      let un = wp > 1e-300 ? u - err / wp : 0.5 * (lo + hi);
      if (!(un > lo && un < hi)) un = 0.5 * (lo + hi);
      u = un;
    }
    return u;
  }

  /** s on segment i where the segment's cumulative weight reaches dW (dW ≤ 0 → segment start). */
  _segS(i, dW) {
    const s0 = this.s[i], ds = this.s[i + 1] - s0;
    if (!(dW > 0) || !(ds > 0)) return s0;
    const a = this.w0[i], b = this.w1[i], dw = b - a;
    if (dW >= this.W[i + 1] - this.W[i]) return s0 + ds;
    if (this.q !== null && this.q[i]) return s0 + ds * this._quadU(i, dW, ds);
    if (a === b || Math.abs(dw) <= EPS_FLAT * (a > b ? a : b)) {
      const w = 0.5 * (a + b);
      return w > 0 ? s0 + dW / w : s0;
    }
    // dW = a·t + dw·t²/(2·ds)  →  t = 2·dW / (a + √(a² + 2·dw·dW/ds)); → dW/a as dw → 0
    const disc = a * a + (2 * dw * dW) / ds;
    const den = a + Math.sqrt(disc > 0 ? disc : 0);
    const t = den > 0 ? (2 * dW) / den : 0;
    return s0 + (t < ds ? t : ds);
  }

  /** Segment holding position s (0 ≤ s ≤ L): the last segment that starts at or before s. */
  _segAtS(s) {
    const i = PathWeight._upper(this.s, this.n, s);
    return i >= this.n ? this.n - 1 : i;
  }

  /** Segment holding cumulative weight q (0 < q < total): W[i] < q ≤ W[i+1], so a zero-weight
   *  flat maps to the point where q was first reached (its left end). */
  _segAtW(q) {
    let i = PathWeight._upper(this.W, this.n, q);
    if (i >= this.n) return this.n - 1;
    if (this.W[i] === q) { // plateau value: first index where it was reached
      while (i > 0 && this.W[i - 1] === q) i--;
      if (i > 0) i--;
    }
    return i;
  }

  /**
   * Cumulative weight W(s) = ∫₀ˢ w.
   * periodic: s wraps over [0, L), weightAt(k·L + r) = k·totalWeight + weightAt(r).
   * Otherwise s is clamped to [0, L].
   */
  weightAt(s, periodic = false) {
    const L = this.length;
    if (!(L > 0) || this.n === 0) return 0;
    let k = 0;
    if (periodic) {
      k = Math.floor(s / L);
      s -= k * L;
      if (s >= L) { s -= L; k++; } else if (s < 0) { s += L; k--; }
    } else if (!(s > 0)) return 0;
    else if (s >= L) return this.totalWeight;
    const i = this._segAtS(s);
    const w = this._segW(i, s - this.s[i]);
    return k !== 0 ? k * this.totalWeight + w : w;
  }

  /** Total extruded volume (mm³) when this PathWeight came from fromBlockVolume. */
  get totalVolume() {
    return this.totalWeight;
  }

  /** Cumulative extruded volume (mm³) up to path position s (alias of weightAt). */
  volumeAt(s, periodic = false) {
    return this.weightAt(s, periodic);
  }

  /**
   * Inverse s(W): the smallest s with W(s) ≥ W (zero-weight flats map to their left end).
   * periodic: W wraps over [0, totalWeight), sAt(k·Wt + r) = k·L + sAt(r).
   * Otherwise W is clamped to [0, totalWeight].
   */
  sAt(q, periodic = false) {
    const T = this.totalWeight;
    if (!(T > 0) || this.n === 0) return 0;
    let k = 0;
    if (periodic) {
      k = Math.floor(q / T);
      q -= k * T;
      if (q >= T) { q -= T; k++; } else if (q < 0) { q += T; k--; }
    } else if (!(q > 0)) return 0;
    else if (q >= T) return this.length;
    const i = this._segAtW(q);
    const s = this._segS(i, q - this.W[i]);
    return k !== 0 ? k * this.length + s : s;
  }

  /**
   * Stateful walker for monotonic (mostly forward) queries, O(1) amortized, no allocation per query.
   * cursor(periodic) sets the default periodic flag of its queries (default true).
   */
  cursor(periodic = true) {
    return new PathCursor(this, periodic);
  }

  /**
   * Hingebot mesh_transformer map: outline arc length (mm) at mesh phase u.
   * Python: interp(u, stretched_norm, unstretched_norm) · L, with stretched = cumsum(l / stretch).
   */
  phaseAt(u, periodic = false) {
    return this.sAt(u * this.totalWeight, periodic);
  }

  /**
   * Constant weight per segment, or a [w0, w1] pair per segment (linear ramp).
   * Negative lengths count by magnitude; missing weights are 1.
   * @param {ArrayLike<number>} lengths
   * @param {ArrayLike<number|ArrayLike<number>>} [weights]
   */
  static fromSegments(lengths, weights) {
    const n = lengths.length;
    const s = new Float64Array(n + 1), w0 = new Float64Array(n), w1 = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const len = Number(lengths[i]) || 0;
      s[i + 1] = s[i] + Math.abs(len);
      const w = weights ? weights[i] : 1;
      if (w != null && typeof w === "object") { w0[i] = Number(w[0]); w1[i] = Number(w[1]); }
      else w0[i] = w1[i] = w == null ? 1 : Number(w);
    }
    return new PathWeight(s, w0, w1);
  }

  /**
   * Stretch map of a block's arcs (rows [s, Δθ, extra] from block.arcs(ctx)):
   * weight = 1 / stretchFactors[i] (missing or ≤ 0 → 1), like hingebot's cumsum(l / s).
   * Zero-length arcs (hinges) are kept so the indices stay aligned with stretchFactors.
   * Stores the whole mesh. On ESP32 use streamStretchChunks() for bounded-size PathWeight
   * chunks, or streamBlockVolume() / volumeByZ() when only cumulative extruded volume is needed.
   */
  static fromStretch(block, stretchFactors, ctx = {}) {
    const s = new F64Buf(256), w0 = new F64Buf(256), w1 = new F64Buf(256);
    s.push(0);
    let i = 0, pos = 0;
    for (const arc of block.arcs(ctx)) {
      const f = stretchFactors && stretchFactors[i] != null ? Number(stretchFactors[i]) : 1;
      const w = f > 0 ? 1 / f : 1;
      pos += Math.abs(arc[0]);
      s.push(pos);
      w0.push(w); w1.push(w);
      i++;
    }
    return new PathWeight(s, w0, w1);
  }

  /**
   * Extruded-volume map of a block. Segment weights are the bead cross-section area at the arc
   * start and end: width(t) = extra.width + (t − ½)·extra.dw, hl(t) = extra.hl + (t − ½)·extra.dhl
   * (mid values plus change over the arc, as in gcode.js). Missing values fall back to
   * opts.width (0.45) and opts.hl (0.2). Travels (extra.width === 0) have weight 0.
   * opts.widthFn(s, arc, t) / opts.hlFn(s, arc, t) override (t = 0 at the arc start, 1 at its end).
   * opts.flow scales the volume (default 1).
   * Exact also when dw and dhl are both non-zero: width·hl is then quadratic and the segment
 * carries the quadratic term q = −flow·dw·dhl (unless an endpoint width or hl is negative, or
 * widthFn/hlFn override the ends, in which case the chord between the end areas is used).
 * opts.chord = true restores the M1 chord approximation for dual ramps.
 * Defaults follow gcodeStats: opts.width (printer width 0.45) and opts.hl (0.2); a missing
 * extra.hl falls back to opts.hl. Pass the printer's width/hl/flow to match gcodeStats exactly.
 * Stores the whole mesh. On ESP32 use streamBlockVolume() for per-arc cumulative volume,
 * volumeByZ() for per-layer volume, or streamVolumeChunks() for bounded-size PathWeight chunks.
 */
  static fromBlockVolume(block, opts = {}, ctx = {}) {
    const s = new F64Buf(1024), w0 = new F64Buf(1024), w1 = new F64Buf(1024);
    s.push(0);
    let qq = null;
    const areas = new VolumeAreas(opts);
    const wFn = areas.wFn, hFn = areas.hFn;
    let pos = 0, i = 0;
    for (const arc of block.arcs(ctx)) {
      const len = Math.abs(arc[0]);
      const ex = arc[2];
      let a = 0, b = 0, qi = 0;
      if (wFn || hFn || !(ex && ex.width === 0)) {
        qi = areas.eval(arc, ex, len, pos);
        a = areas.a; b = areas.b;
        if (qi !== 0) {
          if (qq === null) qq = new F64Buf(1024);
          while (qq.n < i) qq.push(0);
          qq.push(qi);
        }
      }
      pos += len;
      s.push(pos);
      w0.push(a); w1.push(b);
      i++;
    }
    return new PathWeight(s, w0, w1, qq ? qq.a.subarray(0, qq.n) : null);
  }
}

/** Walker returned by PathWeight.cursor(). */
class PathCursor {
  constructor(pw, periodic) {
    this.pw = pw;
    this.periodic = !!periodic;
    this.reset();
  }

  reset() {
    this.iw = 0; // segment for weightAt (by s)
    this.iq = 0; // segment for sAt (by W)
    this.kw = 0;
    this.kq = 0;
    return this;
  }

  weightAt(s, periodic = this.periodic) {
    const p = this.pw, L = p.length, n = p.n;
    if (!(L > 0) || n === 0) return 0;
    let k = 0;
    if (periodic) {
      k = Math.floor(s / L);
      s -= k * L;
      if (s >= L) { s -= L; k++; } else if (s < 0) { s += L; k--; }
    } else if (!(s > 0)) return 0;
    else if (s >= L) return p.totalWeight;
    const S = p.s;
    let i = periodic && k !== this.kw ? 0 : this.iw;
    this.kw = k;
    if (i > n - 1) i = n - 1;
    if (S[i] > s) { while (i > 0 && S[i] > s) i--; }
    else while (i < n - 1 && S[i + 1] <= s) i++;
    this.iw = i;
    const w = p._segW(i, s - S[i]);
    return k !== 0 ? k * p.totalWeight + w : w;
  }

  sAt(q, periodic = this.periodic) {
    const p = this.pw, T = p.totalWeight, n = p.n;
    if (!(T > 0) || n === 0) return 0;
    let k = 0;
    if (periodic) {
      k = Math.floor(q / T);
      q -= k * T;
      if (q >= T) { q -= T; k++; } else if (q < 0) { q += T; k--; }
    } else if (!(q > 0)) return 0;
    else if (q >= T) return p.length;
    const W = p.W;
    let i = periodic && k !== this.kq ? 0 : this.iq;
    this.kq = k;
    if (i > n - 1) i = n - 1;
    while (i > 0 && W[i] >= q) i--;
    while (i < n - 1 && W[i + 1] < q) i++;
    if (i < n - 1 && W[i + 1] === q) {
      // plateau value first reached at the end of segment i: stay, unless i is itself flat at q
      while (i > 0 && W[i] === q) i--;
    }
    this.iq = i;
    const s = p._segS(i, q - W[i]);
    return k !== 0 ? k * p.length + s : s;
  }
}

export const fromSegments = (lengths, weights) => PathWeight.fromSegments(lengths, weights);
export const fromStretch = (block, stretchFactors, ctx) => PathWeight.fromStretch(block, stretchFactors, ctx);
export const fromBlockVolume = (block, opts, ctx) => PathWeight.fromBlockVolume(block, opts, ctx);

/**
 * PathWeight chunks for ESP32 / heap-limited use. Yields one reused record per chunk:
 *   { index, firstArc, s0, s1, v0, v1, weight }
 * weight is an independent PathWeight of at most chunkSize arcs (default 128, maximum 1024).
 * Its s coordinates start at 0; add s0 for the global path position. Add v0 to its cumulative
 * weight for the global cumulative weight. The record is reused on the next step; copy its
 * fields if needed. Do not retain every chunk: retaining none keeps memory bounded by chunkSize.
 * An empty block yields nothing. Uses the same volume rules and opts as PathWeight.fromBlockVolume.
 */
export function* streamVolumeChunks(block, chunkSize = 128, opts = {}, ctx = {}) {
  yield* weightChunks(block, chunkSize, opts, ctx, false, null);
}

/**
 * Chunked equivalent of PathWeight.fromStretch. Same records as streamVolumeChunks.
 * stretchFactors are indexed by the global arc index.
 */
export function* streamStretchChunks(block, stretchFactors, chunkSize = 128, ctx = {}) {
  yield* weightChunks(block, chunkSize, null, ctx, true, stretchFactors);
}

function* weightChunks(block, chunkSize, opts, ctx, stretch, factors) {
  const cap = chunkSize;
  if (!Number.isInteger(cap) || cap < 1 || cap > 1024)
    throw new RangeError("chunkSize must be an integer from 1 to 1024");
  const o = opts || {};
  const areas = new VolumeAreas(o);
  const wFn = areas.wFn, hFn = areas.hFn;
  let S = new Float64Array(cap + 1);
  let A = new Float64Array(cap), B = new Float64Array(cap);
  let Q = null;
  let n = 0, i = 0, index = 0;
  let pos = 0, s0 = 0, local = 0, v0 = 0;
  const rec = { index: 0, firstArc: 0, s0: 0, s1: 0, v0: 0, v1: 0, weight: null };
  for (const arc of block.arcs(ctx)) {
    const len = Math.abs(arc[0]);
    let a = 0, b = 0, qi = 0;
    if (stretch) {
      const f = factors && factors[i] != null ? Number(factors[i]) : 1;
      a = b = f > 0 ? 1 / f : 1;
    } else {
      const ex = arc[2];
      if (wFn || hFn || !(ex && ex.width === 0)) {
        qi = areas.eval(arc, ex, len, pos);
        a = areas.a; b = areas.b;
        if (qi !== 0) {
          if (Q === null) Q = new Float64Array(cap);
          Q[n] = qi;
        }
      }
    }
    local += len;
    pos += len;
    n++; i++;
    S[n] = local; A[n - 1] = a; B[n - 1] = b;
    if (n === cap) {
      const w = new PathWeight(S, A, B, Q);
      rec.index = index++; rec.firstArc = i - n;
      rec.s0 = s0; rec.s1 = pos; rec.v0 = v0; rec.v1 = v0 + w.totalWeight;
      rec.weight = w;
      yield rec;
      s0 = pos; v0 = rec.v1;
      local = 0; n = 0;
      // PathWeight constructor copies its inputs, so the fixed buffers can be reused.
      if (Q !== null) { Q.fill(0); }
      rec.weight = null;
    }
  }
  if (n > 0) {
    const w = new PathWeight(S.subarray(0, n + 1), A.subarray(0, n), B.subarray(0, n),
      Q !== null ? Q.subarray(0, n) : null);
    rec.index = index; rec.firstArc = i - n;
    rec.s0 = s0; rec.s1 = pos; rec.v0 = v0; rec.v1 = v0 + w.totalWeight;
    rec.weight = w;
    yield rec;
  }
}

/**
 * Bead model of one arc, shared by the streaming helpers. Writes [len, area0, area1, q, travel]
 * into out (a caller-owned array) — same rules as fromBlockVolume / gcodeStats.
 */
function beadOf(arc, opts, out) {
  const ex = arc[2];
  const len = Math.abs(arc[0]);
  out[0] = len;
  if ((ex && ex.width === 0) || !(len > 0)) {
    out[1] = 0; out[2] = 0; out[3] = 0; out[4] = 1;
    return out;
  }
  const flow = opts.flow != null ? Number(opts.flow) : 1;
  const wm = ex && ex.width != null ? ex.width : (opts.width != null ? Number(opts.width) : 0.45);
  const dw = ex && ex.dw != null ? ex.dw : 0;
  const hm = ex && ex.hl != null ? ex.hl : (opts.hl != null ? Number(opts.hl) : 0.2);
  const dh = ex && ex.dhl != null ? ex.dhl : 0;
  const wa = wm - 0.5 * dw, wb = wm + 0.5 * dw;
  const ha = hm - 0.5 * dh, hb = hm + 0.5 * dh;
  out[1] = (wa > 0 ? wa : 0) * (ha > 0 ? ha : 0) * flow;
  out[2] = (wb > 0 ? wb : 0) * (hb > 0 ? hb : 0) * flow;
  out[3] = dw !== 0 && dh !== 0 && wa >= 0 && wb >= 0 && ha >= 0 && hb >= 0 ? -flow * dw * dh : 0;
  out[4] = 0;
  return out;
}

/** ∫₀ᵘ area du for area(u) = a + (b − a)·u + q·u·(1 − u), u in [0, 1]. */
function beadIntegral(a, b, q, u) {
  if (!(u > 0)) return 0;
  if (u > 1) u = 1;
  const lin = a * u + 0.5 * (b - a) * u * u;
  return q ? lin + q * (0.5 * u * u - (u * u * u) / 3) : lin;
}

/** Shared implementation: timing adds the layer band computed with layerHeight. */
function* volumeStream(block, opts, ctx, timing, layerHeight) {
  const bead = [0, 0, 0, 0, 0];
  const rec = timing
    ? { index: 0, s0: 0, s1: 0, z0: 0, z1: 0, v0: 0, v1: 0, volume: 0, travel: false, dt: 0, feed: 0, layer: 0 }
    : { index: 0, s0: 0, s1: 0, z0: 0, z1: 0, v0: 0, v1: 0, volume: 0, travel: false, dt: 0, feed: 0 };
  let s = 0, z = 0, v = 0, i = 0;
  for (const arc of block.arcs(ctx)) {
    beadOf(arc, opts, bead);
    const ex = arc[2];
    const len = bead[0];
    const z0 = z;
    let z1;
    if (ex && ex.z != null) z1 = ex.z;
    else z1 = z + (ex && ex.dz != null ? ex.dz : 0);
    const dv = len * beadIntegral(bead[1], bead[2], bead[3], 1);
    rec.index = i;
    rec.s0 = s; rec.s1 = s + len;
    rec.z0 = z0; rec.z1 = z1;
    rec.v0 = v; rec.v1 = v + dv;
    rec.volume = v + dv;
    rec.travel = bead[4] === 1;
    // Same length expression as the former streamArcTiming (s1 − s0), preserving its rounding.
    const dl = rec.s1 - rec.s0;
    let f = 0;
    if (dl > 0) {
      const width = ex && ex.width != null ? ex.width : (opts.width != null ? Number(opts.width) : 0.45);
      f = feedOf(ex, opts, rec.travel, width);
    }
    rec.feed = f;
    rec.dt = f > 0 ? (dl * 60) / f : 0;
    if (timing) {
      const zl = ex && ex.z != null ? z1 : z0;
      rec.layer = layerHeight > 0 ? Math.floor(zl / layerHeight + 1e-9) : 0;
    }
    yield rec;
    s += len; z = z1; v += dv; i++;
  }
}

/**
 * Streaming cumulative volume: yields one reused record per arc, no per-arc storage.
 *   { index, s0, s1, z0, z1, v0, v1, volume, travel, dt, feed }
 * s is path position (mm), z the nozzle height tracked like gcode.js (extra.z absolute at the
 * arc, otherwise extra.dz accumulated; starts at 0), v cumulative extruded volume (mm³),
 * feed in mm/min and dt in seconds for this arc (both 0 for a zero-length arc).
 * The record object is reused: read it inside the loop, do not keep references.
 * Usable for cooling / layer-timing estimates without building a PathWeight.
 */
export function streamBlockVolume(block, opts = {}, ctx = {}) {
  return volumeStream(block, opts, ctx, false, 0);
}

/** Exceptional band record (non-finite k or extremely sparse ranges). */
class SparseBand {
  constructor() {
    this.data = new Float64Array(5);
    this.flags = 0;
  }
}

/**
 * Dense band table shared by volumeByZ and layerTiming (M14). Band k is stored at
 * slot k − kMin; capacity doubles when the range grows in either direction.
 * data: per slot [volume] or, with timing, [volume, extrudeTime, travelTime, extrudeLength, travelLength].
 * flags: bit 1 = extrusion recorded (even if its volume is 0), bit 2 = time recorded.
 * Only exceptional inputs switch the whole table to a sparse per-call Map: non-finite
 * bands, or ranges so sparse that a dense allocation would exhaust memory on the ESP32.
 */
class BandScan {
  constructor(withTime) {
    this.stride = withTime ? 5 : 1;
    this.cap = 32;
    this.data = new Float64Array(32 * this.stride);
    this.flags = new Uint8Array(32);
    this.kMin = 0;
    this.lo = 0;
    this.hi = -1;
    this.count = 0;
    this.volumeCount = 0;
    this.total = 0;
    this.sparse = null;
    this.sorted = null;
    this.first = 0;
    this.end = 0;
  }
  grow(k) {
    let cap = this.cap;
    let kMin = this.kMin;
    if (k < kMin) {
      while (this.cap + (this.kMin - k) > cap) cap *= 2;
      kMin = this.kMin + this.cap - cap;
    } else {
      while (k - kMin >= cap) cap *= 2;
    }
    const data = new Float64Array(cap * this.stride);
    const flags = new Uint8Array(cap);
    const shift = this.kMin - kMin;
    data.set(this.data, shift * this.stride);
    flags.set(this.flags, shift);
    this.data = data;
    this.flags = flags;
    this.cap = cap;
    this.kMin = kMin;
    return k - kMin;
  }
  sparseBand(k) {
    if (k === 0) k = 0;
    if (this.sparse === null) {
      const map = new Map();
      if (this.count > 0) {
        for (let i = this.lo - this.kMin; i <= this.hi - this.kMin; i++) {
          const f = this.flags[i];
          if (!f) continue;
          const b = new SparseBand();
          const o = i * this.stride;
          for (let q = 0; q < this.stride; q++) b.data[q] = this.data[o + q];
          b.flags = f;
          map.set(this.kMin + i, b);
        }
      }
      this.sparse = map;
    }
    let b = this.sparse.get(k);
    if (b === undefined) {
      b = new SparseBand();
      this.sparse.set(k, b);
      this.count++;
    }
    return b;
  }
  add(k, extrude, dv, timed, travel, dt, dl) {
    let i = k - this.kMin;
    let d, o, f;
    let b = null;
    if (this.sparse !== null) {
      b = this.sparseBand(k);
    } else if (!(i >= 0 && i < this.cap) || this.count === 0) {
      if (!Number.isFinite(k)) {
        b = this.sparseBand(k);
      } else if (this.count === 0) {
        this.kMin = k === 0 ? 0 : k;
        i = 0;
      } else {
        const lo = k < this.lo ? k : this.lo;
        const hi = k > this.hi ? k : this.hi;
        const span = hi - lo + 1;
        if (span > 65536 && span > 64 * (this.count + 1)) b = this.sparseBand(k);
        else i = this.grow(k);
      }
    }
    if (b !== null) {
      d = b.data; o = 0; f = b.flags;
    } else {
      d = this.data; o = i * this.stride; f = this.flags[i];
      if (f === 0) {
        if (this.count === 0) { this.lo = k === 0 ? 0 : k; this.hi = this.lo; }
        else { if (k < this.lo) this.lo = k; if (k > this.hi) this.hi = k; }
        this.count++;
      }
    }
    if (extrude) {
      d[o] += dv;
      this.total += dv;
      if ((f & 1) === 0) this.volumeCount++;
      f |= 1;
    }
    if (timed) {
      if (travel) { d[o + 2] += dt; d[o + 4] += dl; }
      else { d[o + 1] += dt; d[o + 3] += dl; }
      f |= 2;
    }
    if (b !== null) b.flags = f;
    else this.flags[i] = f;
  }
  /** Volume-only insertion into the same dense/sparse table. */
  addVolume(k, dv) {
    let i = k - this.kMin;
    if (this.sparse === null && i >= 0 && i < this.cap && this.count !== 0) {
      this.data[i] += dv;
      if ((this.flags[i] & 1) === 0) {
        if (this.flags[i] === 0) {
          if (k < this.lo) this.lo = k;
          if (k > this.hi) this.hi = k;
          this.count++;
        }
        this.volumeCount++;
        this.flags[i] |= 1;
      }
      return;
    }
    this.add(k, true, dv, false, false, 0, 0);
  }
  /** Prepare ascending enumeration over slots [first, end). */
  finish() {
    if (this.sparse !== null) {
      const keys = new Float64Array(this.sparse.size);
      let n = 0;
      for (const k of this.sparse.keys()) keys[n++] = k;
      // Numeric order; NaN (formerly an unordered object key) sorts last.
      keys.sort((x, y) => x < y ? -1 : x > y ? 1 : x === y ? 0 : x !== x ? (y !== y ? 0 : 1) : -1);
      this.data = new Float64Array(n * this.stride);
      this.flags = new Uint8Array(n);
      for (let j = 0; j < n; j++) {
        const b = this.sparse.get(keys[j]);
        for (let q = 0; q < this.stride; q++) this.data[j * this.stride + q] = b.data[q];
        this.flags[j] = b.flags;
      }
      this.sorted = keys;
      this.first = 0;
      this.end = n;
    } else if (this.count > 0) {
      this.first = this.lo - this.kMin;
      this.end = this.hi - this.kMin + 1;
    }
  }
  keyAt(i) {
    const k = this.sorted !== null ? this.sorted[i] : this.kMin + i;
    return k === 0 ? 0 : k;
  }
}

/** M19: volume-only accumulation. Same band split and arithmetic as scanBands, without timing. */
function scanVolumeOnly(block, opts, ctx, h) {
  const scan = new BandScan(false);
  let z = 0;
  const eps = 1e-9;
  const positiveH = h > 0;
  let total = 0;
  let lastK = NaN;
  let lastSlot = -1;
  let data = scan.data;
  let ready = false;
  let flow = 1, defW = 0.45, defH = 0.2;

  for (const arc of block.arcs(ctx)) {
    const ex = arc[2];
    const len = Math.abs(arc[0]);
    const z0 = z;
    let z1, absolute = false;
    if (ex) {
      if (ex.z != null) { z1 = ex.z; absolute = true; }
      else z1 = z + (ex.dz != null ? ex.dz : 0);
    } else z1 = z;
    z = z1;
    if ((ex && ex.width === 0) || !(len > 0)) continue;

    if (!ready) {
      flow = opts.flow != null ? Number(opts.flow) : 1;
      defW = opts.width != null ? Number(opts.width) : 0.45;
      defH = opts.hl != null ? Number(opts.hl) : 0.2;
      ready = true;
    }
    let a, b, q = 0;
    if (!ex || ((ex.dw == null || ex.dw === 0) && (ex.dhl == null || ex.dhl === 0))) {
      const wm = ex && ex.width != null ? ex.width : defW;
      const hm = ex && ex.hl != null ? ex.hl : defH;
      // Preserve the original arithmetic for negative zero and nonnumeric values.
      const wa = wm - 0.5 * 0, wb = wm + 0.5 * 0;
      const ha = hm - 0.5 * 0, hb = hm + 0.5 * 0;
      a = (wa > 0 ? wa : 0) * (ha > 0 ? ha : 0) * flow;
      b = (wb > 0 ? wb : 0) * (hb > 0 ? hb : 0) * flow;
    } else {
      const wm = ex.width != null ? ex.width : defW;
      const dw = ex.dw != null ? ex.dw : 0;
      const hm = ex.hl != null ? ex.hl : defH;
      const dh = ex.dhl != null ? ex.dhl : 0;
      const wa = wm - 0.5 * dw, wb = wm + 0.5 * dw;
      const ha = hm - 0.5 * dh, hb = hm + 0.5 * dh;
      a = (wa > 0 ? wa : 0) * (ha > 0 ? ha : 0) * flow;
      b = (wb > 0 ? wb : 0) * (hb > 0 ? hb : 0) * flow;
      q = dw !== 0 && dh !== 0 && wa >= 0 && wb >= 0 && ha >= 0 && hb >= 0 ? -flow * dw * dh : 0;
    }

    if (absolute || Math.abs(z1 - z0) <= eps * (1 + Math.abs(z0)) || !positiveH) {
      const k = Math.floor((absolute ? z1 : z0) / h + eps);
      const g = beadIntegral(a, b, q, 1);
      const dv = len * g;
      if (k === lastK && lastSlot >= 0) data[lastSlot] += dv;
      else {
        scan.addVolume(k, dv);
        if (scan.sparse === null) { lastK = k; lastSlot = k - scan.kMin; data = scan.data; }
        else { lastK = NaN; lastSlot = -1; }
      }
      total += dv;
      continue;
    }

    const dz = z1 - z0;
    if (z1 > z0) {
      const k0 = Math.floor(z0 / h + eps);
      if ((k0 + 1) * h - z0 >= dz) {
        const uEnd = ((k0 + 1) * h - z0) / dz;
        if (uEnd >= 1 && k0 === lastK && lastSlot >= 0) {
          const g = beadIntegral(a, b, q, 1);
          const dv = len * (g - 0);
          data[lastSlot] += dv;
          total += dv;
          continue;
        }
      }
    }
    const up = z1 > z0;
    let u = 0, gPrev = 0;
    let guard = 0;
    while (u < 1 && guard++ < 100000) {
      const zz = z0 + dz * u;
      const ratio = zz / h;
      let k = Math.floor(ratio + eps);
      if (!up) {
        const rounded = Math.round(ratio);
        if (Math.abs(ratio - rounded) <= eps) k = rounded - 1;
      }
      let uNext = ((up ? (k + 1) * h : k * h) - z0) / dz;
      if (!(uNext > u + 1e-12)) uNext = u + 1e-12;
      if (uNext > 1) uNext = 1;
      const gNext = beadIntegral(a, b, q, uNext);
      const dv = len * (gNext - gPrev);
      gPrev = gNext;
      if (k === lastK && lastSlot >= 0) data[lastSlot] += dv;
      else {
        scan.addVolume(k, dv);
        if (scan.sparse === null) { lastK = k; lastSlot = k - scan.kMin; data = scan.data; }
        else { lastK = NaN; lastSlot = -1; }
      }
      total += dv;
      u = uNext;
    }
  }
  scan.finish();
  scan.total = total;
  return scan;
}

/** Single streaming pass over block.arcs accumulating volume and (optionally) time. */
function scanBands(block, opts, ctx, h, withTime) {
  const scan = new BandScan(withTime);
  const bead = [0, 0, 0, 0, 0];
  let z = 0;
  const eps = 1e-9;
  for (const arc of block.arcs(ctx)) {
    const ex = arc[2];
    const z0 = z;
    const absolute = !!(ex && ex.z != null);
    const z1 = absolute ? ex.z : z + (ex && ex.dz != null ? ex.dz : 0);
    z = z1;
    beadOf(arc, opts, bead);
    const len = bead[0];
    const travel = bead[4] === 1;
    const moving = len > 0;
    if (!withTime && travel) continue;
    if (withTime && !moving && travel) continue;
    const a = bead[1], b = bead[2], q = bead[3];
    const timed = withTime && moving;
    let tAll = 0;
    if (timed) {
      const width = ex && ex.width != null ? ex.width : (opts.width != null ? Number(opts.width) : 0.45);
      const f = feedOf(ex, opts, travel, width);
      tAll = (len * 60) / (f > 0 ? f : 1800);
    }
    // extra.z is constant along the whole arc in gcode.js: the arc is printed at z1.
    if (absolute || Math.abs(z1 - z0) <= eps * (1 + Math.abs(z0)) || !(h > 0)) {
      const k = Math.floor((absolute ? z1 : z0) / h + eps);
      scan.add(k, !travel, !travel ? len * beadIntegral(a, b, q, 1) : 0, timed, travel, tAll, len);
      continue;
    }
    const up = z1 > z0;
    let u = 0, gPrev = 0;
    let guard = 0;
    while (u < 1 && guard++ < 100000) {
      const zz = z0 + (z1 - z0) * u;
      // band containing zz in the direction of motion
      let k = Math.floor(zz / h + eps);
      if (!up && Math.abs(zz / h - Math.round(zz / h)) <= eps) k = Math.round(zz / h) - 1;
      const zb = up ? (k + 1) * h : k * h;
      let uNext = (zb - z0) / (z1 - z0);
      if (!(uNext > u + 1e-12)) uNext = u + 1e-12;
      if (uNext > 1) uNext = 1;
      let dv = 0;
      if (!travel) {
        const gNext = beadIntegral(a, b, q, uNext);
        dv = len * (gNext - gPrev);
        gPrev = gNext;
      }
      const du = uNext - u;
      scan.add(k, !travel, dv, timed, travel, timed ? tAll * du : 0, timed ? len * du : 0);
      u = uNext;
    }
  }
  scan.finish();
  return scan;
}

/**
 * Extruded volume per nozzle-height band (layer) — streaming, keeps only the band table.
 * Bands are [k·h, (k+1)·h) in nozzle z, h = opts.layerHeight (default opts.hl or 0.2).
 * An arc with absolute extra.z is flat (as in gcode.js) and goes wholly to the band of that z.
 * An arc whose z changes through dz is split at band boundaries and its (quadratic) bead integral is
 * distributed exactly by the fraction of arc length in each band.
 * Returns { layerHeight, index, zLo, volume, cumulative, total }:
 *   index[j]       band number k (sorted ascending; bands without extrusion are omitted)
 *   zLo[j]         k·h
 *   volume[j]      mm³ extruded while the nozzle was in that band
 *   cumulative[j]  Σ volume[0..j]
 */
export function volumeByZ(block, opts = {}, ctx = {}) {
  const h = layerHeightOf(opts);
  const scan = scanVolumeOnly(block, opts, ctx, h);
  const m = scan.volumeCount;
  const index = new Int32Array(m), zLo = new Float64Array(m);
  const volume = new Float64Array(m), cumulative = new Float64Array(m);
  let run = 0, j = 0;
  for (let i = scan.first; i < scan.end; i++) {
    if ((scan.flags[i] & 1) === 0) continue;
    const k = scan.keyAt(i);
    index[j] = k;
    zLo[j] = k * h;
    volume[j] = scan.data[i * scan.stride];
    run += volume[j];
    cumulative[j] = run;
    j++;
  }
  return { layerHeight: h, index, zLo, volume, cumulative, total: scan.total };
}

/**
 * M9 — cooling / layer-timing diagnostics.
 *
 * Feed rate (mm/min) of one arc, same rule as gcodeStats:
 *   travel → opts.travel (6000); extra.speed wins; otherwise
 *   v = min(maxSpeed, nominalSpeed · nominalWidth / width) mm/s, or opts.speed when nominalSpeed is 0.
 * Defaults are printerDefaults({}).
 */
function feedOf(extra, opts, travel, width) {
  if (travel) return opts.travel > 0 ? Number(opts.travel) : 6000;
  if (extra && extra.speed != null) return Number(extra.speed) || 1800;
  const speed = opts.speed != null ? Number(opts.speed) : 1800;
  const v0 = opts.nominalSpeed != null ? Number(opts.nominalSpeed) : 20;
  if (!(v0 > 0) || !(width > 0)) return speed || 1800;
  const nw = opts.nominalWidth != null ? Number(opts.nominalWidth) : 0.75;
  const w0 = nw > 0 ? nw : width;
  let v = (v0 * w0) / width;
  const vmax = opts.maxSpeed != null ? Number(opts.maxSpeed) : 30;
  if (vmax > 0 && v > vmax) v = vmax;
  return v * 60 || 1800;
}

/**
 * Per-layer cooling / timing table. Volume and time are accumulated in a single pass
 * into one band table (M13); time uses the feed-rate model of gcodeStats. No flatten.
 * Returns { layerHeight, index, zLo, volume, cumulative, time, extrudeTime, travelTime,
 *           length, extrudeLength, timePerMm3, flowRate, total, totalTime, totalExtrudeTime,
 *           totalTravelTime }:
 *   index[j]        band k (sorted; bands with extrusion or motion)
 *   volume[j]       mm³ extruded in the band
 *   time[j]         s, extrusion + travel moves attributed to the band
 *   extrudeTime[j]  s of extruding moves
 *   travelTime[j]   s of travel moves (width 0)
 *   length[j]       mm of path in the band (extrude + travel)
 *   timePerMm3[j]   time / volume (s/mm³; 0 when the band has no volume)
 *   flowRate[j]     volume / extrudeTime (mm³/s; 0 when no extrusion time)
 */
export function layerTiming(block, opts = {}, ctx = {}) {
  const h = layerHeightOf(opts);
  const scan = scanBands(block, opts, ctx, h, true);
  const dd = scan.data;
  const m = scan.count;
  const index = new Int32Array(m), zLo = new Float64Array(m);
  const volume = new Float64Array(m), cumulative = new Float64Array(m);
  const time = new Float64Array(m), extrudeTime = new Float64Array(m), travelTime = new Float64Array(m);
  const length = new Float64Array(m), extrudeLength = new Float64Array(m);
  const timePerMm3 = new Float64Array(m), flowRate = new Float64Array(m);
  let runV = 0, totalTime = 0, totalExtrudeTime = 0, totalTravelTime = 0;
  let j = 0;
  for (let i = scan.first; i < scan.end; i++) {
    if (scan.flags[i] === 0) continue;
    const k = scan.keyAt(i);
    index[j] = k;
    zLo[j] = k * h;
    const o = i * 5;
    const v = dd[o];
    volume[j] = v;
    runV += v;
    cumulative[j] = runV;
    const et = dd[o + 1], tr = dd[o + 2];
    extrudeTime[j] = et;
    travelTime[j] = tr;
    time[j] = et + tr;
    extrudeLength[j] = dd[o + 3];
    length[j] = dd[o + 3] + dd[o + 4];
    timePerMm3[j] = v > 0 ? (et + tr) / v : 0;
    flowRate[j] = et > 0 ? v / et : 0;
    totalTime += et + tr;
    totalExtrudeTime += et;
    totalTravelTime += tr;
    j++;
  }
  return {
    layerHeight: h, index, zLo, volume, cumulative, time, extrudeTime, travelTime,
    length, extrudeLength, timePerMm3, flowRate,
    total: scan.total, totalTime, totalExtrudeTime, totalTravelTime,
  };
}

/**
 * Streaming per-layer diagnostics: yields one reused record per layer (band), in
 * ascending band order, from layerTiming (O(layers) storage, no Block.flatten()).
 *   { layer, zLo, zHi, volume, cumulativeVolume, time, extrudeTime, travelTime,
 *     length, extrudeLength, timePerMm3, flowRate, cumulativeTime,
 *     minLayerTime, coolingScale, coolingOk }
 * Cooling check (optional): opts.minLayerTime (s) — a layer printed faster than this is
 * flagged coolingOk = false and coolingScale = time / minLayerTime (< 1) is the speed
 * factor that would stretch it to minLayerTime. Without minLayerTime, coolingScale = 1.
 * The record is reused: read it inside the loop.
 */
export function* streamLayerTiming(block, opts = {}, ctx = {}) {
  const t = layerTiming(block, opts, ctx);
  const h = t.layerHeight;
  const minT = opts.minLayerTime != null && Number(opts.minLayerTime) > 0 ? Number(opts.minLayerTime) : 0;
  const rec = {
    layer: 0, zLo: 0, zHi: 0, volume: 0, cumulativeVolume: 0, time: 0, extrudeTime: 0, travelTime: 0,
    length: 0, extrudeLength: 0, timePerMm3: 0, flowRate: 0, cumulativeTime: 0,
    minLayerTime: minT, coolingScale: 1, coolingOk: true,
  };
  let ct = 0;
  for (let j = 0; j < t.index.length; j++) {
    rec.layer = t.index[j];
    rec.zLo = t.zLo[j];
    rec.zHi = t.zLo[j] + h;
    rec.volume = t.volume[j];
    rec.cumulativeVolume = t.cumulative[j];
    rec.time = t.time[j];
    rec.extrudeTime = t.extrudeTime[j];
    rec.travelTime = t.travelTime[j];
    rec.length = t.length[j];
    rec.extrudeLength = t.extrudeLength[j];
    rec.timePerMm3 = t.timePerMm3[j];
    rec.flowRate = t.flowRate[j];
    ct += t.time[j];
    rec.cumulativeTime = ct;
    if (minT > 0 && t.extrudeTime[j] > 0 && t.time[j] < minT) {
      rec.coolingScale = t.time[j] / minT;
      rec.coolingOk = false;
    } else {
      rec.coolingScale = 1;
      rec.coolingOk = true;
    }
    yield rec;
  }
}

/**
 * Per-arc timing stream built on streamBlockVolume: yields the same reused record,
 * extended in place with { dt, feed, layer } — dt seconds for the arc, feed mm/min,
 * layer = band of extra.z (flat absolute height) or of the arc's starting z. Cumulative volume/z as in streamBlockVolume.
 * dt and feed come from streamBlockVolume itself: one arcs() walk (M13).
 */
export function* streamArcTiming(block, opts = {}, ctx = {}) {
  const h = layerHeightOf(opts);
  for (const rec of volumeStream(block, opts, ctx, true, h)) yield rec;
}

function layerHeightOf(opts) {
  return opts.layerHeight != null ? Number(opts.layerHeight)
    : (opts.hl != null ? Number(opts.hl) : 0.2);
}

// Shared volume-area evaluation; one instance per construction stores options and reusable results.
class VolumeAreas {
  constructor(o) {
    this.defW = o.width != null ? Number(o.width) : 0.45;
    this.defH = o.hl != null ? Number(o.hl) : 0.2;
    this.flow = o.flow != null ? Number(o.flow) : 1;
    this.wFn = o.widthFn; this.hFn = o.hlFn;
    this.chord = o.chord === true;
    this.a = 0; this.b = 0;
  }
  eval(arc, ex, len, pos) {
    const defW = this.defW, defH = this.defH, flow = this.flow;
    const wFn = this.wFn, hFn = this.hFn;
    const wm = ex && ex.width != null ? ex.width : defW;
    const dw = ex && ex.dw != null ? ex.dw : 0;
    const hm = ex && ex.hl != null ? ex.hl : defH;
    const dh = ex && ex.dhl != null ? ex.dhl : 0;
    const wa = wFn ? wFn(pos, arc, 0) : wm - 0.5 * dw;
    const wb = wFn ? wFn(pos + len, arc, 1) : wm + 0.5 * dw;
    const ha = hFn ? hFn(pos, arc, 0) : hm - 0.5 * dh;
    const hb = hFn ? hFn(pos + len, arc, 1) : hm + 0.5 * dh;
    this.a = (wa > 0 ? wa : 0) * (ha > 0 ? ha : 0) * flow;
    this.b = (wb > 0 ? wb : 0) * (hb > 0 ? hb : 0) * flow;
    if (!this.chord && !wFn && !hFn && dw !== 0 && dh !== 0 && len > 0 &&
        wa >= 0 && wb >= 0 && ha >= 0 && hb >= 0) return -flow * dw * dh;
    return 0;
  }
}

function copyF64(a) {
  return a instanceof F64Buf ? a.trim() : Float64Array.from(a);
}
