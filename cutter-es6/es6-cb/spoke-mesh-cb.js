// Callback (non-generator) drain for SpokeMesh (spokeCam). See cutter-cb.js for why/when, and ../docs/benchmarks-callback-vs-generator.md.
//
// Measured (spokeCam, H = 10, 7317 rows, 18834.802 mm; rows bit-identical to SpokeMesh.arcs()):
//   XS desktop allocation per drain: generator 404 MB, forward-cursor generator 119 MB, this callback 576 B
//   (constant in H). Time per drain: XS 1226 ms -> 51 ms, Node 34.5 ms -> 1.85 ms.
//   Setup cbState(): 8.3 MB allocated once, 35.7 KB retained.
// Drawbacks as in cutter-cb.js (push only, second code path to keep in sync with ../es6/spoke-mesh.js).
//
//   const st = mesh.cbState(ctx);      // setup: allocates once (walks outlines with generators ONCE)
//   mesh.arcsCb(emit, st);             // hot path: no generator calls, no Slice, no ata Block
//   emit(row, st)                      // row = st.row = [s, dθ, extra], reused for every arc
//                                      // return false from emit to stop early
//
// Setup precomputes, per outline, one period as flat Float64Arrays:
//   S[i], DA[i]       the outline's leaf arcs (after Offset/Seq/Reverse/ata), same values its arcs() yields
//   cum[i]            arc length before arc i, summed in the same order as Slice._once / Slice._window
//   PX/PY/PT[i]       pose after i whole arcs, composed in the same order as Slice._window(0, b)
//   Q[q]              Slice.computeInterface's whole-period part for q periods (W ∘ one^(q-1)),
//                     built with Slice._repeat so it is bit-identical
// and the initial pen-up line(…) rows. Windows and pose queries then stream from these arrays
// through forward index cursors kept in the state object.
import { Slice, composeIface, IFACE0 } from "../es6/blocks.js";
import { line, ataArcs } from "../es6/connector.js";
import { SpokeMesh } from "../es6/spoke-mesh.js";

function sinc(x) { return Math.abs(x) < 1e-12 ? 1 : Math.sin(x) / x; }

/** One period of an outline as flat arrays plus two forward cursors (window, pose). */
function makeOutlineCursor(outline, ctx, qmax) {
  let n = 0;
  for (const _ of outline.arcs(ctx)) n++;
  const S = new Float64Array(n), DA = new Float64Array(n), cum = new Float64Array(n + 1);
  const PX = new Float64Array(n + 1), PY = new Float64Array(n + 1), PT = new Float64Array(n + 1);
  let i = 0, acc = 0, zeroLen = 0;
  for (const a of outline.arcs(ctx)) {
    S[i] = a[0]; DA[i] = a[1]; cum[i] = acc;
    const len = Math.abs(a[0]); if (len < 1e-12) zeroLen++;
    acc = acc + len; i++;
  }
  cum[n] = acc;
  // prefix poses, same arithmetic as composeIface(acc, arcIface(s, da)) from IFACE0
  for (let k = 0; k < n; k++) {
    const ang = DA[k], half = ang / 2, chord = S[k] * sinc(half);
    const bx = chord * Math.cos(half), by = chord * Math.sin(half);
    const c = Math.cos(PT[k]), s = Math.sin(PT[k]);
    PX[k + 1] = PX[k] + c * bx - s * by;
    PY[k + 1] = PY[k] + s * bx + c * by;
    PT[k + 1] = PT[k] + ang;
  }
  const L = outline.length(ctx);
  // whole-period parts, exactly as Slice.computeInterface builds them
  const probe = new Slice(outline, 0, L);
  const one = outline.interface(ctx);
  const W = probe._window(ctx, 0, L);
  const QX = new Float64Array(qmax + 1), QY = new Float64Array(qmax + 1), QT = new Float64Array(qmax + 1);
  for (let q = 1; q <= qmax; q++) {
    let a = W;
    if (q - 1 > 0) a = composeIface(a, probe._repeat([one[0], one[1], one[2], one[3]], q - 1));
    QX[q] = a.dx; QY[q] = a.dy; QT[q] = a.dtheta;
  }
  return { S, DA, cum, PX, PY, PT, QX, QY, QT, qmax, n, L, zeroLen,
    wk: 0, wFrom: 0,          // window cursor: first arc that may still emit, and the `from` it was found for
    pk: 0, pB: 0,             // pose cursor: arc containing the last queried b, and that b
    x: 0, y: 0, t: 0 };       // last pose result
}

