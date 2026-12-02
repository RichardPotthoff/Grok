/**
 * Brickwork of an extruded cross-section.
 *
 * The cross-section is an outline (any Block, usually arrange([...]) of an
 * outer outline, voids and beams). Frame: x = offset sideways, y = z.
 * Every layer is cut by the line y = h, h = z0 + hl/2 + i*hl. The solid
 * spans of that line are split into "bricks" (one extrusion line each):
 *   [x_center (offset), z_top (nozzle), width, layer, span, brick]
 *
 * Winding: solid lies to the LEFT of the walking direction (outer CCW,
 * voids CW, beams CCW). Scanning towards +x, an edge that points DOWN
 * (sin heading < 0) enters solid, an edge that points UP leaves it.
 * Enters and leaves go into two min-heaps; "leapfrog" pairing merges
 * them into spans (it also copes with an outline that winds twice).
 *
 * Everything is a generator that yields one reused array. Copy the row
 * if you want to keep it.
 */

import { Arc, Seq, Paint, asBlock } from "./blocks.js";
import { place, arrange } from "./place.js";

const TAU = 2 * Math.PI;

/** Binary min-heap of numbers in a growing Float64Array. No per-push allocation. */
export class MinHeap {
  constructor(capacity = 16) {
    this.a = new Float64Array(capacity);
    this.n = 0;
  }

  get length() {
    return this.n;
  }

  clear() {
    this.n = 0;
  }

  peek() {
    return this.a[0];
  }

  push(v) {
    if (this.n === this.a.length) {
      const b = new Float64Array(this.n * 2);
      b.set(this.a);
      this.a = b;
    }
    const a = this.a;
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p] <= v) break;
      a[i] = a[p];
      i = p;
    }
    a[i] = v;
  }

  pop() {
    const a = this.a;
    const top = a[0];
    const v = a[--this.n];
    const n = this.n;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && a[c + 1] < a[c]) c++;
        if (a[c] >= v) break;
        a[i] = a[c];
        i = c;
      }
      a[i] = v;
    }
    return top;
  }
}

/**
 * Print order of n lines side by side: every other line from the start to
 * the centre, from the centre to the end, back to the centre, and back to
 * the start, filling the gaps.
 */
export function* extrusionOrder(n) {
  const n1 = (n - 1) >> 1;
  const n2 = n1 ^ ((n1 ^ n) & 1) ^ 1; // centre
  const n3 = n - 2; // start of the end -> centre pass
  const n4 = n2 - 2 + (n & 1); // start of the centre -> start pass
  for (let i = 0; i < n2; i += 2) yield i;
  for (let i = n2; i < n; i += 2) yield i;
  for (let i = n3; i > n2; i -= 2) yield i;
  for (let i = n4; i > 0; i -= 2) yield i;
}

/**
 * Absolute arc rows [x, y, θ, s, dθ] of a whole composition, one reused row.
 *
 * The rows come from block.arcs(), the same iteration that draws the block,
 * so arrange()/place() poses and travels are composed exactly as rendered.
 * Pen-up rows (extra.width === 0: arrange travels, Z moves) move the pose
 * but are not yielded, so they never produce a cut.
 * @param {Block} block
 * @param {number[]} [start] [x, y, θ] where the block's first arc starts
 */
export function* walkArrange(block, start) {
  const row = [0, 0, 0, 0, 0];
  let x = start ? start[0] : 0;
  let y = start ? start[1] : 0;
  let th = start ? start[2] || 0 : 0;
  for (const a of asBlock(block).arcs()) {
    const s = a[0];
    const d = a[1] || 0;
    const ex = a[2];
    if (!(ex && ex.width === 0)) {
      row[0] = x;
      row[1] = y;
      row[2] = th;
      row[3] = s;
      row[4] = d;
      yield row;
    }
    const h = 0.5 * d;
    const chord = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
    x += chord * Math.cos(th + h);
    y += chord * Math.sin(th + h);
    th += d;
  }
}

