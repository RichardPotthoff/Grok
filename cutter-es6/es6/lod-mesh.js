/**
 * v108h: Level-of-detail (LOD) 3D mesh builders for render3D / ui.show3D (app-only, not in ESP32 flash).
 *
 * Three modes:
 *   "full"    — existing bead-by-bead tubeMesh (es6/gcode.js)
 *   "lines"   — color-coded 3D centerline (GL_LINES):
 *                 travel (width === 0)        -> sky/steel blue
 *                 wipe (width > 0, hl === 0)  -> bright amber/orange
 *                 extrusion (width > 0, hl>0) -> warm ivory, brightness scaled by width * hl
 *   "surface" — fast simplified outer-surface 3D shell:
 *                 SpineBrickwork: sweep cross-section outer envelope around the 2D outline
 *                 Helix (blade):  sweep tapered wall around the 2D outline
 *                 SpokeMesh:      extrude inner & outer walls + capped ring (skips internal spokes)
 *                 fallback:       centerline segments for other blocks (e.g. HotendPrimer)
 */

import { asBlock, composeInto, startPoseOf } from "./blocks.js";
import { printerDefaults, samePoint, stepPose, tubeMesh, gcodeLines, startMoveCount } from "./gcode.js";

export const LOD_MODES = ["full", "lines", "surface"];

export function normalizeLod(lod) {
  if (lod === "lines" || lod === "surface" || lod === "full") return lod;
  return "full";
}

function hideMethod(obj, name, fn) {
  Object.defineProperty(obj, name, { value: fn, enumerable: false, configurable: true, writable: true });
}

// ---- Color palette for "lines" mode ---------------------------------------------------------
export const TRAVEL_COLOR = [0.32, 0.68, 0.96];
export const WIPE_COLOR = [1.0, 0.56, 0.14];

/** Brightness-coded extrusion color from bead cross-sectional area (width * hl, mm²). */
export function extrudeColor(width, hl, areaRef = 0.15) {
  const area = Math.max(0, width * hl);
  const hi = Math.max(0.25, 1.6 * areaRef);
  const t = Math.min(1, Math.pow(area / hi, 0.7));
  const b = 0.28 + 0.72 * t;
  return [1.0 * b, 0.94 * b, 0.78 * b];
}

// ---- "lines" mode: color-coded 3D centerline ------------------------------------------------

/**
 * Sample block.arcs() into GL_LINES vertices (stride 6: x, y, z, r, g, b).
 * Optional startPose [x, y, th, z] transforms the local block into plate coordinates.
 */
export function centerlineMesh(block, printer = {}, startPose = null) {
  const b = asBlock(block);
  const p = printerDefaults(printer || {});
  const seg = p.seg || 1;
  const tol = p.tol || 0.05;
  const areaRef = (p.nominalWidth > 0 ? p.nominalWidth : (p.width || p.nozzle || 0.75)) * (p.layer || 0.2);

  const pose = startPose ? [startPose[0] || 0, startPose[1] || 0, startPose[2] || 0] : [0, 0, 0];
  let zCur = startPose && startPose[3] != null ? startPose[3] : 0;
  let lx = pose[0], ly = pose[1], lz = zCur;
  const verts = [];
  const moveEndIdx = [];
  const stats = { travel: 0, wipe: 0, extrude: 0 };

  for (const [s, da, extra] of b.arcs()) {
    const len = Math.abs(s);
    const travel = len < 1e-9 || (extra && extra.width === 0);
    const wMid = extra && extra.width != null ? extra.width : (p.width || p.nozzle || 0.4);
    const dw = extra && extra.dw != null ? extra.dw : 0;
    const hlMid = extra && extra.hl != null ? extra.hl : (p.layer || 0.2);
    const dhl = extra && extra.dhl != null ? extra.dhl : 0;
    const dz = extra && extra.dz != null ? extra.dz : 0;
    const zAbs = extra && extra.z != null ? extra.z : null;
    const zStart = zCur;

    let n = 1;
    if (!travel && Math.abs(da) > 1e-9 && len > 1e-9) {
      const nLen = Math.max(1, Math.ceil(len / seg - 1e-9));
      const r = Math.abs(s / da);
      const maxAlpha = r > 1e-6 ? Math.min(Math.PI / 8, 2 * Math.sqrt(Math.max(0, (2 * tol) / r))) : Math.PI / 8;
      const nAng = Math.max(1, Math.ceil(Math.abs(da) / maxAlpha));
      n = Math.max(nLen, nAng);
    }
    const ds = s / n;
    const dda = da / n;

    for (let i = 0; i < n; i++) {
      const t = (i + 1) / n;
      const w = wMid + (t - 0.5) * dw;
      const hl = Math.max(0, hlMid + (t - 0.5) * dhl);
      const x0 = pose[0], y0 = pose[1], z0 = zCur;
      stepPose(pose, ds, dda);
      const z1 = zAbs != null ? zAbs : zStart + dz * t;
      zCur = z1;
      const x1 = pose[0], y1 = pose[1];
      if (travel && samePoint(x1, y1, z1, lx, ly, lz)) continue;
      lx = x1; ly = y1; lz = z1;
      if (!samePoint(x0, y0, z0, x1, y1, z1)) {
        let col;
        if (travel) {
          col = TRAVEL_COLOR;
          stats.travel++;
        } else if (hl <= 1e-9) {
          col = WIPE_COLOR;
          stats.wipe++;
        } else {
          col = extrudeColor(w, hl, areaRef);
          stats.extrude++;
        }
        verts.push(x0, y0, z0, col[0], col[1], col[2], x1, y1, z1, col[0], col[1], col[2]);
      }
      moveEndIdx.push(verts.length / 6);
    }
  }

  const vertices = new Float32Array(verts);
  const mesh = {
    kind: "lines",
    lod: "lines",
    vertices,
    count: vertices.length / 6,
    stats,
    moveEndIdx,
    moveOffset: startMoveCount(p),
  };
  hideMethod(mesh, "getLines", () => [...gcodeLines(b, printer)]);
  return mesh;
}

// ---- Geometry helpers for "surface" mode ----------------------------------------------------

function composePose2D(a, b) {
  const out = [0, 0, 0, 0];
  composeInto(out, [a[0], a[1], a[2], 0], [b[0], b[1], b[2], 0]);
  out[3] = b[3] != null ? b[3] : a[3];
  return out;
}

/** Sample a 2D outline block into [{ x, y, nx, ny, th }] where (nx, ny) = (-sin th, cos th) is the left normal. */
function sampleOutline2D(outline, pose0 = [0, 0, 0], tol = 0.15, maxSeg = 4) {
  const pose = [pose0[0] || 0, pose0[1] || 0, pose0[2] || 0];
  const pts = [];
  const pushPt = (x, y, th) => {
    const nx = -Math.sin(th), ny = Math.cos(th);
    if (pts.length) {
      const prev = pts[pts.length - 1];
      if (Math.hypot(x - prev.x, y - prev.y) < 1e-6) {
        // Keep updated tangent if a pure turn happened, else skip duplicate
        if (Math.abs(Math.atan2(Math.sin(th - prev.th), Math.cos(th - prev.th))) > 1e-4) {
          prev.th = th; prev.nx = nx; prev.ny = ny;
        }
        return;
      }
    }
    pts.push({ x, y, th, nx, ny });
  };

  for (const [s, da, extra] of asBlock(outline).arcs()) {
    const len = Math.abs(s);
    if (extra && extra.width === 0) {
      stepPose(pose, s, da);
      continue;
    }
    if (len < 1e-9) {
      if (Math.abs(da) > 1e-9) stepPose(pose, 0, da);
      continue;
    }
    if (!pts.length) pushPt(pose[0], pose[1], pose[2]);
    let n = 1;
    if (Math.abs(da) > 1e-6) {
      const r = Math.abs(s / da);
      const maxAlpha = r > 1e-6 ? Math.min(Math.PI / 10, 2 * Math.sqrt(Math.max(0, (2 * tol) / r))) : Math.PI / 10;
      n = Math.max(1, Math.ceil(Math.abs(da) / maxAlpha), Math.ceil(len / maxSeg));
    } else if (len > maxSeg * 2) {
      n = Math.max(1, Math.ceil(len / (maxSeg * 2)));
    }
    const ds = s / n, dda = da / n;
    for (let i = 0; i < n; i++) {
      stepPose(pose, ds, dda);
      pushPt(pose[0], pose[1], pose[2]);
    }
  }

  let closed = false;
  if (pts.length >= 3) {
    const first = pts[0], last = pts[pts.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) < 0.05) {
      pts.pop();
      closed = true;
    }
  }
  return { pts, closed };
}

