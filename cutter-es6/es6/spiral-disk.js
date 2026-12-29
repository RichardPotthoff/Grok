/**
 * SpiralDisk & Annulus — flat solid disk and annular cap fill using
 * exact 2-center half-circle Archimedean spirals (zero fractional clip arcs via
 * per-layer extrusion width adjustment), hl-ramped perimeter transitions (constant
 * width = wEff so gcode.js speed control never spikes to maxSpeed), outside-in
 * v118: Brickwork odd-rings-first concentric Annulus (exact OD and ID) with
 * rising z+hl inter-layer ramp, optional full-height conical outer taper (rTop),
 * and surface-area cooling speed throttle.
 *
 * XS-safe: no mutable module-level state; scratch pose/row objects live inside arcs().
 */

import { Block } from "./blocks.js";

const TAU = 2 * Math.PI;
const NUDGE_FRAC = 0.15;

/**
 * Shared shortcut thermal cooling model (v117: bed conduction + ASA surface area):
 *   S_eff = P_lat * hl + topWeight * A_layer + bedWeight * A_layer * (zBed / z)   (z > zBed)
 *   t_cool = V_extr / (kCool * S_eff)
 * z <= zBed (v118 default 0.8 mm, 4 layers at hl 0.2): the build plate conducts the heat away, so the layer
 * prints at full nominal speed. Above zBed the bed term fades as zBed / z, and the
 * speed is blended from full speed at zBed down to the cooled speed over
 * zBed .. zBed + bedRamp (default 2 mm), so there is no step at zBed.
 * topWeight default 0.05 (v112: 0.25): the top of a bead is covered by the next
 * layer and heated by the nozzle just above it. minSpeed default 2.5 mm/s.
 * v118: kCool default 0.038 (was 0.05), zBed default 0.8 mm (was 2.0 mm).
 * Returns feed rate in mm/min (or undefined if no throttle applies).
 */
export function computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, cooling, fallbackSpeed, z = null) {
  if (!cooling) return fallbackSpeed;
  const c = typeof cooling === "object" ? cooling : {};
  const nomSpeed = Number(c.speed) > 0 ? Number(c.speed) : (fallbackSpeed != null ? fallbackSpeed / 60 : 20);
  const minSpeed = Number(c.minSpeed) > 0 ? Number(c.minSpeed) : 2.5;
  const kCool = Number(c.kCool) > 0 ? Number(c.kCool) : 0.038;
  const topWeight = Number.isFinite(Number(c.topWeight)) ? Number(c.topWeight) : 0.05;
  const zBed = Number(c.zBed) > 0 ? Number(c.zBed) : 0.8;
  const bedWeight = Number.isFinite(Number(c.bedWeight)) ? Number(c.bedWeight) : 0.04;
  const bedRamp = Number(c.bedRamp) > 0 ? Number(c.bedRamp) : 2.0;
  const full = fallbackSpeed != null ? fallbackSpeed : nomSpeed * 60;
  const zz = z != null && Number.isFinite(Number(z)) ? Number(z) : null;
  if (zz != null && zz <= zBed + 1e-9) return full;
  let sEff = pLat * hl + topWeight * Math.max(0, aLayer);
  if (zz != null) sEff += bedWeight * Math.max(0, aLayer) * (zBed / zz);
  sEff = Math.max(1e-6, sEff);
  const tCool = Math.max(0, vExtr) / (kCool * sEff);
  let vEff = lLayer > 1e-6 ? lLayer / tCool : nomSpeed;
  vEff = Math.max(minSpeed, Math.min(nomSpeed, vEff));
  if (zz != null && zz < zBed + bedRamp) {
    const u = Math.max(0, (zz - zBed) / bedRamp);
    vEff = nomSpeed + (vEff - nomSpeed) * u;
  }
  if (vEff < nomSpeed - 1e-9 && lLayer > 1e-6) return vEff * 60; // mm/min for gcode.js extra.speed
  return full;
}

