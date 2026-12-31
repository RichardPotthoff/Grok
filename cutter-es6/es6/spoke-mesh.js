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

import { biarcArcsInto, biarcThroughInto } from "./biarc.js"; // v118c: allocation-free, same results as computeBiarc(..., { p })
import { line } from "./connector.js";
import { Ata, Block, Pose, SpokeOutlineSlice, asBlock, composeInto, pose3, startPoseOf } from "./blocks.js";
import { computeCoolingSpeed } from "./spiral-disk.js";
import { PathWeight } from "./path-weight.js";
import { stepPose } from "./gcode.js";
import { wrapPi } from "./close-path.js";

/**
 * v107m: per-outline walker for one SpokeMesh.arcs() run (created there, nothing at module level).
 * Spoke positions only move forward, so the pose at s is the pose at the previous s composed with
 * the interface of [previous s, s]. One Slice and one accumulated Pose are reused for every spoke
 * instead of a new Slice(outline, 0, s) that walks from 0 on every spoke end.
 */
/** M12: fixed-field per-run walker. Its Slice reuses output rows; SpokeMesh copies each row before yielding. */
class OutlineWalker {
  constructor(outline) {
    this.outline = outline;
    this.s = 0;
    this.p = new Pose();
    this.slice = new SpokeOutlineSlice(outline);
    this.pose = [0, 0, 0, 0];
  }
}

function outlineWalker(outline) {
  return new OutlineWalker(outline);
}

/** M12: reused bead state (nozzle height and layer height). */
class BeadScratch {
  constructor() {
    this.z = 0;
    this.hl = 0;
  }
  set(zRaw, H, layerH) {
    this.z = Math.min(Math.max(zRaw, 0), H);
    this.hl = Math.max(0, Math.min(layerH, H, zRaw, H + layerH - zRaw));
    return this;
  }
}

/** M7: arrival on the curved side just after a corner -> that corner (slit heading). */
function snapArrival(snap, s, dist, Li) {
  const cs = snap.s;
  // corner copies at c + j*Li, j = floor(s/Li) or one less
  const j = Math.floor(s / Li);
  for (let k = 0; k < cs.length; k++) {
    if (snap.before[k]) continue;
    const c = cs[k];
    for (let jj = j - 1; jj <= j; jj++) {
      const cc = c + jj * Li;
      if (s > cc + 1e-9 && s <= cc + dist) return cc - 1e-4;
    }
  }
  return s;
}

/** M7: departure on the curved side just before a corner (or on it) -> just past the corner. */
function snapDeparture(snap, s, dist, Li, eps) {
  const cs = snap.s;
  const j = Math.floor(s / Li);
  for (let k = 0; k < cs.length; k++) {
    if (!snap.before[k]) continue;
    const c = cs[k];
    for (let jj = j; jj <= j + 1; jj++) {
      const cc = c + jj * Li;
      if (s >= cc - dist && s <= cc + 1e-9) return cc + eps;
    }
  }
  return s;
}

