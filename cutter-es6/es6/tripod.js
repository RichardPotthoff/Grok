/**
 * Hingebot parametric Tripod design (ported from hingebot.ipynb CELL 9, 20, 23).
 *
 * Uses SpokeMesh with stretched arc-chain outlines (PathWeight via ostretch/istretch),
 * helical spoke phase rotation (1 spoke pitch over H), top/bottom 45° outer chamfers
 * (w_chamfer), R2 hole countersinks + M8 ISO internal threads + tolerance/ew_factor
 * calibrators, thicker R1 hub wall (2 * ew_hub), and R1 center-hole chamfer/tolerance
 * calibrator.
 *
 * Moddable XS / ESP32-safe: zero mutable module-level state, frozen defaults,
 * fixed-field classes, streaming generators, radians internally.
 */

import { Arc, Block, Repeat, Seq } from "./blocks.js";
import { SpokeMesh } from "./spoke-mesh.js";
import { PathWeight, fromStretch } from "./path-weight.js";
import { stepPose } from "./gcode.js";
import { cooledArcs, layerCooling } from "./layer-cooling.js";

const TAU = 2 * Math.PI;
const SQRT3 = Math.sqrt(3);
const TAN60 = SQRT3;
const SIN60 = SQRT3 * 0.5;

/** Default Tripod parameters from hingebot.ipynb CELL 23 (tripod_parameters). */
export const TRIPOD_DEFAULTS = Object.freeze({
  // Mesh parameters
  R_rim: 35.0,
  R_hub: 31.0,
  n_spokes: 63,
  n_strands: 5,
  phi_rim: 0.160,
  r_fillet_rim: 0.060,
  phi_hub: 0.160,
  r_fillet_hub: 0.060,
  ew_rim: 1.0,
  ew_fillet_rim: 0.8,
  ew_spokes: 0.7,
  ew_fillet_hub: 0.5,
  ew_hub: 0.5,
  // Tripod shape
  L: 35.0,
  R1: 11.0,
  R2: 4.0,
  R3: 8.0,
  R4: 8.0,
  R5: 26.0,
  // Variable spoke spacing stretch factors
  sL: 1.0,
  sR1: 1.5,
  sR2: 0.45,
  sR3: 1.0,
  sR4: 0.7,
  sR5: 0.8,
  // Height, chamfers, tolerances, threads
  H: 8.0,
  hl: 0.2,
  hl_start: 0.05,
  w_chamfer: 1.0,
  w_chamfer1: 6.5,
  w_chamfer1_bottom: 0.3,
  R1_tolerance: 0.2,
  R2_tolerance: 0.40,
  R2_thread_pitch: 1.25,
  ew_factor: 0.5,
  // Helical spoke phase rotation: +1/n_spokes turn over H (CELL 23 rotor)
  helical: true,
  // Arc subdivision inside calibrator zones (mm)
  tol: 0.02,
  maxSeg: 0.5,
});

function wrapPi(a) {
  let d = a % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d <= -Math.PI) d += TAU;
  return d;
}

/** Law of cosines: angle (rad) opposite side c in triangle (c, a, b). */
function sss(c, a, b) {
  const cosg = (a * a + b * b - c * c) / (2 * a * b);
  return Math.acos(Math.max(-1, Math.min(1, cosg)));
}

/**
 * ISO 68-1 metric thread radial offset profile (port of hingebot.ipynb CELL 9 ISO_thread).
 * Returns a function (z, phi = 0) => radial offset in mm, where phi is normalized angle in [0, 1).
 *
 * @param {number} pitch     thread pitch in mm (e.g. 1.25 for M8)
 * @param {boolean} external false for internal (nut) thread, true for external (bolt) thread
 * @returns {(z: number, phi?: number) => number}
 */
export function isoThread(pitch, external = false) {
  const P = Number(pitch);
  const pitch2 = P * 0.5;
  const H = pitch2 * TAN60;
  const flankStart = pitch2 / 8;
  const rMaj = flankStart / SIN60;
  const rMaj2 = rMaj * rMaj;
  const cMaj = -flankStart / TAN60;
  const rMin = 2 * rMaj;
  const rMin2 = rMin * rMin;
  const cMin = -0.625 * H + (pitch2 * 0.25) / TAN60;
  const flankEnd = 0.75 * pitch2;

  if (external) {
    return function isoThreadExternal(z, phi = 0) {
      let m = (z - phi * P + pitch2) % P;
      if (m < 0) m += P;
      const dz = Math.abs(m - pitch2);
      if (dz < flankStart) return 0.0;
      if (dz <= flankEnd) return -TAN60 * (dz - flankStart);
      const q = pitch2 - dz;
      return cMin - Math.sqrt(Math.max(0, rMin2 - q * q));
    };
  }
  return function isoThreadInternal(z, phi = 0) {
    let m = (z - phi * P + pitch2) % P;
    if (m < 0) m += P;
    const dz = Math.abs(m - pitch2);
    if (dz < flankStart) return cMaj + Math.sqrt(Math.max(0, rMaj2 - dz * dz));
    if (dz <= flankEnd) return -TAN60 * (dz - flankStart);
    return -0.625 * H;
  };
}

/**
 * Radial mesh calibrator (port of hingebot.ipynb CELL 20 calibrator).
 * Smoothly shifts points radially around (cx, cy) near rRef by dr, ramping linearly
 * to zero at [rMin, rMax] with bounded mesh compression.
 * Zero-alloc: apply(pt) mutates [x, y, z, ew] in-place.
 */