/** pose of the outline at arc length b ∈ (0, L] (Slice._window(ctx, 0, b)), into oc.x/y/t */
function windowPose(oc, b) {
  if (b < oc.pB) oc.pk = 0;            // backward query: restart cursor
  oc.pB = b;
  const n = oc.n, cum = oc.cum, S = oc.S, DA = oc.DA;
  let k = oc.pk;
  while (k < n && cum[k + 1] < b) k++;  // arcs before k are whole
  oc.pk = k;
  let x = oc.PX[k], y = oc.PY[k], t = oc.PT[k];
  if (k < n) {
    const s0 = S[k], da0 = DA[k], len = Math.abs(s0), sAcc = cum[k];
    let ss = 0, dd = 0, use = false;
    if (len < 1e-12) { if (sAcc >= 0 && sAcc <= b) { ss = 0; dd = da0; use = true; } }
    else if (sAcc < b) {
      const v = Math.min(len, b - sAcc), f = v / len;
      if (f > 1e-12) { ss = s0 * f; dd = da0 * f; use = true; }
    }
    if (use) {
      const half = dd / 2, chord = ss * sinc(half);
      const bx = chord * Math.cos(half), by = chord * Math.sin(half);
      const c = Math.cos(t), s = Math.sin(t);
      x = x + c * bx - s * by; y = y + s * bx + c * by; t = t + dd;
    }
  }
  oc.x = x; oc.y = y; oc.t = t;
}

/** Slice(outline, 0, s).interface() into oc.x/y/t, allocation-free (falls back to Slice past qmax). */
function poseAt(oc, s, ctx, outline) {
  const L = oc.L;
  if (!(L > 0) || s <= 0) { oc.x = 0; oc.y = 0; oc.t = 0; return; }
  const q1 = Math.floor(s / L), r1 = s - q1 * L;
  if (q1 === 0) { if (r1 <= 1e-12) { oc.x = 0; oc.y = 0; oc.t = 0; return; } windowPose(oc, r1); return; }
  if (q1 > oc.qmax) { // not expected; correct but allocating
    oc.fallback = (oc.fallback || 0) + 1;
    const p = new Slice(outline, 0, s).interface(ctx); oc.x = p[0]; oc.y = p[1]; oc.t = p[2]; return;
  }
  let x = oc.QX[q1], y = oc.QY[q1], t = oc.QT[q1];
  if (r1 > 1e-12) {
    windowPose(oc, r1);
    const c = Math.cos(t), sn = Math.sin(t);
    const bx = oc.x, by = oc.y;
    x = x + c * bx - sn * by; y = y + sn * bx + c * by; t = t + oc.t;
  }
  oc.x = x; oc.y = y; oc.t = t;
}