/** Signed 2D area of a polygon [{ x, y }]. Positive = CCW. */
function polyArea2D(pts) {
  let a = 0;
  for (let i = 0, n = pts.length; i < n; i++) {
    const p = pts[i], q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a * 0.5;
}

/** Extract closed loops from a 2D cross-section block (splitting on pen-up travel). */
function extractCrossLoops(crossBlock, tol = 0.08) {
  const pose = [0, 0, 0];
  const loops = [];
  let cur = [];
  const flush = () => {
    if (cur.length >= 3) {
      const first = cur[0], last = cur[cur.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) < 0.05) cur.pop();
      if (cur.length >= 3) loops.push(cur);
    }
    cur = [];
  };
  const add = (x, y) => {
    if (cur.length) {
      const p = cur[cur.length - 1];
      if (Math.hypot(x - p.x, y - p.y) < 1e-5) return;
    }
    cur.push({ x, y });
  };

  for (const [s, da, extra] of crossBlock.arcs()) {
    const len = Math.abs(s);
    const penUp = (extra && extra.width === 0);
    if (penUp) {
      flush();
      stepPose(pose, s, da);
      continue;
    }
    if (len < 1e-9) {
      if (Math.abs(da) > 1e-9) stepPose(pose, 0, da);
      continue;
    }
    if (!cur.length) add(pose[0], pose[1]);
    let n = 1;
    if (Math.abs(da) > 1e-6) {
      const r = Math.abs(s / da);
      const maxAlpha = r > 1e-6 ? Math.min(Math.PI / 10, 2 * Math.sqrt(Math.max(0, (2 * tol) / r))) : Math.PI / 10;
      n = Math.max(1, Math.ceil(Math.abs(da) / maxAlpha));
    }
    const ds = s / n, dda = da / n;
    for (let i = 0; i < n; i++) {
      stepPose(pose, ds, dda);
      add(pose[0], pose[1]);
    }
  }
  flush();
  return loops;
}

/**
 * Extract the outer envelope polygon [(u, z)] (oriented CCW in (u, z)) of a SpineBrickwork cross-section.
 * For block cross-sections (like spineCross), takes the largest-area closed loop (ignoring internal voids/beams).
 * For brick-row arrays, builds the left/right envelope across Z layers.
 */
function crossSectionEnvelope(spineBlock) {
  const src = spineBlock.cross;
  const o = spineBlock.opts || {};
  const z0 = Number.isFinite(o.z0) ? o.z0 : 0;
  const z1 = typeof spineBlock.zTop === "function" ? spineBlock.zTop() : (Number.isFinite(o.z1) ? o.z1 : 5);

  if (src && typeof src.arcs === "function") {
    const loops = extractCrossLoops(src, 0.08);
    if (loops.length) {
      let best = loops[0], bestArea = Math.abs(polyArea2D(loops[0]));
      for (let i = 1; i < loops.length; i++) {
        const a = Math.abs(polyArea2D(loops[i]));
        if (a > bestArea) { bestArea = a; best = loops[i]; }
      }
      let poly = best.map((pt) => ({ u: pt.x, z: Math.max(z0, Math.min(z1, pt.y)) }));
      // Ensure CCW in (u, z)
      if (polyArea2D(poly.map((p) => ({ x: p.u, y: p.z }))) < 0) poly.reverse();
      return poly;
    }
  }

  // Fallback for array of brick rows [x, z_top, width, ...]
  if (Array.isArray(src) && src.length) {
    const byZ = new Map();
    const hl = o.hl || 0.2;
    for (const r of src) {
      const zt = r[1], x = r[0], hw = (r[2] || 0.5) * 0.5;
      const k = Math.round(zt * 1000);
      const e = byZ.get(k) || { z: zt, lo: Infinity, hi: -Infinity };
      if (x - hw < e.lo) e.lo = x - hw;
      if (x + hw > e.hi) e.hi = x + hw;
      byZ.set(k, e);
    }
    const levels = [...byZ.values()].sort((a, b) => a.z - b.z);
    if (levels.length) {
      const right = [{ u: levels[0].hi, z: Math.max(z0, levels[0].z - hl) }];
      const left = [{ u: levels[0].lo, z: Math.max(z0, levels[0].z - hl) }];
      for (const lv of levels) {
        right.push({ u: lv.hi, z: lv.z });
        left.push({ u: lv.lo, z: lv.z });
      }
      left.reverse();
      const poly = [...right, ...left];
      if (polyArea2D(poly.map((p) => ({ x: p.u, y: p.z }))) < 0) poly.reverse();
      return poly;
    }
  }

  // Minimal rectangular fallback
  const hw = (o.wmax || 1.0) * 0.5;
  return [{ u: -hw, z: z0 }, { u: hw, z: z0 }, { u: hw, z: z1 }, { u: -hw, z: z1 }];
}

/**
 * Triangle mesh builder accumulating flat- or smooth-shaded triangles (stride 6: x,y,z,nx,ny,nz).
 */
class TriBuilder {
  constructor() {
    this.verts = [];
    this.indices = [];
  }

  /** Add a single vertex with normal, returns its vertex index. */
  addVert(x, y, z, nx, ny, nz) {
    const l = Math.hypot(nx, ny, nz) || 1;
    const idx = this.verts.length / 6;
    this.verts.push(x, y, z, nx / l, ny / l, nz / l);
    return idx;
  }

  /** Add a flat-shaded triangle (CCW outward). */
  addFlatTri(ax, ay, az, bx, by, bz, cx, cy, cz) {
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-12) return;
    const inv = 1 / l;
    const base = this.verts.length / 6;
    this.verts.push(
      ax, ay, az, nx * inv, ny * inv, nz * inv,
      bx, by, bz, nx * inv, ny * inv, nz * inv,
      cx, cy, cz, nx * inv, ny * inv, nz * inv,
    );
    this.indices.push(base, base + 1, base + 2);
  }

  /** Add a flat-shaded quad (a, b, c, d CCW outward). */
  addFlatQuad(a, b, c, d) {
    this.addFlatTri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    this.addFlatTri(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2]);
  }

  /**
   * Sweep a closed CCW cross-section [{ u, z }] along an outline { pts: [{x,y,nx,ny}], closed }.
   * Computes crisp normals: smooth along curved segments, creased at sharp cross-section corners.
   */
  addSweep(outlineSample, crossPoly) {
    const { pts, closed } = outlineSample;
    const M = pts.length;
    const K = crossPoly.length;
    if (M < 2 || K < 3) return;

    // Precompute cross-section edge outward normals in (u, z): for CCW (u, z), outward is (dz, -du)
    const edgeN = new Array(K);
    for (let j = 0; j < K; j++) {
      const a = crossPoly[j], b = crossPoly[(j + 1) % K];
      const du = b.u - a.u, dz = b.z - a.z;
      const l = Math.hypot(du, dz) || 1;
      edgeN[j] = [dz / l, -du / l];
    }

    // For each cross-section edge j -> j+1, decide whether vertex normals at j and j+1 are smooth or creased
    const smoothCos = Math.cos(Math.PI / 4); // crease above 45 deg
    const vN0 = new Array(K), vN1 = new Array(K);
    for (let j = 0; j < K; j++) {
      const prevN = edgeN[(j + K - 1) % K];
      const curN = edgeN[j];
      const nextN = edgeN[(j + 1) % K];
      if (prevN[0] * curN[0] + prevN[1] * curN[1] > smoothCos) {
        const nu = prevN[0] + curN[0], nz = prevN[1] + curN[1], l = Math.hypot(nu, nz) || 1;
        vN0[j] = [nu / l, nz / l];
      } else {
        vN0[j] = curN;
      }
      if (curN[0] * nextN[0] + curN[1] * nextN[1] > smoothCos) {
        const nu = curN[0] + nextN[0], nz = curN[1] + nextN[1], l = Math.hypot(nu, nz) || 1;
        vN1[j] = [nu / l, nz / l];
      } else {
        vN1[j] = curN;
      }
    }

    // Emit one ribbon strip per cross-section edge j -> (j+1)%K
    const segCount = closed ? M : M - 1;
    for (let j = 0; j < K; j++) {
      const c0 = crossPoly[j], c1 = crossPoly[(j + 1) % K];
      if (Math.hypot(c1.u - c0.u, c1.z - c0.z) < 1e-7) continue;
      const n0 = vN0[j], n1 = vN1[j];
      const base = this.verts.length / 6;
      for (let i = 0; i < M; i++) {
        const p = pts[i];
        this.addVert(p.x + c0.u * p.nx, p.y + c0.u * p.ny, c0.z, n0[0] * p.nx, n0[0] * p.ny, n0[1]);
        this.addVert(p.x + c1.u * p.nx, p.y + c1.u * p.ny, c1.z, n1[0] * p.nx, n1[0] * p.ny, n1[1]);
      }
      for (let i = 0; i < segCount; i++) {
        const i1 = (i + 1) % M;
        const a0 = base + i * 2, a1 = a0 + 1;
        const b0 = base + i1 * 2, b1 = b0 + 1;
        // CCW outward winding verified: (i,j) -> (i,j+1) -> (i+1,j+1) and (i,j) -> (i+1,j+1) -> (i+1,j)
        this.indices.push(a0, a1, b1, a0, b1, b0);
      }
    }
  }

  build() {
    return {
      vertices: new Float32Array(this.verts),
      indices: new Uint32Array(this.indices),
    };
  }
}

