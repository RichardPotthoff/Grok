/**
 * Hingebot cable kinematics (pure math), ported from hinge_kinematics_test.py.
 *
 * Inverse: Cartesian (x, y) mm -> cable position of each capstan.
 * Forward: two capstan cable positions -> Cartesian (x, y), iterative.
 * A negative capstan radius means the capstan is on the other side of the cable.
 * Defaults are those of the Python test script (l_turn = 120 mm).
 *
 * Moddable XS / ESP32-safe: frozen defaults, fixed-field classes, caller-supplied
 * output arrays, no allocation in solver loops, radians internally.
 */

export const HINGE_KINEMATICS_DEFAULTS = Object.freeze({
  l_turn: 120,
  anchor_x: -350,
  anchor_y: 360,
  Lx: 500,
  Ly: 550,
});

/** Involute of a circle (Python evolvent). Writes [x, y] and returns out. */
export function evolvent(t, t0 = 0, r = 1, out = [0, 0]) {
  const a = t + t0;
  const c = Math.cos(a), s = Math.sin(a);
  out[0] = r * (c + t * s);
  out[1] = r * (s - t * c);
  return out;
}

/** Cosine of the angle opposite side c in triangle (c, a, b) (Python hinge sss). */
export function triangleCosine(c, a, b) {
  return (a * a + b * b - c * c) / (2 * a * b);
}

/** Intersection of two circles closest to the origin (Python intersect_circles). */
export function intersectCircles(c1x, c1y, r1, c2x, c2y, r2, out = [0, 0]) {
  const dx = c1x - c2x, dy = c1y - c2y;
  const dl = Math.sqrt(dx * dx + dy * dy);
  const cos1 = triangleCosine(r1, dl, r2);
  const s2 = 1 - cos1 * cos1;
  if (!(s2 >= 0)) throw new RangeError("intersectCircles: circles do not intersect or have coincident centers");
  const sin1 = Math.sqrt(s2);
  const rx = r2 * dx / dl, ry = r2 * dy / dl;
  let p1x = c2x + (rx * cos1 + ry * sin1);
  let p1y = c2y + (-rx * sin1 + ry * cos1);
  const p2x = c2x + (rx * cos1 - ry * sin1);
  const p2y = c2y + (rx * sin1 + ry * cos1);
  if (!(p1x * p1x + p1y * p1y < p2x * p2x + p2y * p2y)) {
    p1x = p2x; p1y = p2y;
  }
  out[0] = p1x; out[1] = p1y;
  return out;
}

/** One cable capstan centered at (cx, cy, cz), signed radius r, rod length L (Python stepper). */
export class CableCapstan {
  constructor(cx, cy, cz, r, L = 0) {
    if (![cx, cy, cz, r, L].every(Number.isFinite)) throw new RangeError("CableCapstan: parameters must be finite");
    if (r === 0) throw new RangeError("CableCapstan: radius must be nonzero");
    this.cx = cx;
    this.cy = cy;
    this.cz = cz;
    this.ang0 = Math.atan2(-cy, -cx);
    this.r = r;
    this.L = L;
  }

  /** Cable position (mm) for a tool at (x, y) (Python stepper.stepper_pos). */
  cablePosition(x, y) {
    const dx = this.cx - x, dy = this.cy - y;
    const q = dx * dx + dy * dy - this.r * this.r;
    if (!(q >= 0)) throw new RangeError("CableCapstan: point is inside the capstan or not finite");
    const ucl = Math.sqrt(q);
    let dlAng = Math.atan2(-dy, -dx) - this.ang0;
    if (dlAng < -Math.PI) dlAng += 2 * Math.PI;
    else if (dlAng > Math.PI) dlAng -= 2 * Math.PI;
    return this.r * (dlAng + Math.atan2(this.r, ucl)) + ucl;
  }

  /** Capstan rotation (radians) for a cable position. */
  cableAngle(cable) {
    return cable / this.r;
  }

  /** Absolute end point of the cable for a given unwound length; writes [x, y]. */
  cableEnd(sp, ucl, out) {
    const r = this.r;
    const t0 = sp / r + this.ang0 - (r < 0 || Object.is(r, -0) ? -Math.PI / 2 : Math.PI / 2);
    evolvent(-ucl / r, t0, Math.abs(r), out);
    out[0] += this.cx;
    out[1] += this.cy;
    return out;
  }
}

/** Two-capstan planar robot. forward() reuses its own scratch; use one instance per run. */
export class HingeKinematics {
  constructor(a = null, b = null) {
    const d = HINGE_KINEMATICS_DEFAULTS;
    const r = d.l_turn / (2 * Math.PI);
    this.a = a || new CableCapstan(d.anchor_x, r, 0, r, d.Lx);
    this.b = b || new CableCapstan(-r, d.anchor_y, 0, -r, d.Ly);
    this.iterations = 0;
    this.error = 0;
    this.converged = false;
    this._t = new Float64Array(6);   // tangent 0 x/y, tangent 1 x/y, unwound 0, unwound 1
    this._e0 = new Float64Array(2);
    this._e1 = new Float64Array(2);
    this._p = new Float64Array(2);
  }

  /** Inverse kinematics: writes the two cable positions [a, b] into out. */
  inverse(x, y, out = [0, 0]) {
    const a = this.a.cablePosition(x, y);
    const b = this.b.cablePosition(x, y);
    out[0] = a;
    out[1] = b;
    return out;
  }