// allocation-free copies of connector.js rel / ataBlockArcs / buildAta / posTurn / wrap (same arithmetic)
function wrap(a) { return Math.atan2(Math.sin(a), Math.cos(a)); }
function posTurn(delta, r) {
  let t = wrap(delta);
  if (r > 0 && t < 0) t += 2 * Math.PI;
  if (r < 0 && t > 0) t -= 2 * Math.PI;
  return Math.abs(t) < 1e-12 ? 0 : t;
}
/** straight-tangent ATA from pose `from` to pose `to` into buf[0..5]; sc = scratch Float64Array(7). Returns false if none. */
function ataInto(from, to, r0, r1, buf, sc) {
  const th = -from[2], ddx = to[0] - from[0], ddy = to[1] - from[1];
  const rx = ddx * Math.cos(th) - ddy * Math.sin(th);
  const ry = ddx * Math.sin(th) + ddy * Math.cos(th);
  const dh = to[2] - from[2];
  const c1x = rx - r1 * Math.sin(dh), c1y = ry + r1 * Math.cos(dh);
  const vx = c1x - 0, vy = c1y - r0;
  const d = Math.hypot(vx, vy), base = Math.atan2(vy, vx);
  let have = false, bestCost = 0;
  for (let pass = 0; pass < 2; pass++) {
    const internal = pass === 1;
    const R1 = internal ? -r1 : r1;
    const dr = R1 - r0;
    if (d < Math.abs(dr) - 1e-9) continue;
    const alpha = Math.asin(Math.max(-1, Math.min(1, dr / d)));
    for (let j = 0; j < 2; j++) {
      const raw = j === 0 ? base - alpha : base - Math.PI + alpha;
      const phi = internal ? raw + Math.PI : raw;
      // buildAta
      const turn0 = posTurn(phi, r0), s0 = r0 * turn0;
      const t0x = r0 * Math.sin(turn0), t0y = r0 * (1 - Math.cos(turn0));
      const t1x = c1x + r1 * Math.sin(phi), t1y = c1y - r1 * Math.cos(phi);
      const lx = t1x - t0x, ly = t1y - t0y;
      const ln = Math.hypot(lx, ly), dir = Math.atan2(ly, lx);
      if (ln > 1e-8 && Math.abs(wrap(dir - phi)) > 1e-4) continue;
      const turn1 = posTurn(dh - phi, r1), s1 = r1 * turn1;
      const endx = t1x + r1 * (Math.sin(dh) - Math.sin(phi));
      const endy = t1y - r1 * (Math.cos(dh) - Math.cos(phi));
      const err = Math.hypot(endx - rx, endy - ry) + Math.abs(wrap(phi + turn1 - dh));
      if (err > 1e-4 || s0 < -1e-9 || s1 < -1e-9) continue;
      const cost = Math.abs(s0) + ln + Math.abs(s1);
      if (!have || cost < bestCost) {
        have = true; bestCost = cost;
        buf[0] = s0; buf[1] = turn0; buf[2] = ln; buf[3] = 0; buf[4] = s1; buf[5] = turn1;
      }
    }
  }
  return have;
}

export class SpokeMeshCb extends SpokeMesh {
  /** Build the reusable state (allocates; not part of the hot path). */
  cbState(ctx = {}) {
    const qmax = Math.ceil(((this.H + 2 * this.hl) / this.hl) * this.m) + 2 * this.m + 4;
    const st = {
      ctx,
      row: [0, 0, undefined],
      extra: { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0 },
      kind: 0,             // 0 pen-up line, 1 outer window, 2 inner window, 3 spoke
      stop: false,
      z: 0, hlb: 0,        // bead() output
      oc: makeOutlineCursor(this.oline, ctx, qmax),
      ic: makeOutlineCursor(this.iline, ctx, qmax),
      opose: new Float64Array(4), ipose: new Float64Array(4),
      ata: new Float64Array(6), ataScratch: new Float64Array(7),
      useConnectorAta: false, // true → connector.ataArcs (allocates in rel/ataBlockArcs)
      lineS: null, lineDA: null, lineExtra: null,
    };
    const ls = [], ld = []; let le;
    for (const a of line([0, 0, 0, 0], this.ostart, { width: 0 }).arcs(ctx)) { ls.push(a[0]); ld.push(a[1]); le = a[2]; }
    st.lineS = Float64Array.from(ls); st.lineDA = Float64Array.from(ld); st.lineExtra = le;
    return st;
  }

  _bead(st, zRaw) {
    const H = this.H, hl = this.hl;
    st.z = Math.min(Math.max(zRaw, 0), H);
    st.hlb = Math.max(0, Math.min(hl, H, zRaw, H + hl - zRaw));
  }

