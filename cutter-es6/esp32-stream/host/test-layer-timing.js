// Milestone 9 tests: cooling / layer-timing diagnostics (layerTiming, streamLayerTiming,
// streamArcTiming) built on streamBlockVolume / volumeByZ.
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-layer-timing.js

import { Arc, Seq, Helix } from "../../es6/blocks.js";
import { streamBlockVolume, volumeByZ, layerTiming, streamLayerTiming, streamArcTiming } from "../../es6/path-weight.js";
import { tripod } from "../../es6/tripod.js";
import { capstan } from "../../es6/capstan.js";
import { gcodeLines, gcodeStats, printerDefaults } from "../../es6/gcode.js";
import { computeCoolingSpeed } from "../../es6/spiral-disk.js";
import { siteGet, siteHas } from "../../es6/site.js";

const log = typeof print === "function" ? print : console.log;
const isNode = typeof process !== "undefined" && process.versions && process.versions.node;
let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-9) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");

const PRINTER = printerDefaults({});
const sum = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i]; return s; };

// ---------- 1. simple known geometry: straight 10 mm bead, width 0.75, hl 0.2, z 0.2 ----------
{
  const line = new Seq([new Arc(10, 0, { width: 0.75, hl: 0.2, z: 0.2 })]);
  const t = layerTiming(line, PRINTER);
  // Intentional M14 change: a flat arc with absolute z is printed at that z → k = 1 (was k = 0).
  ok(t.index.length === 1 && t.index[0] === 1, "straight line: one band k=1 (printed at z 0.2, as volumeByZ)");
  near(t.volume[0], 10 * 0.75 * 0.2, "straight line volume 1.5 mm3");
  // speed rule: v = min(30, 20 * 0.75 / 0.75) = 20 mm/s → 0.5 s
  near(t.time[0], 0.5, "straight line time 10 mm / 20 mm/s = 0.5 s");
  near(t.timePerMm3[0], 0.5 / 1.5, "straight line time per mm3");
  near(t.flowRate[0], 3.0, "straight line flow 3 mm3/s (= nominalWidth*nominalSpeed*hl)");
  near(t.totalTime, gcodeStats(line, PRINTER).minutes * 60, "straight line total time = gcodeStats");
  log("line: V=" + t.volume[0] + " t=" + t.time[0] + " s/mm3=" + t.timePerMm3[0] + " flow=" + t.flowRate[0]);
}
// narrow bead: width 0.4 → v = 20*0.75/0.4 = 37.5 capped at maxSpeed 30 mm/s
{
  const line = new Seq([new Arc(30, 0, { width: 0.4, hl: 0.2, z: 0.2 })]);
  const t = layerTiming(line, PRINTER);
  near(t.time[0], 1.0, "narrow bead capped at 30 mm/s: 30 mm → 1 s");
  near(t.volume[0], 30 * 0.4 * 0.2, "narrow bead volume 2.4 mm3");
  near(t.flowRate[0], 2.4, "narrow bead flow 2.4 mm3/s");
}
// extra.speed wins; travel counted separately
{
  const seq = new Seq([
    new Arc(10, 0, { width: 0.75, hl: 0.2, z: 0.2, speed: 600 }),
    new Arc(20, 0, { width: 0, z: 0.2 }),
    new Arc(10, 0, { width: 0.75, hl: 0.2, z: 0.4 }),
  ]);
  const t = layerTiming(seq, PRINTER);
  // Intentional M14 change: bands follow the absolute z at which each flat arc is printed
  // (previously k=0,1, attributed to the starting z).
  ok(t.index.length === 2 && t.index[0] === 1 && t.index[1] === 2, "two layers k=1,2 (band of printed z)");
  near(t.extrudeTime[0], 1.0, "extra.speed 600 mm/min: 10 mm → 1 s");
  near(t.travelTime[0], 0.2, "travel 20 mm at 6000 mm/min → 0.2 s (printed at z 0.2)");
  near(t.travelTime[1], 0, "second band has no travel");
  near(t.time[0], 1.2, "first band time = extrude 1.0 + travel 0.2");
  near(t.time[1], 0.5, "second band time = extrude 0.5");
  near(t.volume[1], 1.5, "second band volume");
  near(t.flowRate[1], 3.0, "flow uses extrude time only: 1.5 / 0.5");
  near(t.timePerMm3[1], 0.5 / 1.5, "time per mm3 of second band");
  near(t.timePerMm3[0], 1.2 / 1.5, "time per mm3 includes travel");
  near(t.totalTime, gcodeStats(seq, PRINTER).minutes * 60, "seq total time = gcodeStats");
}

