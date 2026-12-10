/**
 * ATA connectors built on the analytic intersect primitives.
 *
 * ataSigned(from, to, r0, rt, r1) — senses given by the signs of the radii
 *   (+ turns left, − turns right; ±Infinity is a straight side; rt = 0 is no fillet).
 *
 * ataBest(from, to, r0, rt, r1)   (v99; also ataBest(from, to, [r0, rt, r1]), the old form)
 *   Tries only the allowed combinations of turn directions and returns the one with the smallest
 *   total |Δθ| (the straightest connector): {block, curv, r0, rt, r1} with the chosen signed radii, or null.
 *   Each of r0, rt, r1 is a SPEC:
 *     Infinity / -Infinity   straight side (no choice)
 *     0                      no radius: a point (r0 / r1) or a sharp corner (rt)       (no choice)
 *     [a, b, …]              a list of SIGNED radii: exactly these are tried. The sign is the turn
 *                            direction (+ left, − right), the magnitude the radius for that direction:
 *                            [3, -5] = left turn with radius 3 or right turn with radius 5
 *                            [-3]    = right turn with radius 3 only (a single element fixes the direction)
 *     n (a plain number)     as before: radius |n| in BOTH directions, i.e. [n, -n]
 *   Only the listed combinations are tried, so 8 combinations become 4 (one spec with two entries and
 *   the others fixed), 2 or 1:
 *     ataBest(from, to, [-3, 1], Infinity, [-5, 1])    r0 right 3 or left 1, straight middle, r1 right 5 or left 1 (4 combos)
 *     ataBest(from, to, [1], 0, [-2])                  left 1, sharp middle, right 2 (1 combo)
 *     ataBest(from, to, [1, 0, 1])                     the old single-array form: a number each (8 combos)
 *   Use it to bound the bend radius per direction (offset paths do not fold over themselves) and to take
 *   the straightest connector among what is allowed. Two combos whose totals differ by less than 1e-9 are a
 *   tie: the earlier one in the order r0, rt, r1 and then the order of the list wins (deterministic, no
 *   flip on float noise).
 *
 * Tiny lengths are left as computed; the caller decides.
 *
 * ata(from, to, r0, r1, rt, extra) (v98) — the drawing REPL's ata, same arguments as connector.js ata:
 *   oo (undefined, ±Infinity) for r0 or r1 is a TRUE straight side. With a finite fillet rt ≠ 0 the
 *   line–fillet–arc, arc–fillet–line (and line–fillet–line) are solved directly: no 1e6 radius, no
 *   rt range scan, no flattening. Everything else (rt omitted, rt ±0 = rtmax / rtmin, all radii
 *   finite) is connector.js ata unchanged.
 */

import { Arc, Seq, Paint } from "./blocks.js";
import { asPose, ata as ataConnector, paintOf } from "./connector.js";
import { intersectCircleCircle, intersectCircleLine, intersectLineLine, isZero, isInf } from "./intersect.js";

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
  ];
}