export class Calibrator {
  constructor(opts = {}) {
    this.cx = Number(opts.cx) || 0;
    this.cy = Number(opts.cy) || 0;
    this.rRef = Number(opts.rRef ?? opts.r_ref) || 0;
    this.drOffset = Number(opts.drOffset ?? opts.dr_offset) || 0;
    this.fOffset = typeof (opts.fOffset ?? opts.f_offset) === "function" ? (opts.fOffset ?? opts.f_offset) : null;
    this.drRigid = Number(opts.drRigid ?? opts.dr_rigid) || 0;
    const mc = Number(opts.meshCompression ?? opts.mesh_compression);
    this.meshCompression = mc > 1 ? mc : 2.0;
    const ewf = opts.ewFactor ?? opts.ew_factor;
    this.ewFactor = ewf != null ? Number(ewf) : null;
    this.rRigidMax = this.rRef + this.drRigid;
    this.rRigidMin = this.rRef - this.drRigid;
    this.compScale = 0.5 + 1.0 / (this.meshCompression - 1.0);
    // Conservative outer radius bound for fast arc-level culling
    const maxDr = Number(opts.maxAbsDr) || 0;
    this.maxInfluenceR = this.rRigidMax + maxDr * (0.5 + this.compScale) + 0.5;
    // M12: optional fast-rejection metadata, set only for Tripod's own known offset functions.
    this._fastFn = null;
    this._angleFree = false;
    this._offsetBound = Infinity;
    // N3: squared-radius rejection bound, valid for 0 <= z <= _zMax only.
    this._rejectR2 = Infinity;
    this._zMax = -Infinity;
    this._maxShift = Infinity;
  }

  /** Mutates pt = [x, y, z, ew] in-place. Returns true if shifted. */
  apply(pt) {
    let dr = this.drOffset;
    if (this.ewFactor !== null) dr += pt[3] * this.ewFactor;
    const dx = pt[0] - this.cx;
    const dy = pt[1] - this.cy;
    const fOffset = this.fOffset;
    // N3: static rejection for far points (no offset-function call); set by Tripod
    // from a proven bound on |dr| for 0 <= z <= _zMax, with a wider margin than below.
    if (pt[2] >= 0 && pt[2] <= this._zMax && dx * dx + dy * dy > this._rejectR2) return false;
    let rMax, rMin;
    let evaluated = false;
    if (this._fastFn !== null && this._fastFn === fOffset) {
      // M12: reject points outside the influence zone using squared distance,
      // before Math.hypot and Math.atan2. Margins keep borderline points on the exact path.
      const rr = dx * dx + dy * dy;
      if (this._angleFree) {
        dr += fOffset(pt[2], 0, this.rRef);
        evaluated = true;
        const adr = Math.abs(dr);
        rMax = this.rRigidMax + dr * 0.5 + adr * this.compScale;
        rMin = this.rRigidMin + dr * 0.5 - adr * this.compScale;
        if (rMax >= 0 && rr > rMax * rMax * 1.000000000001 + 1e-12) return false;
        if (rMin > 0 && rr > 1e-20 && rr < rMin * rMin * 0.999999999999 - 1e-12) return false;
      } else {
        const bound = Math.abs(dr) + this._offsetBound;
        const hi = this.rRigidMax + bound * (0.5 + this.compScale);
        if (hi >= 0 && rr > hi * hi * 1.000000000001 + 1e-12) return false;
      }
    }
    const r = Math.hypot(dx, dy);
    if (!(r > 1e-12)) return false;

    if (fOffset === null) {
      const adr = Math.abs(dr);
      rMax = this.rRigidMax + dr * 0.5 + adr * this.compScale;
      rMin = this.rRigidMin + dr * 0.5 - adr * this.compScale;
      if (r > rMax || r < rMin) return false;
    }

    const ux = dx / r;
    const uy = dy / r;
    if (fOffset !== null) {
      if (!evaluated) {
        let phi = Math.atan2(uy, ux) / TAU;
        if (phi < 0) phi += 1;
        dr += fOffset(pt[2], phi, this.rRef);
        const adr = Math.abs(dr);
        rMax = this.rRigidMax + dr * 0.5 + adr * this.compScale;
        rMin = this.rRigidMin + dr * 0.5 - adr * this.compScale;
      }
      if (r > rMax || r < rMin) return false;
    }

    if (r > this.rRigidMin && r < this.rRigidMax) {
      pt[0] += dr * ux;
      pt[1] += dr * uy;
      return true;
    }
    if (r > this.rRef) {
      const denom = rMax - this.rRigidMax;
      if (denom !== 0) {
        const x = (rMax - r) / denom;
        const rNew = rMax - x * (rMax - (dr + this.rRigidMax));
        pt[0] = this.cx + rNew * ux;
        pt[1] = this.cy + rNew * uy;
      }
      return true;
    } else {
      const denom = this.rRigidMin - rMin;
      if (denom !== 0) {
        const x = (r - rMin) / denom;
        const rNew = rMin + x * ((dr + this.rRigidMin) - rMin);
        pt[0] = this.cx + rNew * ux;
        pt[1] = this.cy + rNew * uy;
      }
      return true;
    }
  }
}

export function calibrator(opts) {
  return new Calibrator(opts);
}

