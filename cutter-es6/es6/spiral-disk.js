/**
 * SpiralDisk & SpiralAnnulus — flat solid disk and annular cap fill using
 * exact 2-center half-circle Archimedean spirals (zero fractional clip arcs via
 * per-layer extrusion width adjustment), hl-ramped perimeter transitions (constant
 * width = wEff so gcode.js speed control never spikes to maxSpeed), outside-in
 * SpiralAnnulus with rising z+hl inter-layer ramp, optional full-height conical
 * outer taper (rTop), and surface-area cooling speed throttle.
 *
 * XS-safe: no mutable module-level state; scratch pose/row objects live inside arcs().
 */

import { Block } from "./blocks.js";
import { moveTo } from "./place.js";

const TAU = 2 * Math.PI;
const NUDGE_FRAC = 0.15;

/**
 * Shared shortcut thermal cooling model:
 *   S_eff = P_lat * hl + topWeight * A_layer
 *   t_cool = V_extr / (kCool * S_eff)
 * Returns feed rate in mm/min (or undefined if no throttle applies).
 */
export function computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, cooling, fallbackSpeed) {
  if (!cooling) return fallbackSpeed;
  const c = typeof cooling === "object" ? cooling : {};
  const nomSpeed = Number(c.speed) > 0 ? Number(c.speed) : (fallbackSpeed != null ? fallbackSpeed / 60 : 20);
  const minSpeed = Number(c.minSpeed) > 0 ? Number(c.minSpeed) : 5;
  const kCool = Number(c.kCool) > 0 ? Number(c.kCool) : 0.05;
  const topWeight = Number.isFinite(Number(c.topWeight)) ? Number(c.topWeight) : 0.25;
  const sEff = Math.max(1e-6, pLat * hl + topWeight * Math.max(0, aLayer));
  const tCool = Math.max(0, vExtr) / (kCool * sEff);
  const tNom = lLayer / Math.max(1e-6, nomSpeed);
  if (tCool > tNom && lLayer > 1e-6) {
    const vEff = Math.max(minSpeed, Math.min(nomSpeed, lLayer / tCool));
    return vEff * 60; // mm/min for gcode.js extra.speed
  }
  return fallbackSpeed != null ? fallbackSpeed : nomSpeed * 60;
}

/**
 * Emit a closed circle of radius Rc centered at (0, 0) with Brickwork-style
 * lead-in ramp, full bead, overlap ramp-down, and zero-flow wipe (width = w, hl = 0).
 * When zPrev != null (rising inter-layer ramp), starts at zPrev and ramps z smoothly
 * from zPrev -> z simultaneously as hl ramps 0 -> hl over the lead-in overlap distance.
 * Updates cur = [x, y, th, z] in place.
 */
function* emitClosedCircle(cur, Rc, a0, dir, w, hl, z, overlap, wipe, speed, extra, row, zPrev = null) {
  if (!(Rc > 1e-4)) return;
  const Lo = TAU * Rc;
  const rising = zPrev != null && Math.abs(z - zPrev) > 1e-9;
  const ov = Math.max(rising ? Math.min(1.5, Lo * 0.25) : 0, Math.min(overlap, Lo * 0.25));
  const wp = Math.max(0, Math.min(wipe, Lo * 0.25));

  const sx = Rc * Math.cos(a0);
  const sy = Rc * Math.sin(a0);
  const sth = a0 + dir * (Math.PI * 0.5);
  const zStart = rising ? zPrev : z;
  yield* moveTo(cur, [sx, sy, sth, zStart], extra, row);

  const emitSeg = function* (len, hlMid, dhl, zA, zB) {
    if (!(len > 1e-9)) return;
    // Split arcs > pi so chord/viewer sampling stays clean
    const nSeg = Math.max(1, Math.ceil((len / Rc) / Math.PI));
    const ds = len / nSeg;
    const da = dir * (ds / Rc);
    const stepDhl = dhl / nSeg;
    const hlStart = hlMid - 0.5 * dhl;
    const stepDz = (zB - zA) / nSeg;
    for (let i = 0; i < nSeg; i++) {
      extra.width = w;
      extra.dw = 0;
      extra.hl = hlStart + (i + 0.5) * stepDhl;
      extra.dhl = stepDhl;
      extra.dz = stepDz;
      extra.z = zA + (i + 1) * stepDz;
      extra.speed = speed;
      row[0] = ds;
      row[1] = da;
      row[2] = extra;
      yield row;
    }
    const aEnd = a0 + dir * (distDone / Rc);
    cur[0] = Rc * Math.cos(aEnd);
    cur[1] = Rc * Math.sin(aEnd);
    cur[2] = aEnd + dir * (Math.PI * 0.5);
    cur[3] = zB;
  };

  let distDone = 0;
  if (ov > 1e-9) {
    distDone += ov;
    yield* emitSeg(ov, 0.5 * hl, hl, zStart, z);
    distDone += Lo - ov;
    yield* emitSeg(Lo - ov, hl, 0, z, z);
    distDone += ov;
    yield* emitSeg(ov, 0.5 * hl, -hl, z, z);
  } else {
    distDone += Lo;
    yield* emitSeg(Lo, hl, 0, z, z);
  }
  if (wp > 1e-9) {
    distDone += wp;
    yield* emitSeg(wp, 0, 0, z, z);
  }
}

