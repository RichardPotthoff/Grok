
/**
 * Lazy turtle blocks.
 *
 * The stored model is the tree. `arcs(ctx)` is a restartable generator of
 * leaf [s, Δθ, extra]. Reverse, mirror, scale, and offset are walk flags,
 * not baked copies. (v109b: `flatten` removed; iterate `arcs(ctx)` and copy rows to keep them.)
 *
 * `interface`, `length`, and `area` are lazy and keyed by the walk context.
 * Shortcuts stay on the node: a repeat does not expand to count its length.
 *
 * World start pose lives on a page use, not on a shared definition.
 */

import { repeatRotate } from "./path-xform.js";

export const DEG = Math.PI / 180;
export const TAU = Math.PI * 2;

export function sinc(x) {
  return Math.abs(x) < 1e-12 ? 1 : Math.sin(x) / x;
}

export const IFACE0 = { dx: 0, dy: 0, dtheta: 0, dz: 0 };

/**
 * v107m: a pose (x, y, heading th, height z), used as the scratch type for interfaces.
 * Plain class with four number fields; recycled through the depth-indexed pools below, which are
 * created on first use (never a mutable module-level object: preloaded XS modules are frozen).
 */
export class Pose {
  constructor() { this.x = 0; this.y = 0; this.th = 0; this.z = 0; }

  /** init(): zero. init(pose): copy a Pose, an array [x, y, th, z?] or {dx, dy, dtheta, dz}. init(x, y, th = 0, z = 0). */
  init(a, b, c, d) {
    if (a === undefined) {
      this.x = 0; this.y = 0; this.th = 0; this.z = 0;
    } else if (typeof a === "object" && a !== null) {
      if (typeof a.length === "number") {
        this.x = a[0] || 0; this.y = a[1] || 0; this.th = a[2] || 0; this.z = a[3] || 0;
      } else {
        this.x = a.x ?? a.dx ?? 0;
        this.y = a.y ?? a.dy ?? 0;
        this.th = a.th ?? a.dtheta ?? a.heading ?? a.h ?? 0;
        this.z = a.z ?? a.dz ?? 0;
      }
    } else {
      this.x = a; this.y = b || 0; this.th = c || 0; this.z = d || 0;
    }
    return this;
  }

  /** Compose b (Pose, array or interface object) after this, in this pose's frame. Returns this.
   *  b's values are read into locals first, so p.add(p) is safe. */
  add(b) {
    let bx, by, bt, bz;
    if (typeof b.length === "number") {
      bx = b[0]; by = b[1]; bt = b[2] || 0; bz = b[3] || 0;
    } else {
      bx = b.x ?? b.dx ?? 0; by = b.y ?? b.dy ?? 0;
      bt = b.th ?? b.dtheta ?? b.heading ?? b.h ?? 0; bz = b.z ?? b.dz ?? 0;
    }
    const c = Math.cos(this.th), s = Math.sin(this.th);
    this.x += c * bx - s * by;
    this.y += s * bx + c * by;
    this.th += bt;
    this.z += bz;
    return this;
  }

  /** Compose one arc (length s, turn dtheta in radians, height change dz) after this. Returns this. */
  addArc(s, dtheta, dz = 0) {
    const ang = Number(dtheta) || 0;
    const half = ang / 2;
    const chord = Number(s) * sinc(half);
    const bx = chord * Math.cos(half), by = chord * Math.sin(half);
    const c = Math.cos(this.th), sn = Math.sin(this.th);
    this.x += c * bx - sn * by;
    this.y += sn * bx + c * by;
    this.th += ang;
    this.z += Number(dz) || 0;
    return this;
  }
}

let posePool = null, poseDepth = 0, tmpPool = null, tmp2Pool = null, tmp3Pool = null, sqPool = null;
function poolGet(pool, d) {
  let p = pool[d];
  if (p === undefined) p = pool[d] = new Pose();
  return p;
}
function withPose(fn) {
  if (posePool === null) posePool = [];
  const d = poseDepth++;
  try { return fn(poolGet(posePool, d)); } finally { poseDepth--; }
}
function tmpPose() { if (tmpPool === null) tmpPool = []; return poolGet(tmpPool, poseDepth); }
function tmpPose2() { if (tmp2Pool === null) tmp2Pool = []; return poolGet(tmp2Pool, poseDepth); }
function tmpPose3() { if (tmp3Pool === null) tmp3Pool = []; return poolGet(tmp3Pool, poseDepth); }
let ctxPool = null, ctxDepth = 0;
/** v107m: a normalized copy of ctx in the recycled slot for the current wrapper depth (borrowed by the Scale / Mirror / Reverse / Offset / Paint wrappers). */
function borrowCtx(ctx) {
  if (ctxPool === null) ctxPool = [];
  ctxDepth++;
  let c = ctxPool[ctxDepth];
  if (c === undefined) c = ctxPool[ctxDepth] = {};
  return walkCtx(ctx, c);
}
function ownCtx(ctx) {
  if (ctxPool === null) ctxPool = [];
  let c = ctxPool[ctxDepth];
  if (c === undefined) c = ctxPool[ctxDepth] = {};
  return walkCtx(ctx, c);
}
let EMIT = null;

/** acc = one composed n times (repeated squaring; step.add(step) is safe). */
function repeatInto(acc, one, n) {
  if (sqPool === null) sqPool = [];
  const step = poolGet(sqPool, poseDepth).init(one);
  let k = n;
  while (k > 0) {
    if (k & 1) acc.add(step);
    k >>= 1;
    if (k > 0) step.add(step);
  }
  return acc;
}

let nextId = 1;
function uid(prefix = "b") {
  return `${prefix}_${nextId++}`;
}

/** Read a pose as [x, y, θ, z]. Accepts an array, a typed array, or {dx,dy,dtheta,dz}. */
export function pose3(p) {
  if (p == null) return [0, 0, 0, 0];
  if (typeof p.length === "number" && p.length >= 3 && typeof p[0] === "number") {
    return [p[0], p[1], p[2], p[3] || 0];
  }
  return [
    p.dx ?? p.x ?? 0,
    p.dy ?? p.y ?? 0,
    p.dtheta ?? p.th ?? p.heading ?? p.h ?? 0,
    p.dz ?? p.z ?? 0,
  ];
}

/**
 * Pose step of one arc starting at the origin, heading 0.
 * Δθ is radians. dz is the relative height change (default 0).
 */
export function arcIface(s, dtheta, dz = 0) {
  const ang = Number(dtheta) || 0;
  const half = ang / 2;
  const chord = Number(s) * sinc(half);
  return {
    dx: chord * Math.cos(half),
    dy: chord * Math.sin(half),
    dtheta: ang,
    dz: Number(dz) || 0,
  };
}

/** Compose A then B into `out` (array or {dx,dy,dtheta,dz}). Returns `out`. */
export function composeInto(out, A, B) {
  const a = pose3(A);
  const b = pose3(B);
  const c = Math.cos(a[2]);
  const s = Math.sin(a[2]);
  const dx = a[0] + c * b[0] - s * b[1];
  const dy = a[1] + s * b[0] + c * b[1];
  const dth = a[2] + b[2];
  const dz = a[3] + b[3];
  if (typeof out.length === "number") {
    out[0] = dx;
    out[1] = dy;
    out[2] = dth;
    out[3] = dz;
    return out;
  }
  out.dx = dx;
  out.dy = dy;
  out.dtheta = dth;
  out.dz = dz;
  return out;
}

/** Compose A then B, both in A's incoming frame. Z deltas add. */
export function composeIface(A, B) {
  return composeInto({}, A, B);
}

/**
 * Walk flags. Reverse reorders. Mirror negates Δθ and the offset side.
 * Scale multiplies lengths. Offset is to the right of the walked heading,
 * applied at the leaf after scale: s' = s − d·θ for a curved arc, and a
 * hinge becomes the corner fillet of radius d.
 * @param {object} [ctx]
 * @param {object} [out] optional reused flags object
 */
export function walkCtx(ctx = {}, out) {
  const scale = Number(ctx.scale);
  const offset = Number(ctx.offset);
  const o = out || {};
  o.reverse = !!ctx.reverse;
  o.mirror = !!ctx.mirror;
  o.scale = Number.isFinite(scale) ? scale : 1;
  o.offset = Number.isFinite(offset) ? offset : 0;
  o.k = ctx.k ?? 0;
  o.paint = ctx.paint || null;
  o.z0 = Number(ctx.z0) || 0; // v107: nozzle z where the enclosing placeat-seq stands (see Seq._walkPlaced)
  return o;
}

/** Leaf row after the walk flags. A hinge (s = 0, Δθ ≠ 0) is kept.
 *  Writes into `out` when given, so the hot path allocates nothing.
 */
export function emitArc(s, dtheta, ctx, out) {
  const c = walkCtx(ctx, out && out._ctx);
  const ss = (Number(s) || 0) * c.scale;
  let da = c.mirror ? -(Number(dtheta) || 0) : Number(dtheta) || 0;
  const d = c.mirror ? -c.offset : c.offset;
  const th = da;
  let sOff = ss;
  if (Math.abs(th) >= 1e-12) sOff = ss - d * th;
  if (out) {
    out.s = sOff;
    out.dtheta = da;
    out._ctx = c;
    return out;
  }
  return { s: sOff, dtheta: da };
}

/**
 * Algebraic area of one arc drawn from the origin, heading 0.
 * ½ ∫ x dy − y dx = (R²/2) (θ − sin θ), with R = s/θ.
 * A straight move or a hinge contributes 0.
 */
/**
 * Smallest circle around one arc, in the arc's own frame (start at origin, heading 0).
 * A turn of 180° or more uses the arc's circle. A shorter arc uses the chord diameter.
 */
export function arcBound(s, dtheta) {
  const th = Number(dtheta) || 0;
  const len = Number(s) || 0;
  if (Math.abs(th) < 1e-12) {
    return { cx: len / 2, cy: 0, r: Math.abs(len) / 2 };
  }
  const R = len / th;
  if (Math.abs(th) >= Math.PI - 1e-9) return { cx: 0, cy: R, r: Math.abs(R) };
  const end = arcIface(len, dtheta);
  return {
    cx: end.dx / 2,
    cy: end.dy / 2,
    r: Math.hypot(end.dx, end.dy) / 2,
  };
}

/** Smallest circle around two circles. Never smaller than either. */
export function encloseCircles(a, b) {
  if (!a) return b;
  if (!b) return a;
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const dist = Math.hypot(dx, dy);
  if (dist + a.r <= b.r + 1e-12) return { cx: b.cx, cy: b.cy, r: b.r };
  if (dist + b.r <= a.r + 1e-12) return { cx: a.cx, cy: a.cy, r: a.r };
  const r = (dist + a.r + b.r) / 2;
  const t = dist > 1e-12 ? (r - a.r) / dist : 0;
  return { cx: a.cx + dx * t, cy: a.cy + dy * t, r };
}

/** Place a circle that is expressed in a frame whose origin is `pose`. */
export function placeCircle(circle, pose) {
  const p = pose3(pose);
  const c = Math.cos(p[2]);
  const s = Math.sin(p[2]);
  return {
    cx: p[0] + c * circle.cx - s * circle.cy,
    cy: p[1] + s * circle.cx + c * circle.cy,
    r: circle.r,
  };
}

/**
 * Minimum circle of a point set (Welzl, iterative). The circle of a path of minor arcs
 * is the circle of its endpoints and crowns, so it touches the path.
 *
 * M8: randomized-incremental Welzl as three nested loops (no recursion, so Tripod/Capstan-sized
 * meshes with >100k points cannot overflow the JS stack). Points are copied into one per-call
 * interleaved Float64Array and shuffled in place with a fixed-seed LCG local to the call, so the
 * result is deterministic. The circle is carried in locals (cx, cy, cr); the hot loops allocate nothing.
 */
export function mec(points) {
  const len = points.length;
  let n = 0;
  for (let i = 0; i < len; i++) {
    const p = points[i];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) n++;
  }
  if (n === 0) return { cx: 0, cy: 0, r: 0 };
  const P = new Float64Array(2 * n);
  let m = 0;
  for (let i = 0; i < len; i++) {
    const p = points[i];
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      P[2 * m] = p.x;
      P[2 * m + 1] = p.y;
      m++;
    }
  }
  // Deterministic Fisher-Yates shuffle (Numerical Recipes LCG, fixed seed).
  let seed = 0x2545f491;
  for (let i = n - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((seed / 4294967296) * (i + 1));
    const a = 2 * i;
    const b = 2 * j;
    let t = P[a];
    P[a] = P[b];
    P[b] = t;
    t = P[a + 1];
    P[a + 1] = P[b + 1];
    P[b + 1] = t;
  }

  let cx = P[0];
  let cy = P[1];
  let cr = 0;
  for (let i = 1; i < n; i++) {
    const ix = 2 * i;
    const px = P[ix];
    const py = P[ix + 1];
    if (Math.hypot(px - cx, py - cy) <= cr + 1e-8) continue;
    // Smallest circle of points 0..i-1 with point i on its boundary.
    cx = px;
    cy = py;
    cr = 0;
    for (let j = 0; j < i; j++) {
      const jx = 2 * j;
      const qx = P[jx];
      const qy = P[jx + 1];
      if (Math.hypot(qx - cx, qy - cy) <= cr + 1e-8) continue;
      // Smallest circle of points 0..j-1 with points i and j on its boundary: start from their diameter.
      cx = (px + qx) / 2;
      cy = (py + qy) / 2;
      cr = Math.hypot(qx - px, qy - py) / 2;
      for (let k = 0; k < j; k++) {
        const kx = 2 * k;
        const sx = P[kx];
        const sy = P[kx + 1];
        if (Math.hypot(sx - cx, sy - cy) <= cr + 1e-8) continue;
        // Circle through i, j, k (same formulas as the former recursive circleOf).
        const d = 2 * (px * (qy - sy) + qx * (sy - py) + sx * (py - qy));
        if (Math.abs(d) < 1e-12) {
          cx = (px + qx) / 2;
          cy = (py + qy) / 2;
          cr = Math.hypot(qx - px, qy - py) / 2;
        } else {
          const p2 = px * px + py * py;
          const q2 = qx * qx + qy * qy;
          const s2 = sx * sx + sy * sy;
          cx = (p2 * (qy - sy) + q2 * (sy - py) + s2 * (py - qy)) / d;
          cy = (p2 * (sx - qx) + q2 * (px - sx) + s2 * (qx - px)) / d;
          cr = Math.hypot(px - cx, py - cy);
        }
      }
    }
  }
  return { cx, cy, r: cr };
}

/** Endpoints, and the crown of a curved arc. A minor arc lies inside these. */
export function arcExtremes(s, dtheta) {
  const th = Number(dtheta) || 0;
  const len = Number(s) || 0;
  const end = arcIface(len, dtheta);
  const pts = [
    { x: 0, y: 0 },
    { x: end.dx, y: end.dy },
  ];
  if (Math.abs(th) >= 1e-9) {
    const mid = arcIface(len / 2, (Number(dtheta) || 0) / 2);
    pts.push({ x: mid.dx, y: mid.dy });
  }
  return pts;
}

function placePoint(p, pose) {
  const q = pose3(pose);
  const c = Math.cos(q[2]);
  const s = Math.sin(q[2]);
  return {
    x: q[0] + c * p.x - s * p.y,
    y: q[1] + s * p.x + c * p.y,
  };
}

