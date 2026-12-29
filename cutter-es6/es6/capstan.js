/**
 * Hingebot parametric Capstan design (ported from hingebot.ipynb CELL 20, 28, 30).
 *
 * Pipeline (same order as Python capstan()):
 *   1. raw annular spoke mesh: rim arc, rim fillet, spoke (split at spoke_midpoint),
 *      hub fillet, hub arc, mirrored; repeated around the circle, z from cumulative length.
 *   2a. calibrator: push the spoke midpoints radially out to the cable tunnel (R_tunnel).
 *   2b/2c. point_shiftor: round the tunnel openings at the bottom and at the top.
 *   3. calibrator: shaft countersink chamfer at bottom and top.
 *   4. rotor: helical mesh twist (mesh_twist_pitch).
 *   5. mesh_transformer: map the annulus between the shaft outline (O / D / DD, offset by
 *      hub squeeze-out + tolerance) and the circular outer wall, whose radial offset is the
 *      helical cable groove (groove_depth_pattern_factory: cable radius + 30 deg flanks,
 *      ramps and end chamfers).
 *   6. left_handed mirrors y; z clamped to z_top.
 *
 * The transformed points are streamed as straight turtle segments [len, 0, extra]
 * (Python outputs polylines), with extra.width / extra.hl per segment.
 *
 * Moddable XS / ESP32-safe: zero mutable module-level state, frozen defaults,
 * fixed-field classes, streaming generators, radians internally.
 */

import { Block } from "./blocks.js";
import { cooledArcs, layerCooling } from "./layer-cooling.js";

const TAU = 2 * Math.PI;

/** Default Capstan parameters from hingebot.ipynb CELL 30 (capstan_parameters). */
export const CAPSTAN_DEFAULTS = Object.freeze({
  // Mesh parameters
  n_spokes: 13,
  n_strands: 5,
  phi_rim: 0.160,
  r_fillet_rim: 0.060,
  phi_hub: 0.10,
  r_fillet_hub: 0.160,
  ew_rim: 1.0,
  ew_fillet_rim: 0.8,
  ew_spokes: 0.7,
  ew_fillet_hub: 0.5,
  ew_hub: 0.5,
  spoke_midpoint: 0.38,
  mesh_twist_pitch: -60.0,
  // Cable groove
  l_turn: 60.0,
  l_tot: 420.0,
  d_cable: 0.9,
  groove_pitch: 1.25,
  left_handed: false,
  n_cable_tunnels: 2,
  tunnel_pos: 0.5,
  // Shaft
  hub_squeezeout_factor: 2.0,
  shaft_type: "D",
  d_shaft: 5.0,
  D_key: 0.5,
  shaft_tolerance: 0.15,
  countersink_chamfer: 0.75,
  // Layering
  hl: 0.2,
  hl_start: 0.05,
  // Raw mesh resolution (Python Segments2Complex tol)
  tol: 0.003,
});

function pyMod(a, b) {
  return a - b * Math.floor(a / b);
}

function sinc(a) {
  return a === 0 ? 1 : Math.sin(a) / a;
}

/** Common tangent points of circles (c1, r1) and (c2, r2) (Python CELL 3 calcTangent). */
function calcTangent(c1x, c1y, r1, c2x, c2y, r2) {
  const dx = c2x - c1x, dy = c2y - c1y;
  const lcc = Math.hypot(dx, dy);
  const ex = dx / lcc, ey = dy / lcc;
  const cosphi = (r1 + r2) / lcc;
  const px = -cosphi, py = Math.sqrt(1 - cosphi * cosphi);
  // ec * phi
  const ux = ex * px - ey * py, uy = ex * py + ey * px;
  return [c1x - r1 * ux, c1y - r1 * uy, c2x + r2 * ux, c2y + r2 * uy];
}

/**
 * Arc-chain interpolator (Python CELL 8 arcChainInterpolator) for a closed chain.
 * t is the normalized arc length in [0, 1). eval(t, out) writes [x, y, tx, ty, L*t].
 */