// ---- Polygon-with-hole triangulation (ear clipping + Eberly bridge) for SpokeMesh caps ------

function cross2(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointInTri2(px, py, ax, ay, bx, by, cx, cy) {
  const c1 = cross2(ax, ay, bx, by, px, py);
  const c2 = cross2(bx, by, cx, cy, px, py);
  const c3 = cross2(cx, cy, ax, ay, px, py);
  return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
}

/** Splice a CW hole polygon into a CCW outer polygon via a mutually visible bridge. */
function bridgeHole(outer, hole) {
  // Find rightmost vertex M of hole
  let mIdx = 0;
  for (let i = 1; i < hole.length; i++) {
    if (hole[i].x > hole[mIdx].x || (hole[i].x === hole[mIdx].x && hole[i].y > hole[mIdx].y)) mIdx = i;
  }
  const M = hole[mIdx];

  // Cast +x ray from M to find closest intersection with outer edges
  let bestX = Infinity, bestEdge = -1, hitVertex = -1;
  const nO = outer.length;
  for (let i = 0; i < nO; i++) {
    const a = outer[i], b = outer[(i + 1) % nO];
    if ((a.y <= M.y && b.y > M.y) || (b.y <= M.y && a.y > M.y)) {
      const t = (M.y - a.y) / (b.y - a.y);
      const ix = a.x + t * (b.x - a.x);
      if (ix >= M.x - 1e-9 && ix < bestX) {
        bestX = ix;
        bestEdge = i;
        hitVertex = Math.abs(t) < 1e-9 ? i : Math.abs(t - 1) < 1e-9 ? (i + 1) % nO : -1;
      }
    }
  }

  let vIdx = 0;
  if (hitVertex >= 0) {
    vIdx = hitVertex;
  } else if (bestEdge >= 0) {
    const a = outer[bestEdge], b = outer[(bestEdge + 1) % nO];
    let pIdx = a.x >= b.x ? bestEdge : (bestEdge + 1) % nO;
    const P = outer[pIdx];
    // Check if any reflex vertex of outer lies inside triangle (M, I, P)
    const Ix = bestX, Iy = M.y;
    let bestAngle = Infinity;
    vIdx = pIdx;
    for (let i = 0; i < nO; i++) {
      if (i === pIdx) continue;
      const R = outer[i];
      const prev = outer[(i + nO - 1) % nO], next = outer[(i + 1) % nO];
      if (cross2(prev.x, prev.y, R.x, R.y, next.x, next.y) >= 0) continue; // not reflex
      // Check triangle M-I-P (order depends on P.y vs M.y)
      const inTri = P.y >= M.y
        ? pointInTri2(R.x, R.y, M.x, M.y, Ix, Iy, P.x, P.y)
        : pointInTri2(R.x, R.y, M.x, M.y, P.x, P.y, Ix, Iy);
      if (inTri) {
        const ang = Math.abs(Math.atan2(R.y - M.y, R.x - M.x));
        if (ang < bestAngle) { bestAngle = ang; vIdx = i; }
      }
    }
  } else {
    // Fallback: closest outer vertex to M
    let bestD = Infinity;
    for (let i = 0; i < nO; i++) {
      const d = Math.hypot(outer[i].x - M.x, outer[i].y - M.y);
      if (d < bestD) { bestD = d; vIdx = i; }
    }
  }

  // Build combined polygon: outer[0..vIdx], hole[mIdx..], hole[0..mIdx], outer[vIdx..]
  const out = [];
  for (let i = 0; i <= vIdx; i++) out.push(outer[i]);
  for (let i = 0; i < hole.length; i++) out.push(hole[(mIdx + i) % hole.length]);
  out.push(hole[mIdx]);
  for (let i = vIdx; i < nO; i++) out.push(outer[i]);
  return out;
}

/** Ear-clip a simple CCW 2D polygon [{ x, y }], returning array of [a, b, c] vertex triplets. */
function earClip2D(poly) {
  const idx = poly.map((_, i) => i);
  const tris = [];
  let guard = idx.length * idx.length + 10;

  while (idx.length > 3 && guard-- > 0) {
    let clipped = false;
    const m = idx.length;
    for (let i = 0; i < m; i++) {
      const ia = idx[(i + m - 1) % m], ib = idx[i], ic = idx[(i + 1) % m];
      const a = poly[ia], b = poly[ib], c = poly[ic];
      if (cross2(a.x, a.y, b.x, b.y, c.x, c.y) <= 1e-10) continue; // reflex or collinear
      let ok = true;
      for (let k = 0; k < m; k++) {
        const ik = idx[k];
        if (ik === ia || ik === ib || ik === ic) continue;
        const p = poly[ik];
        // Ignore bridge duplicate vertices coinciding with a, b, or c
        if (Math.hypot(p.x - a.x, p.y - a.y) < 1e-8 || Math.hypot(p.x - b.x, p.y - b.y) < 1e-8 || Math.hypot(p.x - c.x, p.y - c.y) < 1e-8) continue;
        if (pointInTri2(p.x, p.y, a.x, a.y, b.x, b.y, c.x, c.y)) { ok = false; break; }
      }
      if (ok) {
        tris.push([a, b, c]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
    }
    if (!clipped) {
      // Degenerate/collinear fallback: clip the flattest convex/zero-area ear to guarantee progress
      let best = 0, bestArea = -Infinity;
      for (let i = 0; i < m; i++) {
        const a = poly[idx[(i + m - 1) % m]], b = poly[idx[i]], c = poly[idx[(i + 1) % m]];
        const cr = cross2(a.x, a.y, b.x, b.y, c.x, c.y);
        if (cr > bestArea) { bestArea = cr; best = i; }
      }
      const ia = idx[(best + m - 1) % m], ib = idx[best], ic = idx[(best + 1) % m];
      if (bestArea > 1e-12) tris.push([poly[ia], poly[ib], poly[ic]]);
      idx.splice(best, 1);
    }
  }
  if (idx.length === 3) {
    const a = poly[idx[0]], b = poly[idx[1]], c = poly[idx[2]];
    if (cross2(a.x, a.y, b.x, b.y, c.x, c.y) > 1e-12) tris.push([a, b, c]);
  }
  return tris;
}

/**
 * v108i: Emit a vertical wall for a closed CCW 2D loop with smooth horizontal vertex normals (nx, ny, 0),
 * creasing only at sharp 2D outline corners (dot < 0.85). Top/bottom caps keep separate (0, 0, ±1) vertices
 * so the 90° edges stay crisp.
 */
function addSmoothVerticalWall(tri, loop, z0, z1, inward = false) {
  const n = loop.length;
  if (n < 3) return;
  const edgeN = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = loop[i], b = loop[(i + 1) % n];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l = Math.hypot(dx, dy) || 1;
    // CCW loop: outward = right normal (dy, -dx); inward (hole) = left normal (-dy, dx)
    edgeN[i] = inward ? [-dy / l, dx / l] : [dy / l, -dx / l];
  }
  const smoothCos = 0.85;
  for (let i = 0; i < n; i++) {
    const a = loop[i], b = loop[(i + 1) % n];
    const prevN = edgeN[(i + n - 1) % n];
    const curN = edgeN[i];
    const nextN = edgeN[(i + 1) % n];
    let n0x = curN[0], n0y = curN[1];
    if (prevN[0] * curN[0] + prevN[1] * curN[1] >= smoothCos) {
      const sx = prevN[0] + curN[0], sy = prevN[1] + curN[1], sl = Math.hypot(sx, sy) || 1;
      n0x = sx / sl; n0y = sy / sl;
    }
    let n1x = curN[0], n1y = curN[1];
    if (curN[0] * nextN[0] + curN[1] * nextN[1] >= smoothCos) {
      const sx = curN[0] + nextN[0], sy = curN[1] + nextN[1], sl = Math.hypot(sx, sy) || 1;
      n1x = sx / sl; n1y = sy / sl;
    }
    const v00 = tri.addVert(a.x, a.y, z0, n0x, n0y, 0);
    const v10 = tri.addVert(b.x, b.y, z0, n1x, n1y, 0);
    const v11 = tri.addVert(b.x, b.y, z1, n1x, n1y, 0);
    const v01 = tri.addVert(a.x, a.y, z1, n0x, n0y, 0);
    if (inward) {
      tri.indices.push(v00, v01, v11, v00, v11, v10);
    } else {
      tri.indices.push(v00, v10, v11, v00, v11, v01);
    }
  }
}

/** Add an extruded ring (outer wall, inner wall, top cap, bottom cap) for SpokeMesh. */
function addSpokeMeshSurface(tri, block, pose, tol) {
  const oPose = composePose2D(pose, block.ostart || [0, 0, 0, 0]);
  const iPose = composePose2D(pose, block.istart || [0, 0, 0, 0]);
  const oSample = sampleOutline2D(block.oline, oPose, tol, 3);
  const iSample = sampleOutline2D(block.iline, iPose, tol, 3);
  if (oSample.pts.length < 3 || iSample.pts.length < 3) return false;

  const outer = oSample.pts.map((p) => ({ x: p.x, y: p.y }));
  const inner = iSample.pts.map((p) => ({ x: p.x, y: p.y }));
  if (polyArea2D(outer) < 0) outer.reverse();
  if (polyArea2D(inner) < 0) inner.reverse();

  const z0 = pose[3] || 0;
  const z1 = z0 + (block.H || 10);

  // Outer vertical wall (smooth horizontal normals pointing away from CCW outer loop)
  addSmoothVerticalWall(tri, outer, z0, z1, false);
  // Inner vertical wall (smooth horizontal normals pointing INTO the hole)
  addSmoothVerticalWall(tri, inner, z0, z1, true);
  // Top (+z) and bottom (-z) ring caps
  const holeCW = inner.slice().reverse();
  const ringPoly = bridgeHole(outer, holeCW);
  const capTris = earClip2D(ringPoly);
  for (const [a, b, c] of capTris) {
    // Top cap (CCW looking from +z)
    const tBase = tri.verts.length / 6;
    tri.verts.push(a.x, a.y, z1, 0, 0, 1, b.x, b.y, z1, 0, 0, 1, c.x, c.y, z1, 0, 0, 1);
    tri.indices.push(tBase, tBase + 1, tBase + 2);
    // Bottom cap (CW looking from +z -> outward -z)
    const bBase = tri.verts.length / 6;
    tri.verts.push(a.x, a.y, z0, 0, 0, -1, c.x, c.y, z0, 0, 0, -1, b.x, b.y, z0, 0, 0, -1);
    tri.indices.push(bBase, bBase + 1, bBase + 2);
  }
  return true;
}

// v109c: RevolvedHelix surface — the closed wall profile (r(z) +/- w(z)/2, z) swept around the axis.
// pose is the world start pose of the sleeve: (r(z0), 0) heading +pi/2 in its own frame, so the axis centre
// lies r(z0) to the left of it. Side normals follow the profile slope; the flat top / bottom caps are creased
// (cap normals +z / -z). Rings every <= 0.5 mm in z keep curved r(z) profiles accurate.
function addRevolvedHelixSurface(tri, blk, pose, tol) {
  const z0 = blk.z0, z1 = blk.z1;
  const r0 = blk.r(z0);
  const th = pose[2] || 0;
  const cx = pose[0] - r0 * Math.sin(th), cy = pose[1] + r0 * Math.cos(th);
  const R = Math.max(Math.abs(r0), 1e-6);
  const n = Math.max(24, Math.min(360, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - tol / R)))));
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n, c = Math.cos(a), sn = Math.sin(a);
    pts.push({ x: cx + R * c, y: cy + R * sn, nx: c, ny: sn });
  }
  const nz = Math.max(1, Math.ceil((z1 - z0) / 0.5 - 1e-9));
  const outer = [], inner = [];
  for (let k = 0; k <= nz; k++) {
    const z = z0 + ((z1 - z0) * k) / nz;
    const r = blk.r(z), hw = Math.abs(blk.w(z)) / 2;
    outer.push({ u: r + hw - R, z });
    inner.push({ u: r - hw - R, z });
  }
  // CCW profile in (u, z): bottom inner -> bottom outer -> up the outside -> top inner -> down the inside
  const cross = [inner[0], ...outer, ...inner.slice(1).reverse()];
  tri.addSweep({ pts, closed: true }, cross);
}