/**
 * Cuts of the horizontal line y = h with one arc (start x, y, heading th,
 * length s, turn d). Writes triples [s_hit, Δθ_hit, x_hit] into buf and
 * returns the count (at most 2). Same layout as an arcCutsY.
 *
 * Scanline rule, so a vertex exactly on the line is neither lost nor
 * counted twice: "on the line counts as below". An upward cut belongs to
 * t in [0, 1), a downward cut to t in (0, 1]. Horizontal edges and
 * tangent touches give no cut.
 */
export function cutsY(x, y, th, s, d, h, buf) {
  if (!(s > 0)) return 0;
  if (Math.abs(d) < 1e-7) {
    const hd = th + 0.5 * d;
    const sn = Math.sin(hd);
    if (Math.abs(sn) < 1e-12) return 0;
    const t = (h - y) / sn;
    if (t < 0 || t > s || (sn > 0 ? t >= s : t <= 0)) return 0;
    buf[0] = t;
    buf[1] = d * (t / s);
    buf[2] = x + t * Math.cos(hd);
    return 1;
  }
  const R = s / d;
  const c = Math.cos(th) - (h - y) / R; // cos of the heading-angle at the cut
  if (c > 1 - 1e-12 || c < -1 + 1e-12) return 0;
  const a0 = Math.acos(c);
  const sgn = d > 0 ? 1 : -1;
  let n = 0;
  for (let k = 0; k < 2; k++) {
    const phi = k ? -a0 : a0;
    let tau = sgn * ((((sgn * (phi - th)) % TAU) + TAU) % TAU);
    for (; Math.abs(tau) <= Math.abs(d) + 1e-12; tau += sgn * TAU) {
      const u = tau / d;
      const up = Math.sin(th + tau) > 0;
      if (u < 0 || u > 1 || (up ? u >= 1 : u <= 0)) continue;
      if (n >= 2) return n;
      buf[n * 3] = u * s;
      buf[n * 3 + 1] = tau;
      buf[n * 3 + 2] = x + R * (Math.sin(th + tau) - Math.sin(th));
      n++;
    }
  }
  return n;
}

const _cut = new Float64Array(6);
const _enter = new MinHeap();
const _leave = new MinHeap();
const _span = [0, 0];

/**
 * Solid spans [x0, x1] of the line y = h, left to right (one reused array).
 * Cuts go into the enter heap (edge points down) or the leave heap (up).
 * Leapfrog pairing: take the smallest enter a, the smallest leave b, then,
 * while the next enter lies before b, that enter is inside the span
 * (nested, overlapping or a repeated winding): swallow it and take the
 * next leave as the new b. Then the span is [a, b].
 * @param {Block} block
 * @param {number} h
 * @param {{unmatched:number}} [stats] counts cuts that found no partner
 */
export function* spansAt(block, h, stats) {
  _enter.clear();
  _leave.clear();
  for (const [x, y, th, s, d] of walkArrange(block)) {
    const n = cutsY(x, y, th, s, d, h, _cut);
    for (let i = 0; i < n; i++) {
      const down = Math.sin(th + _cut[i * 3 + 1]) < 0;
      (down ? _enter : _leave).push(_cut[i * 3 + 2]);
    }
  }
  const eps = 1e-9;
  while (_enter.length) {
    const a = _enter.pop();
    while (_leave.length && _leave.peek() < a - eps) {
      _leave.pop(); // a leave before any enter: broken outline
      if (stats) stats.unmatched++;
    }
    if (!_leave.length) {
      if (stats) stats.unmatched++;
      return;
    }
    let b = _leave.pop();
    while (_enter.length && _enter.peek() <= b + eps) {
      _enter.pop();
      if (!_leave.length) {
        if (stats) stats.unmatched++;
        break;
      }
      b = Math.max(b, _leave.pop());
    }
    _span[0] = a;
    _span[1] = b;
    yield _span;
  }
  if (_leave.length && stats) stats.unmatched += _leave.length;
}

