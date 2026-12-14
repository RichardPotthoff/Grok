#!/usr/bin/env node
// Host tests for Helix pass count, top-ring taper, and the duck job.
//   node test-helix.js
import assert from "node:assert/strict";
import { Helix, Seq, Arc, helixPassCount, helixBeadHl } from "../es6/blocks.js";
import { cutterCbState, cutterArcsCb } from "./cutter-cb.js";
import { cutterCursor, cursorNext } from "./cutter-cursor.js";
import { buildDuck } from "./bench-cases.js";
import { gcodeLines } from "../es6/gcode.js";

const outline = new Seq([new Arc(10, 0), new Arc(10, 0), new Arc(10, 0), new Arc(10, 0)]);
const OL = 40;

function walkPasses(rows, L) {
  const groups = [];
  let z = 0, acc = 0, g = null;
  for (const [len, , ex] of rows) {
    if (!g) g = { z0: z, z1: z, dz: 0, hlStart: ex.hl - ex.dhl / 2, hlEnd: 0, L: 0, arcs: 0 };
    z += ex.dz;
    acc += len;
    g.L += len; g.dz += ex.dz; g.arcs++; g.z1 = z; g.hlEnd = ex.hl + ex.dhl / 2;
    if (acc >= L - 1e-9) { groups.push(g); g = null; acc = 0; }
  }
  if (g) groups.push(g);
  return groups;
}

function genRows(h) {
  const rows = [];
  for (const r of h.arcs()) rows.push([r[0], r[1], { ...r[2] }]);
  return rows;
}

function cbRows(h) {
  const st = cutterCbState(h);
  const rows = [];
  cutterArcsCb((r) => { rows.push([r[0], r[1], { ...r[2] }]); }, st);
  return rows;
}

function curRows(h) {
  const c = cutterCursor(cutterCbState(h));
  const rows = [];
  for (let r; (r = cursorNext(c)) !== null; ) rows.push([r[0], r[1], { ...r[2] }]);
  return rows;
}

function sameRows(a, b) {
  assert.equal(a.length, b.length, "row count gen vs other");
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i][0], b[i][0], "s @" + i);
    assert.equal(a[i][1], b[i][1], "dth @" + i);
    for (const k of ["width", "dw", "hl", "dhl", "dz"]) {
      assert.ok(Object.is(a[i][2][k], b[i][2][k]), k + " @" + i + " " + a[i][2][k] + " vs " + b[i][2][k]);
    }
  }
}

function checkCase(name, H, hl, expectPasses) {
  const h = new Helix(outline, { H, hl, ew_bottom: 1, ew_top: 0.5 });
  assert.equal(helixPassCount(H, hl), expectPasses, name + " helixPassCount");
  assert.equal(h.computeLength(), OL * expectPasses, name + " computeLength");
  const g = genRows(h);
  sameRows(g, cbRows(h));
  sameRows(g, curRows(h));
  const passes = walkPasses(g, OL);
  assert.equal(passes.length, expectPasses, name + " emitted passes, got " + passes.length);
  const last = passes[passes.length - 1];
  const first = passes[0];
  assert.ok(Math.abs(first.z0) < 1e-12, name + " starts at z=0");
  assert.ok(Math.abs(last.z1 - H) < 1e-9, name + " finishes at H, z1=" + last.z1);
  assert.ok(Math.abs(last.dz) < 1e-12, name + " finishing pass is flat, dz=" + last.dz);
  assert.ok(first.hlStart < 1e-12, name + " first bead starts at hl=0, got " + first.hlStart);
  assert.ok(last.hlEnd < 1e-12, name + " finishing pass tapers hl to 0, got " + last.hlEnd);
  const zNet = passes.reduce((s, p) => s + p.dz, 0);
  assert.ok(Math.abs(zNet - H) < 1e-9, name + " net Δz is H, got " + zNet);
  return { name, H, hl, passes: passes.length, z1: last.z1, hlEnd: last.hlEnd };
}