// v110a: ThreadShell helical twist-extrusion surface. Computes the closed z=0, hl=0 cross-section
// once from the ThreadShell's symmetric half-wave arcs, offsets +-width/2 perpendicular to the 2D path,
// and twist-extrudes upward along z with rotation dphi = omega * (z - z0), omega = hand * 2*pi / (starts * pitch).
// Exact twisted side-wall vertex normals N = normalize(Rz(a) * (ty, -tx, omega * (tx*qx + ty*qy))),
// shared vertices across rings, and sharp +-z cap normals.
function addThreadShellSurface(tri, blk, pose, tol) {
  const z0 = blk.z0, z1 = blk.z1, dzTotal = z1 - z0, hw = Math.abs(blk.width) / 2;
  const r0 = blk.rValley;
  const th = pose[2] || 0;
  const cx = pose[0] - r0 * Math.sin(th), cy = pose[1] + r0 * Math.cos(th);
  const base0 = th - Math.PI / 2; // world angle of bead angle 0
  const R = Math.max(Math.abs(blk.rTip), r0, 1e-6);
  const TAU = 2 * Math.PI;

  // 1. Sample closed z = 0, hl = 0 cross-section centerline (p_i, unit CCW tangent t_i)
  const pts = [];
  if (blk.cylinder) {
    const maxAng = 2 * Math.acos(Math.max(-1, 1 - tol / R));
    const n = Math.max(32, Math.min(360, Math.ceil(TAU / Math.max(maxAng, 1e-3))));
    for (let i = 0; i < n; i++) {
      const a = (TAU * i) / n, c = Math.cos(a), s = Math.sin(a);
      pts.push([r0 * c, r0 * s, -s, c]);
    }
  } else {
    const half0 = blk._halfWave(TAU / blk.starts);
    const nh = half0.length, nwave = 2 * nh;
    let px = r0, py = 0, pth = Math.PI / 2;
    for (let st = 0; st < blk.starts; st++) {
      for (let j = 0; j < nwave; j++) {
        const arc = j < nh ? half0[j] : half0[nwave - 1 - j];
        const s = arc[0], da = arc[1];
        if (Math.abs(s) < 1e-12) { pth += da; continue; }
        let m = 1;
        if (Math.abs(da) > 1e-9) {
          const rArc = Math.abs(s / da);
          const maxAng = 2 * Math.acos(Math.max(-1, 1 - tol / Math.max(rArc, 1e-6)));
          m = Math.max(1, Math.min(64, Math.ceil(Math.abs(da) / Math.max(maxAng, 1e-3))));
        }
        const ds = s / m, dda = da / m;
        const h = 0.5 * dda;
        const chord = Math.abs(h) < 1e-12 ? ds : (ds * Math.sin(h)) / h;
        for (let q = 0; q < m; q++) {
          pts.push([px, py, Math.cos(pth), Math.sin(pth)]);
          px += chord * Math.cos(pth + h);
          py += chord * Math.sin(pth + h);
          pth += dda;
        }
      }
    }
  }
  const N = pts.length;
  if (N < 3) return;

  // 2. Offset +-width/2 perpendicular to the 2D path and precompute unrotated exact twisted normals
  const omega = blk.cylinder ? 0 : (blk.hand * TAU) / (blk.starts * blk.pitch);
  const qOut = new Array(N), qIn = new Array(N);
  for (let i = 0; i < N; i++) {
    const [x, y, tx, ty] = pts[i];
    const n2x = ty, n2y = -tx; // outward 2D unit normal
    const ox = x + hw * n2x, oy = y + hw * n2y;
    const onzRaw = omega * (tx * ox + ty * oy);
    const onLen = Math.hypot(ty, -tx, onzRaw) || 1;
    qOut[i] = [ox, oy, ty / onLen, -tx / onLen, onzRaw / onLen];

    const ix = x - hw * n2x, iy = y - hw * n2y;
    const inzRaw = -omega * (tx * ix + ty * iy);
    const inLen = Math.hypot(-ty, tx, inzRaw) || 1;
    qIn[i] = [ix, iy, -ty / inLen, tx / inLen, inzRaw / inLen];
  }

  // 3. Choose helical twist steps nz
  let nz = 1;
  if (!blk.cylinder && Math.abs(omega * dzTotal) > 1e-9) {
    const stepAng = Math.max(Math.PI / 16, Math.min(Math.PI / 8, 2 * Math.acos(Math.max(-1, 1 - (2 * tol) / R))));
    nz = Math.max(2, Math.ceil(Math.abs(omega * dzTotal) / stepAng));
  }

  // 4. Shared-vertex outer wall
  const outBase = tri.verts.length / 6;
  for (let k = 0; k <= nz; k++) {
    const z = z0 + (dzTotal * k) / nz;
    const a = base0 + omega * (z - z0), ca = Math.cos(a), sa = Math.sin(a);
    for (let i = 0; i < N; i++) {
      const q = qOut[i];
      tri.addVert(
        cx + q[0] * ca - q[1] * sa,
        cy + q[0] * sa + q[1] * ca,
        z,
        q[2] * ca - q[3] * sa,
        q[2] * sa + q[3] * ca,
        q[4],
      );
    }
  }
  for (let k = 0; k < nz; k++) {
    const rA = outBase + k * N, rB = outBase + (k + 1) * N;
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      if (omega >= 0) tri.indices.push(rA + i, rA + i1, rB + i, rA + i1, rB + i1, rB + i);
      else tri.indices.push(rA + i, rA + i1, rB + i1, rA + i, rB + i1, rB + i);
    }
  }

  // 5. Shared-vertex inner wall (flipped winding, inward normals)
  const inBase = tri.verts.length / 6;
  for (let k = 0; k <= nz; k++) {
    const z = z0 + (dzTotal * k) / nz;
    const a = base0 + omega * (z - z0), ca = Math.cos(a), sa = Math.sin(a);
    for (let i = 0; i < N; i++) {
      const q = qIn[i];
      tri.addVert(
        cx + q[0] * ca - q[1] * sa,
        cy + q[0] * sa + q[1] * ca,
        z,
        q[2] * ca - q[3] * sa,
        q[2] * sa + q[3] * ca,
        q[4],
      );
    }
  }
  for (let k = 0; k < nz; k++) {
    const rA = inBase + k * N, rB = inBase + (k + 1) * N;
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      if (omega >= 0) tri.indices.push(rA + i, rB + i, rA + i1, rA + i1, rB + i, rB + i1);
      else tri.indices.push(rA + i, rB + i1, rA + i1, rA + i, rB + i, rB + i1);
    }
  }

  // 6. Sharp top (+z) and bottom (-z) caps
  for (const [z, sgn] of [[z1, 1], [z0, -1]]) {
    const a = base0 + omega * (z - z0), ca = Math.cos(a), sa = Math.sin(a);
    const capBase = tri.verts.length / 6;
    for (let i = 0; i < N; i++) {
      const qi = qIn[i], qo = qOut[i];
      tri.addVert(cx + qi[0] * ca - qi[1] * sa, cy + qi[0] * sa + qi[1] * ca, z, 0, 0, sgn);
      tri.addVert(cx + qo[0] * ca - qo[1] * sa, cy + qo[0] * sa + qo[1] * ca, z, 0, 0, sgn);
    }
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      const in0 = capBase + 2 * i, out0 = in0 + 1, in1 = capBase + 2 * i1, out1 = in1 + 1;
      if (sgn > 0) tri.indices.push(in0, out0, out1, in0, out1, in1);
      else tri.indices.push(in0, out1, out0, in0, in1, out1);
    }
  }
}