/** Inward outer chamfer offset at height z (mm). Same as tripod.js outerChamferAt (M11b inlined chamfer). */
function outerChamferAt(z, H, wChamfer) {
  if (!(wChamfer > 0)) return 0;
  const bot = wChamfer - z;
  const top = wChamfer - (H - z);
  return bot > 0 ? (bot > top ? bot : top) : (top > 0 ? top : 0);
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
   * @param {ArrayLike<number>|PathWeight} [opts.ostretch] outer per-arc stretch factors (or PathWeight)
   * @param {ArrayLike<number>|PathWeight} [opts.istretch] inner per-arc stretch factors (or PathWeight)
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
    this.ostretch = opts.ostretch || null;
    // v118m: optional arc length of one full 2*pi turn when the repeated outline is not one closed turn
    this.lturnO = Number(opts.lturnO) > 0 ? Number(opts.lturnO) : 0;
    this.lturnI = Number(opts.lturnI) > 0 ? Number(opts.lturnI) : 0;
    this.threadSurface = null;
    this.istretch = opts.istretch || null;
    // M7: opt-in (Tripod). Snap inner spoke ends that land on the curved side of a
    // -90° inner corner (within innerCornerSnapDist mm) onto the slit side of the
    // corner, so the inner ATA fillet stays tangent to the slit instead of
    // sweeping ~2.5 rad across it.
    this.innerCornerSnap = opts.innerCornerSnap === true;
    this.innerCornerSnapDist = Number(opts.innerCornerSnapDist) > 0 ? Number(opts.innerCornerSnapDist) : 0.6;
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

    // Optional variable spoke spacing via PathWeight (hingebot mesh_transformer).
    // Weighted position maps to physical arc length via sAt(...), then physical fillet
    // gaps go/gi are applied in mm so fillets keep constant physical size.
    const pwO = this.ostretch
      ? (this.ostretch instanceof PathWeight ? this.ostretch : PathWeight.fromStretch(this.oline, this.ostretch, ctx))
      : null;
    const pwI = this.istretch
      ? (this.istretch instanceof PathWeight ? this.istretch : PathWeight.fromStretch(this.iline, this.istretch, ctx))
      : null;
    if ((pwO && !(pwO.totalWeight > 0)) || (pwI && !(pwI.totalWeight > 0))) return;
    const curO = pwO ? pwO.cursor(true) : null;
    const curI = pwI ? pwI.cursor(true) : null;
    const Wo = pwO ? pwO.totalWeight : Lo;
    const Wi = pwI ? pwI.totalWeight : Li;

    // Same height per turn on both outlines. m turns complete one
    // pattern and rise by hl, so z = (turn_phase) * (hl / m).
    // With stretch, turn_phase = W(s) / totalWeight so outer & inner stay in z-sync.
    const zPerTurn = this.hl / this.m;
    const To = this.lturnO || Lo, Ti = this.lturnI || Li;
    const zOfO = curO ? (s) => (curO.weightAt(s) / Wo) * zPerTurn : (s) => (s / To) * zPerTurn;
    const zOfI = curI ? (s) => (curI.weightAt(s) / Wi) * zPerTurn : (s) => (s / Ti) * zPerTurn;
    // Uncorrected z may run past H. Nozzle holds at H; bead height
    // ramps 0→hl on the first layer and hl→0 on the extra m turns.
    const beadA = new BeadScratch();
    const beadB = new BeadScratch();
    const bead = (zRaw) => beadA.set(zRaw, this.H, this.hl);
    const bead2 = (zRaw) => beadB.set(zRaw, this.H, this.hl);
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const tansa = Math.tan(this.sa);
    const driftTurns = (this.hl * tansa) / Lo;
    const dwo = curO ? (Wo * (this.m + driftTurns)) / (this.n * this.m) : (To * this.m + this.hl * tansa) / (this.n * this.m);
    const dwi = curI ? (Wi * (this.m + driftTurns)) / (this.n * this.m) : (Ti * this.m + this.hl * tansa * Ti / To) / (this.n * this.m);
    // +1 pattern (n iterations) so the last m turns taper at z = H
    const nl = Math.max(1, Math.round(this.H / this.hl));
    const extra = {};
    const result = [0, 0, undefined];
    const wO = outlineWalker(this.oline);
    const wI = outlineWalker(this.iline);
    const spoke = new Ata(); // v108a: one Ata reused for every spoke

    yield* line([0, 0, 0, 0], this.ostart, { width: 0 }).arcs(ctx);

    // M11b: Tripod outer-chamfer scratch (per run; only used when a subclass sets wChamfer > 0)
    const chOn = this.wChamfer > 0;
    const chPose = chOn ? [0, 0, 0, 0] : null;
    const chStep = chOn ? [0, 0, 0] : null;
    const chTurnRes = chOn ? [0, 0, { width: 0, dz: 0 }] : null;

    let wo = dwo * 0.5;
    let lo = 0;
    let lo1 = (curO ? curO.sAt(wo) : wo) - go;
    let zO = this.ostart[3] || 0;
    let zI = this.istart[3] || 0;

    let wi, li, snap;
    let snapD;
    const snapEps = 1e-4;
    let liPrev = 0; // lower bound: previous departure (outline stays monotone)

    // The first pass emits the initial outer outline through the same streaming loop.
    for (let i = -1; i === -1 || i < this.n * (nl + 1); i++) {
      let lo2;
      if (i === -1) {
        lo2 = lo1;
      } else {
        if (snap) {
          const a = snapArrival(snap, li, snapD, Li);
          if (a < li && a >= liPrev) li = a;
        }
        const bO = bead(zOfO(lo));
        const bI = bead2(zOfI(li));
        zO = bO.z;
        zI = bI.z;
        this._poseAt(wO, this.ostart, lo, zO, this._opose, ctx);
        this._poseAt(wI, this.istart, li, zI, this._ipose, ctx);
        // v118c: inlined _spoke (no nested generator)
        {
          spoke.init(this._opose, this._ipose, this.rfo, -this.rfi, Infinity);
          const kids = spoke.children;
          let total = 0;
          for (let j = 0; j < 3; j++) total += Math.abs(kids[j].s);
          const dz = this._ipose[3] - this._opose[3];
          const dw = this.wi - this.wo;
          const dhl = bI.hl - bO.hl;
          const wMid = (this.wo + this.wi) / 2;
          const hlMid = (bO.hl + bI.hl) / 2;
          let acc = 0;
          for (let j = 0; j < 3; j++) {
            const len = kids[j].s;
            if (fillSpokeSegment(result, extra, kids[j], acc, total, wMid, dw, hlMid, dhl, dz)) yield result;
            acc += Math.abs(len);
          }
        }

        wi += dwi;
        let li1 = Math.max(li, (curI ? curI.sAt(wi) : wi) - gi);
        if (snap) {
          const d = snapDeparture(snap, li1, snapD, Li, snapEps);
          if (d > li1) {
            // do not move the departure past the next arrival
            const wiN = wi + (this.m - 1) * dwi;
            const liN = Math.max(li1, (curI ? curI.sAt(wiN) : wiN) + gi);
            if (d <= liN) li1 = d;
          }
        }
        // v118c: inlined _outline (no nested generator)
        if (!(li1 > li)) zI = bead(zOfI(li)).z;
        else {
          let z = zI;
          let s = li;
          const sl = wI.slice;
          sl.from = li; sl.to = li1;
          for (const arc of sl.arcs(ctx)) {
            const len = arc[0];
            s += len;
            const b1 = bead2(zOfI(s));
            const hl0 = bead(zOfI(s - len)).hl;
            extra.width = this.wi;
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
          zI = z;
        }
        li = li1;
        liPrev = li1;

        wo += (this.m - 1) * dwo;
        lo = Math.max(lo, (curO ? curO.sAt(wo) : wo) + go);
        const bO2 = bead(zOfO(lo));
        const bI2 = bead2(zOfI(li));
        zO = bO2.z;
        zI = bI2.z;
        this._poseAt(wO, this.ostart, lo, zO, this._opose, ctx);
        this._poseAt(wI, this.istart, li, zI, this._ipose, ctx);
        // v118c: inlined _spoke (no nested generator)
        {
          spoke.init(this._ipose, this._opose, -this.rfi, this.rfo, Infinity);
          const kids = spoke.children;
          let total = 0;
          for (let j = 0; j < 3; j++) total += Math.abs(kids[j].s);
          const dz = this._opose[3] - this._ipose[3];
          const dw = this.wo - this.wi;
          const dhl = bO2.hl - bI2.hl;
          const wMid = (this.wi + this.wo) / 2;
          const hlMid = (bI2.hl + bO2.hl) / 2;
          let acc = 0;
          for (let j = 0; j < 3; j++) {
            const len = kids[j].s;
            if (fillSpokeSegment(result, extra, kids[j], acc, total, wMid, dw, hlMid, dhl, dz)) yield result;
            acc += Math.abs(len);
          }
        }
        wo += dwo;
        lo2 = Math.max(lo, (curO ? curO.sAt(wo) : wo) - go);
      }

      let chDo = false;
      let chDStart = 0;
      if (chOn && lo2 > lo) {
        const zS = bead(zOfO(lo)).z;
        const zE = bead(zOfO(lo2)).z;
        chDStart = outerChamferAt(Math.min(this.H, zS + this.hlStart), this.H, this.wChamfer);
        const chDEnd = outerChamferAt(Math.min(this.H, zE + this.hlStart), this.H, this.wChamfer);
        chDo = !(chDStart === 0 && chDEnd === 0);
      }
      // v118c: inlined _outline (no nested generator)
      if (!(lo2 > lo)) zO = bead(zOfO(lo)).z;
      else if (chDo) {
        // M11b: Tripod outer chamfer (was ChamferedSpokeMesh._outline, dead once v118c inlined _outline).
        // Same steps as that override; base _poseAt via SpokeMesh.prototype so the subclass pose offset is not applied twice.
        {
          const chA = lo, chB = lo2;
          const zStart = bead(zOfO(chA)).z;
          const pBuf = chPose;
          SpokeMesh.prototype._poseAt.call(this, wO, this.ostart, chA, zStart, pBuf, ctx);
          const step = chStep;
          step[0] = pBuf[0];
          step[1] = pBuf[1];
          step[2] = pBuf[2];
          let cx = step[0] - chDStart * Math.sin(step[2]);
          let cy = step[1] + chDStart * Math.cos(step[2]);
          let cth = step[2];
          let z = zO;
          let s = chA;
          const sl = wO.slice;
          sl.from = chA;
          sl.to = chB;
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
              const b0 = bead(zOfO(s0));
              const b1 = bead2(zOfO(s));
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
                  chTurnRes[1] = dth;
                  yield chTurnRes;
                  cth = segH;
                }
                extra.width = this.wo;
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
          const finalTurn = wrapPi(step[2] - cth);
          if (Math.abs(finalTurn) > 1e-12) {
            chTurnRes[1] = finalTurn;
            yield chTurnRes;
          }
          zO = z;
        }
      } else {
        let z = zO;
        let s = lo;
        const sl = wO.slice;
        sl.from = lo; sl.to = lo2;
        for (const arc of sl.arcs(ctx)) {
          const len = arc[0];
          s += len;
          const b1 = bead2(zOfO(s));
          const hl0 = bead(zOfO(s - len)).hl;
          extra.width = this.wo;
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
        zO = z;
      }
      if (i === -1) {
        lo = Math.max(0, lo1);
        wi = dwi * 2;
        li = Math.max(0, (curI ? curI.sAt(wi) : wi) + gi);
        zI = bead(zOfI(li)).z;
        // M7 corner snap tables (per run; null when disabled)
        snap = this.innerCornerSnap ? this._innerCorners(ctx, Li) : null;
        snapD = this.innerCornerSnapDist;
        continue;
      }
      lo = lo2;
      wi += (this.m - 1) * dwi;
      li = Math.max(li, (curI ? curI.sAt(wi) : wi) + gi);
      if (zOfO(lo) > this.H + this.hl && zOfI(li) > this.H + this.hl) break;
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
      const len = kids[j].s;
      if (fillSpokeSegment(result, extra, kids[j], acc, total, wMid, dw, hlMid, dhl, dz)) yield result;
      acc += Math.abs(len);
    }
  }

  /**
   * M7: -90° corners of the inner outline (zero-length turns of about -pi/2).
   * Returns { s: number[], before: number[] } where before[k]=1 if the
   * curved side is before the corner (straight slit after), 0 if curved after.
   */
  _innerCorners(ctx, Li) {
    const lens = [];
    const das = [];
    for (const arc of this.iline.arcs(ctx)) {
      lens.push(Math.abs(arc[0]));
      das.push(arc[1]);
    }
    const cs = [];
    const cb = [];
    const nA = lens.length;
    let acc = 0;
    for (let k = 0; k < nA; k++) {
      if (lens[k] < 1e-9 && Math.abs(das[k] + Math.PI / 2) < 0.05) {
        // neighbour arcs (skip other zero-length turns)
        let p = k - 1;
        for (let t = 0; t < nA && lens[(p + nA) % nA] < 1e-9; t++) p--;
        let q = k + 1;
        for (let t = 0; t < nA && lens[q % nA] < 1e-9; t++) q++;
        const prevCurved = Math.abs(das[(p + nA) % nA]) > 1e-9;
        const nextCurved = Math.abs(das[q % nA]) > 1e-9;
        if (prevCurved !== nextCurved) {
          cs.push(acc);
          cb.push(prevCurved ? 1 : 0);
        }
      }
      acc += lens[k];
    }
    return { s: cs, before: cb, Li };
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
    if (w.pose) {
      // M12: same conversion as pose3(Pose), written into per-run scratch.
      const q = w.pose;
      q[0] = iface.x ?? 0;
      q[1] = iface.y ?? 0;
      q[2] = iface.th ?? 0;
      q[3] = iface.z ?? 0;
      const a = start;
      const outT = this._tmp;
      if (a && typeof a.length === "number" && a.length >= 3 && typeof a[0] === "number") {
        const c = Math.cos(a[2]);
        const sn = Math.sin(a[2]);
        const dx = a[0] + c * q[0] - sn * q[1];
        const dy = a[1] + sn * q[0] + c * q[1];
        const dth = a[2] + q[2];
        const dz = (a[3] || 0) + (q[3] || 0);
        outT[0] = dx; outT[1] = dy; outT[2] = dth; outT[3] = dz;
      } else {
        composeInto(outT, start, q);
      }
    } else {
      composeInto(this._tmp, start, iface);
    }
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


function gcdInt(a, b) {
  let x = Math.abs(Math.round(a)), y = Math.abs(Math.round(b));
  while (y) { const t = x % y; x = y; y = t; }
  return x || 1;
}

/**
 * v112: choose { n, m } so n is a multiple (or clean divisor) of polygon `sides`
 * closest to targetN and gcd(n, m) === 1 (m closest to targetM, >= 3 when possible).
 */
export function spokeCountForSides(sides, targetN = 17, targetM = 5) {
  const s = Math.max(1, Math.round(Number(sides) || 1));
  const tN = Math.max(3, Math.round(Number(targetN) || 17));
  const tM = Math.max(2, Math.round(Number(targetM) || 5));
  let n;
  if (s <= tN) {
    const k = Math.max(1, Math.round(tN / s));
    n = k * s;
    while (n < 3) n += s;
  } else {
    // s > tN: look for a divisor >= 3 closest to tN, else fall back to s
    let best = s, bestD = Math.abs(s - tN);
    for (let d = 3; d * d <= s; d++) {
      if (s % d === 0) {
        for (const cand of [d, s / d]) {
          if (cand >= 3 && Math.abs(cand - tN) < bestD) {
            best = cand; bestD = Math.abs(cand - tN);
          }
        }
      }
    }
    n = best;
  }
  const minM = n >= 4 ? 3 : 2;
  let m = tM;
  for (let d = 0; d < n; d++) {
    const lo = tM - d;
    if (lo >= minM && lo < n && gcdInt(n, lo) === 1) { m = lo; break; }
    const hi = tM + d;
    if (hi >= minM && hi < n && gcdInt(n, hi) === 1) { m = hi; break; }
  }
  return { n, m };
}

/** Sample a single 2D arc (from x,y,th with length s and turn da) into (r, z) points, including exact z extrema. */
function sampleArc2D(pts, x, y, th, s, da, tol, swapXY) {
  const push = (px, py) => {
    const r = swapXY ? py : px;
    const z = swapXY ? px : py;
    const last = pts.length ? pts[pts.length - 1] : null;
    if (!last || Math.abs(last[0] - r) > 1e-9 || Math.abs(last[1] - z) > 1e-9) {
      pts.push([r, z]);
    }
  };
  if (Math.abs(s) < 1e-12) return [x, y, th + da];
  if (Math.abs(da) < 1e-8) {
    const nx = x + s * Math.cos(th);
    const ny = y + s * Math.sin(th);
    push(nx, ny);
    return [nx, ny, th + da];
  }
  const R = s / da;
  const cx = x - R * Math.sin(th);
  const cy = y + R * Math.cos(th);
  const rAbs = Math.abs(R);
  const maxStep = 2 * Math.acos(Math.max(-1, 1 - Math.min(tol, rAbs * 0.5) / Math.max(rAbs, 1e-6)));
  const nSeg = Math.max(2, Math.min(128, Math.ceil(Math.abs(da) / Math.max(maxStep, 1e-3))));

  // Collect parameter fractions t in (0, 1], including exact z extrema (horizontal or vertical tangents)
  const ts = [];
  for (let i = 1; i <= nSeg; i++) ts.push(i / nSeg);
  // Extremum in y occurs when sin(th + t*da) = 0 (th + t*da = k*pi); in x when cos(...) = 0 ((k+0.5)*pi)
  const targetOffset = swapXY ? Math.PI * 0.5 : 0;
  const a0 = th - targetOffset;
  const a1 = th + da - targetOffset;
  const kLo = Math.ceil(Math.min(a0, a1) / Math.PI);
  const kHi = Math.floor(Math.max(a0, a1) / Math.PI);
  for (let k = kLo; k <= kHi; k++) {
    const aHit = k * Math.PI + targetOffset;
    const t = (aHit - th) / da;
    if (t > 1e-9 && t < 1 - 1e-9) ts.push(t);
  }
  ts.sort((a, b) => a - b);
  for (let i = 0; i < ts.length; i++) {
    const ang = th + ts[i] * da;
    push(cx + R * Math.sin(ang), cy - R * Math.cos(ang));
  }
  return [cx + R * Math.sin(th + da), cy - R * Math.cos(th + da), th + da];
}

/** Sample a Block or CXF-style bulged polyline array into [[r, z], ...]. */
function sampleProfile2D(input, opts = {}) {
  const tol = Number(opts.tol) > 0 ? Number(opts.tol) : 0.02;
  const swapXY = !!opts.swapXY;
  const pts = [];

  if (Array.isArray(input)) {
    const n = input.length;
    if (n === 0) return pts;
    const vert = (i) => {
      const v = input[i];
      if (Array.isArray(v)) return [Number(v[0]) || 0, Number(v[1]) || 0, Number(v[2]) || 0];
      return [Number(v.x ?? v.r) || 0, Number(v.y ?? v.z) || 0, Number(v.bulge ?? v.b) || 0];
    };
    const [x0, y0] = vert(0);
    pts.push(swapXY ? [y0, x0] : [x0, y0]);
    const count = opts.closed ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const [ax, ay, b] = vert(i);
      const [bx, by] = vert((i + 1) % n);
      const dx = bx - ax, dy = by - ay;
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-12) continue;
      if (Math.abs(b) < 1e-9) {
        pts.push(swapXY ? [by, bx] : [bx, by]);
      } else {
        const da = 4 * Math.atan(b);
        const half = 0.5 * da;
        const R = chord / (2 * Math.sin(half));
        const len = R * da;
        const th = Math.atan2(dy, dx) - half;
        sampleArc2D(pts, ax, ay, th, len, da, tol, swapXY);
      }
    }
    return pts;
  }

  const blk = asBlock(input);
  const st = opts.start ? opts.start : startPoseOf(blk);
  let x = Number(st[0]) || 0;
  let y = Number(st[1]) || 0;
  let th = Number(st[2]) || 0;
  pts.push(swapXY ? [y, x] : [x, y]);
  for (const row of blk.arcs({})) {
    const s = Number(row[0]) || 0;
    const da = Number(row[1]) || 0;
    const next = sampleArc2D(pts, x, y, th, s, da, tol, swapXY);
    x = next[0]; y = next[1]; th = next[2];
  }
  return pts;
}