/** Highest y of the walked outline (endpoints and arc apexes). */
function topOf(block) {
  let top = -Infinity;
  for (const [x, y, th, s, d] of walkArrange(block)) {
    if (y > top) top = y;
    const h = 0.5 * d;
    const chord = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
    const y1 = y + chord * Math.sin(th + h);
    if (y1 > top) top = y1;
    if (Math.abs(d) > 1e-9 && s > 0) {
      const R = s / d;
      const th1 = th + d;
      const lo = Math.min(th, th1), hi = Math.max(th, th1);
      // apex of y(φ) = cy - R cos φ is at φ = π (R>0) or φ = 0 (R<0), mod 2π
      const target = R > 0 ? Math.PI : 0;
      const cy = y + R * Math.cos(th);
      for (let k = Math.ceil((lo - target) / TAU); target + k * TAU <= hi; k++) {
        const yy = cy - R * Math.cos(target + k * TAU);
        if (yy > top) top = yy;
      }
    }
  }
  return top;
}

/**
 * Bricks of an outline, in print order.
 * Yields one reused array [x_center, z_top, width, layer, span, brick].
 *   x_center  offset of the nozzle (cross-section x)
 *   z_top     nozzle height = top of the bead = z0 + (layer + 1) * hl
 * Layers are cut at h = z0 + hl/2 + i*hl while h < z1. Spans go left to
 * right; inside a span the bricks follow extrusionOrder(n).
 * A span is split into n0 = ceil(span / wmax) equal bricks (a span narrower
 * than wmin gets one narrow brick). With stagger (default), n0+1 is used
 * when that keeps width >= wmin and the extra brick flips the count to the
 * opposite parity of the overlapping span in the layer below (or of the
 * layer index, if there is no overlap). A span that already fills with one
 * brick (n0 == 1) is never split. stagger:false keeps the unstaggered n0
 * (and the old n0-1 fallback when n0 would be narrower than wmin).
 * @param {Block} outline whole arrangement: outer outline, voids, beams
 * @param {{hl?:number, wmin?:number, wmax?:number, z0?:number, z1?:number, stagger?:boolean, stats?:object}} [o]
 */
// Previous-layer span ends and brick counts, reused across layers (grows only).
let _pa = new Float64Array(16), _pb = new Float64Array(16), _pn = new Int16Array(16), _pm = 0;
let _ca = new Float64Array(16), _cb = new Float64Array(16), _cn = new Int16Array(16);

function _growSpans(need) {
  if (need <= _ca.length) return;
  let cap = _ca.length;
  while (cap < need) cap *= 2;
  const na = new Float64Array(cap); na.set(_ca); _ca = na;
  const nb = new Float64Array(cap); nb.set(_cb); _cb = nb;
  const nn = new Int16Array(cap); nn.set(_cn); _cn = nn;
}

/** Brick count for a span of length `len`. See brickGenerator. */
function brickCount(len, wmin, wmax, stagger, wantOdd) {
  let n0 = Math.max(1, Math.ceil(len / wmax - 1e-9));
  if (!stagger) {
    if (n0 > 1 && len / n0 < wmin) {
      const viol = (m) => {
        const w = len / m;
        return w < wmin ? wmin - w : w > wmax ? w - wmax : 0;
      };
      if (viol(n0 - 1) < viol(n0)) n0--;
    }
    return n0;
  }
  if (n0 === 1) return 1; // a single brick already fills the span
  if ((n0 & 1) === (wantOdd ? 1 : 0)) return n0;
  if (len / (n0 + 1) >= wmin - 1e-9) return n0 + 1;
  return n0;
}

/** Overlapping previous-layer span with the largest overlap, or -1. */
function overlappingPrev(a, b) {
  let best = -1, bestOv = 0;
  for (let i = 0; i < _pm; i++) {
    const ov = Math.min(b, _pb[i]) - Math.max(a, _pa[i]);
    if (ov > bestOv) {
      bestOv = ov;
      best = i;
    }
  }
  return best;
}