// ---------- 2. per-layer sums equal totals; consistency with volumeByZ / streamBlockVolume ----------
function checkModel(name, block, opts) {
  const t = layerTiming(block, opts);
  const vb = volumeByZ(block, opts);
  near(sum(t.volume), t.total, name + ": Σ layer volume = total", 1e-9 * (1 + t.total));
  near(t.total, vb.total, name + ": total = volumeByZ total", 1e-12 * (1 + vb.total));
  let sv = 0, st = 0, last = null;
  for (const r of streamBlockVolume(block, opts)) { sv = r.volume; last = r; }
  near(t.total, sv, name + ": total = streamBlockVolume final volume", 1e-9 * (1 + sv));
  let arcT = 0;
  for (const r of streamArcTiming(block, opts)) arcT += r.dt;
  near(t.totalTime, arcT, name + ": Σ layer time = Σ streamArcTiming dt", 1e-9 * (1 + arcT));
  near(t.totalTime, gcodeStats(block, opts).minutes * 60, name + ": total time = gcodeStats minutes", 1e-7 * (1 + t.totalTime));
  near(sum(t.time), t.totalTime, name + ": Σ layer time = totalTime", 1e-9 * (1 + t.totalTime));
  let layers = 0, cv = 0, ctime = 0, sameRec = true, first = null, bad = 0;
  for (const r of streamLayerTiming(block, opts)) {
    if (first === null) first = r; else if (r !== first) sameRec = false;
    layers++;
    cv = r.cumulativeVolume; ctime = r.cumulativeTime;
    if (!(r.volume >= 0 && r.time >= 0 && r.flowRate >= 0 && r.timePerMm3 >= 0)) bad++;
    if (r.volume > 0 && Math.abs(r.timePerMm3 - r.time / r.volume) > 1e-9 * (1 + r.timePerMm3)) bad++;
  }
  ok(layers === t.index.length, name + ": streamLayerTiming yields one record per layer (" + layers + ")");
  ok(sameRec, name + ": streamLayerTiming reuses one record");
  ok(bad === 0, name + ": per-layer numbers sane");
  near(cv, t.total, name + ": streamed cumulative volume ends at total", 1e-9 * (1 + t.total));
  near(ctime, t.totalTime, name + ": streamed cumulative time ends at totalTime", 1e-9 * (1 + t.totalTime));
  let minT = Infinity, maxF = 0;
  for (let j = 0; j < t.index.length; j++) { if (t.time[j] < minT) minT = t.time[j]; if (t.flowRate[j] > maxF) maxF = t.flowRate[j]; }
  log(name + ": layers=" + t.index.length + " V=" + t.total.toFixed(6) + " mm3, time=" + t.totalTime.toFixed(3)
    + " s (travel " + t.totalTravelTime.toFixed(3) + " s), mean s/mm3=" + (t.totalTime / t.total).toFixed(5)
    + ", min layer time=" + minT.toFixed(3) + " s, max layer flow=" + maxF.toFixed(3) + " mm3/s");
  return t;
}
const ring = new Seq([new Arc(10, 90), new Arc(10, 90), new Arc(10, 90), new Arc(10, 90)]);
const hx = new Helix(ring, { hl: 0.2, H: 2, ew_bottom: 1, ew_top: 0.5 });
checkModel("Helix", hx, PRINTER);
checkModel("Tripod", tripod(), PRINTER);
checkModel("Capstan", capstan(), PRINTER);

// Helix rises continuously: volume is spread over bands, each band time > 0
{
  const t = layerTiming(hx, PRINTER);
  let allPos = true;
  for (let j = 0; j < t.index.length; j++) if (!(t.time[j] > 0)) allPos = false;
  ok(t.index.length >= 10 && allPos, "Helix: bands across z, each with positive time (" + t.index.length + ")");
}

