/**
 * Hingebot linear mesh (ported from hingebot.ipynb CELL 3 calcTangent and CELL 16).
 *
 * Each strand zig-zags between two parallel lines: lower line, left fillet,
 * common-tangent spoke, right fillet, upper line, then the return.
 * The notebook draws an unscaled 2D pattern of unit height; l1, r1, l2 and r2
 * keep those normalized units and `scale` converts them to mm. Each layer is
 * planar; strands travel between one another with the extruder off.
 *
 * Moddable XS / ESP32-safe: frozen defaults, fixed-field classes, streaming
 * generators with reused output rows, radians internally.
 */

import { Block } from "./blocks.js";

const TAU = 2 * Math.PI;

export const LINEAR_MESH_DEFAULTS = Object.freeze({
  l1: 0.15,
  r1: 0.1,
  l2: 0.15,
  r2: 0.1,
  strands: 5,
  repeats: 2,
  scale: 10,
  layers: 5,
  hl: 0.2,
  ew: 0.5,
});

function wrap(a) {
  let d = a % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d <= -Math.PI) d += TAU;
  return d;
}

/** Common internal tangent of circles (c1, r1) and (c2, r2) (Python calcTangent).
 *  Writes [t1x, t1y, t2x, t2y] and returns out. */
export function calcTangent(c1x, c1y, r1, c2x, c2y, r2, out = [0, 0, 0, 0]) {
  const dx = c2x - c1x, dy = c2y - c1y;
  const lcc = Math.hypot(dx, dy);
  if (!(lcc > 0)) throw new RangeError("calcTangent: circle centers must be distinct");
  const cosphi = (r1 + r2) / lcc;
  if (Math.abs(cosphi) > 1) throw new RangeError("calcTangent: circles have no common internal tangent");
  const ex = dx / lcc, ey = dy / lcc;
  const px = -cosphi, py = Math.sqrt(1 - cosphi * cosphi);
  const ux = ex * px - ey * py, uy = ex * py + ey * px;
  out[0] = c1x - r1 * ux;
  out[1] = c1y - r1 * uy;
  out[2] = c2x + r2 * ux;
  out[3] = c2y + r2 * uy;
  return out;
}

function param(o, key) {
  const v = o[key] == null ? LINEAR_MESH_DEFAULTS[key] : Number(o[key]);
  if (!Number.isFinite(v)) throw new RangeError("linearMesh: " + key + " must be a finite number");
  return v;
}

/** First five normalized segments [length, angle] of the linear mesh (Python CELL 16 arcs[:5]). */
export function linearMeshArcs(opts = {}) {
  const o = opts || {};
  const l1 = param(o, "l1"), r1 = param(o, "r1"), l2 = param(o, "l2"), r2 = param(o, "r2");
  if (l1 < 0 || r1 < 0 || l2 < 0 || r2 < 0) throw new RangeError("linearMesh: l1, r1, l2, r2 must be >= 0");
  const t = calcTangent(l1, r1, r1, 1 - l2, 1 - r2, r2);
  const dx = t[2] - t[0], dy = t[3] - t[1];
  let phi = Math.atan2(dy, dx);
  if (phi < 0) phi += TAU;
  if (!(phi > 0 && phi < Math.PI)) throw new RangeError("linearMesh: spoke must rise from the lower line to the upper line");
  return [[l1, 0], [r1 * phi, phi], [Math.hypot(dx, dy), 0], [r2 * phi, -phi], [l2, 0]];
}

/** Total length of an arc chain [[length, angle], ...] (Python SegmentsLength). */
export function segmentsLength(segs) {
  let s = 0;
  for (let i = 0; i < segs.length; i++) s += segs[i][0];
  return s;
}

/** Signed polygon area; pts are [x, y, ...] rows (Python polygonArea). */
export function polygonArea(pts) {
  const n = pts.length;
  let a = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
  return 0.5 * a;
}

/** Signed area of an arc chain closed by a chord back to its start (Python SegmentsArea). */
export function segmentsArea(segs) {
  let x = 0, y = 0, th = 0, a = 0;
  for (let i = 0; i < segs.length; i++) {
    const l = segs[i][0], da = segs[i][1];
    const h = da / 2;
    const chord = h === 0 ? l : l * Math.sin(h) / h;
    const nx = x + chord * Math.cos(th + h), ny = y + chord * Math.sin(th + h);
    a += x * ny - nx * y;
    if (da !== 0) {
      const r = l / da;
      a += r * r * (da - Math.sin(da));
    }
    x = nx; y = ny; th += da;
  }
  return 0.5 * a;
}

