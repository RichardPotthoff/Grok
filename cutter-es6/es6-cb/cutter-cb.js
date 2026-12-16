/**
 * Callback (non-generator) arc stream for printed cookie cutters:
 * SpineBrickwork + Helix, as stack(spine, blade) / spineWithBlade() builds them
 * (v98), optionally inside arrange([place(...)]). Intended for Moddable XS / ESP32. The browser front
 * end keeps using the generator version in ../es6 (Block.arcs()).
 *
 *   import { cutterCbState, cutterArcsCb } from "./cutter-cb.js";
 *   const st = cutterCbState(job);          // setup, allocates once
 *   cutterArcsCb((row, st) => { ... }, st); // hot path, allocation-free in XS
 *
 * `row` is ONE reused array [s, dθ, extra] (extra is a reused object, too).
 * The rows are the same, bit for bit, as `for (const row of job.arcs())`.
 * Copy what you want to keep. emit() may return false to stop early.
 *
 * WHY CALLBACKS (measured, see ../docs/benchmarks-callback-vs-generator.md)
 * - In XS every generator call creates a generator object that copies its
 *   frame: ~560 B for an empty one, ~690 B with one yield, plus ~98 B for
 *   every {value, done} result. A closure created inside a generator costs
 *   ~470 B, a for-of over a small array ~256 B (array iterator + results).
 *   V8 removes most of this with escape analysis; XS is an interpreter and
 *   allocates all of it, so on an ESP32 it all ends up as GC work.
 * - The duck cookie cutter's generator stream (2508 rows) allocates 4.62 MB
 *   per drain in XS:
 *     helix 3.34 MB: Helix.arcs re-walks Slice(Scale(Seq(duck))) once per
 *       pass, 51 passes, and the slice wraps at the blade seam, so each
 *       pass runs Slice._once twice. Every pass rebuilds ~16 generators
 *       (Slice, _once, Scale, Seq, Seq, 13 Arc), a Scale ctx spread, a
 *       _remember key string and 14 fresh row arrays + 14 destructuring
 *       iterators (~63 KB per pass).
 *     spine 1.26 MB: per outline piece (1329) `cuts = []` and two for-of
 *       loops (marks, cuts): ~0.88 MB; per bead (84) an hlAt closure, a
 *       marks array, a seamPose array and a _travel generator.
 *     arrange/place wrapper ~30 KB (line() builds 5 Blocks every drain).
 *   This callback allocates 832 B per drain (constant), i.e. ~0.
 * - Time per arcs-only drain: XS desktop 12.2 ms -> 4.6 ms, Node 0.89 ms ->
 *   0.12 ms. For full G-code the formatter dominates (see gcode-sink.js).
 *
 * DRAWBACKS
 * - Push, not pull: the consumer cannot pause/resume the stream. Stopping is
 *   possible (return false); resuming needs explicit state: cutter-cursor.js is
 *   the same stream as a pull cursor (explicit state machine, one row per call),
 *   used for UART streaming with flow control (esp32-stream).
 * - A second code path to keep in sync with ../es6/brickwork.js
 *   (SpineBrickwork.arcs/_travel/seamPose), ../es6/blocks.js (Helix.arcs)
 *   and ../es6/place.js (Arrange.arcs/_travel). Any change there must be
 *   mirrored here; bench/compare.js checks bit-identity (run it!).
 * - Only the block shapes listed above are supported; anything else throws
 *   (use the generator stream for those).
 * - In V8 the reused row/extra hold doubles in generic slots, so each store
 *   boxes a HeapNumber (~52 B per row, ~0.13 MB per duck drain). Harmless in
 *   Node, absent in XS (numbers live in the slot).
 *
 * EQUIVALENCE (verified 2026-12-04/05): duck job 2508/2508 rows bit-identical
 * (s, dθ, width, dw, hl, dhl, dz, z, speed compared with Object.is) under
 * Node 24, xst (instrumented build) and plain xst; full G-code md5 identical.
 *
 * Setup precomputes only what is constant per job: the arrange travel rows
 * and each helix outline (one pass of its Slice) as a Float64Array. The spine
 * offset path is computed live, exactly like SpineBrickwork.arcs, with the
 * per-piece arrays/closures replaced by locals and a reused Float64Array.
 * v98: running seam (+ overlap + wipe + transition per bead) and the spine end (offset 0 at z = hs, then the
 * neutral outline back to its start); stack moves are stored rows; part poses are direct (no walk).
 * v97: no bead list; the bricks are streamed from sp.bricks() (the outline
 * table, the layout and the captured cross-section come from setup).
 */
