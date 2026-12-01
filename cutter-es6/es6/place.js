/**
 * Absolute placement of relative blocks, with collision-avoiding travels.
 *
 * A part stays in its own frame. Place holds the target pose [x, y, θ, z].
 * arrange() walks the places with a running pose and inserts a zero-width
 * travel before each one:
 *   next z higher  → Z first, then XY
 *   next z lower   → XY first, then Z
 * Same z → XY only.
 */

import { Arc, Block, Seq, asBlock, composeInto, pose3 } from "./blocks.js";
import { line } from "./connector.js";

export class Place extends Block {
  /** @param {Block} of @param {Array|object} at [x, y, θ, z] */
  constructor(of, at, fields = {}) {
    super("place", fields);
    this.of = asBlock(of);
    this.at = pose3(at);
  }

  computeInterface(ctx) {
    return this.of.interface(ctx);
  }

  *arcs(ctx = {}) {
    yield* this.of.arcs(ctx);
  }
}

export function place(block, at) {
  return new Place(block, at);
}

/**
 * Sequence of placed parts. Inserts travels between them.
 * @param {Array<Place|{block: Block, at: Array}>} items
 * @param {{start?: Array}} [opts]
 */
export function arrange(items, opts = {}) {
  const places = items.map((it) =>
    it instanceof Place ? it : new Place(it.block || it.of, it.at),
  );
  return new Arrange(places, pose3(opts.start));
}

class Arrange extends Block {
  constructor(places, start) {
    super("arrange");
    this.places = places;
    this.start = start;
    this._pose = [0, 0, 0, 0];
    this._tmp = [0, 0, 0, 0];
  }

  computeInterface(ctx) {
    let acc = { dx: 0, dy: 0, dtheta: 0, dz: 0 };
    const pose = this.start.slice();
    for (const pl of this.places) {
      const target = pl.at;
      const travel = {
        dx: target[0] - pose[0],
        dy: target[1] - pose[1],
        dtheta: target[2] - pose[2],
        dz: target[3] - pose[3],
      };
      acc = composeInto(acc, acc, travel);
      const child = pl.of.interface(ctx);
      acc = composeInto(acc, acc, child);
      pose[0] = target[0] + child[0];
      pose[1] = target[1] + child[1];
      pose[2] = target[2] + child[2];
      pose[3] = target[3] + child[3];
    }
    return acc;
  }

  *arcs(ctx = {}) {
    const pose = this.start.slice();
    const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0 };
    const row = [0, 0, extra];
    for (const pl of this.places) {
      const target = pl.at;
      yield* this._travel(pose, target, extra, row);
      // child arcs are relative; the walker continues from the pose we just reached
      yield* pl.of.arcs(ctx);
      const child = pose3(pl.of.interface(ctx));
      composeInto(this._tmp, target, child);
      pose[0] = this._tmp[0];
      pose[1] = this._tmp[1];
      pose[2] = this._tmp[2];
      pose[3] = this._tmp[3];
    }
  }

  /**
   * Zero-width travel. Z-up goes vertical first; Z-down goes horizontal first.
   */
  *_travel(from, to, extra, row) {
    const dz = to[3] - from[3];
    const xy = Math.hypot(to[0] - from[0], to[1] - from[1]) > 1e-9
      || Math.abs(to[2] - from[2]) > 1e-9;
    const up = dz > 1e-9;

    if (up && Math.abs(dz) > 1e-9) yield* this._z(dz, extra, row);
    if (xy) yield* line(from, [to[0], to[1], to[2], from[3]], { width: 0 }).arcs();
    if (!up && Math.abs(dz) > 1e-9) yield* this._z(dz, extra, row);
  }

  *_z(dz, extra, row) {
    extra.width = 0;
    extra.dw = 0;
    extra.hl = 0;
    extra.dhl = 0;
    extra.dz = dz;
    row[0] = 0;
    row[1] = 0;
    row[2] = extra;
    yield row;
  }
}

/** Plate-center pose for a block, given a plate size (default 200). */
export function plateCenter(block, plate = 200) {
  const b = asBlock(block).bound();
  return [plate / 2 - b.cx, plate / 2 - b.cy, 0, 0];
}