/** Build a fast binary-search evaluator fn(z) (also callable as fn(phi, z)) from sorted (r, z) samples. */
function makeZLookup(samples) {
  if (!samples.length) {
    const fn = () => 0;
    fn.zMin = 0; fn.zMax = 0;
    return fn;
  }
  // Ensure ascending z order
  const arr = samples.slice().sort((a, b) => a[1] - b[1]);
  const n = arr.length;
  const zs = new Float64Array(n);
  const rs = new Float64Array(n);
  for (let i = 0; i < n; i++) { rs[i] = arr[i][0]; zs[i] = arr[i][1]; }
  const zMin = zs[0], zMax = zs[n - 1];

  const evalZ = (z) => {
    if (z <= zMin) return rs[0];
    if (z >= zMax) return rs[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (zs[mid] <= z) lo = mid;
      else hi = mid;
    }
    const dz = zs[hi] - zs[lo];
    if (dz <= 1e-12) return 0.5 * (rs[lo] + rs[hi]);
    const t = (z - zs[lo]) / dz;
    return rs[lo] + (rs[hi] - rs[lo]) * t;
  };

  // Callable as fn(z) (1 arg) or fn(phi, z) (2 args, directly usable as rOuter/rInner)
  const fn = function (a, b) {
    return evalZ(b !== undefined ? b : a);
  };
  fn.zMin = zMin;
  fn.zMax = zMax;
  return fn;
}