export function* brickGenerator(outline, o = {}) {
  const hl = o.hl ?? 0.2;
  const wmin = o.wmin ?? 0.5;
  const wmax = o.wmax ?? 1.0;
  const z0 = o.z0 ?? 0;
  const z1 = o.z1 ?? topOf(outline);
  const stagger = o.stagger !== false;
  const stats = o.stats;
  const row = [0, 0, 0, 0, 0, 0];
  _pm = 0;
  for (let k = 0; ; k++) {
    const h = z0 + (k + 0.5) * hl;
    if (!(h < z1)) break;
    let sp = 0;
    for (const [a, b] of spansAt(outline, h, stats)) {
      const len = b - a;
      if (len < 1e-9) continue;
      let wantOdd = (k & 1) === 0; // even layer prefers odd n, if no overlap
      const prev = stagger ? overlappingPrev(a, b) : -1;
      if (prev >= 0) wantOdd = (_pn[prev] & 1) === 0;
      const n = brickCount(len, wmin, wmax, stagger, wantOdd);
      _growSpans(sp + 1);
      _ca[sp] = a;
      _cb[sp] = b;
      _cn[sp] = n;
      const w = len / n;
      for (const i of extrusionOrder(n)) {
        row[0] = a + (i + 0.5) * w;
        row[1] = z0 + (k + 1) * hl;
        row[2] = w;
        row[3] = k;
        row[4] = sp;
        row[5] = i;
        yield row;
      }
      sp++;
    }
    // swap current span table into "previous" for the next layer
    const ta = _pa, tb = _pb, tn = _pn;
    _pa = _ca; _pb = _cb; _pn = _cn;
    _ca = ta; _cb = tb; _cn = tn;
    _pm = sp;
  }
}

/**
 * Block of rectangles for a brick stream: hl tall, width w, top-centre at
 * (x, z). Pen-up travels between them. Starts at the origin of the frame.
 */
export function brickRects(bricks, o = {}) {
  const hl = o.hl ?? 0.2;
  const fills = o.fills ?? ["#d9534f66", "#3d6b6466", "#e0a40066"];
  const stroke = o.stroke ?? "ink";
  const width = o.lineWidth ?? 0.03;
  const items = [];
  let px = 0, py = 0;
  const q = Math.PI / 2;
  for (const [x, z, w, , sp] of bricks) {
    const x0 = x - 0.5 * w, y0 = z - hl;
    const dx = x0 - px, dy = y0 - py, dist = Math.hypot(dx, dy);
    if (dist > 1e-9) {
      const a = Math.atan2(dy, dx);
      items.push(new Arc(0, a), new Arc(dist, 0, { width: 0 }), new Arc(0, -a));
    }
    const st = { stroke, width, fill: fills[sp % fills.length] };
    // hinges carry the style too, so a fill / stroke run is not cut at every corner
    items.push(
      new Arc(w, 0, st), new Arc(0, q, st), new Arc(hl, 0, st), new Arc(0, q, st),
      new Arc(w, 0, st), new Arc(0, q, st), new Arc(hl, 0, st), new Arc(0, q, st),
    );
    px = x0;
    py = y0;
  }
  return new Seq(items);
}

/**
 * Outline plus its bricks, for show(). Both are placed at the frame origin.
 * @param {Block} outline
 * @param {object} [o] same as brickGenerator, plus brickRects options
 *   (fills, stroke, lineWidth) and outlineWidth (default 0.05)
 */
export function brickPreview(outline, o = {}) {
  const hl = o.hl ?? 0.2;
  const rects = brickRects(brickGenerator(outline, o), { ...o, hl });
  const styled = new Paint(outline, { stroke: o.outlineStroke ?? "ink", width: o.outlineWidth ?? 0.05 });
  return arrange([place(styled, [0, 0, 0, 0]), place(rects, [0, 0, 0, 0])]);
}

/** Number of bricks and their total area (width * hl), for quick checks. */
export function brickStats(outline, o = {}) {
  const hl = o.hl ?? 0.2;
  let count = 0, area = 0;
  for (const r of brickGenerator(outline, o)) {
    count++;
    area += r[2] * hl;
  }
  return { count, area };
}