const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * v118f: scratch state local to one SpiralDisk.arcs() / Annulus.arcs() call.
 * Non-generator helpers fill the reused row; the outer generator yields it.
 */
class DiskEmitter {
  constructor(cur, extra, row) {
    this.cur = cur;
    this.extra = extra;
    this.row = row;
    this.tx = 0; this.ty = 0; this.tth = 0; this.tz = 0;
    this.tphase = 5;
    this.tup = false; this.tdown = false;
    this.tlen = 0; this.tdh = 0; this.taim = 0;
    this.Rc = 0; this.a0 = 0; this.dir = 1;
    this.hl = 0; this.z = 0; this.zStart = 0;
    this.Lo = 0; this.ov = 0; this.wp = 0;
    this.part = 0; this.distDone = 0;
    this.nSeg = 0;
    this.ds = 0; this.da = 0;
    this.stepDhl = 0; this.hlStart = 0;
    this.stepDz = 0; this.zA = 0;
  }

  // Same pen-up move as place.js moveTo(): Z up first, turn, line, turn, Z down last.
  beginTravel(x, y, th, z) {
    const from = this.cur, extra = this.extra;
    const zFrom = from[3], zTo = z == null ? zFrom : z;
    this.tx = x; this.ty = y; this.tth = th; this.tz = zTo;
    this.tup = zTo > zFrom + 1e-9;
    this.tdown = zTo < zFrom - 1e-9;
    extra.width = 0; extra.dw = 0; extra.hl = 0; extra.dhl = 0; extra.dz = 0;
    extra.speed = undefined;
    extra.z = this.tup ? zTo : zFrom;
    this.row[2] = extra;
    this.tphase = 0;
  }

  nextTravel() {
    const row = this.row;
    while (this.tphase < 5) {
      const p = this.tphase++;
      if (p === 0) {
        if (this.tup) { row[0] = 0; row[1] = 0; return true; }
      } else if (p === 1) {
        const from = this.cur;
        const c = Math.cos(from[2]), s = Math.sin(from[2]);
        const dx = this.tx - from[0], dy = this.ty - from[1];
        const rx = c * dx + s * dy, ry = -s * dx + c * dy;
        const len = Math.hypot(rx, ry);
        const dh = wrapA(this.tth - from[2]);
        this.tlen = len;
        this.tdh = dh;
        if (len > 1e-9) {
          const aim = Math.atan2(ry, rx);
          this.taim = aim;
          row[0] = 0; row[1] = aim; return true;
        }
        this.tphase = 4;
        if (Math.abs(dh) > 1e-12) { row[0] = 0; row[1] = dh; return true; }
      } else if (p === 2) {
        row[0] = this.tlen; row[1] = 0; return true;
      } else if (p === 3) {
        row[0] = 0; row[1] = wrapA(this.tdh - this.taim); return true;
      } else {
        const from = this.cur;
        from[0] = this.tx; from[1] = this.ty; from[2] += this.tdh; from[3] = this.tz;
        if (this.tdown) {
          this.extra.z = this.tz;
          row[0] = 0; row[1] = 0; return true;
        }
      }
    }
    return false;
  }

  /**
   * Closed circle of radius Rc centered at (0, 0): lead-in ramp, full bead,
   * overlap ramp-down, and zero-flow wipe.
   * When zPrev != null, z rises from zPrev -> z together with hl over the lead-in.
   */
  beginCircle(Rc, a0, dir, hl, z, overlap, wipe, zPrev = null) {
    if (!(Rc > 1e-4)) return false;
    const Lo = TAU * Rc;
    const rising = zPrev != null && Math.abs(z - zPrev) > 1e-9;
    this.ov = Math.max(rising ? Math.min(1.5, Lo * 0.25) : 0, Math.min(overlap, Lo * 0.25));
    this.wp = Math.max(0, Math.min(wipe, Lo * 0.25));
    this.Rc = Rc; this.a0 = a0; this.dir = dir;
    this.hl = hl; this.z = z; this.Lo = Lo;
    const zStart = rising ? zPrev : z;
    this.zStart = zStart;
    this.part = this.ov > 1e-9 ? 0 : 1;
    this.distDone = 0;
    this.beginTravel(Rc * Math.cos(a0), Rc * Math.sin(a0), a0 + dir * (Math.PI * 0.5), zStart);
    return true;
  }