import { walkCtx, helixPassCount, helixBeadHl, travelRows, trackRow } from "../es6/blocks.js";
import { moveTo } from "../es6/place.js";

// Parts are recognised by Block.type, not instanceof: xst does not collapse ".." in
// module paths, so ../es6 reached by two different relative paths can load twice.
const isSpine = (b) => !!b && b.type === "spine" && typeof b.table === "function" && typeof b.zTop === "function";
const isHelix = (b) => !!b && b.type === "helix" && !!b.outline;

const SEAM_EPS = 1e-9;
// --- copies of module-private helpers in ../es6/brickwork.js (keep in sync) ---
export function wrapAngle(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
export function offsetLength(s, th, d) { return Math.abs(th) >= 1e-12 ? s - d * th : s; }
export function stepArc(pose, s, th) {
  const h = 0.5 * th;
  const chord = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
  pose[0] += chord * Math.cos(pose[2] + h);
  pose[1] += chord * Math.sin(pose[2] + h);
  pose[2] += th;
}
/** SpineBrickwork.arcs' per-bead `hlAt` closure as a plain function (no closure per bead). */
export function hlAt(u, R, Lo, Ro, hlFull) {
  if (u <= 0) return R > 0 ? 0 : hlFull;
  if (u < R) return (hlFull * u) / R;
  if (u <= Lo) return hlFull;
  if (u < Lo + Ro) return (hlFull * (Lo + Ro - u)) / Ro;
  return 0;
}

// v107: placement is seq + placeat (blocks.js). A seq with placeat children is flattened into ops: "enter" (start
// tracking the head pose in that seq's frame), "placeat" (the travel is computed WHEN THE OP IS REACHED from the
// tracked pose, placeOp) and the parts. Rows are integrated (trackRow, same arithmetic as Seq._walkPlaced) only
// while some seq with a later placeat is active, so the duck job (one placeat first) tracks nothing.
const isPlaceAt = (b) => !!b && b.type === "placeat";

/** Throws unless every part of block can be streamed here (spine, helix, stack / seq + placeat of those). */
function checkParts(block) {
  if (isSpine(block) || isHelix(block)) return;
  if (isPlaceAt(block)) { checkParts(block.of); return; }
  if (block && block.type === "seq") { for (const k of block.items) checkParts(k); return; }
  if (block && block.type === "stack" && typeof block.poses === "function") { for (const p of block.parts) checkParts(p); return; }
  throw new Error("cutter-cb: unsupported block (" + (block && block.type) + "); use block.arcs()");
}

/** Stored rows of a generator of reused rows (travels): {kind: "rows", S, DA, EX}, or null when it emits nothing. */
function rowsOp(gen) {
  const S = [], DA = [], EX = [];
  for (const r of gen) { S.push(r[0]); DA.push(r[1]); EX.push({ ...r[2] }); }
  return S.length ? { kind: "rows", S, DA, EX } : null;
}

/**
 * One-time setup (allocates; walks generators once).
 * @param {Block} job placeat(pose, cutter) | seq(placeat, …) | stack(spine, blade) | spineWithBlade(...) | SpineBrickwork | Helix
 */
export function cutterCbState(job) {
  const ops = []; // [{kind:"rows", S, DA, EX} | {kind:"spine", sp} | {kind:"helix", hx, L, hs, m}]
  const c = walkCtx({});
  let nTrk = 0;
  const addSeq = (items) => {
    let last = -1;
    for (let i = 0; i < items.length; i++) if (isPlaceAt(items[i])) last = i;
    let trk = null;
    if (last >= 0) { trk = new Float64Array(4); nTrk++; ops.push({ kind: "enter", trk }); }
    for (let i = 0; i < items.length; i++) {
      const k = items[i];
      if (isPlaceAt(k)) {
        const dst = k.destPlain();
        ops.push({ kind: "placeat", trk, x: dst[0], y: dst[1], th: dst[2], z: dst[3], last: i === last });
        addPart(k.of);
      } else addPart(k);
    }
  };
  const addPart = (b) => {
    // v98: only the outline table, the spine height and the captured cross-section (no counting pass);
    // the bricks are streamed from sp.bricks() while printing, no bead list
    // v107h: the outline table lives in the op (the outline tree can go); the bricks are scanned on the fly from sp.cross
    if (isSpine(b)) { ops.push({ kind: "spine", sp: b, T: b.table(), hs: b.zTop() }); return; }
    if (b.type === "placeat") { addSeq([b]); return; }
    if (b.type === "seq") { addSeq(b.items); return; }
    if (b.type === "stack") {
      // v98: the parts, and between them the stack's move-to (stored; empty when the poses coincide)
      const P = b.poses(), from = [0, 0, 0, 0], ex = {}, row = [0, 0, ex];
      for (let i = 0; i < b.parts.length; i++) {
        if (i > 0) {
          const e = P[i - 1].end; from[0] = e[0]; from[1] = e[1]; from[2] = e[2]; from[3] = e[3];
          const op = rowsOp(moveTo(from, P[i].start, ex, row));
          if (op) ops.push(op);
        }
        addPart(b.parts[i]);
      }
      return;
    }
    const L = b.outline.length(c);
    const tmp = [];
    for (const a of b.outline.arcs(c)) tmp.push(a[0], a[1]);
    ops.push({ kind: "helix", hx: b, L, hs: new Float64Array(tmp), m: tmp.length >> 1 });
  };
  checkParts(job); // throws before any work if unsupported
  addPart(job);
  return {
    ops,
    row: [0, 0, null],
    spineEx: { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, z: 0, speed: undefined }, // same keys/order as SpineBrickwork.arcs
    helixEx: { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0 },                          // Helix.arcs sets these (no z)
    cur: [0, 0, 0], start: [0, 0, 0], pose: [0, 0, 0], to: [0, 0, 0],
    act: new Array(nTrk).fill(null), nact: 0, z0: 0,               // v107: active head-pose trackers
    pf: [0, 0, 0, 0], pt: [0, 0, 0, 0], prow: [0, 0, undefined],    // placeOp scratch
    cuts: new Float64Array(4), // replaces `const cuts = []` per outline piece
    i0: 0, f0: 0, stop: false, count: 0,
  };
}

/** SpineBrickwork.seamPose without the `[0, d, 0]` allocation; index/fraction go to st.i0/st.f0. */
export function seamPoseCb(st, P, d, a, out) {
  const n = P.n, S = P.S, T = P.T, C = P.C, Ln = P.Ln;
  let i0 = 0, f0 = 0;
  if (Ln > 0) {
    const aa = ((a % Ln) + Ln) % Ln;
    i0 = n - 1;
    for (let i = 0; i < n; i++) {
      if (S[i] > SEAM_EPS && aa >= C[i] - SEAM_EPS && aa < C[i + 1] - SEAM_EPS) { i0 = i; break; }
    }
    f0 = Math.min(1, Math.max(0, (aa - C[i0]) / S[i0]));
  }
  const pose = st.pose;
  pose[0] = 0; pose[1] = d; pose[2] = 0;
  for (let i = 0; i < i0; i++) stepArc(pose, Math.max(0, offsetLength(S[i], T[i], d)), T[i]);
  if (f0 > 0) stepArc(pose, Math.max(0, offsetLength(S[i0] * f0, T[i0] * f0, d)), T[i0] * f0);
  out[0] = pose[0]; out[1] = pose[1]; out[2] = pose[2];
  st.i0 = i0; st.f0 = f0;
  return out;
}

/** v107: a "seq" op with placeat children starts tracking the head pose in its own frame, z = the enclosing one's. */
export function enterOp(st, op) {
  const t = op.trk;
  t[0] = 0; t[1] = 0; t[2] = 0;
  t[3] = st.nact > 0 ? st.act[st.nact - 1][3] : st.z0;
  st.act[st.nact++] = t;
}

/**
 * v107: the travel of a placeat op, from the tracked head pose to its target (computed now, not at setup).
 * Returns {kind: "rows", S, DA, EX} or null (nothing to move). The last placeat of a seq ends its tracking.
 */
export function placeOp(st, op) {
  const t = op.trk, from = st.pf, to = st.pt;
  from[0] = t[0]; from[1] = t[1]; from[2] = t[2]; from[3] = t[3];
  to[0] = op.x; to[1] = op.y; to[2] = op.th; to[3] = op.z;
  const S = [], DA = [], EX = [];
  for (const r of travelRows(from, to, {}, st.prow)) { S.push(r[0]); DA.push(r[1]); EX.push({ ...r[2] }); }
  st.z0 = from[3];
  if (op.last) st.nact--;
  return S.length ? { kind: "rows", S, DA, EX } : null;
}

/** v107: integrate one emitted row into every active tracker. */
export function trackAll(st, row) {
  for (let k = 0, n = st.nact; k < n; k++) trackRow(st.act[k], row);
}

function put(emit, st, row) {
  st.count++;
  if (st.nact > 0) trackAll(st, row);
  if (emit(row, st) === false) st.stop = true;
  return st.stop;
}

/** SpineBrickwork._travel (pen-up move, Z first when going up) as a plain function. */
function travelCb(st, emit, cur, to, zFrom, zTo, extra, row) {
  const up = zTo > zFrom + 1e-9;
  const down = zTo < zFrom - 1e-9;
  extra.width = 0; extra.dw = 0; extra.hl = 0; extra.dhl = 0; extra.dz = 0;
  extra.speed = undefined;
  extra.z = up ? zTo : zFrom;
  if (up) { row[0] = 0; row[1] = 0; if (put(emit, st, row)) return; }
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
    row[0] = 0; row[1] = aim; if (put(emit, st, row)) return;
    row[0] = len; row[1] = 0; if (put(emit, st, row)) return;
    row[0] = 0; row[1] = wrapAngle(dh - aim); if (put(emit, st, row)) return;
  } else if (Math.abs(dh) > 1e-12) {
    row[0] = 0; row[1] = dh; if (put(emit, st, row)) return;
  }
  cur[0] = to[0]; cur[1] = to[1]; cur[2] += dh;
  if (down) { extra.z = zTo; row[0] = 0; row[1] = 0; put(emit, st, row); }
}