// ---------- 3. cooling flag ----------
{
  const line = new Seq([new Arc(10, 0, { width: 0.75, hl: 0.2, z: 0.2 })]);
  const got = [];
  for (const r of streamLayerTiming(line, { ...PRINTER, minLayerTime: 2 })) got.push([r.coolingOk, r.coolingScale]);
  ok(got.length === 1 && got[0][0] === false, "minLayerTime 2 s > 0.5 s: coolingOk false");
  near(got[0][1], 0.25, "coolingScale = 0.5 / 2");
  const got2 = [];
  for (const r of streamLayerTiming(line, { ...PRINTER, minLayerTime: 0.4 })) got2.push(r.coolingOk);
  ok(got2[0] === true, "minLayerTime 0.4 s < 0.5 s: coolingOk true");
}

// ---------- M13: volume and time from a single walk ----------
{
  const src = new Seq([
    new Arc(10, 0, { width: 0.75, hl: 0.2 }),
    new Arc(40, 0, { width: 0.6, hl: 0.2, dz: 0.7, dw: 0.1, dhl: 0.05 }),
    new Arc(0, 0, { width: 0, dz: -0.1 }),
    new Arc(20, 0, { width: 0, dz: 1.3 }),
    new Arc(30, 0, { width: 0.5, hl: 0.2, dz: -2.2, speed: 900 }),
  ]);
  let walks = 0;
  const counted = { arcs(ctx) { walks++; return src.arcs(ctx); } };
  const t = layerTiming(counted, PRINTER);
  ok(walks === 1, "M13 layerTiming walks arcs once (" + walks + ")");
  walks = 0;
  let layers = 0;
  for (const r of streamLayerTiming(counted, PRINTER)) { if (r) layers++; }
  ok(walks === 1 && layers === t.index.length, "M13 streamLayerTiming walks arcs once (" + walks + ")");
  const vb = volumeByZ(src, PRINTER);
  let agree = true;
  for (let j = 0; j < t.index.length; j++) {
    let v = 0;
    for (let q = 0; q < vb.index.length; q++) if (vb.index[q] === t.index[j]) v = vb.volume[q];
    if (Math.abs(v - t.volume[j]) > 1e-9 * (1 + Math.abs(v))) agree = false;
  }
  ok(agree && t.index.length > vb.index.length - 1, "M13 fused bands agree with volumeByZ");

  walks = 0;
  const timed = [];
  for (const r of streamArcTiming(counted, PRINTER)) timed.push({ dt: r.dt, feed: r.feed, layer: r.layer, volume: r.volume });
  ok(walks === 1, "M13 streamArcTiming walks arcs once (" + walks + ")");
  walks = 0;
  let j = 0, carried = true;
  for (const r of streamBlockVolume(counted, PRINTER)) {
    const q = timed[j++];
    if (!q || !Number.isFinite(r.dt) || !Number.isFinite(r.feed) || r.dt !== q.dt || r.feed !== q.feed || r.volume !== q.volume) carried = false;
  }
  ok(carried && j === timed.length && walks === 1, "M13 streamBlockVolume carries the same dt/feed as streamArcTiming");
  near(timed[0].feed, 1200, "M13 first arc feed 1200 mm/min");
  near(timed[0].dt, 0.5, "M13 first arc dt 0.5 s");
  ok(timed[2].dt === 0 && timed[2].feed === 0, "M13 zero-length arc has zero dt and feed");
  near(timed[3].feed, 6000, "M13 travel feed");
  near(timed[4].dt, 2, "M13 explicit feed 900 mm/min: 30 mm → 2 s");

  const travelOnly = layerTiming(new Seq([
    new Arc(0, 0, { width: 0, dz: 2 }),
    new Arc(10, 0, { width: 0 }),
    new Arc(0, 0, { width: 0, dz: -2 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2 }),
  ]), PRINTER);
  ok(travelOnly.index.length === 2 && travelOnly.index[0] === 0 && travelOnly.index[1] === 10
    && travelOnly.volume[1] === 0 && travelOnly.travelTime[1] > 0, "M13 travel-only bands retained by layerTiming");
  const empty = layerTiming(new Seq([]), PRINTER);
  ok(empty.index.length === 0 && empty.total === 0 && empty.totalTime === 0, "M13 empty block");
}