  nextPart() {
    while (this.part < 4) {
      const p = this.part++;
      const hl = this.hl, z = this.z;
      let len, hlMid, dhl = 0, zA = z;
      if (p === 0) {
        len = this.ov; hlMid = 0.5 * hl; dhl = hl; zA = this.zStart;
      } else if (p === 1) {
        if (this.ov > 1e-9) len = this.Lo - this.ov;
        else { len = this.Lo; this.part = 3; }
        hlMid = hl;
      } else if (p === 2) {
        len = this.ov; hlMid = 0.5 * hl; dhl = -hl;
      } else {
        if (!(this.wp > 1e-9)) return false;
        len = this.wp; hlMid = 0;
      }
      this.distDone += len;
      if (!(len > 1e-9)) continue;
      const Rc = this.Rc;
      // Split arcs > pi so chord/viewer sampling stays clean; v118a: ramped segments (dhl != 0) also split into ~1 mm steps
      const nSeg = Math.abs(dhl) > 1e-9
        ? Math.max(1, Math.ceil(len / 1.0), Math.ceil((len / Rc) / Math.PI))
        : Math.max(1, Math.ceil((len / Rc) / Math.PI));
      const ds = len / nSeg;
      this.nSeg = nSeg;
      this.ds = ds;
      this.da = this.dir * (ds / Rc);
      this.stepDhl = dhl / nSeg;
      this.hlStart = hlMid - 0.5 * dhl;
      this.stepDz = (z - zA) / nSeg;
      this.zA = zA;
      return true;
    }
    return false;
  }

  endPart() {
    const cur = this.cur, Rc = this.Rc;
    const aEnd = this.a0 + this.dir * (this.distDone / Rc);
    cur[0] = Rc * Math.cos(aEnd);
    cur[1] = Rc * Math.sin(aEnd);
    cur[2] = aEnd + this.dir * (Math.PI * 0.5);
    cur[3] = this.z;
  }

  beginHalfTravel(x0, x1, dir, rot, z) {
    const cx = 0.5 * (x0 + x1);
    const r = 0.5 * Math.abs(x1 - x0);
    this.tphase = 5;
    if (!(r > 1e-9)) return;
    const a0 = x0 >= cx ? 0 : Math.PI;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    this.beginTravel(x0 * cr, x0 * sr, a0 + dir * (Math.PI * 0.5) + rot, z);
  }