export class ArcChainInterp {
  constructor(chain, p0x, p0y, a0x, a0y) {
    const n = chain.length;
    this.n = n;
    this.dl = new Float64Array(n);
    this.dang = new Float64Array(n);
    this.L = new Float64Array(n + 1);
    this.ln = new Float64Array(n + 1);
    this.ang = new Float64Array(n + 1);
    this.px = new Float64Array(n + 1);
    this.py = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      this.dl[i] = chain[i][0];
      this.dang[i] = chain[i][1];
      this.L[i + 1] = this.L[i] + chain[i][0];
      this.ang[i + 1] = this.ang[i] + chain[i][1];
    }
    const total = this.L[n];
    for (let i = 0; i <= n; i++) this.ln[i] = this.L[i] / total;
    for (let i = 0; i < n; i++) {
      const da = this.dang[i], dl = this.dl[i];
      const h = this.ang[i] + da / 2;
      const m = sinc(da / 2) * dl;
      this.px[i + 1] = this.px[i] + m * Math.cos(h);
      this.py[i + 1] = this.py[i] + m * Math.sin(h);
    }
    this.p0x = p0x; this.p0y = p0y;
    this.a0x = a0x; this.a0y = a0y;
    this.length = total;
  }

  eval(t, out) {
    const ln = this.ln;
    const T = Math.floor(t);
    const tt = t - T;
    // index_frac: bisect_right(ln, tt, 1, len-1) - 1
    let lo = 1, hi = ln.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tt < ln[mid]) hi = mid; else lo = mid + 1;
    }
    const X = lo - 1;
    const den = ln[X + 1] - ln[X];
    const x = den !== 0 ? (tt - ln[X]) / den : 0;
    const da = this.dang[X];
    const m = sinc(da * x / 2) * this.dl[X] * x;
    const h = this.ang[X] + da * x / 2;
    let px = this.px[X] + m * Math.cos(h);
    let py = this.py[X] + m * Math.sin(h);
    // rotate by a0, translate by p0
    const rx = px * this.a0x - py * this.a0y;
    const ry = px * this.a0y + py * this.a0x;
    const ha = this.ang[X] + da * x;
    const tx = Math.cos(ha), ty = Math.sin(ha);
    out[0] = rx + this.p0x;
    out[1] = ry + this.p0y;
    out[2] = tx * this.a0x - ty * this.a0y;
    out[3] = tx * this.a0y + ty * this.a0x;
    out[4] = this.length * t;
    return out;
  }
}

/** Cosine blend of two [r, z] tool paths (Python CELL 28 alpha_blend). */
function alphaBlend(x, xs, xe, r0, z0, r1, z1, out) {
  const t = Math.max(0, Math.min(1, (x - xs) / (xe - xs)));
  const a = 0.5 + 0.5 * Math.cos(t * Math.PI);
  out[0] = a * r0 + (1 - a) * r1;
  out[1] = a * z0 + (1 - a) * z1;
}

/**
 * Helical cable groove depth pattern (Python CELL 28 groove_depth_pattern_factory).
 * depth(z, phi) returns the outer-wall radius of the groove tool at height z and angle phi (rad).
 */
export class GroovePattern {
  constructor(g) {
    this.phi0 = g.delta_phi_ramp_start - g.delta_phi_chamfer_transition - g.phi_center;
    this.phi1 = this.phi0 + g.delta_phi_chamfer_transition;
    this.phi2 = this.phi1 + g.delta_phi_ramp;
    this.phi3 = this.phi2 + g.delta_phi_helix;
    this.phi4 = this.phi3 + g.delta_phi_ramp;
    this.phi5 = this.phi4 + g.delta_phi_chamfer_transition;
    this.rChamfer = g.r_chamfer;
    this.zBottom = g.z_bottom;
    this.dzChamfer = g.dz_chamfer;
    this.rCableRamp = g.r_cable_ramp;
    this.zTop = g.z_top;
    this.rCirc = g.r_circ;
    this.rCable = g.r_cable;
    this.hRim = g.h_rim;
    this.groovePitch = g.groove_pitch;
    this.zHelixStart = g.z_helix_start;
    this.phiHelixStart = g.phi_helix_start;
    this.flank = g.groove_flank_angle;
    this.Rrim = g.R_rim;
    this._a = [0, 0];
    this._b = [0, 0];
  }