// H exact multiple of hl: rising H/hl plus one finishing pass
const r1 = checkCase("H=10 hl=0.2 (exact multiple, duck helix)", 10, 0.2, 51);
// H not a multiple of hl: last rising ends at H, then one finishing pass
// (Richard's H+0.5*hl bound would skip the finishing pass here)
const r2 = checkCase("H=10 hl=0.3 (not a multiple)", 10, 0.3, 35);
// H < hl: one rising pass that clamps at H, then a finishing taper
const r3 = checkCase("H=0.1 hl=0.2 (H<hl)", 0.1, 0.2, 2);
// H == hl
const r4 = checkCase("H=0.2 hl=0.2 (H=hl)", 0.2, 0.2, 2);

// The 0.5*hl bound is right for the exact-multiple duck, wrong otherwise
assert.equal(helixPassCount(10, 0.2), 51);
assert.ok(10 < 10 + 0.5 * 0.2); // last rising 10 is included
assert.ok(!(10.2 < 10 + 0.5 * 0.2)); // finishing 10.2 would be excluded — duck happens to be ok
assert.ok(!(10.2 < 10 + 0.5 * 0.3)); // finishing layer 10.2 skipped for hl=0.3 — not ok

// Bead height: unclamped z on the finishing pass is what lets hl go to 0
assert.equal(helixBeadHl(10, 0.2, 10), 0.2); // hl+(H-z) keeps this exact
assert.ok(Math.abs(helixBeadHl(10.2, 0.2, 10)) < 1e-12, "taper end ~0");
assert.equal(helixBeadHl(0, 0.2, 10), 0);
assert.equal(helixBeadHl(0.1, 0.2, 0.1), 0.1);

// Duck cookie cutter: 51 helix passes, printed Z finishes at 15.000
const { block, printer } = buildDuck();
function findHelix(b) {
  if (!b) return null;
  if (b.type === "helix") return b;
  if (b.helix && b.helix.type === "helix") return b.helix;
  if (b.places) {
    for (const pl of b.places) {
      const h = findHelix(pl.of || pl.block || pl);
      if (h) return h;
    }
  }
  if (b.of) return findHelix(b.of);
  if (Array.isArray(b.items)) { // v107: seq + placeat
    for (const k of b.items) {
      const h = findHelix(k);
      if (h) return h;
    }
  }
  if (Array.isArray(b.parts)) {
    for (const p of b.parts) {
      const h = findHelix(p);
      if (h) return h;
    }
  }
  return null;
}
const hx = findHelix(block);
assert.ok(hx, "duck job has a Helix");
assert.equal(hx.H, 10);
assert.equal(hx.hl, 0.2);
const L = hx.outline.length();
const duckRows = genRows(hx);
const duckPasses = walkPasses(duckRows, L);
assert.equal(duckPasses.length, 51, "duck helix passes, got " + duckPasses.length);
assert.ok(Math.abs(duckPasses[duckPasses.length - 1].z1 - 10) < 1e-9, "duck helix ends at H=10");
assert.ok(duckPasses[duckPasses.length - 1].hlEnd < 1e-12, "duck finishing pass tapers hl to 0");
assert.equal(hx.computeLength(), L * 51);

let zMax = 0, lastZ = null, gLines = 0;
for (const line of gcodeLines(block, printer)) {
  gLines++;
  const m = / Z(-?\d+(?:\.\d+)?)/.exec(line);
  if (m) {
    lastZ = parseFloat(m[1]);
    if (lastZ > zMax) zMax = lastZ;
  }
}
assert.ok(Math.abs(zMax - 15) < 5e-4, "duck printed zMax, got " + zMax);
assert.ok(Math.abs(lastZ - 15) < 5e-4, "duck last Z, got " + lastZ);

const cases = [r1, r2, r3, r4];
console.log(JSON.stringify({
  ok: true,
  cases,
  duck: {
    helixPasses: duckPasses.length,
    helixZ1: duckPasses[duckPasses.length - 1].z1,
    zMax,
    lastZ,
    gcodeLines: gLines,
    computeLength: hx.computeLength(),
    outlineL: L,
  },
}, null, 2));
