/**
 * Pull cursor over the same arc rows as cutterArcsCb (cutter-cb.js): one row per call, explicit state,
 * no generator, no allocation per row. Needed where the consumer must pause, e.g. G-code streamed over a
 * UART with flow control (`ok` handshake / a full transmit buffer): the push drain cannot be suspended
 * in the middle (it is a synchronous call tree), a generator could but allocates per call in XS
 * (docs/benchmarks-callback-vs-generator.md), and restarting the drain from a checkpoint would replay rows.
 *
 *   import { cutterCbState } from "./cutter-cb.js";
 *   import { cutterCursor, cursorNext } from "./cutter-cursor.js";
 *   const c = cutterCursor(cutterCbState(job));
 *   for (let row; (row = cursorNext(c)) !== null; ) { ... }     // row = st.row, reused: [s, dθ, extra]
 *
 * The loops of cutterArcsCb / spineArcsCb / travelCb / helixArcsCb are unrolled into phases; the
 * arithmetic is the same expressions in the same order, so the rows are bit-identical (checked by
 * bench-compare.js: rows + whole G-code, Node and XS). Differences that cannot change a row:
 *   - a travel move is computed up front (its 1..5 rows are stored in c.tS/tA/tZ) and `cur` is moved to
 *     the target at once; nothing reads `cur` between those rows;
 *   - every row writes all of its `extra` fields (the push version writes the travel fields once).
 * v98: phases END (step in to offset 0 at z = hs) and TAIL (the neutral outline back to its start) replace BLADE.
 * DRAWBACK: a third copy of the spine/helix walk to keep in sync (with ../es6/brickwork.js and cutter-cb.js).
 */
import { wrapAngle, offsetLength, stepArc, hlAt, seamPoseCb, enterOp, placeOp, trackAll } from "./cutter-cb.js";
import { helixPassCount, helixBeadHl } from "../es6/blocks.js";

// phases
const OP = 0, ROWS = 1, HELIX = 2, BEAD = 3, TRAVEL = 4, PIECE = 5, CUT = 6, END = 7, TAIL = 8, DONE = 9;

/** @param {object} st cutterCbState(job) (shared with cutterArcsCb; do not drain both at once) */
export function cutterCursor(st) {
  return {
    st, ph: OP, k: -1, count: 0,
    rows: null,                             // v107: the stored rows being played (a rows op or a placeat travel)
    i: 0,                                   // ROWS index
    pass: 0, hi: 0, l: 0,                   // HELIX (integer pass; layer = pass*hl)
    bi: 0, zNow: 0, sp: null, P: null, hs: 0, o: null, it: null, bx: 0, bz: 0, bw: 0,   // spine (v97: bricks streamed by `it`)
    seam: 0, adv: 0, ti: 0, tf: 0,         // v98: running seam; END/TAIL: outline index/fraction of the tail
    d: 0, Lo: 0, R: 0, Ro: 0, total: 0, hlFull: 0, m0: 0, m1: 0, m2: 0, i0: 0, f0: 0,
    u: 0, j: 0, guard: 0,                   // PIECE
    q: 0, nc: 0, ua: 0, s: 0, th: 0, u1: 0, // CUT
    tn: 0, tq: 0, tNext: 0,                 // TRAVEL program: tn rows, next phase after it
    tS: new Float64Array(5), tA: new Float64Array(5), tZ: new Float64Array(5),
  };
}

/** Rewind to the first row (the state from cutterCbState stays valid). */
export function cursorReset(c) { c.ph = OP; c.k = -1; c.count = 0; c.st.nact = 0; c.st.z0 = 0; }

/** travelCb as a precomputed program of rows (same arithmetic). */
function travelSetup(c, cur, to, zFrom, zTo, next) {
  const up = zTo > zFrom + 1e-9;
  const down = zTo < zFrom - 1e-9;
  const zMain = up ? zTo : zFrom;
  const S = c.tS, A = c.tA, Z = c.tZ;
  let n = 0;
  if (up) { S[n] = 0; A[n] = 0; Z[n++] = zMain; }
  const co = Math.cos(cur[2]);
  const si = Math.sin(cur[2]);
  const dx = to[0] - cur[0];
  const dy = to[1] - cur[1];
  const rx = co * dx + si * dy;
  const ry = -si * dx + co * dy;
  const len = Math.hypot(rx, ry);
  const dh = wrapAngle(to[2] - cur[2]);
  if (len > 1e-9) {
    const aim = Math.atan2(ry, rx);
    S[n] = 0; A[n] = aim; Z[n++] = zMain;
    S[n] = len; A[n] = 0; Z[n++] = zMain;
    S[n] = 0; A[n] = wrapAngle(dh - aim); Z[n++] = zMain;
  } else if (Math.abs(dh) > 1e-12) {
    S[n] = 0; A[n] = dh; Z[n++] = zMain;
  }
  cur[0] = to[0]; cur[1] = to[1]; cur[2] += dh;
  if (down) { S[n] = 0; A[n] = 0; Z[n++] = zTo; }
  c.tn = n; c.tq = 0; c.tNext = next;
  c.ph = TRAVEL;
}