  /** Callback drain. Returns number of arcs emitted. */
  arcsCb(emit, st) {
    const oc = st.oc, ic = st.ic, Lo = oc.L, Li = ic.L;
    oc.wk = 0; oc.wFrom = 0; oc.pk = 0; oc.pB = 0;
    ic.wk = 0; ic.wFrom = 0; ic.pk = 0; ic.pB = 0;
    st.stop = false; st.count = 0;
    if (!(Lo > 0) || !(Li > 0)) return 0;
    const zPerTurn = this.hl / this.m, H = this.H, hl = this.hl, m = this.m;
    const go = this.rfo * this.gfo, gi = this.rfi * this.gfi;
    const tansa = Math.tan(this.sa);
    const dlo = (Lo * m + hl * tansa) / (this.n * m);
    const dli = (Li * m + hl * tansa * Li / Lo) / (this.n * m);
    const nl = Math.max(1, Math.round(H / hl));
    const row = st.row, extra = st.extra;

    st.kind = 0;
    for (let i = 0; i < st.lineS.length; i++) {
      row[0] = st.lineS[i]; row[1] = st.lineDA[i]; row[2] = st.lineExtra;
      st.count++;
      if (emit(row, st) === false) return st.count;
    }

    let lo = 0, lo1 = dlo * 0.5 - go;
    let zO = this.ostart[3] || 0, zI = this.istart[3] || 0;
    st.kind = 1;
    zO = this._outlineCb(st, oc, lo, lo1, Lo, zPerTurn, this.wo, zO, emit); if (st.stop) return st.count;
    lo = lo1;
    let li = dli * 2 + gi;
    this._bead(st, (li / Li) * zPerTurn); zI = st.z;

    const op = st.opose, ip = st.ipose;
    for (let i = 0; i < this.n * (nl + 1); i++) {
      this._bead(st, (lo / Lo) * zPerTurn); const hlO = st.hlb; zO = st.z;
      this._bead(st, (li / Li) * zPerTurn); const hlI = st.hlb; zI = st.z;
      this._poseCb(st, oc, this.oline, this.ostart, lo, zO, op);
      this._poseCb(st, ic, this.iline, this.istart, li, zI, ip);
      st.kind = 3;
      this._spokeCb(st, op, ip, this.rfo, -this.rfi, this.wo, this.wi, hlO, hlI, emit); if (st.stop) return st.count;

      const li1 = li + dli - 2 * gi;
      st.kind = 2;
      zI = this._outlineCb(st, ic, li, li1, Li, zPerTurn, this.wi, zI, emit); if (st.stop) return st.count;
      li = li1;

      lo += (m - 1) * dlo + 2 * go;
      this._bead(st, (lo / Lo) * zPerTurn); const hlO2 = st.hlb; zO = st.z;
      this._bead(st, (li / Li) * zPerTurn); const hlI2 = st.hlb; zI = st.z;
      this._poseCb(st, oc, this.oline, this.ostart, lo, zO, op);
      this._poseCb(st, ic, this.iline, this.istart, li, zI, ip);
      st.kind = 3;
      this._spokeCb(st, ip, op, -this.rfi, this.rfo, this.wi, this.wo, hlI2, hlO2, emit); if (st.stop) return st.count;

      const lo2 = lo + dlo - 2 * go;
      st.kind = 1;
      zO = this._outlineCb(st, oc, lo, lo2, Lo, zPerTurn, this.wo, zO, emit); if (st.stop) return st.count;
      lo = lo2;
      li += (m - 1) * dli + 2 * gi;
      if ((lo / Lo) * zPerTurn > H + hl && (li / Li) * zPerTurn > H + hl) break;
    }
    return st.count;
  }

  _poseCb(st, oc, outline, start, s, z, out) {
    poseAt(oc, s, st.ctx, outline);
    // composeInto(out, start, iface)
    const c = Math.cos(start[2]), sn = Math.sin(start[2]);
    out[0] = start[0] + c * oc.x - sn * oc.y;
    out[1] = start[1] + sn * oc.x + c * oc.y;
    out[2] = start[2] + oc.t;
    out[3] = z;
  }

