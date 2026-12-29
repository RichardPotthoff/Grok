// Milestone 11 tests: frozen-module (preloaded XS) safety of the hingebot port modules
// es6/path-weight.js, es6/tripod.js, es6/capstan.js, plus es6/spoke-mesh.js and es6/blocks.js (M2/M7/M8).
//
// Preloaded modules live in flash: their functions, class prototypes and (for objects the linker
// keeps frozen) module-level objects cannot be written. This test freezes every export of those
// modules (recursively, with prototypes) and the site library bags, then runs Tripod / Capstan /
// PathWeight / volume / layer-timing / bound and checks the results equal the unfrozen results.
// On host xst it uses XS lockdown() + harden() (SES deep freeze); on Node it uses a recursive
// Object.freeze. Module-scope variables are not reachable from outside, so the static audit in
// PLAN.md (M11) covers private module-level state.
// Runs under both Node and host Moddable xst64 (no node:* imports):
//   node cutter-es6/esp32-stream/host/test-frozen.js
//   printf 'await import("/workspace/hingebot-js/grok/cutter-es6/esp32-stream/host/test-frozen.js");\n' > /workspace/hingebot-js/m11work/w.mjs && /workspace/esp32-work/xst64/bin/lin/release/xst /workspace/hingebot-js/m11work/w.mjs

import * as Blocks from "../../es6/blocks.js";
import * as PW from "../../es6/path-weight.js";
import * as SM from "../../es6/spoke-mesh.js";
import * as T from "../../es6/tripod.js";
import * as C from "../../es6/capstan.js";
import * as G from "../../es6/gcode.js";
import * as Site from "../../es6/site.js";
import * as LM from "../../es6/linear-mesh.js";
import * as HK from "../../es6/hinge-kinematics.js";
import * as KP from "../../es6/klipper-proto.js";
import * as KS from "../../es6/klipper-mcu-sim.js";
import * as KH from "../../es6/klipper-host.js";
import * as XKlipperThermalModule from "../../es6/klipper-thermal.js";
import * as XKlipperTwinModule from "../../es6/klipper-twin.js";
import * as XKlipperDriverModule from "../../es6/klipper-driver.js";
import * as LC from "../../es6/layer-cooling.js";

const log = typeof print === "function" ? print : console.log;
const isNode = typeof process !== "undefined" && process.versions && process.versions.node;
let n = 0, fails = 0;
const ok = (c, m) => { if (c) n++; else { fails++; log("FAIL: " + m); } };

function deepFreeze(v, seen) {
  if (v === null || (typeof v !== "object" && typeof v !== "function")) return v;
  if (seen.has(v)) return v;
  seen.add(v);
  for (const k of Reflect.ownKeys(v)) {
    const d = Object.getOwnPropertyDescriptor(v, k);
    if (d && "value" in d) deepFreeze(d.value, seen);
  }
  if (typeof v === "function" && v.prototype) deepFreeze(v.prototype, seen);
  const proto = Object.getPrototypeOf(v);
  if (proto && proto !== Object.prototype && proto !== Function.prototype) deepFreeze(proto, seen);
  Object.freeze(v);
  return v;
}

const NSS = [["blocks", Blocks], ["path-weight", PW], ["spoke-mesh", SM], ["tripod", T], ["capstan", C], ["gcode", G], ["site", Site], ["linear-mesh", LM], ["hinge-kinematics", HK], ["klipper-proto", KP], ["klipper-mcu-sim", KS], ["klipper-host", KH], ["klipper-thermal", XKlipperThermalModule], ["klipper-twin", XKlipperTwinModule], ["klipper-driver", XKlipperDriverModule], ["layer-cooling", LC]];

function freezeAll() {
  const useXS = typeof harden === "function" && typeof lockdown === "function";
  if (useXS) lockdown();
  const seen = new Set();
  let count = 0;
  for (const [, ns] of NSS) {
    for (const k of Object.keys(ns)) {
      const v = ns[k];
      if (useXS) harden(v); else deepFreeze(v, seen);
      count++;
    }
  }
  // site bags (built at preload on the board)
  for (const key of ["blocks", "spoke", "tripod", "capstan", "path-weight", "gcode", "linear-mesh", "hinge-kinematics", "klipper-proto", "klipper-mcu-sim", "klipper-host", "klipper-thermal", "klipper-driver", "klipper-twin"]) {
    if (Site.siteHas(key)) { const bag = Site.siteGet(key); if (useXS) harden(bag); else deepFreeze(bag, seen); }
  }
  return { useXS, count };
}

