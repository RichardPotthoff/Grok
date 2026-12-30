/**
 * v118l: PolarSpokeMesh — experimental direct-pose spoke mesh (Richard's cylinder-coordinate idea).
 *
 * Same spoke topology as ProfiledSpokeMesh (outer rim -> spoke -> inner rim -> spoke -> ...), but every
 * rim / hub section between two spoke attachment points is built directly from samples of the polar
 * profiles rOuter(phi, z) / rInner(phi, z) instead of walking slices or fitting biarcs to headings:
 *
 *   method "arc"    (A) one circular arc through the start, middle and end samples of the section
 *   method "circle" (B) one eccentric circle per thread period (near-sinusoidal profile); each section is
 *                       the arc through that circle's start, middle and end samples
 *   method "biarc"  (C) the section is split into opts.sub pieces; each piece is a biarc through its
 *                       samples' positions with headings taken from the pieces' own arcs
 *
 * The attachment poses carry the heading of the approximating arc, so the small ATA fillet arcs at the
 * spoke ends absorb the heading difference to the exact profile. Existing classes are not changed.
 *
 * XS rules: no module-level mutable objects; fixed instance fields; scratch arrays created per arcs() run.
 */

import { biarcArcsInto } from "./biarc.js";
import { Arc, Ata, Block } from "./blocks.js";
import { SpokeMesh } from "./spoke-mesh.js";
import { ThreadShell } from "./brickwork.js";

const TAU = Math.PI * 2;

function wrapPi(a) {
  let d = a % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d <= -Math.PI) d += TAU;
  return d;
}

function polarValue(fn, phi, z) {
  const v = fn(phi, z);
  const r = Array.isArray(v) ? Number(v[0]) : Number(v);
  return Math.max(1e-4, r);
}

/** Heading of the polar curve r(phi) (derivative along the bead) at (phi, z). */
export function polarHeading(fn, phi, z, dzdphi) {
  const e = 1e-4;
  const rp = polarValue(fn, phi + e, z + e * dzdphi);
  const rm = polarValue(fn, phi - e, z - e * dzdphi);
  const r = polarValue(fn, phi, z);
  return phi + Math.PI / 2 - Math.atan2((rp - rm) / (2 * e), r);
}

/**
 * Circle through three points. Writes [cx, cy, R] into out and returns true, or false if collinear.
 */
function circle3(ax, ay, bx, by, cx, cy, out) {
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-12) return false;
  const a2 = ax * ax + ay * ay, b2 = bx * bx + by * by, c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  out[0] = ux; out[1] = uy; out[2] = Math.hypot(ax - ux, ay - uy);
  return true;
}

/**
 * v118l: method B — least-squares eccentric circle fitted to one period of a profile.
 * Fit in the (phase angle, r) plane: points (r cos a, r sin a), a = 2 pi u / P.
 */