/** Rotation center of one rigid step, or null if the step is a translation. */
export function stepCenter(iface) {
  const p = pose3(iface);
  const th = p[2];
  if (Math.abs(Math.sin(th / 2)) < 1e-9) return null;
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  const a = 1 - cos;
  const det = a * a + sin * sin;
  return {
    x: (a * p[0] - sin * p[1]) / det,
    y: (sin * p[0] + a * p[1]) / det,
  };
}

const EMPTY_CIRCLE = { cx: 0, cy: 0, r: 0 };

function toLocal(x, y, pose) {
  const p = pose3(pose);
  const th = -p[2];
  const dx = x - p[0];
  const dy = y - p[1];
  const c = Math.cos(th);
  const s = Math.sin(th);
  return { x: c * dx - s * dy, y: s * dx + c * dy };
}

function fromLocal(hit, pose, s0) {
  const p = pose3(pose);
  const c = Math.cos(p[2]);
  const s = Math.sin(p[2]);
  return {
    x: p[0] + c * hit.x - s * hit.y,
    y: p[1] + s * hit.x + c * hit.y,
    heading: p[2] + hit.heading,
    s: s0 + hit.s,
    dist: hit.dist,
    block: hit.block,
  };
}

/**
 * Algebraic area of one arc drawn from the origin, heading 0.
 * ½ ∫ x dy − y dx = (R²/2) (θ − sin θ), with R = s/θ.
 */
export function arcArea(s, dtheta) {
  const th = Number(dtheta) || 0;
  if (Math.abs(th) < 1e-12 || Math.abs(s) < 1e-12) return 0;
  const R = s / th;
  return 0.5 * R * R * (th - Math.sin(th));
}

export class Block {
  /**
   * @param {string} type
   * @param {{id?: string, name?: string}} [fields]
   */
  constructor(type, fields = {}) {
    if (!fields || typeof fields !== "object") fields = {};
    this.type = type;
    this.id = fields.id || uid(type);
    this.name = fields.name || "";
    // v109b: lazy caches of the default context (null until asked), see _cacheable
    this._bound = null;
    this._iface = null;
    this._len = null;
    this._area = null;
    this._arcCount = null;
  }

  /** v107h: nothing is memoized any more; v109b: clears the lazy caches (call after changing a block's content). */
  invalidate() {
    if (Object.isFrozen(this)) return;
    this._bound = null;
    this._iface = null;
    this._len = null;
    this._area = null;
    this._arcCount = null;
  }

  /** v109b: cache only default-context results, and never write into a frozen (preloaded) block. */
  _cacheable(ctx) {
    return !ctx.reverse && !ctx.mirror && ctx.scale === 1 && ctx.offset === 0 && !ctx.paint && !Object.isFrozen(this);
  }

  /** v109b: is ctx (possibly undefined / partial) the default walk context? */
  static _isDefault(ctx) {
    return !ctx || (!ctx.reverse && !ctx.mirror && (ctx.scale === undefined || ctx.scale === 1) && !ctx.offset && !ctx.paint);
  }

  /** @returns {[number, number, number, number]} [dx, dy, Δθ, Δz] in radians / mm */
  interface(ctx = {}) {
    if (this._iface !== null && Block._isDefault(ctx)) { const f = this._iface; return [f[0], f[1], f[2], f[3]]; }
    ctxDepth++;
    try {
      const c = ownCtx(ctx);
      return withPose((o) => {
        this.ifaceInto(c, o);
        if (this._iface === null && this._cacheable(c)) this._iface = [o.x, o.y, o.th, o.z];
        return [o.x, o.y, o.th, o.z];
      });
    } finally { ctxDepth--; }
  }

  /** Interface written into `out` (Pose); ctx must be owned/normalized. Returns out. */
  ifaceInto(ctx, out) {
    const f = this._iface;
    if (f !== null && !ctx.reverse && !ctx.mirror && ctx.scale === 1 && ctx.offset === 0 && !ctx.paint) return out.init(f[0], f[1], f[2], f[3]);
    if (posePool === null) posePool = [];
    poseDepth++;
    try {
      const o = this.computeInterface(ctx, out);
      const r = o === out ? out : out.init(o);
      if (this._iface === null && this._cacheable(ctx)) this._iface = [r.x, r.y, r.th, r.z];
      return r;
    } finally { poseDepth--; }
  }

  /** Length with an owned ctx copy (wrappers mutate it). */
  length(ctx = {}) {
    if (this._len !== null && Block._isDefault(ctx)) return this._len;
    ctxDepth++;
    try {
      const c = ownCtx(ctx);
      const v = this.computeLength(c);
      if (this._len === null && this._cacheable(c)) this._len = v;
      return v;
    } finally { ctxDepth--; }
  }

  /**
   * Pose at arc length `s` along this block, written into `out`.
   * Uses the block's period so a long distance costs one period walk
   * plus a divmod, not a walk of the whole distance. `out` is returned.
   * @param {number} s
   * @param {Array|Float64Array} out length ≥ 3
   */
  poseAt(s, out, ctx = {}) {
    const L = this.length(ctx);
    if (!(L > 0) || s <= 0) {
      out[0] = 0;
      out[1] = 0;
      out[2] = 0;
      return out;
    }
    const q = Math.floor(s / L);
    const r = s - q * L;
    ctxDepth++;
    const cc = ownCtx(ctx);
    let p;
    try {
    p = withPose((acc) => {
      const t = tmpPose();
      this.ifaceInto(cc, t);
      const one = tmpPose2().init(t);
      if (q > 0) repeatInto(acc.init(), one, q); else acc.init();
      if (r > 1e-12) {
        let walked = 0;
        for (const [ss, da] of this.arcs(cc)) {
          const len = Math.abs(ss);
          const next = walked + len;
          if (len < 1e-12) {
            if (walked >= r) break;
            acc.addArc(0, da);
          } else if (next >= r) {
            const f = (r - walked) / len;
            acc.addArc(ss * f, da * f);
            break;
          } else {
            acc.addArc(ss, da);
          }
          walked = next;
        }
      }
      return [acc.x, acc.y, acc.th];
    });
    } finally { ctxDepth--; }
    out[0] = p[0];
    out[1] = p[1];
    out[2] = p[2];
    return out;
  }



  computeInterface(_ctx) {
    return { ...IFACE0 };
  }


  computeLength(_ctx) {
    let n = 0;
    for (const [s] of this.arcs(_ctx)) n += Math.abs(s);
    return n;
  }

  /**
   * Algebraic area of the walked path (open or closed). Lazy.
   * Scale contributes k², mirror and reverse contribute a sign,
   * a closed repeat contributes n times. Not asked for on every paint.
   */
  area(ctx = {}) {
    if (this._area !== null && Block._isDefault(ctx)) return this._area;
    const c = walkCtx(ctx);
    const v = this.computeArea(c);
    if (this._area === null && this._cacheable(c)) this._area = v;
    return v;
  }

  computeArea(_ctx) {
    return foldArea(this.arcs(_ctx));
  }

  /** Leaf count without retaining the rows. */
  arcCount(ctx = {}) {
    if (this._arcCount !== null && Block._isDefault(ctx)) return this._arcCount;
    const c = walkCtx(ctx);
    const v = this.computeArcCount(c);
    if (this._arcCount === null && this._cacheable(c)) this._arcCount = v;
    return v;
  }

  computeArcCount(_ctx) {
    let n = 0;
    for (const _row of this.arcs(_ctx)) n += 1;
    return n;
  }

  /**
   * @param {{reverse?: boolean, mirror?: boolean, scale?: number, offset?: number, k?: number}} [_ctx]
   * @returns {Generator<[number, number, object]>}
   */
  *arcs(_ctx = {}) {}

  /**
   * Window of this block from arc length `from` to `to`, wrapping at the
   * period. Same rows as `slice(this, from, to).arcs()`, without allocating
   * a Slice.
   *
   * If `row` is an array it is filled and yielded on every step (one
   * object for the whole window). Otherwise each yield is a fresh array.
   * @param {number} from
   * @param {number} to
   * @param {object} [ctx]
   * @param {Array} [row] optional reusable [s, Δθ, extra]
   */
  *arcsSlice(from, to, ctx = {}, row) {
    const a = Number(from) || 0;
    const b = Number(to);
    if (!(b > a)) return;
    const L = this.length(ctx);
    if (!(L > 0)) return;
    const reuse = row && typeof row.length === "number";
    const out = reuse ? row : [0, 0];
    let remaining = b - a;
    let pos = a % L;
    if (pos < 0) pos += L;
    let wrapped = false;
    while (remaining > 1e-12) {
      const end = pos + remaining;
      const before = remaining;
      let acc = 0;
      for (const src of this.arcs(ctx, out)) {
        const s = src[0];
        const da = src[1];
        const extra = src[2];
        const len = Math.abs(s);
        const next = acc + len;
        if (len < 1e-12) {
          if (acc >= pos && acc <= end) yield out;
        } else if (next > pos && acc < end) {
          const u = Math.max(0, pos - acc);
          const v = Math.min(len, end - acc);
          const f = (v - u) / len;
          if (f > 1e-12) {
            out[0] = s * f;
            out[1] = da * f;
            out[2] = extra || undefined;
            yield out;
            remaining -= v - u;
          }
        }
        acc = next;
        if (acc >= end) break;
      }
      if (wrapped && !(remaining < before)) return;
      pos = 0;
      wrapped = true;
    }
  }

  /** Enclosing circle in this block's frame. `{ cx, cy, r }`. */
  bound(ctx = {}) {
    const k = this._bound;
    if (k !== null && Block._isDefault(ctx)) return { cx: k.cx, cy: k.cy, r: k.r };
    const c = walkCtx(ctx);
    const b = this.computeBound(c);
    if (this._bound === null && this._cacheable(c)) this._bound = { cx: b.cx, cy: b.cy, r: b.r };
    return b;
  }

  computeBound(ctx) {
    return mec(this.extremes(ctx));
  }

  /**
   * Streaming bounds with O(1) accumulator memory: exact axis-aligned box and an approximate
   * enclosing circle. See streamBound(). Use bound() for the minimum circle (Welzl).
   */
  boundStream(ctx = {}) {
    return streamBound(this, ctx);
  }

  /** Points that can lie on the minimum circle: junctions and arc crowns. */
  extremes(ctx = {}) {
    const pts = [];
    let pose = { ...IFACE0 };
    for (const [s, da] of this.arcs(ctx)) {
      for (const p of arcExtremes(s, da)) pts.push(placePoint(p, pose));
      pose = composeIface(pose, arcIface(s, da));
    }
    return pts;
  }

  get center() {
    const b = this.bound();
    return { x: b.cx, y: b.cy };
  }

  get radius() {
    return this.bound().r;
  }

  /**
   * Nearest point on the walked path. Prunes with the enclosing circle.
   * @returns {{x: number, y: number, heading: number, s: number, dist: number, block: Block}}
   */
  nearest(x, y, ctx = {}) {
    return this._nearest(x, y, walkCtx(ctx), 0);
  }

  _nearest(x, y, ctx, s0) {
    const b = this.bound(ctx);
    if (Math.hypot(x - b.cx, y - b.cy) - b.r >= 1e12) return null;
    let best = null;
    let pose = { ...IFACE0 };
    let acc = s0;
    for (const [s, da] of this.arcs(ctx)) {
      const local = toLocal(x, y, pose);
      const hit = nearestOnArc(s, da, local.x, local.y);
      const placed = fromLocal({ ...hit, block: this }, pose, acc);
      if (!best || placed.dist < best.dist) best = placed;
      pose = composeIface(pose, arcIface(s, da));
      acc += Math.abs(s);
    }
    return best;
  }
  turtlePath(ctx = {}) {
    const out = [];
    for (const [s, da] of this.arcs(ctx)) out.push([s, da]);
    return out;
  }

  extra() {
    return { block: this.name || this.id, type: this.type };
  }

  /**
   * Paint this block sets, or null. Cached once; not rebuilt per yield.
   * A child with no paint returns the parent object (same reference).
   * A child with paint merges onto the parent once per parent reference.
   */
  paintObject(parent) {
    // v107h: no Map per block; only a merged object is kept (one field pair, last parent)
    const own = this._ownPaint || null;
    if (!own) return parent || null;
    if (!parent) return own;
    if (this._pp !== parent) { this._pp = parent; this._pr = { ...parent, ...own }; }
    return this._pr;
  }

  describe() {
    const I = pose3(this.interface());
    const nm = this.name ? ` ${this.name}` : "";
    return `${this.type}${nm}  Δ=(${fmt(I[0])}, ${fmt(I[1])}, ${fmt(I[3])})  Δθ=${fmt(I[2])}  L=${fmt(this.length())}`;
  }
}

function fmt(n) {
  if (!Number.isFinite(n)) return "?";
  const a = Math.abs(n);
  if (a >= 100) return n.toFixed(1);
  if (a >= 1) return n.toFixed(2);
  return n.toFixed(3);
}

function nearestOnArc(s, dtheta, x, y) {
  const th = Number(dtheta) || 0;
  const len = Number(s) || 0;
  if (Math.abs(th) < 1e-12) {
    const denom = Math.abs(len) < 1e-12 ? 1 : len;
    let t = x / denom;
    t = Math.max(0, Math.min(1, t));
    const px = t * len;
    return { x: px, y: 0, heading: 0, s: Math.abs(px), dist: Math.hypot(x - px, y) };
  }
  const R = len / th;
  let a = Math.atan2(-(y - R), x) + Math.PI / 2;
  const turns = Math.round((th / 2 - a) / (2 * Math.PI));
  a += turns * 2 * Math.PI;
  const lo = Math.min(0, th);
  const hi = Math.max(0, th);
  if (a < lo) a = lo;
  if (a > hi) a = hi;
  const px = R * Math.sin(a);
  const py = R * (1 - Math.cos(a));
  const f = th === 0 ? 0 : a / th;
  return {
    x: px,
    y: py,
    heading: f * (Number(dtheta) || 0),
    s: Math.abs(f * len),
    dist: Math.hypot(x - px, y - py),
  };
}

function foldArea(rows) {
  let acc = { dx: 0, dy: 0, dtheta: 0, area: 0 };
  for (const [s, da] of rows) {
    const I = arcIface(s, da);
    const area = arcArea(s, da);
    acc = appendArea(acc, I, area);
  }
  return acc.area;
}

function appendArea(acc, iface, area) {
  const a = pose3(acc);
  const b = pose3(iface);
  const c = Math.cos(a[2]);
  const s = Math.sin(a[2]);
  const dx = c * b[0] - s * b[1];
  const dy = s * b[0] + c * b[1];
  const cross = 0.5 * (a[0] * dy - a[1] * dx);
  const next = composeIface(a, b);
  return { ...next, area: acc.area + area + cross };
}

/** Leaf arc. Straight when Δθ = 0; hinge when s = 0. */
export class Arc extends Block {
  /**
   * @param {number} s arc length
   * @param {number} dtheta turn in degrees
   * @param {{stroke?: string, width?: number, fill?: string}} [fields]
   */
  constructor(s, dtheta, fields = {}) {
    super("arc", fields);
    this.s = Number(s) || 0;
    this.dtheta = Number(dtheta) || 0;
    this._ownPaint = ownPaint(fields);
  }