  /** Tool path [r, z] at unwrapped helix angle phi. */
  toolpath(phi, out) {
    const rc = this.rCable;
    let xs, xe, r0, z0, r1, z1;
    if (phi < this.phi2) {
      z0 = this.zBottom - this.dzChamfer;
      z1 = this.zBottom - rc;
      if (phi < this.phi0) { out[0] = this.rChamfer; out[1] = z0; return out; }
      if (phi < this.phi1) {
        xs = this.phi0; xe = this.phi1;
        r0 = this.rChamfer; r1 = this.rCableRamp;
      } else {
        xs = this.phi1; xe = this.phi2;
        r0 = this.rCableRamp; z0 = z1;
        r1 = this.rCirc; z1 = (phi - this.phi2) / TAU * this.groovePitch + this.hRim + rc;
      }
    } else if (phi < this.phi3) {
      out[0] = this.rCirc;
      out[1] = (phi - this.phi2) / TAU * this.groovePitch + this.hRim + rc;
      return out;
    } else {
      z0 = this.zTop + rc;
      z1 = this.zTop + this.dzChamfer;
      if (phi < this.phi4) {
        xs = this.phi3; xe = this.phi4;
        r0 = this.rCirc; z0 = (phi - this.phi2) / TAU * this.groovePitch + this.hRim + rc;
        r1 = this.rCableRamp; z1 = this.zTop + rc;
      } else if (phi < this.phi5) {
        xs = this.phi4; xe = this.phi5;
        r0 = this.rCableRamp; r1 = this.rChamfer;
      } else {
        out[0] = this.rChamfer; out[1] = z1; return out;
      }
    }
    alphaBlend(phi, xs, xe, r0, z0, r1, z1, out);
    return out;
  }

  /** Groove tool profile: radial offset of the cable cross-section at vertical distance dz. */
  tool(dz) {
    const r = this.rCable, a = this.flank;
    if (Math.abs(dz) > r * Math.cos(a)) return Math.abs(dz) / Math.tan(a) - r / Math.sin(a);
    return -Math.sqrt(Math.max(0, r * r - dz * dz));
  }

  phiGroove(z) {
    return (z - this.zHelixStart) / this.groovePitch * TAU + this.phiHelixStart;
  }

  depth(z, phi) {
    const A = this._a, B = this._b;
    const iGroove = Math.floor((this.phiGroove(z) - Math.PI) / TAU);
    let phi1 = pyMod(phi, TAU) + iGroove * TAU;
    this.toolpath(phi1, A);
    let dz1 = A[1] - z;
    const half = this.groovePitch / 2;
    if (Math.abs(dz1) <= half) return A[0] + this.tool(dz1);
    let phi2 = phi1 + TAU;
    this.toolpath(phi2, B);
    let dz2 = B[1] - z;
    if (Math.abs(dz2) <= half) return B[0] + this.tool(dz2);
    let guard = 0;
    while (dz1 > 0 && guard++ < 10000) {
      B[0] = A[0]; B[1] = A[1]; dz2 = dz1;
      phi2 = phi1;
      phi1 -= TAU;
      this.toolpath(phi1, A);
      dz1 = A[1] - z;
    }
    guard = 0;
    while (dz2 < 0 && guard++ < 10000) {
      A[0] = B[0]; A[1] = B[1]; dz1 = dz2;
      phi1 = phi2;
      phi2 += TAU;
      this.toolpath(phi2, B);
      dz2 = B[1] - z;
    }
    return Math.min(B[0] + this.tool(dz2), A[0] + this.tool(dz1), this.Rrim);
  }
}