/**
 * Emit an exact 180-degree half-circle connecting (x0, 0) to (x1, 0) on the local x-axis
 * (rotated by rot = 0 or pi), sweeping da = dir * pi, with constant width = wEff
 * and linear layer-height flow ramp hlStart -> hlEnd.
 * Updates cur = [x, y, th, z] in place.
 */
function* emitHalfCircle(cur, x0, x1, dir, rot, wEff, hlStart, hlEnd, z, speed, extra, row, first) {
  const cx = 0.5 * (x0 + x1);
  const r = 0.5 * Math.abs(x1 - x0);
  if (!(r > 1e-9)) return;
  const a0 = x0 >= cx ? 0 : Math.PI;
  const da = dir * Math.PI;
  const a1 = a0 + da;
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const gx0 = x0 * cr, gy0 = x0 * sr;
  const th0 = a0 + dir * (Math.PI * 0.5) + rot;

  if (first) {
    yield* moveTo(cur, [gx0, gy0, th0, z], extra, row);
  }
  const len = Math.PI * r;
  extra.width = wEff;
  extra.dw = 0;
  extra.hl = 0.5 * (hlStart + hlEnd);
  extra.dhl = hlEnd - hlStart;
  extra.dz = 0;
  extra.z = z;
  extra.speed = speed;
  row[0] = len;
  row[1] = da;
  row[2] = extra;
  yield row;

  cur[0] = x1 * cr;
  cur[1] = x1 * sr;
  cur[2] = a1 + dir * (Math.PI * 0.5) + rot;
  cur[3] = z;
}

function layerRadius(R, rTop, chamferBottom, chamferTop, k, layers, hl) {
  let r = R;
  if (rTop != null && Number.isFinite(rTop) && rTop > 0) {
    const t = layers > 1 ? k / (layers - 1) : 0;
    r = R + (rTop - R) * t;
  }
  if (chamferBottom > 0) {
    const zMid = (k + 0.5) * hl;
    const inset = Math.max(0, chamferBottom - zMid);
    r -= inset;
  }
  if (rTop == null && chamferTop > 0) {
    const zFromTop = (layers - k - 0.5) * hl;
    const inset = Math.max(0, chamferTop - zFromTop);
    r -= inset;
  }
  return Math.max(1e-3, r);
}

/**
 * Exact integer half-circle layout for SpiralDisk at layer radius Rk:
 *   Perimeter occupies [Rk - wEff, Rk] (inner edge RoutEdge = Rk - wEff).
 *   Inside RoutEdge, K full-width 2*wEff-pitch half-circle pairs + 1 hl-ramped
 *   transition half-circle per spiral require RoutEdge = (K + 0.5) * wEff,
 *   hence Rk = (K + 1.5) * wEff => wEff = Rk / (K + 1.5). Zero fractional clip arcs.
 */