  computeInterface(ctx, out) {
    if (EMIT === null) EMIT = {};
    const row = emitArc(this.s, this.dtheta, ctx, EMIT);
    const paint = this.paintObject(ctx.paint);
    let dz = paint && paint.dz != null ? paint.dz : 0;
    if (ctx.reverse) dz = -dz;
    const ang = Number(row.dtheta) || 0;
    const half = ang / 2;
    const chord = Number(row.s) * sinc(half);
    return out.init(chord * Math.cos(half), chord * Math.sin(half), ang, Number(dz) || 0);
  }

  computeLength(ctx) {
    return Math.abs(emitArc(this.s, this.dtheta, ctx).s);
  }

  computeArea(ctx) {
    const row = emitArc(this.s, this.dtheta, ctx);
    return arcArea(row.s, row.dtheta);
  }

  computeArcCount(_ctx) {
    return 1;
  }

  computeBound(ctx) {
    const row = emitArc(this.s, this.dtheta, ctx);
    return arcBound(row.s, row.dtheta);
  }

  _nearest(x, y, ctx, s0) {
    const row = emitArc(this.s, this.dtheta, ctx);
    const hit = nearestOnArc(row.s, row.dtheta, x, y);
    return { ...hit, s: s0 + hit.s, block: this };
  }

  *arcs(ctx = {}, row) {
    const reuse = row && typeof row.length === "number";
    const out = reuse ? row : [0, 0, undefined];
    const e = emitArc(this.s, this.dtheta, ctx, out._emit || (out._emit = {}));
    out[0] = e.s;
    out[1] = e.dtheta;
    let extra = this.paintObject(ctx.paint) || undefined;
    if (extra && ctx.reverse) extra = flipGradients(extra);
    out[2] = extra;
    yield out;
  }
}

function nearestPlaced(best, hit, pose) {
  const placed = fromLocal(hit, pose, 0);
  placed.s = hit.s;
  return !best || placed.dist < best.dist ? placed : best;
}

function seqExtremes(seq, ctx) {
  const pts = [];
  let pose = { ...IFACE0 };
  for (const child of seq._kids(ctx)) {
    for (const p of child.extremes(ctx)) pts.push(placePoint(p, pose));
    pose = composeIface(pose, child.interface(ctx));
  }
  return pts;
}

/** Concatenate children as one relative walk (tape `cat`). */
export class Seq extends Block {
  /** @param {Block[]} items */
  constructor(items = [], fields = {}) {
    super("seq", fields);
    this.items = items.map(asBlock);
  }

  /**
   * PLANNING children (interface / length / area / bound / nearest): every placeat(target, block) is replaced
   * by its predicted pen-up travel followed by the block (see _planKids). The walk itself (arcs) does not use
   * this: it travels from the head's actual, tracked pose (_walkPlaced).
   */
  _kids(ctx) {
    const c = ctx;
    // v108o: a seq with atato children resolves them from the running pose first (forward order), then reverses
    const items = this._hasAtaTo() ? this._ataKids(this._hasPlaceat()) : this._hasPlaceat() ? this._planKids(c) : this.items;
    return c.reverse ? items.slice().reverse() : items;
  }

  /** v108o: any atato(...) child? */
  _hasAtaTo() {
    for (let i = 0; i < this.items.length; i++) if (this.items[i] instanceof AtaTo) return true;
    return false;
  }

  /**
   * v108o: forward children with every atato(to, ...) replaced by ata(p, to, ...) from the running pose p of this
   * seq's frame (starts at [0, 0, 0]). withPlaceat: placeat children become predicted travel + block, as in
   * _planKids; otherwise (reverse walk of a placeat seq) a placeat becomes its block without the travel, and p jumps to its destination.
   */
  _ataKids(withPlaceat) {
    const ctx = walkCtx({});
    const out = [];
    const p = [0, 0, 0, 0];
    for (const b of this.items) {
      let kid = b;
      if (b instanceof PlaceAt) {
        const dest = b.destPlain();
        if (dest[3] == null) dest[3] = p[3];
        kid = b.of; // reverse walk of a placeat seq: the block without its travel
        if (withPlaceat) {
          const tr = travelBlock(p, dest);
          if (tr) out.push(tr);
        }
        p[0] = dest[0]; p[1] = dest[1]; p[2] = dest[2]; p[3] = dest[3];
      } else if (b instanceof AtaTo) {
        kid = b.resolve(p);
      }
      out.push(kid);
      composeInto(p, p, (b instanceof PlaceAt && !withPlaceat ? b.of : kid).interface(ctx));
    }
    return out;
  }

  /** v107: any placeat(pose, block) child? (cached; scripts may push items after construction) */
  _hasPlaceat() {
    if (this._gn !== this.items.length) {
      this._gn = this.items.length;
      this._gk = null;
      this._gl = -1;
      for (let i = 0; i < this.items.length; i++) if (this.items[i] instanceof PlaceAt) this._gl = i;
      this._g = this._gl >= 0;
    }
    return this._g;
  }

  /**
   * v107: the planning list: each placeat(target, block) becomes a zero-width pen-up travel (Arc leaves) from
   * the PREDICTED running pose p (the seq starts at [0, 0, 0, 0]; predictions are children's interface() /
   * endPose()) to target ∘ start of its block, then the block. Only used where a size is needed up front; a
   * block that ends elsewhere than it predicts (e.g. an early break) makes these predictions, not the walk, wrong.
   */
  _planKids(c) {
    const paint = c.paint || null;
    if (this._gk && this._gp === paint) return this._gk;
    const ctx = walkCtx({ paint });
    const out = [];
    const p = [0, 0, 0, 0];
    for (const b of this.items) {
      let kid = b;
      if (b instanceof PlaceAt) {
        kid = b.of;
        const dest = b.destPlain();
        if (dest[3] == null) dest[3] = p[3];
        const tr = travelBlock(p, dest);
        if (tr) out.push(tr);
        p[0] = dest[0]; p[1] = dest[1]; p[2] = dest[2]; p[3] = dest[3];
      }
      out.push(kid);
      const z0 = p[3];
      composeInto(p, p, kid.interface(ctx));
      if (typeof kid.endPose === "function") {
        const e = kid.endPose(z0);
        if (e && e[3] != null) p[3] = e[3];
      }
    }
    this._gk = out;
    this._gp = paint;
    return out;
  }

  computeInterface(ctx, out) {
    const t = tmpPose();
    out.init();
    for (const child of this._kids(ctx)) {
      child.ifaceInto(ctx, t);
      out.add(t);
    }
    return out;
  }

  computeLength(ctx) {
    let n = 0;
    for (const child of this._kids(ctx)) n += child.length(ctx);
    return n;
  }

  computeArea(ctx) {
    let acc = { dx: 0, dy: 0, dtheta: 0, area: 0 };
    for (const child of this._kids(ctx)) {
      acc = appendArea(acc, child.interface(ctx), child.area(ctx));
    }
    return acc.area;
  }

  computeArcCount(ctx) {
    let n = 0;
    for (const child of this._kids(ctx)) n += child.arcCount(ctx);
    return n;
  }

  *arcs(ctx = {}, row) {
    const c = walkCtx(ctx);
    const out = row && typeof row.length === "number" ? row : [0, 0];
    if (this._hasPlaceat()) {
      yield* this._walkPlaced(c, out);
      return;
    }
    for (const child of this._kids(c)) yield* child.arcs(c, out); // v108o: resolves atato children
  }

  /**
   * v107: the walk of a seq that has placeat children. The seq keeps the ACTUAL pose of the head
   * tr = [x, y, θ, z] in its own frame (it starts at [0, 0, 0, ctx.z0], i.e. the frame of the first row),
   * integrated from every row the children really yield (trackRow). At a placeat(target, block) it travels
   * (pen up, travelRows) from tr to target ∘ start of the block and then walks the block, so a child that
   * ends elsewhere than its interface() says (an early break) is accounted for. Tracking stops after the
   * last placeat (nothing needs it later); nothing is tracked, and no pre-pass is run, in a seq without placeat.
   * Scale / mirror: the target is scaled / mirrored like the rows (the whole seq stays rigid under outer
   * placement). LIMITS: under reverse the head's position is not known (rows play last to first), so the
   * travel is skipped and the blocks are just played in reverse order; offset is ignored for the travel;
   * a nested placeat-seq starts from z = ctx.z0 (set by an enclosing placeat-seq, else 0).
   */
  *_walkPlaced(c, out) {
    const items = this.items, n = items.length;
    if (c.reverse) {
      if (this._hasAtaTo()) { // v108o: resolved atato connectors, played last to first (placeat travels skipped, as below)
        const kids = this._ataKids(false);
        for (let i = kids.length - 1; i >= 0; i--) yield* kids[i].arcs(c, out);
        return;
      }
      for (let i = n - 1; i >= 0; i--) yield* (items[i] instanceof PlaceAt ? items[i].of : items[i]).arcs(c, out);
      return;
    }
    const last = this._gl;
    const tr = [0, 0, 0, c.z0];
    const from = [0, 0, 0, 0], to = [0, 0, 0, 0];
    const trow = [0, 0, undefined], tex = {};
    let live = true;
    for (let i = 0; i < n; i++) {
      const b = items[i];
      let kid = b;
      if (b instanceof PlaceAt) {
        kid = b.of;
        b.destPlain(to);
        const k = c.scale;
        to[0] *= k; to[1] *= k;
        if (c.mirror) { to[1] = -to[1]; to[2] = -to[2]; }
        from[0] = tr[0]; from[1] = tr[1]; from[2] = tr[2]; from[3] = tr[3];
        for (const r of travelRows(from, to, tex, trow)) {
          if (i !== last) trackRow(tr, r);
          yield r;
        }
        if (i === last) { live = false; tr[3] = from[3]; }
      }
      c.z0 = tr[3];
      if (b instanceof AtaTo) kid = b.resolve(tr); // v108o: connect from the head's actual pose
      if (live) for (const r of kid.arcs(c, out)) { trackRow(tr, r); yield r; }
      else yield* kid.arcs(c, out);
    }
  }

  computeBound(ctx) {
    // v109b: without offset, enclose the children's (cached) bounding circles instead of all leaf points
    if (!ctx.reverse && !ctx.mirror && ctx.scale === 1 && ctx.offset === 0 && !this._hasAtaTo()) {
      let acc = null;
      let pose = { ...IFACE0 };
      for (const child of this._kids(ctx)) {
        acc = encloseCircles(acc, placeCircle(child.bound(ctx), pose));
        pose = composeIface(pose, child.interface(ctx));
      }
      return acc || { cx: 0, cy: 0, r: 0 };
    }
    return mec(seqExtremes(this, ctx));
  }

  extremes(ctx = {}) {
    return seqExtremes(this, ctx);
  }

  _nearest(x, y, ctx, s0) {
    let best = null;
    let pose = { ...IFACE0 };
    let acc = s0;
    for (const child of this._kids(ctx)) {
      const b = placeCircle(child.bound(ctx), pose);
      const bestDist = best ? best.dist : Infinity;
      if (Math.hypot(x - b.cx, y - b.cy) - b.r < bestDist) {
        const local = toLocal(x, y, pose);
        const hit = child._nearest(local.x, local.y, walkCtx(ctx), acc);
        if (hit) best = nearestPlaced(best, hit, pose);
      }
      pose = composeIface(pose, child.interface(ctx));
      acc += child.length(ctx);
    }
    return best;
  }
}

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * v108a: reusable arc-tangent-arc connector. An Ata is a Seq of 3 pre-allocated Arcs; init(from, to, r0, r1, rt, extra)
 * rewrites those Arcs in place, so one Ata can stand for every spoke of a SpokeMesh.
 * ata(from, to, r0, r1, rt, extra) is new Ata().init(...). children is an alias of the Seq's items.
 */
export class Ata extends Seq {
  constructor(fields = {}) {
    super([new Arc(0, 0), new Arc(0, 0), new Arc(0, 0)], fields);
    this.children = this.items;
  }

  /** v109c: Ata is re-initialized in place (init) and reused, so its results must not be cached. */
  _cacheable(_ctx) {
    return false;
  }

  /**
   * Arc, tangent, arc from pose 'from' to pose 'to' (written in the start frame). r0 and r1 are signed radii
   * (positive = left); rt curves the tangent (omitted or +/-Infinity: straight). Returns this, or a Paint of this
   * when extra sets a paint field (stroke, width, ...), exactly like ata() did.
   */
  init(from, to, r0, r1, rt, extra) {
    return ataInto(this, from, to, r0, r1, rt, extra);
  }
}

/**
 * v108o: atato(to, r0, r1, rt, extra) — the ata connector from the CURRENT pose of the enclosing seq (its own
 * frame, which starts at [0, 0, 0]) to the pose `to` in that same frame: the seq replaces it by
 * ata(running pose, to, r0, r1, rt, extra) while it plans or walks (Seq._ataKids). Walked on its own it
 * connects [0, 0, 0] to `to`. Saves an interface() call to find where the path is now.
 */
// N22: shared delegation for blocks resolved to one child.
class SoloBlock extends Block {
  computeInterface(ctx, out) { return this._solo().ifaceInto(ctx, out); }
  computeLength(ctx) { return this._solo().length(ctx); }
  computeArea(ctx) { return this._solo().area(ctx); }
  computeArcCount(ctx) { return this._solo().arcCount(ctx); }
  computeBound(ctx) { return this._solo().bound(ctx); }
  extremes(ctx = {}) { return this._solo().extremes(ctx); }
  _nearest(x, y, ctx, s0) { return this._solo()._nearest(x, y, ctx, s0); }
  *arcs(ctx = {}, row) { yield* this._solo().arcs(ctx, row); }
}

export class AtaTo extends SoloBlock {
  constructor(to, r0, r1, rt, extra) {
    super("atato");
    this.to = to == null ? [0, 0, 0] : to;
    this.r0 = r0; this.r1 = r1; this.rt = rt; this.extra = extra;
  }

  /** the connector from pose `from` (frame of the enclosing seq) to this.to */
  resolve(from) {
    return new Ata().init(from, this.to, this.r0, this.r1, this.rt, this.extra);
  }

  _solo() {
    return this._s || (this._s = this.resolve([0, 0, 0, 0]));
  }

}

export function atato(to, r0, r1, rt, extra) {
  return new AtaTo(to, r0, r1, rt, extra);
}

/**
 * v107: placeat([x, y, θ, z?], block) — print block with its origin placed at the pose [x, y, θ] of the
 * ENCLOSING seq's own frame (the seq starts at [0, 0, 0]); z (optional) is the absolute nozzle height of the
 * travel: higher → Z up first, lower → Z down last, null keeps the current z. When the walk reaches it, the seq
 * travels (pen up, same style as v106) from the head's actual tracked pose to pose ∘ startPoseOf(block), then
 * walks the block (see Seq._walkPlaced). Replaces v106's goto (removed: it looked like a turtle move).
 * Walked on its own (not inside a seq) it behaves like seq(placeat(...)): the travel starts at [0, 0, 0].
 */
export class PlaceAt extends SoloBlock {
  constructor(at, of, fields = {}) {
    super("placeat", fields);
    const a = at == null ? [0, 0, 0] : at;
    const q = pose3(a);
    const z = typeof a.length === "number" ? a[3] : (a.z ?? a.dz);
    this.at = [q[0], q[1], q[2], z == null ? null : Number(z)];
    this.of = asBlock(of);
  }

