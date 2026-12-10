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

/* ------------------------------------------------------------------------- *
 * v98: stack — parts printed one after the other in ONE frame.
 * ------------------------------------------------------------------------- */

/**
 * Part interface (duck-typed; only arcs() is required):
 *   arcs(ctx)      rows [s, dθ, extra], starting at the frame origin [0, 0, 0]
 *   startPose()    [x, y, θ, z] where its rows start; z null = it starts at the z it is given
 *                  (default [0, 0, 0, null])
 *   endPose(z)     [x, y, θ, z] after its last row, for start height z (default: interface(), z + dz)
 *   zRange(z)      [zlo, zhi] (default [z, endPose(z)[3]])
 * Poses come from the parts directly (no walk of their rows), e.g. SpineBrickwork: the outline's end at
 * z = z1; Helix: the outline's end at z + H.
 */
function partStart(p) {
  if (typeof p.startPose === "function") return p.startPose();
  return [0, 0, 0, null];
}
function partEnd(p, z, ctx) {
  if (typeof p.endPose === "function") return p.endPose(z);
  const i = pose3(p.interface(ctx));
  return [i[0], i[1], i[2], z + i[3]];
}
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * Pen-up move from `from` to `to` ([x, y, θ, z], θ compared mod 2π): Z up first, turn, line, turn,
 * Z down last; extra.z is absolute. Nothing at all when it has zero length, no turn and no Z change.
 * `from` is moved to `to` (its θ by the wrapped turn).
 */
export function* moveTo(from, to, extra, row) {
  const zFrom = from[3], zTo = to[3] == null ? zFrom : to[3];
  const up = zTo > zFrom + 1e-9, down = zTo < zFrom - 1e-9;
  extra.width = 0; extra.dw = 0; extra.hl = 0; extra.dhl = 0; extra.dz = 0;
  extra.speed = undefined;
  extra.z = up ? zTo : zFrom;
  row[2] = extra;
  if (up) { row[0] = 0; row[1] = 0; yield row; }
  const c = Math.cos(from[2]), s = Math.sin(from[2]);
  const dx = to[0] - from[0], dy = to[1] - from[1];
  const rx = c * dx + s * dy, ry = -s * dx + c * dy;
  const len = Math.hypot(rx, ry);
  const dh = wrapA(to[2] - from[2]);
  if (len > 1e-9) {
    const aim = Math.atan2(ry, rx);
    row[0] = 0; row[1] = aim; yield row;
    row[0] = len; row[1] = 0; yield row;
    row[0] = 0; row[1] = wrapA(dh - aim); yield row;
  } else if (Math.abs(dh) > 1e-12) {
    row[0] = 0; row[1] = dh; yield row;
  }
  from[0] = to[0]; from[1] = to[1]; from[2] += dh; from[3] = zTo;
  if (down) { extra.z = zTo; row[0] = 0; row[1] = 0; yield row; }
}

export class Stack extends Block {
  constructor(parts, fields = {}) {
    super("stack", fields);
    this.parts = parts.map((p) => asBlock(p));
  }

  /** [{start, end}] per part, each [x, y, θ, z], from the parts' own poses. */
  poses(ctx = {}) {
    const out = [];
    let z = 0;
    for (const p of this.parts) {
      const s = partStart(p).slice();
      if (s[3] == null) s[3] = z;
      const e = partEnd(p, s[3], ctx);
      out.push({ start: s, end: e });
      z = e[3];
    }
    return out;
  }

  startPose() {
    return this.parts.length ? partStart(this.parts[0]) : [0, 0, 0, null];
  }

  /** The stack starts at z 0 (a spine's z is absolute); the end of its last part. */
  endPose() {
    const P = this.poses();
    return P.length ? P[P.length - 1].end.slice() : [0, 0, 0, 0];
  }

  zRange() {
    let lo = Infinity, hi = -Infinity;
    for (const { start, end } of this.poses()) {
      lo = Math.min(lo, start[3], end[3]);
      hi = Math.max(hi, start[3], end[3]);
    }
    return lo <= hi ? [lo, hi] : [0, 0];
  }

  computeInterface(ctx) {
    const e = this.endPose();
    return { dx: e[0], dy: e[1], dtheta: e[2], dz: e[3] };
  }

  *arcs(ctx = {}) {
    const P = this.poses(ctx);
    const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, z: 0, speed: undefined };
    const row = [0, 0, extra];
    const cur = [0, 0, 0, 0];
    for (let i = 0; i < this.parts.length; i++) {
      if (i > 0) {
        const e = P[i - 1].end;
        cur[0] = e[0]; cur[1] = e[1]; cur[2] = e[2]; cur[3] = e[3];
        yield* moveTo(cur, P[i].start, extra, row);
      }
      yield* this.parts[i].arcs(ctx);
    }
  }
}

/** stack(a, b, …): see Stack. */
export function stack(...parts) {
  return new Stack(parts.flat());
}

/** Plate-center pose for a block, given a plate size (default 200). */
export function plateCenter(block, plate = 200) {
  const b = asBlock(block).bound();
  return [plate / 2 - b.cx, plate / 2 - b.cy, 0, 0];
}