/**
 * Build the Tripod outer/inner arc-chain outlines, stretch arrays, start poses,
 * and R2 hole centers from parameters (exact match to hingebot.ipynb CELL 23).
 */
export function tripodOutlines(opts = {}) {
  const L = Number(opts.L ?? TRIPOD_DEFAULTS.L);
  const R1 = Number(opts.R1 ?? TRIPOD_DEFAULTS.R1);
  const R2 = Number(opts.R2 ?? TRIPOD_DEFAULTS.R2);
  const R3 = Number(opts.R3 ?? TRIPOD_DEFAULTS.R3);
  const R4 = Number(opts.R4 ?? TRIPOD_DEFAULTS.R4);
  const R5 = Number(opts.R5 ?? TRIPOD_DEFAULTS.R5);
  const sL = Number(opts.sL ?? TRIPOD_DEFAULTS.sL);
  const sR1 = Number(opts.sR1 ?? TRIPOD_DEFAULTS.sR1);
  const sR2 = Number(opts.sR2 ?? TRIPOD_DEFAULTS.sR2);
  const sR3 = Number(opts.sR3 ?? TRIPOD_DEFAULTS.sR3);
  const sR4 = Number(opts.sR4 ?? TRIPOD_DEFAULTS.sR4);
  const sR5 = Number(opts.sR5 ?? TRIPOD_DEFAULTS.sR5);

  const phi3 = Math.PI - sss(R5 + R4, L, R3 + R4);
  const phi4 = sss(L, R5 + R4, R3 + R4);
  const phi5 = Math.PI / 3 - sss(R3 + R4, L, R5 + R4);

  // Outer outline: 3x mirrored [(R3*phi3, phi3), (R4*phi4, -phi4), (R5*phi5, phi5)] = 18 arcs
  const oHalf = [
    new Arc(R3 * phi3, phi3),
    new Arc(R4 * phi4, -phi4),
    new Arc(R5 * phi5, phi5),
  ];
  const oline = new Repeat(new Seq(mirrorOutline(oHalf)), 3);

  // Inner outline: 3x mirrored [(R2*pi, pi), (0, -pi/2), (L-R2-R1, 0), (0, -pi/2), (R1*pi/3, pi/3)] = 30 arcs
  const straight = L - R2 - R1;
  const iHalf = [
    new Arc(R2 * Math.PI, Math.PI),
    new Arc(0, -Math.PI / 2),
    new Arc(straight, 0),
    new Arc(0, -Math.PI / 2),
    new Arc(R1 * (Math.PI / 3), Math.PI / 3),
  ];
  const iline = new Repeat(new Seq(mirrorOutline(iHalf)), 3);

  const ostretch = [];
  const istretch = [];
  for (let k = 0; k < 3; k++) {
    ostretch.push(sR3, sR4, sR5, sR5, sR4, sR3);
    istretch.push(sR2, 1, sL, 1, sR1, sR1, 1, sL, 1, sR2);
  }

  const ostart = [L + R3, 0, Math.PI / 2, 0];
  const istart = [L + R2, 0, Math.PI / 2, 0];
  const r2Centers = [
    [L, 0],
    [-L * 0.5, L * SIN60],
    [-L * 0.5, -L * SIN60],
  ];

  const pwO = fromStretch(oline, ostretch);
  const pwI = fromStretch(iline, istretch);

  return {
    oline,
    iline,
    ostretch,
    istretch,
    ostart,
    istart,
    r2Centers,
    phi3,
    phi4,
    phi5,
    Lo: pwO.length,
    Li: pwI.length,
    Wo: pwO.totalWeight,
    Wi: pwI.totalWeight,
    pwO,
    pwI,
  };
}

/** Inward outer chamfer offset at height z (mm). */
function outerChamferAt(z, H, wChamfer) {
  if (!(wChamfer > 0)) return 0;
  const bot = wChamfer - z;
  const top = wChamfer - (H - z);
  return bot > 0 ? (bot > top ? bot : top) : (top > 0 ? top : 0);
}

/**
 * Internal SpokeMesh subclass that applies the top/bottom inward outer chamfer
 * directly on outer spoke poses and outer outline windows with zero pose drift.
 */
class ChamferedSpokeMesh extends SpokeMesh {
  constructor(opts, wChamfer, hlStart) {
    super(opts);
    this.wChamfer = wChamfer;
    this.hlStart = hlStart;
    this._poseBuf = [0, 0, 0, 0];
    this._stepBuf = [0, 0, 0];
    this._turnExtra = { width: 0, dz: 0 };
    this._turnRes = [0, 0, this._turnExtra];
  }

  _poseAt(w, start, s, z, out, ctx) {
    super._poseAt(w, start, s, z, out, ctx);
    if (w.outline === this.oline && this.wChamfer > 0) {
      const zEff = Math.min(this.H, z + this.hlStart);
      const d = outerChamferAt(zEff, this.H, this.wChamfer);
      if (d > 0) {
        out[0] -= d * Math.sin(out[2]);
        out[1] += d * Math.cos(out[2]);
      }
    }
  }