// Result signature: counts and sums that change if anything silently misbehaves.
function signature() {
  const out = {};
  const run = (name, fn) => {
    try { out[name] = fn(); } catch (e) { out[name] = "THROWS " + e; }
  };
  run("klipper-proto", () => {
    const d = new KP.DataDictionary({ commands: { "queue_step oid=%c interval=%u count=%hu add=%hi": 3 }, responses: { "clock clock=%u": 4 } });
    const b = new Uint8Array(64);
    const e = d.encodeBlock(b, 0, 2, "queue_step", 1, 100, 3, -1);
    const out = [];
    new KP.BlockParser().push(b, 0, e, (buf, off) => out.push(d.decodeBlock(buf, off)[0].params.add));
    return out.join(",");
  });
  run("klipper-mcu-sim", () => {
    const sim = new KS.KlipperMcuSim();
    const b = new Uint8Array(64);
    const send = (seq, name, ...args) => {
      const e = sim.dict.encodeBlock(b, 0, seq, name, ...args);
      return sim.receive(b, 0, e);
    };
    send(0, "allocate_oids", 1);
    send(1, "config_stepper", 0, 1, 2, 0, 2);
    send(2, "finalize_config", 1);
    send(3, "set_next_step_dir", 0, 1);
    send(4, "reset_step_clock", 0, 0);
    send(5, "queue_step", 0, 10, 4, 0);
    sim.advance(40);
    return String(sim.twin.axes.x);
  });
  run("klipper-host", () => {
    const h = new KH.KlipperHost({ configure: true });
    const sim = new KS.KlipperMcuSim();
    for (const b of h.gcode(["G1 X2 Y-1 E0.2 F1200", "G1 X-1 Y2 E0.4"])) sim.receive(b);
    sim.advanceTo(Math.ceil(h.startClock + h.time * h.clockFreq) + 1000);
    return [sim.position(0), sim.position(1), sim.position(3), h.steps, h.queueSteps, sim.shutdownReason].join(",");
  });
  const arcSig = (blk) => { let c = 0, s = 0, z = 0; for (const a of blk.arcs()) { c++; s += Math.abs(a[0]); if (a[2] && a[2].z != null) z += a[2].z; } return c + "/" + s.toFixed(6) + "/" + z.toFixed(6); };
  run("tripod.arcs", () => arcSig(T.tripod()));
  run("capstan.arcs", () => arcSig(C.capstan()));
  run("tripod.gcode", () => { let c = 0, h = 0; for (const l of G.gcodeLines(T.tripod())) { c++; h = (h + l.length) | 0; } return c + "/" + h; });
  run("capstan.gcode", () => { let c = 0, h = 0; for (const l of G.gcodeLines(C.capstan())) { c++; h = (h + l.length) | 0; } return c + "/" + h; });
  run("tripod.outlines", () => { const o = T.tripodOutlines(); return Object.keys(o).length; });
  run("tripod.stretch", () => { const o = T.tripodOutlines(); const a = PW.fromStretch(o.oline || o.outer, null); return a.totalWeight.toFixed(6); });
  run("capstan.geometry", () => Object.keys(C.capstanGeometry()).length);
  run("tripod.fromBlockVolume", () => PW.fromBlockVolume(T.tripod()).totalWeight.toFixed(6));
  run("capstan.fromBlockVolume", () => PW.fromBlockVolume(C.capstan()).totalWeight.toFixed(6));
  run("capstan.fromStretch", () => PW.fromStretch(C.capstan(), null).totalWeight.toFixed(6));
  run("tripod.streamVolume", () => { let v = 0; for (const r of PW.streamBlockVolume(T.tripod())) v = r.v1; return v.toFixed(6); });
  run("tripod.volumeByZ", () => { const v = PW.volumeByZ(T.tripod()); return v.index.length + "/" + v.total.toFixed(6); });
  run("tripod.layerTiming", () => { const v = PW.layerTiming(T.tripod()); return v.index.length + "/" + v.totalTime.toFixed(6); });
  run("capstan.layerTiming", () => { const v = PW.layerTiming(C.capstan()); return v.index.length + "/" + v.totalTime.toFixed(6); });
  run("capstan.streamLayerTiming", () => { let c = 0, t = 0; for (const r of PW.streamLayerTiming(C.capstan(), { minLayerTime: 5 })) { c++; t += r.time; } return c + "/" + t.toFixed(6); });
  run("capstan.streamArcTiming", () => { let c = 0; for (const r of PW.streamArcTiming(C.capstan())) c++; return c; });
  run("tripod.cursor", () => { const pw = PW.fromBlockVolume(C.capstan()); const cur = pw.cursor(true); let s = 0; for (let k = 0; k <= 50; k++) s += cur.sAt(pw.totalWeight * k / 50); return s.toFixed(6); });
  run("tripod.bound", () => { const b = T.tripod().bound(); return b.r.toFixed(6); });
  run("capstan.bound", () => { const b = C.capstan().bound(); return b.r.toFixed(6); });
  run("spoke.stretched", () => {
    const o = T.tripodOutlines();
    return Object.keys(o).join(",");
  });
  run("blocks.pose", () => { const p = new Blocks.Pose(); p.init(1, 2, 0.3, 0.4); p.addArc(5, 0.2, 0.1); const s = new Blocks.Seq([new Blocks.Arc(10, 0.5), new Blocks.Arc(3, -0.2)]); return s.interface().map((x) => x.toFixed(6)).join(",") + "|" + s.length().toFixed(6) + "|" + p.x.toFixed(6); });
  run("blocks.repeatBound", () => { const r = new Blocks.Repeat(new Blocks.Arc(4, 0.3), 6); const b = r.bound(); return b.r.toFixed(6); });
  run("site.bags", () => ["tripod", "capstan", "path-weight"].map((k) => Site.siteHas(k) ? Object.keys(Site.siteGet(k)).length : -1).join(","));
  run("blocks.streamBound", () => { const b = Blocks.streamBound(new Blocks.Seq([new Blocks.Arc(4, 2), new Blocks.Arc(3, -1)])); return [b.cx, b.cy, b.r, b.xmin, b.xmax, b.ymin, b.ymax].map(v => v.toFixed(6)).join(","); });
  run("linear-mesh.arcs", () => arcSig(LM.linearMesh()));
  run("hinge-kinematics", () => { const k = HK.anchorKinematics(); const c = k.inverse(20, 30); const p = k.forward(c[0], c[1]); return [c[0], c[1], p[0], p[1]].map(v => v.toFixed(6)).join(","); });
  run("volume.chunks", () => { let v = 0; for (const c of PW.streamVolumeChunks(new Blocks.Seq([new Blocks.Arc(4, 2), new Blocks.Arc(3, -1)]), 1)) v = c.v1; return v.toFixed(6); });
  return out;
}

