// Milestone 5 tests: cumulative extrusion volume (PathWeight.fromBlockVolume, exact dual dw+dhl
// ramps, streamBlockVolume, volumeByZ) vs gcodeStats(...).filament.
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-volume.js
//   T=$(mktemp -d); printf 'await import("%s/cutter-es6/esp32-stream/host/test-volume.js");\n' "$(pwd)" > $T/w.mjs; /workspace/esp32-work/xst64/bin/lin/release/xst $T/w.mjs; rm -rf $T

import { Arc, Seq, Helix, Block, Offset, Reverse } from "../../es6/blocks.js";
import { ata } from "../../es6/connector.js";
import {
  PathWeight, fromBlockVolume, streamBlockVolume, volumeByZ,
} from "../../es6/path-weight.js";
import { SpokeMesh } from "../../es6/spoke-mesh.js";
import { tripod } from "../../es6/tripod.js";
import { capstan } from "../../es6/capstan.js";
import { gcodeLines, gcodeStats, printerDefaults } from "../../es6/gcode.js";
import { siteGet, siteHas } from "../../es6/site.js";

const log = typeof print === "function" ? print : console.log;
const now = () => (typeof performance !== "undefined" && typeof performance.now === "function")
  ? performance.now()
  : Date.now();

let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };
const near = (a, b, m, e = 1e-9) =>
  ok(Number.isFinite(a) && Math.abs(a - b) <= e, m + " (" + a + " vs " + b + ", tol " + e + ")");
const rel = (a, b) => (a - b) / b;
const sci = (x) => Number(x).toExponential(3);

const PRINTER = printerDefaults({});
const FIL_AREA = Math.PI * (PRINTER.filament / 2) ** 2;
/** gcodeStats filament is filament length (mm); volume = length · π·(d/2)² / flow. */
const statsVolume = (block, p = PRINTER) =>
  gcodeStats(block, p).filament * Math.PI * ((p.filament || 1.75) / 2) ** 2;
const volOpts = (p = PRINTER) => ({ width: p.width || p.nozzle, hl: p.layer || 0.2, flow: p.flow || 1 });

const DEG = Math.PI / 180;

// Examples/PowerTransmission/spokeCam, rebuilt without the REPL so it also runs on xst64.
function spokeCamMesh() {
  const oo = Infinity;
  class Cam extends Block {
    constructor(r1, r2, r3, r4, e, rh, d = 0, wo = 0.5, wh = 0.1) {
      super();
      this.ostart = [0, -r1 + wo / 2, 0, 0];
      this.oline = new Offset(new Seq([
        ata([0, 0, 0], [0, 2 * r1 + e, Math.PI], r1, r2, r3, { width: wo }),
        ata([0, 2 * r1 + e, Math.PI], [0, 0, 0], r2, r1, r4, { width: wo }),
      ]), wo / 2);
      this.istart = [0, -rh - wh / 2, 0, 0];
      this.wo = wo;
      this.wi = wh;
      const hh = ata([0, 0, 0], [0, 2 * rh - d, Math.PI], rh, oo, 0, { width: wh });
      this.iline = new Offset(new Seq([hh, new Reverse(hh)]), -wh / 2);
    }
  }
  const cam = new Cam(10, 5, 30, -30, 5, 2.5, 0.5, 1.0, 0.5);
  return new SpokeMesh({
    ostart: cam.ostart, oline: cam.oline, istart: cam.istart, iline: cam.iline,
    H: 10, hl: 0.2, n: 17, m: 5, rfo: 1, rfi: 0.5, sa: 45 * DEG, wo: cam.wo, wi: cam.wi,
  });
}

function countDualRamps(block) {
  let c = 0, arcs = 0;
  for (const [, , ex] of block.arcs()) {
    arcs++;
    if (ex && ex.dw && ex.dhl && ex.width !== 0) c++;
  }
  return [c, arcs];
}