export class EccentricCircleFit {
  constructor(profileFn, P) {
    this.P = P;
    const N = 720;
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0;
    for (let i = 0; i < N; i++) {
      const u = (i / N) * P;
      const a = (TAU * u) / P;
      const r = profileFn(u);
      const x = r * Math.cos(a), y = r * Math.sin(a), zz = x * x + y * y;
      sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
      sxz += x * zz; syz += y * zz; sz += zz;
    }
    // solve [sxx sxy sx; sxy syy sy; sx sy N] [A B C] = [sxz syz sz]; circle x^2+y^2 = A x + B y + C
    const m = [[sxx, sxy, sx, sxz], [sxy, syy, sy, syz], [sx, sy, N, sz]];
    for (let col = 0; col < 3; col++) {
      let piv = col;
      for (let r = col + 1; r < 3; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
      const tmp = m[col]; m[col] = m[piv]; m[piv] = tmp;
      for (let r = 0; r < 3; r++) {
        if (r === col) continue;
        const f = m[r][col] / m[col][col];
        for (let c = col; c < 4; c++) m[r][c] -= f * m[col][c];
      }
    }
    const A = m[0][3] / m[0][0], B = m[1][3] / m[1][1], C = m[2][3] / m[2][2];
    this.cx = A / 2; this.cy = B / 2;
    this.R = Math.sqrt(Math.max(0, C + this.cx * this.cx + this.cy * this.cy));
  }

  /** Radius of the fitted circle at axial phase u (outer intersection of the ray). */
  radiusAtU(u) {
    const a = (TAU * u) / this.P;
    const dx = Math.cos(a), dy = Math.sin(a);
    const b = this.cx * dx + this.cy * dy;
    const c = this.cx * this.cx + this.cy * this.cy - this.R * this.R;
    const disc = b * b - c;
    return b + Math.sqrt(Math.max(0, disc));
  }
}

export class PolarSpokeMesh extends Block {
  /**
   * opts: rOuter, rInner (functions of (phi, z)), H, hl, z0, n, m, rfo, rfi, gfo, gfi, wo, wi,
   *       method "arc" | "circle" | "biarc", sub (pieces per section for "biarc", default 3),
   *       circleOuter / circleInner: functions (phi, z) -> r of the eccentric-circle profile (method B).
   */
  constructor(opts = {}, fields = {}) {
    super("polarSpokeMesh", fields);
    const num = (v, d) => (v == null || !Number.isFinite(Number(v)) ? d : Number(v));
    this.rOuter = typeof opts.rOuter === "function" ? opts.rOuter : () => num(opts.rOuter, 12);
    this.rInner = typeof opts.rInner === "function" ? opts.rInner : () => num(opts.rInner, 6);
    this.H = num(opts.H, 12) > 0 ? num(opts.H, 12) : 12;
    this.hl = num(opts.hl, 0.2) > 0 ? num(opts.hl, 0.2) : 0.2;
    this.z0 = num(opts.z0, 0);
    this.n = Math.max(3, Math.round(num(opts.n, 17)));
    this.m = Math.max(3, Math.round(num(opts.m, 5)));
    this.rfo = Math.max(0, num(opts.rfo, 1));
    this.rfi = Math.max(0, num(opts.rfi, 0.5));
    this.gfo = num(opts.gfo, 0.5);
    this.gfi = num(opts.gfi, 0.5);
    this.wo = num(opts.wo, 0.75);
    this.wi = num(opts.wi, 0.55);
    this.p = num(opts.p, 1);
    this.method = opts.method === "circle" || opts.method === "biarc" ? opts.method : "arc";
    this.sub = Math.max(1, Math.round(num(opts.sub, 3)));
    this.cOuter = typeof opts.circleOuter === "function" ? opts.circleOuter : this.rOuter;
    this.cInner = typeof opts.circleInner === "function" ? opts.circleInner : this.rInner;
  }

  startPose() {
    const r = polarValue(this.method === "circle" ? this.cOuter : this.rOuter, 0, this.z0);
    return [r, 0, Math.PI / 2, this.z0];
  }

  computeInterface(_ctx) {
    return { dx: 0, dy: 0, dtheta: 0, dz: this.H };
  }