const before = signature();
const fz = freezeAll();
log("froze " + fz.count + " exports with " + (fz.useXS ? "XS lockdown()+harden()" : "recursive Object.freeze") + (isNode ? " (Node)" : " (xst)"));

// The freeze must be real.
ok(Object.isFrozen(KP.DataDictionary.prototype) && Object.isFrozen(KP.BlockParser.prototype), "klipper-proto frozen");
ok(Object.isFrozen(KH.KlipperHost.prototype) && Object.isFrozen(KH.StepCompressor.prototype), "klipper-host frozen");
ok(Site.siteHas("klipper-proto") && Site.siteHas("klipper-mcu-sim") && Site.siteHas("klipper-host"), "Klipper site entries");
ok(Object.isFrozen(KS.KlipperMcuSim.prototype), "klipper-mcu-sim frozen");
ok(Object.isFrozen(XKlipperDriverModule.KlipperDriver.prototype) && Site.siteHas("klipper-driver"), "klipper-driver frozen and exposed");
ok(Object.isFrozen(XKlipperTwinModule.KlipperTwin.prototype) && Site.siteHas("klipper-twin"), "klipper-twin frozen and exposed");
ok(Object.isFrozen(XKlipperThermalModule.KlipperThermal.prototype) && Site.siteHas("klipper-thermal"), "klipper-thermal frozen and exposed");
ok(Object.isFrozen(T.TRIPOD_DEFAULTS), "TRIPOD_DEFAULTS frozen");
ok(Object.isFrozen(C.CAPSTAN_DEFAULTS), "CAPSTAN_DEFAULTS frozen");
ok(Object.isFrozen(T.Tripod.prototype) && Object.isFrozen(C.Capstan.prototype), "Tripod/Capstan prototypes frozen");
ok(Object.isFrozen(PW.PathWeight.prototype), "PathWeight prototype frozen");
ok(Object.isFrozen(Blocks.IFACE0), "blocks IFACE0 frozen");
{
  let threw = false;
  try { T.TRIPOD_DEFAULTS.L = 123; } catch (e) { threw = true; }
  ok(threw && T.TRIPOD_DEFAULTS.L !== 123, "writing frozen TRIPOD_DEFAULTS throws");
  threw = false;
  try { PW.PathWeight.prototype.sAt = null; } catch (e) { threw = true; }
  ok(threw && typeof PW.PathWeight.prototype.sAt === "function", "writing frozen PathWeight.prototype throws");
}

const after = signature();
for (const k of Object.keys(before)) {
  const b = String(before[k]), a = String(after[k]);
  ok(!a.startsWith("THROWS") && a === b, k + " same under frozen modules: " + a + (a === b ? "" : " (before " + b + ")"));
  log("  " + k + ": " + a);
}

log((fails ? "FAIL" : "PASS") + " test-frozen: " + n + " checks, " + fails + " failures" + (isNode ? " (Node)" : " (xst)"));
