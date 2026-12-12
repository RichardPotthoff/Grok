#!/usr/bin/env node
// v104 unit tests of es6/printer-sim.js: simTime stops while idle, M106 / M107 fan, dashboard setTarget / setFan.
//   node host/test-printer-sim.js
import assert from "node:assert/strict";
import { PrinterSim } from "../../es6/printer-sim.js";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const near = (a, b, m) => ok(Math.abs(a - b) < 1e-6, m + " (" + a + " vs " + b + ")");
const mk = (o = {}) => { const out = []; return { sim: new PrinterSim({ ...o, onReply: (t) => out.push(t) }), out }; };

// idle: no time passes before the first line, between jobs, or after the last move
{
  const { sim } = mk();
  sim.step(97595); // printer_sim.mjs --speed 1000 waiting ~100 s for job-smoke.sh
  near(sim.simTime, 0, "idle before the first line: simTime stays 0");
  sim.feedLine("G1 X10 F600"); // 10 mm at 10 mm/s
  sim.step(0.5); near(sim.simTime, 0.5, "moving: simTime runs");
  sim.step(100); near(sim.simTime, 1, "stops when the move ends (1 s), not 100.5");
  ok(sim.isIdle(), "idle again");
  sim.step(50); near(sim.simTime, 1, "idle between jobs");
  sim.feedLine("G1 X20"); sim.step(10); near(sim.simTime, 2, "second job adds 1 s");
}
// M109 / M190 / M400 / G28 count as work; heaters ramp while idle but simTime does not
{
  const { sim, out } = mk();
  sim.feedLine("M104 S100"); sim.step(10);
  near(sim.simTime, 0, "M104 alone does not age the printer");
  near(sim.getState().nozzle.temp, 52, "but the nozzle heats while idle (22 + 3 x 10)");
  sim.feedLine("M109 S100"); ok(out.length === 1, "M109 holds its ok");
  sim.step(100);
  ok(out.length === 2, "M109 done");
  near(sim.simTime, (99 - 52) / 3, "simTime counts the M109 wait only (" + sim.simTime.toFixed(3) + ")");
  let t0 = sim.simTime;
  sim.feedLine("G1 X50 F3000"); sim.feedLine("M400"); sim.step(0.4); ok(out.length === 3, "M400 waits for the move");
  sim.step(10); near(sim.simTime - t0, 1, "M400 drain: 50 mm at 50 mm/s");
  t0 = sim.simTime;
  sim.feedLine("G28"); sim.step(100); near(sim.simTime - t0, 1, "G28 counts: 50 mm home at 50 mm/s");
  ok(sim.isIdle() && out.length === 5, "G28 ok, idle");
}
// fan
{
  const { sim } = mk();
  ok(sim.getState().fan === 0 && sim.getState().fanPct === 0, "fan off at start");
  sim.feedLine("M106 S128"); ok(sim.getState().fan === 128 && sim.getState().fanPct === 50, "M106 S128 = 50%");
  sim.feedLine("M106"); ok(sim.getState().fan === 255 && sim.getState().fanPct === 100, "bare M106 = 255 / 100%");
  sim.feedLine("M106 S999"); ok(sim.getState().fan === 255, "M106 clamps at 255");
  sim.feedLine("M107"); ok(sim.getState().fan === 0 && sim.getState().fanPct === 0, "M107 off");
}
// dashboard controls: no ok, not hashed, a waiting M109 sees the new target
{
  const { sim, out } = mk();
  const h0 = sim.getState().fnv1a32;
  sim.setTarget("nozzle", 210); sim.setTarget("bed", 55); sim.setFan(64);
  const s = sim.getState();
  ok(s.nozzle.target === 210 && s.bed.target === 55 && s.fan === 64 && s.fanPct === 25, "setTarget / setFan");
  ok(out.length === 0 && s.fnv1a32 === h0 && s.linesReceived === 0, "no reply, no checksum change");
  sim.feedLine("M109 S250"); sim.step(5);
  ok(out.length === 0, "M109 S250 waits");
  sim.setTarget("nozzle", 0); sim.step(0);
  ok(out.length === 1, "turning the heater off from the dashboard releases the M109 wait");
  const it = new PrinterSim({ instantTemp: true });
  it.setTarget("bed", 60); ok(it.getState().bed.temp === 60, "instantTemp: the dashboard target is reached at once");
}
console.log("printer-sim v104: all " + n + " checks passed");