function roundTrip(pw, samples) {
  const L = pw.length, T = pw.totalVolume;
  let worstS = 0, worstV = 0;
  for (let k = 0; k <= samples; k++) {
    const s = (L * k) / samples;
    const v = pw.volumeAt(s);
    if (v > 0 && v < T) {
      const s2 = pw.sAt(v);
      // compare in volume too: on zero-volume flats sAt returns the flat's left end
      const d = Math.abs(s2 - s);
      if (d > worstS && Math.abs(pw.volumeAt(s2) - v) > 1e-9 * T) worstS = d;
      else if (d > worstS && Math.abs(pw.volumeAt(s2) - v) <= 1e-9 * T) { /* flat: position ambiguous */ }
      const v2 = pw.volumeAt(pw.sAt(v));
      worstV = Math.max(worstV, Math.abs(v2 - v));
    }
  }
  return [worstS, worstV];
}

// ---------- 1. dual dw+dhl ramp vs fine numerical reference ----------
{
  const cases = [
    // [len, width(mid), dw, hl(mid), dhl]
    [10, 0.8, 0.4, 0.3, 0.2],
    [7, 0.6, -0.3, 0.2, -0.1],
    [5, 1.0, 0.5, 0.2, 0.2],   // hl 0.1 → 0.3
    [12, 0.5, -0.4, 0.25, 0.3],
    [3, 0.7, 0.2, 0.1, -0.2],  // hl ends at 0
  ];
  let worstExact = 0, worstChord = 0, worstPartial = 0, worstInv = 0;
  for (const [len, wm, dw, hm, dh] of cases) {
    const arc = new Seq([new Arc(len, 0, { width: wm, dw, hl: hm, dhl: dh })]);
    const pv = fromBlockVolume(arc);
    const pc = fromBlockVolume(arc, { chord: true });
    // fine reference: composite Simpson on width(u)·hl(u), N even
    const N = 20000;
    const f = (u) => (wm + (u - 0.5) * dw) * (hm + (u - 0.5) * dh);
    let sum = f(0) + f(1);
    for (let k = 1; k < N; k++) sum += f(k / N) * (k % 2 ? 4 : 2);
    const ref = (len * sum) / (3 * N);
    // analytic: len · mean product
    const a0 = wm - 0.5 * dw, a1 = wm + 0.5 * dw, b0 = hm - 0.5 * dh, b1 = hm + 0.5 * dh;
    const analytic = len * ((a0 * b0 + a1 * b1) / 3 + (a0 * b1 + a1 * b0) / 6);
    ok(pv.q !== null, "dual ramp stores a quadratic term (dw " + dw + ", dhl " + dh + ")");
    worstExact = Math.max(worstExact, Math.abs(pv.totalVolume - ref), Math.abs(pv.totalVolume - analytic));
    worstChord = Math.max(worstChord, Math.abs(pc.totalVolume - ref));
    near(pv.totalVolume, statsVolume(arc), "dual ramp total = gcodeStats volume", 1e-12);
    // partial volumes inside the arc vs fine Simpson on [0, u]
    for (let k = 1; k < 10; k++) {
      const u = k / 10;
      const M = 2000;
      let s2 = f(0) + f(u);
      for (let j = 1; j < M; j++) s2 += f((u * j) / M) * (j % 2 ? 4 : 2);
      const part = (len * u * s2) / (3 * M);
      worstPartial = Math.max(worstPartial, Math.abs(pv.volumeAt(len * u) - part));
      const sInv = pv.sAt(part);
      worstInv = Math.max(worstInv, Math.abs(sInv - len * u));
    }
  }
  ok(worstExact < 1e-10, "dual ramps: exact total vs Simpson/analytic, max abs err " + sci(worstExact) + " mm³");
  ok(worstChord > 1e-4, "dual ramps: chord approximation error is visible, max abs err " + sci(worstChord) + " mm³");
  ok(worstPartial < 1e-10, "dual ramps: partial volumeAt(s) vs Simpson, max abs err " + sci(worstPartial) + " mm³");
  ok(worstInv < 1e-8, "dual ramps: sAt inverse vs reference position, max err " + sci(worstInv) + " mm");
  log("INFO dual dw+dhl ramps: exact max err " + sci(worstExact) + " mm³, chord max err " + sci(worstChord) +
    " mm³, partial max err " + sci(worstPartial) + " mm³, inverse max err " + sci(worstInv) + " mm");

  // Helix: width and hl both vary (and hl starts at 0 on the first pass)
  const ring = new Seq([new Arc(10, 90), new Arc(10, 90), new Arc(10, 90), new Arc(10, 90)]);
  const hx = new Helix(ring, { hl: 0.2, H: 2, ew_bottom: 1, ew_top: 0.5 });
  const hv = fromBlockVolume(hx, volOpts());
  const hc = fromBlockVolume(hx, { chord: true });
  const hg = statsVolume(hx);
  near(hv.totalVolume, hg, "Helix exact volume = gcodeStats volume", 1e-9);
  ok(Math.abs(hc.totalVolume - hg) > 1e-4, "Helix chord volume differs from gcodeStats by " + sci(hc.totalVolume - hg));
  log("INFO Helix: exact " + hv.totalVolume.toFixed(9) + " mm³, chord " + hc.totalVolume.toFixed(9) +
    " mm³, gcodeStats " + hg.toFixed(9) + " mm³ (chord rel " + sci(rel(hc.totalVolume, hg)) + ")");
  const [rt] = roundTrip(hv, 3000);
  ok(rt < 1e-8, "Helix round-trip sAt(volumeAt(s)) max err " + sci(rt) + " mm");
}

