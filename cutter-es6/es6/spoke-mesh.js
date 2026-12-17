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