export function diskLayerLayout(Rk, wNom) {
  if (!(Rk > 1.2 * wNom)) {
    const wEff = Math.max(1e-3, Math.min(wNom, Rk * 0.8));
    return { K: 0, wEff, Rperim: Math.max(1e-4, Rk - 0.5 * wEff), RoutEdge: Math.max(0, Rk - wEff) };
  }
  const K = Math.max(1, Math.round(Rk / wNom - 1.5));
  const wEff = Rk / (K + 1.5);
  return { K, wEff, Rperim: Rk - 0.5 * wEff, RoutEdge: Rk - wEff };
}

/**
 * Exact integer half-circle layout for SpiralAnnulus at layer span W = Rk - rIn:
 *   Outer perimeter occupies [Rk - wEff, Rk]. No separate inner full-circle bead:
 *   the outside-to-inside spiral fills [rIn, Rk - wEff] = Nfill * wEff and peters
 *   out cleanly at the inner bore => wEff = W / (Nfill + 1).
 *   Produces 2*Nfill + 2 exact 180-deg half-circles (2 outer hl-ramp-up + 2*(Nfill-1)
 *   full-flow + 2 inner hl-peter-out) with zero fractional clip arcs.
 */
export function annulusLayerLayout(Rk, rIn, wNom) {
  const W = Rk - rIn;
  if (!(W > 1e-4)) {
    return { Nfill: 0, wEff: wNom, Rout: Rk, Rin: rIn, RoutEdge: Rk, RinEdge: rIn };
  }
  const Nfill = Math.max(0, Math.round(W / wNom) - 1);
  const wEff = W / (Nfill + 1);
  return {
    Nfill,
    wEff,
    Rout: Rk - 0.5 * wEff,
    Rin: rIn + 0.5 * wEff,
    RoutEdge: Rk - wEff,
    RinEdge: rIn,
  };
}

/**
 * Compute radial distance d for node i in 0..(2*Nfill+2) of the outside-to-inside
 * SpiralAnnulus exact half-circle chain.
 * Nozzle nudge (+nudge) is applied ONLY at the first turn (i = 0, against the outer
 * perimeter) and the last turn (i = 2*Nfill+2, tucked outward against the innermost
 * full bead so the peter-out tail bonds cleanly without protruding into r < rIn).
 */
function annNodeD(i, Nfill, RoutEdge, rIn, wEff, nudge) {
  if (i === 0) return RoutEdge + nudge;
  if (i === 1) return RoutEdge - 0.25 * wEff;
  if (i <= 2 * Nfill) return RoutEdge - 0.5 * wEff * (i - 1);
  if (i === 2 * Nfill + 1) return rIn + 0.5 * wEff;
  return rIn + 0.5 * wEff + nudge;
}

/** Compute layer height hl for node i in 0..(2*Nfill+2) (0 -> hl/2 -> hl -> ... -> hl/2 -> 0). */
function annNodeHl(i, Nfill, hl) {
  if (i === 0 || i === 2 * Nfill + 2) return 0;
  if (i === 1 || i === 2 * Nfill + 1) return 0.5 * hl;
  return hl;
}

/**
 * SpiralDisk — solid flat circular disk printed with:
 *   1. Outer perimeter circle (with Brickwork overlap + wipe)
 *   2. Exact 180-deg half-circle inward 2*wEff-pitch spiral with an hl-ramped
 *      (0 -> hl, constant width = wEff) perimeter transition nudged outward
 *      against the perimeter bead, ending at exact (0, 0) with radius = wEff/2
 *   3. Smooth G1 S-turn through (0, 0) into outward mirrored spiral + un-nudged
 *      (hl -> 0, constant width = wEff) perimeter return transition
 *   4. Next layer mirrored in the opposite direction
 */