  /** at ∘ startPoseOf(of) in the plain frame: [x, y, θ, z | null] written into out (default: new array). */
  destPlain(out = [0, 0, 0, 0]) {
    const t = this.at, st = startPoseOf(this.of);
    composeInto(out, [t[0], t[1], t[2], 0], [st[0], st[1], st[2], 0]);
    out[3] = t[3];
    return out;
  }

  _solo() {
    return this._s || (this._s = new Seq([this]));
  }
}

/** v108: one pose? A Pose, [x, y, θ, z?], or {x|dx, y|dy, …}. */
function isPoseArg(x) {
  if (x instanceof Pose) return true;
  if (Array.isArray(x)) return x.length >= 2 && typeof x[0] === "number";
  return !!x && typeof x === "object" && typeof x.length !== "number"
    && (typeof x.x === "number" || typeof x.dx === "number");
}

/** v108: pose argument → [x, y, θ, z | null] (z null = keep the current height). */
function poseArg(p) {
  if (p == null) return [0, 0, 0, null];
  if (p instanceof Pose) return [p.x, p.y, p.th, p.z];
  const q = pose3(p);
  const z = typeof p.length === "number" ? p[3] : (p.z ?? p.dz);
  return [q[0], q[1], q[2], z == null ? null : Number(z)];
}

/** v108: P ∘ S. The z of the result is S's z when S sets one, else P's. */
function composeAt(P, S) {
  const out = [0, 0, 0, 0];
  composeInto(out, [P[0], P[1], P[2], 0], [S[0], S[1], S[2], 0]);
  out[3] = S[3] != null ? S[3] : P[3];
  return out;
}

/** v108: place one pose. Nested placeat(P, placeat(S, b)) collapses to placeat(P ∘ S, b). */
function placeOne(at, b) {
  if (b instanceof PlaceAt) return placeOne(composeAt(at, b.at), b.of);
  if (b instanceof Seq && b.items.length && b.items.every((k) => k instanceof PlaceAt)) {
    return new Seq(b.items.map((k) => placeOne(composeAt(at, k.at), k.of)));
  }
  return new PlaceAt(at, b);
}

/**
 * v108: placeat(poses, block).
 * poses: one pose (Pose or [x, y, θ, z?]), an array of poses, a reusable iterable of poses, or a
 * function returning one. A one-shot iterator (generator object) throws TypeError.
 * One pose → PlaceAt, which only records at ∘ start(block); the single pen-up travel is emitted by the
 * enclosing Seq while it walks (from the tracked head pose), or from the frame origin when walked alone.
 * Several poses → Seq of placed copies.
 */
export function placeat(at, block) {
  const b = asBlock(block);
  if (typeof at === "function") at = at();
  if (isPoseArg(at) || at == null) return placeOne(poseArg(at), b);
  if (typeof at[Symbol.iterator] !== "function") throw new TypeError("placeat: expected a pose, poses, or a function returning poses");
  if (at[Symbol.iterator]() === at) throw new TypeError("placeat: one-shot iterator; pass a reusable iterable or a function returning one");
  const copies = [];
  for (const p of at) copies.push(placeOne(poseArg(p), b));
  return copies.length === 1 ? copies[0] : new Seq(copies);
}

/** v108: nx × ny grid, spacing dx / dy, serpentine order (rows alternate direction). */
export function grid(nx, ny, dx, dy) {
  nx = Math.max(0, Math.floor(Number(nx) || 0));
  ny = Math.max(0, Math.floor(Number(ny) || 0));
  const out = [];
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const ii = j & 1 ? nx - 1 - i : i;
      out.push([ii * dx, j * dy, 0]);
    }
  }
  return out;
}

/** v108: hexagonal grid, n rings around the centre (1 + 3n(n+1) poses), neighbour distance pitch. */
export function hexGrid(n, pitch) {
  n = Math.max(0, Math.floor(Number(n) || 0));
  const out = [[0, 0, 0]];
  const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]]; // axial (q, r) neighbours
  for (let k = 1; k <= n; k++) {
    let q = -k, r = k; // corner: k steps along dirs[4]
    for (let side = 0; side < 6; side++) {
      for (let step = 0; step < k; step++) {
        out.push([pitch * (q + r / 2), pitch * (Math.sqrt(3) / 2) * r, 0]);
        q += dirs[side][0]; r += dirs[side][1];
      }
    }
  }
  return out;
}

/** v108: n poses on a circle of radius R, starting at angle 0. {rotate: true} turns each pose to point outward; a number adds that heading (radians). */
export function ring(n, R, opts = {}) {
  n = Math.max(0, Math.floor(Number(n) || 0));
  const rot = opts ? opts.rotate : false;
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = n ? (i * TAU) / n : 0;
    let th = 0;
    if (rot === true) th = a;
    else if (typeof rot === "number") th = a + rot;
    out.push([R * Math.cos(a), R * Math.sin(a), th]);
  }
  return out;
}

/**
 * v107: advance the tracked head pose tr = [x, y, θ, z] by one row [s, dθ, extra]: the arc's chord, then
 * z = extra.z (absolute) when set, else z + extra.dz (same rule as gcode.js). Allocation free.
 */
export function trackRow(tr, r) {
  const d = r[1] || 0, h = 0.5 * d, s = r[0];
  const chord = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
  tr[0] += chord * Math.cos(tr[2] + h);
  tr[1] += chord * Math.sin(tr[2] + h);
  tr[2] += d;
  const e = r[2];
  if (e) {
    if (e.z != null) tr[3] = e.z;
    else if (e.dz) tr[3] += e.dz;
  }
}

/**
 * v106: where a part's path starts, relative to the part's own origin: block.start ([x, y, θ, z?]) if set,
 * else block.startPose() (Stack, SpineBrickwork, …), else [0, 0, 0, null]. placeat(target, part)
 * travels to target ∘ start, so the part's origin (e.g. the cookie centroid, the spiral centre) lands
 * on the target.
 */
export function startPoseOf(b) {
  if (b instanceof PlaceAt) return b.destPlain(); // v108: a placed block starts at at ∘ start(of)
  const s = b && b.start;
  if (s && typeof s.length === "number" && s.length >= 2) {
    return [Number(s[0]) || 0, Number(s[1]) || 0, Number(s[2]) || 0, s[3] == null ? null : Number(s[3])];
  }
  if (b && typeof b.startPose === "function") {
    const q = b.startPose();
    return [q[0] || 0, q[1] || 0, q[2] || 0, q[3] == null ? null : q[3]];
  }
  return [0, 0, 0, null];
}

/**
 * v106: zero-width pen-up travel between two poses [x, y, θ, z] of one frame, as relative Arc leaves:
 * Z up first, turn, line, turn, Z down last (extra.z absolute). null when nothing moves.
 */
export function travelBlock(from, to) {
  const f = { width: 0, dw: 0, hl: 0, dhl: 0 };
  const zFrom = from[3], zTo = to[3] == null ? zFrom : to[3];
  const up = zTo > zFrom + 1e-9, down = zTo < zFrom - 1e-9;
  const kids = [];
  if (up) kids.push(new Arc(0, 0, { ...f, z: zTo }));
  const zf = up || down ? { ...f, z: up ? zTo : zFrom } : f;
  const c = Math.cos(from[2]), s = Math.sin(from[2]);
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const rx = c * dx + s * dy, ry = -s * dx + c * dy;
  const len = Math.hypot(rx, ry);
  const dh = wrapAngle(to[2] - from[2]);
  if (len > 1e-9) {
    const aim = Math.atan2(ry, rx);
    kids.push(new Arc(0, aim, zf), new Arc(len, 0, zf), new Arc(0, wrapAngle(dh - aim), zf));
  } else if (Math.abs(dh) > 1e-12) {
    kids.push(new Arc(0, dh, zf));
  }
  if (down) kids.push(new Arc(0, 0, { ...f, z: zTo }));
  return kids.length ? new Seq(kids, { name: "travel" }) : null;
}

/**
 * v107: the same pen-up travel as travelBlock, as a generator of rows [s, dθ, extra] for the walk-time
 * travel of placeat: from → to, [x, y, θ, z] of one frame (to[3] null / undefined keeps z). Z up first, turn,
 * line, turn, Z down last; extra has no z unless z moves (absolute). from is moved to to (θ by the wrapped
 * turn). extra and row are reused for every yielded row.
 */
export function* travelRows(from, to, extra, row) {
  const zFrom = from[3], zTo = to[3] == null ? zFrom : to[3];
  const up = zTo > zFrom + 1e-9, down = zTo < zFrom - 1e-9;
  extra.width = 0; extra.dw = 0; extra.hl = 0; extra.dhl = 0;
  extra.z = up ? zTo : down ? zFrom : undefined;
  row[2] = extra;
  if (up) { row[0] = 0; row[1] = 0; yield row; }
  const c = Math.cos(from[2]), s = Math.sin(from[2]);
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const rx = c * dx + s * dy, ry = -s * dx + c * dy;
  const len = Math.hypot(rx, ry);
  const dh = wrapAngle(to[2] - from[2]);
  if (len > 1e-9) {
    const aim = Math.atan2(ry, rx);
    row[0] = 0; row[1] = aim; yield row;
    row[0] = len; row[1] = 0; yield row;
    row[0] = 0; row[1] = wrapAngle(dh - aim); yield row;
  } else if (Math.abs(dh) > 1e-12) {
    row[0] = 0; row[1] = dh; yield row;
  }
  from[0] = to[0]; from[1] = to[1]; from[2] += dh; from[3] = zTo;
  if (down) { extra.z = zTo; row[0] = 0; row[1] = 0; yield row; }
}

/** Replay the child n times. Implemented as a wrapping slice of n periods. */
export class Repeat extends Block {
  /**
   * @param {Block} of
   * @param {number} n
   */
  constructor(of, n, fields = {}) {
    super("repeat", fields);
    this.of = asBlock(of);
    this.n = Math.max(0, Math.floor(Number(n) || 0));
  }

  /** A slice that covers exactly n periods. Cached per context length. */
  _asSlice(ctx) {
    const L = this.of.length(ctx);
    return new Slice(this.of, 0, this.n * L);
  }

  computeInterface(ctx, out) {
    if (this.n === 0) return out.init();
    if (this.n === 1) return this.of.ifaceInto(ctx, out);
    return this._asSlice(ctx).ifaceInto(ctx, out);
  }

  computeLength(ctx) {
    return this.n * this.of.length(ctx);
  }

  computeArea(ctx) {
    const one = pose3(this.of.interface(ctx));
    const closed = Math.hypot(one[0], one[1]) < 1e-9;
    if (closed) return this.n * this.of.area(ctx);
    let acc = { dx: 0, dy: 0, dtheta: 0, area: 0 };
    const area = this.of.area(ctx);
    for (let i = 0; i < this.n; i++) acc = appendArea(acc, one, area);
    return acc.area;
  }

  computeArcCount(ctx) {
    return this.n * this.of.arcCount(ctx);
  }

  *arcs(ctx = {}) {
    if (this.n === 0) return;
    yield* this._asSlice(ctx).arcs(ctx);
  }

  computeBound(ctx) {
    // v109b: without offset, enclose the placed copies of the child's bounding circle
    if (!ctx.reverse && !ctx.mirror && ctx.scale === 1 && ctx.offset === 0) {
      const cb = this.of.bound(ctx);
      if (this.n <= 1) return cb;
      const one = pose3(this.of.interface(ctx));
      let acc = null;
      let pose = { ...IFACE0 };
      for (let k = 0; k < this.n; k++) {
        acc = encloseCircles(acc, placeCircle(cb, pose));
        pose = composeIface(pose, one);
      }
      return acc;
    }
    const one = pose3(this.of.interface(ctx));
    const childPts = this.of.extremes(ctx);
    if (this.n <= 1) return mec(childPts);
    const O = stepCenter(one);
    const span = this.n * Math.abs(one[2] || 0);
    if (O && span >= TAU - 1e-6) {
      let r = 0;
      for (const p of childPts) r = Math.max(r, Math.hypot(p.x - O.x, p.y - O.y));
      return { cx: O.x, cy: O.y, r };
    }
    const pts = [];
    let pose = { ...IFACE0 };
    for (let k = 0; k < this.n; k++) {
      for (const p of childPts) pts.push(placePoint(p, pose));
      pose = composeIface(pose, one);
    }
    return mec(pts);
  }

  _nearest(x, y, ctx, s0) {
    const one = this.of.interface(ctx);
    const childLen = this.of.length(ctx);
    let best = null;
    let pose = { ...IFACE0 };
    for (let k = 0; k < this.n; k++) {
      const b = placeCircle(this.of.bound(ctx), pose);
      const bestDist = best ? best.dist : Infinity;
      if (Math.hypot(x - b.cx, y - b.cy) - b.r < bestDist) {
        const local = toLocal(x, y, pose);
        const hit = this.of._nearest(local.x, local.y, { ...walkCtx(ctx), k }, s0 + k * childLen);
        if (hit) best = nearestPlaced(best, hit, pose);
      }
      pose = composeIface(pose, one);
    }
    return best;
  }
}

/** Multiply lengths. The child sees scale and offset already multiplied. */
class TransformBlock extends Block {
  computeLength(ctx) { try { return this.of.computeLength(this._context(ctx)); } finally { ctxDepth--; } }
  computeArea(ctx) { try { return this.of.computeArea(this._context(ctx)); } finally { ctxDepth--; } }
  computeArcCount(ctx) { try { return this.of.computeArcCount(this._context(ctx)); } finally { ctxDepth--; } }
  *arcs(ctx = {}) { try { yield* this.of.arcs(this._context(ctx)); } finally { ctxDepth--; } }
  computeBound(ctx) { try { return this.of.computeBound(this._context(ctx)); } finally { ctxDepth--; } }
}

export class Scale extends TransformBlock {
  /**
   * @param {Block} of
   * @param {number} k
   */
  constructor(of, k, fields = {}) {
    super("scale", fields);
    this.of = asBlock(of);
    this.k = Number(k);
    if (!Number.isFinite(this.k)) this.k = 1;
  }


  computeInterface(ctx, out) {
    const s0 = ctx.scale, f0 = ctx.offset;
    ctx.scale = s0 * this.k; ctx.offset = f0 * this.k;
    try { return this.of.ifaceInto(ctx, out); } finally { ctx.scale = s0; ctx.offset = f0; }
  }

  _context(ctx) {
    const c = borrowCtx(ctx);
    c.scale *= this.k;
    c.offset *= this.k;
    return c;
  }

  computeBound(ctx) {
    // v109b: without offset, scale the child's bounding circle
    if (!ctx.reverse && !ctx.mirror && ctx.scale === 1 && ctx.offset === 0) {
      const b = this.of.bound(ctx), k = this.k;
      return { cx: k * b.cx, cy: k * b.cy, r: Math.abs(k) * b.r };
    }
    return super.computeBound(ctx);
  }
}

/**
 * Mirror across the incoming heading. XOR the mirror flag and flip the
 * offset side. axisDeg is a local rotation of that axis, emitted as hinges
 * so the child walk stays a stream.
 */
export class Mirror extends TransformBlock {
  /**
   * @param {Block} of
   * @param {number} [axisDeg]
   */
  constructor(of, axisDeg = 0, fields = {}) {
    super("mirror", fields);
    this.of = asBlock(of);
    this.axisDeg = Number(axisDeg) || 0;
  }