// v111: ProfiledSpokeMesh surface — samples rOuter(phi, z) + wo/2 and rInner(phi, z) - wi/2 on a
// shared (nPhi, nZ) ring grid with exact central-difference side normals and sharp +-z annular caps.
function addProfiledSpokeMeshSurface(tri, blk, pose, tol) {
  const z0 = Number.isFinite(blk.z0) ? blk.z0 : 0;
  const H = blk.H > 0 ? blk.H : 20;
  const z1 = z0 + H;
  // v115: use autoWidth-effective wo(z)/wi(z) so the surface matches the printed plastic edge
  const lp = { wo: blk.wo || 0.6, wi: blk.wi || 0.6, speed: undefined };
  const widthsAt = (z) => {
    if (typeof blk.layerWidths === "function") blk.layerWidths(z, lp);
    return lp;
  };
  const TAU = 2 * Math.PI;
  const evalR = (fn, phi, z) => {
    const v = fn(phi, z);
    return Math.max(0.05, Array.isArray(v) ? Number(v[0]) : Number(v));
  };

  // Recover axis center and base rotation from world pose and blk.startPose()
  const sp = typeof blk.startPose === "function" ? blk.startPose() : [evalR(blk.rOuter, 0, z0), 0, Math.PI / 2, z0];
  const baseRot = (pose[2] || 0) - (sp[2] || 0);
  const c0 = Math.cos(baseRot), s0 = Math.sin(baseRot);
  const cx = pose[0] - (sp[0] * c0 - sp[1] * s0);
  const cy = pose[1] - (sp[0] * s0 + sp[1] * c0);

  // Estimate max outer radius for angular sampling density
  let rMax = 1;
  for (let k = 0; k <= 4; k++) {
    const z = z0 + (H * k) / 4;
    for (let i = 0; i < 8; i++) {
      const r = evalR(blk.rOuter, (TAU * i) / 8, z) + Math.abs(widthsAt(z).wo) * 0.5;
      if (r > rMax) rMax = r;
    }
  }
  const maxAng = 2 * Math.acos(Math.max(-1, 1 - tol / Math.max(rMax, 1e-3)));
  const nPhi = Math.max(48, Math.min(160, Math.ceil(TAU / Math.max(maxAng, 0.04))));
  const nZ = Math.max(4, Math.min(240, Math.ceil(H / 0.15))); // v118p: finer z so thread flanks are not cut by coarse grid diagonals
  const epsPhi = 1e-4;
  const epsZ = Math.min(1e-3, H * 1e-3);

  const cosA = new Float64Array(nPhi);
  const sinA = new Float64Array(nPhi);
  const phis = new Float64Array(nPhi);
  for (let i = 0; i < nPhi; i++) {
    const phi = (TAU * i) / nPhi;
    phis[i] = phi;
    cosA[i] = Math.cos(phi);
    sinA[i] = Math.sin(phi);
  }

  // Build one side wall (outward = true for outer, false for inner)
  const buildWall = (fn, outward) => {
    const base = tri.verts.length / 6;
    const sign = outward ? 1 : -1;
    for (let k = 0; k <= nZ; k++) {
      const z = z0 + (H * k) / nZ;
      const zm = Math.max(z0, z - epsZ), zp = Math.min(z1, z + epsZ);
      const dzDen = Math.max(1e-9, zp - zm);
      const w = widthsAt(z);
      const radialOffset = outward ? Math.abs(w.wo) * 0.5 : -Math.abs(w.wi) * 0.5;
      for (let i = 0; i < nPhi; i++) {
        const phi = phis[i], c = cosA[i], s = sinA[i];
        const r = Math.max(0.05, evalR(fn, phi, z) + radialOffset);
        const drdphi = (evalR(fn, phi + epsPhi, z) - evalR(fn, phi - epsPhi, z)) / (2 * epsPhi);
        const drdz = (evalR(fn, phi, zp) - evalR(fn, phi, zm)) / dzDen;
        const lx = r * c, ly = r * s;
        // Outward normal in local frame: T_phi x T_z = (drdphi*s + r*c, r*s - drdphi*c, -r*drdz)
        let nlx = sign * (drdphi * s + r * c);
        let nly = sign * (r * s - drdphi * c);
        let nlz = sign * (-r * drdz);
        const nl = Math.hypot(nlx, nly, nlz) || 1;
        nlx /= nl; nly /= nl; nlz /= nl;
        tri.addVert(
          cx + lx * c0 - ly * s0,
          cy + lx * s0 + ly * c0,
          z,
          nlx * c0 - nly * s0,
          nlx * s0 + nly * c0,
          nlz,
        );
      }
    }
    for (let k = 0; k < nZ; k++) {
      const rA = base + k * nPhi, rB = base + (k + 1) * nPhi;
      for (let i = 0; i < nPhi; i++) {
        const i1 = (i + 1) % nPhi;
        if (outward) {
          tri.indices.push(rA + i, rA + i1, rB + i1, rA + i, rB + i1, rB + i);
        } else {
          tri.indices.push(rA + i, rB + i1, rA + i1, rA + i, rB + i, rB + i1);
        }
      }
    }
  };

  buildWall(blk.rOuter, true);
  buildWall(blk.rInner, false);

  // Sharp top (+z) and bottom (-z) annular caps
  for (const [z, sgn] of [[z1, 1], [z0, -1]]) {
    const capBase = tri.verts.length / 6;
    for (let i = 0; i < nPhi; i++) {
      const phi = phis[i], c = cosA[i], s = sinA[i];
      const w = widthsAt(z);
      const ri = Math.max(0.05, evalR(blk.rInner, phi, z) - Math.abs(w.wi) * 0.5);
      const ro = Math.max(ri + 0.05, evalR(blk.rOuter, phi, z) + Math.abs(w.wo) * 0.5);
      const ixl = ri * c, iyl = ri * s;
      const oxl = ro * c, oyl = ro * s;
      tri.addVert(cx + ixl * c0 - iyl * s0, cy + ixl * s0 + iyl * c0, z, 0, 0, sgn);
      tri.addVert(cx + oxl * c0 - oyl * s0, cy + oxl * s0 + oyl * c0, z, 0, 0, sgn);
    }
    for (let i = 0; i < nPhi; i++) {
      const i1 = (i + 1) % nPhi;
      const in0 = capBase + 2 * i, out0 = in0 + 1, in1 = capBase + 2 * i1, out1 = in1 + 1;
      if (sgn > 0) tri.indices.push(in0, out0, out1, in0, out1, in1);
      else tri.indices.push(in0, out1, out0, in0, in1, out1);
    }
  }
}