// ---------- 2. Examples vs gcodeStats ----------
const models = [
  ["Examples/PowerTransmission/spokeCam", spokeCamMesh()],
  ["Examples/ToolsAndFixtures/tripod", tripod()],
  ["Examples/PowerTransmission/capstan", capstan()],
];
for (const [name, block] of models) {
  const [dual, arcs] = countDualRamps(block);
  const t0 = now();
  const pv = fromBlockVolume(block, volOpts());
  const t1 = now();
  const gv = statsVolume(block);
  const t2 = now();
  const pc = fromBlockVolume(block, { ...volOpts(), chord: true });
  const r = rel(pv.totalVolume, gv);
  ok(Math.abs(r) < 1e-9, name + ": fromBlockVolume total vs gcodeStats volume rel " + sci(r));
  let sv = 0, cnt = 0;
  for (const rec of streamBlockVolume(block, volOpts())) { sv = rec.volume; cnt++; }
  near(sv, pv.totalVolume, name + ": streamBlockVolume final volume = total", 1e-9 * Math.max(1, pv.totalVolume));
  ok(cnt === arcs, name + ": streamBlockVolume yields one record per arc (" + cnt + ")");
  const bz = volumeByZ(block, { ...volOpts(), layerHeight: 0.2 });
  near(bz.total, pv.totalVolume, name + ": volumeByZ sum = total", 1e-8 * Math.max(1, pv.totalVolume));
  let mono = true;
  for (let j = 1; j < bz.cumulative.length; j++) if (!(bz.cumulative[j] >= bz.cumulative[j - 1]) || !(bz.index[j] > bz.index[j - 1])) mono = false;
  ok(mono && bz.index.length > 1, name + ": volumeByZ bands sorted, cumulative monotone (" + bz.index.length + " bands)");
  const [rtS, rtV] = roundTrip(pv, 4000);
  ok(rtS < 1e-6, name + ": round-trip sAt(volumeAt(s)) max err " + sci(rtS) + " mm");
  ok(rtV < 1e-9 * pv.totalVolume, name + ": round-trip volumeAt(sAt(v)) max err " + sci(rtV) + " mm³");
  const c = pv.cursor(false);
  let crt = 0;
  for (let k = 0; k <= 4000; k++) {
    const s = (pv.length * k) / 4000;
    const v = c.volumeAt ? c.volumeAt(s) : c.weightAt(s);
    if (v > 0 && v < pv.totalVolume) {
      const s2 = c.sAt(v);
      if (Math.abs(pv.volumeAt(s2) - v) <= 1e-9 * pv.totalVolume) crt = Math.max(crt, Math.abs(s2 - s));
    }
  }
  ok(crt < 1e-6, name + ": cursor forward round-trip max err " + sci(crt) + " mm");
  log("INFO " + name + ": arcs " + arcs + " (dual dw+dhl " + dual + "), length " + pv.length.toFixed(3) +
    " mm, volume " + pv.totalVolume.toFixed(6) + " mm³, gcodeStats " + gv.toFixed(6) + " mm³, rel " + sci(r) +
    ", chord rel " + sci(rel(pc.totalVolume, gv)) + ", filament " + (gv / FIL_AREA).toFixed(3) +
    " mm, bands " + bz.index.length + ", round-trip " + sci(rtS) + " mm, build " + (t1 - t0).toFixed(1) +
    " ms, gcodeStats " + (t2 - t1).toFixed(1) + " ms");
}