/** Separable trapezoidal blend; X and Y are [outside, inside, inside, outside] or null (Python CELL 68 calct). */
export function trapezoidBlend(x, y = 0, X = null, Y = null) {
  let t = 1;
  if (X != null) {
    if (x < X[0] || x > X[3]) return 0;
    if (x < X[1]) t = (x - X[0]) / (X[1] - X[0]);
    else if (x >= X[2]) t = (X[3] - x) / (X[3] - X[2]);
  }
  if (Y != null) {
    if (y < Y[0] || y > Y[3]) return 0;
    if (y < Y[1]) t *= (y - Y[0]) / (Y[1] - Y[0]);
    else if (y >= Y[2]) t *= (Y[3] - y) / (Y[3] - Y[2]);
  }
  return t;
}

export class LinearMesh extends Block {
  constructor(opts = {}, fields = {}) {
    super("linear-mesh", fields);
    const o = opts || {};
    this.strands = param(o, "strands");
    this.repeats = param(o, "repeats");
    this.layers = param(o, "layers");
    this.scale = param(o, "scale");
    this.hl = param(o, "hl");
    this.ew = param(o, "ew");
    if (!Number.isInteger(this.strands) || this.strands < 1) throw new RangeError("linearMesh: strands must be a positive integer");
    if (!Number.isInteger(this.repeats) || this.repeats < 1) throw new RangeError("linearMesh: repeats must be a positive integer");
    if (!Number.isInteger(this.layers) || this.layers < 1) throw new RangeError("linearMesh: layers must be a positive integer");
    if (!(this.scale > 0) || !(this.hl > 0) || !(this.ew > 0)) throw new RangeError("linearMesh: scale, hl and ew must be > 0");
    this.H = this.layers * this.hl;
    const half = linearMeshArcs(o);
    // Python: arcs = (arcs + arcs[-1::-1]) * 2
    this.chain = new Float64Array(20);
    for (let i = 0; i < 10; i++) {
      const s = half[i < 5 ? i : 9 - i];
      this.chain[2 * i] = s[0] * this.scale;
      this.chain[2 * i + 1] = s[1];
    }
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const chain = this.chain;
    const travelExtra = { width: 0, dw: 0, hl: 0, dhl: 0, z: 0 };
    const printExtra = { width: this.ew, dw: 0, hl: this.hl, dhl: 0, z: 0 };
    const travelRow = [0, 0, travelExtra];
    const printRow = [0, 0, printExtra];
    let x = 0, y = 0, th = 0;
    for (let layer = 0; layer < this.layers; layer++) {
      const z = (layer + 1) * this.hl;
      travelExtra.z = z;
      printExtra.z = z;
      for (let k = 0; k < this.strands; k++) {
        const sx = 2 * k / this.strands * this.scale;
        const dx = sx - x, dy = -y;
        const d = Math.hypot(dx, dy);
        if (d > 1e-12) {
          const h = Math.atan2(dy, dx);
          const turn = wrap(h - th);
          if (Math.abs(turn) > 1e-12) {
            travelRow[0] = 0; travelRow[1] = turn; yield travelRow;
          }
          travelRow[0] = d; travelRow[1] = 0; yield travelRow;
          th = h;
        }
        x = sx; y = 0;
        const startTurn = wrap(-th);
        if (Math.abs(startTurn) > 1e-12 || layer === 0 && k === 0) {
          travelRow[0] = 0; travelRow[1] = startTurn; yield travelRow;
        }
        th = 0;
        for (let rep = 0; rep < this.repeats; rep++) {
          for (let i = 0; i < 10; i++) {
            const l = chain[2 * i], da = chain[2 * i + 1];
            if (l === 0 && da === 0) continue;
            if (l === 0) {
              travelRow[0] = 0; travelRow[1] = da; yield travelRow;
            } else {
              printRow[0] = l; printRow[1] = da; yield printRow;
            }
            const half = da / 2;
            const chord = half === 0 ? l : l * Math.sin(half) / half;
            x += chord * Math.cos(th + half);
            y += chord * Math.sin(th + half);
            th += da;
          }
        }
      }
    }
  }
}

export function linearMesh(opts) {
  return new LinearMesh(opts);
}