/** v114: surface mesh for ProfiledHelix (single-wall continuous rising helix driven by r(phi, z)). */
function addProfiledHelixSurface(tri, blk, pose, tol) {
  const z0 = Number.isFinite(blk.z0) ? blk.z0 : 0;
  const H = blk.H > 0 ? blk.H : 10;
  const z1 = z0 + H;
  const wBot = Math.abs(blk.w || 0.75);
  const wTopL = Number(blk.wTop) > 0 ? Math.abs(Number(blk.wTop)) : wBot;
  const hwAt = (z) => 0.5 * (wTopL === wBot || !(H > 0) ? wBot : wBot + (wTopL - wBot) * Math.max(0, Math.min(1, (z - z0) / H)));
  const hw = 0.5 * Math.max(wBot, wTopL);
  const TAU = 2 * Math.PI;
  const evalR = (phi, z) => {
    const v = blk.r(phi, z);
    return Math.max(0.05, Array.isArray(v) ? Number(v[0]) : Number(v));
  };

  const sp = typeof blk.startPose === "function" ? blk.startPose() : [evalR(0, z0), 0, Math.PI / 2, z0];
  const baseRot = (pose[2] || 0) - (sp[2] || 0);
  const c0 = Math.cos(baseRot), s0 = Math.sin(baseRot);
  const cx = pose[0] - (sp[0] * c0 - sp[1] * s0);
  const cy = pose[1] - (sp[0] * s0 + sp[1] * c0);

  let rMax = 1;
  for (let k = 0; k <= 4; k++) {
    const z = z0 + (H * k) / 4;
    for (let i = 0; i < 8; i++) {
      const r = evalR((TAU * i) / 8, z) + hw;
      if (r > rMax) rMax = r;
    }
  }
  const maxAng = 2 * Math.acos(Math.max(-1, 1 - tol / Math.max(rMax, 1e-3)));
  const nPhi = Math.max(48, Math.min(160, Math.ceil(TAU / Math.max(maxAng, 0.04))));
  const nZ = Math.max(4, Math.min(120, Math.ceil(H / 0.5)));
  const epsPhi = 1e-4;
  const epsZ = Math.min(1e-3, H * 1e-3);

  const cosA = new Float64Array(nPhi);
  const sinA = new Float64Array(nPhi);
  const phis = new Float64Array(nPhi);
  for (let i = 0; i < nPhi; i++) {
    const phi = (TAU * i) / nPhi;
    phis[i] = phi;
    cosA[i] = Math.cos(phi);
    sinA[i] = Math.sin(phi);
  }

  const buildWall = (radialOffset, outward) => {
    const base = tri.verts.length / 6;
    const sign = outward ? 1 : -1;
    for (let k = 0; k <= nZ; k++) {
      const z = z0 + (H * k) / nZ;
      const zm = Math.max(z0, z - epsZ), zp = Math.min(z1, z + epsZ);
      const dzDen = Math.max(1e-9, zp - zm);
      for (let i = 0; i < nPhi; i++) {
        const phi = phis[i], c = cosA[i], s = sinA[i];
        const r = Math.max(0.05, evalR(phi, z) + radialOffset * hwAt(z));
        const drdphi = (evalR(phi + epsPhi, z) - evalR(phi - epsPhi, z)) / (2 * epsPhi);
        const drdz = (evalR(phi, zp) - evalR(phi, zm)) / dzDen;
        const lx = r * c, ly = r * s;
        let nlx = sign * (drdphi * s + r * c);
        let nly = sign * (r * s - drdphi * c);
        let nlz = sign * (-r * drdz);
        const nl = Math.hypot(nlx, nly, nlz) || 1;
        nlx /= nl; nly /= nl; nlz /= nl;
        tri.addVert(
          cx + lx * c0 - ly * s0,
          cy + lx * s0 + ly * c0,
          z,
          nlx * c0 - nly * s0,
          nlx * s0 + nly * c0,
          nlz,
        );
      }
    }
    for (let k = 0; k < nZ; k++) {
      const rA = base + k * nPhi, rB = base + (k + 1) * nPhi;
      for (let i = 0; i < nPhi; i++) {
        const i1 = (i + 1) % nPhi;
        if (outward) {
          tri.indices.push(rA + i, rA + i1, rB + i1, rA + i, rB + i1, rB + i);
        } else {
          tri.indices.push(rA + i, rB + i1, rA + i1, rA + i, rB + i, rB + i1);
        }
      }
    }
  };

  buildWall(1, true);
  buildWall(-1, false);

  for (const [z, sgn] of [[z1, 1], [z0, -1]]) {
    const capBase = tri.verts.length / 6;
    for (let i = 0; i < nPhi; i++) {
      const phi = phis[i], c = cosA[i], s = sinA[i];
      const rC = evalR(phi, z);
      const hwZ = hwAt(z);
      const rOut = Math.max(0.05, rC + hwZ);
      const rIn = Math.max(0.05, rC - hwZ);
      const ix = rIn * c, iy = rIn * s;
      const ox = rOut * c, oy = rOut * s;
      tri.addVert(cx + ix * c0 - iy * s0, cy + ix * s0 + iy * c0, z, 0, 0, sgn);
      tri.addVert(cx + ox * c0 - oy * s0, cy + ox * s0 + oy * c0, z, 0, 0, sgn);
    }
    for (let i = 0; i < nPhi; i++) {
      const i1 = (i + 1) % nPhi;
      const in0 = capBase + 2 * i, out0 = in0 + 1;
      const in1 = capBase + 2 * i1, out1 = in1 + 1;
      if (sgn > 0) tri.indices.push(in0, out0, out1, in0, out1, in1);
      else tri.indices.push(in0, out1, out0, in0, in1, out1);
    }
  }
}