export class SpiralDisk extends Block {
  constructor(opts = {}, fields = {}) {
    super("spiralDisk", fields);
    this.R = Number(opts.R) > 0 ? Number(opts.R) : 15;
    this.rTop = opts.rTop != null && Number(opts.rTop) > 0 ? Number(opts.rTop) : null;
    this.hl = Number(opts.hl) > 0 ? Number(opts.hl) : 0.2;
    this.z0 = Number.isFinite(Number(opts.z0)) ? Number(opts.z0) : 0;
    if (opts.layers != null) {
      this.layers = Math.max(1, Math.round(Number(opts.layers)));
    } else if (opts.H != null) {
      this.layers = Math.max(1, Math.round(Number(opts.H) / this.hl));
    } else {
      this.layers = 3;
    }
    this.H = this.layers * this.hl;
    this.w = Number(opts.w) > 0 ? Number(opts.w) : 0.65;
    this.overlap = Number(opts.overlap) >= 0 ? Number(opts.overlap) : 1.5;
    this.wipe = Number(opts.wipe) >= 0 ? Number(opts.wipe) : 1.5;
    this.chamferBottom = Number(opts.chamferBottom) > 0 ? Number(opts.chamferBottom) : 0;
    this.chamferTop = Number(opts.chamferTop) > 0 ? Number(opts.chamferTop) : 0;
    this.speed = opts.speed;
    this.cooling = opts.cooling || false;
  }

  startPose() {
    const R0 = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, 0, this.layers, this.hl);
    const { Rperim } = diskLayerLayout(R0, this.w);
    return [Rperim, 0, Math.PI * 0.5, this.z0 + this.hl];
  }

  endPose() {
    const k = this.layers - 1;
    const z = this.z0 + (k + 1) * this.hl;
    const Rk = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, k, this.layers, this.hl);
    const { K, wEff, Rperim, RoutEdge } = diskLayerLayout(Rk, this.w);
    const dir = k % 2 === 0 ? 1 : -1;
    if (K >= 1) {
      const sK = (K % 2 === 1 ? 1 : -1); // (-1)^(K - 1)
      const xStart = sK * K * wEff;
      const xEnd = -sK * RoutEdge; // un-nudged return half-turn
      const cx = 0.5 * (xStart + xEnd);
      const a0 = xStart >= cx ? 0 : Math.PI;
      const a1 = a0 + dir * Math.PI;
      return [xEnd, 0, a1 + dir * (Math.PI * 0.5), z];
    }
    const Lo = TAU * Math.max(1e-4, Rperim);
    const ov = Math.max(0, Math.min(this.overlap, Lo * 0.25));
    const wp = Math.max(0, Math.min(this.wipe, Lo * 0.25));
    const aEnd = dir * ((Lo + ov + wp) / Math.max(1e-4, Rperim));
    return [Rperim * Math.cos(aEnd), Rperim * Math.sin(aEnd), aEnd + dir * (Math.PI * 0.5), z];
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const hl = this.hl;
    const extra = { width: this.w, dw: 0, hl, dhl: 0, dz: 0, z: this.z0 + hl, speed: this.speed };
    const row = [0, 0, extra];
    const cur = this.startPose();

    for (let k = 0; k < this.layers; k++) {
      const z = this.z0 + (k + 1) * hl;
      const Rk = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, k, this.layers, hl);
      const { K, wEff, Rperim, RoutEdge } = diskLayerLayout(Rk, this.w);
      const dir = k % 2 === 0 ? 1 : -1;
      const nudge = NUDGE_FRAC * wEff;

      const aLayer = Math.PI * Rk * Rk;
      const pLat = TAU * Rk;
      const lLayer = aLayer / Math.max(1e-6, wEff);
      const vExtr = aLayer * hl;
      const speed = computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, this.cooling, this.speed);

      // 1. Outer perimeter circle
      yield* emitClosedCircle(cur, Rperim, 0, dir, wEff, hl, z, this.overlap, this.wipe, speed, extra, row);

      if (K < 1) continue;

      const sK = (K % 2 === 1 ? 1 : -1); // (-1)^(K - 1)
      let first = true;

      // 2. Inward hl-ramped transition half-circle (0 -> hl, constant width = wEff), nudged outward against perimeter
      const xInTrans0 = sK * (RoutEdge + nudge);
      const xInTrans1 = -sK * K * wEff;
      yield* emitHalfCircle(cur, xInTrans0, xInTrans1, -dir, 0, wEff, 0, hl, z, speed, extra, row, first);
      first = false;

      // 3. Inward exact full-flow half-circles j = K .. 1, ending at exact (0, 0) with r = wEff/2
      for (let j = K; j >= 1; j--) {
        const sj = (j % 2 === 1 ? 1 : -1);
        const x0 = -sj * j * wEff;
        const x1 = sj * (j - 1) * wEff;
        yield* emitHalfCircle(cur, x0, x1, -dir, 0, wEff, hl, hl, z, speed, extra, row, first);
      }

      // 4. Outward exact full-flow half-circles j = 1 .. K (smooth G1 S-turn through (0, 0))
      for (let j = 1; j <= K; j++) {
        const sj = (j % 2 === 1 ? 1 : -1);
        const x0 = -sj * (j - 1) * wEff;
        const x1 = sj * j * wEff;
        yield* emitHalfCircle(cur, x0, x1, dir, 0, wEff, hl, hl, z, speed, extra, row, first);
      }

      // 5. Outward hl-ramped return transition half-circle (hl -> 0, constant width = wEff, NO nudge)
      const xOutTrans0 = sK * K * wEff;
      const xOutTrans1 = -sK * RoutEdge;
      yield* emitHalfCircle(cur, xOutTrans0, xOutTrans1, dir, 0, wEff, hl, 0, z, speed, extra, row, first);
    }
  }
}