  *_outline(w, a, b, zOf, L, width, extra, result, ctx, z0, bead) {
    if (w.outline !== this.oline || !(this.wChamfer > 0) || !(b > a)) {
      return yield* super._outline(w, a, b, zOf, L, width, extra, result, ctx, z0, bead);
    }
    const zStart = bead(zOf(a, L)).z;
    const zEnd = bead(zOf(b, L)).z;
    const dStart = outerChamferAt(Math.min(this.H, zStart + this.hlStart), this.H, this.wChamfer);
    const dEnd = outerChamferAt(Math.min(this.H, zEnd + this.hlStart), this.H, this.wChamfer);
    if (dStart === 0 && dEnd === 0) {
      return yield* super._outline(w, a, b, zOf, L, width, extra, result, ctx, z0, bead);
    }

    // Track exact unchamfered pose at 'a' (super._poseAt advances walker monotonically)
    const pBuf = this._poseBuf;
    super._poseAt(w, this.ostart, a, zStart, pBuf, ctx);
    const step = this._stepBuf;
    step[0] = pBuf[0];
    step[1] = pBuf[1];
    step[2] = pBuf[2];

    let cx = step[0] - dStart * Math.sin(step[2]);
    let cy = step[1] + dStart * Math.cos(step[2]);
    let cth = step[2];
    let z = z0;
    let s = a;

    const sl = w.slice;
    sl.from = a;
    sl.to = b;
    const turnRes = this._turnRes;

    for (const arc of sl.arcs(ctx)) {
      const len = arc[0];
      const da = arc[1];
      if (Math.abs(len) < 1e-12 && Math.abs(da) < 1e-12) continue;
      const k = Math.max(1, Math.ceil(Math.abs(len) / 0.5), Math.ceil(Math.abs(da) / 0.15));
      const ds = len / k;
      const dda = da / k;
      for (let j = 0; j < k; j++) {
        const s0 = s;
        s += ds;
        stepPose(step, ds, dda);
        const b0 = bead(zOf(s0, L));
        const b1 = bead(zOf(s, L));
        const zEff = Math.min(this.H, b1.z + this.hlStart);
        const d1 = outerChamferAt(zEff, this.H, this.wChamfer);
        const tx = step[0] - d1 * Math.sin(step[2]);
        const ty = step[1] + d1 * Math.cos(step[2]);
        const dx = tx - cx;
        const dy = ty - cy;
        const segLen = Math.hypot(dx, dy);
        if (segLen > 1e-12) {
          const segH = Math.atan2(dy, dx);
          const dth = wrapPi(segH - cth);
          if (Math.abs(dth) > 1e-12) {
            turnRes[1] = dth;
            yield turnRes;
            cth = segH;
          }
          extra.width = width;
          extra.dw = 0;
          extra.hl = (b0.hl + b1.hl) * 0.5;
          extra.dhl = b1.hl - b0.hl;
          extra.dz = b1.z - z;
          result[0] = segLen;
          result[1] = 0;
          result[2] = extra;
          yield result;
          cx = tx;
          cy = ty;
          z = b1.z;
        } else if (Math.abs(b1.z - z) > 1e-12) {
          z = b1.z;
        }
      }
    }

    // Align output heading back to exact unchamfered outline tangent so next spoke starts cleanly
    const finalTurn = wrapPi(step[2] - cth);
    if (Math.abs(finalTurn) > 1e-12) {
      turnRes[1] = finalTurn;
      yield turnRes;
    }
    return z;
  }
}

/**
 * Parametric Hingebot Tripod block.
 * Streams arcs compatible with gcodeLines, gcodeStats, Block.bound, placeat, and 2D/3D previews.
 */