/** v114: surface mesh for SpiralDisk and Annulus with exact center recovery, optional chamfers, and full-height conical outer wall (rTop). */
function addSpiralCapSurface(tri, blk, pose, tol, isAnnulus) {
  const TAU = 2 * Math.PI;
  const sp = typeof blk.startPose === "function" ? blk.startPose() : [0, 0, 0, 0];
  const rot = (pose[2] || 0) - (sp[2] || 0);
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const cx = pose[0] - (sp[0] * cr - sp[1] * sr);
  const cy = pose[1] - (sp[0] * sr + sp[1] * cr);

  const z0 = blk.z0 || 0;
  const H = blk.H || (blk.layers * blk.hl) || 0.6;
  const z1 = z0 + H;
  const R = blk.R || 15;
  const rIn = isAnnulus ? Math.max(0, blk.rIn || 0) : 0;
  const hasCone = blk.rTop != null && Number.isFinite(blk.rTop) && blk.rTop > 0;
  const rTop = hasCone ? Math.max(rIn + 0.1, blk.rTop) : null;
  const maxCh = Math.max(0, R - rIn - 0.1);
  const chB = Math.min(blk.chamferBottom || 0, H, maxCh);
  const chT = hasCone ? 0 : Math.min(blk.chamferTop || 0, Math.max(0, H - chB), maxCh);
  const rMax = Math.max(R, rTop || R);
  const stepAng = 2 * Math.acos(Math.max(-1, 1 - Math.min(tol, rMax * 0.25) / Math.max(rMax, 1)));
  const N = Math.max(24, Math.min(128, Math.ceil(TAU / Math.max(stepAng, 0.05))));

  const cos = new Float64Array(N);
  const sin = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = (TAU * i) / N;
    cos[i] = Math.cos(a);
    sin[i] = Math.sin(a);
  }

  const addWallRing = (rA, zA, rB, zB, nz, nr) => {
    const base = tri.verts.length / 6;
    for (let i = 0; i < N; i++) {
      const c = cos[i], s = sin[i];
      tri.addVert(cx + rA * c, cy + rA * s, zA, nr * c, nr * s, nz);
      tri.addVert(cx + rB * c, cy + rB * s, zB, nr * c, nr * s, nz);
    }
    for (let i = 0; i < N; i++) {
      const i1 = (i + 1) % N;
      const a0 = base + 2 * i, b0 = a0 + 1;
      const a1 = base + 2 * i1, b1 = a1 + 1;
      if (nr >= 0) tri.indices.push(a0, a1, b1, a0, b1, b0);
      else tri.indices.push(a0, b1, a1, a0, b0, b1);
    }
  };

  const invS2 = Math.SQRT1_2;
  const zMid0 = z0 + chB;
  const rOutBot = R - chB;
  let rOutTop;
  if (hasCone) {
    const rAtMid0 = H > 1e-9 ? R + (rTop - R) * (chB / H) : R;
    if (chB > 1e-4) addWallRing(rOutBot, z0, rAtMid0, zMid0, -invS2, invS2);
    const dr = rTop - rAtMid0;
    const dz = z1 - zMid0;
    if (dz > 1e-6) {
      const len = Math.hypot(dr, dz) || 1;
      addWallRing(rAtMid0, zMid0, rTop, z1, -dr / len, dz / len);
    }
    rOutTop = rTop;
  } else {
    const zMid1 = z1 - chT;
    if (chB > 1e-4) addWallRing(rOutBot, z0, R, zMid0, -invS2, invS2);
    if (zMid1 > zMid0 + 1e-6) addWallRing(R, zMid0, R, zMid1, 0, 1);
    if (chT > 1e-4) addWallRing(R, zMid1, R - chT, z1, invS2, invS2);
    rOutTop = R - chT;
  }

  if (isAnnulus && rIn > 1e-4) {
    addWallRing(rIn, z0, rIn, z1, 0, -1);
    for (const [z, sgn, rOut] of [[z1, 1, rOutTop], [z0, -1, rOutBot]]) {
      const capBase = tri.verts.length / 6;
      for (let i = 0; i < N; i++) {
        const c = cos[i], s = sin[i];
        tri.addVert(cx + rIn * c, cy + rIn * s, z, 0, 0, sgn);
        tri.addVert(cx + rOut * c, cy + rOut * s, z, 0, 0, sgn);
      }
      for (let i = 0; i < N; i++) {
        const i1 = (i + 1) % N;
        const in0 = capBase + 2 * i, out0 = in0 + 1;
        const in1 = capBase + 2 * i1, out1 = in1 + 1;
        if (sgn > 0) tri.indices.push(in0, out0, out1, in0, out1, in1);
        else tri.indices.push(in0, out1, out0, in0, in1, out1);
      }
    }
  } else {
    for (const [z, sgn, rOut] of [[z1, 1, rOutTop], [z0, -1, rOutBot]]) {
      const centerIdx = tri.verts.length / 6;
      tri.addVert(cx, cy, z, 0, 0, sgn);
      for (let i = 0; i < N; i++) {
        tri.addVert(cx + rOut * cos[i], cy + rOut * sin[i], z, 0, 0, sgn);
      }
      for (let i = 0; i < N; i++) {
        const i1 = (i + 1) % N;
        if (sgn > 0) tri.indices.push(centerIdx, centerIdx + 1 + i, centerIdx + 1 + i1);
        else tri.indices.push(centerIdx, centerIdx + 1 + i1, centerIdx + 1 + i);
      }
    }
  }
}

// ---- "surface" mode: recursive block-tree walker --------------------------------------------

function hasStructuredChild(block) {
  if (!block || typeof block !== "object") return false;
  const t = block.type;
  if (t === "spine" || t === "helix" || t === "revolvedHelix" || t === "threadShell" || t === "spokemesh" || t === "profiledSpokeMesh" || t === "profiledHelix" || t === "spiralDisk" || t === "annulus" || t === "stack" || t === "placeat") return true;
  if (t === "seq" && Array.isArray(block.items)) return block.items.some(hasStructuredChild);
  return false;
}