/** Radial mesh calibrator (Python CELL 20), applied in place to pt = [x, y, z, ew]. */
class RadialCalibrator {
  constructor(rRef, drOffset, fOffset) {
    this.rRef = rRef;
    this.drOffset = drOffset;
    this.fOffset = fOffset;
    this.compScale = 0.5 + 1.0 / (2.0 - 1.0); // mesh_compression = 2
  }

  apply(pt) {
    let dr = this.drOffset;
    const x = pt[0], y = pt[1];
    const r = Math.hypot(x, y);
    if (!(r > 0)) return;
    const cs = this.compScale;
    let rMax, rMin;
    if (this.fOffset !== null) {
      let phi = Math.atan2(y, x) / TAU;
      phi = pyMod(phi, 1);
      dr += this.fOffset(pt[2], phi);
    }
    const adr = Math.abs(dr);
    rMax = this.rRef + dr * 0.5 + adr * cs;
    rMin = this.rRef + dr * 0.5 - adr * cs;
    if (r > rMax || r < rMin) return;
    const ux = x / r, uy = y / r;
    // r_rigid_min == r_rigid_max == rRef (dr_rigid = 0): strict interior is empty
    if (r > this.rRef) {
      const denom = rMax - this.rRef;
      if (denom !== 0) {
        const t = (rMax - r) / denom;
        const rn = rMax - t * (rMax - (dr + this.rRef));
        pt[0] = rn * ux; pt[1] = rn * uy;
      }
      return;
    }
    const denom = this.rRef - rMin;
    if (denom !== 0) {
      const t = (r - rMin) / denom;
      const rn = rMin + t * ((dr + this.rRef) - rMin);
      pt[0] = rn * ux; pt[1] = rn * uy;
    }
  }
}

/**
 * Derived Capstan geometry from parameters (exact match to Python CELL 30 locals).
 */