/**
 * SpiralAnnulus — flat or conical annular cap printed always outside -> inside:
 *   - Layer 0: standard closed outer perimeter circle (overlap + wipe)
 *   - Layers k > 0: direct move from previous inner peter-out to outer perimeter
 *     start (rotated 180 deg per layer), with a rising z + hl ramp (z_prev -> z_cur,
 *     0 -> hl) over the lead-in overlap distance, then full outer perimeter circle
 *   - Exact 180-deg half-circle continuous spiral outside -> inside (pitch = wEff,
 *     constant width = wEff, zero fractional clip arcs), hl-ramped 0 -> hl/2 -> hl
 *     at the outside and petering out hl -> hl/2 -> 0 at the inside with NO separate
 *     inner full-circle bead
 */
export class SpiralAnnulus extends Block {
  constructor(opts = {}, fields = {}) {
    super("spiralAnnulus", fields);
    this.R = Number(opts.R) > 0 ? Number(opts.R) : 15;
    this.rTop = opts.rTop != null && Number(opts.rTop) > 0 ? Number(opts.rTop) : null;
    this.rIn = Number(opts.rIn) >= 0 ? Math.min(Number(opts.rIn), Math.min(this.R, this.rTop || this.R) - 0.5) : 6;
    this.hl = Number(opts.hl) > 0 ? Number(opts.hl) : 0.2;
    this.z0 = Number.isFinite(Number(opts.z0)) ? Number(opts.z0) : 0;
    if (opts.layers != null) {
      this.layers = Math.max(1, Math.round(Number(opts.layers)));
    } else if (opts.H != null) {
      this.layers = Math.max(1, Math.round(Number(opts.H) / this.hl));
    } else {
      this.layers = 3;
    }
    this.H = this.layers * this.hl;
    this.w = Number(opts.w) > 0 ? Number(opts.w) : 0.65;
    this.overlap = Number(opts.overlap) >= 0 ? Number(opts.overlap) : 1.5;
    this.wipe = Number(opts.wipe) >= 0 ? Number(opts.wipe) : 1.5;
    this.chamferBottom = Number(opts.chamferBottom) > 0 ? Number(opts.chamferBottom) : 0;
    this.chamferTop = Number(opts.chamferTop) > 0 ? Number(opts.chamferTop) : 0;
    this.speed = opts.speed;
    this.cooling = opts.cooling || false;
  }