  computeInterface(ctx, out) {
    if (Math.abs(this.axisDeg) < 1e-12) {
      const m0 = ctx.mirror, f0 = ctx.offset;
      ctx.mirror = m0 !== true; ctx.offset = -f0;
      try { return this.of.ifaceInto(ctx, out); } finally { ctx.mirror = m0; ctx.offset = f0; }
    }
    return new Seq([new Arc(0, this.axisDeg), new Mirror(this.of, 0), new Arc(0, -this.axisDeg)]).ifaceInto(ctx, out);
  }

  _context(ctx) {
    const c = borrowCtx(ctx);
    c.mirror = !c.mirror;
    c.offset = -c.offset;
    return c;
  }

  *arcs(ctx = {}) {
    if (Math.abs(this.axisDeg) < 1e-12) {
      try { yield* this.of.arcs(this._context(ctx)); } finally { ctxDepth--; }
      return;
    }
    yield* new Seq([new Arc(0, this.axisDeg), new Mirror(this.of, 0), new Arc(0, -this.axisDeg)]).arcs(ctx);
  }

  computeBound(ctx) {
    if (Math.abs(this.axisDeg) < 1e-12) {
      // v109b: without offset, mirror the child's bounding circle (flip back if ctx is already mirrored)
      if (!ctx.reverse && ctx.scale === 1 && ctx.offset === 0) {
        const b = this.of.bound();
        return { cx: b.cx, cy: ctx.mirror ? b.cy : -b.cy, r: b.r };
      }
      return super.computeBound(ctx); // v109b fix: b is already in the mirrored frame (cy was flipped a second time before)
    }
    return new Seq([new Arc(0, this.axisDeg), new Mirror(this.of, 0), new Arc(0, -this.axisDeg)]).bound(ctx);
  }
}

/**
 * Play children last-to-first. The child walk receives the XOR-ed reverse
 * flag. Leaf arcs are unchanged. Does not build the leaf array.
 */
export class Reverse extends TransformBlock {
  /** @param {Block} of */
  constructor(of, fields = {}) {
    super("reverse", fields);
    this.of = asBlock(of);
  }


  computeInterface(ctx, out) {
    const r0 = ctx.reverse;
    ctx.reverse = !r0;
    try { return this.of.ifaceInto(ctx, out); } finally { ctx.reverse = r0; }
  }

  _context(ctx) {
    const c = borrowCtx(ctx);
    c.reverse = !c.reverse;
    return c;
  }

}

/** Parametric arrowhead — same geometry as `turtle-cmd` / Python AH. */
export class Ah extends Block {
  /**
   * @param {number} w width
   * @param {number} l length (negative flips)
   */
  constructor(w, l, fields = {}) {
    super("ah", fields);
    this.w = Number(w);
    this.l = Number(l);
  }

  leaves() {
    const width = this.w;
    const len = this.l;
    const vx = Math.abs(len);
    const vy = -0.5 * width;
    const h = Math.hypot(vx, vy);
    const β = Math.atan2(vy, vx);
    const θ = Math.PI / 2 - β;
    let α = β;
    let ω = Math.PI + β;
    if (len < 0) {
      α += Math.PI;
      ω += Math.PI;
    }
    const RAD = 180 / Math.PI;
    return new Seq([
      new Arc(0, α * RAD),
      new Arc(h, 0),
      new Arc(0, θ * RAD),
      new Arc(width, 0),
      new Arc(0, θ * RAD),
      new Arc(h, 0),
      new Arc(0, ω * RAD),
    ]);
  }

  computeInterface(ctx, out) {
    return this.leaves().ifaceInto(ctx, out);
  }

  computeLength(ctx) {
    return this.leaves().length(ctx);
  }

  computeArea(ctx) {
    return this.leaves().area(ctx);
  }

  computeArcCount(ctx) {
    return this.leaves().arcCount(ctx);
  }

  *arcs(ctx = {}) {
    yield* this.leaves().arcs(ctx);
  }
}

/**
 * n copies rotated in the plane and joined (tape `orbit`).
 * Still bakes one child — joining needs the end pose, which interface()
 * could supply. Flags are applied to the child before that bake.
 */
export class Orbit extends Block {
  /**
   * @param {Block} of
   * @param {number} n
   * @param {number} deg
   */
  constructor(of, n, deg, fields = {}) {
    super("orbit", fields);
    this.of = asBlock(of);
    this.n = Math.max(0, Math.floor(Number(n) || 0));
    this.deg = Number(deg) || 0;
  }

  baked(ctx) {
    const segs = this.of.turtlePath(ctx).map(([s, da]) => [s, da / DEG]);
    const stroke = { startPoint: [0, 0], startAngle: 0, turtlePath: segs };
    const out = repeatRotate(stroke, this.n, this.deg / DEG, [0, 0]);
    return (out.turtlePath || []).map((seg) => [Number(seg[0]), Number(seg[1]) * DEG]);
  }

  computeInterface(ctx, out) {
    out.init();
    for (const [s, da] of this.baked(ctx)) out.addArc(s, da);
    return out;
  }

  computeLength(ctx) {
    return this.baked(ctx).reduce((n, [s]) => n + Math.abs(s), 0);
  }

  computeArcCount(ctx) {
    return this.baked(ctx).length;
  }

  *arcs(ctx = {}) {
    const c = walkCtx(ctx);
    const extra = this.paintObject(c.paint);
    for (const [s, da] of this.baked(c)) yield [s, da, extra || undefined];
  }
}

/**
 * Parallel curve. Positive d is to the right of the walked heading.
 * A hinge becomes the corner fillet. A negative offset length grows a loop.
 */
export class Offset extends TransformBlock {
  /**
   * @param {Block} of
   * @param {number} d
   */
  constructor(of, d, fields = {}) {
    super("offset", fields);
    this.of = asBlock(of);
    this.d = Number(d) || 0;
  }


  computeInterface(ctx, out) {
    const f0 = ctx.offset;
    ctx.offset = f0 + this.d * ctx.scale;
    try { return this.of.ifaceInto(ctx, out); } finally { ctx.offset = f0; }
  }

  _context(ctx) {
    const c = borrowCtx(ctx);
    c.offset += this.d * c.scale;
    return c;
  }

}

/**
 * Helical extrusion of a 2D outline.
 * Emits arcs with mid-point + gradient extras (width/dw, hl/dhl, dz).
 * Z ramps with arc length; the last loop holds Z at H and tapers hl to 0.
 * Net interface Δz is H.
 */
export class Helix extends Block {
  /**
   * @param {Block} outline
   * @param {{hl?: number, H?: number, ew_bottom?: number, ew_top?: number}} [opts]
   */
  constructor(outline, opts = {}, fields = {}) {
    super("helix", fields);
    this.outline = asBlock(outline);
    this.hl = Number(opts.hl) || 0.2;
    this.H = Number(opts.H) || 10;
    this.ew_bottom = Number(opts.ew_bottom) || 1;
    this.ew_top = Number(opts.ew_top) || 0.5;
  }

  computeInterface(ctx, out) {
    this.outline.ifaceInto(ctx, out);
    out.z = this.H;
    return out;
  }

  computeLength(ctx) {
    const L = this.outline.length(ctx);
    if (!(L > 0)) return 0;
    return L * helixPassCount(this.H, this.hl);
  }

  *arcs(ctx = {}) {
    const result = [0, 0, undefined];
    const extra = {};
    const L = this.outline.length(ctx);
    if (!(L > 0)) return;
    const H = this.H, hl = this.hl;
    const dzdl = hl / L;
    // Integer i, z0 = i*hl: avoids layer += hl float drift that let the duck
    // (H=10, hl=0.2) run a 52nd duplicate ring at z=H. One finishing pass
    // holds Z at H and tapers bead height to 0 (hl from unclamped z).
    const nPasses = helixPassCount(H, hl);
    for (let i = 0; i < nPasses; i++) {
      const layer = i * hl;
      let l = 0;
      for (const arc of this.outline.arcs(ctx)) {
        const len = arc[0];
        const z0raw = layer + dzdl * l;
        l += len;
        const z1raw = layer + dzdl * l;
        const z0 = Math.min(z0raw, H);
        const z1 = Math.min(z1raw, H);
        const hl0 = helixBeadHl(z0raw, hl, H);
        const hl1 = helixBeadHl(z1raw, hl, H);
        const w0 = this.ew_bottom + (z0 / H) * (this.ew_top - this.ew_bottom);
        const w1 = this.ew_bottom + (z1 / H) * (this.ew_top - this.ew_bottom);

        extra.width = (w0 + w1) / 2;
        extra.dw = w1 - w0;
        extra.hl = (hl0 + hl1) / 2;
        extra.dhl = hl1 - hl0;
        extra.dz = z1 - z0;

        result[0] = len;
        result[1] = arc[1];
        result[2] = extra;
        yield result;
      }
    }
  }
}

/** Number of helix passes: rising loops plus one finishing pass (i*hl < H+hl).
 *  Float-safe: do not use `layer += hl` as the loop condition (that slipped a
 *  52nd pass through `layer < H+hl` for H=10, hl=0.2). Math.round(H/hl)+1 is
 *  only right when H is a near-exact multiple of hl. */
export function helixPassCount(H, hl) {
  if (!(hl > 0)) return 0;
  return Math.ceil((H + hl) / hl - 1e-9);
}

/** Bead height at an *unclamped* helix z. Ramps 0→min(hl,H) from the bed,
 *  then min(hl,H)→0 over the finishing pass (z in [H, H+hl]). Using clamped
 *  z made H-(z-hl) always ≥ hl, so the top never tapered. */
export function helixBeadHl(zRaw, hl, H) {
  // hl + (H - zRaw), not H + hl - zRaw: 10 + 0.2 is not binary-exact, so
  // at zRaw === H the top term would undershoot hl (0.1999… instead of 0.2).
  return Math.max(0, Math.min(hl, H, zRaw, hl + (H - zRaw)));
}

function flipGradients(extra) {
  if (!extra) return extra;
  const out = { ...extra };
  if (out.dz != null) out.dz = -out.dz;
  if (out.dhl != null) out.dhl = -out.dhl;
  if (out.dw != null) out.dw = -out.dw;
  return out;
}

function ownPaint(fields) {
  if (!fields) return null;
  const out = {};
  let any = false;
  if (fields.stroke != null) {
    out.stroke = fields.stroke;
    any = true;
  }
  if (fields.width != null) {
    out.width = Number(fields.width);
    any = true;
  }
  if (fields.dw != null) {
    out.dw = Number(fields.dw);
    any = true;
  }
  if (fields.hl != null) {
    out.hl = Number(fields.hl);
    any = true;
  }
  if (fields.dhl != null) {
    out.dhl = Number(fields.dhl);
    any = true;
  }
  if (fields.dz != null) {
    out.dz = Number(fields.dz);
    any = true;
  }
  if (fields.z != null) {
    out.z = Number(fields.z);
    any = true;
  }
  if (fields.speed != null) {
    out.speed = Number(fields.speed);
    any = true;
  }
  if (fields.fill != null) {
    out.fill = fields.fill;
    any = true;
  }
  const dash = fields.dash != null ? fields.dash : fields.line;
  if (dash != null && dash !== false && dash !== "solid") {
    out.dash = dash === true ? "dashed" : dash;
    any = true;
  }
  return any ? out : null;
}

/**
 * Restyle a block. Fields update the parent's paint; unset fields are kept.
 * One cached object per parent reference — nothing allocated in the child loop.
 */
export class Paint extends Block {
  /**
   * @param {Block} of
   * @param {{stroke?: string, width?: number, fill?: string}} style
   */
  constructor(of, style = {}, fields = {}) {
    super("paint", fields);
    this.of = asBlock(of);
    this._ownPaint = ownPaint(style) || ownPaint(fields);
  }

  computeInterface(ctx, out) {
    const p0 = ctx.paint;
    ctx.paint = this.paintObject(p0);
    try { return this.of.ifaceInto(ctx, out); } finally { ctx.paint = p0; }
  }

  computeLength(ctx) {
    return this.of.length(ctx);
  }

  computeArea(ctx) {
    return this.of.area(ctx);
  }

  computeArcCount(ctx) {
    return this.of.arcCount(ctx);
  }

  *arcs(ctx = {}) {
    const c = borrowCtx(ctx);
    c.paint = this.paintObject(c.paint);
    try { yield* this.of.arcs(c); } finally { ctxDepth--; }
  }

  computeBound(ctx) {
    return this.of.bound(ctx);
  }
}
// Shared non-streaming clipping for Slice and SpokeOutlineSlice windows.
function clipWindow(out, s, da, acc, a, b) {
  const len = Math.abs(s);
  const next = acc + len;
  if (len < 1e-12) {
    if (acc >= a && acc <= b) out.addArc(0, da);
  } else if (next > a && acc < b) {
    const u = Math.max(0, a - acc);
    const v = Math.min(len, b - acc);
    const f = (v - u) / len;
    if (f > 1e-12) out.addArc(s * f, da * f);
  }
  return next;
}


/**
 * Sub-path of `of` from arc length `from` to `to`.
 * Boundary arcs are split exactly: [v − u, Δθ·(v − u)/s].
 * A hinge has no length and is kept when the mark lands on it.
 *
 * The source is treated as periodic: if the range extends past
 * `of.length()`, the walk wraps and continues. The slice length is
 * `to − from` (not clipped). A non-finite `to` still means "to the end
 * of one period", preserving the old clip behaviour.
 */
export class Slice extends Block {
  /**
   * @param {Block} of
   * @param {number} from
   * @param {number} to
   */
  constructor(of, from, to, fields = {}) {
    super("slice", fields);
    this.of = asBlock(of);
    this.from = Number(from) || 0;
    this.to = Number(to);
    if (!Number.isFinite(this.to)) this.to = Infinity;
  }

  /** v109c: spoke meshes reuse one Slice and change from / to, so its results must not be cached. */
  _cacheable(_ctx) {
    return false;
  }

  computeLength(ctx) {
    if (!Number.isFinite(this.to)) {
      const total = this.of.length(ctx);
      const a = Math.max(0, Math.min(this.from, total));
      return Math.max(0, total - a);
    }
    return Math.max(0, this.to - this.from);
  }

  /**
   * Pose step from `from` to `to`. Uses the source period so a long
   * prefix costs one period walk plus a divmod, not a walk of the
   * whole distance.
   */
  computeInterface(ctx, out) {
    const L = this.of.computeLength(ctx);
    if (!(L > 0) || this.to <= this.from) return out.init();
    if (!Number.isFinite(this.to)) {
      out.init();
      for (const [s, da] of this.arcs(ctx)) out.addArc(s, da);
      return out;
    }
    const a = this.from;
    const b = this.to;
    const q0 = Math.floor(a / L);
    const r0 = a - q0 * L;
    const q1 = Math.floor(b / L);
    const r1 = b - q1 * L;
    if (q0 === q1) {
      return this._window(ctx, r0, r1, out);
    }
    this._window(ctx, r0, L, out);
    const full = q1 - q0 - 1;
    const t = tmpPose();
    if (full > 0) {
      this.of.ifaceInto(ctx, t);
      const one = tmpPose2().init(t);
      const rp = tmpPose3().init();
      repeatInto(rp, one, full);
      out.add(rp);
    }
    if (r1 > 1e-12) {
      this._window(ctx, 0, r1, t);
      out.add(t);
    }
    return out;
  }

