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

import { Arc, Block, Helix, Seq, Slice, Paint, asBlock, composeIface, arcIface } from "./blocks.js";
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
  if (block && block.type === "flatArrange") {
    // v97: the same rows, read back from flatArrange() (no block tree, no arc generators)
    const t = block.rows;
    for (let i = 0; i < block.m; i++) {
      const k = 5 * i;
      row[0] = t[k]; row[1] = t[k + 1]; row[2] = t[k + 2]; row[3] = t[k + 3]; row[4] = t[k + 4];
      yield row;
    }
    return;
  }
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
 * v97: walkArrange(block) captured once as a Float64Array of [x, y, θ, s, dθ] rows. walkArrange,
 * spansAt, topOf and brickGenerator accept the result instead of the block and see the same numbers,
 * so the block tree (e.g. a spine cross-section) need not stay reachable while the bricks are streamed.
 * @param {Block} block
 * @returns {{type: "flatArrange", rows: Float64Array, m: number}}
 */
export function flatArrange(block) {
  let m = 0;
  for (const r of walkArrange(block)) m++;
  const rows = new Float64Array(5 * m);
  let k = 0;
  for (const r of walkArrange(block)) {
    rows[k] = r[0]; rows[k + 1] = r[1]; rows[k + 2] = r[2]; rows[k + 3] = r[3]; rows[k + 4] = r[4];
    k += 5;
  }
  return { type: "flatArrange", rows, m };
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
  // Scratch buffers must be created at call time. Module-level arrays and
  // typed arrays in a preloaded module are frozen in flash (Moddable XS on
  // ESP32), and writing them throws TypeError: not extensible or not writable.
  // cutsY writes into `cut`; that was the first on-device failure in
  // esp32-bench (buildDuck -> plan -> brickGenerator -> spansAt).
  const cut = new Float64Array(6);
  const enter = new MinHeap();
  const leave = new MinHeap();
  const span = [0, 0];
  for (const [x, y, th, s, d] of walkArrange(block)) {
    const n = cutsY(x, y, th, s, d, h, cut);
    for (let i = 0; i < n; i++) {
      const down = Math.sin(th + cut[i * 3 + 1]) < 0;
      (down ? enter : leave).push(cut[i * 3 + 2]);
    }
  }
  const eps = 1e-9;
  while (enter.length) {
    const a = enter.pop();
    while (leave.length && leave.peek() < a - eps) {
      leave.pop(); // a leave before any enter: broken outline
      if (stats) stats.unmatched++;
    }
    if (!leave.length) {
      if (stats) stats.unmatched++;
      return;
    }
    let b = leave.pop();
    while (enter.length && enter.peek() <= b + eps) {
      enter.pop();
      if (!leave.length) {
        if (stats) stats.unmatched++;
        break;
      }
      b = Math.max(b, leave.pop());
    }
    span[0] = a;
    span[1] = b;
    yield span;
  }
  if (leave.length && stats) stats.unmatched += leave.length;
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
// Previous/current-layer span tables used to live at module scope (reused
// across layers, growing only). They are now locals of brickGenerator: the
// same preload freeze that broke _cut would also make writing into these
// typed arrays fail (and _growSpans would be unable to replace them if they
// were `const`).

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

export function* brickGenerator(outline, o = {}) {
  const hl = o.hl ?? 0.2;
  const wmin = o.wmin ?? 0.5;
  const wmax = o.wmax ?? 1.0;
  const z0 = o.z0 ?? 0;
  const z1 = o.z1 ?? topOf(outline);
  const stagger = o.stagger !== false;
  const stats = o.stats;
  const row = [0, 0, 0, 0, 0, 0];
  // Span tables for stagger: previous layer (p*) and current layer (c*).
  // Allocated here so they are writable when this module is preloaded.
  let pa = new Float64Array(16), pb = new Float64Array(16), pn = new Int16Array(16), pm = 0;
  let ca = new Float64Array(16), cb = new Float64Array(16), cn = new Int16Array(16);
  const growSpans = (need) => {
    if (need <= ca.length) return;
    let cap = ca.length;
    while (cap < need) cap *= 2;
    const na = new Float64Array(cap); na.set(ca); ca = na;
    const nb = new Float64Array(cap); nb.set(cb); cb = nb;
    const nn = new Int16Array(cap); nn.set(cn); cn = nn;
  };
  const overlappingPrev = (a, b) => {
    let best = -1, bestOv = 0;
    for (let i = 0; i < pm; i++) {
      const ov = Math.min(b, pb[i]) - Math.max(a, pa[i]);
      if (ov > bestOv) {
        bestOv = ov;
        best = i;
      }
    }
    return best;
  };
  for (let k = 0; ; k++) {
    const h = z0 + (k + 0.5) * hl;
    if (!(h < z1)) break;
    let sp = 0;
    for (const [a, b] of spansAt(outline, h, stats)) {
      const len = b - a;
      if (len < 1e-9) continue;
      let wantOdd = (k & 1) === 0; // even layer prefers odd n, if no overlap
      const prev = stagger ? overlappingPrev(a, b) : -1;
      if (prev >= 0) wantOdd = (pn[prev] & 1) === 0;
      const n = brickCount(len, wmin, wmax, stagger, wantOdd);
      growSpans(sp + 1);
      ca[sp] = a;
      cb[sp] = b;
      cn[sp] = n;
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
    const ta = pa, tb = pb, tn = pn;
    pa = ca; pb = cb; pn = cn;
    ca = ta; cb = tb; cn = tn;
    pm = sp;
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

/* ------------------------------------------------------------------------- *
 * Printing the spine.
 * ------------------------------------------------------------------------- */

const SEAM_EPS = 1e-9;

function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** Offset length of one arc. Same rule as emitArc: s' = s - d * dθ (a hinge becomes a fillet). */
function offsetLength(s, th, d) {
  return Math.abs(th) >= 1e-12 ? s - d * th : s;
}

/** Advance pose [x, y, θ] by one arc, in place. */
function stepArc(pose, s, th) {
  const h = 0.5 * th;
  const chord = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
  pose[0] += chord * Math.cos(pose[2] + h);
  pose[1] += chord * Math.sin(pose[2] + h);
  pose[2] += th;
}

/**
 * The printed spine: for every layer and every brick one closed bead along
 * the outline, offset sideways by the brick's x, with the width of the brick.
 *
 * The block is a lazy arc stream like Helix: [s, Δθ, extra] rows (one reused
 * row, copy to keep). It starts at the first point of `outline` (heading 0 in
 * the block's frame), travels to the first bead and so on. Every row carries
 * an absolute nozzle height `extra.z` (top of the bead).
 *
 * One bead (R = rampLen, Ro = overlap, W = wipe, Lo = length of the offset
 * outline), distance u along the bead:
 *   [0, R]            hl rises 0 → full          (nozzle at layer z, thin start)
 *   [R, Lo]           full bead
 *   [Lo, Lo + Ro]     hl falls full → 0          (covers the start again)
 *   [Lo + Ro, +W]     hl 0: wipe, no flow, print speed
 * Over the overlap the two ramps add up to one full bead, so the volume of a
 * bead is exactly width * hl * Lo. Then a pen-up jog (width 0) to the next
 * bead, whose start seam is `jog` further along the neutral outline (the seam
 * keeps advancing over all beads of all layers, in neutral-axis length, so
 * the seams of one layer are staggered).
 *
 * Widths set the speed in the exporter (printer nominalWidth, nominalSpeed,
 * maxSpeed); the block only sets `extra.speed` when opts.speed is given.
 *
 * Offset convention: the bead x > 0 goes to the side offset(outline, +x) goes.
 * Not meant to sit under reverse / mirror / offset / scale.
 *
 * With `stopAtSingle` (default) the layers stop at the first layer that is a
 * single brick: that is where the blade starts. plan().blade has its width and
 * the neutral seam the blade continues at (see spineWithBlade). With no single
 * brick layer, opts.blade (an object or true) puts the blade on top of the last
 * layer, its bottom width opts.blade.ew_bottom or min(wmax, width of the last layer).
 *
 * @param {Block} outline closed neutral-axis outline of the cutter
 * @param {Block|Iterable} crossSection the brickGenerator input (outline +
 *   voids + beams) or an iterable of brick rows [x, z_top, width, layer, span, brick]
 * @param {{hl?:number, wmin?:number, wmax?:number, z0?:number, z1?:number,
 *   stagger?:boolean, rampLen?:number, overlap?:number, wipe?:number,
 *   jog?:number, seam0?:number, stopAtSingle?:boolean, speed?:number, blade?:object|boolean}} [opts]
 *   rampLen 10, overlap = rampLen, wipe 5, jog 25 (mm); speed in mm/min.
 */
export class SpineBrickwork extends Block {
  constructor(outline, crossSection, opts = {}, fields = {}) {
    super("spine", fields);
    this.outline = asBlock(outline);
    this.cross = crossSection;
    const rampLen = Number(opts.rampLen ?? 10);
    this.opts = {
      hl: opts.hl ?? 0.2,
      wmin: opts.wmin ?? 0.5,
      wmax: opts.wmax ?? 1.0,
      z0: opts.z0 ?? 0,
      z1: opts.z1,
      stagger: opts.stagger !== false,
      rampLen,
      overlap: Number(opts.overlap ?? rampLen),
      wipe: Number(opts.wipe ?? 5),
      jog: Number(opts.jog ?? 25),
      seam0: Number(opts.seam0 ?? 0),
      stopAtSingle: opts.stopAtSingle !== false,
      speed: opts.speed == null ? undefined : Number(opts.speed),
      blade: opts.blade || null,
    };
    // v97: a one-shot iterable of brick rows is kept as an array (the bricks are walked twice)
    if (!isBlockLike(crossSection) && crossSection != null && !Array.isArray(crossSection)) {
      this.cross = Array.from(crossSection, (r) => Array.from(r));
    }
    this._table = null;   // {n, S, T, C, Ln, clamped}: the neutral outline (Float64Arrays)
    this._bricksSrc = null; // flatArrange(cross) or the brick-row array
    this._layout = null;  // {stop, nBeads, blade, bladeSeam, zEnd}
  }

  /**
   * v97: the neutral outline as Float64Arrays: S (lengths), T (turns), C (cumulative length, n+1). Cached.
   * @returns {{n:number, S:Float64Array, T:Float64Array, C:Float64Array, Ln:number, clamped:number}}
   */
  table() {
    if (this._table) return this._table;
    let n = 0;
    for (const row of this.outline.arcs()) n++;
    const S = new Float64Array(n), T = new Float64Array(n), C = new Float64Array(n + 1);
    let i = 0;
    for (const row of this.outline.arcs()) {
      S[i] = row[0];
      T[i] = row[1] || 0;
      i++;
    }
    C[0] = 0;
    for (let j = 0; j < n; j++) C[j + 1] = C[j] + S[j];
    this._table = { n, S, T, C, Ln: C[n], clamped: 0 };
    return this._table;
  }

  /**
   * v97: a fresh stream of brick rows [x, z_top, width, layer, span, brick] (one reused row), in print
   * order: brickGenerator over the cross-section (captured once with flatArrange), or the given rows.
   */
  bricks() {
    const o = this.opts;
    if (!this._bricksSrc) this._bricksSrc = isBlockLike(this.cross) ? flatArrange(this.cross) : this.cross || [];
    const src = this._bricksSrc;
    return src.type === "flatArrange"
      ? brickGenerator(src, { hl: o.hl, wmin: o.wmin, wmax: o.wmax, z0: o.z0, z1: o.z1, stagger: o.stagger })
      : src[Symbol.iterator]();
  }

  /**
   * v97: one counting pass over bricks(): where the beads stop (first single-brick layer), how many
   * beads there are, the blade and its seam. No bead list is kept. Cached.
   * @returns {{stop:number, nBeads:number, blade:object|null, bladeSeam:number, zEnd:number}}
   */
  layout() {
    if (this._layout) return this._layout;
    const o = this.opts;
    const Ln = this.table().Ln;
    let stop = Infinity;
    let blade = null;
    let nBeads = 0, zEnd = 0, any = false;
    // the layer being read: its brick count, its first brick, its extent; the bricks before it
    let layer = NaN, cnt = 0, fx = 0, fz = 0, fw = 0, a = Infinity, b = -Infinity, lastZ = 0, before = 0, zBefore = 0;
    const closeLayer = () => {
      if (o.stopAtSingle && cnt === 1 && stop === Infinity) {
        stop = layer;
        blade = { layer, width: fw, x: fx, z: fz - o.hl };
        nBeads = before;
        zEnd = zBefore;
        return true;
      }
      return false;
    };
    let done = false;
    for (const r of this.bricks()) {
      any = true;
      if (r[3] !== layer) {
        if (cnt > 0 && closeLayer()) { done = true; break; }
        before += cnt;
        if (cnt > 0) zBefore = lastZ;
        layer = r[3]; cnt = 0; a = Infinity; b = -Infinity;
        fx = r[0]; fz = r[1]; fw = r[2];
      }
      cnt++;
      a = Math.min(a, r[0] - 0.5 * r[2]);
      b = Math.max(b, r[0] + 0.5 * r[2]);
      lastZ = r[1];
    }
    if (!done && !(cnt > 0 && closeLayer())) {
      nBeads = before + cnt;
      zEnd = cnt > 0 ? lastZ : zBefore;
      if (o.blade && any) {
        // no single-brick layer: the blade goes on top of the last layer
        const bo = typeof o.blade === "object" ? o.blade : {};
        blade = { layer: layer + 1, width: bo.ew_bottom ?? Math.min(o.wmax, b - a), x: 0, z: lastZ };
      }
    }
    const bladeSeam = Ln > 0 ? (((o.seam0 + nBeads * o.jog) % Ln) + Ln) % Ln : 0;
    if (blade) blade.seam = bladeSeam;
    this._layout = { stop, nBeads, blade, bladeSeam, zEnd };
    return this._layout;
  }

  /**
   * Neutral outline and the bead list, built on demand (v97: not cached, nothing uses it while printing).
   * @returns {{n:number, S:Float64Array, T:Float64Array, C:Float64Array, Ln:number,
   *   beads:object[], blade:object|null, bladeSeam:number, zEnd:number, clamped:number}}
   */
  plan() {
    const t = this.table();
    const L = this.layout();
    return { n: t.n, S: t.S, T: t.T, C: t.C, Ln: t.Ln, beads: this.beads(), blade: L.blade, bladeSeam: L.bladeSeam, zEnd: L.zEnd, clamped: t.clamped };
  }

  /** Bead table [{k, x, z, w, layer, span, brick, seam}], fresh objects. */
  beads() {
    const o = this.opts;
    const Ln = this.table().Ln;
    const stop = this.layout().stop;
    const beads = [];
    for (const r of this.bricks()) {
      if (r[3] >= stop) break;
      const k = beads.length;
      beads.push({
        k,
        x: r[0],
        z: r[1],
        w: r[2],
        layer: r[3],
        span: r[4],
        brick: r[5],
        seam: Ln > 0 ? (((o.seam0 + k * o.jog) % Ln) + Ln) % Ln : 0,
      });
    }
    return beads;
  }

  /** Length of the outline offset by d, as it is printed (degenerate arcs count 0). */
  offsetLength(d) {
    const P = this.table();
    let L = 0;
    for (let i = 0; i < P.n; i++) L += Math.max(0, offsetLength(P.S[i], P.T[i], d));
    return L;
  }

  /**
   * Pose of the offset outline at neutral position a (block frame), and the
   * arc index / fraction it falls into. The sideways shift of the start is d
   * toward the side where offset() shortens a left turn.
   */
  seamPose(d, a, out = [0, 0, 0]) {
    const P = this.table();
    const { n, S, T, C, Ln } = P;
    let i0 = 0;
    let f0 = 0;
    if (Ln > 0) {
      const aa = ((a % Ln) + Ln) % Ln;
      i0 = n - 1;
      for (let i = 0; i < n; i++) {
        if (S[i] > SEAM_EPS && aa >= C[i] - SEAM_EPS && aa < C[i + 1] - SEAM_EPS) {
          i0 = i;
          break;
        }
      }
      f0 = Math.min(1, Math.max(0, (aa - C[i0]) / S[i0]));
    }
    const pose = [0, d, 0];
    for (let i = 0; i < i0; i++) stepArc(pose, Math.max(0, offsetLength(S[i], T[i], d)), T[i]);
    if (f0 > 0) stepArc(pose, Math.max(0, offsetLength(S[i0] * f0, T[i0] * f0, d)), T[i0] * f0);
    out[0] = pose[0];
    out[1] = pose[1];
    out[2] = pose[2];
    out.i0 = i0;
    out.f0 = f0;
    return out;
  }

  /** Pen-up move from `cur` to `to` (both [x, y, θ]); Z first when it goes up. cur is updated. */
  *_travel(cur, to, zFrom, zTo, extra, row) {
    const up = zTo > zFrom + 1e-9;
    const down = zTo < zFrom - 1e-9;
    extra.width = 0;
    extra.dw = 0;
    extra.hl = 0;
    extra.dhl = 0;
    extra.dz = 0;
    extra.speed = undefined;
    extra.z = up ? zTo : zFrom;
    if (up) {
      row[0] = 0;
      row[1] = 0;
      yield row;
    }
    const c = Math.cos(cur[2]);
    const s = Math.sin(cur[2]);
    const dx = to[0] - cur[0];
    const dy = to[1] - cur[1];
    const rx = c * dx + s * dy;
    const ry = -s * dx + c * dy;
    const len = Math.hypot(rx, ry);
    const dh = wrapAngle(to[2] - cur[2]);
    if (len > 1e-9) {
      const aim = Math.atan2(ry, rx);
      row[0] = 0;
      row[1] = aim;
      yield row;
      row[0] = len;
      row[1] = 0;
      yield row;
      row[0] = 0;
      row[1] = wrapAngle(dh - aim);
      yield row;
    } else if (Math.abs(dh) > 1e-12) {
      row[0] = 0;
      row[1] = dh;
      yield row;
    }
    cur[0] = to[0];
    cur[1] = to[1];
    cur[2] += dh;
    if (down) {
      extra.z = zTo;
      row[0] = 0;
      row[1] = 0;
      yield row;
    }
  }

  *arcs(_ctx = {}) {
    const P = this.table();
    const L = this.layout();
    const o = this.opts;
    const { n, S, T, Ln } = P;
    if (!(n > 0) || !(Ln > 0)) return;
    const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, z: 0, speed: undefined };
    const row = [0, 0, extra];
    const cur = [0, 0, 0];
    const start = [0, 0, 0];
    let zNow = 0;
    // v97: the bricks are streamed (a second pass of the brick generator), the seam advances by `jog`
    let k = 0;
    for (const r of this.bricks()) {
      if (r[3] >= L.stop) break;
      const bx = r[0], bz = r[1], bw = r[2];
      const seam = Ln > 0 ? (((o.seam0 + k * o.jog) % Ln) + Ln) % Ln : 0;
      k++;
      const d = bx;
      this.seamPose(d, seam, start);
      yield* this._travel(cur, start, zNow, bz, extra, row);
      zNow = bz;

      const Lo = this.offsetLength(d);
      if (!(Lo > 0)) continue;
      const R = Math.min(Math.max(0, o.rampLen), 0.5 * Lo);
      const Ro = Math.min(Math.max(0, o.overlap), 0.5 * Lo);
      const W = Math.max(0, o.wipe);
      const total = Lo + Ro + W;
      const hlFull = o.hl;
      const hlAt = (u) => {
        if (u <= 0) return R > 0 ? 0 : hlFull;
        if (u < R) return (hlFull * u) / R;
        if (u <= Lo) return hlFull;
        if (u < Lo + Ro) return (hlFull * (Lo + Ro - u)) / Ro;
        return 0;
      };
      const marks = [R, Lo, Lo + Ro];
      const { i0, f0 } = start;
      let u = 0;
      let j = 0;
      let guard = 0;
      while (u < total - 1e-9 && guard++ < 1e7) {
        const m = j % (n + 1);
        j++;
        let idx, g0, g1;
        if (m === 0) {
          idx = i0;
          g0 = f0;
          g1 = 1;
        } else if (m === n) {
          idx = i0;
          g0 = 0;
          g1 = f0;
        } else {
          idx = (i0 + m) % n;
          g0 = 0;
          g1 = 1;
        }
        const gl = g1 - g0;
        if (!(gl > 1e-12)) continue;
        const th = T[idx] * gl;
        let s = offsetLength(S[idx] * gl, th, d);
        if (s < 0) {
          s = 0;
          P.clamped++;
        }
        if (s <= 1e-12 && Math.abs(th) < 1e-12) continue;
        let ua = u;
        const u1 = Math.min(u + s, total);
        // split this arc at the ramp marks it contains
        const cuts = [];
        for (const mk of marks) if (mk > ua + 1e-9 && mk < u1 - 1e-9) cuts.push(mk);
        cuts.push(u1);
        for (const ub of cuts) {
          const frac = s > 1e-12 ? (ub - ua) / s : 1;
          const ss = s > 1e-12 ? s * frac : 0;
          const tt = th * frac;
          const h0 = hlAt(ua);
          const h1 = hlAt(ub);
          extra.width = bw;
          extra.dw = 0;
          extra.hl = 0.5 * (h0 + h1);
          extra.dhl = h1 - h0;
          extra.dz = 0;
          extra.z = bz;
          extra.speed = o.speed;
          row[0] = ss;
          row[1] = tt;
          yield row;
          stepArc(cur, ss, tt);
          ua = ub;
        }
        u = u1;
      }
    }
    if (L.blade) {
      const to = this.seamPose(0, L.bladeSeam, [0, 0, 0]);
      yield* this._travel(cur, to, zNow, zNow, extra, row);
    }
  }

  computeInterface(_ctx) {
    let acc = { dx: 0, dy: 0, dtheta: 0, dz: 0 };
    for (const [s, da] of this.arcs()) acc = composeIface(acc, arcIface(s, da));
    acc.dz = this.layout().zEnd;
    return acc;
  }
}

function isBlockLike(x) {
  return x != null && typeof x.arcs === "function" && typeof x.interface === "function";
}

/** Shortcut: new SpineBrickwork(outline, crossSection, opts). */
export function spineBrickwork(outline, crossSection, opts = {}) {
  return new SpineBrickwork(outline, crossSection, opts);
}

/**
 * Spine followed by the tapering blade: the layers up to the first
 * single-brick layer, then a Helix on the neutral axis (offset 0) that
 * starts at the seam where the spine ended, with that layer's width as
 * its bottom width. Returns a Seq with .spine and .helix attached.
 * @param {{H?:number, ew_top?:number, hl?:number}} [opts.blade]
 */
export function spineWithBlade(outline, crossSection, opts = {}) {
  const spine = new SpineBrickwork(outline, crossSection, { ...opts, blade: opts.blade || true });
  const P = spine.layout();
  if (!P.blade) return spine;
  const bo = opts.blade || {};
  const hl = bo.hl ?? spine.opts.hl;
  const Ln = spine.table().Ln;
  const lap = new Slice(spine.outline, P.bladeSeam, P.bladeSeam + Ln);
  const helix = new Helix(lap, { hl, H: bo.H ?? 10, ew_bottom: P.blade.width, ew_top: bo.ew_top ?? 0.5 });
  const out = new Seq([spine, helix]);
  out.spine = spine;
  out.helix = helix;
  return out;
}
