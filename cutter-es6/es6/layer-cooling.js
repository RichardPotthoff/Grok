/**
 * layer-cooling.js — hingebot M15 per-layer cooling (moved out of spiral-disk.js at the v118f merge).
 */
import { layerTiming } from "./path-weight.js";
import { computeCoolingSpeed } from "./spiral-disk.js";

/**
 * M15 — opt-in per-layer cooling for Tripod and Capstan.
 * Uses the fused layerTiming band table and the existing heat-transfer model
 * computeCoolingSpeed(); emits one feed rate (mm/min) per layer.
 * Moddable XS / ESP32-safe: no mutable module-level state; streaming generators.
 */

class Uncooled {
  constructor(block) {
    this.block = block;
  }
  arcs(ctx) {
    return this.block._uncooledArcs(ctx);
  }
}

/** Accumulates the perimeters and signed areas of closed outlines. */
class OutlineMeasure {
  constructor() {
    this.perimeter = 0;
    this.area = 0;
    this.partArea = 0;
    this.px = 0;
    this.py = 0;
    this.fx = 0;
    this.fy = 0;
    this.count = 0;
  }
  reset() {
    this.perimeter = 0;
    this.area = 0;
    this.count = 0;
  }
  /** outer=false begins the second (inner) outline. */
  begin() {
    this.partArea = 0;
    this.count = 0;
  }
  point(x, y) {
    if (this.count === 0) {
      this.fx = x;
      this.fy = y;
    } else {
      this.perimeter += Math.hypot(x - this.px, y - this.py);
      this.partArea += 0.5 * (this.px * y - x * this.py);
    }
    this.px = x;
    this.py = y;
    this.count++;
  }
  end(outer) {
    if (this.count > 0) {
      this.perimeter += Math.hypot(this.fx - this.px, this.fy - this.py);
      this.partArea += 0.5 * (this.px * this.fy - this.fx * this.py);
    }
    this.area += outer ? Math.abs(this.partArea) : -Math.abs(this.partArea);
    this.count = 0;
  }
}

function heightOf(block) {
  return block.hl > 0 ? block.hl : 0.2;
}

/**
 * Per-band cooling table from the uncooled stream.
 * Returns { layerHeight, index, z, volume, length, perimeter, area, speed }.
 */
export function layerCooling(block, ctx = {}, cooling = true) {
  const h = heightOf(block);
  const t = layerTiming(new Uncooled(block), { layerHeight: h }, ctx);
  const m = t.index.length;
  const z = new Float64Array(m);
  const perimeter = new Float64Array(m);
  const area = new Float64Array(m);
  const speed = new Float64Array(m);
  const measure = new OutlineMeasure();
  const outlines = block._coolingOutlines ? block._coolingOutlines() : null;
  for (let j = 0; j < m; j++) {
    let zz = t.zLo[j] + 0.5 * h;
    if (block.H > 0 && zz > block.H) zz = block.H;
    z[j] = zz;
    measure.reset();
    block._measureCoolingOutlines(zz, measure, outlines);
    perimeter[j] = measure.perimeter;
    area[j] = measure.area > 0 ? measure.area : 0;
    speed[j] = computeCoolingSpeed(
      t.volume[j], t.extrudeLength[j], perimeter[j], area[j], h,
      cooling, undefined, zz,
    );
  }
  return {
    layerHeight: h, index: t.index, z, volume: t.volume, length: t.extrudeLength,
    perimeter, area, speed,
  };
}

function findBand(index, k) {
  let lo = 0, hi = index.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const v = index[mid];
    if (v === k) return mid;
    if (v < k) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/** Stream the original arcs with extra.speed set on every extruding arc; no per-arc allocation. */
export function* cooledArcs(block, ctx = {}) {
  const cooling = block.cooling;
  const table = layerCooling(block, ctx, cooling);
  const h = table.layerHeight;
  const index = table.index;
  const speeds = table.speed;
  const extra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, speed: 0 };
  const absExtra = { width: 0, dw: 0, hl: 0, dhl: 0, dz: 0, speed: 0, z: 0 };
  const row = [0, 0, extra];
  // Bed layers return the full nominal feed; reuse that as the fallback feed.
  const fallback = computeCoolingSpeed(0, 0, 0, 0, h, cooling, undefined, 0);
  let z = 0;
  let lastK = NaN;
  let lastSpeed = fallback;

  for (const arc of block._uncooledArcs(ctx)) {
    const ex = arc[2];
    const absolute = !!(ex && ex.z != null);
    const z0 = z;
    const z1 = absolute ? ex.z : z + (ex && ex.dz != null ? ex.dz : 0);
    z = z1;
    if (!(Math.abs(arc[0]) > 0) || (ex && ex.width === 0)) {
      yield arc;
      continue;
    }
    const zl = absolute ? z1 : 0.5 * (z0 + z1);
    let k = Math.floor(zl / h + 1e-9);
    if (k !== lastK) {
      let j = findBand(index, k);
      if (j < 0) {
        const alt = absolute ? z1 : z0;
        j = findBand(index, Math.floor(alt / h + 1e-9));
      }
      if (j < 0) j = findBand(index, Math.floor(z1 / h + 1e-9));
      lastK = k;
      lastSpeed = j >= 0 ? speeds[j] : fallback;
    }
    const out = absolute ? absExtra : extra;
    out.width = ex && ex.width != null ? ex.width : 0.45;
    out.dw = ex && ex.dw != null ? ex.dw : 0;
    out.hl = ex && ex.hl != null ? ex.hl : h;
    out.dhl = ex && ex.dhl != null ? ex.dhl : 0;
    out.dz = ex && ex.dz != null ? ex.dz : 0;
    out.speed = lastSpeed;
    if (absolute) absExtra.z = ex.z;
    row[0] = arc[0];
    row[1] = arc[1];
    row[2] = out;
    yield row;
  }
}