  /** Cable position (mm) of capstan i (0: a, 1: b) for a tool at (x, y); equals inverse(x, y)[i]. */
  stepperPosition(i, x, y) {
    return (i === 0 ? this.a : this.b).cablePosition(x, y);
  }

  _cable(c, i, sp, x, y, end) {
    const cx = c.cx, cy = c.cy, r = c.r;
    const vx = x - cx, vy = y - cy;
    const q = vx * vx + vy * vy - r * r;
    if (!(q >= 0)) throw new RangeError("HingeKinematics.forward: guess is inside the capstan or not finite");
    const l = Math.sqrt(q);
    const d1x = vx * l - vy * r;
    const d1y = vx * r + vy * l;
    const m = Math.hypot(d1x, d1y);
    // -i * r * (d1 / m) = (r * d1y, -r * d1x) / m
    const t = this._t, j = 2 * i;
    t[j] = r * d1y / m + cx;
    t[j + 1] = -r * d1x / m + cy;
    // d1 * conjugate(-C) = d1 * (-cx + i*cy)
    const dx = d1x * -cx - d1y * cy;
    const dy = d1x * cy + d1y * -cx;
    const ucl = sp - r * Math.atan2(dy, dx);
    t[4 + i] = ucl;
    if (c.cableEnd === DEFAULT_CABLE_END) {
      evolvent(-ucl / r, sp / r + c.ang0 - (r < 0 || Object.is(r, -0) ? -Math.PI / 2 : Math.PI / 2), Math.abs(r), end);
      end[0] += cx; end[1] += cy;
    } else c.cableEnd(sp, ucl, end);
  }

  /** Forward kinematics (Python calc_pos): writes [x, y]. Check iterations, error and converged afterwards. */
  forward(spA, spB, guessX = 0, guessY = 0, out = [0, 0], maxIterations = 10, eps = 1e-6) {
    if (!Number.isFinite(spA) || !Number.isFinite(spB)) throw new RangeError("HingeKinematics.forward: cable positions must be finite");
    if (!Number.isInteger(maxIterations) || maxIterations < 1) throw new RangeError("HingeKinematics.forward: maxIterations must be a positive integer");
    const t = this._t, p = this._p, e0 = this._e0, e1 = this._e1;
    let x = guessX, y = guessY;
    this.converged = false;
    this.error = Infinity;
    this.iterations = 0;
    for (let j = 0; j < maxIterations; j++) {
      this._cable(this.a, 0, spA, x, y, e0);
      this._cable(this.b, 1, spB, x, y, e1);
      intersectCircles(t[0], t[1], t[4], t[2], t[3], t[5], p);
      x = p[0]; y = p[1];
      this.iterations = j + 1;
      this.error = Math.hypot(e0[0] - e1[0], e0[1] - e1[1]);
      if (this.error < eps) { this.converged = true; break; }
    }
    out[0] = x; out[1] = y;
    return out;
  }
}

// Subclass or instance overrides retain the public cableEnd implementation.
const DEFAULT_CABLE_END = CableCapstan.prototype.cableEnd;

/** Robot from anchor coordinates and capstan circumference (mm); anchors are measured to the cable tangent at the origin. */
export function anchorKinematics(anchorX = -350, anchorY = 350, lTurn = 60, lTurnY = lTurn) {
  if (!(lTurn > 0) || !(lTurnY > 0)) throw new RangeError("anchorKinematics: capstan circumferences must be > 0");
  if (anchorX === 0 || anchorY === 0 || !Number.isFinite(anchorX) || !Number.isFinite(anchorY))
    throw new RangeError("anchorKinematics: anchors must be finite and nonzero");
  let rx = lTurn / (2 * Math.PI), ry = lTurnY / (2 * Math.PI);
  if ((anchorX < 0) === (anchorY < 0)) rx = -rx;
  else ry = -ry;
  const a = new CableCapstan(anchorX, anchorY < 0 ? -Math.abs(rx) : Math.abs(rx), 0, rx);
  const b = new CableCapstan(anchorX < 0 ? -Math.abs(ry) : Math.abs(ry), anchorY, 0, ry);
  return new HingeKinematics(a, b);
}

export function hingeKinematics() {
  return new HingeKinematics();
}

/** Stream of inverse-kinematics samples along a polyline; points are [x, y, ...]. Yields a reused [x, y, cableA, cableB]. */
export function* streamInverse(kin, points, samplesPerSegment = 1) {
  if (!Number.isInteger(samplesPerSegment) || samplesPerSegment < 1) throw new RangeError("streamInverse: samplesPerSegment must be a positive integer");
  const row = [0, 0, 0, 0];
  const cable = [0, 0];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i === 0) {
      kin.inverse(p[0], p[1], cable);
      row[0] = p[0]; row[1] = p[1]; row[2] = cable[0]; row[3] = cable[1];
      yield row;
      continue;
    }
    const q = points[i - 1];
    for (let k = 1; k <= samplesPerSegment; k++) {
      const u = k / samplesPerSegment;
      const x = q[0] + (p[0] - q[0]) * u;
      const y = q[1] + (p[1] - q[1]) * u;
      kin.inverse(x, y, cable);
      row[0] = x; row[1] = y; row[2] = cable[0]; row[3] = cable[1];
      yield row;
    }
  }
}
