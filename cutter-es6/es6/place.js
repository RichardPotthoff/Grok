/**
 * v107: placement is seq + placeat. placeat([x, y, θ, z?], block) inside a seq travels (pen up) from the head's
 * actual position to that pose in the seq's own frame, aiming at pose ∘ block.start (block.start / startPose(),
 * see blocks.js), then prints the block:
 *   seq(placeat([60, 100, 0], primer), placeat([60, 100, 0], cutter))
 * is itself a relative block: place it again (rotated, translated) and it moves rigidly. The travel is
 * computed while the seq is walked (Seq._walkPlaced), from the pose tracked from the rows really emitted, so
 * blocks whose end is not known ahead of time (an early break) are fine.
 * place(block, pose) = placeat(pose, block); arrange(items) = seq(placeat, placeat, …) (kept so older scripts
 * still run; v105's Arrange composed its travels in the wrong frame). v106's goto is gone.
 */

import { Block, PlaceAt, Scale, Seq, asBlock, composeInto, placeat, pose3, startPoseOf, travelBlock } from "./blocks.js";
import { TurtlePathLengthArea } from "./turtle-graphics.js";

export { PlaceAt, placeat, startPoseOf, travelBlock };

/** placeat(at, block) */
export function place(block, at) {
  return placeat(at, block);
}

function invPose(a) {
  const c = Math.cos(a[2]), s = Math.sin(a[2]);
  return [-(c * a[0] + s * a[1]), -(-s * a[0] + c * a[1]), -a[2], 0];
}

/**
 * Compatibility: a seq of placeat children. items: place(b, at) results, or {block|of, at}.
 * opts.start: the absolute pose the walk starts from (targets are absolute).
 */
export function arrange(items, opts = {}) {
  const st = opts.start ? pose3(opts.start) : null;
  const kids = [];
  for (const it of items) {
    let at, b;
    if (it instanceof PlaceAt) {
      at = it.at; b = it.of;
    } else if (it && !(it instanceof Block) && (it.block || it.of)) {
      at = pose3(it.at); at[3] = it.at && it.at[3] != null ? it.at[3] : null; b = asBlock(it.block || it.of);
    } else {
      kids.push(asBlock(it));
      continue;
    }
    if (st) {
      const q = composeInto([0, 0, 0, 0], invPose(st), [at[0], at[1], at[2], 0]);
      at = [q[0], q[1], q[2], at[3]];
    }
    kids.push(new PlaceAt(at, b));
  }
  return new Seq(kids, { name: "arrange" });
}

/**
 * v106: {area, cx, cy, length} of a closed path, from its leaf rows (TurtlePathLengthArea: exact arcs).
 * area > 0 for a CCW outline. Pen-up rows are not part of an outline; do not pass a placed seq.
 */
export function centroid(block) {
  const segs = [];
  for (const r of asBlock(block).arcs()) segs.push([r[0], r[1] || 0]);
  const [length, area, , , c] = TurtlePathLengthArea(segs, 0);
  return { area, cx: c[0], cy: c[1], length };
}

/** v106: block scaled uniformly so |area| = targetArea (mm² in, mm² out: scale k = √(target / |area|)). */
export function scaleToArea(block, targetArea) {
  const b = asBlock(block);
  // v108b: the outline must be closed (largest example gap: cam inner line 1.4e-5 mm) ...
  const e = b.interface();
  const gap = Math.hypot(e[0], e[1]);
  if (gap > Math.max(1e-3, 1e-6 * b.length())) throw new RangeError("scaleToArea: outline is not closed (gap " + gap.toFixed(4) + " mm)");
  const a = Math.abs(b.area());
  // ... and have a non-zero area; otherwise it would scale by ~1e8 and exhaust memory
  if (!(a > 1e-9)) throw new RangeError("scaleToArea: outline area is near zero");
  if (!(targetArea > 0)) return b;
  return new Scale(b, Math.sqrt(targetArea / a));
}

/** v106: set part.start so placeat(target, part) puts the outline's centroid on the target; returns part. */
export function centerOn(part, outline) {
  const c = centroid(outline);
  part.start = [-c.cx, -c.cy, 0, null];
  return part;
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