// ---------- M14: dense band tables and flat arcs at absolute z ----------
{
  // Intentional M14 change: before M14 this first arc (starting at tracked z 0) went to band 0.
  const flat = new Seq([
    new Arc(10, 0, { width: 0.5, hl: 0.2, z: 1.0 }),
    new Arc(10, 0, { width: 0, z: -0.4 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2, z: -0.4 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2 }),
    new Arc(0, 0, { width: 0, z: 3 }),
  ]);
  const v = volumeByZ(flat, PRINTER);
  const t = layerTiming(flat, PRINTER);
  ok(Array.from(v.index).join(",") === "-2,5", "M14 intentional: absolute-z flat extrusion goes to its printed band (" + Array.from(v.index).join(",") + ")");
  near(v.volume[0], 2, "M14 negative band collects absolute and following flat arcs");
  near(v.volume[1], 1, "M14 entire absolute-z arc volume goes to one band");
  ok(Array.from(t.index).join(",") === "-2,5", "M14 layerTiming uses the same printed bands");
  near(t.travelTime[0], 0.1, "M14 flat travel at absolute z −0.4");
  let layers = [];
  for (const r of streamArcTiming(flat, PRINTER)) layers.push(r.layer);
  ok(layers.slice(0, 4).join(",") === "5,-2,-2,-2", "M14 streamArcTiming layer of flat arcs (" + layers.slice(0, 4).join(",") + ")");

  // Grow the dense table upward and downward many times, leaving gaps.
  const items = [];
  const bands = [0];
  for (let i = 1; i <= 80; i++) { bands.push(3 * i); bands.push(-2 * i); }
  for (let i = 0; i < bands.length; i++) {
    const k = bands[i];
    items.push(new Arc(10, 0, { width: i % 5 === 0 ? 0.5 : (i % 3 === 0 ? 0 : 0.5), hl: 0.2, z: k * 0.2 }));
  }
  const grown = new Seq(items);
  const gv = volumeByZ(grown, PRINTER), gt = layerTiming(grown, PRINTER);
  const expected = bands.slice().sort((a, b) => a - b);
  let expV = 0, ev = true, et = true;
  const volumeOf = new Map();
  const travelOf = new Map();
  for (let i = 0; i < items.length; i++) {
    let travel = false;
    for (const a of items[i].arcs()) travel = a[2].width === 0;
    volumeOf.set(bands[i], travel ? 0 : 1);
    travelOf.set(bands[i], travel);
    if (!travel) expV++;
  }
  et = gt.index.length === expected.length;
  for (let j = 0; et && j < expected.length; j++) {
    const k = expected[j];
    if (gt.index[j] !== k || Math.abs(gt.zLo[j] - k * 0.2) > 1e-12 || Math.abs(gt.volume[j] - volumeOf.get(k)) > 1e-12) et = false;
    if ((gt.travelTime[j] > 0) !== travelOf.get(k)) et = false;
  }
  let q = 0;
  for (let j = 0; j < expected.length; j++) {
    const k = expected[j];
    if (travelOf.get(k)) continue;
    if (gv.index[q] !== k || Math.abs(gv.volume[q] - 1) > 1e-12) ev = false;
    q++;
  }
  ok(et, "M14 dense table grows in both directions, sorted, gaps omitted (" + gt.index.length + " bands)");
  ok(ev && gv.index.length === expV, "M14 volumeByZ grows in both directions and omits travel-only bands");
  near(gv.total, expV, "M14 grown table total volume", 1e-9);

  const continuous = new Seq([
    new Arc(10, 0, { width: 0.5, hl: 0.2, z: 0 }),
    new Arc(30, 0, { width: 0.5, hl: 0.2, dz: 0.6 }),
    new Arc(30, 0, { width: 0.5, hl: 0.2, dz: -0.6 }),
  ]);
  const cv = volumeByZ(continuous, PRINTER);
  ok(cv.index.length === 3, "M14 continuous dz ramps still split across bands");
  near(cv.volume[0], 3, "M14 continuous ramp band 0");
  near(cv.volume[1], 2, "M14 continuous ramp band 1");
  near(cv.volume[2], 2, "M14 continuous ramp band 2");

  // Extremely sparse absolute heights retain all values without allocating the whole range.
  const sparse = new Seq([
    new Arc(10, 0, { width: 0.5, hl: 0.2, z: 200000 }),
    new Arc(10, 0, { width: 0, z: 0 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2, z: -200000 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2, z: 200000 }),
  ]);
  const st = layerTiming(sparse, PRINTER), sv = volumeByZ(sparse, PRINTER);
  ok(Array.from(st.index).join(",") === "-1000000,0,1000000", "M14 extremely sparse bands retained and sorted");
  near(st.total, 3, "M14 extremely sparse total volume");
  near(st.volume[2], 2, "M14 extremely sparse repeated band accumulates");
  ok(Array.from(sv.index).join(",") === "-1000000,1000000", "M14 extremely sparse volumeByZ");
}