/** Start the body of bead c.b (after its travel), or skip it; sets the phase. */
function beadBody(c) {
  const sp = c.sp, o = c.o, st = c.st;
  c.zNow = c.bz;
  const d = c.bx;
  const Lo = sp.offsetLength(d, c.P);
  if (!(Lo > 0)) { c.bi++; c.ph = BEAD; return; }
  c.d = d; c.Lo = Lo;
  c.R = Math.min(Math.max(0, o.rampLen), 0.5 * Lo);
  c.Ro = Math.min(Math.max(0, o.overlap), 0.5 * Lo);
  const W = Math.max(0, o.wipe);
  c.total = Lo + c.Ro + W;
  c.hlFull = o.hl;
  c.m0 = c.R; c.m1 = Lo; c.m2 = Lo + c.Ro;
  c.i0 = st.i0; c.f0 = st.f0;
  c.u = 0; c.j = 0; c.guard = 0;
  c.ph = PIECE;
}

/**
 * Next row ([s, dθ, extra], the reused st.row) or null at the end.
 * v107: rows are integrated into the active head-pose trackers (placeat) as they are handed out.
 */
export function cursorNext(c) {
  const row = nextRow(c);
  if (row !== null && c.st.nact > 0) trackAll(c.st, row);
  return row;
}