  /**
   * Exact 180-degree half-circle connecting (x0, 0) to (x1, 0) on the local x-axis
   * (rotated by rot), sweeping da = dir * pi, with constant width = wEff
   * and linear layer-height flow ramp hlStart -> hlEnd.
   * Updates cur, which is private to this arcs() call.
   */
  fillHalf(x0, x1, dir, rot, wEff, hlStart, hlEnd, z, speed) {
    const cx = 0.5 * (x0 + x1);
    const r = 0.5 * Math.abs(x1 - x0);
    if (!(r > 1e-9)) return false;
    const a0 = x0 >= cx ? 0 : Math.PI;
    const da = dir * Math.PI;
    const a1 = a0 + da;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const extra = this.extra, row = this.row, cur = this.cur;
    extra.width = wEff;
    extra.dw = 0;
    extra.hl = 0.5 * (hlStart + hlEnd);
    extra.dhl = hlEnd - hlStart;
    extra.dz = 0;
    extra.z = z;
    extra.speed = speed;
    row[0] = Math.PI * r;
    row[1] = da;
    row[2] = extra;
    cur[0] = x1 * cr;
    cur[1] = x1 * sr;
    cur[2] = a1 + dir * (Math.PI * 0.5) + rot;
    cur[3] = z;
    return true;
  }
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
 * v118: concentric-ring layout for Annulus at layer span W = Rk - rIn.
 *   N = max(1, round(W / wNom)) rings, wEff = W / N.
 *   v118a: with stagger (odd layers), N + 1 is used when W / (N + 1) >= wMin (default 0.5 mm).
 *   Ring i = 0 .. N-1 centerline r_i = (Rk - wEff/2) - i * wEff:
 *     i = 0     outer plastic edge r_0 + wEff/2 = Rk (exact OD)
 *     i = N-1   inner plastic edge r_{N-1} - wEff/2 = rIn (exact ID)
 * Nfill, RoutEdge, RinEdge are kept for callers of the old layout.
 */
export function annulusLayerLayout(Rk, rIn, wNom, stagger = false, wMin = 0.5) {
  const W = Rk - rIn;
  if (!(W > 1e-4)) {
    return { N: 1, Nfill: 0, wEff: wNom, Rout: Rk, Rin: rIn, RoutEdge: Rk, RinEdge: rIn };
  }
  const span = Math.max(1e-4, W);
  let N = Math.max(1, Math.round(span / Math.max(1e-4, wNom)));
  // v118a: odd layers use N + 1 rings (when that keeps wEff >= wMin) so radial seams do not stack
  if (stagger && span / (N + 1) >= wMin - 1e-9) N = N + 1;
  const wEff = span / N;
  return {
    N,
    Nfill: Math.max(0, N - 1),
    wEff,
    Rout: Rk - 0.5 * wEff,
    Rin: rIn + 0.5 * wEff,
    RoutEdge: Rk - wEff,
    RinEdge: rIn,
  };
}

/**
 * v118: Brickwork odd-rings-first print order for N concentric rings.
 * Pass 1: even indices 0, 2, 4, ... (outer -> inner, each ring unconstrained on both sides).
 * Pass 2: odd indices from the innermost odd ring back outward ... 5, 3, 1 (each ring
 * constrained on both sides). Every step-over is ~2 * wEff, or 1 * wEff at the turnaround.
 */
export function annulusRingOrder(N) {
  const order = [];
  for (let i = 0; i < N; i += 2) order.push(i);
  const lastOdd = N % 2 === 0 ? N - 1 : N - 2;
  for (let i = lastOdd; i >= 1; i -= 2) order.push(i);
  return order;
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
    this.overlap = Number(opts.overlap) >= 0 ? Number(opts.overlap) : 6.0;
    this.wipe = Number(opts.wipe) >= 0 ? Number(opts.wipe) : 4.0;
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

  /** v117: replay arcs() to get the final pose (the path angle depends on where each layer ends). */
  endPose() {
    const cur = this.startPose();
    for (const row of this.arcs()) {
      const s = row[0], da = row[1] || 0, ex = row[2];
      const h = 0.5 * da;
      const ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      cur[0] += ch * Math.cos(cur[2] + h);
      cur[1] += ch * Math.sin(cur[2] + h);
      cur[2] += da;
      if (ex && ex.z != null) cur[3] = ex.z;
      else if (ex && ex.dz) cur[3] += ex.dz;
    }
    return cur;
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const hl = this.hl;
    const extra = { width: this.w, dw: 0, hl, dhl: 0, dz: 0, z: this.z0 + hl, speed: this.speed };
    const row = [0, 0, extra];
    const cur = this.startPose();
    const e = new DiskEmitter(cur, extra, row);
    // v117: continuous path. dir is the outer-bead direction; it only flips at the
    // center S-turn, and the next layer starts where this layer's outward leg ended.
    let dir = 1;

    for (let k = 0; k < this.layers; k++) {
      const z = this.z0 + (k + 1) * hl;
      const Rk = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, k, this.layers, hl);
      const { K, wEff, Rperim, RoutEdge } = diskLayerLayout(Rk, this.w);
      const nudge = NUDGE_FRAC * wEff;

      const aLayer = Math.PI * Rk * Rk;
      const pLat = TAU * Rk;
      const lLayer = aLayer / Math.max(1e-6, wEff);
      const vExtr = aLayer * hl;
      const speed = computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, this.cooling, this.speed, z);

      // 1. Outer perimeter circle, starting at the current nozzle angle for k > 0
      const a0 = k === 0 ? 0 : Math.atan2(cur[1], cur[0]);
      if (e.beginCircle(Rperim, a0, dir, hl, z, this.overlap, this.wipe)) {
        while (e.nextTravel()) yield row;
        while (e.nextPart()) {
          const nSeg = e.nSeg, ds = e.ds, da = e.da;
          const hlStart = e.hlStart, stepDhl = e.stepDhl, zA = e.zA, stepDz = e.stepDz;
          for (let q = 0; q < nSeg; q++) {
            extra.width = wEff;
            extra.dw = 0;
            extra.hl = hlStart + (q + 0.5) * stepDhl;
            extra.dhl = stepDhl;
            extra.dz = stepDz;
            extra.z = zA + (q + 1) * stepDz;
            extra.speed = speed;
            row[0] = ds;
            row[1] = da;
            row[2] = extra;
            yield row;
          }
          e.endPart();
        }
      }

      if (K < 1) continue;

      const aEnd = Math.atan2(cur[1], cur[0]);
      const sK = (K % 2 === 1 ? 1 : -1); // (-1)^(K - 1)
      // Local start (xInTrans0, 0) sits at local angle 0 (sK > 0) or pi (sK < 0):
      // rotate so it lands at world angle aEnd.
      const rot = sK > 0 ? aEnd : aEnd + Math.PI;
      // 2. Inward hl-ramped transition half-circle, same rotational sense (+dir) as the outer bead
      const xInTrans0 = sK * (RoutEdge + nudge);
      const xInTrans1 = -sK * K * wEff;
      e.beginHalfTravel(xInTrans0, xInTrans1, dir, rot, z);
      while (e.nextTravel()) yield row;
      if (e.fillHalf(xInTrans0, xInTrans1, dir, rot, wEff, 0, hl, z, speed)) yield row;

      // 3. Inward exact full-flow half-circles j = K .. 1, ending at exact (0, 0) with r = wEff/2
      for (let j = K; j >= 1; j--) {
        const sj = (j % 2 === 1 ? 1 : -1);
        const x0 = -sj * j * wEff;
        const x1 = sj * (j - 1) * wEff;
        if (e.fillHalf(x0, x1, dir, rot, wEff, hl, hl, z, speed)) yield row;
      }

      // 4. Outward exact full-flow half-circles j = 1 .. K (smooth G1 S-turn through (0, 0), now -dir)
      for (let j = 1; j <= K; j++) {
        const sj = (j % 2 === 1 ? 1 : -1);
        const x0 = -sj * (j - 1) * wEff;
        const x1 = sj * j * wEff;
        if (e.fillHalf(x0, x1, -dir, rot, wEff, hl, hl, z, speed)) yield row;
      }

      // 5. Outward hl-ramped return transition half-circle (hl -> 0, constant width = wEff, NO nudge)
      const xOutTrans0 = sK * K * wEff;
      const xOutTrans1 = -sK * RoutEdge;
      if (e.fillHalf(xOutTrans0, xOutTrans1, -dir, rot, wEff, hl, 0, z, speed)) yield row;

      // Next layer's outer bead continues in the mirrored direction
      dir = -dir;
    }
  }
}