/**
 * SpineBrickwork.arcs as a callback: for every bead, the outline offset by
 * d = bead x. Offset path: s' = s - d·dθ per arc (negative clamped to 0, counted
 * in plan().clamped), walked from the bead's seam; split at the ramp marks
 * R, Lo, Lo+Ro; hl ramps 0→full→0 (see ../es6/brickwork.js for the rules).
 */
export function spineArcsCb(sp, emit, st, P = sp.table()) {
  const o = sp.opts;
  const n = P.n, S = P.S, T = P.T, Ln = P.Ln;
  if (!(n > 0) || !(Ln > 0)) return;
  const extra = st.spineEx;
  extra.width = 0; extra.dw = 0; extra.hl = 0; extra.dhl = 0; extra.dz = 0; extra.z = 0; extra.speed = undefined;
  const row = st.row; row[2] = extra;
  const cur = st.cur, start = st.start, cuts = st.cuts;
  cur[0] = 0; cur[1] = 0; cur[2] = 0;
  let zNow = 0;
  // v98: bricks streamed from the generator; running seam, + overlap + wipe + transition per bead
  const adv = sp.seamAdvance();
  let seam = ((o.seam0 % Ln) + Ln) % Ln;
  let wLast = o.wmin;
  const it = sp.bricks();
  for (;;) {
    const nx = it.next();
    if (nx.done) break;
    const r = nx.value;
    const bx = r[0], bz = r[1], bw = r[2];
    const d = bx;
    seamPoseCb(st, P, d, seam, start);
    seam = (seam + adv) % Ln;
    travelCb(st, emit, cur, start, zNow, bz, extra, row); if (st.stop) return;
    zNow = bz;
    wLast = bw;
    const Lo = sp.offsetLength(d, P);
    if (!(Lo > 0)) continue;
    const R = Math.min(Math.max(0, o.rampLen), 0.5 * Lo);
    const Ro = Math.min(Math.max(0, o.overlap), 0.5 * Lo);
    const W = Math.max(0, o.wipe);
    const total = Lo + Ro + W;
    const hlFull = o.hl;
    const m0 = R, m1 = Lo, m2 = Lo + Ro; // was `const marks = [R, Lo, Lo + Ro]`
    const i0 = st.i0, f0 = st.f0;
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
      const th = T[idx] * gl;
      let s = offsetLength(S[idx] * gl, th, d);
      if (s < 0) { s = 0; P.clamped++; }
      if (s <= 1e-12 && Math.abs(th) < 1e-12) continue;
      let ua = u;
      const u1 = Math.min(u + s, total);
      // was: cuts = []; for (mk of marks) ... cuts.push(mk); cuts.push(u1); for (ub of cuts)
      let nc = 0;
      if (m0 > ua + 1e-9 && m0 < u1 - 1e-9) cuts[nc++] = m0;
      if (m1 > ua + 1e-9 && m1 < u1 - 1e-9) cuts[nc++] = m1;
      if (m2 > ua + 1e-9 && m2 < u1 - 1e-9) cuts[nc++] = m2;
      cuts[nc++] = u1;
      for (let q = 0; q < nc; q++) {
        const ub = cuts[q];
        const frac = s > 1e-12 ? (ub - ua) / s : 1;
        const ss = s > 1e-12 ? s * frac : 0; // NOTE: s*((ub-ua)/s) is not exactly ub-ua (see docs, ceil issue)
        const tt = th * frac;
        const h0 = hlAt(ua, R, Lo, Ro, hlFull);
        const h1 = hlAt(ub, R, Lo, Ro, hlFull);
        extra.width = bw; extra.dw = 0;
        extra.hl = 0.5 * (h0 + h1); extra.dhl = h1 - h0;
        extra.dz = 0; extra.z = bz; extra.speed = o.speed;
        row[0] = ss; row[1] = tt;
        if (put(emit, st, row)) return;
        stepArc(cur, ss, tt);
        ua = ub;
      }
      u = u1;
    }
  }
  // v98 end: offset 0 at z = hs (the next seam), then the neutral outline to its end (zero flow)
  const hs = sp.zTop();
  const to = seamPoseCb(st, P, 0, seam, st.to);
  const i0 = st.i0, f0 = st.f0;
  travelCb(st, emit, cur, to, zNow, hs, extra, row); if (st.stop) return;
  if (seam > SEAM_EPS && seam < Ln - SEAM_EPS) {
    for (let i = i0; i < n; i++) {
      const gl = i === i0 ? 1 - f0 : 1;
      if (!(gl > 1e-12)) continue;
      const ss = S[i] * gl, tt = T[i] * gl;
      if (ss <= 1e-12 && Math.abs(tt) < 1e-12) continue;
      extra.width = wLast; extra.dw = 0; extra.hl = 0; extra.dhl = 0;
      extra.dz = 0; extra.z = hs; extra.speed = o.speed;
      row[0] = ss; row[1] = tt;
      if (put(emit, st, row)) return;
      stepArc(cur, ss, tt);
    }
  }
}