  *arcs(_ctx = {}) {
    const { n, m, H, hl, z0 } = this;
    const dphi = TAU / n;
    const zPerTurn = hl / m;
    const go = this.rfo * this.gfo;
    const gi = this.rfi * this.gfi;
    const nl = Math.max(1, Math.round(H / hl));
    const method = this.method;
    const sub = method === "biarc" ? this.sub : 1;

    const zRawOf = (phi) => (phi / TAU) * zPerTurn;
    const beadZ = (zr) => z0 + Math.min(Math.max(zr, 0), H);
    const beadHl = (zr) => Math.max(0, Math.min(hl, H, zr, H + hl - zr));
    const gapAng = (g, r) => Math.min(0.4 * dphi, g / Math.max(1, r));

    // section scratch: sample points (x, y), phi, z, hl and headings at piece boundaries
    const MAXP = 9;
    const sx = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const sy = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const sp = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const hd = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const cc = [0, 0, 0];
    const pO = [0, 0, 0, 0];
    const pI = [0, 0, 0, 0];
    const pM = [0, 0, 0, 0];
    const buf = [[0, 0, {}], [0, 0, {}], [0, 0, {}]];
    const bP0 = { x: 0, y: 0 }, bT0 = { x: 1, y: 0 }, bP1 = { x: 0, y: 0 }, bT1 = { x: 1, y: 0 }, bOut = { ok: false, s0: 0, d0: 0, s1: 0, d1: 0 };
    const spoke = new Ata();
    const pBiarc = this.p;
    let curTh = Math.PI / 2; // heading of the turtle after the last emitted row

    const row = (k, s, da, width, hlV, dhl, dz) => {
      const e = buf[k][2];
      e.width = width; e.dw = 0; e.hl = hlV; e.dhl = dhl; e.dz = dz;
      buf[k][0] = s; buf[k][1] = da;
    };

    // Sample the section [phiA, phiB] of profile fn into 2*sub+1 points (start, middle, end of each piece).
    const sampleSection = (fn, phiA, phiB) => {
      const cnt = 2 * Math.min(sub, (MAXP - 1) / 2);
      for (let j = 0; j <= cnt; j++) {
        const phi = phiA + ((phiB - phiA) * j) / cnt;
        const z = beadZ(zRawOf(phi));
        const r = polarValue(fn, phi, z);
        sp[j] = phi;
        sx[j] = r * Math.cos(phi);
        sy[j] = r * Math.sin(phi);
      }
      return cnt;
    };

    // Heading of the arc through samples j0, j0+1, j0+2 at sample j (j = j0 or j0+2).
    const arcHeading = (j0, j) => {
      const ax = sx[j0], ay = sy[j0], bx = sx[j0 + 1], by = sy[j0 + 1], cx = sx[j0 + 2], cy = sy[j0 + 2];
      const dir = sp[j0 + 2] >= sp[j0] ? 1 : -1;
      if (!circle3(ax, ay, bx, by, cx, cy, cc)) return Math.atan2(cy - ay, cx - ax);
      // travel direction: sign of the turn from A to C via the middle
      const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
      const sgn = cross >= 0 ? 1 : -1;
      const px = sx[j] - cc[0], py = sy[j] - cc[1];
      // tangent = sgn * left normal of radius
      return Math.atan2(sgn * px, -sgn * py) + (dir < 0 ? Math.PI : 0);
    };

    /**
     * Emit the rim section [phiA, phiB]. startHeading: heading the path arrives with (null = free).
     * Returns nothing; updates curTh. The section's own start heading is stored in hd[0].
     */
    const emitSection = function* (fn, phiA, phiB, width) {
      if (!(phiB > phiA + 1e-9)) return;
      const cnt = sampleSection(fn, phiA, phiB);
      const pieces = cnt / 2;
      for (let q = 0; q <= pieces; q++) hd[q] = arcHeading(Math.min(2 * q, cnt - 2), 2 * q);
      // heading continuity: turn in place if the arriving heading differs (only at the first section)
      const d0 = wrapPi(hd[0] - curTh);
      if (Math.abs(d0) > 1e-12) {
        row(0, 0, d0, width, beadHl(zRawOf(phiA)), 0, 0);
        curTh += d0;
        yield buf[0];
      }
      for (let q = 0; q < pieces; q++) {
        const j0 = 2 * q;
        const zA = beadZ(zRawOf(sp[j0])), zB = beadZ(zRawOf(sp[j0 + 2]));
        const hlA = beadHl(zRawOf(sp[j0])), hlB = beadHl(zRawOf(sp[j0 + 2]));
        if (method !== "biarc" || pieces === 1) {
          const ax = sx[j0], ay = sy[j0], cx = sx[j0 + 2], cy = sy[j0 + 2];
          const h0 = hd[q], h1 = hd[q + 1];
          const da = wrapPi(h1 - h0);
          let s;
          if (Math.abs(da) < 1e-9) s = Math.hypot(cx - ax, cy - ay);
          else {
            const R = ccRadius(j0);
            s = Math.abs(R * da);
          }
          row(0, s, da, width, 0.5 * (hlA + hlB), hlB - hlA, zB - zA);
          curTh += da;
          yield buf[0];
        } else {
          // biarc from sample j0 (heading hd[q]) to sample j0+2 (heading hd[q+1])
          const ax = sx[j0], ay = sy[j0], cx = sx[j0 + 2], cy = sy[j0 + 2];
          const h0 = hd[q];
          const dh = wrapPi(hd[q + 1] - h0);
          const dx = cx - ax, dy = cy - ay;
          const c = Math.cos(h0), s = Math.sin(h0);
          bP0.x = 0; bP0.y = 0; bT0.x = 1; bT0.y = 0;
          bP1.x = dx * c + dy * s; bP1.y = -dx * s + dy * c;
          bT1.x = Math.cos(dh); bT1.y = Math.sin(dh);
          biarcArcsInto(bP0, bT0, bP1, bT1, pBiarc, bOut);
          const dz = zB - zA, dhl = hlB - hlA;
          if (bOut.ok && Math.abs(bOut.d0) <= Math.PI && Math.abs(bOut.d1) <= Math.PI) {
            const t0 = Math.abs(bOut.s0) + Math.abs(bOut.s1);
            const f0 = t0 > 1e-12 ? Math.abs(bOut.s0) / t0 : 0.5;
            row(0, bOut.s0, bOut.d0, width, hlA + dhl * f0 * 0.5, dhl * f0, dz * f0);
            row(1, bOut.s1, bOut.d1, width, hlA + dhl * (f0 + (1 - f0) * 0.5), dhl * (1 - f0), dz * (1 - f0));
            curTh += bOut.d0 + bOut.d1;
            yield buf[0];
            yield buf[1];
          } else {
            const chord = Math.hypot(dx, dy);
            row(0, chord, 0, width, 0.5 * (hlA + hlB), dhl, dz);
            yield buf[0];
            const tail = wrapPi(dh - 0);
            row(1, 0, tail, width, hlB, 0, 0);
            curTh += tail;
            yield buf[1];
          }
        }
      }
    };

    const ccRadius = (j0) => {
      circle3(sx[j0], sy[j0], sx[j0 + 1], sy[j0 + 1], sx[j0 + 2], sy[j0 + 2], cc);
      return cc[2];
    };

    // Heading at the start / end of the section [phiA, phiB] (for the spoke attachment poses).
    const sectionHeading = (fn, phiA, phiB, atEnd) => {
      if (!(phiB > phiA + 1e-9)) {
        const z = beadZ(zRawOf(phiA));
        return polarHeading(fn, phiA, z, 0);
      }
      const cnt = sampleSection(fn, phiA, phiB);
      const pieces = cnt / 2;
      if (!atEnd) return arcHeading(0, 0);
      return arcHeading(cnt - 2, cnt);
    };

    const fillSpoke = function* (from, to, r0, r1, wFrom, wTo, hlFrom, hlTo) {
      const dist = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const sumR = Math.abs(r0) + Math.abs(r1);
      let eff0 = r0, eff1 = r1;
      if (sumR > 0.8 * dist && dist > 1e-6) {
        const sc = (0.8 * dist) / sumR;
        eff0 = r0 * sc; eff1 = r1 * sc;
      }
      spoke.init(from, to, eff0, eff1, Infinity);
      const kids = spoke.children;
      let total = 0;
      for (let j = 0; j < 3; j++) total += Math.abs(kids[j].s);
      const dz = to[3] - from[3];
      const dw = wTo - wFrom;
      const dhl = hlTo - hlFrom;
      let acc = 0;
      for (let j = 0; j < 3; j++) {
        const len = kids[j].s, da = kids[j].dtheta;
        if (Math.abs(len) < 1e-12 && Math.abs(da) < 1e-12) continue;
        const f = total > 1e-12 ? Math.abs(len) / total : 0;
        const fMid = total > 1e-12 ? (acc + Math.abs(len) * 0.5) / total : 0.5;
        row(j, len, da, dw ? wFrom + dw * fMid : 0.5 * (wFrom + wTo), dhl ? hlFrom + dhl * fMid : 0.5 * (hlFrom + hlTo), dhl * f, dz * f);
        buf[j][2].dw = dw * f;
        acc += Math.abs(len);
        curTh += da;
        yield buf[j];
      }
    };

    const fO = method === "circle" ? this.cOuter : this.rOuter;
    const fI = method === "circle" ? this.cInner : this.rInner;
    const evalR = (fn, phi) => polarValue(fn, phi, beadZ(zRawOf(phi)));
    const poseAt = (fn, phi, th, out) => {
      const zr = zRawOf(phi);
      const r = polarValue(fn, phi, beadZ(zr));
      out[0] = r * Math.cos(phi); out[1] = r * Math.sin(phi); out[2] = th; out[3] = beadZ(zr);
      return out;
    };

    let phiO = 0.5 * dphi;
    let phiI = ((m - 1) * 0.5) * dphi;

    // initial outer rim from phi = 0 to the first spoke departure
    let phiOEnd = Math.max(0, phiO - gapAng(go, evalR(fO, phiO)));
    curTh = sectionHeading(fO, 0, phiOEnd, false);
    yield* emitSection(fO, 0, phiOEnd, this.wo);

    for (let i = 0; i < n * (nl + 1); i++) {
      const phiODep = phiO - gapAng(go, evalR(fO, phiO));
      const phiIArr = phiI + gapAng(gi, evalR(fI, phiI));
      const phiINext = phiI + dphi;
      const phiIDep = phiINext - gapAng(gi, evalR(fI, phiINext));
      const phiOMid = phiO + (m - 1) * dphi;
      const phiOArr = phiOMid + gapAng(go, evalR(fO, phiOMid));
      const phiONext = phiO + m * dphi;
      const phiONextDep = phiONext - gapAng(go, evalR(fO, phiONext));

      // previous outer section ends at phiODep; its end heading
      const phiOPrevArr = i === 0 ? 0 : phiO - dphi + gapAng(go, evalR(fO, phiO - dphi));
      const thODep = sectionHeading(fO, phiOPrevArr, phiODep, true);
      const thIArr = sectionHeading(fI, phiIArr, phiIDep, false);
      poseAt(fO, phiODep, thODep, pO);
      poseAt(fI, phiIArr, thIArr, pI);
      yield* fillSpoke(pO, pI, this.rfo, -this.rfi, this.wo, this.wi, beadHl(zRawOf(phiODep)), beadHl(zRawOf(phiIArr)));

      yield* emitSection(fI, phiIArr, phiIDep, this.wi);

      const thIDep = sectionHeading(fI, phiIArr, phiIDep, true);
      const thOArr = sectionHeading(fO, phiOArr, phiONextDep, false);
      poseAt(fI, phiIDep, thIDep, pI);
      poseAt(fO, phiOArr, thOArr, pO);
      yield* fillSpoke(pI, pO, -this.rfi, this.rfo, this.wi, this.wo, beadHl(zRawOf(phiIDep)), beadHl(zRawOf(phiOArr)));

      yield* emitSection(fO, phiOArr, phiONextDep, this.wo);

      phiO = phiONext;
      phiI += m * dphi;
      if (zRawOf(phiO) > H + hl && zRawOf(phiI) > H + hl) break;
    }
  }
}

export function polarSpokeMesh(opts = {}) {
  return new PolarSpokeMesh(opts);
}

/**
 * v118l: polarThreadMesh(opts) — bolt (outer thread) or nut (inner thread) as a PolarSpokeMesh.
 * Thread defaults are the threadShell ISO defaults (M20 bolt).
 */
export const POLAR_THREAD_DEFAULTS = Object.freeze({
  kind: "bolt", method: "arc",
  majorDia: 18.95, pitch: 2.5, threadAngle: 60,
  majorFlat: 0.125, majorFillet: 0, minorFlat: 0, minorFillet: 0.144,
  starts: 1, leftHand: false,
  wall: 3, height: 12, hl: 0.2, width: 0.75,
  n: 17, m: 5, round: true, sub: 3,
});

export function polarThreadSpec(opts = {}) {
  const o = { ...POLAR_THREAD_DEFAULTS, ...opts };
  const nut = o.kind === "nut";
  // Round profile corners: a fillet smaller than half the extrusion width is raised to it (Richard: the
  // centerline radius must be at least half the extrusion width). ThreadShell fillets are fractions of the pitch.
  const fMin = o.round ? Math.max(0.5 * o.width / o.pitch, 0) : 0;
  const shell = new ThreadShell({
    majorDia: o.majorDia, pitch: o.pitch, threadAngle: o.threadAngle,
    majorFlat: o.majorFlat, majorFillet: Math.max(o.majorFillet, fMin), minorFlat: o.minorFlat, minorFillet: Math.max(o.minorFillet, fMin),
    starts: o.starts, leftHand: o.leftHand, height: o.height, hl: o.hl, width: o.width,
  });
  const exact = (phi, z) => shell.radiusAt(phi, z);
  // eccentric circle fitted to the rounded profile over one period
  const fit = new EccentricCircleFit((u) => shell.radiusAtU(u > shell.pitch / 2 ? shell.pitch - u : u), shell.pitch);
  const circle = (phi, z) => {
    const P = shell.pitch;
    let u = (z - shell.z0 - (shell.hand * shell.starts * P * phi) / TAU) % P;
    if (u < 0) u += P;
    return fit.radiusAtU(u);
  };
  const pi = shell.profileInfo();
  let rOuter, rInner, cOuter, cInner;
  if (nut) {
    rInner = exact; cInner = circle;
    const rOut = shell.rTip + 0.5 * o.width + Math.max(0.4, o.wall);
    rOuter = () => rOut; cOuter = rOuter;
  } else {
    rOuter = exact; cOuter = circle;
    const rIn = Math.max(0.8, shell.rValley - 0.5 * o.width - Math.max(0.4, o.wall));
    rInner = () => rIn; cInner = rInner;
  }
  return { o, shell, fit, exact, circle, rOuter, rInner, cOuter, cInner, nut, info: pi };
}

export function polarThreadMesh(opts = {}) {
  const s = polarThreadSpec(opts);
  const o = s.o;
  return new PolarSpokeMesh({
    rOuter: s.rOuter, rInner: s.rInner, circleOuter: s.cOuter, circleInner: s.cInner,
    H: o.height, hl: o.hl, n: o.n, m: o.m,
    wo: o.width, wi: Math.max(0.35, 0.75 * o.width),
    method: o.method === "biarc" ? "biarc" : o.method === "circle" ? "circle" : "arc",
    sub: o.sub,
    rfo: Math.max(0.5, 0.5 * o.width + 0.2), rfi: Math.max(0.4, 0.5 * o.width),
  });
}

/** v118m: one symmetric thread wave; SpokeMesh's outline walker repeats it. */
class ThreadWave extends Block {
  constructor(half) {
    super("threadWave");
    this.half = half;
  }
  *arcs() {
    const h = this.half, n = h.length;
    for (let i = 0; i < n; i++) yield h[i];
    for (let i = n - 1; i >= 0; i--) yield h[i];
  }
}

/** v118m: slicedThreadMesh(opts) — bolt or nut traced by slicing repeated ThreadShell waves.
 * Spokes are spaced by arc length. The symmetric wave is the same for either hand; the hand changes dPhi. */
export function slicedThreadMesh(opts = {}) {
  const s = polarThreadSpec({ ...opts, round: false });
  const o = s.o, shell = s.shell;
  const m = Math.max(3, Math.round(Number(o.m) || 5));
  const n = Math.max(3, Math.round(Number(o.n) || 17));
  let denom = Math.abs(shell.hand * shell.starts - o.hl / (m * shell.pitch));
  if (denom < 1e-6) denom = 1e-6;
  const dPhi = TAU / denom;
  const half = shell._halfWave(dPhi);
  shell.half = half;
  let L = 0;
  for (let i = 0; i < half.length; i++) L += 2 * Math.abs(half[i][0]);
  const wave = new ThreadWave(half);
  const waveStart = [shell.rValley, 0, Math.PI / 2];
  const other = s.nut ? s.rOuter(0, 0) : s.rInner(0, 0);
  const circle = new Arc(TAU * other, TAU);
  const circStart = [other, 0, Math.PI / 2];
  const Lturn = L * TAU / dPhi;
  const mesh = new SpokeMesh({
    ostart: s.nut ? circStart : waveStart, oline: s.nut ? circle : wave,
    istart: s.nut ? waveStart : circStart, iline: s.nut ? wave : circle,
    lturnO: s.nut ? 0 : Lturn, lturnI: s.nut ? Lturn : 0,
    H: o.height, hl: o.hl, n, m,
    wo: o.width, wi: Math.max(0.35, 0.75 * o.width),
    rfo: Math.max(0.5, 0.5 * o.width + 0.2), rfi: Math.max(0.4, 0.5 * o.width),
  });
  mesh.threadSurface = { H: mesh.H, rOuter: s.rOuter, rInner: s.rInner, wo: mesh.wo, wi: mesh.wi,
    startPose: () => mesh.ostart };
  return mesh;
}
