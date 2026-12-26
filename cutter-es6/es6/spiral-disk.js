/**
 * SpiralDisk & SpiralAnnulus — flat solid disk and annular cap fill using
 * 2-center half-circle Archimedean spirals with Brickwork-style overlap + wipe
 * perimeter circles and optional surface-area cooling speed throttle.
 *
 * XS-safe: no mutable module-level state; scratch pose/row objects live inside arcs().
 */

import { Block } from "./blocks.js";
import { moveTo } from "./place.js";

const TAU = 2 * Math.PI;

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
 * Updates cur = [x, y, th, z] in place.
 */
function* emitClosedCircle(cur, Rc, a0, dir, w, hl, z, overlap, wipe, speed, extra, row) {
  if (!(Rc > 1e-4)) return;
  const Lo = TAU * Rc;
  const ov = Math.max(0, Math.min(overlap, Lo * 0.25));
  const wp = Math.max(0, Math.min(wipe, Lo * 0.25));

  const sx = Rc * Math.cos(a0);
  const sy = Rc * Math.sin(a0);
  const sth = a0 + dir * (Math.PI * 0.5);
  yield* moveTo(cur, [sx, sy, sth, z], extra, row);

  const emitSeg = function* (len, hlMid, dhl) {
    if (!(len > 1e-9)) return;
    // Split arcs > pi so chord/viewer sampling stays clean
    const nSeg = Math.max(1, Math.ceil((len / Rc) / Math.PI));
    const ds = len / nSeg;
    const da = dir * (ds / Rc);
    const stepDhl = dhl / nSeg;
    const hlStart = hlMid - 0.5 * dhl;
    for (let i = 0; i < nSeg; i++) {
      extra.width = w;
      extra.dw = 0;
      extra.hl = hlStart + (i + 0.5) * stepDhl;
      extra.dhl = stepDhl;
      extra.dz = 0;
      extra.z = z;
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
    cur[3] = z;
  };

  let distDone = 0;
  if (ov > 1e-9) {
    distDone += ov;
    yield* emitSeg(ov, 0.5 * hl, hl);
    distDone += Lo - ov;
    yield* emitSeg(Lo - ov, hl, 0);
    distDone += ov;
    yield* emitSeg(ov, 0.5 * hl, -hl);
  } else {
    distDone += Lo;
    yield* emitSeg(Lo, hl, 0);
  }
  if (wp > 1e-9) {
    distDone += wp;
    yield* emitSeg(wp, 0, 0);
  }
}

/**
 * Exact intersection angle on half-circle (center (cx, 0), radius r, in upper or lower half-plane)
 * with origin-centered circle of radius Rclip. Returns polar angle alpha in [0, pi] around (cx, 0)
 * measured in the upper half-plane (caller applies sign for lower half-plane).
 */
function clipHalfCircleAngle(cx, r, Rclip) {
  if (!(Math.abs(cx) > 1e-12) || !(r > 1e-12)) return 0;
  const xHit = (Rclip * Rclip - r * r + cx * cx) / (2 * cx);
  const cosA = Math.max(-1, Math.min(1, (xHit - cx) / r));
  return Math.acos(cosA);
}

/**
 * Compute start/end angles (around center (cx, 0)) for half-circle j of a 2-center spiral
 * with center offset e (e = w/2 for pitch 2w, e = w/4 for pitch w), clipped to [rMin, rMax].
 *
 * Outward canonical half-circle j (j >= 1) has:
 *   r_j = (2*j - 1) * e
 *   cx_j = (j % 2 === 1 ? +e : -e) * sideSign
 *   upper: true if arc lies in y >= 0, false if y <= 0
 *   t goes from 0 (inner end on x-axis, dist = (j-1)*2e) to 1 (outer end on x-axis, dist = j*2e).
 */
function halfCircleSpan(j, e, rMin, rMax, sideSign, dir, outward) {
  const r = (2 * j - 1) * e;
  const cx = (j % 2 === 1 ? e : -e) * sideSign;
  const dInner = (j - 1) * 2 * e;
  const dOuter = j * 2 * e;
  if (dOuter <= rMin + 1e-9 || dInner >= rMax - 1e-9) return null;

  // Inner endpoint on x-axis is at angle aInner (0 or pi) around (cx, 0);
  // outer endpoint is at angle aOuter = pi - aInner.
  // If cx > 0: inner end is at x = cx - r (angle pi), outer end is at x = cx + r (angle 0).
  // If cx < 0: inner end is at x = cx + r (angle 0), outer end is at x = cx - r (angle pi).
  const aInner = cx > 0 ? Math.PI : 0;
  const aOuter = cx > 0 ? 0 : Math.PI;

  // Determine signed angles on the circle so sweeping from aInner -> aOuter turns by +pi or -pi
  // For outward CCW (dir = +1):
  //   cx > 0 (aInner = pi, aOuter = 0): sweeping +pi goes pi -> 2*pi (lower half-plane, y <= 0).
  //   cx < 0 (aInner = 0, aOuter = pi): sweeping +pi goes 0 -> pi (upper half-plane, y >= 0).
  // For outward CW (dir = -1):
  //   cx > 0 (aInner = pi, aOuter = 0): sweeping -pi goes pi -> 0 (upper half-plane, y >= 0).
  //   cx < 0 (aInner = 0, aOuter = pi): sweeping -pi goes 0 -> -pi (lower half-plane, y <= 0).
  const outSweep = dir * Math.PI;
  const aStartOut = aInner;
  const aEndOut = aInner + outSweep; // exact +/- pi from aInner

  // Unsigned polar angle in [0, pi] from +x axis:
  // Clip inner (if rMin > dInner) and outer (if rMax < dOuter)
  let u0 = 0; // fraction along [aStartOut -> aEndOut], 0 = inner, 1 = outer
  let u1 = 1;
  if (rMin > dInner + 1e-9) {
    const alpha = clipHalfCircleAngle(cx, r, rMin); // in [0, pi]
    u0 = cx > 0 ? (Math.PI - alpha) / Math.PI : alpha / Math.PI;
  }
  if (rMax < dOuter - 1e-9) {
    const alpha = clipHalfCircleAngle(cx, r, rMax); // in [0, pi]
    u1 = cx > 0 ? (Math.PI - alpha) / Math.PI : alpha / Math.PI;
  }
  if (u1 <= u0 + 1e-7) return null;

  const a0 = aStartOut + u0 * outSweep;
  const a1 = aStartOut + u1 * outSweep;
  if (outward) {
    return { cx, r, a0, a1, da: a1 - a0 };
  }
  // Inward: traverse from a1 -> a0 (reverses sweep sign)
  return { cx, r, a0: a1, a1: a0, da: a0 - a1 };
}

/** Rotate a 2D point + heading by rot (0 or pi) and emit a single spiral half-circle arc. */
function* emitSpiralArc(cur, seg, rot, w, hl, z, speed, extra, row, first) {
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const lx0 = seg.cx + seg.r * Math.cos(seg.a0);
  const ly0 = seg.r * Math.sin(seg.a0);
  const x0 = lx0 * cr - ly0 * sr;
  const y0 = lx0 * sr + ly0 * cr;
  const sgn = seg.da >= 0 ? 1 : -1;
  const th0 = seg.a0 + sgn * (Math.PI * 0.5) + rot;

  if (first) {
    yield* moveTo(cur, [x0, y0, th0, z], extra, row);
  }
  const len = Math.abs(seg.da) * seg.r;
  if (len > 1e-9) {
    extra.width = w;
    extra.dw = 0;
    extra.hl = hl;
    extra.dhl = 0;
    extra.dz = 0;
    extra.z = z;
    extra.speed = speed;
    row[0] = len;
    row[1] = seg.da;
    row[2] = extra;
    yield row;
  }
  const lx1 = seg.cx + seg.r * Math.cos(seg.a1);
  const ly1 = seg.r * Math.sin(seg.a1);
  cur[0] = lx1 * cr - ly1 * sr;
  cur[1] = lx1 * sr + ly1 * cr;
  cur[2] = seg.a1 + sgn * (Math.PI * 0.5) + rot;
  cur[3] = z;
}

function layerRadius(R, chamferBottom, k, hl) {
  if (!(chamferBottom > 0)) return R;
  const zMid = (k + 0.5) * hl;
  const inset = Math.max(0, chamferBottom - zMid);
  return Math.max(1e-3, R - inset);
}

/**
 * SpiralDisk — solid flat circular disk printed with:
 *   1. Outer perimeter circle (with Brickwork overlap + wipe)
 *   2. Inward 2-center half-circle Archimedean spiral (pitch = 2*w) ending exactly at (0, 0)
 *      with innermost half-circle radius = w/2
 *   3. Smooth S-turn through (0, 0) into outward mirrored spiral filling every gap
 *   4. Next layer mirrored in the opposite direction
 */
export class SpiralDisk extends Block {
  constructor(opts = {}, fields = {}) {
    super("spiralDisk", fields);
    this.R = Number(opts.R) > 0 ? Number(opts.R) : 15;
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
    this.speed = opts.speed;
    this.cooling = opts.cooling || false;
  }

  startPose() {
    const r0 = Math.max(0.5 * this.w, layerRadius(this.R, this.chamferBottom, 0, this.hl) - 0.5 * this.w);
    return [r0, 0, Math.PI * 0.5, this.z0 + this.hl];
  }

  endPose() {
    const k = this.layers - 1;
    const z = this.z0 + (k + 1) * this.hl;
    const Rk = layerRadius(this.R, this.chamferBottom, k, this.hl);
    const Rperim = Rk - 0.5 * this.w;
    const Rfill = Rperim - this.w;
    const dir = k % 2 === 0 ? 1 : -1;
    if (Rfill > 1e-4) {
      const jMax = Math.ceil(Rfill / this.w);
      const seg = halfCircleSpan(jMax, 0.5 * this.w, 0, Rfill, 1, dir, true);
      if (seg) {
        const sgn = seg.da >= 0 ? 1 : -1;
        return [
          seg.cx + seg.r * Math.cos(seg.a1),
          seg.r * Math.sin(seg.a1),
          seg.a1 + sgn * (Math.PI * 0.5),
          z,
        ];
      }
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
    const w = this.w;
    const hl = this.hl;
    const e = 0.5 * w; // radial pitch = 2*w
    const extra = { width: w, dw: 0, hl, dhl: 0, dz: 0, z: this.z0 + hl, speed: this.speed };
    const row = [0, 0, extra];
    const cur = this.startPose();

    for (let k = 0; k < this.layers; k++) {
      const z = this.z0 + (k + 1) * hl;
      const Rk = layerRadius(this.R, this.chamferBottom, k, hl);
      const Rperim = Rk - 0.5 * w;
      const Rfill = Rperim - w;
      const dir = k % 2 === 0 ? 1 : -1;

      const aLayer = Math.PI * Rk * Rk;
      const pLat = TAU * Rk;
      const lLayer = aLayer / Math.max(1e-6, w);
      const vExtr = aLayer * hl;
      const speed = computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, this.cooling, this.speed);

      // 1. Outer perimeter circle
      yield* emitClosedCircle(cur, Rperim, 0, dir, w, hl, z, this.overlap, this.wipe, speed, extra, row);

      if (!(Rfill > 1e-4)) continue;
      const jMax = Math.ceil(Rfill / w);

      // 2. Inward 2w-pitch spiral: sideSign = -1, outward=false (turns -dir), arrives at (0, 0)
      let first = true;
      for (let j = jMax; j >= 1; j--) {
        const seg = halfCircleSpan(j, e, 0, Rfill, -1, dir, false);
        if (!seg) continue;
        yield* emitSpiralArc(cur, seg, 0, w, hl, z, speed, extra, row, first);
        first = false;
      }

      // 3. Outward mirrored 2w-pitch spiral: sideSign = +1, outward=true (turns +dir),
      //    starts immediately at (0, 0) with exact continuous tangent (smooth S-turn)
      for (let j = 1; j <= jMax; j++) {
        const seg = halfCircleSpan(j, e, 0, Rfill, 1, dir, true);
        if (!seg) continue;
        yield* emitSpiralArc(cur, seg, 0, w, hl, z, speed, extra, row, first);
        first = false;
      }
    }
  }
}

/**
 * SpiralAnnulus — flat annular cap printed with:
 *   - Outer & inner perimeter circles (with Brickwork overlap + wipe)
 *   - Continuous 2-center half-circle Archimedean spiral (pitch = w)
 *   - Even layers (rot 0): outer perimeter -> spiral outside-to-inside -> inner perimeter
 *   - Odd layers (rot 180 deg): inner perimeter -> spiral inside-to-outside -> outer perimeter
 *     (eliminates cross-annulus travel and centers each bead on the seam of the layer below)
 */
export class SpiralAnnulus extends Block {
  constructor(opts = {}, fields = {}) {
    super("spiralAnnulus", fields);
    this.R = Number(opts.R) > 0 ? Number(opts.R) : 15;
    this.rIn = Number(opts.rIn) >= 0 ? Math.min(Number(opts.rIn), this.R - 0.5) : 6;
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
    this.speed = opts.speed;
    this.cooling = opts.cooling || false;
  }

  startPose() {
    const r0 = Math.max(this.rIn + 0.5 * this.w, layerRadius(this.R, this.chamferBottom, 0, this.hl) - 0.5 * this.w);
    return [r0, 0, Math.PI * 0.5, this.z0 + this.hl];
  }

  endPose() {
    const k = this.layers - 1;
    const z = this.z0 + (k + 1) * this.hl;
    const Rk = layerRadius(this.R, this.chamferBottom, k, this.hl);
    const even = k % 2 === 0;
    const Rc = even ? (this.rIn + 0.5 * this.w) : (Rk - 0.5 * this.w);
    const a0 = even ? 0 : Math.PI;
    const Lo = TAU * Math.max(1e-4, Rc);
    const ov = Math.max(0, Math.min(this.overlap, Lo * 0.25));
    const wp = Math.max(0, Math.min(this.wipe, Lo * 0.25));
    const aEnd = a0 + (Lo + ov + wp) / Math.max(1e-4, Rc);
    return [Rc * Math.cos(aEnd), Rc * Math.sin(aEnd), aEnd + Math.PI * 0.5, z];
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const w = this.w;
    const hl = this.hl;
    const e = 0.25 * w; // radial pitch = w (2*e = w/2 per half-circle)
    const extra = { width: w, dw: 0, hl, dhl: 0, dz: 0, z: this.z0 + hl, speed: this.speed };
    const row = [0, 0, extra];
    const cur = this.startPose();

    for (let k = 0; k < this.layers; k++) {
      const z = this.z0 + (k + 1) * hl;
      const Rk = layerRadius(this.R, this.chamferBottom, k, hl);
      const Rout = Rk - 0.5 * w;
      const Rin = this.rIn + 0.5 * w;
      const RfillOut = Rout - w;
      const RfillIn = Rin + w;
      const even = k % 2 === 0;
      const rot = even ? 0 : Math.PI;

      const aLayer = Math.max(0, Math.PI * (Rk * Rk - this.rIn * this.rIn));
      const pLat = TAU * (Rk + this.rIn);
      const lLayer = aLayer / Math.max(1e-6, w);
      const vExtr = aLayer * hl;
      const speed = computeCoolingSpeed(vExtr, lLayer, pLat, aLayer, hl, this.cooling, this.speed);

      const jMin = Math.max(1, Math.floor(RfillIn / (2 * e)) + 1);
      const jMax = Math.ceil(RfillOut / (2 * e));

      if (even) {
        // Outer perimeter -> spiral outside-to-inside (CCW) -> inner perimeter
        yield* emitClosedCircle(cur, Rout, 0, 1, w, hl, z, this.overlap, this.wipe, speed, extra, row);
        if (RfillOut > RfillIn + 1e-4) {
          let first = true;
          for (let j = jMax; j >= jMin; j--) {
            // outward CW (-1) reversed => inward CCW (+1)
            const seg = halfCircleSpan(j, e, RfillIn, RfillOut, 1, -1, false);
            if (!seg) continue;
            yield* emitSpiralArc(cur, seg, rot, w, hl, z, speed, extra, row, first);
            first = false;
          }
        }
        yield* emitClosedCircle(cur, Rin, 0, 1, w, hl, z, this.overlap, this.wipe, speed, extra, row);
      } else {
        // Rotated 180 deg: inner perimeter -> spiral inside-to-outside (CCW) -> outer perimeter
        yield* emitClosedCircle(cur, Rin, Math.PI, 1, w, hl, z, this.overlap, this.wipe, speed, extra, row);
        if (RfillOut > RfillIn + 1e-4) {
          let first = true;
          for (let j = jMin; j <= jMax; j++) {
            const seg = halfCircleSpan(j, e, RfillIn, RfillOut, 1, 1, true);
            if (!seg) continue;
            yield* emitSpiralArc(cur, seg, rot, w, hl, z, speed, extra, row, first);
            first = false;
          }
        }
        yield* emitClosedCircle(cur, Rout, Math.PI, 1, w, hl, z, this.overlap, this.wipe, speed, extra, row);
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