export function capstanGeometry(opts = {}) {
  const p = Object.assign({}, CAPSTAN_DEFAULTS, opts);
  const g = {};
  const num = (k) => Number(p[k]);
  g.n_spokes = Math.max(3, Math.round(num("n_spokes")));
  g.n_strands = Math.max(1, Math.round(num("n_strands")));
  g.phi_rim = num("phi_rim");
  g.r_fillet_rim = num("r_fillet_rim");
  g.phi_hub = num("phi_hub");
  g.r_fillet_hub = num("r_fillet_hub");
  g.ew_rim = num("ew_rim");
  g.ew_fillet_rim = num("ew_fillet_rim");
  g.ew_spokes = num("ew_spokes");
  g.ew_fillet_hub = num("ew_fillet_hub");
  g.ew_hub = num("ew_hub");
  g.spoke_midpoint = num("spoke_midpoint");
  g.mesh_twist_pitch = num("mesh_twist_pitch");
  g.l_turn = num("l_turn");
  g.l_tot = num("l_tot");
  g.d_cable = num("d_cable");
  g.groove_pitch = num("groove_pitch");
  g.left_handed = !!p.left_handed;
  g.n_cable_tunnels = Math.round(num("n_cable_tunnels"));
  g.tunnel_pos = num("tunnel_pos");
  g.hub_squeezeout_factor = num("hub_squeezeout_factor");
  g.shaft_type = String(p.shaft_type || "D").toUpperCase();
  g.d_shaft = num("d_shaft");
  g.D_key = num("D_key");
  g.shaft_tolerance = num("shaft_tolerance");
  g.countersink_chamfer = num("countersink_chamfer");
  g.hl = num("hl") > 0 ? num("hl") : 0.2;
  g.hl_start = num("hl_start");
  g.tol = num("tol") > 0 ? num("tol") : 0.003;

  const n = g.n_spokes;
  g.r_cable = g.d_cable / 2;
  g.r_circ = Math.sqrt(g.l_turn * g.l_turn - g.groove_pitch * g.groove_pitch) / TAU;
  g.r_shaft = g.d_shaft / 2;
  g.h_rim = 2.0 * g.d_cable;
  g.R_rim = g.r_circ + g.r_cable;
  g.r_cable_ramp = g.r_circ - g.d_cable - g.ew_rim;
  g.phi_offset_channel2 = g.n_cable_tunnels !== 2 ? 0 : Math.floor(n / 2) / n * TAU;
  g.dz_chamfer = 1.75 * g.d_cable;
  g.r_chamfer = g.r_cable_ramp;
  g.groove_flank_angle = 30 * Math.PI / 180;
  g.delta_phi_ramp_start = 1.5 * TAU / n;
  g.delta_phi_ramp = Math.PI / 2;
  g.delta_phi_chamfer_transition = Math.PI / 16;
  g.dz_ends = 2 * (g.h_rim + g.r_cable);
  g.phi_ends = 2 * (g.delta_phi_ramp_start + g.delta_phi_ramp) + g.phi_offset_channel2;
  const dph = (g.l_tot / g.l_turn) * TAU;
  const mtp = g.mesh_twist_pitch;
  let nrot = (g.dz_ends * TAU + dph * g.groove_pitch - mtp * (g.phi_ends + dph)) / (-mtp * TAU);
  g.n_rot = Math.trunc(nrot + 1);
  g.delta_phi_helix = (-g.dz_ends * TAU - g.n_rot * mtp * TAU + g.phi_ends * mtp) / (g.groove_pitch - mtp);
  g.z_bottom = 0.0;
  g.z_top = g.z_bottom + g.delta_phi_helix / TAU * g.groove_pitch + g.dz_ends;
  g.z_helix_start = g.z_bottom + g.h_rim + g.r_cable;
  g.phi_helix_start = g.delta_phi_ramp_start + g.delta_phi_ramp;
  g.phi_center = 0.5 * TAU / n;
  g.phi_tot = TAU * g.n_strands;
  const ps2 = g.phi_spoke2 = g.phi_tot / (2 * n);
  g.R_hub = g.r_shaft;

  const R_rim = g.R_rim, R_hub = g.R_hub;
  const l1 = g.phi_rim * ps2 * R_rim, r1 = g.r_fillet_rim * ps2 * R_rim;
  const l2 = g.phi_hub * ps2 * R_hub, r2 = g.r_fillet_hub * ps2 * R_hub;
  const a1 = g.phi_rim * ps2, a2 = (1 - g.phi_hub) * ps2;
  const c1x = (R_rim - r1) * Math.sin(a1), c1y = -(R_rim - r1) * Math.cos(a1);
  const c2x = (R_hub + r2) * Math.sin(a2), c2y = -(R_hub + r2) * Math.cos(a2);
  const tg = calcTangent(c1x, c1y, r1, c2x, c2y, r2);
  const ltan = Math.hypot(tg[2] - tg[0], tg[3] - tg[1]);
  let phitan = pyMod(Math.atan2(tg[3] - tg[1], tg[2] - tg[0]), TAU);
  const half = [
    [l1, a1],
    [r1 * (phitan - a1), phitan - a1],
    [ltan * (1 - g.spoke_midpoint), 0],
    [ltan * g.spoke_midpoint, 0],
    [r2 * (phitan - a2), -phitan + a2],
    [l2, g.phi_hub * ps2],
  ];
  let lLayer = 0;
  for (let i = 0; i < 6; i++) lLayer += half[i][0];
  g.l_layer = lLayer * 2 * n;
  const arcs = half.concat(half.slice().reverse().map((a) => [a[0], a[1]]));
  const ewHalf = [g.ew_rim, g.ew_fillet_rim, g.ew_spokes, 0.5 * g.ew_spokes + 0.5 * g.ew_fillet_hub, g.ew_fillet_hub, g.ew_hub];
  g.arcs = arcs;
  g.arc_ew = ewHalf.concat(ewHalf.slice().reverse());

  // spoke midpoint radius: end of arcs[:3] from (R_rim, 0) heading +y
  {
    let x = R_rim, y = 0, hx = 0, hy = 1;
    for (let i = 0; i < 3; i++) {
      const l = arcs[i][0], da = arcs[i][1];
      if (da !== 0) {
        const r = l / da;
        const nx = hx * Math.cos(da) - hy * Math.sin(da);
        const ny = hx * Math.sin(da) + hy * Math.cos(da);
        // p += r * (n_new - n_old) rotated by -90? left normal of heading is (-hy, hx); arc: p += r*(left0 - left1)? 
        // standard: center = p + r * left; end = center - r * left_new
        x += r * (-hy) - r * (-ny);
        y += r * (hx) - r * (nx);
        hx = nx; hy = ny;
      } else {
        x += l * hx; y += l * hy;
      }
    }
    g.p_spokes_mid = [x, y];
    g.r_spokes_mid = Math.hypot(x, y);
  }
  g.R_tunnel = R_hub + g.tunnel_pos * (R_rim - R_hub);
  g.r_lead_in = g.h_rim + g.d_cable;

  // Shaft outline
  const rs = g.r_shaft;
  let shaft;
  if (g.shaft_type === "O") {
    shaft = [[rs * TAU, TAU]];
  } else {
    const kx = Math.sqrt(Math.max(0, rs * rs - (rs - g.D_key) * (rs - g.D_key)));
    const ky = rs - g.D_key;
    const ka = Math.atan2(ky, kx);
    const q = [[rs * ka, ka], [0, Math.PI / 2 - ka], [kx, 0]];
    let d = q.concat(q.slice().reverse().map((a) => [a[0], a[1]]));
    d = g.shaft_type === "DD" ? d.concat(d.map((a) => [a[0], a[1]])) : d.concat([[rs * Math.PI, Math.PI]]);
    shaft = d;
  }
  g.shaftOutline = shaft;
  g.inline_offset = 0.5 * g.ew_hub * g.hub_squeezeout_factor + g.shaft_tolerance / 2;
  g.inline = shaft.map((a) => [a[0] + a[1] * g.inline_offset, a[1]]);
  g.p0i = [R_hub + g.inline_offset, 0];
  return g;
}

