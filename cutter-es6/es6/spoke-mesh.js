/**
 * SpokeMesh — alternating ATA spokes between an outer and an inner outline.
 *
 * Outer and inner have independent pitches (mm of Z per mm of arc length).
 * At each spoke the end poses (including Z) are computed, and the ATA
 * carries the Z and width gradients. Poses are reused; composeInto writes
 * into caller-supplied arrays.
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
   * @param {number} [opts.n]           spokes per repeat
   * @param {number} [opts.m]           outline repeats between spoke groups
   * @param {number} [opts.rfo]         outer fillet radius
   * @param {number} [opts.rfi]         inner fillet radius
   * @param {number} [opts.gfo]         outer gap factor
   * @param {number} [opts.gfi]         inner gap factor
   * @param {number} [opts.pitchO]      outer Z per mm (default hl / Lo)
   * @param {number} [opts.pitchI]      inner Z per mm (default hl / Li)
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
    this.wo = Number(opts.wo) || 0.5;
    this.wi = Number(opts.wi) || 0.5;
    this.pitchO = opts.pitchO;
    this.pitchI = opts.pitchI;
    this._opose = [0, 0, 0, 0];
    this._ipose = [0, 0, 0, 0];
    this._tmp = [0, 0, 0, 0];
  }

  computeInterface(ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(ctx = {}) {
    const Lo = this.oline.length(ctx);
    const Li = this.iline.length(ctx);
    if (!(Lo > 0) || !(Li > 0)) return;

    const pitchO = this.pitchO != null ? this.pitchO : this.hl / Lo;
    const pitchI = this.pitchI != null ? this.pitchI : this.hl / Li;
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const dlo = (Lo * this.m) / (this.n * this.m);
    const dli = (Li * this.m) / (this.n * this.m);
    const nl = Math.max(1, Math.round(this.H / this.hl));
    const extra = {};
    const result = [0, 0, undefined];

    // travel to outer start
    yield* line([0, 0, 0, 0], this.ostart, { width: 0 }).arcs(ctx);

    let lo = 0;
    let li = dli * 2 + gi;
    let zO = this.ostart[3] || 0;
    let zI = this.istart[3] || 0;

    for (let i = 0; i < this.n * nl && zO < this.H; i++) {
      // outer segment
      const lo1 = lo + dlo * 0.5 - go;
      if (lo1 > lo) {
        for (const arc of new Slice(this.oline, lo, lo1).arcs(ctx)) {
          const len = arc[0];
          const z1 = Math.min(zO + pitchO * len, this.H);
          extra.width = this.wo;
          extra.dw = 0;
          extra.hl = this.hl;
          extra.dhl = 0;
          extra.dz = z1 - zO;
          result[0] = len;
          result[1] = arc[1];
          result[2] = extra;
          yield result;
          zO = z1;
        }
        lo = lo1;
      }

      // spoke outer → inner
      this._poseAt(this.oline, this.ostart, lo, zO, this._opose, ctx);
      this._poseAt(this.iline, this.istart, li, zI, this._ipose, ctx);
      const dzSpoke = this._ipose[3] - this._opose[3];
      extra.width = (this.wo + this.wi) / 2;
      extra.dw = this.wi - this.wo;
      extra.hl = this.hl;
      extra.dhl = 0;
      extra.dz = dzSpoke;
      yield* ata(this._opose, this._ipose, this.rfo, -this.rfi, Infinity, extra).arcs(ctx);
      zI = this._ipose[3];

      // inner segment
      const li1 = li + dli - 2 * gi;
      if (li1 > li) {
        for (const arc of new Slice(this.iline, li, li1).arcs(ctx)) {
          const len = arc[0];
          const z1 = Math.min(zI + pitchI * len, this.H);
          extra.width = this.wi;
          extra.dw = 0;
          extra.hl = this.hl;
          extra.dhl = 0;
          extra.dz = z1 - zI;
          result[0] = len;
          result[1] = arc[1];
          result[2] = extra;
          yield result;
          zI = z1;
        }
        li = li1;
      }

      lo += (this.m - 1) * dlo + 2 * go;

      // spoke inner → outer
      this._poseAt(this.oline, this.ostart, lo, zO, this._opose, ctx);
      this._poseAt(this.iline, this.istart, li, zI, this._ipose, ctx);
      const dzBack = this._opose[3] - this._ipose[3];
      extra.width = (this.wi + this.wo) / 2;
      extra.dw = this.wo - this.wi;
      extra.dz = dzBack;
      yield* ata(this._ipose, this._opose, -this.rfi, this.rfo, Infinity, extra).arcs(ctx);
      zO = this._opose[3];

      // outer segment to next
      const lo2 = lo + dlo - 2 * go;
      if (lo2 > lo) {
        for (const arc of new Slice(this.oline, lo, lo2).arcs(ctx)) {
          const len = arc[0];
          const z1 = Math.min(zO + pitchO * len, this.H);
          extra.width = this.wo;
          extra.dw = 0;
          extra.dz = z1 - zO;
          result[0] = len;
          result[1] = arc[1];
          result[2] = extra;
          yield result;
          zO = z1;
        }
        lo = lo2;
      }
      li += (this.m - 1) * dli + 2 * gi;
    }
  }

  /** Write the pose at arc length `s` (plus start pose and z) into `out`. */
  _poseAt(outline, start, s, z, out, ctx) {
    const sl = new Slice(outline, 0, s);
    const iface = sl.interface(ctx);
    composeInto(this._tmp, start, iface);
    out[0] = this._tmp[0];
    out[1] = this._tmp[1];
    out[2] = this._tmp[2];
    out[3] = z;
    return out;
  }
}