export class Tripod extends Block {
  constructor(opts = {}, fields = {}) {
    super("tripod", fields);
    const p = Object.assign({}, TRIPOD_DEFAULTS, opts);
    for (const key of Object.keys(TRIPOD_DEFAULTS)) {
      if (key === "helical") break;
      this[key] = Number(p[key]);
    }
    this.helical = p.helical !== false;
    this.tol = Number(p.tol) > 0 ? Number(p.tol) : 0.02;
    this.maxSeg = Number(p.maxSeg) > 0 ? Number(p.maxSeg) : 0.5;
    this.cooling = opts.cooling || false;

    // Build outlines & PathWeights once on the instance
    this.n_spokes = Math.max(3, Math.round(this.n_spokes));
    this.n_strands = Math.max(1, Math.round(this.n_strands));
    const g = tripodOutlines(this);
    this.geom = g;

    // Fillet radii derived from hingebot raw annulus (or caller override)
    const phiSpoke2 = (Math.PI * this.n_strands) / this.n_spokes;
    this.rfo = opts.rfo != null ? Number(opts.rfo) : this.r_fillet_rim * phiSpoke2 * this.R_rim;
    this.rfi = opts.rfi != null ? Number(opts.rfi) : this.r_fillet_hub * phiSpoke2 * this.R_hub;
    this.gfo = opts.gfo != null ? Number(opts.gfo) : 0.5;
    this.gfi = opts.gfi != null ? Number(opts.gfi) : 0.5;

    // Helical spoke phase rotation: +1/n_spokes turn over H (CELL 23 rotor)
    if (opts.sa != null) {
      this.sa = Number(opts.sa);
    } else if (this.helical && this.H > 0) {
      this.sa = Math.atan(g.Lo / (this.n_spokes * this.H));
    } else {
      this.sa = 0;
    }

    // Build calibrators in exact CELL 23 order:
    // 4. 3x R2 hole countersinks
    // 5. 3x R2 M8 ISO threads + R2_tolerance + ew_factor
    // 7. 1x R1 center hole chamfer + R1_tolerance + 1.0 * ew_hub
    const H = this.H;
    const wChamfer = this.w_chamfer;
    const r2CsFn = wChamfer > 0 ? (z) => outerChamferAt(z, H, wChamfer) : null;
    const r2ThreadFn = this.R2_thread_pitch > 0 ? isoThread(this.R2_thread_pitch, false) : null;
    const r2ThreadMaxDr = Math.abs(this.R2_tolerance) + Math.abs(this.ew_factor * this.ew_rim) + (this.R2_thread_pitch > 0 ? this.R2_thread_pitch : 0);

    const r1Tol = this.R1_tolerance;
    const wC1Bot = this.w_chamfer1_bottom;
    const wC1Top = this.w_chamfer1;
    const r1Fn = (z) => {
      const a = r1Tol;
      const b = wC1Bot - z;
      const c = wC1Top - (H - z);
      return a >= b ? (a >= c ? a : c) : (b >= c ? b : c);
    };
    const pitchAbs = Math.abs(this.R2_thread_pitch);
    const threadBound = pitchAbs * Math.max(
      1 / (16 * Math.abs(SIN60)) + 1 / (16 * Math.abs(TAN60)),
      Math.abs(TAN60) * 3 / 8,
      Math.abs(TAN60) * 0.625 / 2,
    ) + 1e-9;
    const r1MaxDr = Math.abs(this.ew_hub) + Math.max(Math.abs(r1Tol), Math.abs(wC1Bot), Math.abs(wC1Top));

    this._r2Calibrators = [];
    for (let i = 0; i < 3; i++) {
      const cx = g.r2Centers[i][0];
      const cy = g.r2Centers[i][1];
      if (r2CsFn) {
        const c = new Calibrator({
          cx, cy, rRef: this.R2, fOffset: r2CsFn, maxAbsDr: wChamfer,
        });
        c._fastFn = r2CsFn;
        c._angleFree = true;
        c._offsetBound = threadBound;
        this._r2Calibrators.push(c);
        }
      const c = new Calibrator({
        cx, cy, rRef: this.R2,
        drOffset: this.R2_tolerance,
        fOffset: r2ThreadFn,
        ewFactor: this.ew_factor,
        maxAbsDr: r2ThreadMaxDr,
      });
      if (r2ThreadFn !== null) {
        c._fastFn = r2ThreadFn;
        c._angleFree = false;
        c._offsetBound = threadBound;
      }
      this._r2Calibrators.push(c);
    }
    this._r1Calibrator = new Calibrator({
      cx: 0, cy: 0, rRef: this.R1,
      drOffset: this.ew_hub,
      fOffset: r1Fn,
      maxAbsDr: r1MaxDr,
    });
    this._r1Calibrator._fastFn = r1Fn;
    this._r1Calibrator._angleFree = true;
    // N3: for 0 <= z <= H, outerChamferAt is in [0, wChamfer] and |ew_hub + r1Fn(z)| <= r1MaxDr,
    // so rMax <= rRigidMax + maxDr * (0.5 + compScale). Points beyond that return false either way.
    const setReject = (c, maxDr) => {
      const b = c.rRigidMax + Math.abs(maxDr) * (0.5 + c.compScale);
      if (!(b >= 0) || !Number.isFinite(b) || !(H >= 0)) return;
      c._rejectR2 = b * b * (1 + 1e-9) + 1e-9;
      c._zMax = H;
      c._maxShift = Math.abs(maxDr);
    };
    for (let i = 0; i < this._r2Calibrators.length; i++) {
      const c = this._r2Calibrators[i];
      if (c._angleFree && c.drOffset === 0 && c.ewFactor === null) setReject(c, wChamfer);
    }
    if (this.ew_hub === this._r1Calibrator.drOffset && this._r1Calibrator.ewFactor === null) setReject(this._r1Calibrator, r1MaxDr);
    // N3c: R2 center index of each calibrator (-1 keeps it always active).
    this._calCenter = [];
    for (let i = 0; i < this._r2Calibrators.length; i++) {
      const c = this._r2Calibrators[i];
      let k = -1;
      for (let j = 0; j < 3; j++) if (g.r2Centers[j][0] === c.cx && g.r2Centers[j][1] === c.cy) { k = j; break; }
      this._calCenter.push(k < 0 ? 31 : k);
    }
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  /** Apply steps 4, 5, 6, 7 (R2 countersinks, R2 ISO threads, R1 hub wall thickness, R1 chamfer) to pt = [x, y, z, ew]. */
  _transformPoint(pt, mask = 7) {
    const r2Cals = this._r2Calibrators;
    const centerOf = this._calCenter;
    for (let i = 0; i < r2Cals.length; i++) {
      // N3c: skip calibrators at R2 centers the caller proved cannot affect this point.
      if (((mask >> centerOf[i]) & 1) === 0) continue;
      // N3b: inline the calibrators' own early rejections (same arithmetic as
      // Calibrator.apply) so far points skip the method call.
      const c = r2Cals[i];
      const dx = pt[0] - c.cx, dy = pt[1] - c.cy;
      const rr = dx * dx + dy * dy;
      if (pt[2] >= 0 && pt[2] <= c._zMax && rr > c._rejectR2) continue;
      if (c._fastFn !== null && c._fastFn === c.fOffset && !c._angleFree) {
        let dr = c.drOffset;
        if (c.ewFactor !== null) dr += pt[3] * c.ewFactor;
        const bound = Math.abs(dr) + c._offsetBound;
        const hi = c.rRigidMax + bound * (0.5 + c.compScale);
        if (hi >= 0 && rr > hi * hi * 1.000000000001 + 1e-12) continue;
      }
      c.apply(pt);
    }
    // Step 6: increase wall thickness around center hole R1
    if (Math.hypot(pt[0], pt[1]) <= this.R1 + 0.001) {
      pt[3] = 2.0 * this.ew_hub;
    }
    // Step 7: chamfer & tolerance center hole R1
    const r1 = this._r1Calibrator;
    const ex = pt[0] - r1.cx, ey = pt[1] - r1.cy;
    if (pt[2] >= 0 && pt[2] <= r1._zMax && ex * ex + ey * ey > r1._rejectR2) return;
    r1.apply(pt);
  }

  /**
   * N3c: bitmask of R2 centers whose calibrators might change any sample of an arc
   * (midpoint mx, my; every sample within halfL; |width| <= wAbsMax; zOk: all sample z in (0, H]).
   * A calibrator moves a point by at most its |dr| bound, so earlier calibrators move a sample
   * by at most S in total. A center is dropped only if every sample, moved by up to S,
   * stays beyond the rejection radius of both of its calibrators.
   */
  _arcCenterMask(mx, my, halfL, wAbsMax, zOk) {
    const cals = this._r2Calibrators, centerOf = this._calCenter;
    let S = 0, R0 = 0, R1 = 0, R2 = 0;
    for (let i = 0, n = cals.length; i < n; i++) {
      const c = cals[i];
      let r;
      if (c._angleFree && c._fastFn === c.fOffset) {
        if (!zOk || !(c._maxShift < Infinity) || !(c._rejectR2 < Infinity)) return 7;
        S += c._maxShift;
        r = Math.sqrt(c._rejectR2);
      } else if (c._fastFn !== null && c._fastFn === c.fOffset) {
        const bound = Math.abs(c.drOffset) + (c.ewFactor !== null ? wAbsMax * Math.abs(c.ewFactor) : 0) + c._offsetBound;
        S += bound;
        r = Math.abs(c.rRigidMax + bound * (0.5 + c.compScale));
      } else return 7;
      const k = centerOf[i];
      if (k === 0) { if (r > R0) R0 = r; }
      else if (k === 1) { if (r > R1) R1 = r; }
      else if (k === 2) { if (r > R2) R2 = r; }
    }
    if (!(S < Infinity)) return 7;
    let mask = 0;
    const centers = this.geom.r2Centers;
    for (let k = 0; k < 3; k++) {
      const R = k === 0 ? R0 : k === 1 ? R1 : R2;
      const lim = R * (1 + 1e-9) + 1e-6 + S + halfL;
      const c = centers[k];
      const dx = mx - c[0], dy = my - c[1];
      if (!(dx * dx + dy * dy > lim * lim)) mask |= 1 << k;
    }
    return mask;
  }

  /** Fast bounding check: could an arc with midpoint (mx, my) and half-length halfL touch any calibrator or R1 zone? */
  _touchesZone(mx, my, halfL, z) {
    const r1Cal = this._r1Calibrator;
    const r1Dr = r1Cal.drOffset + (r1Cal.fOffset ? r1Cal.fOffset(z, 0, r1Cal.rRef) : 0);
    const r1Lim = r1Cal.rRigidMax + r1Dr * 0.5 + Math.abs(r1Dr) * r1Cal.compScale + 0.1 + halfL;
    if (mx * mx + my * my <= r1Lim * r1Lim) return true;
    const r2Cals = this._r2Calibrators;
    // Check each of the 3 R2 centers (every 1 or 2 entries shares a center)
    const centers = this.geom.r2Centers;
    let r2Max = 0;
    for (let i = 0; i < r2Cals.length; i++) {
      if (r2Cals[i].maxInfluenceR > r2Max) r2Max = r2Cals[i].maxInfluenceR;
    }
    const r2Lim = r2Max + halfL;
    const r2Lim2 = r2Lim * r2Lim;
    for (let i = 0; i < 3; i++) {
      const dx = mx - centers[i][0];
      const dy = my - centers[i][1];
      if (dx * dx + dy * dy <= r2Lim2) return true;
    }
    return false;
  }

  arcs(ctx = {}) {
    if (this.cooling) return cooledArcs(this, ctx);
    return this._uncooledArcs(ctx);
  }

  /** Per-layer cooling table: layerTiming volume/length + outer and inner outlines. */
  coolingTable(ctx = {}) {
    return layerCooling(this, ctx, this.cooling || true);
  }

  /** Sample the base outer and inner outlines once per cooling scan: [x, y, heading, ...]. */
  _coolingOutlines() {
    const g = this.geom;
    const out = [];
    for (let side = 0; side < 2; side++) {
      const line = side === 0 ? g.oline : g.iline;
      const st = side === 0 ? g.ostart : g.istart;
      let count = 1;
      for (const arc of line.arcs()) {
        const len = Math.abs(arc[0]), da = Math.abs(arc[1] || 0);
        if (len > 0) count += Math.max(1, Math.ceil(len / 1.0), Math.ceil(da / 0.15));
      }
      const data = new Float64Array(count * 3);
      const pose = [st[0], st[1], st[2]];
      data[0] = pose[0]; data[1] = pose[1]; data[2] = pose[2];
      let n = 3;
      for (const arc of line.arcs()) {
        const len = Math.abs(arc[0]), turn = arc[1] || 0;
        if (!(len > 0)) {
          pose[2] += turn;
          continue;
        }
        const k = Math.max(1, Math.ceil(len / 1.0), Math.ceil(Math.abs(turn) / 0.15));
        for (let j = 0; j < k; j++) {
          stepPose(pose, arc[0] / k, turn / k);
          data[n++] = pose[0]; data[n++] = pose[1]; data[n++] = pose[2];
        }
      }
      out.push(data);
    }
    out.push(new Float64Array(4));
    return out;
  }

  _measureCoolingOutlines(z, measure, outlines) {
    const pt = outlines[2];
    const d = outerChamferAt(Math.min(this.H, z), this.H, this.w_chamfer);
    for (let side = 0; side < 2; side++) {
      const data = outlines[side];
      measure.begin();
      for (let i = 0; i < data.length; i += 3) {
        let x = data[i], y = data[i + 1];
        if (side === 0 && d > 0) {
          x -= d * Math.sin(data[i + 2]);
          y += d * Math.cos(data[i + 2]);
        }
        pt[0] = x; pt[1] = y; pt[2] = z;
        pt[3] = side === 0 ? this.ew_rim : this.ew_hub;
        this._transformPoint(pt);
        measure.point(pt[0], pt[1]);
      }
      measure.end(side === 0);
    }
  }

  *_uncooledArcs(ctx = {}) {
    const g = this.geom;
    const mesh = new ChamferedSpokeMesh({
      ostart: g.ostart,
      oline: g.oline,
      ostretch: g.pwO,
      istart: g.istart,
      iline: g.iline,
      istretch: g.pwI,
      H: this.H,
      hl: this.hl,
      n: this.n_spokes,
      m: this.n_strands,
      rfo: this.rfo,
      rfi: this.rfi,
      gfo: this.gfo,
      gfi: this.gfi,
      sa: this.sa,
      wo: this.ew_rim,
      wi: this.ew_hub,
      innerCornerSnap: true, // M7: no inner ATA fillet dip across the slit at -90° corners
    }, this.w_chamfer, this.hl_start);

    const H = this.H;
    const hlStart = this.hl_start;
    const wChamfer = this.w_chamfer;
    const tol = this.tol;
    const maxSeg = this.maxSeg;

    // Input (Stage 1) pose and output (Stage 2) pose
    const inPose = [0, 0, 0];
    let inZRaw = 0;
    let ox = 0, oy = 0, oth = 0, oz = 0;
    let firstTravelDone = false;

    const pt = [0, 0, 0, 0];
    const tmpPose = [0, 0, 0];
    const turnExtra = { width: 0, dz: 0 };
    const turnRes = [0, 0, turnExtra];
    const segExtra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0 };
    const segRes = [0, 0, segExtra];
    const passExtra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0 };
    const passRes = [0, 0, passExtra];

