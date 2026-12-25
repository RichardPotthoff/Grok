/**
 * SpokeMesh — alternating ATA spokes between an outer and an inner outline.
 *
 * Outer and inner rise at the same rate per turn. m turns complete
 * one pattern and rise by hl, so z = (parameter / L) * (hl / m).
 * Z follows the parameter, not the emitted length, so the spoke gaps
 * do not change the pitch. An optional seam angle `sa` adds a small
 * lengthwise drift per layer so the spoke seam walks around.
 *
 * Poses are reused; composeInto writes into caller-supplied arrays.
 */

import { computeBiarc } from "./biarc.js";
import { line } from "./connector.js";
import { Ata, Block, Pose, Slice, asBlock, composeInto, pose3 } from "./blocks.js";

/**
 * v107m: per-outline walker for one SpokeMesh.arcs() run (created there, nothing at module level).
 * Spoke positions only move forward, so the pose at s is the pose at the previous s composed with
 * the interface of [previous s, s]. One Slice and one accumulated Pose are reused for every spoke
 * instead of a new Slice(outline, 0, s) that walks from 0 on every spoke end.
 */
function outlineWalker(outline) {
  return { outline, s: 0, p: new Pose(), slice: new Slice(outline, 0, 0) };
}

export class SpokeMesh extends Block {
  /**
   * @param {object} opts
   * @param {Array|object} opts.ostart  outer start pose [x, y, θ, z?]
   * @param {Block} opts.oline          outer outline
   * @param {Array|object} opts.istart  inner start pose
   * @param {Block} opts.iline          inner outline
   * @param {number} [opts.H]           total height
   * @param {number} [opts.hl]          layer height
   * @param {number} [opts.n]           spokes per pattern repeat
   * @param {number} [opts.m]           outline turns per pattern repeat
   * @param {number} [opts.rfo]         outer fillet radius
   * @param {number} [opts.rfi]         inner fillet radius
   * @param {number} [opts.gfo]         outer gap factor
   * @param {number} [opts.gfi]         inner gap factor
   * @param {number} [opts.sa]          seam drift angle (radians) per layer
   * @param {number} [opts.pitchO]      unused; z is turns-based
   * @param {number} [opts.pitchI]      unused; z is turns-based
   * @param {number} [opts.wo]          outer bead width
   * @param {number} [opts.wi]          inner bead width
   */
  constructor(opts = {}, fields = {}) {
    super("spokemesh", fields);
    this.ostart = pose3(opts.ostart);
    this.oline = asBlock(opts.oline);
    this.istart = pose3(opts.istart);
    this.iline = asBlock(opts.iline);
    this.H = Number(opts.H) || 10;
    this.hl = Number(opts.hl) || 0.2;
    this.n = Number(opts.n) || 17;
    this.m = Number(opts.m) || 5;
    this.rfo = Number(opts.rfo) || 1;
    this.rfi = Number(opts.rfi) || 0.5;
    this.gfo = Number(opts.gfo) || 0.5;
    this.gfi = Number(opts.gfi) || 0.5;
    this.sa = Number(opts.sa) || 0;
    this.wo = Number(opts.wo) || 0.5;
    this.wi = Number(opts.wi) || 0.5;
    this.pitchO = opts.pitchO;
    this.pitchI = opts.pitchI;
    this._opose = [0, 0, 0, 0];
    this._ipose = [0, 0, 0, 0];
    this._tmp = [0, 0, 0, 0];
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(ctx = {}) {
    const Lo = this.oline.length(ctx);
    const Li = this.iline.length(ctx);
    if (!(Lo > 0) || !(Li > 0)) return;

    // Same height per turn on both outlines. m turns complete one
    // pattern and rise by hl, so z = (parameter / L) * (hl / m).
    // Using emitted length instead made the hub (more gaps relative
    // to its length) fall behind the rim.
    const zPerTurn = this.hl / this.m;
    const zOf = (s, L) => (s / L) * zPerTurn;
    // Uncorrected z may run past H. Nozzle holds at H; bead height
    // ramps 0→hl on the first layer and hl→0 on the extra m turns.
    const bead = (zRaw) => {
      const z = Math.min(Math.max(zRaw, 0), this.H);
      const hl = Math.max(0, Math.min(this.hl, this.H, zRaw, this.H + this.hl - zRaw));
      return { z, hl };
    };
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const tansa = Math.tan(this.sa);
    const dlo = (Lo * this.m + this.hl * tansa) / (this.n * this.m);
    const dli = (Li * this.m + this.hl * tansa * Li / Lo) / (this.n * this.m);
    // +1 pattern (n iterations) so the last m turns taper at z = H
    const nl = Math.max(1, Math.round(this.H / this.hl));
    const extra = {};
    const result = [0, 0, undefined];
    const wO = outlineWalker(this.oline);
    const wI = outlineWalker(this.iline);
    const spoke = new Ata(); // v108a: one Ata reused for every spoke

    yield* line([0, 0, 0, 0], this.ostart, { width: 0 }).arcs(ctx);

    let lo = 0;
    let lo1 = dlo * 0.5 - go;
    let zO = this.ostart[3] || 0;
    let zI = this.istart[3] || 0;
    zO = yield* this._outline(wO, lo, lo1, zOf, Lo, this.wo, extra, result, ctx, zO, bead);
    lo = lo1;

    let li = dli * 2 + gi;
    zI = bead(zOf(li, Li)).z;

    for (let i = 0; i < this.n * (nl + 1); i++) {
      const bO = bead(zOf(lo, Lo));
      const bI = bead(zOf(li, Li));
      zO = bO.z;
      zI = bI.z;
      this._poseAt(wO, this.ostart, lo, zO, this._opose, ctx);
      this._poseAt(wI, this.istart, li, zI, this._ipose, ctx);
      yield* this._spoke(this._opose, this._ipose, this.rfo, -this.rfi, this.wo, this.wi, bO.hl, bI.hl, extra, result, ctx, spoke);

      const li1 = li + dli - 2 * gi;
      zI = yield* this._outline(wI, li, li1, zOf, Li, this.wi, extra, result, ctx, zI, bead);
      li = li1;

      lo += (this.m - 1) * dlo + 2 * go;
      const bO2 = bead(zOf(lo, Lo));
      const bI2 = bead(zOf(li, Li));
      zO = bO2.z;
      zI = bI2.z;
      this._poseAt(wO, this.ostart, lo, zO, this._opose, ctx);
      this._poseAt(wI, this.istart, li, zI, this._ipose, ctx);
      yield* this._spoke(this._ipose, this._opose, -this.rfi, this.rfo, this.wi, this.wo, bI2.hl, bO2.hl, extra, result, ctx, spoke);

      const lo2 = lo + dlo - 2 * go;
      zO = yield* this._outline(wO, lo, lo2, zOf, Lo, this.wo, extra, result, ctx, zO, bead);
      lo = lo2;
      li += (this.m - 1) * dli + 2 * gi;
      if (zOf(lo, Lo) > this.H + this.hl && zOf(li, Li) > this.H + this.hl) break;
    }
  }

  /**
   * Emit an outline window. Z is the parameter height clamped to H;
   * hl ramps in at the bottom and out over the extra m turns.
   */
  *_outline(w, a, b, zOf, L, width, extra, result, ctx, z0, bead) {
    const outline = w.outline;
    if (!(b > a)) return bead(zOf(a, L)).z;
    let z = z0;
    let s = a;
    const sl = w.slice;
    sl.from = a; sl.to = b;
    for (const arc of sl.arcs(ctx)) {
      const len = arc[0];
      s += len;
      const b1 = bead(zOf(s, L));
      const hl0 = bead(zOf(s - len, L)).hl;
      extra.width = width;
      extra.dw = 0;
      extra.hl = (hl0 + b1.hl) / 2;
      extra.dhl = b1.hl - hl0;
      extra.dz = b1.z - z;
      result[0] = len;
      result[1] = arc[1];
      result[2] = extra;
      yield result;
      z = b1.z;
    }
    return z;
  }

  /**
   * Emit an ATA spoke, distributing the net Δz and Δwidth across its arcs
   * in proportion to arc length. A single dz on the Paint would be applied
   * once per arc by the walker, so a 3-arc ATA would triple the step.
   */
  *_spoke(from, to, r0, r1, wFrom, wTo, hlFrom, hlTo, extra, result, ctx, spoke) {
    // v108a: rewrite the one reused Ata (3 Arcs) instead of building a new ata() block per spoke
    spoke.init(from, to, r0, r1, Infinity);
    const kids = spoke.children;
    let total = 0;
    for (let j = 0; j < 3; j++) total += Math.abs(kids[j].s);
    const dz = to[3] - from[3];
    const dw = wTo - wFrom;
    const dhl = hlTo - hlFrom;
    const wMid = (wFrom + wTo) / 2;
    const hlMid = (hlFrom + hlTo) / 2;
    let acc = 0;
    for (let j = 0; j < 3; j++) {
      const len = kids[j].s, da = kids[j].dtheta;
      if (len === 0 && da === 0) continue; // unused (zeroed) arc
      const f0 = total > 0 ? acc / total : 0;
      const f1 = total > 0 ? (acc + Math.abs(len)) / total : 1;
      extra.width = wMid + (0.5 * (f0 + f1) - 0.5) * dw;
      extra.dw = dw * (f1 - f0);
      extra.hl = hlMid + (0.5 * (f0 + f1) - 0.5) * dhl;
      extra.dhl = dhl * (f1 - f0);
      extra.dz = dz * (f1 - f0);
      result[0] = len;
      result[1] = da;
      result[2] = extra;
      yield result;
      acc += Math.abs(len);
    }
  }

  /** Write the pose at arc length `s` (plus start pose and z) into `out`. */
  _poseAt(w, start, s, z, out, ctx) {
    // pose(s) = pose(prev) then interface of [prev, s]; restart from 0 if s went backwards
    const sl = w.slice;
    if (s >= w.s) {
      if (s > w.s) {
        sl.from = w.s; sl.to = s;
        w.p.add(sl.interface(ctx));
      }
    } else {
      sl.from = 0; sl.to = s;
      w.p.init(sl.interface(ctx));
    }
    w.s = Math.max(s, 0);
    const iface = w.p;
    composeInto(this._tmp, start, iface);
    out[0] = this._tmp[0];
    out[1] = this._tmp[1];
    out[2] = this._tmp[2];
    out[3] = z;
    return out;
  }
}

// ---- v111: Polar shape helpers & ProfiledSpokeMesh ------------------------------------------

const TAU = Math.PI * 2;
const POLAR_EPS = 1e-5;

/** Cubic Hermite smoothstep clamped to [0, 1]. */
export function smoothstep(a, b, x) {
  if (a === b) return x < a ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Linear interpolation a + (b - a) * t. */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

function smin(a, b, k) {
  if (!(k > 1e-9)) return Math.min(a, b);
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

/**
 * Polar radius of a regular rounded polygon inscribed in circumradius R.
 * Flats sit at apothem R * cos(pi / sides); round in [0, 1] fillets corners with
 * circular arcs of radius round * apothem (0 = sharp polygon, 1 = inscribed circle).
 */
export function rPoly(phi, R, sides = 8, round = 0.15, angle = 0) {
  const n = Math.max(3, Math.round(sides));
  const half = Math.PI / n;
  const sector = 2 * half;
  let u = (phi - angle) % sector;
  if (u < 0) u += sector;
  if (u > half) u -= sector;
  const au = Math.abs(u);
  const ap = R * Math.cos(half);
  const c = Math.max(0, Math.min(1, round));
  if (c <= 1e-9) return ap / Math.cos(au);
  const rf = c * ap;
  if (c >= 1 - 1e-9) return ap;
  const d = (ap - rf) / Math.cos(half);
  const ut = Math.atan((1 - c) * Math.tan(half));
  if (au <= ut) return ap / Math.cos(au);
  const delta = half - au;
  const proj = d * Math.cos(delta);
  const perp = d * Math.sin(delta);
  return proj + Math.sqrt(Math.max(0, rf * rf - perp * perp));
}

/**
 * Polar radius of a D-shaped shaft bore: circle of radius R with one flat at
 * distance `flat` (< R) along `angle`, smoothly rounded at the corners when round > 0.
 */
export function rD(phi, R, flat, angle = 0, round = 0.05) {
  const f = Math.max(1e-3, Math.min(R, flat));
  const cu = Math.cos(phi - angle);
  if (cu <= 1e-6) return R;
  const rFlat = f / cu;
  return smin(R, rFlat, Math.max(0, round) * R);
}

/**
 * Polar radius of a double-D shaft bore: circle of radius R with two opposing flats
 * at distance `flat` (< R) along `angle` and `angle + pi`.
 */
export function rDoubleD(phi, R, flat, angle = 0, round = 0.05) {
  const f = Math.max(1e-3, Math.min(R, flat));
  const cu = Math.abs(Math.cos(phi - angle));
  if (cu <= 1e-6) return R;
  const rFlat = f / cu;
  return smin(R, rFlat, Math.max(0, round) * R);
}

/** Polar radius of a fluted circle: outer peaks at R, valleys at R - depth. */
export function rFlute(phi, R, count = 12, depth = 0.5, angle = 0) {
  return R + depth * 0.5 * (Math.cos(count * (phi - angle)) - 1);
}

function asPolarFn(v, fallback) {
  if (typeof v === "function") return v;
  const r = Number.isFinite(Number(v)) ? Number(v) : fallback;
  return () => r;
}

function evalPolar(fn, phi, z, dzdphi, out) {
  const v = fn(phi, z);
  let r, dr;
  if (Array.isArray(v)) {
    r = Number(v[0]);
    dr = Number(v[1]);
  } else {
    r = Number(v);
    const vp = fn(phi + POLAR_EPS, z + POLAR_EPS * dzdphi);
    const vm = fn(phi - POLAR_EPS, z - POLAR_EPS * dzdphi);
    const rp = Array.isArray(vp) ? Number(vp[0]) : Number(vp);
    const rm = Array.isArray(vm) ? Number(vm[0]) : Number(vm);
    dr = (rp - rm) / (2 * POLAR_EPS);
  }
  const rSafe = Math.max(1e-4, r);
  const c = Math.cos(phi), s = Math.sin(phi);
  out[0] = rSafe * c;
  out[1] = rSafe * s;
  out[2] = phi + Math.PI / 2 - Math.atan2(dr, rSafe);
  out[3] = z;
  return rSafe;
}

function wrapPiLocal(a) {
  let d = a % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d <= -Math.PI) d += TAU;
  return d;
}

export class ProfiledSpokeMesh extends Block {
  /**
   * Polar-profiled SpokeMesh whose outer and inner cross-sections can vary continuously
   * with angle phi and height z: rOuter(phi, z), rInner(phi, z).
   *
   * Centered at (0, 0) with startPose() on the outer rim at (phi = 0, z = z0),
   * so placeat([x, y, 0], mesh) centers the part at (x, y) with no leading travel.
   */
  constructor(opts = {}, fields = {}) {
    super("profiledSpokeMesh", fields);
    this.rOuter = asPolarFn(opts.rOuter, 12);
    this.rInner = asPolarFn(opts.rInner, 6);
    this.H = Number(opts.H) > 0 ? Number(opts.H) : 20;
    this.hl = Number(opts.hl) > 0 ? Number(opts.hl) : 0.2;
    this.z0 = Number.isFinite(Number(opts.z0)) ? Number(opts.z0) : 0;
    this.n = Math.max(3, Math.round(Number(opts.n) || 17));
    this.m = Math.max(3, Math.round(Number(opts.m) || 5));
    this.rfo = Number(opts.rfo) >= 0 ? Number(opts.rfo) : 1;
    this.rfi = Number(opts.rfi) >= 0 ? Number(opts.rfi) : 0.5;
    this.gfo = Number.isFinite(Number(opts.gfo)) ? Number(opts.gfo) : 0.5;
    this.gfi = Number.isFinite(Number(opts.gfi)) ? Number(opts.gfi) : 0.5;
    this.sa = Number.isFinite(Number(opts.sa)) ? Number(opts.sa) : 0;
    this.wo = Number(opts.wo) > 0 ? Number(opts.wo) : 0.6;
    this.wi = Number(opts.wi) > 0 ? Number(opts.wi) : 0.6;
    this.p = Number(opts.p) > 0 ? Number(opts.p) : 1;
    this.speed = opts.speed;
  }

  startPose() {
    const out = [0, 0, 0, 0];
    const dzdphi = (this.hl / this.m) / TAU;
    evalPolar(this.rOuter, 0, this.z0, dzdphi, out);
    return out;
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(ctx = {}) {
    const H = this.H, hl = this.hl, z0 = this.z0;
    const n = this.n, m = this.m;
    const zPerTurn = hl / m;
    const dzdphi = zPerTurn / TAU;
    const dphi = (TAU * m + this.sa) / (n * m);
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const nl = Math.max(1, Math.round(H / hl));

    const zRawOf = (phi) => (phi / TAU) * zPerTurn;
    const beadZ = (zRaw) => z0 + Math.min(Math.max(zRaw, 0), H);
    const beadHl = (zRaw) => Math.max(0, Math.min(hl, H, zRaw, H + hl - zRaw));
    const gapAng = (g, r) => Math.min(0.4 * dphi, g / Math.max(1, r));

    const extra = {};
    const row = [0, 0, extra];
    if (this.speed != null) extra.speed = this.speed;
    const spoke = new Ata();

    // Scratch poses reused across the entire run
    const pO = [0, 0, 0, 0];
    const pI = [0, 0, 0, 0];
    const pA = [0, 0, 0, 0];
    const pB = [0, 0, 0, 0];
    const pM = [0, 0, 0, 0];

    const evalO = (phi, out) => {
      const zr = zRawOf(phi);
      const z = beadZ(zr);
      return evalPolar(this.rOuter, phi, z, zr > 0 && zr < H ? dzdphi : 0, out);
    };
    const evalI = (phi, out) => {
      const zr = zRawOf(phi);
      const z = beadZ(zr);
      return evalPolar(this.rInner, phi, z, zr > 0 && zr < H ? dzdphi : 0, out);
    };

    const emitRim = function* (evalFn, phi0, phi1, width, depth) {
      if (!(phi1 > phi0 + 1e-9)) return;
      const zr0 = zRawOf(phi0), zr1 = zRawOf(phi1);
      const zA = beadZ(zr0), zB = beadZ(zr1);
      const hlA = beadHl(zr0), hlB = beadHl(zr1);
      evalFn(phi0, pA);
      evalFn(phi1, pB);
      const dh = wrapPiLocal(pB[2] - pA[2]);
      if (depth < 3 && (phi1 - phi0 > 0.55 || Math.abs(dh) > 0.6)) {
        const phiMid = 0.5 * (phi0 + phi1);
        yield* emitRim(evalFn, phi0, phiMid, width, depth + 1);
        yield* emitRim(evalFn, phiMid, phi1, width, depth + 1);
        return;
      }
      const dx = pB[0] - pA[0], dy = pB[1] - pA[1];
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-9) return;
      const c = Math.cos(pA[2]), s = Math.sin(pA[2]);
      const rx = dx * c + dy * s, ry = -dx * s + dy * c;
      const hit = computeBiarc(
        { x: 0, y: 0 }, { x: 1, y: 0 },
        { x: rx, y: ry }, { x: Math.cos(dh), y: Math.sin(dh) },
        { p: this.p },
      );
      const dz = zB - zA, dhl = hlB - hlA;
      if (hit && hit.a0 && hit.a1 && Math.abs(hit.a0.Δθ) <= Math.PI && Math.abs(hit.a1.Δθ) <= Math.PI) {
        const s0 = hit.a0.s, da0 = hit.a0.Δθ;
        const s1 = hit.a1.s, da1 = hit.a1.Δθ;
        const total = Math.abs(s0) + Math.abs(s1);
        const f0 = total > 1e-12 ? Math.abs(s0) / total : 0.5;
        const f1 = 1 - f0;
        if (Math.abs(s0) > 1e-12 || Math.abs(da0) > 1e-12) {
          extra.width = width; extra.dw = 0;
          extra.hl = hlA + dhl * (f0 * 0.5); extra.dhl = dhl * f0;
          extra.dz = dz * f0;
          row[0] = s0; row[1] = da0; row[2] = extra;
          yield row;
        }
        if (Math.abs(s1) > 1e-12 || Math.abs(da1) > 1e-12) {
          extra.width = width; extra.dw = 0;
          extra.hl = hlA + dhl * (f0 + f1 * 0.5); extra.dhl = dhl * f1;
          extra.dz = dz * f1;
          row[0] = s1; row[1] = da1; row[2] = extra;
          yield row;
        }
      } else {
        // Fallback chord turn-line-turn
        const aim = Math.atan2(ry, rx);
        if (Math.abs(aim) > 1e-12) {
          extra.width = width; extra.dw = 0; extra.hl = hlA; extra.dhl = 0; extra.dz = 0;
          row[0] = 0; row[1] = aim; row[2] = extra;
          yield row;
        }
        extra.width = width; extra.dw = 0; extra.hl = 0.5 * (hlA + hlB); extra.dhl = dhl; extra.dz = dz;
        row[0] = chord; row[1] = 0; row[2] = extra;
        yield row;
        const tail = wrapPiLocal(dh - aim);
        if (Math.abs(tail) > 1e-12) {
          extra.width = width; extra.dw = 0; extra.hl = hlB; extra.dhl = 0; extra.dz = 0;
          row[0] = 0; row[1] = tail; row[2] = extra;
          yield row;
        }
      }
    }.bind(this);

    const emitSpoke = function* (from, to, r0, r1, wFrom, wTo, hlFrom, hlTo) {
      const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const sumR = Math.abs(r0) + Math.abs(r1);
      let eff0 = r0, eff1 = r1;
      if (sumR > 0.8 * dist && dist > 1e-6) {
        const sc = (0.8 * dist) / sumR;
        eff0 = r0 * sc;
        eff1 = r1 * sc;
      }
      spoke.init(from, to, eff0, eff1, Infinity);
      const kids = spoke.children;
      let total = 0;
      for (let j = 0; j < 3; j++) total += Math.abs(kids[j].s);
      const dz = to[3] - from[3];
      const dw = wTo - wFrom;
      const dhl = hlTo - hlFrom;
      const wMid = 0.5 * (wFrom + wTo);
      const hlMid = 0.5 * (hlFrom + hlTo);
      let acc = 0;
      for (let j = 0; j < 3; j++) {
        const len = kids[j].s, da = kids[j].dtheta;
        if (Math.abs(len) < 1e-12 && Math.abs(da) < 1e-12) continue;
        const f = total > 1e-12 ? Math.abs(len) / total : 0;
        const fMid = total > 1e-12 ? (acc + Math.abs(len) * 0.5) / total : 0.5;
        extra.width = dw ? wFrom + dw * fMid : wMid;
        extra.dw = dw * f;
        extra.hl = dhl ? hlFrom + dhl * fMid : hlMid;
        extra.dhl = dhl * f;
        extra.dz = dz * f;
        row[0] = len; row[1] = da; row[2] = extra;
        yield row;
        acc += Math.abs(len);
      }
    };

    // Nominal centers advance by exact m * dphi per iteration (no phase drift as r(z) varies)
    let phiO = 0.5 * dphi;
    let phiI = ((m - 1) * 0.5) * dphi;

    // Initial outer rim from phi = 0 to first spoke departure
    let rO = evalO(phiO, pM);
    let phiOEnd = Math.max(0, phiO - gapAng(go, rO));
    yield* emitRim(evalO, 0, phiOEnd, this.wo, 0);

    for (let i = 0; i < n * (nl + 1); i++) {
      // 1. Spoke O -> I
      const phiODep = phiO - gapAng(go, evalO(phiO, pM));
      const phiIArr = phiI + gapAng(gi, evalI(phiI, pM));
      evalO(phiODep, pO);
      evalI(phiIArr, pI);
      const hlODep = beadHl(zRawOf(phiODep));
      const hlIArr = beadHl(zRawOf(phiIArr));
      yield* emitSpoke(pO, pI, this.rfo, -this.rfi, this.wo, this.wi, hlODep, hlIArr);

      // 2. Inner rim
      const phiINext = phiI + dphi;
      const phiIDep = phiINext - gapAng(gi, evalI(phiINext, pM));
      yield* emitRim(evalI, phiIArr, phiIDep, this.wi, 0);

      // 3. Spoke I -> O
      const phiOMid = phiO + (m - 1) * dphi;
      const phiOArr = phiOMid + gapAng(go, evalO(phiOMid, pM));
      evalI(phiIDep, pI);
      evalO(phiOArr, pO);
      const hlIDep = beadHl(zRawOf(phiIDep));
      const hlOArr = beadHl(zRawOf(phiOArr));
      yield* emitSpoke(pI, pO, -this.rfi, this.rfo, this.wi, this.wo, hlIDep, hlOArr);

      // 4. Outer rim
      const phiONext = phiO + m * dphi;
      const phiONextDep = phiONext - gapAng(go, evalO(phiONext, pM));
      yield* emitRim(evalO, phiOArr, phiONextDep, this.wo, 0);

      phiO = phiONext;
      phiI += m * dphi;
      if (zRawOf(phiO) > H + hl && zRawOf(phiI) > H + hl) break;
    }
  }
}

/** v111: profiledSpokeMesh(opts) — polar-profiled SpokeMesh with rOuter(phi, z) and rInner(phi, z). */
export function profiledSpokeMesh(opts = {}) {
  return new ProfiledSpokeMesh(opts);
}
