/**
 * Pose-to-pose connectors. Angles are radians.
 *
 * A pose is [x, y, θ, z?]. asPose also accepts a typed array or
 * {dx, dy, dtheta, dz} / {x, y, heading, z}, so a Block.interface()
 * result can be passed straight through.
 *
 * The returned block is in the start frame (origin, heading 0).
 * Its interface() equals the relative end pose. Gradient extras
 * (dz, dw, dhl) are carried on the arcs.
 */

import { Arc, Ata, Paint, Seq } from "./blocks.js";
import { computeBiarc, xy, Tθ } from "./biarc.js";

function num(v, d = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function wrap(a) {
  const t = Math.atan2(Math.sin(a), Math.cos(a));
  return t;
}

/** User-facing: any pose-like value to [x, y, θ, z]. */
export function asPose(p) {
  if (p == null) return [0, 0, 0, 0];
  if (typeof p.length === "number" && p.length >= 3 && typeof p[0] === "number") {
    return [num(p[0]), num(p[1]), num(p[2]), num(p[3])];
  }
  if (p && typeof p === "object") {
    const at = p.at || p.startPoint;
    return [
      num(p.dx ?? p.x ?? at?.[0]),
      num(p.dy ?? p.y ?? at?.[1]),
      num(p.dtheta ?? p.heading ?? p.h ?? p.startAngle),
      num(p.dz ?? p.z),
    ];
  }
  throw new Error("pose must be [x, y, θ, z?] or {dx, dy, dtheta, dz}");
}

function rel(from, to) {
  const a = asPose(from);
  const b = asPose(to);
  const th = -a[2];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  return [
    dx * Math.cos(th) - dy * Math.sin(th),
    dx * Math.sin(th) + dy * Math.cos(th),
    b[2] - a[2],
    b[3] - a[3],
  ];
}

export function paintOf(opts) {
  if (!opts) return null;
  const fields = {};
  let any = false;
  for (const key of ["stroke", "width", "dw", "hl", "dhl", "dz", "fill", "dash", "line"]) {
    if (opts[key] != null) {
      fields[key] = opts[key];
      any = true;
    }
  }
  return any ? fields : null;
}

function finish(block, extra) {
  return extra ? new Paint(block, extra) : block;
}

/** Turn, straight, turn. End pose matches exactly. */
export function line(from, to, extra) {
  const [rx, ry, dh] = rel(from, to);
  const len = Math.hypot(rx, ry);
  if (len < 1e-9) return finish(new Seq([new Arc(0, dh)]), paintOf(extra));
  const aim = Math.atan2(ry, rx);
  return finish(
    new Seq([new Arc(0, aim), new Arc(len, 0), new Arc(0, wrap(dh - aim))]),
    paintOf(extra),
  );
}

/** G1 biarc. p places the junction (default 1). End pose matches exactly. */
export function biarc(from, to, p = 1, extra) {
  const [rx, ry, dh] = rel(from, to);
  const hit = computeBiarc(xy([0, 0]), Tθ(0), xy([rx, ry]), Tθ(dh), { p: p ?? 1 });
  if (!hit || !hit.a0 || !hit.a1) throw new Error("biarc: no solution");
  return finish(
    new Seq([new Arc(hit.a0.s, hit.a0.Δθ), new Arc(hit.a1.s, hit.a1.Δθ)]),
    paintOf(extra),
  );
}

/**
 * Arc, tangent, arc. r0 and r1 are signed radii (positive = left).
 * rt curves the tangent: omitted, or ±Infinity, keeps it straight.
 * +0 uses rtmax and -0 uses rtmin, the extreme radii that still
 * touch both circles with every arc length positive.
 * Zero r0 and r1 is the straight line, so ata(a, b) is line(a, b).
 * undefined or ±Infinity for r0 or r1 means that side is straight;
 * rt is then the fillet radius between the straight sides.
 */
export function ata(from, to, r0, r1, rt, extra) {
  return new Ata().init(from, to, r0, r1, rt, extra);
}

/**
 * Arc-tangent-arc into a caller-supplied buffer.
 * Writes [s0, Δθ0, sm, Δθm, s1, Δθ1] and returns the buffer.
 * For the straight-tangent case (rt omitted or non-finite) this
 * allocates nothing. Other cases fall back to ata() and copy out.
 * @param {Array|Float64Array} buf length ≥ 6
 */
export function ataArcs(from, to, r0, r1, rt, buf) {
  if (!buf || buf.length < 6) buf = [0, 0, 0, 0, 0, 0];
  const block = ata(from, to, r0, r1, rt);
  let i = 0;
  for (const [s, da] of block.arcs()) {
    if (i >= 6) break;
    buf[i++] = s;
    buf[i++] = da;
  }
  while (i < 6) buf[i++] = 0;
  return buf;
}