/**
 * Helix.arcs as a callback over the precomputed outline rows (op.hs). Same
 * arithmetic as es6/blocks.js (integer pass count, bead height from unclamped z).
 */
function helixArcsCb(op, emit, st) {
  const hx = op.hx, L = op.L;
  if (!(L > 0)) return;
  const row = st.row, extra = st.helixEx, hs = op.hs, m = op.m;
  row[2] = extra;
  const H = hx.H, hl = hx.hl, ewb = hx.ew_bottom, ewt = hx.ew_top;
  const dzdl = hl / L;
  const nPasses = helixPassCount(H, hl);
  for (let p = 0; p < nPasses; p++) {
    const layer = p * hl;
    let l = 0;
    for (let i = 0; i < m; i++) {
      const len = hs[2 * i];
      const z0raw = layer + dzdl * l;
      l += len;
      const z1raw = layer + dzdl * l;
      const z0 = Math.min(z0raw, H);
      const z1 = Math.min(z1raw, H);
      const hl0 = helixBeadHl(z0raw, hl, H);
      const hl1 = helixBeadHl(z1raw, hl, H);
      const w0 = ewb + (z0 / H) * (ewt - ewb);
      const w1 = ewb + (z1 / H) * (ewt - ewb);
      extra.width = (w0 + w1) / 2;
      extra.dw = w1 - w0;
      extra.hl = (hl0 + hl1) / 2;
      extra.dhl = hl1 - hl0;
      extra.dz = z1 - z0;
      row[0] = len; row[1] = hs[2 * i + 1];
      if (put(emit, st, row)) return;
    }
  }
}

/** The whole job. Returns the number of rows emitted. */
export function cutterArcsCb(emit, st) {
  st.stop = false; st.count = 0; st.nact = 0; st.z0 = 0;
  const row = st.row, ops = st.ops;
  for (let k = 0; k < ops.length; k++) {
    let op = ops[k];
    if (op.kind === "enter") { enterOp(st, op); continue; }
    if (op.kind === "placeat") { op = placeOp(st, op); if (op === null) continue; }
    if (op.kind === "rows") {
      for (let i = 0; i < op.S.length; i++) {
        row[0] = op.S[i]; row[1] = op.DA[i]; row[2] = op.EX[i];
        if (put(emit, st, row)) return st.count;
      }
    } else if (op.kind === "spine") spineArcsCb(op.sp, emit, st, op.T);
    else helixArcsCb(op, emit, st);
    if (st.stop) break;
  }
  return st.count;
}