/**
 * Parametric Hingebot Capstan block.
 * Streams straight segments compatible with gcodeLines, gcodeStats, Block.bound, placeat, and previews.
 */
export class Capstan extends Block {
  constructor(opts = {}, fields = {}) {
    super("capstan", fields);
    const g = capstanGeometry(opts);
    this.g = g;
    this.H = g.z_top;
    this.hl = g.hl;
    this.cooling = (opts && opts.cooling) || false;
    this.outlineInterp = new ArcChainInterp([[g.R_rim * TAU, TAU]], g.R_rim, 0, 0, 1);
    this.inlineInterp = new ArcChainInterp(g.inline, g.p0i[0], g.p0i[1], 0, 1);
    this.groove = new GroovePattern(g);
    const cs = g.countersink_chamfer, zb = g.z_bottom, zt = g.z_top;
    this._tunnelCal = new RadialCalibrator(g.r_spokes_mid, g.R_tunnel - g.r_spokes_mid, null);
    this._csCal = new RadialCalibrator(g.R_hub, 0, (z) => Math.max(0, cs - (z - zb), cs - 1.0 * (zt - z)));
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  /** point_shiftor (Python CELL 20) for one tunnel opening. */
  _shift(pt, p0x, p0y, tol, dang, dr, x) {
    const dx = pt[0] - p0x, dy = pt[1] - p0y;
    if (Math.hypot(dx, dy) > tol) return;
    const r0 = Math.hypot(pt[0], pt[1]);
    const a = dang * x;
    const c = Math.cos(a), s = Math.sin(a);
    const k = 1 + dr * x / r0;
    pt[0] = (p0x * c - p0y * s) * k;
    pt[1] = (p0x * s + p0y * c) * k;
  }

  /** Apply transformation stages 2a..5 to pt = [x, y, z, ew] (unclamped z). */
  transformPoint(pt) {
    const g = this.g;
    // 2a
    this._tunnelCal.apply(pt);
    // 2b bottom opening and 2c top opening
    const rl = g.r_lead_in;
    const tolS = (g.R_rim - g.R_hub) / 10;
    const drS = 0.4 * (g.R_rim - g.R_tunnel);
    let dang = 0.6 * TAU / g.n_spokes;
    let p0x = g.R_tunnel, p0y = 0;
    let dist = pt[2] - g.z_bottom;
    for (let i = 0; i < 2; i++) {
      const u = Math.min(Math.max(rl - dist, 0), rl);
      const x = 1.0 - Math.sqrt(Math.max(0, rl * rl - u * u)) / rl;
      this._shift(pt, p0x, p0y, tolS, dang, drS, x);
      if (i === 0) {
        const a2 = -2 * g.phi_center - g.phi_offset_channel2;
        p0x = g.R_tunnel * Math.cos(a2);
        p0y = g.R_tunnel * Math.sin(a2);
        dang = -dang;
        dist = g.z_top - pt[2];
      }
    }
    // 3 countersink
    this._csCal.apply(pt);
    // 4 helical twist: 1j ** (z / pitch * 4) = exp(i * z / pitch * 2 pi)
    if (g.mesh_twist_pitch !== 0) {
      const a = pt[2] / g.mesh_twist_pitch * TAU;
      const c = Math.cos(a), s = Math.sin(a);
      const x = pt[0], y = pt[1];
      pt[0] = x * c - y * s;
      pt[1] = x * s + y * c;
    }
    // 5 mesh_transformer
    const x = pt[0], y = pt[1];
    const rMesh = Math.hypot(x, y);
    let T = Math.atan2(y, x) / TAU;
    T = pyMod(T, 1);
    const o = this._o || (this._o = [0, 0, 0, 0, 0]);
    const q = this._q || (this._q = [0, 0, 0, 0, 0]);
    this.outlineInterp.eval(T, o);
    const off = g.R_rim - this.groove.depth(pt[2], o[4] / g.R_rim) + g.ew_rim / 2;
    // left normal of tangent = (-ty, tx)
    const pox = o[0] + (-o[3]) * off;
    const poy = o[1] + o[2] * off;
    this.inlineInterp.eval(T, q);
    const f = (rMesh - g.R_hub) / (g.R_rim - g.R_hub);
    pt[0] = q[0] + (pox - q[0]) * f;
    pt[1] = q[1] + (poy - q[1]) * f;
  }

  arcs(ctx = {}) {
    if (this.cooling) return cooledArcs(this, ctx);
    return this._uncooledArcs(ctx);
  }

  /** Per-layer cooling table: layerTiming volume/length + outer and inner outlines. */
  coolingTable(ctx = {}) {
    return layerCooling(this, ctx, this.cooling || true);
  }

  _coolingOutlines() {
    return new Float64Array(4);
  }

  _measureCoolingOutlines(z, measure, pt) {
    const g = this.g;
    const K = 128;
    for (let side = 0; side < 2; side++) {
      const r = side === 0 ? g.R_rim : g.R_hub;
      measure.begin();
      for (let i = 0; i < K; i++) {
        const a = (TAU * i) / K;
        pt[0] = r * Math.cos(a);
        pt[1] = r * Math.sin(a);
        pt[2] = z;
        pt[3] = side === 0 ? g.ew_rim : g.ew_hub;
        this.transformPoint(pt);
        measure.point(pt[0], g.left_handed ? -pt[1] : pt[1]);
      }
      measure.end(side === 0);
    }
  }

  *_uncooledArcs(_ctx = {}) {
    const g = this.g;
    const arcs = g.arcs, ew = g.arc_ew;
    const nA = arcs.length;
    const tol = g.tol;
    const zTop = g.z_top, hl = g.hl, hlStart = g.hl_start;
    const zStop = zTop + hl;

    const turnExtra = { width: 0, dz: 0 };
    const turnRes = [0, 0, turnExtra];
    const segExtra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0 };
    const segRes = [0, 0, segExtra];
    const pt = [0, 0, 0, 0];

    // Output pose
    let ox = 0, oy = 0, oth = 0, oz = 0;
    let havePrev = false;

    // Raw mesh state (Segments2Complex)
    let px = g.R_rim, py = 0, hx = 0, hy = 1;
    let L = 0;

    // Stream every emission directly from this generator; X = -1 is the initial point.
    let X = -1, i = 0, n = 0;
    let l = 0, vx = 0, vy = 0, cd = 1, sd = 0, r;
    let started = false;
    for (;;) {
      if (!started) started = true;
      else {
        if (X >= 0) {
          const nvx = vx * cd - vy * sd, nvy = vx * sd + vy * cd;
          vx = nvx; vy = nvy;
          const nhx = hx * cd - hy * sd, nhy = hx * sd + hy * cd;
          hx = nhx; hy = nhy;
          i++;
        }
        while (X < 0 || !(i < n)) {
          X++;
          if (X >= nA) X = 0;
          l = arcs[X][0]; const da = arcs[X][1];
          let dda;
          if (da !== 0) {
            r = l / da;
            let ll = l;
            if (r !== 0) {
              ll = r * da;
              const dl = 2 * Math.sqrt(Math.abs(2 * r * tol));
              n = Math.max(Math.trunc(Math.abs(6 * (da / TAU))), Math.floor(ll / dl) + 1);
            } else n = 1;
            dda = da / n;
            // v = (2 r sin(dda/2)) * rot(dda/2) * heading
            const m = 2 * r * Math.sin(dda / 2);
            const c = Math.cos(dda / 2), s = Math.sin(dda / 2);
            const ax = hx * c - hy * s, ay = hx * s + hy * c;
            vx = m * ax; vy = m * ay;
          } else {
            n = 1; dda = 0;
            vx = l * hx; vy = l * hy;
          }
          cd = Math.cos(dda); sd = Math.sin(dda);
          i = 0;
        }
        L += l / n;
        px += vx; py += vy;
      }
      let z = hl * L / g.l_layer + hlStart;
      if (z > zStop) return;
      pt[0] = px; pt[1] = py; pt[2] = z; pt[3] = ew[X < 0 ? nA - 1 : X];
      this.transformPoint(pt);
      if (g.left_handed) pt[1] = -pt[1];
      const zo = Math.min(z, zTop);
      const eh = Math.min(zo < hl + hlStart ? zo : hl, zTop - (zo - hl));
      if (!havePrev) {
        // travel from origin to the first point
        const d = Math.hypot(pt[0], pt[1]);
        if (d > 1e-12) {
          const h = Math.atan2(pt[1], pt[0]);
          if (Math.abs(h) > 1e-12) { turnExtra.dz = 0; turnRes[1] = h; yield turnRes; }
          segExtra.width = 0; segExtra.dw = 0; segExtra.hl = 0; segExtra.dhl = 0; segExtra.dz = zo;
          segRes[0] = d; segRes[1] = 0;
          yield segRes;
          oth = h;
        }
        ox = pt[0]; oy = pt[1]; oz = zo;
        havePrev = true;
      } else {
        const dx = pt[0] - ox, dy = pt[1] - oy;
        const d = Math.hypot(dx, dy);
        if (d > 1e-12) {
          const h = Math.atan2(dy, dx);
          let dth = (h - oth) % TAU;
          if (dth > Math.PI) dth -= TAU; else if (dth <= -Math.PI) dth += TAU;
          if (Math.abs(dth) > 1e-12) { turnExtra.dz = 0; turnRes[1] = dth; yield turnRes; }
          oth = h;
          segExtra.width = pt[3];
          segExtra.dw = 0;
          segExtra.hl = eh;
          segExtra.dhl = 0;
          segExtra.dz = zo - oz;
          segRes[0] = d; segRes[1] = 0;
          yield segRes;
          ox = pt[0]; oy = pt[1];
        }
        oz = zo;
      }
    }
  }
}

export function capstan(opts) {
  return new Capstan(opts);
}