function wrap(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/** Build one signed ATA. Returns Seq or null. Uses optional buf for intersects. */
export function ataSigned(from, to, r0, rt, r1, buf) {
  if (!buf) buf = new Float64Array(8);
  const [rx, ry, dh] = rel(from, to);

  // Both sides straight: line-line (sharp corner when rt ≈ 0)
  if (isInf(r0) && isInf(r1)) {
    return lineLine(rx, ry, dh, rt, buf);
  }

  // One or both finite — existing circle path (still approximate)
  const c0x = 0, c0y = isInf(r0) ? 0 : r0;
  const c1x = isInf(r1) ? rx : rx - r1 * Math.sin(dh);
  const c1y = isInf(r1) ? ry : ry + r1 * Math.cos(dh);

  const d0 = Math.abs(rt - (isInf(r0) ? 0 : r0));
  const d1 = Math.abs(rt - (isInf(r1) ? 0 : r1));

  let hits = 0;
  if (isInf(rt)) {
    // v99: straight middle (tangent line) between two finite signed arcs
    return isInf(r0) || isInf(r1) ? null : arcLineArc(rx, ry, dh, r0, r1);
  }
  // Mixed: one side is a line
  if (isInf(r0) || isInf(r1)) {
    // v99: a signed fillet between a straight side and an arc is solved directly (lineFilletArc / arcFilletLine)
    if (!isZero(rt) && Math.abs(rt) >= 1e-15) {
      const rf = isInf(r0) ? r1 : r0;
      if (isZero(rf)) return null;
      return isInf(r0) ? lineFilletArc(rx, ry, dh, rt, rf) : arcFilletLine(rx, ry, dh, rf, rt);
    }
    return circleLine(rx, ry, dh, r0, rt, r1, buf);
  }
  if (isZero(rt)) {
    hits = intersectCircleCircle(c0x, c0y, Math.abs(r0), c1x, c1y, Math.abs(r1), buf);
  } else {
    hits = intersectCircleCircle(c0x, c0y, d0, c1x, c1y, d1, buf);
  }
  if (!hits) return null;

  let best = null;
  for (let i = 0; i < hits; i++) {
    const mx = buf[i * 4];
    const my = buf[i * 4 + 1];
    const built = buildFromMiddle(mx, my, rt, rx, ry, dh, r0, r1, c0x, c0y, c1x, c1y);
    if (built && (!best || built.curv < best.curv)) best = built;
  }
  return best ? best.block : null;
}

/** Two directed lines, rt=0 → sharp corner.
 *  Lengths are the signed parameters returned by the intersection. */
function lineLine(rx, ry, dh, rt, buf) {
  if (!(isZero(rt) || Math.abs(rt) < 1e-15)) return null;
  const d0x = 1, d0y = 0;
  const d1x = Math.cos(dh), d1y = Math.sin(dh);
  const n = intersectLineLine(0, 0, d0x, d0y, rx, ry, d1x, d1y, buf);
  if (!n) return null;
  // buf[2] = signed distance along start line to junction
  // buf[3] = signed distance from junction to end pose along end heading
  return new Seq([
    new Arc(buf[2], 0),
    new Arc(0, wrap(dh)),
    new Arc(buf[3], 0),
  ]);
}

/** Circle vs line, rt=0 → direct intersection.
 *  Arc length is the signed center angle from the start point;
 *  line length is the signed parameter from the intersection. */
function circleLine(rx, ry, dh, r0, rt, r1, buf) {
  if (!(isZero(rt) || Math.abs(rt) < 1e-15)) return null;
  const startIsLine = isInf(r0);
  const R = startIsLine ? r1 : r0;
  const absR = Math.abs(R);
  const cx = startIsLine ? rx - R * Math.sin(dh) : 0;
  const cy = startIsLine ? ry + R * Math.cos(dh) : R;
  const lpx = startIsLine ? 0 : rx;
  const lpy = startIsLine ? 0 : ry;
  const ldx = startIsLine ? 1 : Math.cos(dh);
  const ldy = startIsLine ? 0 : Math.sin(dh);

  const n = intersectCircleLine(cx, cy, absR, lpx, lpy, ldx, ldy, buf);
  if (!n) return null;

  // v98: heading of the circle at the hit (point = c + R·(sin φ, −cos φ)); the arc turns from the
  // start heading 0 to φ (arc first) or from φ to dh (line first), the hinge takes up the rest.
  let best = null;
  for (let i = 0; i < n; i++) {
    const px = buf[i * 4], py = buf[i * 4 + 1];
    const tLine = buf[i * 4 + 3];                 // signed, 0 at the line’s reference point
    const phi = Math.atan2((px - cx) / R, -(py - cy) / R);
    let turn = wrap(startIsLine ? dh - phi : phi);
    if (R > 0 && turn < 0) turn += 2 * Math.PI;
    if (R < 0 && turn > 0) turn -= 2 * Math.PI;
    const sArc = R * turn;
    const hinge = wrap(startIsLine ? phi : dh - phi);
    // line reference is the end pose when the line is the end side,
    // so length from junction to end pose is -tLine
    const sLine = startIsLine ? tLine : -tLine;
    const curv = Math.abs(turn) + Math.abs(hinge);
    if (!best || curv < best.curv) best = { turn, sArc, sLine, curv, hinge };
  }
  if (!best) return null;
  return startIsLine
    ? new Seq([new Arc(best.sLine, 0), new Arc(0, best.hinge), new Arc(best.sArc, best.turn)])
    : new Seq([new Arc(best.sArc, best.turn), new Arc(0, best.hinge), new Arc(best.sLine, 0)]);
}

function buildFromMiddle(mx, my, rt, rx, ry, dh, r0, r1, c0x, c0y, c1x, c1y) {
  // tangent points: from middle center toward the end centers, scaled
  // For simplicity, compute the contact points.
  // Contact on start circle: direction from c0 to m, length |r0|
  const dx0 = mx - c0x, dy0 = my - c0y;
  const len0 = Math.hypot(dx0, dy0) || 1;
  const tx0 = c0x + (r0 / len0) * dx0 * Math.sign(r0 || 1); // rough
  const ty0 = c0y + (r0 / len0) * dy0 * Math.sign(r0 || 1);
  // This is approximate; a correct version normalizes properly for internal/external.
  // For the first trial we compute turns via angles.

  const phi0 = Math.atan2(ty0 - c0y, tx0 - c0x);
  const phi1 = Math.atan2(my - c1y, mx - c1x); // placeholder
  // Better angle-based construction (similar to existing buildCurve)
  const left0x = mx - c0x, left0y = my - c0y;
  const left1x = mx - c1x, left1y = my - c1y;
  const phi0b = Math.atan2(-left0x, left0y); // matches existing style
  const phi1b = Math.atan2(-left1x, left1y);
  const turn0 = wrap(phi0b); // will be adjusted by sign later
  const turnM = wrap(phi1b - phi0b);
  const turn1 = wrap(dh - phi1b);
  // force sign consistency with radius (positive r => positive turn for left)
  const t0 = r0 === 0 ? 0 : (r0 > 0 ? (turn0 < 0 ? turn0 + TAU : turn0) : (turn0 > 0 ? turn0 - TAU : turn0));
  const tm = rt === 0 ? 0 : (rt > 0 ? (turnM < 0 ? turnM + TAU : turnM) : (turnM > 0 ? turnM - TAU : turnM));
  const t1 = r1 === 0 ? 0 : (r1 > 0 ? (turn1 < 0 ? turn1 + TAU : turn1) : (turn1 > 0 ? turn1 - TAU : turn1));
  const s0 = r0 * t0;
  const sm = rt * tm;
  const s1 = r1 * t1;
  const block = new Seq([new Arc(s0, t0), new Arc(sm, tm), new Arc(s1, t1)]);
  // verify end pose roughly
  const got = block.interface();
  const err = Math.hypot(got[0] - rx, got[1] - ry) + Math.abs(wrap(got[2] - dh));
  if (err > 1e-4) return null; // temporary gate so we don't return garbage; caller can relax
  return { block, curv: Math.abs(t0) + Math.abs(tm) + Math.abs(t1), err };
}

const TAU = Math.PI * 2;

/** The allowed signed values of one spec (see the header). */
function specToChoices(spec) {
  if (Array.isArray(spec)) return spec.filter((v) => v != null);
  if (isZero(spec) || isInf(spec)) return [spec];
  if (typeof spec === "number") return [spec, -spec]; // both senses if only a magnitude is given
  return [1, -1];
}

/** Total |Δθ| of a block. */
function turnOf(block) {
  let curv = 0;
  for (const [, da] of block.arcs()) curv += Math.abs(da);
  return curv;
}

const TIE = 1e-9;

/** ataBest(from, to, r0, rt, r1) or the old form ataBest(from, to, [r0, rt, r1]); see the header. */
export function ataBest(from, to, ...rest) {
  let specs;
  if (rest.length === 0) specs = [1, 0, 1];
  else if (rest.length === 1) specs = Array.isArray(rest[0]) ? rest[0] : [rest[0], 0, 0];   // old form: one array of three specs
  else specs = rest;
  specs = [specs[0], specs[1] === undefined ? 0 : specs[1], specs[2] === undefined ? 0 : specs[2]];
  const choices = specs.map(specToChoices);
  let best = null;
  const buf = new Float64Array(8);
  for (const a of choices[0]) {
    for (const m of choices[1]) {
      for (const b of choices[2]) {
        const block = ataSigned(from, to, a, m, b, buf);
        if (!block) continue;
        const curv = turnOf(block);
        // v99: a later combo must be better by more than TIE (float noise must not flip the choice)
        if (!best || curv < best.curv - TIE) best = { block, curv, r0: a, rt: m, r1: b };
      }
    }
  }
  return best;
}

export function ataArcsBuf(from, to, r0, rt, r1, buf) {
  const block = ataSigned(from, to, r0, rt, r1);
  if (!block) return 0;
  let i = 0;
  for (const [s, da] of block.arcs()) {
    if (i + 1 >= (buf.length || 6)) break;
    buf[i++] = s;
    buf[i++] = da;
  }
  return i / 2;
}

/**
 * v99: arc – tangent line – arc with SIGNED radii (+ left, − right; 0 is a point). The line is tangent to both
 * circles with the circle centres on the sides the signs say: (c − P)·left = r for both circles, which gives
 * sin(b − φ) = (r1 − r0) / |c1 − c0| for the line heading φ (b = direction c0 → c1): two candidates.
 */
function arcLineArc(rx, ry, dh, r0, r1) {
  const c1x = rx - r1 * Math.sin(dh), c1y = ry + r1 * Math.cos(dh);
  const vx = c1x, vy = c1y - r0;
  const d = Math.hypot(vx, vy);
  const dr = r1 - r0;
  if (d < 1e-12 || Math.abs(dr) > d + 1e-9) return null;
  const alpha = Math.asin(Math.max(-1, Math.min(1, dr / d)));
  const base = Math.atan2(vy, vx);
  let best = null;
  for (const phi of [base - alpha, base - Math.PI + alpha]) {
    const turn0 = posTurn(phi, r0), turn1 = posTurn(dh - phi, r1);
    const s0 = r0 * turn0, s1 = r1 * turn1;
    if (s0 < -1e-9 || s1 < -1e-9) continue;
    const t0x = r0 * Math.sin(turn0), t0y = r0 * (1 - Math.cos(turn0));
    const lx = c1x + r1 * Math.sin(phi) - t0x, ly = c1y - r1 * Math.cos(phi) - t0y;
    const len = Math.hypot(lx, ly);
    if (len > 1e-8 && Math.abs(wrap(Math.atan2(ly, lx) - phi)) > 1e-4) continue;   // the line must run forward
    const cost = s0 + len + s1;
    if (best && cost >= best.cost) continue;
    const block = verified([new Arc(s0, turn0), new Arc(len, 0), new Arc(s1, turn1)], rx, ry, dh);
    if (block) best = { cost, block };
  }
  return best && best.block;
}

/* ------------------------------------------------------------------------- *
 * v98: the REPL ata (connector.js argument order).
 * ------------------------------------------------------------------------- */

function posTurn(delta, r) {
  let t = wrap(delta);
  if (r > 0 && t < 0) t += TAU;
  if (r < 0 && t > 0) t -= TAU;
  return Math.abs(t) < 1e-12 ? 0 : t;
}

function unitScaled(dx, dy, scale) {
  const len = Math.hypot(dx, dy);
  if (len < 1e-9 || Math.abs(scale) < 1e-9) return null;
  const k = Math.sign(scale) / len;
  return [dx * k, dy * k];
}

function verified(arcs, rx, ry, dh) {
  const block = new Seq(arcs);
  const got = block.interface();
  return Math.hypot(got[0] - rx, got[1] - ry) + Math.abs(wrap(got[2] - dh)) > 1e-6 ? null : block;
}

/** Straight start (heading 0 from the origin), fillet rt, end arc r1. The fillet centre (t, rt) is |rt − r1| from the end centre. */
function lineFilletArc(rx, ry, dh, rt, r1) {
  const c1x = rx - r1 * Math.sin(dh), c1y = ry + r1 * Math.cos(dh);
  const D = rt - r1, e = rt - c1y;
  const k2 = D * D - e * e;
  if (k2 < -1e-12) return null;
  const k = Math.sqrt(Math.max(0, k2));
  let best = null;
  for (const t of k > 1e-12 ? [c1x - k, c1x + k] : [c1x]) {
    if (t < -1e-9) continue;
    const left1 = unitScaled(t - c1x, rt - c1y, rt - r1);
    if (!left1) continue;
    const phi1 = Math.atan2(-left1[0], left1[1]);
    const turnM = posTurn(phi1, rt), turn1 = posTurn(dh - phi1, r1);
    const sm = rt * turnM, s1 = r1 * turn1;
    if (sm < -1e-9 || s1 < -1e-9) continue;
    const cost = Math.max(0, t) + sm + s1;
    if (best && cost >= best.cost) continue;
    const block = verified([new Arc(Math.max(0, t), 0), new Arc(sm, turnM), new Arc(s1, turn1)], rx, ry, dh);
    if (block) best = { cost, block };
  }
  return best && best.block;
}

/** Start arc r0, fillet rt, straight end (heading dh into (rx, ry)). The fillet centre is P + rt·left − s1·dir. */
function arcFilletLine(rx, ry, dh, r0, rt) {
  const cd = Math.cos(dh), sd = Math.sin(dh);
  const qx = rx - rt * sd, qy = ry + rt * cd - r0;   // P + rt·left − c0
  const D = rt - r0;
  const b = qx * cd + qy * sd;
  const disc = b * b - (qx * qx + qy * qy) + D * D;
  if (disc < -1e-12) return null;
  const r = Math.sqrt(Math.max(0, disc));
  let best = null;
  for (const s1 of r > 1e-12 ? [b - r, b + r] : [b]) {
    if (s1 < -1e-9) continue;
    const left0 = unitScaled(qx - s1 * cd, qy - s1 * sd, rt - r0);
    if (!left0) continue;
    const phi0 = Math.atan2(-left0[0], left0[1]);
    const turn0 = posTurn(phi0, r0), turnM = posTurn(dh - phi0, rt);
    const s0 = r0 * turn0, sm = rt * turnM;
    if (s0 < -1e-9 || sm < -1e-9) continue;
    const cost = s0 + sm + Math.max(0, s1);
    if (best && cost >= best.cost) continue;
    const block = verified([new Arc(s0, turn0), new Arc(sm, turnM), new Arc(Math.max(0, s1), 0)], rx, ry, dh);
    if (block) best = { cost, block };
  }
  return best && best.block;
}

/** The REPL's ata (see the header). Falls back to connector.js ata when there is no direct solution. */
export function ata(from, to, r0, r1, rt, extra) {
  if (rt && typeof rt === "object") {
    extra = rt;
    rt = extra.rt;
  }
  const i0 = r0 == null || !Number.isFinite(Number(r0));
  const i1 = r1 == null || !Number.isFinite(Number(r1));
  const R = Number(rt);
  if (i0 !== i1 && rt != null && Number.isFinite(R) && R !== 0) {
    const rf = Number(i0 ? r1 : r0);
    if (Math.abs(rf) > 1e-9) {
      const [rx, ry, dh] = rel(from, to);
      const block = i0 ? lineFilletArc(rx, ry, dh, R, rf) : arcFilletLine(rx, ry, dh, rf, R);
      if (block) {
        const p = paintOf(extra);
        return p ? new Paint(block, p) : block;
      }
    }
  }
  return ataConnector(from, to, r0, r1, rt, extra);
}