// ---------- M15: opt-in per-layer cooling ----------
{
  const cases = [
    ["tripod", (extra) => tripod(Object.assign({ H: 1.2, tol: 0.05, maxSeg: 2 }, extra))],
    ["capstan", (extra) => capstan(Object.assign({ l_tot: 120, n_spokes: 5, tol: 0.05 }, extra))],
  ];
  let totalChecks = 0;
  for (let ci = 0; ci < cases.length; ci++) {
    const name = cases[ci][0];
    const mk = cases[ci][1];
    const cooling = { kCool: 0.006, minSpeed: 4 };
    const base = mk({});
    const off = mk({ cooling: false });
    const cooled = mk({ cooling });
    ok(!base.cooling && !off.cooling && cooled.cooling === cooling, name + ": cooling is opt-in");

    const table = cooled.coolingTable();
    const timing = layerTiming(base, { layerHeight: base.hl });
    let tableOk = table.index.length === timing.index.length;
    let bedOk = true, rangeOk = true, slowed = 0;
    const lookup = new Map();
    for (let j = 0; j < table.index.length; j++) {
      if (table.index[j] !== timing.index[j] || table.volume[j] !== timing.volume[j] ||
          table.length[j] !== timing.extrudeLength[j]) tableOk = false;
      const expected = computeCoolingSpeed(timing.volume[j], timing.extrudeLength[j],
        table.perimeter[j], table.area[j], base.hl, cooling, undefined, table.z[j]);
      if (table.speed[j] !== expected || !(table.perimeter[j] > 0) || !(table.area[j] > 0)) tableOk = false;
      if (table.z[j] <= 0.8 && table.speed[j] !== 1200) bedOk = false;
      if (!(table.speed[j] >= 240 - 1e-9 && table.speed[j] <= 1200 + 1e-9)) rangeOk = false;
      if (table.speed[j] < 1200 - 1e-9) slowed++;
      lookup.set(table.index[j], table.speed[j]);
    }
    ok(tableOk, name + ": cooling table feeds layerTiming volume/length and outline data to computeCoolingSpeed");
    ok(bedOk, name + ": bed layers use full nominal speed");
    ok(rangeOk && slowed > 0, name + ": cooling slows upper layers within min/max speed");

    // Compare both streams without storing all arcs.
    const compare = (a, b, enabled) => {
      const ia = a.arcs()[Symbol.iterator](), ib = b.arcs()[Symbol.iterator]();
      let geometry = true, speeds = true, count = 0, z = 0, reused = true, firstExtra = null;
      for (;;) {
        const x = ia.next(), y = ib.next();
        if (x.done || y.done) {
          if (x.done !== y.done) geometry = false;
          break;
        }
        const p = x.value, q = y.value, pe = p[2], qe = q[2];
        count++;
        const z0 = z;
        const absolute = !!(pe && pe.z != null);
        z = absolute ? pe.z : z + (pe && pe.dz != null ? pe.dz : 0);
        if (p[0] !== q[0] || p[1] !== q[1]) geometry = false;
        for (const key of ["width", "dw", "hl", "dhl", "dz", "z"]) {
          const pv = pe ? pe[key] : undefined, qv = qe ? qe[key] : undefined;
          if (key === "z") { if (pv !== qv) geometry = false; }
          else if ((pv || 0) !== (qv || 0)) geometry = false;
        }
        if (!enabled) {
          if ((qe && qe.speed != null) || (pe && pe.speed != null)) speeds = false;
        } else if (Math.abs(p[0]) > 0 && !(pe && pe.width === 0)) {
          const k = Math.floor((absolute ? z : 0.5 * (z0 + z)) / base.hl + 1e-9);
          if (!qe || qe.speed !== lookup.get(k)) speeds = false;
          if (firstExtra === null) firstExtra = qe;
          else if (firstExtra !== qe) reused = false;
        } else if (qe && qe.speed != null) speeds = false;
      }
      return { geometry, speeds, count, reused };
    };
    const same = compare(base, off, false);
    ok(same.geometry && same.speeds && same.count > 0, name + ": cooling false matches default stream without extra.speed");
    // The default comparison above uses absolute property values; verify default arcs have no speed key.
    let defaultNoSpeed = true;
    for (const a of base.arcs()) if (a[2] && "speed" in a[2]) { defaultNoSpeed = false; break; }
    ok(defaultNoSpeed, name + ": default stream emits no extra.speed");

    const cmp = compare(base, cooled, true);
    ok(cmp.geometry && cmp.count === same.count, name + ": cooled stream preserves path and extrusion geometry");
    ok(cmp.speeds, name + ": every extruding arc carries its layer's cooling speed; travel is unchanged");
    ok(cmp.reused, name + ": cooled stream reuses its extra object");

    const gs0 = gcodeStats(base, PRINTER), gs1 = gcodeStats(cooled, PRINTER);
    near(gs1.filament, gs0.filament,
      name + ": cooling preserves extruded volume", 1e-6);

    let feeds = 0, feedSet = new Set();
    for (const line of gcodeLines(cooled, PRINTER)) {
      const m = / F([0-9.]+)/.exec(line);
      if (m) { feeds++; feedSet.add(Number(m[1])); }
    }
    let gcodeMatch = false;
    for (let j = 0; j < table.speed.length; j++) {
      if (table.speed[j] < 1200 && feedSet.has(Math.round(table.speed[j]))) gcodeMatch = true;
    }
    ok(feeds > 0 && gcodeMatch && feedSet.has(1200), name + ": G-code contains full and reduced cooling feeds");
    totalChecks++;
  }
  ok(totalChecks === 2, "M15 checked both Tripod and Capstan");

  const normal = capstan({ cooling: true, n_spokes: 5, l_tot: 120, tol: 0.05 });
  const left = capstan({ cooling: true, left_handed: true, n_spokes: 5, l_tot: 120, tol: 0.05 });
  const ln = normal.coolingTable(), ll = left.coolingTable();
  let mirrorOk = ln.index.length === ll.index.length;
  for (let j = 0; mirrorOk && j < ln.index.length; j++) {
    if (Math.abs(ln.perimeter[j] - ll.perimeter[j]) > 1e-6 || Math.abs(ln.area[j] - ll.area[j]) > 1e-6) mirrorOk = false;
  }
  ok(mirrorOk, "capstan: left-handed outlines have the same cooling perimeter and area");
  // DrawingRepl is Node-only in host tests (see test-tripod.js).
  if (isNode) {
    const { API_HELP } = await import("../../es6/drawing-repl.js");
    ok(API_HELP.includes("tripod/capstan opts: cooling?"), "API_HELP documents Tripod/Capstan cooling");
  }
}

// ---------- 4. site wiring ----------
ok(siteHas("path-weight/layerTiming") && siteHas("path-weight/streamLayerTiming") && siteHas("path-weight/streamArcTiming"),
  "site exposes layerTiming, streamLayerTiming, streamArcTiming");
const bag = siteGet("path-weight");
ok(bag && typeof bag.layerTiming === "function" && typeof bag.streamLayerTiming === "function", "load bag has M9 functions");

log((fails ? "FAIL" : "PASS") + " test-layer-timing: " + n + " checks, " + fails + " failures" + (isNode ? " (Node)" : " (xst)"));