  _window(ctx, a, b, out) {
    out.init();
    if (b <= a + 1e-12) return out;
    const t = tmpPose2();
    let sAcc = 0;
    for (const [s, da] of this.of.arcs(ctx)) {
      sAcc = clipWindow(out, s, da, sAcc, a, b);
      if (sAcc >= b) break;
    }
    return out;
  }

  computeArea(ctx) {
    return foldArea(this.arcs(ctx));
  }

  *arcs(ctx = {}) {
    const a = this.from;
    const b = this.to;
    if (b <= a) return;
    const L = this.of.length(ctx);
    if (!(L > 0)) return;
    if (!Number.isFinite(b)) {
      yield* this._once(ctx, Math.max(0, a), Infinity);
      return;
    }
    let remaining = b - a;
    let pos = a % L;
    if (pos < 0) pos += L;
    let wrapped = false;
    while (remaining > 1e-12) {
      const emitted = yield* this._once(ctx, pos, pos + remaining);
      const next = remaining - emitted;
      // _once drops pieces <= 1e-12 of an arc. A wrapped pass that cannot reduce
      // the remainder would repeat forever; stop there (the remainder is absorbed).
      if (wrapped && !(next < remaining)) return;
      remaining = next;
      pos = 0;
      wrapped = true;
    }
  }

  /**
   * Yield the source from arc length `from` up to `to`, without wrapping.
   * Returns the length actually emitted.
   */
  *_once(ctx, from, to) {
    let acc = 0;
    let emitted = 0;
    const reuse = this._reuse || null;
    for (const arc of this.of.arcs(ctx)) {
      const s = arc[0], da = arc[1], extra = arc[2];
      const len = Math.abs(s);
      const next = acc + len;
      if (len < 1e-12) {
        if (acc >= from && acc <= to) {
          if (reuse) { reuse[0] = 0; reuse[1] = da; reuse[2] = extra || undefined; yield reuse; }
          else yield [0, da, extra || undefined];
        }
      } else if (next > from && acc < to) {
        const u = Math.max(0, from - acc);
        const v = Math.min(len, to - acc);
        const f = (v - u) / len;
        if (f > 1e-12) {
          if (reuse) { reuse[0] = s * f; reuse[1] = da * f; reuse[2] = extra || undefined; yield reuse; }
          else yield [s * f, da * f, extra || undefined];
          emitted += v - u;
        }
      }
      acc = next;
      if (acc >= to) break;
    }
    return emitted;
  }
}


/**
 * Fixed-size accumulator for a stream of points. The circle grows incrementally to enclose
 * every added point; it may be larger than the minimum circle from mec() / Block.bound().
 */
export class BoundStream {
  constructor() {
    this.count = 0;
    this.xmin = 0; this.xmax = 0;
    this.ymin = 0; this.ymax = 0;
    this.zmin = 0; this.zmax = 0;
    this.cx = 0; this.cy = 0; this.r = 0;
    this.zCount = 0;
    // Eight directional support points: [cos, sin, projection, x, y] for each direction.
    this.support = new Float64Array(40);
    for (let k = 0; k < 8; k++) {
      const a = k * (Math.PI / 4);
      this.support[5 * k] = Math.cos(a);
      this.support[5 * k + 1] = Math.sin(a);
      this.support[5 * k + 2] = -Infinity;
    }
  }

  /** Add one XY point. Non-finite points are skipped, as in mec(). */
  add(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return this;
    if (this.count === 0) {
      this.xmin = this.xmax = this.cx = x;
      this.ymin = this.ymax = this.cy = y;
      this.r = 0;
      this.count = 1;
      trackSupport(this.support, x, y);
      return this;
    }
    this.count++;
    trackSupport(this.support, x, y);
    if (x < this.xmin) this.xmin = x;
    if (x > this.xmax) this.xmax = x;
    if (y < this.ymin) this.ymin = y;
    if (y > this.ymax) this.ymax = y;
    const dx = x - this.cx, dy = y - this.cy;
    const d = Math.hypot(dx, dy);
    if (d > this.r) {
      // Smallest enlargement of the current circle that reaches the new point.
      const r = (this.r + d) * 0.5;
      const t = (r - this.r) / d;
      this.cx += dx * t;
      this.cy += dy * t;
      this.r = r;
    }
    return this;
  }

  addZ(z) {
    if (!Number.isFinite(z)) return this;
    if (this.zCount === 0) {
      this.zmin = this.zmax = z;
      this.zCount = 1;
    } else {
      if (z < this.zmin) this.zmin = z;
      if (z > this.zmax) this.zmax = z;
    }
    return this;
  }

  result() {
    let cx = this.cx, cy = this.cy, r = this.r;
    if (this.count > 0) {
      const bx = this.xmin + (this.xmax - this.xmin) * 0.5;
      const by = this.ymin + (this.ymax - this.ymin) * 0.5;
      const br = Math.hypot(this.xmax - this.xmin, this.ymax - this.ymin) * 0.5;
      if (br < r) { cx = bx; cy = by; r = br; }
    }
    return {
      cx, cy, r,
      xmin: this.xmin, xmax: this.xmax,
      ymin: this.ymin, ymax: this.ymax,
      zmin: this.zmin, zmax: this.zmax,
      approximate: true,
    };
  }
}

function trackSupport(S, x, y) {
  for (let k = 0; k < 40; k += 5) {
    const p = S[k] * x + S[k + 1] * y;
    if (p > S[k + 2]) {
      S[k + 2] = p;
      S[k + 3] = x;
      S[k + 4] = y;
    }
  }
}

/** Visit arc endpoints and the points where a curved arc is tangent to the X or Y axis. */
function streamBoundPoint(acc, x, y, c, sn, s, da, f) {
  const half = da * f * 0.5;
  const chord = s * f * sinc(half);
  const lx = chord * Math.cos(half), ly = chord * Math.sin(half);
  acc.add(x + c * lx - sn * ly, y + sn * lx + c * ly);
}

function walkBoundStream(block, ctx, acc) {
  let x = 0, y = 0, th = 0, z = 0;
  const row = [0, 0, undefined];
  for (const arc of block.arcs(ctx, row)) {
    const s = Number(arc[0]) || 0;
    const da = Number(arc[1]) || 0;
    const c = Math.cos(th), sn = Math.sin(th);
    acc.add(x, y);
    const ex = arc[2];
    let z1 = z;
    if (ex) {
      if (ex.z != null) z1 = Number(ex.z);
      else if (ex.dz != null) z1 = z + Number(ex.dz);
    }
    acc.addZ(z);
    acc.addZ(z1);
    if (da !== 0 && s !== 0 && Number.isFinite(da)) {
      streamBoundPoint(acc, x, y, c, sn, s, da, 0.5);
      for (let k = 0; k < 4; k++) {
        const target = k * (Math.PI * 0.5);
        let delta = (da > 0 ? target - th : th - target) % TAU;
        if (delta < 0) delta += TAU;
        const f = delta / Math.abs(da);
        if (f > 0 && f < 1) streamBoundPoint(acc, x, y, c, sn, s, da, f);
      }
    }
    const half = da * 0.5;
    const chord = s * sinc(half);
    const lx = chord * Math.cos(half), ly = chord * Math.sin(half);
    x += c * lx - sn * ly;
    y += sn * lx + c * ly;
    th += da;
    z = z1;
    acc.add(x, y);
  }
}

/** Farthest distance from a fixed center to an entire arc (endpoints and analytic interior maximum). */
function boundArcDistance(qx, qy, x, y, th, c, sn, s, da) {
  const half = da * 0.5;
  const chord = s * sinc(half);
  const lx = chord * Math.cos(half), ly = chord * Math.sin(half);
  const d0 = Math.hypot(x - qx, y - qy);
  const d1 = Math.hypot(x + c * lx - sn * ly - qx, y + sn * lx + c * ly - qy);
  let d = d0 > d1 ? d0 : d1;
  if (s === 0 || da === 0 || !Number.isFinite(da)) return d;
  if (Math.abs(da) < 1e-3) {
    // The arc deviates from its chord by at most its sagitta.
    const q = sinc(da * 0.25);
    return d + Math.abs(s) * Math.abs(da) * 0.125 * q * q;
  }
  const R = s / da;
  const vx = x - R * sn - qx;
  const vy = y + R * c - qy;
  const v = Math.hypot(vx, vy);
  if (v === 0) return Math.abs(R);
  const far = v + Math.abs(R);
  if (Math.abs(da) >= TAU) return far;
  const sign = R < 0 ? -1 : 1;
  const phi = Math.atan2(sign * vx / v, -sign * vy / v);
  let delta = (da > 0 ? phi - th : th - phi) % TAU;
  if (delta < 0) delta += TAU;
  return delta <= Math.abs(da) ? far : d;
}

/**
 * Bounds of the actual streamed path, with O(1) accumulator memory and no whole-mesh array.
 * Returns { cx, cy, r, xmin, xmax, ymin, ymax, zmin, zmax, approximate: true } in the block's
 * own frame (origin, heading 0). The axis-aligned box is exact up to floating-point error:
 * it includes arc endpoints and analytic arc extrema. Z follows extra.z / extra.dz.
 * The XY circle encloses the whole path but is approximate and order-dependent; it can be
 * larger than the minimum circle computed by Block.bound() (Welzl), which stores all points.
 * Pass 1: incremental Ritter-style circle and directional support points.
 * Pass 2: exact radius around three candidate centers, checking whole arcs analytically.
 * Empty blocks return all zeros. Does not change bound() caches.
 */
export function streamBound(block, ctx = {}) {
  const b = asBlock(block);
  const acc = new BoundStream();
  walkBoundStream(b, walkCtx(ctx), acc);
  const out = acc.result();
  if (acc.count <= 1) return out;

  const seed = [];
  for (let k = 0; k < 8; k++) seed.push({ x: acc.support[5 * k + 3], y: acc.support[5 * k + 4] });
  const initial = mec(seed);
  const ax = out.cx, ay = out.cy;
  const bx = initial.cx, by = initial.cy;
  const ex = acc.xmin + (acc.xmax - acc.xmin) * 0.5;
  const ey = acc.ymin + (acc.ymax - acc.ymin) * 0.5;
  let ar = 0, br = 0, er = 0;
  let x = 0, y = 0, th = 0;
  const row = [0, 0, undefined];
  for (const arc of b.arcs(walkCtx(ctx), row)) {
    const s = Number(arc[0]) || 0;
    const da = Number(arc[1]) || 0;
    const c = Math.cos(th), sn = Math.sin(th);
    const da0 = boundArcDistance(ax, ay, x, y, th, c, sn, s, da);
    const db0 = boundArcDistance(bx, by, x, y, th, c, sn, s, da);
    const de0 = boundArcDistance(ex, ey, x, y, th, c, sn, s, da);
    if (da0 > ar) ar = da0;
    if (db0 > br) br = db0;
    if (de0 > er) er = de0;
    const half = da * 0.5;
    const chord = s * sinc(half);
    const lx = chord * Math.cos(half), ly = chord * Math.sin(half);
    x += c * lx - sn * ly;
    y += sn * lx + c * ly;
    th += da;
  }
  out.cx = ax; out.cy = ay; out.r = ar;
  if (br < out.r) { out.cx = bx; out.cy = by; out.r = br; }
  if (er < out.r) { out.cx = ex; out.cy = ey; out.r = er; }
  return out;
}

/** M12: one recorded outline period for a single SpokeMesh.arcs() run. */
class OutlineTape {
  constructor(ctx) {
    this.ctx = ctx;
    const scale = Number(ctx.scale), offset = Number(ctx.offset);
    this.reverse = !!ctx.reverse;
    this.mirror = !!ctx.mirror;
    this.scale = Number.isFinite(scale) ? scale : 1;
    this.offset = Number.isFinite(offset) ? offset : 0;
    this.k = ctx.k ?? 0;
    this.paint = ctx.paint || null;
    this.z0 = Number(ctx.z0) || 0;
    this.s = new Float64Array(32);
    this.da = new Float64Array(32);
    this.start = new Float64Array(32);
    this.n = 0;
    this.ok = true;
  }
  matches(ctx) {
    // v118i: same normalized walk flags (arcs records the raw ctx, interface the normalized one)
    const scale = Number(ctx.scale), offset = Number(ctx.offset);
    return this.reverse === !!ctx.reverse && this.mirror === !!ctx.mirror &&
      this.scale === (Number.isFinite(scale) ? scale : 1) && this.offset === (Number.isFinite(offset) ? offset : 0) &&
      this.k === (ctx.k ?? 0) && this.paint === (ctx.paint || null) && this.z0 === (Number(ctx.z0) || 0);
  }
  record(outline, ctx) {
    let acc = 0;
    for (const arc of outline.arcs(ctx)) {
      const n = this.n;
      if (n >= 4096) { this.ok = false; this.s = null; this.da = null; this.start = null; return this; }
      if (n === this.s.length) {
        const s = new Float64Array(n * 2), da = new Float64Array(n * 2), st = new Float64Array(n * 2);
        s.set(this.s); da.set(this.da); st.set(this.start);
        this.s = s; this.da = da; this.start = st;
      }
      this.s[n] = arc[0];
      this.da[n] = arc[1];
      this.start[n] = acc;
      acc += Math.abs(arc[0]);
      this.n = n + 1;
    }
    return this;
  }
  /** First index that can contribute at or after the given position. */
  seek(from) {
    let lo = 0, hi = this.n;
    const st = this.start, S = this.s;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (st[mid] + Math.abs(S[mid]) < from) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}

/**
 * M12: Slice used only by SpokeMesh outline walkers. Records the outline once per run
 * and reuses output rows; SpokeMesh copies every row before yielding it onward.
 */
export class SpokeOutlineSlice extends Slice {
  constructor(of) {
    super(of, 0, 0);
    this._reuse = [0, 0, undefined];
    this._arcTape = null;
    this._ifaceTape = null;
    this._cTape = null;
    this._cMode = 0;
    this._cI = 0; this._cAcc = 0; this._cFrom = 0; this._cTo = 0; this._cEmitted = 0;
    this._cRem = 0; this._cPos = 0; this._cWrapped = false; this._cInf = false;
    this._ifaceOut = [0, 0, 0, 0];
  }

  _tape(ctx, forInterface) {
    let tape = forInterface ? this._ifaceTape : this._arcTape;
    if (tape === null) {
      const other = forInterface ? this._arcTape : this._ifaceTape;
      if (other !== null && other.ok && other.matches(ctx)) tape = other;
      else tape = new OutlineTape(ctx).record(this.of, ctx);
      if (forInterface) this._ifaceTape = tape; else this._arcTape = tape;
      return tape.ok ? tape : null;
    }
    return tape.ok && tape.matches(ctx) ? tape : null;
  }

  // v118i: non-generator cursor over the same rows as arcs(), so SpokeMesh.arcs() does not keep
  // the suspended Slice.arcs + _once generator frames alive while streaming. Tape path only.
  beginRows(ctx) {
    const tape = this._tape(ctx, false);
    if (tape === null) { this._cMode = 0; return false; }
    const a = this.from, b = this.to;
    this._cTape = tape;
    this._cI = 0; this._cAcc = 0; this._cFrom = 0; this._cTo = 0; this._cEmitted = 0;
    if (b <= a) { this._cMode = 3; return true; }
    const L = this.of.length(ctx);
    if (!(L > 0)) { this._cMode = 3; return true; }
    if (!Number.isFinite(b)) {
      this._cMode = 2; this._cInf = true;
      this._onceStart(Math.max(0, a), Infinity);
      return true;
    }
    this._cMode = 1; this._cInf = false;
    this._cRem = b - a;
    let pos = a % L;
    if (pos < 0) pos += L;
    this._cPos = pos;
    this._cWrapped = false;
    this._segStart();
    return true;
  }