  startPose() {
    const R0 = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, 0, this.layers, this.hl);
    const { Rout } = annulusLayerLayout(R0, this.rIn, this.w);
    return [Rout, 0, Math.PI * 0.5, this.z0 + this.hl];
  }

  endPose() {
    const k = this.layers - 1;
    const z = this.z0 + (k + 1) * this.hl;
    const Rk = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, k, this.layers, this.hl);
    const { Nfill, wEff, Rout, RoutEdge } = annulusLayerLayout(Rk, this.rIn, this.w);
    const rot = k % 2 === 0 ? 0 : Math.PI;
    if (Nfill >= 1) {
      const nudge = NUDGE_FRAC * wEff;
      const M = 2 * Nfill + 2;
      const i = M - 1; // odd => sgn = -1
      const d0 = annNodeD(i, Nfill, RoutEdge, this.rIn, wEff, nudge);
      const d1 = annNodeD(M, Nfill, RoutEdge, this.rIn, wEff, nudge);
      const x0 = -d0;
      const x1 = d1;
      const cx = 0.5 * (x0 + x1);
      const a0 = x0 >= cx ? 0 : Math.PI;
      const a1 = a0 + Math.PI;
      const cr = Math.cos(rot), sr = Math.sin(rot);
      return [x1 * cr, x1 * sr, a1 + Math.PI * 0.5 + rot, z];
    }
    const Lo = TAU * Math.max(1e-4, Rout);
    const rising = k > 0;
    const ov = Math.max(rising ? Math.min(1.5, Lo * 0.25) : 0, Math.min(this.overlap, Lo * 0.25));
    const wp = Math.max(0, Math.min(this.wipe, Lo * 0.25));
    const aEnd = rot + (Lo + ov + wp) / Math.max(1e-4, Rout);
    return [Rout * Math.cos(aEnd), Rout * Math.sin(aEnd), aEnd + Math.PI * 0.5, z];
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const hl = this.hl;
    const extra = { width: this.w, dw: 0, hl, dhl: 0, dz: 0, z: this.z0 + hl, speed: this.speed };
    const row = [0, 0, extra];
    const cur = this.startPose();

    for (let k = 0; k < this.layers; k++) {
      const z = this.z0 + (k + 1) * hl;
      const zPrev = k > 0 ? this.z0 + k * hl : null;
      const Rk = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, k, this.layers, hl);
      const { Nfill, wEff, Rout, RoutEdge } = annulusLayerLayout(Rk, this.rIn, this.w);
      const rot = k % 2 === 0 ? 0 : Math.PI;
      const nudge = NUDGE_FRAC * wEff;
      const M = 2 * Nfill + 2;

      const aLayer = Math.max(0, Math.PI * (Rk * Rk - this.rIn * this.rIn));
      const pLat = TAU * (Rk + this.rIn);
      const lLayer = aLayer / Math.max(1e-6, wEff);
      const vExtr = aLayer * hl;
      const speed = computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, this.cooling, this.speed);

      // Outer perimeter (layer 0 flat; layers k > 0 ramp zPrev -> z simultaneously with hl 0 -> hl)
      yield* emitClosedCircle(cur, Rout, rot, 1, wEff, hl, z, this.overlap, this.wipe, speed, extra, row, zPrev);

      // Always outside -> inside exact half-circle spiral, petering out cleanly at the inner bore
      if (Nfill >= 1) {
        let first = true;
        for (let i = 0; i < M; i++) {
          const sgn = i % 2 === 0 ? 1 : -1;
          const d0 = annNodeD(i, Nfill, RoutEdge, this.rIn, wEff, nudge);
          const d1 = annNodeD(i + 1, Nfill, RoutEdge, this.rIn, wEff, nudge);
          const hl0 = annNodeHl(i, Nfill, hl);
          const hl1 = annNodeHl(i + 1, Nfill, hl);
          yield* emitHalfCircle(cur, sgn * d0, -sgn * d1, 1, rot, wEff, hl0, hl1, z, speed, extra, row, first);
          first = false;
        }
      }
    }
  }
}

export function spiralDisk(opts = {}) {
  return new SpiralDisk(opts);
}

export function spiralAnnulus(opts = {}) {
  return new SpiralAnnulus(opts);
}
