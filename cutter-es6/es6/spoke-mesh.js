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

import { Block, Slice, asBlock, composeInto, pose3 } from "./blocks.js";
import { ata, line } from "./connector.js";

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
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const tansa = Math.tan(this.sa);
    const dlo = (Lo * this.m + this.hl * tansa) / (this.n * this.m);
    const dli = (Li * this.m + this.hl * tansa * Li / Lo) / (this.n * this.m);
    const nl = Math.max(1, Math.round(this.H / this.hl));
    const extra = {};
    const result = [0, 0, undefined];

    yield* line([0, 0, 0, 0], this.ostart, { width: 0 }).arcs(ctx);

    let lo = 0;
    let lo1 = dlo * 0.5 - go;
    let zO = this.ostart[3] || 0;
    let zI = this.istart[3] || 0;
    zO = yield* this._outline(this.oline, lo, lo1, zOf, Lo, this.wo, extra, result, ctx, zO);
    lo = lo1;

    let li = dli * 2 + gi;
    zI = zOf(li, Li);

    for (let i = 0; i < this.n * nl && zO < this.H + this.hl; i++) {
      zO = zOf(lo, Lo);
      zI = zOf(li, Li);
      this._poseAt(this.oline, this.ostart, lo, zO, this._opose, ctx);
      this._poseAt(this.iline, this.istart, li, zI, this._ipose, ctx);
      yield* this._spoke(this._opose, this._ipose, this.rfo, -this.rfi, this.wo, this.wi, extra, result, ctx);

      const li1 = li + dli - 2 * gi;
      zI = yield* this._outline(this.iline, li, li1, zOf, Li, this.wi, extra, result, ctx, zI);
      li = li1;

      lo += (this.m - 1) * dlo + 2 * go;
      zO = zOf(lo, Lo);
      zI = zOf(li, Li);
      this._poseAt(this.oline, this.ostart, lo, zO, this._opose, ctx);
      this._poseAt(this.iline, this.istart, li, zI, this._ipose, ctx);
      yield* this._spoke(this._ipose, this._opose, -this.rfi, this.rfo, this.wi, this.wo, extra, result, ctx);

      const lo2 = lo + dlo - 2 * go;
      zO = yield* this._outline(this.oline, lo, lo2, zOf, Lo, this.wo, extra, result, ctx, zO);
      lo = lo2;
      li += (this.m - 1) * dli + 2 * gi;
    }
  }

  /**
   * Emit an outline window. Z comes from the parameter position
   * (same height per turn), not from the emitted length, so gaps
   * do not change the pitch.
   */
  *_outline(outline, a, b, zOf, L, width, extra, result, ctx, z0) {
    if (!(b > a)) return zOf(a, L);
    let z = z0;
    let s = a;
    for (const arc of new Slice(outline, a, b).arcs(ctx)) {
      const len = arc[0];
      s += len;
      const z1 = Math.min(zOf(s, L), this.H);
      extra.width = width;
      extra.dw = 0;
      extra.hl = this.hl;
      extra.dhl = 0;
      extra.dz = z1 - z;
      result[0] = len;
      result[1] = arc[1];
      result[2] = extra;
      yield result;
      z = z1;
    }
    return z;
  }

  /**
   * Emit an ATA spoke, distributing the net Δz and Δwidth across its arcs
   * in proportion to arc length. A single dz on the Paint would be applied
   * once per arc by the walker, so a 3-arc ATA would triple the step.
   */
  *_spoke(from, to, r0, r1, wFrom, wTo, extra, result, ctx) {
    const block = ata(from, to, r0, r1, Infinity);
    let total = 0;
    const arcs = [];
    for (const arc of block.arcs(ctx)) {
      arcs.push([arc[0], arc[1]]);
      total += Math.abs(arc[0]);
    }
    const dz = to[3] - from[3];
    const dw = wTo - wFrom;
    const wMid = (wFrom + wTo) / 2;
    let acc = 0;
    for (const [len, da] of arcs) {
      const f0 = total > 0 ? acc / total : 0;
      const f1 = total > 0 ? (acc + Math.abs(len)) / total : 1;
      const dzArc = dz * (f1 - f0);
      extra.width = wMid + (0.5 * (f0 + f1) - 0.5) * dw;
      extra.dw = dw * (f1 - f0);
      extra.hl = this.hl;
      extra.dhl = 0;
      extra.dz = dzArc;
      result[0] = len;
      result[1] = da;
      result[2] = extra;
      yield result;
      acc += Math.abs(len);
    }
  }

  /** Write the pose at arc length `s` (plus start pose and z) into `out`. */
  _poseAt(outline, start, s, z, out, ctx) {
    const iface = new Slice(outline, 0, s).interface(ctx);
    composeInto(this._tmp, start, iface);
    out[0] = this._tmp[0];
    out[1] = this._tmp[1];
    out[2] = this._tmp[2];
    out[3] = z;
    return out;
  }
}