/**
 * Build a fast outer-surface 3D mesh for a block (recursively walking Seq / PlaceAt / Stack).
 * Any non-solid fallback blocks (e.g. HotendPrimer) are collected into .lines (GL_LINES).
 */
export function surfaceMesh(block, printer = {}) {
  const b = asBlock(block);
  const p = printerDefaults(printer || {});
  const tol = p.tol > 0 ? p.tol : 0.05; // v108i: use printed-part tolerance
  const tri = new TriBuilder();
  const fallbackLineVerts = [];
  const counts = { spine: 0, helix: 0, spoke: 0, fallback: 0 };

  const addFallback = (blk, pose) => {
    counts.fallback++;
    const lm = centerlineMesh(blk, p, pose);
    for (let i = 0; i < lm.vertices.length; i++) fallbackLineVerts.push(lm.vertices[i]);
  };

  const visit = (blk, pose, zHint = null) => {
    if (!blk) return;
    const t = blk.type;

    if (t === "placeat") {
      // v114: stack already composes each part's startPose(); only compensate for an explicit stack.start (cookie cutters).
      let dest;
      if (blk.of && blk.of.type === "stack") {
        const at = [blk.at[0] || 0, blk.at[1] || 0, blk.at[2] || 0, blk.at[3]];
        dest = at;
        const st = startPoseOf(blk.of);
        const own = typeof blk.of.startPose === "function" ? blk.of.startPose() : [0, 0, 0, null];
        const ox = own[0] || 0, oy = own[1] || 0, ot = own[2] || 0;
        if (st[0] !== ox || st[1] !== oy || st[2] !== ot) {
          const c = Math.cos(ot), s = Math.sin(ot);
          const inv = [-(c * ox + s * oy), s * ox - c * oy, -ot, null];
          dest = composePose2D(at, composePose2D(st, inv));
          dest[3] = at[3];
        }
      } else {
        dest = typeof blk.destPlain === "function" ? blk.destPlain() : composePose2D(blk.at, startPoseOf(blk.of));
      }
      const childPose = composePose2D(pose, dest);
      const nextZ = blk.at && blk.at[3] != null ? blk.at[3] : (dest[3] != null ? dest[3] : pose[3]);
      childPose[3] = nextZ;
      visit(blk.of, childPose, null);
      return;
    }

    if (t === "seq" && Array.isArray(blk.items)) {
      if (!hasStructuredChild(blk)) {
        addFallback(blk, pose);
        return;
      }
      for (const item of blk.items) {
        if (item.type === "placeat") {
          visit(item, pose, null);
        } else {
          visit(item, pose, zHint);
        }
      }
      return;
    }

    if (t === "stack" && Array.isArray(blk.parts)) {
      let z = 0;
      const poses = typeof blk.poses === "function" ? blk.poses() : null;
      for (let i = 0; i < blk.parts.length; i++) {
        const part = blk.parts[i];
        const partStart = poses && poses[i] ? poses[i].start : [0, 0, 0, z];
        const partZ = partStart[3] != null ? partStart[3] : z;
        const partPose = composePose2D(pose, [partStart[0], partStart[1], partStart[2], partZ]);
        partPose[3] = partZ;
        visit(part, partPose, partZ);
        if (poses && poses[i]) z = poses[i].end[3];
      }
      return;
    }

    if (t === "spine" && blk.outline) {
      counts.spine++;
      const sample = sampleOutline2D(blk.outline, pose, tol, 3);
      const cross = crossSectionEnvelope(blk);
      tri.addSweep(sample, cross);
      return;
    }

    if (t === "helix" && blk.outline) {
      counts.helix++;
      const sample = sampleOutline2D(blk.outline, pose, tol, 3);
      const z0 = zHint != null ? zHint : (pose[3] || 0);
      const z1 = z0 + (blk.H || 10);
      const wb = (blk.ew_bottom || 1.0) * 0.5;
      const wt = (blk.ew_top || 0.5) * 0.5;
      const cross = [
        { u: -wb, z: z0 },
        { u: wb, z: z0 },
        { u: wt, z: z1 },
        { u: -wt, z: z1 },
      ];
      tri.addSweep(sample, cross);
      return;
    }

    if (t === "revolvedHelix" && typeof blk.r === "function") {
      counts.revolvedHelix = (counts.revolvedHelix || 0) + 1;
      addRevolvedHelixSurface(tri, blk, pose, tol);
      return;
    }

    if (t === "threadShell" && typeof blk.radiusAt === "function") {
      counts.threadShell = (counts.threadShell || 0) + 1;
      addThreadShellSurface(tri, blk, pose, tol);
      return;
    }

    if (t === "profiledSpokeMesh" && typeof blk.rOuter === "function" && typeof blk.rInner === "function") {
      counts.profiledSpoke = (counts.profiledSpoke || 0) + 1;
      addProfiledSpokeMeshSurface(tri, blk, pose, tol);
      return;
    }

    if (t === "profiledHelix" && typeof blk.r === "function") {
      counts.profiledHelix = (counts.profiledHelix || 0) + 1;
      addProfiledHelixSurface(tri, blk, pose, tol);
      return;
    }

    if (t === "spiralDisk" || t === "annulus") {
      counts.spiralCap = (counts.spiralCap || 0) + 1;
      addSpiralCapSurface(tri, blk, pose, tol, t === "annulus");
      return;
    }

    if (t === "polarSpokeMesh" && typeof blk.rOuter === "function" && typeof blk.rInner === "function") {
      counts.profiledSpoke = (counts.profiledSpoke || 0) + 1;
      const prof = blk.method === "circle"
        ? { H: blk.H, z0: blk.z0, rOuter: blk.cOuter, rInner: blk.cInner, wo: blk.wo, wi: blk.wi, startPose: () => blk.startPose() }
        : blk;
      addProfiledSpokeMeshSurface(tri, prof, pose, tol);
      return;
    }

    if (t === "spokemesh" && blk.threadSurface) {
      counts.profiledSpoke = (counts.profiledSpoke || 0) + 1;
      addProfiledSpokeMeshSurface(tri, blk.threadSurface, composePose2D(pose, blk.ostart), tol);
      return;
    }

    if (t === "spokemesh" && blk.oline && blk.iline) {
      if (addSpokeMeshSurface(tri, blk, pose, tol)) {
        counts.spoke++;
        return;
      }
    }

    addFallback(blk, pose);
  };

  visit(b, [0, 0, 0, 0], null);

  const built = tri.build();
  const lines = fallbackLineVerts.length ? new Float32Array(fallbackLineVerts) : null;
  const lineCount = lines ? lines.length / 6 : 0;

  // If nothing produced triangles, return a clean lines mesh so the viewer still shows it
  if (!built.indices.length && lines) {
    const out = { kind: "lines", lod: "surface", vertices: lines, count: lineCount, counts };
    hideMethod(out, "getLines", () => [...gcodeLines(b, printer)]);
    return out;
  }

  const mesh = {
    kind: "surface",
    lod: "surface",
    vertices: built.vertices,
    indices: built.indices,
    lines,
    lineCount,
    counts,
  };
  hideMethod(mesh, "getLines", () => [...gcodeLines(b, printer)]);
  return mesh;
}

// ---- Dispatcher -----------------------------------------------------------------------------

/**
 * Build a 3D mesh for block at the requested LOD ("full" | "lines" | "surface").
 * opts may be a printer object (optionally containing .lod), and lodArg overrides opts.lod.
 */
export function meshForLod(block, opts = {}, lodArg = undefined) {
  const lod = normalizeLod(lodArg ?? (opts && typeof opts === "object" ? opts.lod : undefined));
  if (lod === "lines") return centerlineMesh(block, opts);
  if (lod === "surface") return surfaceMesh(block, opts);
  const mesh = tubeMesh(asBlock(block), opts);
  mesh.lod = "full";
  return mesh;
}