    for (const arc of mesh.arcs(ctx)) {
      // N3b: index instead of array destructuring (iterator protocol is slow on XS).
      const s = arc[0], da = arc[1], ex = arc[2];
      const len = Math.abs(s);
      const isTravel = len < 1e-9 || (ex && ex.width === 0);
      const dzRaw = ex && ex.dz != null ? ex.dz : 0;

      if (isTravel) {
        stepPose(inPose, s, da);
        inZRaw += dzRaw;
        if (len < 1e-9) continue; // pure turn inside Stage 1: input heading already updated

        // Initial travel from (0, 0, 0) to ostart: apply initial outer chamfer & hl_start
        let tx = inPose[0];
        let ty = inPose[1];
        const tz = Math.min(H, inZRaw + hlStart);
        if (!firstTravelDone) {
          firstTravelDone = true;
          const d0 = outerChamferAt(tz, H, wChamfer);
          if (d0 > 0) {
            tx -= d0 * Math.sin(g.ostart[2]);
            ty += d0 * Math.cos(g.ostart[2]);
          }
          // Keep Stage 1 inPose synchronized with ChamferedSpokeMesh's chamfered start
          inPose[0] = tx;
          inPose[1] = ty;
        }
        pt[0] = tx; pt[1] = ty; pt[2] = tz; pt[3] = this.ew_rim;
        this._transformPoint(pt);
        const dx = pt[0] - ox;
        const dy = pt[1] - oy;
        const dist = Math.hypot(dx, dy);
        if (dist > 1e-12) {
          const h = Math.atan2(dy, dx);
          const dth = wrapPi(h - oth);
          if (Math.abs(dth) > 1e-12) {
            turnExtra.dz = 0;
            turnRes[1] = dth;
            yield turnRes;
            oth = h;
          }
          segExtra.width = 0;
          segExtra.dw = 0;
          segExtra.hl = 0;
          segExtra.dhl = 0;
          segExtra.dz = tz - oz;
          segRes[0] = dist;
          segRes[1] = 0;
          yield segRes;
          ox = pt[0]; oy = pt[1]; oz = tz;
        } else if (Math.abs(tz - oz) > 1e-12) {
          segExtra.width = 0; segExtra.dw = 0; segExtra.hl = 0; segExtra.dhl = 0;
          segExtra.dz = tz - oz;
          segRes[0] = 0; segRes[1] = 0;
          yield segRes;
          oz = tz;
        }
        continue;
      }

      const wMid = ex && ex.width != null ? ex.width : this.ew_rim;
      const dw = ex && ex.dw != null ? ex.dw : 0;
      const hlMid = ex && ex.hl != null ? ex.hl : this.hl;
      const dhl = ex && ex.dhl != null ? ex.dhl : 0;

      // Midpoint bounding test for fast passthrough
      tmpPose[0] = inPose[0]; tmpPose[1] = inPose[1]; tmpPose[2] = inPose[2];
      stepPose(tmpPose, s * 0.5, da * 0.5);
      const halfL = len * 0.55;
      const startSynced = Math.abs(ox - inPose[0]) < 1e-7 && Math.abs(oy - inPose[1]) < 1e-7;

      const zMid = Math.min(H, inZRaw + dzRaw * 0.5 + hlStart);
      if (startSynced && !this._touchesZone(tmpPose[0], tmpPose[1], halfL, zMid)) {
        // Fast path: exact circular arc, zero subdivision
        stepPose(inPose, s, da);
        inZRaw += dzRaw;
        const tz = Math.min(H, inZRaw + hlStart);
        const dth = wrapPi((inPose[2] - da) - oth);
        if (Math.abs(dth) > 1e-12) {
          turnExtra.dz = 0;
          turnRes[1] = dth;
          yield turnRes;
          oth += dth;
        }
        passExtra.width = wMid;
        passExtra.dw = dw;
        passExtra.hl = hlMid;
        passExtra.dhl = dhl;
        passExtra.dz = tz - oz;
        passRes[0] = s;
        passRes[1] = da;
        yield passRes;
        ox = inPose[0];
        oy = inPose[1];
        oth = inPose[2];
        oz = tz;
        continue;
      }

      // Calibrator path: subdivide arc and transform each sample point
      let k = Math.max(1, Math.ceil(len / maxSeg));
      if (Math.abs(da) > 1e-9 && len > 1e-9) {
        const r = Math.abs(s / da);
        const maxAlpha = r > 1e-6 ? Math.min(Math.PI / 8, 2 * Math.sqrt(Math.max(0, (2 * tol) / r))) : Math.PI / 8;
        const nAng = Math.max(1, Math.ceil(Math.abs(da) / maxAlpha));
        if (nAng > k) k = nAng;
      }
      const ds = s / k;
      const dda = da / k;
      const dzStep = dzRaw / k;

      // Compute starting transformed ew at t = 0 for accurate linear ew gradient
      let prevW = wMid - 0.5 * dw;
      // N3c: per-arc R2 center culling (tmpPose still holds the arc midpoint).
      const zA = Math.min(H, inZRaw + hlStart), zB = Math.min(H, inZRaw + dzRaw + hlStart);
      const calMask = this._arcCenterMask(tmpPose[0], tmpPose[1], halfL,
        Math.abs(wMid) + 0.5 * Math.abs(dw), zA > 1e-6 && zB > 1e-6);
      if (Math.hypot(inPose[0], inPose[1]) <= this.R1 + 0.001) prevW = 2.0 * this.ew_hub;

      // N3d: stepPose inlined with the per-arc constants hoisted (same arithmetic, identical results).
      const ang = dda || 0;
      const straight = Math.abs(ang) < 1e-12;
      const halfA = ang / 2;
      const chord = straight ? 0 : (ds * Math.sin(halfA)) / halfA;
      // A straight arc keeps its heading throughout subdivision.
      const stepX = straight ? ds * Math.cos(inPose[2]) : 0;
      const stepY = straight ? ds * Math.sin(inPose[2]) : 0;
      for (let j = 0; j < k; j++) {
        const t0 = j / k;
        const t1 = (j + 1) / k;
        if (straight) {
          inPose[0] += stepX;
          inPose[1] += stepY;
        } else {
          const mid = inPose[2] + halfA;
          inPose[0] += chord * Math.cos(mid);
          inPose[1] += chord * Math.sin(mid);
          inPose[2] += ang;
        }
        inZRaw += dzStep;
        const tz = Math.min(H, inZRaw + hlStart);
        const w1Raw = wMid + (t1 - 0.5) * dw;
        pt[0] = inPose[0];
        pt[1] = inPose[1];
        pt[2] = tz;
        pt[3] = w1Raw;
        this._transformPoint(pt, calMask);

        const h0 = hlMid + (t0 - 0.5) * dhl;
        const h1 = hlMid + (t1 - 0.5) * dhl;
        const dx = pt[0] - ox;
        const dy = pt[1] - oy;
        const segLen = Math.hypot(dx, dy);
        if (segLen > 1e-12) {
          const segH = Math.atan2(dy, dx);
          const dth = wrapPi(segH - oth);
          if (Math.abs(dth) > 1e-12) {
            turnExtra.dz = 0;
            turnRes[1] = dth;
            yield turnRes;
            oth = segH;
          }
          segExtra.width = (prevW + pt[3]) * 0.5;
          segExtra.dw = pt[3] - prevW;
          segExtra.hl = (h0 + h1) * 0.5;
          segExtra.dhl = h1 - h0;
          segExtra.dz = tz - oz;
          segRes[0] = segLen;
          segRes[1] = 0;
          yield segRes;
          ox = pt[0];
          oy = pt[1];
          oz = tz;
        } else {
          oz = tz;
        }
        prevW = pt[3];
      }
    }
  }
}

export function tripod(opts) {
  return new Tripod(opts);
}

function mirrorOutline(half) {
  for (let i = half.length - 1; i >= 0; i--) {
    const a = half[i];
    half.push(new Arc(a.s, a.dtheta));
  }
  return half;
}