function nextRow(c) {
  const st = c.st, row = st.row;
  for (;;) {
    switch (c.ph) {
      case OP: {
        const ops = st.ops;
        if (++c.k >= ops.length) { c.ph = DONE; return null; }
        const op = ops[c.k];
        if (op.kind === "rows") { c.rows = op; c.i = 0; c.ph = ROWS; }
        else if (op.kind === "enter") enterOp(st, op);
        else if (op.kind === "placeat") {
          const ro = placeOp(st, op);   // the travel from the tracked pose, computed now
          if (ro !== null) { c.rows = ro; c.i = 0; c.ph = ROWS; }
        } else if (op.kind === "spine") {
          const sp = op.sp, P = op.T;   // v107h: the table from setup (the outline tree may be released)
          if (!(P.n > 0) || !(P.Ln > 0)) break;
          c.sp = sp; c.P = P; c.hs = op.hs; c.o = sp.opts; c.it = sp.bricks();
          c.adv = sp.seamAdvance(); c.seam = ((c.o.seam0 % P.Ln) + P.Ln) % P.Ln; c.bw = c.o.wmin;
          const cur = st.cur; cur[0] = 0; cur[1] = 0; cur[2] = 0;
          c.zNow = 0; c.bi = 0; c.ph = BEAD;
        } else {
          if (!(op.L > 0)) break;
          c.pass = 0; c.hi = 0; c.l = 0; c.ph = HELIX;
        }
        break;
      }
      case ROWS: {
        const op = c.rows;
        if (c.i >= op.S.length) { c.ph = OP; break; }
        row[0] = op.S[c.i]; row[1] = op.DA[c.i]; row[2] = op.EX[c.i];
        c.i++; c.count++;
        return row;
      }
      case HELIX: {
        const op = st.ops[c.k], hx = op.hx, L = op.L, hs = op.hs, m = op.m;
        const H = hx.H, hl = hx.hl;
        const nPasses = helixPassCount(H, hl);
        if (!(c.pass < nPasses)) { c.ph = OP; break; }
        if (c.hi >= m) { c.pass++; c.hi = 0; c.l = 0; break; }
        const ewb = hx.ew_bottom, ewt = hx.ew_top, extra = st.helixEx;
        const dzdl = hl / L;
        const i = c.hi;
        const len = hs[2 * i];
        const layer = c.pass * hl;
        const z0raw = layer + dzdl * c.l;
        c.l += len;
        const z1raw = layer + dzdl * c.l;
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
        row[0] = len; row[1] = hs[2 * i + 1]; row[2] = extra;
        c.hi = i + 1;
        c.count++;
        return row;
      }
      case BEAD: {
        const P = c.P, nx = c.it.next();
        if (nx.done) { c.it = null; c.ph = END; break; }
        const r = nx.value;
        c.bx = r[0]; c.bz = r[1]; c.bw = r[2];
        seamPoseCb(st, P, c.bx, c.seam, st.start);   // v98: running seam
        c.seam = (c.seam + c.adv) % P.Ln;
        travelSetup(c, st.cur, st.start, c.zNow, c.bz, PIECE);   // PIECE here means: then beadBody()
        break;
      }
      case TRAVEL: {
        if (c.tq >= c.tn) {
          if (c.tNext === PIECE) beadBody(c);
          else c.ph = c.tNext;
          break;
        }
        const extra = st.spineEx, q = c.tq++;
        extra.width = 0; extra.dw = 0; extra.hl = 0; extra.dhl = 0; extra.dz = 0;
        extra.speed = undefined;
        extra.z = c.tZ[q];
        row[0] = c.tS[q]; row[1] = c.tA[q]; row[2] = extra;
        c.count++;
        return row;
      }
      case PIECE: {
        const P = c.P, n = P.n, S = P.S, T = P.T, cuts = st.cuts;
        const d = c.d, total = c.total, i0 = c.i0, f0 = c.f0;
        let found = false;
        while (c.u < total - 1e-9 && c.guard++ < 1e7) {
          const m = c.j % (n + 1);
          c.j++;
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
          const ua = c.u;
          const u1 = Math.min(c.u + s, total);
          let nc = 0;
          const m0 = c.m0, m1 = c.m1, m2 = c.m2;
          if (m0 > ua + 1e-9 && m0 < u1 - 1e-9) cuts[nc++] = m0;
          if (m1 > ua + 1e-9 && m1 < u1 - 1e-9) cuts[nc++] = m1;
          if (m2 > ua + 1e-9 && m2 < u1 - 1e-9) cuts[nc++] = m2;
          cuts[nc++] = u1;
          c.ua = ua; c.u1 = u1; c.s = s; c.th = th; c.nc = nc; c.q = 0;
          found = true;
          break;
        }
        if (found) c.ph = CUT;
        else { c.bi++; c.ph = BEAD; }
        break;
      }
      case CUT: {
        const extra = st.spineEx, s = c.s, th = c.th, ua = c.ua;
        const ub = st.cuts[c.q];
        const frac = s > 1e-12 ? (ub - ua) / s : 1;
        const ss = s > 1e-12 ? s * frac : 0;
        const tt = th * frac;
        const h0 = hlAt(ua, c.R, c.Lo, c.Ro, c.hlFull);
        const h1 = hlAt(ub, c.R, c.Lo, c.Ro, c.hlFull);
        extra.width = c.bw; extra.dw = 0;
        extra.hl = 0.5 * (h0 + h1); extra.dhl = h1 - h0;
        extra.dz = 0; extra.z = c.bz; extra.speed = c.o.speed;
        row[0] = ss; row[1] = tt; row[2] = extra;
        stepArc(st.cur, ss, tt);
        c.ua = ub;
        if (++c.q >= c.nc) { c.u = c.u1; c.ph = PIECE; }
        c.count++;
        return row;
      }
      case END: {   // v98: offset 0 at z = hs (the next seam), then TAIL: the neutral outline to its end
        const P = c.P, Ln = P.Ln;
        const to = seamPoseCb(st, P, 0, c.seam, st.to);
        c.ti = st.i0; c.tf = st.f0;
        const tail = c.seam > 1e-9 && c.seam < Ln - 1e-9;   // SEAM_EPS
        travelSetup(c, st.cur, to, c.zNow, c.hs, tail ? TAIL : OP);
        break;
      }
      case TAIL: {
        const P = c.P, n = P.n, i = c.ti;
        if (i >= n) { c.ph = OP; break; }
        const gl = i === c.ti && c.tf > 0 ? 1 - c.tf : 1;
        c.tf = 0; c.ti = i + 1;
        if (!(gl > 1e-12)) break;
        const ss = P.S[i] * gl, tt = P.T[i] * gl;
        if (ss <= 1e-12 && Math.abs(tt) < 1e-12) break;
        const extra = st.spineEx;
        extra.width = c.bw; extra.dw = 0; extra.hl = 0; extra.dhl = 0;
        extra.dz = 0; extra.z = c.hs; extra.speed = c.o.speed;
        row[0] = ss; row[1] = tt; row[2] = extra;
        stepArc(st.cur, ss, tt);
        c.count++;
        return row;
      }
      default:
        return null;
    }
  }
}