// ---------- 3. API details ----------
{
  const blk = new Seq([
    new Arc(10, 0, { width: 0.8, dw: 0.4, hl: 0.2 }),
    new Arc(4, 0, { width: 0 }),
    new Arc(6, 0, { width: 0.6, hl: 0.25 }),
  ]);
  const pv = fromBlockVolume(blk);
  ok(pv.q === null, "no quadratic storage when no arc ramps both dw and dhl");
  near(pv.totalVolume, pv.totalWeight, "totalVolume alias", 0);
  near(pv.volumeAt(7), pv.weightAt(7), "volumeAt alias", 0);
  near(pv.sAt(pv.volumeAt(12)), 10, "sAt inside a travel returns the travel start", 1e-12);
  ok(pv instanceof PathWeight, "fromBlockVolume returns a PathWeight");

  // printer flow / filament scaling: gcodeStats filament grows with flow
  const pf = printerDefaults({ flow: 0.9 });
  const hv = fromBlockVolume(blk, volOpts(pf));
  near(hv.totalVolume, statsVolume(blk, pf), "flow 0.9 matches gcodeStats volume", 1e-12);

  // stream records carry z
  const ring = new Seq([new Arc(10, 90), new Arc(10, 90), new Arc(10, 90), new Arc(10, 90)]);
  const hx = new Helix(ring, { hl: 0.2, H: 2, ew_bottom: 1, ew_top: 0.5 });
  let last = null, zMono = true, prevZ = -1, reused = true, first = null;
  for (const rec of streamBlockVolume(hx)) {
    if (first === null) first = rec; else if (rec !== first) reused = false;
    if (rec.z1 < prevZ - 1e-12) zMono = false;
    prevZ = rec.z1;
    last = { s1: rec.s1, z1: rec.z1, v1: rec.v1 };
  }
  ok(reused, "streamBlockVolume reuses one record object");
  ok(zMono && last && Math.abs(last.z1 - 2) < 1e-9, "streamBlockVolume tracks helix z to H=2 (" + (last && last.z1) + ")");
  near(last.v1, fromBlockVolume(hx).totalVolume, "streamBlockVolume helix total", 1e-12);

  // volumeByZ on a flat stack: two layers via dz steps
  const flat = new Seq([
    new Arc(10, 0, { width: 0.5, hl: 0.2, dz: 0 }),
    new Arc(0, 0, { width: 0, dz: 0.2 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2, dz: 0 }),
  ]);
  // z starts at 0: first bead in band 0, after dz the nozzle is at 0.2 → band 1
  const fb = volumeByZ(flat, { layerHeight: 0.2 });
  ok(fb.index.length === 2 && fb.index[0] === 0 && fb.index[1] === 1, "flat stack: two bands");
  near(fb.volume[0], 1.0, "flat stack band 0 volume", 1e-12);
  near(fb.volume[1], 1.0, "flat stack band 1 volume", 1e-12);

  // constant-rate ramp in z: volume per band proportional to z span; split is exact for constant bead
  const ramp = new Seq([new Arc(10, 0, { width: 0.5, hl: 0.2, dz: 1.0 })]);
  const rb = volumeByZ(ramp, { layerHeight: 0.2 });
  ok(rb.index.length === 5, "z ramp 0→1 over 0.2 bands gives 5 bands (" + rb.index.length + ")");
  let even = true;
  for (let j = 0; j < rb.volume.length; j++) if (Math.abs(rb.volume[j] - 0.2) > 1e-12) even = false;
  ok(even, "z ramp: each band gets 1/5 of the 1.0 mm³");
  // descending z
  const down = new Seq([
    new Arc(0, 0, { width: 0, dz: 1.0 }),
    new Arc(10, 0, { width: 0.5, hl: 0.2, dz: -1.0 }),
  ]);
  const db = volumeByZ(down, { layerHeight: 0.2 });
  near(db.total, 1.0, "descending z ramp total", 1e-12);
  ok(db.index.length === 5 && db.index[0] === 0 && db.index[4] === 4, "descending z ramp covers bands 0..4 (" + Array.from(db.index).join(",") + ")");
}