/**
 * v112: build a z-envelope function r(z) (also callable as r(phi, z)) from a 2D turtle Block
 * or CXF-style bulged polyline array ([{x, y, bulge?}] or [[r, z, bulge?]]).
 * Default convention: x = radius r, y = height z (pass { swapXY: true } for x = z, y = r).
 */
export function envelopeFromPath(input, opts = {}) {
  const pts = sampleProfile2D(input, opts);
  return makeZLookup(pts);
}

/**
 * v112: split an arbitrary closed 2D outline (Block or bulged polyline array, x = r, y = z)
 * at its exact z minimum and maximum into { rInner, rOuter, zMin, zMax, H }.
 */
export function splitClosedOutline(input, opts = {}) {
  const pts = sampleProfile2D(input, { ...opts, closed: true });
  // Drop duplicate closing point if present
  if (pts.length > 2) {
    const first = pts[0], last = pts[pts.length - 1];
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6) pts.pop();
  }
  const N = pts.length;
  if (N < 2) {
    const z0 = N ? pts[0][1] : 0;
    const r0 = N ? pts[0][0] : 0;
    const f = makeZLookup([[r0, z0]]);
    return { rInner: f, rOuter: f, zMin: z0, zMax: z0, H: 0 };
  }

  let iMin = 0, iMax = 0;
  for (let i = 1; i < N; i++) {
    if (pts[i][1] < pts[iMin][1]) iMin = i;
    if (pts[i][1] > pts[iMax][1]) iMax = i;
  }

  const chainA = [];
  for (let i = iMin; ; i = (i + 1) % N) {
    chainA.push(pts[i]);
    if (i === iMax) break;
  }
  const chainB = [];
  for (let i = iMin; ; i = (i - 1 + N) % N) {
    chainB.push(pts[i]);
    if (i === iMax) break;
  }

  const meanR = (ch) => {
    let s = 0;
    for (let i = 0; i < ch.length; i++) s += ch[i][0];
    return ch.length ? s / ch.length : 0;
  };
  const [innerPts, outerPts] = meanR(chainA) <= meanR(chainB) ? [chainA, chainB] : [chainB, chainA];
  const rInner = makeZLookup(innerPts);
  const rOuter = makeZLookup(outerPts);
  const zMin = pts[iMin][1];
  const zMax = pts[iMax][1];
  return { rInner, rOuter, zMin, zMax, H: zMax - zMin };
}

function evalEnv(v, z) {
  return typeof v === "function" ? Number(v(z)) : Number(v);
}

/**
 * v112: Fourier harmonic polar profile r(phi, z) = A0(z) + sum_j amp_j(z) * cos(k_j * phi + phase_j(z)).
 * Accepts { base, harmonics: [{ k, amp, phase? }] } or an array of { k, amp, phase? } (k = 0 is base).
 * Returns a plain number r(phi, z) so ProfiledSpokeMesh helical central differences capture both
 * dr/dphi and dr/dz * dz/dphi.
 */