  /** One outline window [a, b): same rows as new Slice(outline, a, b).arcs(), extras as _outline. */
  _outlineCb(st, oc, a, b, L, zPerTurn, width, z0, emit) {
    if (!(b > a)) { this._bead(st, (a / L) * zPerTurn); return st.z; }
    let z = z0, s = a;
    const row = st.row, extra = st.extra;
    const S = oc.S, DA = oc.DA, cum = oc.cum, n = oc.n;
    let remaining = b - a;
    let pos = a % L; if (pos < 0) pos += L;
    while (remaining > 1e-12) {
      // Slice._once(pos, pos + remaining) with a forward cursor
      const from = pos, to = pos + remaining;
      if (from < oc.wFrom) oc.wk = 0;
      oc.wFrom = from;
      let k = oc.wk;
      while (k < n && cum[k + 1] <= from && !(Math.abs(S[k]) < 1e-12 && cum[k] >= from)) k++;
      oc.wk = k;
      let emitted = 0;
      for (; k < n; k++) {
        const s0 = S[k], da0 = DA[k], len = Math.abs(s0), acc = cum[k], next = cum[k + 1];
        let len_ = 0, dd = 0, hit = false;
        if (len < 1e-12) {
          if (acc >= from && acc <= to) { len_ = 0; dd = da0; hit = true; }
        } else if (next > from && acc < to) {
          const u = Math.max(0, from - acc), v = Math.min(len, to - acc), f = (v - u) / len;
          if (f > 1e-12) { len_ = s0 * f; dd = da0 * f; emitted += v - u; hit = true; }
        }
        if (hit) {
          // emit like _outline
          s += len_;
          this._bead(st, (s / L) * zPerTurn); const z1 = st.z, hl1 = st.hlb;
          this._bead(st, ((s - len_) / L) * zPerTurn); const hl0 = st.hlb;
          extra.width = width; extra.dw = 0;
          extra.hl = (hl0 + hl1) / 2; extra.dhl = hl1 - hl0; extra.dz = z1 - z;
          row[0] = len_; row[1] = dd; row[2] = extra;
          st.count++;
          if (emit(row, st) === false) { st.stop = true; return z1; }
          z = z1;
        }
        if (next >= to) break;
      }
      remaining -= emitted;
      pos = 0;
    }
    return z;
  }

  /** ATA spoke into st.ata; extras distributed by arc length as _spoke. */
  _spokeCb(st, from, to, r0, r1, wFrom, wTo, hlFrom, hlTo, emit) {
    const buf = st.ata;
    if (st.useConnectorAta) ataArcs(from, to, r0, r1, Infinity, buf);
    else if (!ataInto(from, to, r0, r1, buf, st.ataScratch)) throw new Error("ata: no tangent");
    const total = Math.abs(buf[0]) + Math.abs(buf[2]) + Math.abs(buf[4]);
    const dz = to[3] - from[3], dw = wTo - wFrom, dhl = hlTo - hlFrom;
    const wMid = (wFrom + wTo) / 2, hlMid = (hlFrom + hlTo) / 2;
    const row = st.row, extra = st.extra;
    let acc = 0;
    for (let j = 0; j < 6; j += 2) {
      const len = buf[j], da = buf[j + 1];
      const f0 = total > 0 ? acc / total : 0;
      const f1 = total > 0 ? (acc + Math.abs(len)) / total : 1;
      extra.width = wMid + (0.5 * (f0 + f1) - 0.5) * dw;
      extra.dw = dw * (f1 - f0);
      extra.hl = hlMid + (0.5 * (f0 + f1) - 0.5) * dhl;
      extra.dhl = dhl * (f1 - f0);
      extra.dz = dz * (f1 - f0);
      row[0] = len; row[1] = da; row[2] = extra;
      st.count++;
      if (emit(row, st) === false) { st.stop = true; return; }
      acc += Math.abs(len);
    }
  }
}