// ---------- 4. site wiring, REPL help, spokeCam G-code identity ----------
{
  ok(siteHas("path-weight/streamBlockVolume") && siteHas("path-weight/volumeByZ"), "site exposes streamBlockVolume and volumeByZ");
  const bag = siteGet("path-weight");
  ok(bag && bag.streamBlockVolume === streamBlockVolume && bag.volumeByZ === volumeByZ && bag.fromBlockVolume === fromBlockVolume,
    'load("path-weight") bag exports volume helpers');

  if (typeof process !== "undefined") {
    const { DrawingRepl, EXAMPLES, API_HELP } = await import("../../es6/drawing-repl.js");
    ok(API_HELP.includes("volumeAt(s)") && API_HELP.includes("volumeByZ"), "API_HELP documents volume queries");
    const r = new DrawingRepl();
    r.source = async (k) => EXAMPLES[k];
    r.consumeResult = false;
    await r.run(EXAMPLES["Examples/PowerTransmission/spokeCam"], { scriptName: "Examples/PowerTransmission/spokeCam" });
    let gh = 0x811c9dc5, glines = 0;
    for (const line of gcodeLines(r.result.mesh, printerDefaults())) {
      glines++;
      for (let i = 0; i < line.length; i++) {
        gh ^= line.charCodeAt(i);
        gh = Math.imul(gh, 0x01000193);
      }
    }
    const ghash = (gh >>> 0).toString(16).padStart(8, "0");
    ok(glines === 17359, "Examples/PowerTransmission/spokeCam G-code line count unchanged (" + glines + ")");
    ok(ghash === "2a30fce1", "Examples/PowerTransmission/spokeCam G-code checksum byte-identical (" + ghash + ")");
    near(statsVolume(r.result.mesh), statsVolume(models[0][1]), "rebuilt spokeCam matches REPL Examples/PowerTransmission/spokeCam volume", 1e-9);

    const r2 = new DrawingRepl();
    r2.consumeResult = false;
    await r2.run([
      'const { fromBlockVolume, volumeByZ } = await load("path-weight");',
      'const { tripod } = await load("tripod");',
      'const v = fromBlockVolume(tripod({ H: 0.6 }));',
      'return { name: "volTest", total: v.totalVolume, half: v.sAt(v.totalVolume / 2), bands: volumeByZ(tripod({ H: 0.6 })).index.length, info: () => "ok" };',
    ].join("\n"), { scriptName: "volTest" });
    ok(r2.result && r2.result.total > 0 && r2.result.half > 0 && r2.result.bands > 0,
      "REPL load('path-weight') volume queries work (" + (r2.result && r2.result.total) + ")");
  }
}

log((fails === 0 ? "PASS " : "FAIL ") + n + " checks" + (fails ? " (" + fails + " failed)" : ""));
if (fails > 0) throw new Error("test-volume failed: " + fails + " failures");