  _segStart() {
    if (this._cRem > 1e-12) this._onceStart(this._cPos, this._cPos + this._cRem);
    else this._cMode = 3;
  }

  _onceStart(from, to) {
    const tape = this._cTape;
    this._cFrom = from; this._cTo = to;
    this._cI = tape.seek(from);
    this._cAcc = this._cI < tape.n ? tape.start[this._cI] : 0;
    this._cEmitted = 0;
  }

  // Next row (the reused row) or undefined when done.
  nextRow() {
    const mode = this._cMode;
    if (mode === 3 || mode === 0) return undefined;
    const tape = this._cTape;
    const S = tape.s, D = tape.da, n = tape.n;
    const reuse = this._reuse;
    for (;;) {
      let i = this._cI;
      if (i < n) {
        const to = this._cTo, from = this._cFrom;
        const s = S[i], da = D[i];
        const len = Math.abs(s);
        const acc = this._cAcc;
        const next = acc + len;
        this._cI = i + 1;
        this._cAcc = next;
        let stop = next >= to;
        if (len < 1e-12) {
          if (acc >= from && acc <= to) {
            reuse[0] = 0; reuse[1] = da; reuse[2] = undefined;
            if (stop) this._cI = n;
            return reuse;
          }
        } else if (next > from && acc < to) {
          const u = Math.max(0, from - acc);
          const v = Math.min(len, to - acc);
          const f = (v - u) / len;
          if (f > 1e-12) {
            reuse[0] = s * f; reuse[1] = da * f; reuse[2] = undefined;
            this._cEmitted += v - u;
            if (stop) this._cI = n;
            return reuse;
          }
        }
        if (stop) this._cI = n;
        continue;
      }
      // _once finished
      if (this._cMode === 2) { this._cMode = 3; return undefined; }
      const emitted = this._cEmitted;
      const remaining = this._cRem;
      const nx = remaining - emitted;
      if (this._cWrapped && !(nx < remaining)) { this._cMode = 3; return undefined; }
      this._cRem = nx;
      this._cPos = 0;
      this._cWrapped = true;
      this._segStart();
      if (this._cMode === 3) return undefined;
    }
  }

  interface(ctx = {}) {
    ctxDepth++;
    poseDepth++;
    try {
      const c = ownCtx(ctx);
      if (posePool === null) posePool = [];
      const o = poolGet(posePool, poseDepth - 1);
      this.ifaceInto(c, o);
      const out = this._ifaceOut;
      out[0] = o.x; out[1] = o.y; out[2] = o.th; out[3] = o.z;
      return out;
    } finally {
      poseDepth--;
      ctxDepth--;
    }
  }

  _window(ctx, a, b, out) {
    if (b <= a + 1e-12) { out.init(); return out; }
    const tape = this._tape(ctx, true);
    if (tape === null) return super._window(ctx, a, b, out);
    out.init();
    const S = tape.s, D = tape.da, n = tape.n;
    let i = tape.seek(a);
    let sAcc = i < n ? tape.start[i] : 0;
    for (; i < n; i++) {
      const s = S[i], da = D[i];
      sAcc = clipWindow(out, s, da, sAcc, a, b);
      if (sAcc >= b) break;
    }
    return out;
  }

  *_once(ctx, from, to) {
    const tape = this._tape(ctx, false);
    if (tape === null) return yield* super._once(ctx, from, to);
    const S = tape.s, D = tape.da, n = tape.n;
    const reuse = this._reuse;
    let i = tape.seek(from);
    let acc = i < n ? tape.start[i] : 0;
    let emitted = 0;
    for (; i < n; i++) {
      const s = S[i], da = D[i];
      const len = Math.abs(s);
      const next = acc + len;
      if (len < 1e-12) {
        if (acc >= from && acc <= to) {
          reuse[0] = 0; reuse[1] = da; reuse[2] = undefined;
          yield reuse;
        }
      } else if (next > from && acc < to) {
        const u = Math.max(0, from - acc);
        const v = Math.min(len, to - acc);
        const f = (v - u) / len;
        if (f > 1e-12) {
          reuse[0] = s * f; reuse[1] = da * f; reuse[2] = undefined;
          yield reuse;
          emitted += v - u;
        }
      }
      acc = next;
      if (acc >= to) break;
    }
    return emitted;
  }
}

/**
 * @param {Block | number[] | Block[]} x
 * @returns {Block}
 */
export function asBlock(x) {
  if (x instanceof Block) return x;
  if (
    Array.isArray(x) &&
    (x.length === 2 || x.length === 3) &&
    typeof x[0] === "number" &&
    typeof x[1] === "number"
  ) {
    const fields = x[2] && typeof x[2] === "object" ? x[2] : undefined;
    return new Arc(x[0], x[1], fields);
  }
  if (Array.isArray(x)) return new Seq(x.map(asBlock));
  throw new Error("not a block");
}

export function isBlock(x) {
  return x instanceof Block;
}

/** v108: chain methods return NEW blocks and never change the receiver. Free functions stay as aliases. */
Block.prototype.placeat = function (poses) { return placeat(poses, this); };
Block.prototype.reverse = function () { return new Reverse(this); };
Block.prototype.mirror = function (axisDeg = 0) { return new Mirror(this, axisDeg); };
Block.prototype.repeat = function (n) { return new Repeat(this, n); };
/** v108b, renamed in v108d: seq(b, reverse(b)): appends b reversed (mirrored across the plane perpendicular to its end heading, winding kept), so a half outline closes into a symmetric one. */
Block.prototype.addreverse = function () { return new Seq([this, new Reverse(this)]); };
/** v108o: append the ata connector from this block's end pose to `to` (both in this block's start frame). */
Block.prototype.ataTo = function (to, r0, r1, rt, extra) {
  return new Seq([this, new Ata().init(this.interface(), to, r0, r1, rt, extra)]);
};
Block.prototype.pipe = function (f, ...args) { return f(this, ...args); };

// ---- v108a: ata geometry, moved from connector.js; writes its 3 arcs straight into an Ata's pre-allocated Arcs ----

function ataNum(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function ataWrap(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** Relative pose of b in the frame of a, as numbers (no array). */
function ataRel(from, to, k) {
  const fa = from == null ? null : from, fb = to == null ? null : to;
  let ax = 0, ay = 0, ath = 0, bx = 0, by = 0, bth = 0;
  if (fa != null) {
    if (typeof fa.length === "number" && fa.length >= 3 && typeof fa[0] === "number") { ax = ataNum(fa[0]); ay = ataNum(fa[1]); ath = ataNum(fa[2]); }
    else if (typeof fa === "object") { const at = fa.at || fa.startPoint; ax = ataNum(fa.dx ?? fa.x ?? at?.[0]); ay = ataNum(fa.dy ?? fa.y ?? at?.[1]); ath = ataNum(fa.dtheta ?? fa.heading ?? fa.h ?? fa.startAngle); }
    else throw new Error("pose must be [x, y, θ, z?] or {dx, dy, dtheta, dz}");
  }
  if (fb != null) {
    if (typeof fb.length === "number" && fb.length >= 3 && typeof fb[0] === "number") { bx = ataNum(fb[0]); by = ataNum(fb[1]); bth = ataNum(fb[2]); }
    else if (typeof fb === "object") { const at = fb.at || fb.startPoint; bx = ataNum(fb.dx ?? fb.x ?? at?.[0]); by = ataNum(fb.dy ?? fb.y ?? at?.[1]); bth = ataNum(fb.dtheta ?? fb.heading ?? fb.h ?? fb.startAngle); }
    else throw new Error("pose must be [x, y, θ, z?] or {dx, dy, dtheta, dz}");
  }
  const th = -ath;
  const dx = bx - ax;
  const dy = by - ay;
  if (k === 0) return dx * Math.cos(th) - dy * Math.sin(th);
  if (k === 1) return dx * Math.sin(th) + dy * Math.cos(th);
  return bth - ath;
}

function ataPaintOf(opts) {
  if (!opts) return null;
  const fields = {};
  let any = false;
  for (const key of ["stroke", "width", "dw", "hl", "dhl", "dz", "fill", "dash", "line"]) {
    if (opts[key] != null) {
      fields[key] = opts[key];
      any = true;
    }
  }
  return any ? fields : null;
}

function ataSet(a, i, s, dtheta) {
  const arc = a.items[i];
  arc.s = Number(s) || 0;
  arc.dtheta = Number(dtheta) || 0;
}

/**
 * Fill the Ata a (3 arcs, start frame) for the connector from -> to. Returns a, or a Paint of a for extra.
 * Same cases and results as the former connector.js ata().
 */
export function ataInto(a, from, to, r0, r1, rt, extra) {
  if (rt && typeof rt === "object") {
    extra = rt;
    rt = extra.rt;
  }
  const rx = ataRel(from, to, 0), ry = ataRel(from, to, 1), dh = ataRel(from, to, 2);
  const i0 = r0 == null || !Number.isFinite(Number(r0));
  const i1 = r1 == null || !Number.isFinite(Number(r1));
  const paint = ataPaintOf(extra);
  if (i0 && i1 && rt != null && Number.isFinite(Number(rt)) && !Object.is(Number(rt), 0) && !Object.is(Number(rt), -0)) {
    ataCorner(a, rx, ry, dh, Number(rt));
    return paint ? new Paint(a, paint) : a;
  }
  if (i0 || i1) {
    const big = 1e6;
    const R0 = i0 ? big * (Object.is(r0, -Infinity) ? -1 : 1) : ataNum(r0, 0);
    const R1 = i1 ? big * (Object.is(r1, -Infinity) ? -1 : 1) : ataNum(r1, 0);
    ataInto(a, from, to, R0, R1, rt);
    ataFlattenWide(a);
    return paint ? new Paint(a, paint) : a;
  }
  const R0 = ataNum(r0, 0);
  const R1 = ataNum(r1, 0);
  if (Math.abs(R0) < 1e-9 && Math.abs(R1) < 1e-9) {
    ataLine(a, rx, ry, dh);
    return paint ? new Paint(a, paint) : a;
  }
  if (Math.abs(R0) < 1e-9) ataPointArc(a, rx, ry, dh, R1, false);
  else if (Math.abs(R1) < 1e-9) ataPointArc(a, rx, ry, dh, R0, true);
  else if (rt == null || !Number.isFinite(Number(rt))) ataBlockInto(a, rx, ry, dh, R0, R1);
  else ataCurveInto(a, rx, ry, dh, R0, R1, Number(rt));
  return paint ? new Paint(a, paint) : a;
}

/** Turn of the same sign as r, so s = r·Δθ is never negative. */
function ataPosTurn(delta, r) {
  let t = ataWrap(delta);
  if (r > 0 && t < 0) t += 2 * Math.PI;
  if (r < 0 && t > 0) t -= 2 * Math.PI;
  return Math.abs(t) < 1e-12 ? 0 : t;
}

/** Interface of the Ata's 3 arcs from the origin: writes [x, y, θ] into out (an array of 3). */
function ataEnd(a, out) {
  let x = 0, y = 0, th = 0;
  for (let i = 0; i < 3; i++) {
    const s = a.items[i].s, ang = a.items[i].dtheta, half = ang / 2;
    const chord = s * (Math.abs(half) < 1e-12 ? 1 : Math.sin(half) / half);
    x += chord * Math.cos(th + half);
    y += chord * Math.sin(th + half);
    th += ang;
  }
  out[0] = x; out[1] = y; out[2] = th;
  return out;
}

/** Turn, straight, turn. End pose matches exactly. */
function ataLine(a, rx, ry, dh) {
  const len = Math.hypot(rx, ry);
  if (len < 1e-9) {
    ataSet(a, 0, 0, dh); ataSet(a, 1, 0, 0); ataSet(a, 2, 0, 0);
    return;
  }
  const aim = Math.atan2(ry, rx);
  ataSet(a, 0, 0, aim); ataSet(a, 1, len, 0); ataSet(a, 2, 0, ataWrap(dh - aim));
}

/** A very large radius is a straight side. Collapse it to Δθ = 0. */
function ataFlattenWide(a) {
  for (let i = 0; i < 3; i++) {
    const arc = a.items[i];
    if (Math.abs(arc.dtheta) > 1e-6 && Math.abs(arc.s / arc.dtheta) > 1e5) arc.dtheta = 0;
  }
}

function ataCorner(a, rx, ry, dh, rt) {
  const turn = ataPosTurn(dh, rt);
  const left1x = -Math.sin(dh), left1y = Math.cos(dh);
  const px = rx + rt * left1x;
  const py = ry + rt * left1y;
  let t;
  if (Math.abs(Math.sin(dh)) > 1e-8) t = (rt - py) / Math.sin(dh);
  else if (Math.abs(py - rt) < 1e-6) t = 0;
  else return ataLine(a, rx, ry, dh);
  const cx = px + t * Math.cos(dh);
  const t0x = cx;
  const t1x = cx - rt * left1x;
  const t1y = rt - rt * left1y;
  const s0 = t0x;
  const s1 = Math.hypot(rx - t1x, ry - t1y);
  if (s0 < -1e-9 || s1 < -1e-9) return ataLine(a, rx, ry, dh);
  ataSet(a, 0, Math.abs(s0), 0); ataSet(a, 1, rt * turn, turn); ataSet(a, 2, s1, 0);
  const e = ataEnd(a, a._e || (a._e = [0, 0, 0]));
  if (Math.hypot(e[0] - rx, e[1] - ry) + Math.abs(ataWrap(e[2] - dh)) > 1e-3) return ataLine(a, rx, ry, dh);
}

/** One radius is zero: hinge, tangent line, arc — or arc, line, hinge. */
function ataPointArc(a, rx, ry, dh, r, startArc) {
  const cx = startArc ? 0 : rx - r * Math.sin(dh);
  const cy = startArc ? r : ry + r * Math.cos(dh);
  const px = startArc ? rx : 0;
  const py = startArc ? ry : 0;
  const toCenter = Math.atan2(cy - py, cx - px);
  const toPoint = Math.atan2(py - cy, px - cx);
  const d = Math.hypot(cx - px, cy - py);
  if (d < Math.abs(r) - 1e-9) throw new Error("ata: point inside circle");
  const alpha = Math.asin(Math.max(-1, Math.min(1, Math.abs(r) / d))) * Math.sign(r || 1);
  let found = false;
  let bestCost = 0;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0;
  const e = a._e || (a._e = [0, 0, 0]);
  for (let q = 0; q < 4; q++) {
    const phi = q === 0 ? toCenter - alpha : q === 1 ? toCenter + alpha : q === 2 ? toPoint - alpha : toPoint + alpha;
    const turn = ataPosTurn(startArc ? phi : dh - phi, r);
    const s = r * turn;
    let a0s, a0t, a2s, a2t;
    if (startArc) {
      a0s = s; a0t = turn;
      a2s = 0; a2t = ataWrap(dh - phi);
    } else {
      a0s = 0; a0t = phi;
      a2s = s; a2t = turn;
    }
    const tx = cx + r * Math.sin(phi);
    const ty = cy - r * Math.cos(phi);
    const lineLen = Math.hypot((startArc ? rx : tx) - (startArc ? tx : 0), (startArc ? ry : ty) - (startArc ? ty : 0));
    ataSet(a, 0, a0s, a0t); ataSet(a, 1, lineLen, 0); ataSet(a, 2, a2s, a2t);
    ataEnd(a, e);
    const err = Math.hypot(e[0] - rx, e[1] - ry) + Math.abs(ataWrap(e[2] - dh));
    if (err > 1e-3) continue;
    const cost = Math.abs(s) + lineLen;
    if (!found || cost < bestCost) {
      found = true; bestCost = cost;
      b0 = a.items[0].s; b1 = a.items[0].dtheta; b2 = lineLen; b3 = 0; b4 = a.items[2].s; b5 = a.items[2].dtheta;
    }
  }
  if (!found) throw new Error("ata: no tangent");
  ataSet(a, 0, b0, b1); ataSet(a, 1, b2, b3); ataSet(a, 2, b4, b5);
}

function ataBlockInto(a, rx, ry, dh, r0, r1) {
  const c1x = rx - r1 * Math.sin(dh);
  const c1y = ry + r1 * Math.cos(dh);
  const vx = c1x;
  const vy = c1y - r0;
  const d = Math.hypot(vx, vy);
  const base = Math.atan2(vy, vx);
  let found = false;
  let bestCost = 0;
  let b0 = 0, b1 = 0, b2 = 0, b4 = 0, b5 = 0;
  for (let k = 0; k < 4; k++) {
    const internal = k >= 2;
    const R1 = internal ? -r1 : r1;
    const dr = R1 - r0;
    if (d < Math.abs(dr) - 1e-9) continue;
    const alpha = Math.asin(Math.max(-1, Math.min(1, dr / d)));
    const raw = (k & 1) === 0 ? base - alpha : base - Math.PI + alpha;
    const phi = internal ? raw + Math.PI : raw;
    const turn0 = ataPosTurn(phi, r0);
    const s0 = r0 * turn0;
    const t0x = r0 * Math.sin(turn0);
    const t0y = r0 * (1 - Math.cos(turn0));
    const t1x = c1x + r1 * Math.sin(phi);
    const t1y = c1y - r1 * Math.cos(phi);
    const lx = t1x - t0x;
    const ly = t1y - t0y;
    const line = Math.hypot(lx, ly);
    const dir = Math.atan2(ly, lx);
    if (line > 1e-8 && Math.abs(ataWrap(dir - phi)) > 1e-4) continue;
    const turn1 = ataPosTurn(dh - phi, r1);
    const s1 = r1 * turn1;
    const endx = t1x + r1 * (Math.sin(dh) - Math.sin(phi));
    const endy = t1y - r1 * (Math.cos(dh) - Math.cos(phi));
    const err = Math.hypot(endx - rx, endy - ry) + Math.abs(ataWrap(phi + turn1 - dh));
    if (err > 1e-4 || s0 < -1e-9 || s1 < -1e-9) continue;
    const cost = Math.abs(s0) + line + Math.abs(s1);
    if (!found || cost < bestCost) {
      found = true; bestCost = cost;
      b0 = s0; b1 = turn0; b2 = line; b4 = s1; b5 = turn1;
    }
  }
  if (!found) throw new Error("ata: no tangent");
  ataSet(a, 0, b0, b1); ataSet(a, 1, b2, 0); ataSet(a, 2, b4, b5);
}

/** Middle arc of radius rt, tangent to both end circles (see the former ataCurve). */
function ataCurveInto(a, rx, ry, dh, r0, r1, rt) {
  const c1x = rx - r1 * Math.sin(dh);
  const c1y = ry + r1 * Math.cos(dh);
  let ok = Object.is(rt, 0) || Object.is(rt, -0) ? false : ataSolveCurve(a, rt, rx, ry, dh, r0, r1, c1x, c1y);
  if (!ok) {
    const span = Math.max(Math.abs(r0), Math.abs(r1), Math.hypot(c1x, c1y - r0), 1) * 16;
    const works = (v) => Math.abs(v) > 1e-6 && ataSolveCurve(a, v, rx, ry, dh, r0, r1, c1x, c1y);
    let max = span;
    let min = -span;
    for (let v = span; v > 1e-3; v *= 0.6) if (works(v)) max = v;
    for (let v = span; v > 1e-3; v *= 0.6) if (works(-v)) min = -v;
    const radius = Object.is(rt, -0) || rt < 0 ? min : max;
    ok = ataSolveCurve(a, radius, rx, ry, dh, r0, r1, c1x, c1y);
  }
  if (!ok) ataBlockInto(a, rx, ry, dh, r0, r1);
}

function ataCircleHits(x0, y0, r0, x1, y1, r1, out) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9) return 0;
  const h = (d * d + r0 * r0 - r1 * r1) / (2 * d);
  const k2 = r0 * r0 - h * h;
  if (k2 < -1e-8) return 0;
  const k = Math.sqrt(Math.max(0, k2));
  const ux = dx / d;
  const uy = dy / d;
  const px = x0 + h * ux;
  const py = y0 + h * uy;
  if (k < 1e-9) { out[0] = px; out[1] = py; return 1; }
  out[0] = px - k * uy; out[1] = py + k * ux;
  out[2] = px + k * uy; out[3] = py - k * ux;
  return 2;
}

function ataSolveCurve(a, rt, rx, ry, dh, r0, r1, c1x, c1y) {
  const hits = a._h || (a._h = [0, 0, 0, 0]);
  const n = ataCircleHits(0, r0, Math.abs(rt - r0), c1x, c1y, Math.abs(rt - r1), hits);
  let found = false;
  let bestCost = 0;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0;
  const e = a._e || (a._e = [0, 0, 0]);
  for (let i = 0; i < n; i++) {
    const ctx = hits[2 * i], cty = hits[2 * i + 1];
    const l0x = ctx - 0, l0y = cty - r0, sc0 = rt - r0;
    const len0 = Math.hypot(l0x, l0y);
    if (len0 < 1e-9 || Math.abs(sc0) < 1e-9) continue;
    const f0 = Math.sign(sc0) / len0;
    const l1x = ctx - c1x, l1y = cty - c1y, sc1 = rt - r1;
    const len1 = Math.hypot(l1x, l1y);
    if (len1 < 1e-9 || Math.abs(sc1) < 1e-9) continue;
    const f1 = Math.sign(sc1) / len1;
    const phi0 = Math.atan2(-l0x * f0, l0y * f0);
    const phi1 = Math.atan2(-l1x * f1, l1y * f1);
    const turn0 = ataPosTurn(phi0, r0);
    const turnM = ataPosTurn(phi1 - phi0, rt);
    const turn1 = ataPosTurn(dh - phi1, r1);
    const s0 = r0 * turn0;
    const sm = rt * turnM;
    const s1 = r1 * turn1;
    if (s0 < -1e-9 || sm < -1e-9 || s1 < -1e-9) continue;
    ataSet(a, 0, s0, turn0); ataSet(a, 1, sm, turnM); ataSet(a, 2, s1, turn1);
    ataEnd(a, e);
    const err = Math.hypot(e[0] - rx, e[1] - ry) + Math.abs(ataWrap(e[2] - dh));
    if (err > 1e-3) continue;
    const cost = s0 + sm + s1;
    if (!found || cost < bestCost) {
      found = true; bestCost = cost;
      b0 = s0; b1 = turn0; b2 = sm; b3 = turnM; b4 = s1; b5 = turn1;
    }
  }
  if (found) { ataSet(a, 0, b0, b1); ataSet(a, 1, b2, b3); ataSet(a, 2, b4, b5); }
  return found;
}

/* ------------------------------------------------------------------------- *
 * v108c: bulge polylines (DXF / QCAD CXF convention) and CXF glyphs.
 * ------------------------------------------------------------------------- */

/**
 * v108c: a polyline of vertices with bulges, b = tan(turn / 4) of the segment that starts at the vertex
 * (positive = CCW, 0 = straight). One arc per segment plus a hinge at every corner, computed on the fly
 * (no Arc objects). The block's own frame starts at the first vertex, heading along the first segment's
 * start tangent, so placeat(startPose, poly) puts it back at its vertices.
 * verts: flat [x0, y0, b0, x1, y1, b1, ...] or [[x, y, b?], ...]. closed joins the last vertex to the first.
 */
export class BulgePolyline extends Block {
  constructor(verts = [], opts = {}, fields = {}) {
    if (opts === true) opts = { closed: true };
    super("bulgePolyline", fields);
    const v = [];
    if (verts.length && Array.isArray(verts[0])) {
      for (const p of verts) v.push(Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0);
    } else {
      for (let i = 0; i + 1 < verts.length; i += 3) v.push(Number(verts[i]) || 0, Number(verts[i + 1]) || 0, Number(verts[i + 2]) || 0);
    }
    this.closed = !!(opts && opts.closed);
    // a closed polyline that repeats its first vertex at the end: drop the repeat
    const n0 = v.length / 3;
    if (this.closed && n0 > 1 && Math.hypot(v[3 * n0 - 3] - v[0], v[3 * n0 - 2] - v[1]) < 1e-12) v.length -= 3;
    this.v = v;
    this._ownPaint = ownPaint(fields);
  }