/**
 * Annulus — flat or conical annular cap printed as Brickwork concentric rings (v118):
 *   - N rings per layer spanning [rIn, Rk], ring 0 outer edge = Rk (exact OD), ring N-1 inner edge = rIn (exact ID)
 *   - Odd rings first: 0, 2, 4, ... then innermost odd ... 3, 1, so both boundaries are printed unconstrained
 *   - Each ring starts at the nozzle's current angle (radial jog of ~1-2 bead widths, no long travel),
 *     with Brickwork overlap ramp-in, overlap ramp-down and zero-flow wipe
 *   - First ring of layers k > 0 ramps zPrev -> z together with hl 0 -> hl over the lead-in overlap
 *   - Constant direction (+1) throughout; no mid-layer reversals
 */
export class Annulus extends Block {
  constructor(opts = {}, fields = {}) {
    super("annulus", fields);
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
    this.wMin = Number(opts.wMin) > 0 ? Number(opts.wMin) : 0.5;
    this.overlap = Number(opts.overlap) >= 0 ? Number(opts.overlap) : 6.0;
    this.wipe = Number(opts.wipe) >= 0 ? Number(opts.wipe) : 4.0;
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

  /** v117: replay arcs() to get the final pose (each ring starts at the nozzle position). */
  endPose() {
    const cur = this.startPose();
    for (const row of this.arcs()) {
      const s = row[0], da = row[1] || 0, ex = row[2];
      const h = 0.5 * da;
      const ch = Math.abs(h) < 1e-12 ? s : (s * Math.sin(h)) / h;
      cur[0] += ch * Math.cos(cur[2] + h);
      cur[1] += ch * Math.sin(cur[2] + h);
      cur[2] += da;
      if (ex && ex.z != null) cur[3] = ex.z;
      else if (ex && ex.dz) cur[3] += ex.dz;
    }
    return cur;
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const hl = this.hl;
    const extra = { width: this.w, dw: 0, hl, dhl: 0, dz: 0, z: this.z0 + hl, speed: this.speed };
    const row = [0, 0, extra];
    const cur = this.startPose();
    const e = new DiskEmitter(cur, extra, row);
    const dir = 1;

    for (let k = 0; k < this.layers; k++) {
      const z = this.z0 + (k + 1) * hl;
      const zPrev = k > 0 ? this.z0 + k * hl : null;
      const Rk = layerRadius(this.R, this.rTop, this.chamferBottom, this.chamferTop, k, this.layers, hl);
      const { N, wEff } = annulusLayerLayout(Rk, this.rIn, this.w, k % 2 === 1, this.wMin);
      const order = annulusRingOrder(N);

      const aLayer = Math.max(0, Math.PI * (Rk * Rk - this.rIn * this.rIn));
      const pLat = TAU * (Rk + this.rIn);
      const lLayer = aLayer / Math.max(1e-6, wEff);
      const vExtr = aLayer * hl;
      const speed = computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, this.cooling, this.speed, z);

      for (let j = 0; j < order.length; j++) {
        const i = order[j];
        const ri = (Rk - 0.5 * wEff) - i * wEff;
        // Start each ring at the current nozzle angle (layer 0 ring 0 at angle 0)
        const a0 = (k === 0 && j === 0) ? 0 : Math.atan2(cur[1], cur[0]);
        // Rising inter-layer ramp only on the first ring of layers k > 0
        if (e.beginCircle(ri, a0, dir, hl, z, this.overlap, this.wipe, j === 0 ? zPrev : null)) {
          while (e.nextTravel()) yield row;
          while (e.nextPart()) {
            const nSeg = e.nSeg, ds = e.ds, da = e.da;
            const hlStart = e.hlStart, stepDhl = e.stepDhl, zA = e.zA, stepDz = e.stepDz;
            for (let q = 0; q < nSeg; q++) {
              extra.width = wEff;
              extra.dw = 0;
              extra.hl = hlStart + (q + 0.5) * stepDhl;
              extra.dhl = stepDhl;
              extra.dz = stepDz;
              extra.z = zA + (q + 1) * stepDz;
              extra.speed = speed;
              row[0] = ds;
              row[1] = da;
              row[2] = extra;
              yield row;
            }
            e.endPart();
          }
        }
      }
    }
  }
}

export function spiralDisk(opts = {}) {
  return new SpiralDisk(opts);
}

export function annulus(opts = {}) {
  return new Annulus(opts);
}
