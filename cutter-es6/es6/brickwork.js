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

import { Arc, Block, PlaceAt, Helix, Mirror, Repeat, Reverse, Seq, Paint, asBlock, pose3, trackRow } from "./blocks.js";
import { place, arrange, stack, scaleToArea, centerOn } from "./place.js";
import { ata } from "./ata.js";
import { biarc } from "./connector.js"; // v110: ThreadShell flank biarcs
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
export function* spansAt(block, h, stats, scratch) {
  // Scratch buffers must be created at call time. Module-level arrays and
  // typed arrays in a preloaded module are frozen in flash (Moddable XS on
  // ESP32), and writing them throws TypeError: not extensible or not writable.
  // cutsY writes into `cut`; that was the first on-device failure in
  // esp32-bench (buildDuck -> plan -> brickGenerator -> spansAt).
  // v109b: brickGenerator passes one scratch set reused across its layers (the heaps are empty
  // again when a scanline ends); other callers get their own.
  const cut = scratch ? scratch.cut : new Float64Array(6);
  const enter = scratch ? scratch.enter : new MinHeap();
  const leave = scratch ? scratch.leave : new MinHeap();
  const span = scratch ? scratch.span : [0, 0];
  if (scratch) { enter.clear(); leave.clear(); }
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
 * when that keeps width >= wmin and n0 has the same parity as the layer index
 * (v109b: even layers prefer an odd brick count, odd layers an even one, so beads
 * are less likely to line up vertically). A span that already fills with one
 * brick (n0 == 1) is never split. stagger:false keeps the unstaggered n0
 * (and the old n0-1 fallback when n0 would be narrower than wmin).
 * @param {Block} outline whole arrangement: outer outline, voids, beams
 * @param {{hl?:number, wmin?:number, wmax?:number, z0?:number, z1?:number, stagger?:boolean, stats?:object}} [o]
 */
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
  const scratch = { cut: new Float64Array(6), enter: new MinHeap(), leave: new MinHeap(), span: [0, 0] };
  for (let k = 0; ; k++) {
    const h = z0 + (k + 0.5) * hl;
    if (!(h < z1)) break;
    let sp = 0;
    for (const [a, b] of spansAt(outline, h, stats, scratch)) {
      const len = b - a;
      if (len < 1e-9) continue;
      const wantOdd = (k & 1) === 0; // v109b: even layer prefers odd n
      const n = brickCount(len, wmin, wmax, stagger, wantOdd);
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
    const hl = this.opts.hl, P = this.table();
    let v = 0;
    for (const r of this.bricks()) v += r[2] * hl * this.offsetLength(r[0], P);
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
      // v109b: first arc that contains aa; if none does (rounding), the last arc with length
      i0 = -1;
      let lastLen = -1;
      for (let i = 0; i < n; i++) {
        if (!(S[i] > SEAM_EPS)) continue;
        lastLen = i;
        if (C[i + 1] > aa + 1e-11 && aa >= C[i] - SEAM_EPS) {
          i0 = i;
          break;
        }
      }
      if (i0 < 0) i0 = Math.max(0, lastLen);
      f0 = S[i0] > SEAM_EPS ? Math.min(1, Math.max(0, (aa - C[i0]) / S[i0])) : 0;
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
    else if (b.type === "revolvedHelix" || b.type === "threadShell" || b.type === "profiledSpokeMesh" || b.type === "profiledHelix" || b.type === "spiralDisk" || b.type === "spiralAnnulus") { // v109b, v110, v111: from the rows (entry / closing ramps included)
      for (const [s, , ex] of b.arcs()) {
        const len = Math.abs(s);
        if (len < 1e-9 || !ex || ex.width === 0) continue;
        const w = ex.width, dw = ex.dw || 0, h = ex.hl || 0, dh = ex.dhl || 0;
        const h0 = Math.max(0, h - 0.5 * dh), h1 = Math.max(0, h + 0.5 * dh), w0 = w - 0.5 * dw, w1 = w + 0.5 * dw;
        volume += len * ((w0 * h0 + w1 * h1) / 3 + (w0 * h1 + w1 * h0) / 6);
      }
    }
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
 * is one bead. Frame: x = offset sideways, y = z.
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
 * v109: a one-piece cookie cutter (onePieceCross on the scaled outline) printed by SpineBrickwork
 * (regular brickwork layers; v109b removed autoHelix).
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

/**
 * v109b: RevolvedHelix — a single-wall helical (vase) wall on a surface of revolution, centred at (0, 0).
 * The radius r(z) and the wall width w(z) are numbers or functions of the absolute height z.
 * The path is a series of half circles between the points (+r, 0) and (−r, 0) on the surface: the half
 * circle from radius r0 to r1 has radius (r0 + r1) / 2 and its centre shifted to ((r0 − r1) / 2, 0), so
 * position and tangent match exactly at every seam (no connectors).
 * Starts at (+r(z0), 0) heading +π/2 (like the primer spiral). m = round(height / hl) layers:
 *   entry turn   z0 → z0 + hl, 2 half turns, dz = hl/2, bead height 0 → hl/2 → hl
 *   rising turns z0 + hl → z1, 2·(m − 1) half turns, dz = hl/2, bead height hl
 *   closing turn at z1, 2 half turns, dz = 0, bead height hl → hl/2 → 0
 * z1 = z0 + m·hl, so brickwork stacked on top sits flush. Rows carry extra.dz (relative), so the part
 * starts at the z it is given; startPose() reports z0 for stack().
 */
export class RevolvedHelix extends Block {
  constructor(r, height, opts = {}, fields = {}) {
    super("revolvedHelix", fields);
    this.r = typeof r === "function" ? r : () => Number(r);
    this.height = Number(height);
    this.hl = Number(opts.hl ?? 0.2);
    const w = opts.width ?? 0.75;
    this.w = typeof w === "function" ? w : () => Number(w);
    this.z0 = Number(opts.z0 ?? 0);
    this.speed = opts.speed == null ? undefined : Number(opts.speed);
    this.layers = Math.max(1, Math.round(this.height / this.hl));
    this.z1 = this.z0 + this.layers * this.hl;
  }

  startPose() {
    return [this.r(this.z0), 0, Math.PI / 2, this.z0];
  }

  endPose() {
    return [this.r(this.z1), 0, Math.PI / 2, this.z1];
  }

  zRange() {
    return [this.z0, this.z1];
  }

  computeInterface(_ctx) {
    return { dx: this.r(this.z1) - this.r(this.z0), dy: 0, dtheta: 0, dz: this.z1 - this.z0 };
  }

  *arcs(_ctx = {}) {
    const hl = this.hl, z0 = this.z0, m = this.layers, z1 = this.z1;
    const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, speed: this.speed };
    const row = [0, 0, extra];
    // half turns j = 0 .. 2m+1: j < 2m rising (z0 + j·hl/2 → z0 + (j+1)·hl/2), then 2 closing half turns at z1
    for (let j = 0; j < 2 * m + 2; j++) {
      const closing = j >= 2 * m;
      const za = closing ? z1 : z0 + j * hl / 2;
      const zb = closing ? z1 : Math.min(z1, z0 + (j + 1) * hl / 2);
      const R = closing ? this.r(z1) : 0.5 * (this.r(za) + this.r(zb));
      const w0 = this.w(za), w1 = this.w(zb);
      // bead height at the start / end of this half turn
      let h0, h1;
      if (j === 0) { h0 = 0; h1 = hl / 2; }
      else if (j === 1) { h0 = hl / 2; h1 = hl; }
      else if (j === 2 * m) { h0 = hl; h1 = hl / 2; }
      else if (j === 2 * m + 1) { h0 = hl / 2; h1 = 0; }
      else { h0 = hl; h1 = hl; }
      extra.width = 0.5 * (w0 + w1);
      extra.dw = w1 - w0;
      extra.hl = 0.5 * (h0 + h1);
      extra.dhl = h1 - h0;
      extra.dz = zb - za;
      row[0] = Math.PI * R;
      row[1] = Math.PI;
      yield row;
    }
  }
}

/** v109b: revolvedHelix(r, height, {hl = 0.2, width = 0.75, z0 = 0, speed}) — see RevolvedHelix. */
export function revolvedHelix(r, height, opts = {}) {
  return new RevolvedHelix(r, height, opts);
}

/**
 * v110b: ThreadShell — a single-wall helical (vase) shell whose radius follows a symmetric thread
 * profile derived from the fundamental V-triangle (H = P / (2 tan α)), centred at (0, 0) like
 * RevolvedHelix. Options (all optional, ISO 68-1 M20 bolt defaults):
 *   majorDia 20 mm (basic major diameter D = 2·rMajor), pitch 2.5 mm, threadAngle 60° (included V
 *   angle 2α: 60° ISO, 29° Acme, 30° Tr, 90° printable 45° overhang), majorFlat 0.125 (fraction of
 *   pitch, 0..0.48), majorFillet 0 (fraction of pitch, >= 0), minorFlat 0 (0..0.48),
 *   minorFillet 0.144 (>= 0), starts 1, leftHand false, height 12, hl 0.2, width 0.75, z0 0,
 *   speed, p 1 (biarc parameter).
 * The bead rises hl per turn, so one thread wave (valley → tip → valley) spans
 *   dPhiWave = 2π / |h·starts − hl / pitch| of bead rotation (h = ±1 hand). The half wave
 *   (valley → tip) is built once from exact arcs (flats, fillet biarcs, flank biarcs, and sharp
 *   corner turns when fillet === 0); the second half is the same arcs in reverse order.
 * m = round(height / hl) layers: entry turn (bead height 0 → hl), m − 1 rising turns, closing turn
 * at z1 = z0 + m·hl (bead height hl → 0). startPose() is [rValley, 0, π/2, z0].
 */
export class ThreadShell extends Block {
  constructor(opts = {}, fields = {}) {
    super("threadShell", fields);
    const num = (v, d) => (v == null || !Number.isFinite(Number(v)) ? d : Number(v));
    this.majorDia = Math.max(1e-2, num(opts.majorDia, 20));
    this.pitch = Math.max(1e-3, num(opts.pitch, 2.5));
    this.threadAngle = Math.min(175, Math.max(5, num(opts.threadAngle, 60)));
    this.starts = Math.max(1, Math.round(num(opts.starts, 1)));
    this.leftHand = !!opts.leftHand;
    this.hand = this.leftHand ? -1 : 1;

    const P = this.pitch;
    const alpha = (this.threadAngle * Math.PI) / 360;
    const sinA = Math.sin(alpha), cosA = Math.cos(alpha), tanA = Math.tan(alpha);
    const H = P / (2 * tanA);
    const slope = 1 / tanA;
    const tanHalfBeta = cosA / (1 + sinA);
    const rMajor = this.majorDia / 2;

    let fMaj = Math.max(0, Math.min(0.48, num(opts.majorFlat, 0.125)));
    let fMin = Math.max(0, Math.min(0.48, num(opts.minorFlat, 0)));
    if (fMaj + fMin > 0.96) {
      const s = 0.96 / (fMaj + fMin);
      fMaj *= s;
      fMin *= s;
    }
    let rfMaj = Math.max(0, num(opts.majorFillet, 0));
    let rfMin = Math.max(0, num(opts.minorFillet, 0.144));

    // Clamp fillets so uFlank0 <= uFlank1 (never self-intersecting)
    const uMinCorner = 0.5 * fMin * P;
    const uMajCorner = P / 2 - 0.5 * fMaj * P;
    const avail = Math.max(0, uMajCorner - uMinCorner);
    const duMin = rfMin > 0 ? (fMin > 0 ? Math.min(rfMin * P * tanHalfBeta, uMinCorner) * sinA : rfMin * P * cosA) : 0;
    const duMaj = rfMaj > 0 ? (fMaj > 0 ? Math.min(rfMaj * P * tanHalfBeta, P / 2 - uMajCorner) * sinA : rfMaj * P * cosA) : 0;
    if (duMin + duMaj > avail && duMin + duMaj > 1e-12) {
      const s = (avail * 0.999999) / (duMin + duMaj);
      rfMin *= s;
      rfMaj *= s;
    }

    this.majorFlat = fMaj;
    this.minorFlat = fMin;
    this.majorFillet = rfMaj;
    this.minorFillet = rfMin;

    const fMajRef = fMaj > 0 ? fMaj : (rfMaj > 0 ? 2 * rfMaj * cosA : 0);
    const fMinRef = fMin > 0 ? fMin : (rfMin > 0 ? 2 * rfMin * cosA : 0);
    const rApexMaj = rMajor + fMajRef * H;
    const rApexMin = rApexMaj - H;
    const rMinBasic = rApexMin + fMinRef * H;

    let uMinFlatEnd = 0, uFlank0 = 0, rMinVal = rMinBasic, Rmin = rfMin * P, uMinC = 0, rMinC = 0;
    if (fMin > 0) {
      if (Rmin > 0) {
        let t = Rmin * tanHalfBeta;
        if (t > uMinCorner) { t = uMinCorner; Rmin = t / tanHalfBeta; }
        uMinFlatEnd = uMinCorner - t;
        uFlank0 = uMinCorner + t * sinA;
        uMinC = uMinFlatEnd;
        rMinC = rMinBasic + Rmin;
      } else {
        uMinFlatEnd = uMinCorner;
        uFlank0 = uMinCorner;
      }
    } else if (Rmin > 0) {
      uMinFlatEnd = 0;
      uFlank0 = Rmin * cosA;
      uMinC = 0;
      rMinC = rApexMin + Rmin / sinA;
      rMinVal = rMinC - Rmin;
    } else {
      rMinVal = rApexMin;
    }

    let uMajFlatStart = P / 2, uFlank1 = P / 2, rMajVal = rMajor, Rmaj = rfMaj * P, uMajC = P / 2, rMajC = 0;
    if (fMaj > 0) {
      if (Rmaj > 0) {
        let t = Rmaj * tanHalfBeta;
        if (t > P / 2 - uMajCorner) { t = P / 2 - uMajCorner; Rmaj = t / tanHalfBeta; }
        uMajFlatStart = uMajCorner + t;
        uFlank1 = uMajCorner - t * sinA;
        uMajC = uMajFlatStart;
        rMajC = rMajor - Rmaj;
      } else {
        uMajFlatStart = uMajCorner;
        uFlank1 = uMajCorner;
      }
    } else if (Rmaj > 0) {
      uMajFlatStart = P / 2;
      uFlank1 = P / 2 - Rmaj * cosA;
      uMajC = P / 2;
      rMajC = rApexMaj - Rmaj / sinA;
      rMajVal = rMajC + Rmaj;
    } else {
      rMajVal = rApexMaj;
    }

    this.H = H;
    this._slope = slope;
    this._rApexMin = rApexMin;
    this._rApexMaj = rApexMaj;
    this._uMinFlatEnd = uMinFlatEnd;
    this._uFlank0 = uFlank0;
    this._uFlank1 = uFlank1;
    this._uMajFlatStart = uMajFlatStart;
    this._Rmin = Rmin;
    this._uMinC = uMinC;
    this._rMinC = rMinC;
    this._Rmaj = Rmaj;
    this._uMajC = uMajC;
    this._rMajC = rMajC;

    this.rValley = Math.max(1e-3, rMinVal);
    this.rTip = rMajVal;
    this.cylinder = !(this.rTip > this.rValley + 1e-9) || rMinVal < 1e-3;
    if (this.cylinder) this.rTip = this.rValley;

    this.height = num(opts.height, 12);
    this.hl = Math.max(1e-3, num(opts.hl, 0.2));
    this.width = num(opts.width, 0.75);
    this.z0 = num(opts.z0, 0);
    this.speed = opts.speed == null ? undefined : Number(opts.speed);
    this.p = num(opts.p, 1);
    this.layers = Math.max(1, Math.round(this.height / this.hl));
    this.z1 = this.z0 + this.layers * this.hl;
    // thread phase ψ (mm, axial) at bead angle φ and height z: ψ = z − h·starts·pitch·φ / 2π
    let denom = Math.abs(this.hand * this.starts - this.hl / this.pitch);
    if (denom < 1e-6) denom = 1e-6;
    this.dPhiWave = TAU / denom;
    this.half = this._halfWave();
  }

  /** Derived thread dimensions for UI inspection and tests. */
  profileInfo() {
    const pitchDia = 2 * (this._rApexMin + 0.5 * this.H);
    return {
      majorDia: this.majorDia,
      minorDia: 2 * this.rValley,
      pitchDia,
      depth: this.rTip - this.rValley,
      H: this.H,
      rValley: this.rValley,
      rTip: this.rTip,
    };
  }

  /** Exact 1D profile radius r(u) for axial offset u ∈ [0, P/2] (0 = minor valley, P/2 = major tip). */
  radiusAtU(u) {
    if (this.cylinder) return this.rValley;
    if (u <= this._uMinFlatEnd) return this.rValley;
    if (u < this._uFlank0) {
      const du = u - this._uMinC;
      return this._rMinC - Math.sqrt(Math.max(0, this._Rmin * this._Rmin - du * du));
    }
    if (u <= this._uFlank1) return this._rApexMin + this._slope * u;
    if (u < this._uMajFlatStart) {
      const du = this._uMajC - u;
      return this._rMajC + Math.sqrt(Math.max(0, this._Rmaj * this._Rmaj - du * du));
    }
    return this.rTip;
  }

  /** Exact thread profile radius at bead angle φ and absolute height z. */
  radiusAt(phi, z) {
    if (this.cylinder) return this.rValley;
    const P = this.pitch;
    let u = (z - this.z0 - (this.hand * this.starts * P * phi) / TAU) % P;
    if (u < 0) u += P;
    if (u > P / 2) u = P - u;
    return this.radiusAtU(u);
  }

  _halfWave(dPhiWave = this.dPhiWave) {
    const half = dPhiWave / 2;
    if (this.cylinder) return [[this.rValley * half, half]];
    const P = this.pitch, slope = this._slope, rApexMin = this._rApexMin;
    const uToPhi = (u) => (u / (P / 2)) * half;
    const polarPose = (u, r, drdu) => {
      const phi = uToPhi(u);
      const drdphi = drdu * (P / dPhiWave);
      const th = phi + Math.PI / 2 - Math.atan2(drdphi, r);
      return [r * Math.cos(phi), r * Math.sin(phi), th];
    };
    const emitBiarc = (out, A, B) => {
      for (const [s, da] of biarc(A, B, this.p).arcs()) out.push([s, da]);
    };

    const out = [];
    let curTh = Math.PI / 2;
    // 1. Minor flat
    const phiMinFlat = uToPhi(this._uMinFlatEnd);
    if (phiMinFlat > 1e-12) {
      out.push([this.rValley * phiMinFlat, phiMinFlat]);
      curTh = phiMinFlat + Math.PI / 2;
    }
    // 2. Minor fillet / transition (equal-angle biarcs along the circular fillet)
    if (this._uFlank0 - this._uMinFlatEnd > 1e-12) {
      const gMax = Math.PI / 2 - (this.threadAngle * Math.PI) / 360;
      const segs = gMax > 0.9 ? 3 : 2;
      let prev = polarPose(this._uMinFlatEnd, this.rValley, 0);
      for (let i = 1; i <= segs; i++) {
        const g = (gMax * i) / segs;
        const next = i === segs
          ? polarPose(this._uFlank0, rApexMin + slope * this._uFlank0, slope)
          : polarPose(this._uMinC + this._Rmin * Math.sin(g), this._rMinC - this._Rmin * Math.cos(g), Math.tan(g));
        emitBiarc(out, prev, next);
        prev = next;
      }
      curTh = prev[2];
    }
    // 3. Straight flank (two biarcs through flank midpoint for tight polar accuracy)
    if (this._uFlank1 - this._uFlank0 > 1e-12) {
      const r0 = rApexMin + slope * this._uFlank0;
      const r1 = rApexMin + slope * this._uFlank1;
      const um = 0.5 * (this._uFlank0 + this._uFlank1), rm = 0.5 * (r0 + r1);
      const A = polarPose(this._uFlank0, r0, slope);
      const M = polarPose(um, rm, slope);
      const B = polarPose(this._uFlank1, r1, slope);
      const dth = A[2] - curTh;
      if (Math.abs(dth) > 1e-12) out.push([0, dth]);
      emitBiarc(out, A, M);
      emitBiarc(out, M, B);
      curTh = B[2];
    }
    // 4. Major fillet / transition (equal-angle biarcs along the circular fillet)
    if (this._uMajFlatStart - this._uFlank1 > 1e-12) {
      const gMax = Math.PI / 2 - (this.threadAngle * Math.PI) / 360;
      const segs = gMax > 0.9 ? 3 : 2;
      let prev = polarPose(this._uFlank1, rApexMin + slope * this._uFlank1, slope);
      for (let i = 1; i <= segs; i++) {
        const g = (gMax * (segs - i)) / segs;
        const next = i === segs
          ? polarPose(this._uMajFlatStart, this.rTip, 0)
          : polarPose(this._uMajC - this._Rmaj * Math.sin(g), this._rMajC + this._Rmaj * Math.cos(g), Math.tan(g));
        emitBiarc(out, prev, next);
        prev = next;
      }
      curTh = prev[2];
    }
    // 5. Major flat (or sharp tip turn)
    const phiMajFlat = uToPhi(this._uMajFlatStart);
    const wantTipTh = phiMajFlat + Math.PI / 2;
    if (Math.abs(wantTipTh - curTh) > 1e-12) {
      out.push([0, wantTipTh - curTh]);
      curTh = wantTipTh;
    }
    if (half - phiMajFlat > 1e-12) {
      out.push([this.rTip * (half - phiMajFlat), half - phiMajFlat]);
    }
    return out;
  }

  startPose() {
    return [this.rValley, 0, Math.PI / 2, this.z0];
  }

  endPose() {
    return this.interfacePose();
  }

  zRange() {
    return [this.z0, this.z1];
  }

  computeInterface(_ctx) {
    const e = this.interfacePose();
    return { dx: e[0] - this.rValley, dy: e[1], dtheta: e[2] - Math.PI / 2, dz: this.z1 - this.z0 };
  }

  /** End pose from the (relative) rows, in the start frame's world: cached lazily on the instance. */
  interfacePose() {
    if (!this._end) {
      const tr = this.startPose();
      for (const row of this.arcs()) trackRow(tr, row);
      this._end = tr;
    }
    return this._end.slice();
  }

  *arcs(_ctx = {}) {
    const hl = this.hl, m = this.layers;
    const total = (m + 1) * TAU;
    const extra = { width: this.width, dw: 0, hl: 0, dhl: 0, dz: 0, speed: this.speed };
    const row = [0, 0, extra];
    const half = this.half, nh = half.length, nwave = 2 * nh;
    // scratch poses [x, y, heading] reused for every arc (no per-arc allocations)
    const tr = [this.rValley, 0, Math.PI / 2], e = [0, 0, 0], q = [0, 0, 0];
    let phi = 0;
    for (let k = 0; phi < total - 1e-12; k++) {
      const j = k % nwave;
      const a = j < nh ? half[j] : half[nwave - 1 - j];
      const s = a[0], da = a[1];
      if (Math.abs(s) < 1e-12) {
        if (Math.abs(da) > 1e-12) {
          extra.hl = threadBead(phi, hl, m, total);
          extra.dhl = 0;
          extra.dz = 0;
          row[0] = 0;
          row[1] = da;
          yield row;
          tr[2] += da;
        }
        continue;
      }
      e[0] = tr[0]; e[1] = tr[1]; e[2] = tr[2];
      trackRow(e, a);
      let phiEnd = Math.atan2(e[1], e[0]);
      while (phiEnd <= phi + 1e-12) phiEnd += TAU;
      let t0 = 0, p0 = phi;
      // piece [t0, 1] of this arc, split at the turn boundaries TAU, m·TAU and at the end (m + 1)·TAU
      while (t0 < 1 - 1e-12) {
        const nextB = p0 < TAU - 1e-12 ? TAU : p0 < m * TAU - 1e-12 ? m * TAU : total;
        let pb = phiEnd, t1 = 1;
        if (phiEnd > nextB + 1e-12) {
          pb = nextB;
          let lo = t0, hi = 1;
          for (let it = 0; it < 50; it++) {
            const tm = 0.5 * (lo + hi);
            q[0] = tr[0]; q[1] = tr[1]; q[2] = tr[2];
            threadStep(q, s * tm, da * tm);
            let pq = Math.atan2(q[1], q[0]);
            while (pq <= phi + 1e-12) pq += TAU;
            if (pq < pb) lo = tm; else hi = tm;
          }
          t1 = 0.5 * (lo + hi);
        } else if (phiEnd >= total - 1e-12) {
          pb = total;
        }
        const h0 = threadBead(p0, hl, m, total), h1 = threadBead(pb, hl, m, total);
        extra.hl = 0.5 * (h0 + h1);
        extra.dhl = h1 - h0;
        extra.dz = p0 >= m * TAU - 1e-12 ? 0 : (hl * (pb - p0)) / TAU;
        row[0] = s * (t1 - t0);
        row[1] = da * (t1 - t0);
        yield row;
        t0 = t1;
        p0 = pb;
        if (pb >= total - 1e-12) { phi = total; break; }
      }
      if (phi >= total - 1e-12) break;
      tr[0] = e[0]; tr[1] = e[1]; tr[2] = e[2];
      phi = phiEnd;
    }
  }
}

/** Bead height of a ThreadShell at bead angle q: entry 0 → hl, full hl, closing hl → 0. */
function threadBead(q, hl, m, total) {
  return q <= TAU ? (hl * q) / TAU : q <= m * TAU ? hl : Math.max(0, (hl * (total - q)) / TAU);
}

/** trackRow for an arc without extras (ThreadShell binary search scratch). */
function threadStep(tr, s, d) {
  const h = 0.5 * d;
  const chord = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
  tr[0] += chord * Math.cos(tr[2] + h);
  tr[1] += chord * Math.sin(tr[2] + h);
  tr[2] += d;
}

/** v110b: threadShell(opts) — see ThreadShell. */
export function threadShell(opts = {}) {
  return new ThreadShell(opts);
}