  get vertexCount() { return this.v.length / 3; }

  /** Number of segments (closed: one more, back to the first vertex). */
  get segments() {
    const n = this.vertexCount;
    return this.closed ? (n > 1 ? n : 0) : Math.max(0, n - 1);
  }

  /** Segment i: start point, turn, arc length, start and end tangent (radians, absolute). */
  segment(i) {
    const v = this.v, n = this.vertexCount, j = (i + 1) % n;
    const x0 = v[3 * i], y0 = v[3 * i + 1], b = v[3 * i + 2];
    const dx = v[3 * j] - x0, dy = v[3 * j + 1] - y0;
    const chord = Math.hypot(dx, dy);
    const turn = 4 * Math.atan(b);
    const h = Math.abs(turn) / 2;
    const s = h < 1e-12 ? chord : (chord * h) / Math.sin(h);
    const ts = Math.atan2(dy, dx) - turn / 2;
    return { x: x0, y: y0, turn, s, ts, te: ts + turn };
  }

  /** [x0, y0, th0]: first vertex and start tangent of the first segment (for placeat). */
  get startPose() {
    if (!this.segments) return [this.v[0] || 0, this.v[1] || 0, 0];
    const g = this.segment(0);
    return [g.x, g.y, g.ts];
  }

  /** Corner hinge before segment i (i = segments: the closing corner of a closed polyline). */
  _hinge(i) {
    const m = this.segments;
    const prev = this.segment((i - 1 + m) % m), next = this.segment(i % m);
    return wrapAngle(next.ts - prev.te);
  }

  computeInterface(ctx, out) {
    out.init();
    for (const [s, da] of this.arcs(ctx)) out.addArc(s, da);
    const paint = this.paintObject(ctx.paint);
    let dz = paint && paint.dz != null ? paint.dz : 0;
    if (ctx.reverse) dz = -dz;
    out.z += Number(dz) || 0;
    return out;
  }

  *arcs(ctx = {}, row) {
    const reuse = row && typeof row.length === "number";
    const out = reuse ? row : [0, 0, undefined];
    const emit = {};
    let extra = this.paintObject(ctx.paint) || undefined;
    if (extra && ctx.reverse) extra = flipGradients(extra);
    const m = this.segments;
    if (!m) return;
    const corners = this.closed ? m : m - 1; // hinge k lies between segment k and segment k + 1
    const reverse = !!ctx.reverse;
    for (let i = reverse ? m - 1 : 0; reverse ? i >= 0 : i < m; i += reverse ? -1 : 1) {
      // like Seq: rows last to first, each row unchanged (reverse does not negate turns)
      for (let k = 0; k < 2; k++) {
        let e;
        if ((k === 0) === reverse) {
          if (!(i < corners)) continue;
          const h = this._hinge(i + 1);
          if (!(Math.abs(h) > 1e-12)) continue;
          e = emitArc(0, h, ctx, emit);
        } else {
          const g = this.segment(i);
          e = emitArc(g.s, g.turn, ctx, emit);
        }
        out[0] = e.s; out[1] = e.dtheta; out[2] = extra;
        yield out;
      }
    }
  }
}

/**
 * v108c: reverse the winding of a closed bulge polyline in (x, y): vertices last to first, and the bulge of
 * edge i -> i+1 moves (negated) to the reversed edge i+1 -> i. Every vertex stays where it was.
 * Returns a flat [x, y, b, ...] list.
 */
export function reverseBulges(v) {
  const n = v.length / 3, out = [];
  for (let j = 0; j < n; j++) {
    const i = n - 1 - j;            // reversed vertex j is original vertex i
    const k = (i - 1 + n) % n;      // reversed edge j -> j+1 is original edge k -> i
    out.push(v[3 * i], v[3 * i + 1], -v[3 * k + 2]);
  }
  return out;
}

/**
 * v108c: parse QCAD CXF glyph text into a placed block of its lines, arcs and bulge polylines:
 *   PLC x,y,b,...  closed bulge polyline      PL x,y,b,...  open bulge polyline
 *   L x1,y1,x2,y2  line                       A / AR cx,cy,r,a1,a2  arc, CCW / CW, angles in degrees
 * "[code] name" headers, "#" comments and blank lines are ignored.
 * v108d: loops keep the winding they have in the text (no auto-reverse); brickwork uses the nonzero
 * winding rule, so a CW outer loop with CCW holes is fine.
 * Returns seq(...placed parts), or the single placed part.
 */
export function cxfGlyph(text) {
  const parts = []; // {block, at} or {poly}
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === "#" || line[0] === "[") continue;
    const sp = line.search(/\s/);
    const code = sp < 0 ? line : line.slice(0, sp);
    const nums = (sp < 0 ? "" : line.slice(sp)).split(",").map(Number);
    if (code === "PLC" || code === "PL") {
      const closed = code === "PLC";
      const poly = new BulgePolyline(nums, { closed });
      if (poly.segments) parts.push({ poly });
    } else if (code === "L" && nums.length >= 4) {
      const [x1, y1, x2, y2] = nums;
      const len = Math.hypot(x2 - x1, y2 - y1);
      if (len > 1e-12) parts.push({ block: new Arc(len, 0), at: [x1, y1, Math.atan2(y2 - y1, x2 - x1)] });
    } else if ((code === "A" || code === "AR") && nums.length >= 5) {
      const [cx, cy, r, a1, a2] = nums;
      const s1 = a1 * DEG;
      let sweep = code === "A" ? (a2 - a1) * DEG : -(a1 - a2) * DEG;
      sweep = ((sweep % TAU) + TAU) % TAU;
      if (code === "AR") sweep -= TAU;
      if (Math.abs(sweep) < 1e-12) sweep = code === "A" ? TAU : -TAU; // equal angles: full circle (QCAD)
      const x = cx + r * Math.cos(s1), y = cy + r * Math.sin(s1);
      parts.push({ block: new Arc(Math.abs(r * sweep), sweep), at: [x, y, s1 + (sweep > 0 ? Math.PI / 2 : -Math.PI / 2)] });
    }
  }
  const placed = parts.map((p) => (p.poly ? placeat(p.poly.startPose, p.poly) : placeat(p.at, p.block)));
  return placed.length === 1 ? placed[0] : new Seq(placed);
}
