/**
 * Brickwork of an extruded cross-section.
 *
 * The cross-section is an outline (any Block, usually arrange([...]) of an
 * outer outline, voids and beams). Frame: x = offset sideways, y = z.
 * Every layer is cut by the line y = h, h = z0 + hl/2 + i*hl. The solid
 * spans of that line are split into "bricks" (one extrusion line each):
 *   [x_center (offset), z_top (nozzle), width, layer, span, brick]
 *
 * Winding (v108d): the nonzero winding rule, as Canvas ctx.fill() and CXF glyphs use it.
 * Scanning towards +x, an edge that points DOWN (sin heading < 0) adds +1, an edge that
 * points UP adds -1, whichever way the loops wind. The counts go into two min-heaps.
 * Merging them from the left, the winding count starts at 0; a span starts where it
 * leaves 0 and ends where it returns to 0. So an outer loop may be CW or CCW, as long
 * as its holes wind the opposite way. Like Canvas fill, an open subpath is closed by a
 * straight segment back to its start (a new subpath starts after a pen-up travel).
 *
 * Everything is a generator that yields one reused array. Copy the row
 * if you want to keep it.
 */

import { Arc, Block, PlaceAt, Helix, Mirror, Repeat, Reverse, Seq, Paint, asBlock, pose3 } from "./blocks.js";
import { place, arrange, stack, scaleToArea, centerOn } from "./place.js";
import { ata } from "./ata.js";
import { biarc } from "./connector.js";
import { printerDefaults } from "./gcode.js";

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
 * Cuts go into the enter heap (edge points down, +1) or the leave heap (edge points up, -1).
 * Nonzero winding (v108d): pop the smallest x from either heap; all cuts within 1e-9 of
 * that x are taken together. The winding count w changes by +1 / -1 per cut. A span
 * starts where w leaves 0 and ends where w returns to 0 (spans shorter than 1e-9 are
 * dropped, so touching edges give no degenerate span).
 * Open subpaths are closed implicitly: a jump between two pen-down rows (a pen-up
 * travel) ends a subpath; if its end is more than 1e-9 from its start, the straight
 * closing segment is cut too.
 * @param {Block} block
 * @param {number} h
 * @param {{unmatched:number}} [stats] |winding count| left at the end of the scanline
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
  const addCuts = (x, y, th, s, d) => {
    const n = cutsY(x, y, th, s, d, h, cut);
    for (let i = 0; i < n; i++) {
      const down = Math.sin(th + cut[i * 3 + 1]) < 0;
      (down ? enter : leave).push(cut[i * 3 + 2]);
    }
  };
  let sx = 0, sy = 0, ex = 0, ey = 0, open = false; // current subpath: start (sx, sy), end (ex, ey)
  const closeSub = () => {
    if (!open) return;
    open = false;
    const len = Math.hypot(sx - ex, sy - ey);
    if (len > 1e-9) addCuts(ex, ey, Math.atan2(sy - ey, sx - ex), len, 0);
  };
  for (const [x, y, th, s, d] of walkArrange(block)) {
    if (open && Math.hypot(x - ex, y - ey) > 1e-9) closeSub(); // pen-up travel before this row
    if (!open) { sx = x; sy = y; open = true; }
    addCuts(x, y, th, s, d);
    const hh = 0.5 * d;
    const chord = Math.abs(hh) < 1e-12 ? s : (s * Math.sin(hh)) / hh;
    ex = x + chord * Math.cos(th + hh);
    ey = y + chord * Math.sin(th + hh);
  }
  closeSub();
  const eps = 1e-9;
  let w = 0, x0 = 0;
  while (enter.length || leave.length) {
    const x = !leave.length || (enter.length && enter.peek() <= leave.peek()) ? enter.peek() : leave.peek();
    const prev = w;
    while (enter.length && enter.peek() <= x + eps) { enter.pop(); w++; }
    while (leave.length && leave.peek() <= x + eps) { leave.pop(); w--; }
    if (prev === 0 && w !== 0) x0 = x;
    else if (prev !== 0 && w === 0 && x - x0 >= eps) {
      span[0] = x0;
      span[1] = x;
      yield span;
    }
  }
  if (w !== 0 && stats) stats.unmatched += Math.abs(w);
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
 * bead is exactly width * hl * Lo. Then a pen-up move to the next bead.
 *
 * v98 seams: a running neutral-axis position, advanced by overlap + wipe + transition after every
 * bead while printing (so the next bead starts `transition` mm after the previous one ended); no
 * bead count is needed ahead of time.
 * v98 end: after the last bead the nozzle steps in to offset 0 at z = z1 (hs) at the next seam
 * position and follows the neutral outline (zero flow, like the wipe) to its end, i.e. back to the
 * outline's start. So endPose() is the outline's end pose at z1, which is where a Helix on the same
 * outline starts: stack(spine, helix) needs no move between them.
 * The layers go up to z1 (all of them; v97's stopAtSingle and the blade counting pass are gone).
 *
 * Widths set the speed in the exporter (printer nominalWidth, nominalSpeed,
 * maxSpeed); the block only sets `extra.speed` when opts.speed is given.
 *
 * Offset convention: the bead x > 0 goes to the side offset(outline, +x) goes.
 * Not meant to sit under reverse / mirror / offset / scale.
 *
 * @param {Block} outline closed neutral-axis outline of the cutter
 * @param {Block|Iterable} crossSection the brickGenerator input (outline +
 *   voids + beams) or an iterable of brick rows [x, z_top, width, layer, span, brick]
 * @param {{hl?:number, wmin?:number, wmax?:number, z0?:number, z1?:number,
 *   stagger?:boolean, rampLen?:number, overlap?:number, wipe?:number,
 *   transition?:number, seam0?:number, speed?:number}} [opts]
 *   rampLen 10, overlap = rampLen, wipe 5, transition 5 (mm); speed in mm/min.
 *   z1 (hs) is the spine height; default the top of the cross-section.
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
      transition: Number(opts.transition ?? 5),
      seam0: Number(opts.seam0 ?? 0),
      speed: opts.speed == null ? undefined : Number(opts.speed),
      // v109: autoHelix (default false: unchanged brickwork). Single-walled runs of at least
      // minHelixLayers layers are printed as a helix; offset steps every stepFrac of a turn.
      autoHelix: opts.autoHelix === true,
      minHelixLayers: Math.max(1, Math.round(opts.minHelixLayers ?? 3)),
      helixSteps: Math.max(1, Math.round(opts.helixSteps ?? 4)),
      stepFrac: opts.stepFrac,
      gapLen: opts.gapLen,
      overhang: opts.overhang,
    };
    // v97: a one-shot iterable of brick rows is kept as an array (the bricks are walked twice)
    if (!isBlockLike(crossSection) && crossSection != null && !Array.isArray(crossSection)) {
      this.cross = Array.from(crossSection, (r) => Array.from(r));
    }
    // v107h: no cached tables (memory): table() and the bricks are computed again by every consumer
    this._zTop = null;
  }

  /**
   * v97: the neutral outline as Float64Arrays: S (lengths), T (turns), C (cumulative length, n+1).
   * v107h: not cached; a consumer computes it once per walk and passes it on (cutter-cb keeps it in its op).
   * @returns {{n:number, S:Float64Array, T:Float64Array, C:Float64Array, Ln:number, clamped:number}}
   */
  table() {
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
    return { n, S, T, C, Ln: C[n], clamped: 0 };
  }

  /**
   * v97: a fresh stream of brick rows [x, z_top, width, layer, span, brick] (one reused row), in print
   * order: brickGenerator over the cross-section, or the given rows.
   * v107h: the beads are found on the fly: every layer intersects its line with the cross-section block
   * itself (spansAt), no captured flatArrange table; each consumer runs its own scan.
   */
  bricks() {
    const o = this.opts, src = this.cross;
    return isBlockLike(src)
      ? brickGenerator(src, { hl: o.hl, wmin: o.wmin, wmax: o.wmax, z0: o.z0, z1: o.z1, stagger: o.stagger })
      : (src || [])[Symbol.iterator]();
  }

  /** v98: the spine height hs = z1 (or the top of the cross-section / of the given rows). */
  zTop() {
    if (this._zTop != null) return this._zTop;
    const o = this.opts;
    let z = Number(o.z1);
    if (!Number.isFinite(z)) {
      const src = this.cross;
      if (isBlockLike(src)) z = topOf(src);
      else { z = o.z0; for (const r of src || []) if (r[1] > z) z = r[1]; }
    }
    this._zTop = z;
    return z;
  }

  /** v98: how far (neutral length) the seam moves from one bead to the next. */
  seamAdvance() {
    const o = this.opts;
    return Math.max(0, o.overlap) + Math.max(0, o.wipe) + Math.max(0, o.transition);
  }

  /** Part interface (see place.js stack): starts at the outline start, z set by its own rows. */
  startPose() {
    return [0, 0, 0, null];
  }

  /** Part interface: the outline's end pose (= its start) at z1. Direct, no walk. */
  endPose() {
    const p = pose3(this.outline.interface());
    return [p[0], p[1], p[2], this.zTop()];
  }

  zRange() {
    return [this.opts.z0, this.zTop()];
  }

  /** Neutral outline and the bead list, built on demand (nothing uses it while printing). */
  plan() {
    const t = this.table();
    return { n: t.n, S: t.S, T: t.T, C: t.C, Ln: t.Ln, beads: this.beads(t), zEnd: this.zTop(), clamped: t.clamped };
  }

  /** Bead table [{k, x, z, w, layer, span, brick, seam}], fresh objects (render2D / checks only). */
  beads(P = this.table()) {
    const Ln = P.Ln;
    const adv = this.seamAdvance();
    let seam = Ln > 0 ? ((this.opts.seam0 % Ln) + Ln) % Ln : 0;
    const beads = [];
    for (const r of this.bricks()) {
      beads.push({ k: beads.length, x: r[0], z: r[1], w: r[2], layer: r[3], span: r[4], brick: r[5], seam });
      if (Ln > 0) seam = (seam + adv) % Ln;
    }
    return beads;
  }

  /** v98: extruded volume (mm³): Σ width · hl · offset length over the bricks (no G-code walk). */
  volume() {
    if (this.opts.autoHelix) return this._volumeRows();
    const hl = this.opts.hl, P = this.table();
    let v = 0;
    for (const r of this.bricks()) v += r[2] * hl * this.offsetLength(r[0], P);
    return v;
  }

  /** v109: extruded volume from the arc rows (autoHelix: brick beads and helix), same integral as gcodeStats. */
  _volumeRows() {
    let v = 0;
    for (const [s, , ex] of this.arcs()) {
      const len = Math.abs(s);
      if (len < 1e-9 || !ex || ex.width === 0) continue;
      const w = ex.width, dw = ex.dw || 0, hl = ex.hl || 0, dhl = ex.dhl || 0;
      const h0 = Math.max(0, hl - 0.5 * dhl), h1 = Math.max(0, hl + 0.5 * dhl);
      const w0 = w - 0.5 * dw, w1 = w + 0.5 * dw;
      v += len * ((w0 * h0 + w1 * h1) / 3 + (w0 * h1 + w1 * h0) / 6);
    }
    return v;
  }

  /** Length of the outline offset by d, as it is printed (degenerate arcs count 0). */
  offsetLength(d, P = this.table()) {
    let L = 0;
    for (let i = 0; i < P.n; i++) L += Math.max(0, offsetLength(P.S[i], P.T[i], d));
    return L;
  }

  /**
   * Pose of the offset outline at neutral position a (block frame), and the
   * arc index / fraction it falls into. The sideways shift of the start is d
   * toward the side where offset() shortens a left turn.
   */
  seamPose(d, a, out = [0, 0, 0], P = this.table()) {
    const { n, S, T, C, Ln } = P;
    let i0 = 0;
    let f0 = 0;
    if (Ln > 0) {
      let aa = ((a % Ln) + Ln) % Ln;
      if (aa >= Ln - 1e-11) aa = 0; // v109a: same boundary rule as _helixAlong
      i0 = n - 1;
      for (let i = 0; i < n; i++) {
        if (S[i] > SEAM_EPS && C[i + 1] > aa + 1e-11 && aa >= C[i] - SEAM_EPS) {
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


  // ---------------------------------------------------------------------------------------------
  // v109: autoHelix — brickwork layers, with single-walled runs printed as a helix (vase mode).
  // ---------------------------------------------------------------------------------------------

  /** Spans of the cross-section at height h: count, and first / last x. */
  _spans(h) {
    let count = 0, a = 0, b = 0;
    for (const s of spansAt(this.cross, h)) {
      if (count === 0) a = s[0];
      b = s[1];
      count++;
    }
    return { count, a, b };
  }

  /** One span no wider than wmax. */
  _single(h) {
    const s = this._spans(h);
    return s.count === 1 && s.b - s.a <= this.opts.wmax + 1e-9;
  }

  /** Wall centre offset and width at height h (single span expected). */
  _wall(h, out) {
    const s = this._spans(h);
    if (s.count >= 1) {
      out.d = 0.5 * (s.a + s.b);
      out.w = Math.max(0.05, s.b - s.a);
    }
    return out;
  }

  /**
   * Layers [k0, k1) of a helical section starting at k0: the run of single-walled layers, shortened to
   * the last layer boundary before the wall stops being single anywhere inside (checked helixSteps
   * times per layer). 0 when fewer than minHelixLayers remain.
   */
  _helixRun(k0, nLayers, single) {
    const o = this.opts, hl = o.hl;
    let k1 = k0;
    while (k1 < nLayers && single[k1]) k1++;
    if (k1 - k0 < o.minHelixLayers) return 0;
    const zS = o.z0 + k0 * hl;
    const steps = Math.max(1, o.helixSteps | 0);
    for (let k = k0; k < k1; k++) {
      for (let j = 0; j < steps; j++) {
        const h = o.z0 + (k + (j + 0.5) / steps) * hl;
        if (!this._single(Math.min(h, o.z0 + k1 * hl - 1e-6))) {
          const kk = h <= zS + hl ? k0 : k; // boundary before h
          return kk - k0 >= o.minHelixLayers ? kk - k0 : 0;
        }
      }
    }
    return k1 - k0;
  }

  *_arcsAuto() {
    const P = this.table();
    const o = this.opts;
    const { Ln } = P;
    if (!(P.n > 0) || !(Ln > 0) || !isBlockLike(this.cross)) return;
    const hl = o.hl, z0 = o.z0, z1 = this.zTop();
    let nLayers = 0;
    while (z0 + (nLayers + 0.5) * hl < z1) nLayers++;
    const single = new Uint8Array(nLayers);
    for (let k = 0; k < nLayers; k++) single[k] = this._single(z0 + (k + 0.5) * hl) ? 1 : 0;
    // brick rows per layer (same rows and order as the plain brickwork)
    const layers = [];
    for (let k = 0; k < nLayers; k++) layers.push([]);
    for (const r of this.bricks()) if (r[3] < nLayers) layers[r[3]].push([r[0], r[1], r[2]]);

    const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, z: 0, speed: undefined };
    const row = [0, 0, extra];
    const st = { cur: [0, 0, 0], zNow: 0, seam: ((o.seam0 % Ln) + Ln) % Ln, wLast: o.wmin, P };
    let k = 0;
    while (k < nLayers) {
      const m = single[k] ? this._helixRun(k, nLayers, single) : 0;
      if (m > 0) {
        yield* this._helixSection(st, z0 + k * hl, z0 + (k + m) * hl, extra, row);
        k += m;
      } else {
        for (const b of layers[k]) yield* this._bead(st, b[0], b[1], b[2], extra, row);
        k++;
      }
    }
    yield* this._endRun(st, extra, row);
  }

  /** One plain brickwork bead at offset d, top bz, width bw (same as the loop in arcs()). */
  *_bead(st, d, bz, bw, extra, row) {
    const o = this.opts, P = st.P, Ln = P.Ln, n = P.n, cur = st.cur, hl = o.hl;
    const adv = this.seamAdvance();
    const start = [0, 0, 0];
    this.seamPose(d, st.seam, start, P);
    st.seam = (st.seam + adv) % Ln;
    yield* this._travel(cur, start, st.zNow, bz, extra, row);
    st.zNow = bz;
    st.wLast = bw;
    const Lo = this.offsetLength(d, P);
    if (!(Lo > 0)) return;
    const R = Math.min(Math.max(0, o.rampLen), 0.5 * Lo);
    const Ro = Math.min(Math.max(0, o.overlap), 0.5 * Lo);
    const W = Math.max(0, o.wipe);
    const total = Lo + Ro + W;
    const hlAt = (u) => {
      if (u <= 0) return R > 0 ? 0 : hl;
      if (u < R) return (hl * u) / R;
      if (u <= Lo) return hl;
      if (u < Lo + Ro) return (hl * (Lo + Ro - u)) / Ro;
      return 0;
    };
    const marks = [R, Lo, Lo + Ro];
    const { i0, f0 } = start;
    let u = 0, j = 0, guard = 0;
    while (u < total - 1e-9 && guard++ < 1e7) {
      const m = j % (n + 1);
      j++;
      let idx, g0, g1;
      if (m === 0) { idx = i0; g0 = f0; g1 = 1; }
      else if (m === n) { idx = i0; g0 = 0; g1 = f0; }
      else { idx = (i0 + m) % n; g0 = 0; g1 = 1; }
      const gl = g1 - g0;
      if (!(gl > 1e-12)) continue;
      const th = P.T[idx] * gl;
      let s = offsetLength(P.S[idx] * gl, th, d);
      if (s < 0) { s = 0; P.clamped++; }
      if (s <= 1e-12 && Math.abs(th) < 1e-12) continue;
      let ua = u;
      const u1 = Math.min(u + s, total);
      const cuts = [];
      for (const mk of marks) if (mk > ua + 1e-9 && mk < u1 - 1e-9) cuts.push(mk);
      cuts.push(u1);
      for (const ub of cuts) {
        const frac = s > 1e-12 ? (ub - ua) / s : 1;
        const ss = s > 1e-12 ? s * frac : 0;
        const tt = th * frac;
        const h0 = hlAt(ua), h1 = hlAt(ub);
        extra.width = bw; extra.dw = 0; extra.hl = 0.5 * (h0 + h1); extra.dhl = h1 - h0;
        extra.dz = 0; extra.z = bz; extra.speed = o.speed;
        row[0] = ss; row[1] = tt;
        yield row;
        stepArc(cur, ss, tt);
        ua = ub;
      }
      u = u1;
    }
  }

  /** v98 end: step in to offset 0 at z1, follow the neutral outline to its end. */
  *_endRun(st, extra, row) {
    const o = this.opts, P = st.P, Ln = P.Ln, n = P.n, cur = st.cur, hl = o.hl;
    const hs = this.zTop();
    const to = this.seamPose(0, st.seam, [0, 0, 0], P);
    yield* this._travel(cur, to, st.zNow, hs, extra, row);
    const seam = st.seam;
    if (seam > SEAM_EPS && seam < Ln - SEAM_EPS) {
      const i0 = to.i0, f0 = to.f0;
      for (let i = i0; i < n; i++) {
        const gl = i === i0 ? 1 - f0 : 1;
        if (!(gl > 1e-12)) continue;
        const ss = P.S[i] * gl, tt = P.T[i] * gl;
        if (ss <= 1e-12 && Math.abs(tt) < 1e-12) continue;
        extra.width = st.wLast; extra.dw = 0; extra.hl = 0; extra.dhl = 0;
        extra.dz = 0; extra.z = hs; extra.speed = o.speed;
        row[0] = ss; row[1] = tt;
        yield row;
        stepArc(cur, ss, tt);
      }
    }
  }

  /**
   * Helical section zS → zE (m layers): travel to the seam on the wall centre, one entry turn
   * zS → zS + hl with the bead height 0 → hl, rising turns up to zE, one flat closing turn at zE
   * with the bead height hl → 0. The offset follows the wall centre in steps of stepFrac·Ln
   * (irrational fraction of a turn), each change bridged by a biarc across a short gap.
   */
  *_helixSection(st, zS, zE, extra, row) {
    const o = this.opts, P = st.P, Ln = P.Ln, hl = o.hl, cur = st.cur;
    const m = Math.max(1, Math.round((zE - zS) / hl));
    const wall = this._wall(Math.min(zS + 0.5 * hl, zE - 1e-6), { d: 0, w: o.wmax });
    const start = this.seamPose(wall.d, st.seam, [0, 0, 0], P);
    yield* this._travel(cur, start, st.zNow, zS, extra, row);
    st.zNow = zS;
    const H = { zS, zE, m, s: 0, total: (m + 1) * Ln, d: wall.d, w: wall.w, u: st.seam, P };
    const phi = (Math.sqrt(5) - 1) / 2;
    const stepLen = Math.max(1e-3, Math.min(0.5, o.stepFrac ?? 1 / (2 + phi)) * Ln);
    let gap = Math.max(0.5, o.gapLen ?? 3);
    if (gap > 0.5 * stepLen) gap = 0.5 * stepLen;
    const maxDD = (o.overhang ?? 1) * hl * (stepLen / Ln); // 45°: one layer height per turn
    const next = { d: 0, w: 0 };
    let since = 0; // neutral length since the last adjustment point
    let guard = 0;
    while (H.s < H.total - 1e-9 && guard++ < 1e6) {
      const toAdj = stepLen - since;
      const left = H.total - H.s;
      if (toAdj >= left - 1e-9) {
        yield* this._helixAlong(st, H, left, extra, row);
        break;
      }
      // adjustment point at H.s + toAdj: new offset from the wall there
      const sAdj = H.s + toAdj;
      this._wall(this._helixZ(H, Math.min(sAdj, m * Ln) - (sAdj > m * Ln ? 1e-6 : 0)), next);
      let dN = next.d;
      if (dN > H.d + maxDD) dN = H.d + maxDD;
      if (dN < H.d - maxDD) dN = H.d - maxDD;
      if (Math.abs(dN - H.d) <= 1e-4 || toAdj < gap + 1e-6) {
        yield* this._helixAlong(st, H, toAdj, extra, row);
        if (Math.abs(dN - H.d) <= 1e-4) H.w = next.w;
        since = 0;
        continue;
      }
      yield* this._helixAlong(st, H, toAdj - gap, extra, row);
      // biarc connector across the gap, from offset H.d to dN
      const uB = H.u + gap;
      const to = this.seamPose(dN, uB, [0, 0, 0], P);
      const pieces = [];
      let len = 0;
      for (const a of biarc([cur[0], cur[1], cur[2]], [to[0], to[1], to[2]]).arcs()) {
        pieces.push([a[0], a[1] || 0]);
        len += Math.abs(a[0]);
      }
      const s0 = H.s, s1 = H.s + gap;
      const z0 = st.zNow, w0 = H.w, h0 = this._helixHl(H, s0);
      const z1 = this._helixZ(H, s1), w1 = next.w, h1 = this._helixHl(H, s1);
      let acc = 0;
      for (const [ss, tt] of pieces) {
        const ta = len > 0 ? acc / len : 0;
        acc += Math.abs(ss);
        const tb = len > 0 ? acc / len : 1;
        if (ss <= 1e-12 && Math.abs(tt) < 1e-12) continue;
        extra.width = 0.5 * (w0 + (w1 - w0) * ta + w0 + (w1 - w0) * tb);
        extra.dw = (w1 - w0) * (tb - ta);
        extra.hl = 0.5 * (h0 + (h1 - h0) * ta + h0 + (h1 - h0) * tb);
        extra.dhl = (h1 - h0) * (tb - ta);
        extra.dz = (z1 - z0) * (tb - ta);
        extra.z = undefined;
        extra.speed = o.speed;
        row[0] = ss; row[1] = tt;
        yield row;
        stepArc(cur, ss, tt);
      }
      st.zNow = z1;
      H.s = s1;
      H.u = uB;
      H.d = dN;
      H.w = w1;
      since = 0;
    }
    st.zNow = zE;
    st.wLast = H.w;
  }

  /** Nozzle height at helix distance s (neutral). */
  _helixZ(H, s) {
    const hl = this.opts.hl;
    return s >= H.m * H.P.Ln ? H.zE : H.zS + (hl * s) / H.P.Ln;
  }

  /** Bead height at helix distance s: 0 → hl over the entry turn, hl → 0 over the closing turn. */
  _helixHl(H, s) {
    const hl = this.opts.hl, Ln = H.P.Ln;
    if (s <= 0) return 0;
    if (s < Ln) return (hl * s) / Ln;
    if (s <= H.m * Ln) return hl;
    if (s < H.total) return (hl * (H.total - s)) / Ln;
    return 0;
  }

  /** Follow the outline offset by H.d for neutral length len, splitting at arc ends and helix phase marks. */
  *_helixAlong(st, H, len, extra, row) {
    const o = this.opts, P = H.P, Ln = P.Ln, n = P.n, cur = st.cur, d = H.d;
    const end = Math.min(H.total, H.s + len);
    let guard = 0;
    while (H.s < end - 1e-9 && guard++ < 1e7) {
      // v109a: uu within 1e-11 below an arc end (or Ln) belongs to the next arc (wrapping Ln -> 0);
      // the old SEAM_EPS window fell through to the last arc and emitted its bogus remainder.
      let uu = ((H.u % Ln) + Ln) % Ln;
      if (uu >= Ln - 1e-11) uu = 0;
      // zero-length hinges at uu (corner turns), emitted once per position like the brickwork beads
      if (H.hingeAt !== H.u) {
        H.hingeAt = H.u;
        for (let q = 0; q < n; q++) {
          if (!(P.S[q] <= SEAM_EPS && Math.abs(P.T[q]) > 1e-12)) continue;
          const at = P.C[q] >= Ln - 1e-11 ? 0 : P.C[q];
          if (Math.abs(at - uu) > 1e-9) continue;
          const tt = P.T[q];
          let ss = offsetLength(0, tt, d);
          if (ss < 0) ss = 0;
          if (ss > 1e-12 || Math.abs(tt) > 1e-12) {
            const hh = this._helixHl(H, H.s);
            extra.width = H.w; extra.dw = 0; extra.hl = hh; extra.dhl = 0; extra.dz = 0;
            extra.z = undefined; extra.speed = o.speed;
            row[0] = ss; row[1] = tt;
            yield row;
            stepArc(cur, ss, tt);
          }
        }
      }
      let i = -1;
      for (let q = 0; q < n; q++) {
        if (P.S[q] > SEAM_EPS && P.C[q + 1] > uu + 1e-11) { i = q; break; }
      }
      if (i < 0) break;
      const arcLeft = P.C[i + 1] - uu;
      let ds = Math.min(end - H.s, arcLeft);
      // phase marks
      for (const mk of [Ln, H.m * Ln]) if (mk > H.s + 1e-9 && mk < H.s + ds - 1e-9) ds = mk - H.s;
      const f = P.S[i] > SEAM_EPS ? ds / P.S[i] : 0;
      const tt = P.T[i] * f;
      let ss = offsetLength(P.S[i] * f, tt, d);
      if (ss < 0) ss = 0;
      const s0 = H.s, s1 = H.s + ds;
      if (ss > 1e-12 || Math.abs(tt) > 1e-12) {
        const h0 = this._helixHl(H, s0), h1 = this._helixHl(H, s1);
        extra.width = H.w; extra.dw = 0;
        extra.hl = 0.5 * (h0 + h1); extra.dhl = h1 - h0;
        extra.dz = this._helixZ(H, s1) - this._helixZ(H, s0);
        extra.z = undefined;
        extra.speed = o.speed;
        row[0] = ss; row[1] = tt;
        yield row;
        stepArc(cur, ss, tt);
      }
      st.zNow = this._helixZ(H, s1);
      H.s = s1;
      H.u += ds;
    }
  }

  *arcs(_ctx = {}) {
    if (this.opts.autoHelix) {
      yield* this._arcsAuto();
      return;
    }
    const P = this.table();
    const o = this.opts;
    const { n, S, T, Ln } = P;
    if (!(n > 0) || !(Ln > 0)) return;
    const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, z: 0, speed: undefined };
    const row = [0, 0, extra];
    const cur = [0, 0, 0];
    const start = [0, 0, 0];
    let zNow = 0;
    // v98: running seam (neutral length), advanced by overlap + wipe + transition per bead
    const adv = this.seamAdvance();
    let seam = ((o.seam0 % Ln) + Ln) % Ln;
    let wLast = o.wmin;
    for (const r of this.bricks()) {
      const bx = r[0], bz = r[1], bw = r[2];
      const d = bx;
      this.seamPose(d, seam, start, P);
      seam = (seam + adv) % Ln;
      yield* this._travel(cur, start, zNow, bz, extra, row);
      zNow = bz;
      wLast = bw;

      const Lo = this.offsetLength(d, P);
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
    // v98 end: step in to offset 0 at z1 (the next seam), then follow the neutral outline to its end
    const hs = this.zTop();
    const to = this.seamPose(0, seam, start, P);
    yield* this._travel(cur, to, zNow, hs, extra, row);
    if (seam > SEAM_EPS && seam < Ln - SEAM_EPS) {
      const i0 = to.i0, f0 = to.f0;
      for (let i = i0; i < n; i++) {
        const gl = i === i0 ? 1 - f0 : 1;
        if (!(gl > 1e-12)) continue;
        const ss = S[i] * gl, tt = T[i] * gl;
        if (ss <= 1e-12 && Math.abs(tt) < 1e-12) continue;
        extra.width = wLast; extra.dw = 0; extra.hl = 0; extra.dhl = 0;
        extra.dz = 0; extra.z = hs; extra.speed = o.speed;
        row[0] = ss;
        row[1] = tt;
        yield row;
        stepArc(cur, ss, tt);
      }
    }
  }

  /** v98: direct (outline end, dz = z1), no walk of the rows. */
  computeInterface(_ctx) {
    const e = this.endPose();
    return { dx: e[0], dy: e[1], dtheta: e[2], dz: e[3] };
  }
}

function isBlockLike(x) {
  return x != null && typeof x.arcs === "function" && typeof x.interface === "function";
}

/** Shortcut: new SpineBrickwork(outline, crossSection, opts). */
export function spineBrickwork(outline, crossSection, opts = {}) {
  return new SpineBrickwork(outline, crossSection, opts);
}

/** v98: spine(outline, cross, opts) — the spine part (same as spineBrickwork). */
export const spine = spineBrickwork;

/**
 * v98: the blade part — a Helix on the neutral outline (offset 0, no seams), from the outline's start;
 * in stack(spine, helix) it starts where the spine ended (z = hs) and rises to hs + H. Its widths are
 * its own (ew_bottom default 1.0, ew_top 0.5), independent of the spine's wmin / wmax.
 */
export function blade(outline, o = {}) {
  return new Helix(outline, { hl: o.hl ?? 0.2, H: o.H ?? 10, ew_bottom: o.ew_bottom ?? 1.0, ew_top: o.ew_top ?? 0.5 });
}

/**
 * Compat (v98): stack(spine(outline, cross, opts), blade(outline, opts.blade)), with .spine and .helix.
 * opts.jog / stopAtSingle are ignored (seams: overlap + wipe + transition; layers up to z1);
 * opts.blade: {H, ew_bottom, ew_top, hl} (hl defaults to the spine's), false = spine only.
 */
export function spineWithBlade(outline, crossSection, opts = {}) {
  const { blade: bo0, ...so } = opts;
  const sp = new SpineBrickwork(outline, crossSection, so);
  if (bo0 === false) return sp;
  const bo = bo0 && typeof bo0 === "object" ? bo0 : {};
  const helix = blade(sp.outline, { ...bo, hl: bo.hl ?? sp.opts.hl });
  const out = stack(sp, helix);
  out.spine = sp;
  out.helix = helix;
  return out;
}

/**
 * v98: {volume (mm³), minutes, rate (mm³/min)} of a print job without walking its rows: spine bricks
 * (Σ w·hl·offset length), helix (outline length · H · mean width), through stack / arrange / place.
 * minutes = volume / the printer's flow rate (nominalSpeed · nominalWidth · layer, or speed · width · layer
 * when nominalSpeed is 0); travel and wipes are not counted.
 */
export function printInfo(block, printer = {}) {
  let volume = 0;
  const visit = (b) => {
    if (!b) return;
    if (b.type === "spine" && typeof b.volume === "function") volume += b.volume();
    else if (b.type === "helix" && b.outline) volume += b.outline.length() * b.H * 0.5 * (b.ew_bottom + b.ew_top);
    else if (b.type === "stack") b.parts.forEach(visit);
    else if (b.type === "seq") b.items.forEach(visit); // v107: placement is seq + placeat
    else if (b.type === "placeat") visit(b.of);
  };
  visit(block);
  const p = printerDefaults(printer || {});
  const rate = p.nominalSpeed > 0
    ? p.nominalSpeed * 60 * (p.nominalWidth > 0 ? p.nominalWidth : p.width) * p.layer
    : p.speed * p.width * p.layer;
  return { volume, minutes: rate > 0 ? volume / rate : NaN, rate };
}

/**
 * v106: the cookie-cutter spine cross-section of Examples/spineBrickwork as one block (seq + placeat):
 * outer outline, void (mirrored), beam. x = offset from the cutter outline, y = z.
 */
export function spineCross({ hs = 5.0, wst = 1.2, w = 0.71 } = {}) {
  const deg = Math.PI / 180, oo = Infinity;
  const half1 = new Seq([ata([0, 0, 0], [2.5, 1.8, 90 * deg], oo, 3, 0.5)]);
  const outerHalf = new Seq([half1, ata(half1.interface(), [0.5 * wst, hs, 180 * deg], 1.5, 0, oo), new Arc(0.5 * wst, 0)]);
  const outline = new Seq([outerHalf, new Reverse(outerHalf)]);
  const voidHalf = new Seq([
    ata([0, w, 0], [2.5 - w, 1.8, 90 * deg], oo, 3 - w, 0.5),
    ata([2.5 - w, 1.8, 90 * deg], [0.25, hs - 1.2 * w, 180 * deg], 1.5 - w, 0, oo),
    new Arc(0.25, 0),
  ]);
  const hole = new Mirror(new Seq([voidHalf, new Reverse(voidHalf)]), 0);
  const beam = new Repeat(new Seq([new Arc(0.25, 0), new Arc(0, 90 * deg), new Arc(hs - 2.2 * w, 0), new Arc(0, 90 * deg), new Arc(0.25, 0)]), 2);
  return new Seq([new PlaceAt([0, 0, 0], outline), new PlaceAt([0, w, 180 * deg], hole), new PlaceAt([0, w, 0], beam)], { name: "spineCross" });
}

/**
 * v106: a printable cookie cutter (spine + Helix blade) on a closed CCW outline, scaled so the cookie
 * area is area mm² (2000 mm² = 20 cm²; null keeps the outline's size). Its start pose is set so
 * placeat([x, y, θ], cutter) puts the cookie's centroid at (x, y), rotated by θ.
 * Extra fields: .outline (the scaled outline), .cross, .opts.
 */
export function cookieCutter(outline, o = {}) {
  const { area = 2000, hs = 5.0, wst = 1.2, w = 0.71, hl = 0.2, H = 10, ew_bottom = 1.0, ew_top = 0.5 } = o;
  const shape = area ? scaleToArea(outline, area) : asBlock(outline);
  const cross = o.cross || spineCross({ hs, wst, w });
  const opts = { hl, wmin: 0.5, wmax: 1.0, z0: 0, z1: hs, rampLen: 10, overlap: 10, wipe: 5, transition: 5, ...(o.spine || {}) };
  const cutter = stack(spine(shape, cross, opts), blade(shape, { hl, H, ew_bottom, ew_top }));
  centerOn(cutter, shape);
  cutter.outline = shape;
  cutter.cross = cross;
  cutter.opts = opts;
  return cutter;
}

/**
 * v109: one-piece cookie-cutter cross-section: the spine (same outer profile, void and centre beam as
 * spineCross) whose outer wall continues above hs as the tapered blade, from width wst at hs to wb mm
 * (default 0.5 = ew_top) at hs + H. Solid, so brickwork fills the base with several beads and the blade
 * is one bead; with autoHelix the blade becomes a helix. Frame: x = offset sideways, y = z.
 */
export function onePieceCross({ hs = 5.0, wst = 1.2, w = 0.71, H = 10, wb = 0.5, wb0 = 1.0 } = {}) {
  const deg = Math.PI / 180, oo = Infinity;
  const half1 = new Seq([ata([0, 0, 0], [2.5, 1.8, 90 * deg], oo, 3, 0.5)]);
  const side = new Seq([half1, ata(half1.interface(), [0.5 * wst, hs, 180 * deg], 1.5, 0, oo)]);
  const xt = 0.5 * wb, top = hs + H;
  const xb = 0.5 * wb0; // blade bottom half width (1.0 mm wide, like the Helix blade's ew_bottom)
  const bladeLen = Math.hypot(xb - xt, H);
  const dirR = Math.atan2(H, xt - xb); // heading of the right blade edge, going up
  const dirL = Math.atan2(-H, xt - xb); // heading of the left blade edge, going down
  const outer = new Seq([
    side,
    new Arc(0.5 * wst - xb, 0), // step in from the spine top (wst) to the blade bottom
    new Arc(0, dirR - Math.PI), new Arc(bladeLen, 0), // right blade edge
    new Arc(0, Math.PI - dirR), new Arc(2 * xt, 0), // top
    new Arc(0, dirL - Math.PI), new Arc(bladeLen, 0), // left blade edge
    new Arc(0, Math.PI - dirL), new Arc(0.5 * wst - xb, 0), // step out to the spine top
    new Arc(0, 0 - Math.PI), new Arc(0, Math.PI), new Reverse(side), // left side down (side turned by 180°)
  ]);
  const voidHalf = new Seq([
    ata([0, w, 0], [2.5 - w, 1.8, 90 * deg], oo, 3 - w, 0.5),
    ata([2.5 - w, 1.8, 90 * deg], [0.25, hs - 1.2 * w, 180 * deg], 1.5 - w, 0, oo),
    new Arc(0.25, 0),
  ]);
  const hole = new Mirror(new Seq([voidHalf, new Reverse(voidHalf)]), 0);
  const beam = new Repeat(new Seq([new Arc(0.25, 0), new Arc(0, 90 * deg), new Arc(hs - 2.2 * w, 0), new Arc(0, 90 * deg), new Arc(0.25, 0)]), 2);
  return new Seq([new PlaceAt([0, 0, 0], outer), new PlaceAt([0, w, 180 * deg], hole), new PlaceAt([0, w, 0], beam)], { name: "onePieceCross" });
}

/**
 * v109: test cross-section brickwork → helix → brickwork: a wide base (width 4, z 0…2), a thin wall
 * (width 0.8) that leans sideways by 1.5 mm between z 3 and 8, and a wider rim on top (z 9…11,
 * x −1…2). The leaning wall makes the helix change its offset in steps.
 */
export function flangedCross() {
  const pts = [[-2, 0], [2, 0], [2, 2], [0.4, 3], [1.9, 8], [2, 9], [2, 11], [-1, 11], [-1, 9], [1.1, 8], [-0.4, 3], [-2, 2]];
  const items = [];
  let h = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
    const a = Math.atan2(y1 - y0, x1 - x0);
    items.push(new Arc(0, wrapAngle(a - h)), new Arc(Math.hypot(x1 - x0, y1 - y0), 0));
    h = a;
  }
  return new Seq(items, { name: "flangedCross" });
}

/**
 * v109: a one-piece cookie cutter (onePieceCross on the scaled outline) printed by SpineBrickwork;
 * opts.autoHelix false (default) = all brickwork layers, true = single-walled blade as a helix.
 * Centred like cookieCutter: placeat([x, y, θ], cutter) puts the cookie centroid at (x, y).
 */
export function onePieceCutter(outline, o = {}) {
  const { area = 2000, hs = 5.0, wst = 1.2, w = 0.71, hl = 0.2, H = 10, wb = 0.5 } = o;
  const shape = area ? scaleToArea(outline, area) : asBlock(outline);
  const cross = o.cross || onePieceCross({ hs, wst, w, H, wb });
  const opts = { hl, wmin: 0.5, wmax: 1.0, z0: 0, rampLen: 10, overlap: 10, wipe: 5, transition: 5, ...o };
  delete opts.area; delete opts.cross;
  const cutter = new SpineBrickwork(shape, cross, opts);
  centerOn(cutter, shape);
  cutter.outline = shape;
  cutter.cross = cross;
  // v109a: centroid-aligned 2D outline (like makeCutter), so the 2D preview matches the 3D placement
  const preview = new Seq([shape]);
  preview.start = cutter.start;
  cutter.preview = preview;
  return cutter;
}