export function fourierProfile(spec = {}) {
  let base = 0;
  let terms;
  if (Array.isArray(spec)) {
    terms = spec;
  } else {
    base = spec.base ?? 0;
    terms = Array.isArray(spec.harmonics) ? spec.harmonics : [];
  }
  const compiled = terms.map((t) => ({
    k: Number(t.k) || 0,
    amp: t.amp ?? 0,
    phase: t.phase ?? 0,
  }));
  return function (phi, z = 0) {
    let r = evalEnv(base, z);
    for (let i = 0; i < compiled.length; i++) {
      const t = compiled[i];
      const a = evalEnv(t.amp, z);
      if (a === 0) continue;
      if (t.k === 0) {
        r += a;
      } else {
        const ph = evalEnv(t.phase, z);
        r += a * Math.cos(t.k * phi + ph);
      }
    }
    return r;
  };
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
    this.wo = Number(opts.wo) > 0 ? Number(opts.wo) : 0.85;
    this.wi = Number(opts.wi) > 0 ? Number(opts.wi) : 0.55;
    this.p = Number(opts.p) > 0 ? Number(opts.p) : 1;
    this.speed = opts.speed;
    // v112: automatic width cap (prevents fill ratio > 100%) and optional surface-area cooling throttle
    this.autoWidth = opts.autoWidth !== false;
    this.mid3 = opts.mid3 === true; // v118n: each rim biarc passes through the middle profile point
    // v118: total layer fill target 0.82 (was 0.98); inner width may drop to 0.35 mm (0.35 nozzle, hl 0.2)
    this.maxFill = Number(opts.maxFill) > 0 ? Number(opts.maxFill) : 0.82;
    this.minWidth = Number(opts.minWidth) > 0 ? Number(opts.minWidth) : 0.5;
    this.woMin = Number(opts.woMin) > 0 ? Number(opts.woMin) : this.minWidth;
    this.wiMin = Number(opts.wiMin) > 0 ? Number(opts.wiMin) : 0.35;
    this.maxInnerFill = Number(opts.maxInnerFill) > 0 ? Number(opts.maxInnerFill) : 0.95;
    this.innerBand = Number(opts.innerBand) > 0 ? Number(opts.innerBand) : 1.0;
    this.maxWidth = Number(opts.maxWidth) > 0 ? Number(opts.maxWidth) : 1.0;
    this.cooling = opts.cooling || false;
  }

  startPose() {
    const out = [0, 0, 0, 0];
    const dzdphi = (this.hl / this.m) / TAU;
    evalPolar(this.rOuter, 0, this.z0, dzdphi, out);
    return out;
  }

  endPose() {
    const { n, m, H, hl, z0 } = this;
    const dphi = TAU / n;
    const zPerTurn = hl / m;
    const nl = Math.max(1, Math.round(H / hl));
    const maxI = n * (nl + 1);
    let phiO = 0.5 * dphi;
    let phiI = ((m - 1) * 0.5) * dphi;
    for (let i = 0; i < maxI; i++) {
      phiO += m * dphi;
      phiI += m * dphi;
      if ((phiO / TAU) * zPerTurn > H + hl && (phiI / TAU) * zPerTurn > H + hl) break;
    }
    const go = this.rfo * this.gfo;
    const out = [0, 0, 0, 0];
    const z = z0 + H;
    const rO = evalPolar(this.rOuter, phiO, z, 0, out);
    const phiEnd = phiO - Math.min(0.4 * dphi, go / Math.max(1, rO));
    evalPolar(this.rOuter, phiEnd, z, 0, out);
    return out;
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  /** v115: effective extrusion widths at height z (autoWidth may scale wo/wi down). */
  layerWidths(z, out = { wo: this.wo, wi: this.wi, speed: this.speed }) {
    this._layerParams(z, out);
    return out;
  }

  /**
   * v112: evaluate local layer cross-section area, perimeter, spoke lengths,
   * auto-capped extrusion widths (woEff, wiEff), and cooling-throttled feed rate.
   * Writes into caller-supplied out = { wo, wi, speed } to avoid allocations.
   */
  _layerParams(z, out) {
    const K = 16;
    const dAng = TAU / K;
    let aLayer = 0;
    let pOut = 0, pIn = 0, spokeSum = 0;
    let prevOx = 0, prevOy = 0, prevIx = 0, prevIy = 0;
    let firstOx = 0, firstOy = 0, firstIx = 0, firstIy = 0;
    for (let k = 0; k < K; k++) {
      const a = k * dAng;
      const ca = Math.cos(a), sa = Math.sin(a);
      const vo = this.rOuter(a, z);
      const vi = this.rInner(a, z);
      const rO = Math.max(1e-4, Array.isArray(vo) ? Number(vo[0]) : Number(vo));
      const rI = Math.max(1e-4, Array.isArray(vi) ? Number(vi[0]) : Number(vi));
      aLayer += 0.5 * Math.max(0, rO * rO - rI * rI) * dAng;
      spokeSum += Math.max(0, rO - rI);
      const ox = rO * ca, oy = rO * sa;
      const ix = rI * ca, iy = rI * sa;
      if (k === 0) {
        firstOx = ox; firstOy = oy; firstIx = ix; firstIy = iy;
      } else {
        pOut += Math.hypot(ox - prevOx, oy - prevOy);
        pIn += Math.hypot(ix - prevIx, iy - prevIy);
      }
      prevOx = ox; prevOy = oy; prevIx = ix; prevIy = iy;
    }
    pOut += Math.hypot(firstOx - prevOx, firstOy - prevOy);
    pIn += Math.hypot(firstIx - prevIx, firstIy - prevIy);

    const lSpokes = 2 * this.n * (spokeSum / K);
    const lLayer = pOut + pIn + lSpokes;
    let woEff = Math.max(this.woMin, Math.min(this.maxWidth, this.wo));
    let wiEff = Math.max(this.wiMin, Math.min(this.maxWidth, this.wi));
    const wMidNom = 0.5 * (woEff + wiEff);
    const vLayer = aLayer * this.hl;
    let vExtr = (pOut * woEff + pIn * wiEff + lSpokes * wMidNom) * this.hl;

    if (this.autoWidth && vLayer > 1e-6 && vExtr > this.maxFill * vLayer) {
      const scale = (this.maxFill * vLayer) / vExtr;
      woEff = Math.max(this.woMin, Math.min(this.maxWidth, woEff * scale));
      wiEff = Math.max(this.wiMin, Math.min(this.maxWidth, wiEff * scale));
      vExtr = (pOut * woEff + pIn * wiEff + lSpokes * 0.5 * (woEff + wiEff)) * this.hl;
    }

    // v118: inner-ring local fill. In the ~1 mm band outside the inner plastic edge the inner rim
    // contributes pIn * wi and the 2 * n spoke crossings per layer contribute ~2 * n * band * wi.
    // If that exceeds maxInnerFill, thin only wi (down to wiMin) so the bore is not squeezed inward.
    if (this.autoWidth) {
      const rInAvg = pIn / TAU;
      const band = this.innerBand;
      for (let it = 0; it < 3; it++) {
        const rP = Math.max(0.2, rInAvg - 0.5 * wiEff);
        const bandArea = Math.PI * ((rP + band) * (rP + band) - rP * rP);
        const innerLen = 1.15 * (pIn + 2 * this.n * band);
        const innerFill = bandArea > 1e-9 ? (innerLen * wiEff) / bandArea : 0;
        if (!(innerFill > this.maxInnerFill)) break;
        const next = Math.max(this.wiMin, wiEff * (this.maxInnerFill / innerFill));
        if (next >= wiEff - 1e-9) break;
        wiEff = next;
      }
      vExtr = (pOut * woEff + pIn * wiEff + lSpokes * 0.5 * (woEff + wiEff)) * this.hl;
    }

    out.wo = woEff;
    out.wi = wiEff;
    out.speed = computeCoolingSpeed(vExtr, lLayer, pOut + pIn, aLayer, this.hl, this.cooling, this.speed, z);
  }

  *arcs(ctx = {}) {
    const { n, m, H, hl, z0 } = this;
    const dphi = TAU / n;
    const zPerTurn = hl / m;
    const dzdphi = zPerTurn / TAU;
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const nl = Math.max(1, Math.round(H / hl));

    const zRawOf = (phi) => (phi / TAU) * zPerTurn;
    const beadZ = (zRaw) => z0 + Math.min(Math.max(zRaw, 0), H);
    const beadHl = (zRaw) => Math.max(0, Math.min(hl, H, zRaw, H + hl - zRaw));
    const gapAng = (g, r) => Math.min(0.4 * dphi, g / Math.max(1, r));

    const extra = {};
    const row = [0, 0, extra];
    const lp = { wo: this.wo, wi: this.wi, speed: this.speed };
    this._layerParams(z0, lp);
    if (lp.speed != null) extra.speed = lp.speed;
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

    // v118c: nested generators emitRim / emitSpoke flattened into plain helpers that fill a tiny
    // local scratch buffer (3 arc rows, each with its own extra); *arcs() yields them directly.
    // Scratch is local to this arcs() call (XS freezes module-level objects into flash).
    const buf = [[0, 0, {}], [0, 0, {}], [0, 0, {}]];
    const bP0 = { x: 0, y: 0 };
    const bT0 = { x: 1, y: 0 };
    const bP1 = { x: 0, y: 0 };
    const bT1 = { x: 0, y: 0 };
    const bOpts = { p: this.p };
    const bOut = { ok: false, s0: 0, d0: 0, s1: 0, d1: 0 };
    const bMid = this.mid3 ? { x: 0, y: 0 } : null;
    const bScratch = this.mid3 ? { ok: false, s0: 0, d0: 0, s1: 0, d1: 0 } : null;
    // Iterative subdivision stack for emitRim (depth <= 3, so at most 4 pending segments)
    const phi0Stk = [0, 0, 0, 0, 0, 0, 0, 0];
    const phi1Stk = [0, 0, 0, 0, 0, 0, 0, 0];
    const depStk = [0, 0, 0, 0, 0, 0, 0, 0];
    let rimEval = evalO;
    let rimWidth = 0;
    let rimSp = 0;
    let leafPhi0 = 0, leafPhi1 = 0;

    const rimStart = (evalFn, phi0, phi1, width) => {
      rimEval = evalFn;
      rimWidth = width;
      phi0Stk[0] = phi0; phi1Stk[0] = phi1; depStk[0] = 0;
      rimSp = 1;
    };

    // Pop segments until the next leaf; returns false when this rim is done.
    const rimNextLeaf = () => {
      while (rimSp > 0) {
        rimSp--;
        const phi0 = phi0Stk[rimSp], phi1 = phi1Stk[rimSp], depth = depStk[rimSp];
        if (!(phi1 > phi0 + 1e-9)) continue;
        const zr0 = zRawOf(phi0), zr1 = zRawOf(phi1);
        leafZA = beadZ(zr0); leafZB = beadZ(zr1);
        leafHlA = beadHl(zr0); leafHlB = beadHl(zr1);
        rimEval(phi0, pA);
        rimEval(phi1, pB);
        const dh = wrapPiLocal(pB[2] - pA[2]);
        if (depth < 3 && (phi1 - phi0 > 0.55 || Math.abs(dh) > 0.6)) {
          const phiMid = 0.5 * (phi0 + phi1);
          // right child first, then left child, so the left child is popped next (left-to-right order)
          phi0Stk[rimSp] = phiMid; phi1Stk[rimSp] = phi1; depStk[rimSp] = depth + 1; rimSp++;
          phi0Stk[rimSp] = phi0; phi1Stk[rimSp] = phiMid; depStk[rimSp] = depth + 1; rimSp++;
          continue;
        }
        leafPhi0 = phi0; leafPhi1 = phi1;
        leafDh = dh;
        return true;
      }
      return false;
    };
    let leafZA = 0, leafZB = 0, leafHlA = 0, leafHlB = 0, leafDh = 0;

    // Fill buf with the 0..3 arcs of the current leaf rim segment. Same math as the former emitRim.
    const fillRimLeaf = () => {
      const width = rimWidth;
      const zA = leafZA, zB = leafZB, hlA = leafHlA, hlB = leafHlB, dh = leafDh;
      const dx = pB[0] - pA[0], dy = pB[1] - pA[1];
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-9) return 0;
      const c = Math.cos(pA[2]), s = Math.sin(pA[2]);
      const rx = dx * c + dy * s, ry = -dx * s + dy * c;
      bP1.x = rx; bP1.y = ry;
      bT1.x = Math.cos(dh); bT1.y = Math.sin(dh);
      if (bMid) {
        rimEval(0.5 * (leafPhi0 + leafPhi1), pM);
        const mx = pM[0] - pA[0], my = pM[1] - pA[1];
        bMid.x = mx * c + my * s; bMid.y = -mx * s + my * c;
        biarcThroughInto(bP0, bT0, bP1, bT1, bMid, bOpts.p, bOut, bScratch);
      } else biarcArcsInto(bP0, bT0, bP1, bT1, bOpts.p, bOut);
      const dz = zB - zA, dhl = hlB - hlA;
      const spd = extra.speed;
      let cnt = 0;
      if (bOut.ok && Math.abs(bOut.d0) <= Math.PI && Math.abs(bOut.d1) <= Math.PI) {
        const s0 = bOut.s0, da0 = bOut.d0;
        const s1 = bOut.s1, da1 = bOut.d1;
        const total = Math.abs(s0) + Math.abs(s1);
        const f0 = total > 1e-12 ? Math.abs(s0) / total : 0.5;
        const f1 = 1 - f0;
        if (Math.abs(s0) > 1e-12 || Math.abs(da0) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, width, 0, hlA + dhl * (f0 * 0.5), dhl * f0, dz * f0, s0, da0);
        }
        if (Math.abs(s1) > 1e-12 || Math.abs(da1) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, width, 0, hlA + dhl * (f0 + f1 * 0.5), dhl * f1, dz * f1, s1, da1);
        }
      } else {
        // Fallback chord turn-line-turn
        const aim = Math.atan2(ry, rx);
        if (Math.abs(aim) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, width, 0, hlA, 0, 0, 0, aim);
        }
        {
          cnt = fillRimRow(buf, cnt, spd, width, 0, 0.5 * (hlA + hlB), dhl, dz, chord, 0);
        }
        const tail = wrapPiLocal(dh - aim);
        if (Math.abs(tail) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, width, 0, hlB, 0, 0, 0, tail);
        }
      }
      return cnt;
    };

    const fillSpoke = (from, to, r0, r1, wFrom, wTo, hlFrom, hlTo) => {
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
      const spd = extra.speed;
      let acc = 0;
      let cnt = 0;
      for (let j = 0; j < 3; j++) {
        const len = kids[j].s, da = kids[j].dtheta;
        if (Math.abs(len) < 1e-12 && Math.abs(da) < 1e-12) continue;
        const f = total > 1e-12 ? Math.abs(len) / total : 0;
        const fMid = total > 1e-12 ? (acc + Math.abs(len) * 0.5) / total : 0.5;
        const e = buf[cnt][2];
        e.speed = spd;
        e.width = dw ? wFrom + dw * fMid : wMid;
        e.dw = dw * f;
        e.hl = dhl ? hlFrom + dhl * fMid : hlMid;
        e.dhl = dhl * f;
        e.dz = dz * f;
        buf[cnt][0] = len; buf[cnt][1] = da;
        cnt++;
        acc += Math.abs(len);
      }
      return cnt;
    };
    // Nominal centers advance by exact m * dphi per iteration (no phase drift as r(z) varies)
    let phiO = 0.5 * dphi;
    let phiI = ((m - 1) * 0.5) * dphi;

    // Initial outer rim from phi = 0 to first spoke departure
    let rO = evalO(phiO, pM);
    let phiOEnd = Math.max(0, phiO - gapAng(go, rO));
    rimStart(evalO, 0, phiOEnd, lp.wo);
    while (rimNextLeaf()) {
      const cnt = fillRimLeaf();
      for (let k = 0; k < cnt; k++) yield buf[k];
    }

    for (let i = 0; i < n * (nl + 1); i++) {
      if (i > 0 && i % n === 0) {
        this._layerParams(beadZ(zRawOf(phiO)), lp);
        extra.speed = lp.speed;
      }
      const woCur = lp.wo, wiCur = lp.wi;

      // 1. Spoke O -> I
      const phiODep = phiO - gapAng(go, evalO(phiO, pM));
      const phiIArr = phiI + gapAng(gi, evalI(phiI, pM));
      evalO(phiODep, pO);
      evalI(phiIArr, pI);
      const hlODep = beadHl(zRawOf(phiODep));
      const hlIArr = beadHl(zRawOf(phiIArr));
      {
        const cnt = fillSpoke(pO, pI, this.rfo, -this.rfi, woCur, wiCur, hlODep, hlIArr);
        for (let k = 0; k < cnt; k++) yield buf[k];
      }

      // 2. Inner rim
      const phiINext = phiI + dphi;
      const phiIDep = phiINext - gapAng(gi, evalI(phiINext, pM));
      rimStart(evalI, phiIArr, phiIDep, wiCur);
      while (rimNextLeaf()) {
        const cnt = fillRimLeaf();
        for (let k = 0; k < cnt; k++) yield buf[k];
      }

      // 3. Spoke I -> O
      const phiOMid = phiO + (m - 1) * dphi;
      const phiOArr = phiOMid + gapAng(go, evalO(phiOMid, pM));
      evalI(phiIDep, pI);
      evalO(phiOArr, pO);
      const hlIDep = beadHl(zRawOf(phiIDep));
      const hlOArr = beadHl(zRawOf(phiOArr));
      {
        const cnt = fillSpoke(pI, pO, -this.rfi, this.rfo, wiCur, woCur, hlIDep, hlOArr);
        for (let k = 0; k < cnt; k++) yield buf[k];
      }

      // 4. Outer rim
      const phiONext = phiO + m * dphi;
      const phiONextDep = phiONext - gapAng(go, evalO(phiONext, pM));
      rimStart(evalO, phiOArr, phiONextDep, woCur);
      while (rimNextLeaf()) {
        const cnt = fillRimLeaf();
        for (let k = 0; k < cnt; k++) yield buf[k];
      }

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

/**
 * v114: ProfiledHelix — cookie-cutter-style single-wall continuous rising helix
 * driven by a polar profile r(phi, z) (number or function, e.g. fourierProfile).
 *   - Entry turn at z = z0: hl ramps 0 -> hl
 *   - Steady helical turns: z rises H / nl per 2*pi turn (nSeg biarc segments/turn)
 *   - Closing turn at z = z0 + H: hl ramps hl -> 0
 * XS-safe: scratch pose/row objects reused across the entire arcs() run.
 */
export class ProfiledHelix extends Block {
  constructor(opts = {}, fields = {}) {
    super("profiledHelix", fields);
    this.r = asPolarFn(opts.r, 10);
    this.H = Number(opts.H) > 0 ? Number(opts.H) : 10;
    this.hl = Number(opts.hl) > 0 ? Number(opts.hl) : 0.2;
    this.z0 = Number.isFinite(Number(opts.z0)) ? Number(opts.z0) : 0;
    this.w = Number(opts.w) > 0 ? Number(opts.w) : 0.75;
    // v117: optional width taper w (bottom) -> wTop (top), like helix ew_bottom -> ew_top
    this.wTop = Number(opts.wTop) > 0 ? Number(opts.wTop) : this.w;
    this.nSeg = Math.max(8, Math.round(Number(opts.nSeg) || 32));
    this.p = Number(opts.p) > 0 ? Number(opts.p) : 1;
    this.speed = opts.speed;
    this.cooling = opts.cooling || false;
  }

  startPose() {
    const out = [0, 0, 0, 0];
    evalPolar(this.r, 0, this.z0, 0, out);
    return out;
  }

  endPose() {
    const out = [0, 0, 0, 0];
    evalPolar(this.r, 0, this.z0 + this.H, 0, out);
    return out;
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  _turnSpeed(z) {
    if (!this.cooling) return this.speed;
    const K = 16;
    const dAng = TAU / K;
    let lTurn = 0, prevX = 0, prevY = 0, firstX = 0, firstY = 0;
    for (let k = 0; k < K; k++) {
      const a = k * dAng;
      const v = this.r(a, z);
      const r = Math.max(1e-4, Array.isArray(v) ? Number(v[0]) : Number(v));
      const x = r * Math.cos(a), y = r * Math.sin(a);
      if (k === 0) { firstX = x; firstY = y; }
      else lTurn += Math.hypot(x - prevX, y - prevY);
      prevX = x; prevY = y;
    }
    lTurn += Math.hypot(firstX - prevX, firstY - prevY);
    const w = this.widthAt(z);
    const aLayer = lTurn * w;
    const pLat = 2 * lTurn; // both inner and outer exposed surfaces (cooling fin)
    const vExtr = aLayer * this.hl;
    return computeCoolingSpeed(vExtr, lTurn, pLat, aLayer, this.hl, this.cooling, this.speed, z);
  }

  /** v117: extrusion width at height z (linear w -> wTop over z0 .. z0 + H). */
  widthAt(z) {
    if (this.wTop === this.w || !(this.H > 0)) return this.w;
    const t = Math.max(0, Math.min(1, (z - this.z0) / this.H));
    return this.w + (this.wTop - this.w) * t;
  }

  *arcs(_ctx = {}) {
    const { H, hl, z0, w, nSeg, p } = this;
    const wTop = this.wTop;
    const wAt = (zz) => (wTop === w || !(H > 0)) ? w : w + (wTop - w) * Math.max(0, Math.min(1, (zz - z0) / H));
    const nl = Math.max(1, Math.round(H / hl));
    const zStep = H / nl;
    const dzdphi = zStep / TAU;
    const dphi = TAU / nSeg;

    const extra = { width: w, dw: 0, hl, dhl: 0, dz: 0, speed: this.speed };
    const row = [0, 0, extra];
    const pA = [0, 0, 0, 0];
    const pB = [0, 0, 0, 0];

    // v118c: emitSeg flattened into a plain helper filling a local 3-row scratch buffer
    const buf = [[0, 0, {}], [0, 0, {}], [0, 0, {}]];
    const bP0 = { x: 0, y: 0 };
    const bT0 = { x: 1, y: 0 };
    const bP1 = { x: 0, y: 0 };
    const bT1 = { x: 0, y: 0 };
    const bOpts = { p };
    const bOut = { ok: false, s0: 0, d0: 0, s1: 0, d1: 0 };
    const fillSeg = (phi0, phi1, zA, zB, hlA, hlB, slopeZ) => {
      evalPolar(this.r, phi0, zA, slopeZ, pA);
      evalPolar(this.r, phi1, zB, slopeZ, pB);
      const dx = pB[0] - pA[0], dy = pB[1] - pA[1];
      const chord = Math.hypot(dx, dy);
      if (chord < 1e-9) return 0;
      let cnt = 0;
      const spd = extra.speed;
      const dh = wrapPiLocal(pB[2] - pA[2]);
      const c = Math.cos(pA[2]), s = Math.sin(pA[2]);
      const rx = dx * c + dy * s, ry = -dx * s + dy * c;
      bP1.x = rx; bP1.y = ry;
      bT1.x = Math.cos(dh); bT1.y = Math.sin(dh);
      biarcArcsInto(bP0, bT0, bP1, bT1, bOpts.p, bOut);
      const dz = zB - zA, dhl = hlB - hlA;
      const wA = wAt(zA), wB = wAt(zB);
      const wMid = 0.5 * (wA + wB), dWid = wB - wA;
      if (bOut.ok && Math.abs(bOut.d0) <= Math.PI && Math.abs(bOut.d1) <= Math.PI) {
        const s0 = bOut.s0, da0 = bOut.d0;
        const s1 = bOut.s1, da1 = bOut.d1;
        const total = Math.abs(s0) + Math.abs(s1);
        const f0 = total > 1e-12 ? Math.abs(s0) / total : 0.5;
        const f1 = 1 - f0;
        if (Math.abs(s0) > 1e-12 || Math.abs(da0) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, wA + 0.5 * dWid * f0, dWid * f0, hlA + dhl * (f0 * 0.5), dhl * f0, dz * f0, s0, da0);
        }
        if (Math.abs(s1) > 1e-12 || Math.abs(da1) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, wA + dWid * (f0 + 0.5 * f1), dWid * f1, hlA + dhl * (f0 + f1 * 0.5), dhl * f1, dz * f1, s1, da1);
        }
      } else {
        const aim = Math.atan2(ry, rx);
        if (Math.abs(aim) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, wA, 0, hlA, 0, 0, 0, aim);
        }
        cnt = fillRimRow(buf, cnt, spd, wMid, dWid, 0.5 * (hlA + hlB), dhl, dz, chord, 0);
        const tail = wrapPiLocal(dh - aim);
        if (Math.abs(tail) > 1e-12) {
          cnt = fillRimRow(buf, cnt, spd, wB, 0, hlB, 0, 0, 0, tail);
        }
      }
      return cnt;
    };

    // 1. Entry turn at z = z0: hl ramps 0 -> hl
    extra.speed = this._turnSpeed(z0);
    for (let i = 0; i < nSeg; i++) {
      const f0 = i / nSeg, f1 = (i + 1) / nSeg;
      { const cnt = fillSeg(i * dphi, (i + 1) * dphi, z0, z0, hl * f0, hl * f1, 0); for (let k = 0; k < cnt; k++) yield buf[k]; }
    }

    // 2. Steady helical turns: z rises z0 -> z0 + H
    for (let k = 0; k < nl; k++) {
      const zTurn0 = z0 + k * zStep;
      extra.speed = this._turnSpeed(zTurn0 + 0.5 * zStep);
      for (let i = 0; i < nSeg; i++) {
        const f0 = i / nSeg, f1 = (i + 1) / nSeg;
        { const cnt = fillSeg(i * dphi, (i + 1) * dphi, zTurn0 + zStep * f0, zTurn0 + zStep * f1, hl, hl, dzdphi); for (let k = 0; k < cnt; k++) yield buf[k]; }
      }
    }

    // 3. Closing turn at z = z0 + H: hl ramps hl -> 0
    const zTop = z0 + H;
    extra.speed = this._turnSpeed(zTop);
    for (let i = 0; i < nSeg; i++) {
      const f0 = i / nSeg, f1 = (i + 1) / nSeg;
      { const cnt = fillSeg(i * dphi, (i + 1) * dphi, zTop, zTop, hl * (1 - f0), hl * (1 - f1), 0); for (let k = 0; k < cnt; k++) yield buf[k]; }
    }
  }
}

/** v114: profiledHelix(opts) — single-wall continuous rising helix driven by polar r(phi, z). */
export function profiledHelix(opts = {}) {
  return new ProfiledHelix(opts);
}

// Fill one spoke segment without creating another streaming generator.
function fillSpokeSegment(result, extra, kid, acc, total, wMid, dw, hlMid, dhl, dz) {
  const len = kid.s, da = kid.dtheta;
  if (len === 0 && da === 0) return false; // unused (zeroed) arc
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
  return true;
}

function fillRimRow(buf, cnt, spd, width, dw, hl, dhl, dz, len, da) {
  const row = buf[cnt], e = row[2];
  e.speed = spd;
  e.width = width; e.dw = dw;
  e.hl = hl; e.dhl = dhl;
  e.dz = dz;
  row[0] = len; row[1] = da;
  return cnt + 1;
}
