// K4: smoke test of Klipper modules exposed to the drawing REPL.
import { siteGet } from "../../es6/site.js";

const log = typeof print === "function" ? print : console.log;
let n = 0;
function ok(c, m) { if (!c) throw new Error("FAIL: " + m); n++; }
const { KlipperHost } = siteGet("klipper-host");
const { KlipperMcuSim } = siteGet("klipper-mcu-sim");
const { BlockParser } = siteGet("klipper-proto");
const sim = new KlipperMcuSim();
const host = new KlipperHost({ configure: true });
let blocks = 0;
for (const block of host.gcode(["M83", "G1 X5 Y-2 Z1 E0.5 F1800", "G1 X-3 Y4 F1200"])) {
  if (sim.usedMoves > 512)
    sim.advanceTo(Math.max(sim.clock, Math.ceil(host.startClock + host.time * host.clockFreq) + 1000));
  sim.receive(block);
  blocks++;
}
sim.advanceTo(Math.max(sim.clock, Math.ceil(host.startClock + host.time * host.clockFreq) + 1000));
ok(blocks > 0, "emitted blocks");
ok(typeof BlockParser === "function", "protocol module");
ok(sim.shutdownReason === null, "MCU did not shut down");
ok(sim.position(0) === -240, "x position");
ok(sim.position(1) === 320, "y position");
ok(sim.position(2) === 400, "z position");
ok(sim.position(3) === Math.round(0.5 * host.stepsPerMm(3)), "e position");
// Match test-linear-mesh.js: load the large drawing REPL module on Node.
if (typeof process !== "undefined" && process.versions && process.versions.node) {
  const { API_HELP } = await import("../../es6/drawing-repl.js");
  for (const name of ["klipper-host", "klipper-mcu-sim", "klipper-proto"])
    ok(API_HELP.includes("load('" + name + "')"), "REPL help for " + name);
}
log("PASS test-klipper-smoke: " + n + " checks");
