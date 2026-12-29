// K5a: serial window, retransmission, scheduled move queue, and underruns.
import * as P from "../../es6/klipper-proto.js";
import { KlipperMcuSim } from "../../es6/klipper-mcu-sim.js";
import { KlipperHost } from "../../es6/klipper-host.js";
import { KlipperDriver } from "../../es6/klipper-driver.js";

const log = typeof print === "function" ? print : console.log;
let n = 0, fails = 0;
function ok(c, m) { if (c) n++; else { fails++; log("FAIL: " + m); } }
function eq(a, b, m) { ok(a === b, m + ": " + a + " != " + b); }

function configured(options = null) {
  const sim = new KlipperMcuSim(options);
  const d = new KlipperDriver(sim);
  d.command("allocate_oids", 2);
  d.command("config_stepper", 0, 1, 2, 0, 2);
  d.command("config_stepper", 1, 3, 4, 0, 2);
  d.command("finalize_config", 0);
  d.command("set_next_step_dir", 0, 1);
  d.command("reset_step_clock", 0, 1600000);
  d.flush();
  return d;
}
function errorOf(fn) {
  try { fn(); } catch (e) { return e.message; }
  return "";
}

{
  const sim = new KlipperMcuSim({ moveCount: 64 });
  const d = new KlipperDriver(sim, { receiveWindow: 128 });
  const h = new KlipperHost({ configure: true });
  d.gcode(h, ["G90", "M83", "G1 X20 Y10 Z1 E2 F2400", "G4 P100",
    "G1 X-10 Y15 E1 F1800", "G1 X0 Y0 Z2 E1 F3000"]);
  eq(sim.shutdownReason, null, "normal stream");
  eq(d.reportedMoveCount, 64, "move_count queried from MCU config");
  eq(d.moveLimit, 64, "driver uses MCU move_count");
  ok(sim.peakMoves <= 64 && d.peakMoves <= 64, "bounded move queue");
  ok(d.queueWaits > 0, "waited for move queue space");
  ok(d.peakBytes <= 128, "receive window byte limit");
  ok(d.peakBlocks <= 12, "sequence window limit");
  eq(d.underruns, 0, "normal stream has no underrun");
  eq(d.retransmissions, 0, "clean link needs no retransmission");
  ok(d.rtt > 0 && d.srtt > 0, "round trip time measured");
  for (let i = 0; i < 4; i++) eq(sim.position(i), h.axes[i].position, "final axis " + i);
  eq(sim.usedMoves, 0, "moves drained");
  ok(sim.clock >= h.startClock + h.time * h.clockFreq, "finished programmed motion");
  log("normal: " + d.transmissions + " transmissions, peak window " + d.peakBytes +
    " bytes, peak moves " + sim.peakMoves + ", RTT " + (d.rtt * 1000).toFixed(3) + " ms");
}

{
  const d = configured();
  const before = d.transmissions;
  for (let i = 0; i < 30; i++) d.command("get_clock");
  ok(d.sent - d.acked > 0, "commands pipeline without waiting for each ack");
  ok(d.peakBlocks > 1, "multiple blocks in flight");
  d.flush();
  eq(d.inflightBytes, 0, "all bytes acknowledged");
  eq(d.transmissions - before, 30, "sequence wraps beyond four bits");
  eq(d.reportedClock, d.reportedClock % 4294967296, "clock response");
}

for (const kind of ["drop", "corrupt", "truncate", "duplicate"]) {
  const d = configured();
  d.injectFault(kind, "up");
  d.command("queue_step", 0, 1600, 10, 0);
  d.command("queue_step", 0, 1600, 10, 0);
  d.command("queue_step", 0, 1600, 10, 0);
  d.finish();
  eq(d.sim.position(0), 30, kind + " uplink executes each move once");
  if (kind !== "duplicate") ok(d.retransmissions > 0, kind + " causes retransmission");
  else ok(d.sim.duplicateBlocks > 0, "duplicate rejected by MCU sequence");
  eq(d.sim.shutdownReason, null, kind + " no shutdown");

  const e = configured();
  e.injectFault(kind, "down");
  e.command("queue_step", 0, 1600, 7, 0);
  e.finish();
  eq(e.sim.position(0), 7, kind + " downlink executes move once");
}

{
  function trial() {
    const sim = new KlipperMcuSim({ move_count: 64 });
    const d = new KlipperDriver(sim, { receiveWindow: 64 });
    d.injectFaultAt(1, "drop");
    d.injectFaultAt(3, "truncate");
    d.injectFaultAt(5, "corrupt");
    d.injectFaultAt(6, "drop", "down");
    const h = new KlipperHost({ configure: true });
    d.gcode(h, ["G1 X10 Y8 F1800", "G1 X2 Y-3 E1 F1200"]);
    return [sim.position(0), sim.position(1), sim.position(3), d.retransmissions,
      d.transmissions, sim.clock, d.underruns].join(",");
  }
  const a = trial(), b = trial();
  eq(a, b, "deterministic fault replay");
  eq(a.split(",").slice(0, 3).join(","), "160,-240,96", "fault replay final position");
  ok(Number(a.split(",")[3]) >= 3, "indexed faults all recovered");
  log("fault replay: " + a);
}

{
  const d = configured();
  d.injectFault("drop", "up", 100);
  const err = errorOf(() => d.query("get_clock"));
  ok(err.includes("timeout"), "persistent loss fails after retry limit: " + err);
  eq(d.retransmissions, 8, "bounded retries");
}

{
  const sim = new KlipperMcuSim({ moveCount: 2, strictTiming: true });
  const b = new Uint8Array(64);
  const send = (name, ...args) => {
    const e = sim.dict.encodeBlock(b, 0, sim.sequence.seq, name, ...args);
    return sim.receive(b, 0, e);
  };
  send("allocate_oids", 1);
  send("config_stepper", 0, 1, 2, 0, 2);
  send("finalize_config", 0);
  send("set_next_step_dir", 0, 1);
  send("reset_step_clock", 0, 1000);
  send("queue_step", 0, 1000, 2, 0);
  send("queue_step", 0, 1000, 2, 0);
  eq(sim.shutdownReason, null, "exact move capacity accepted");
  send("queue_step", 0, 1000, 2, 0);
  eq(sim.shutdownReason, "Move queue overflow", "overflow shutdown");
  eq(sim.usedMoves, 0, "overflow clears queue");
}

{
  const d = configured();
  d.advanceTo(1700000);
  const err = errorOf(() => { d.command("queue_step", 0, 1000, 3, 0); d.flush(); });
  ok(err.includes("Timer too close"), "late command shutdown: " + err);
  eq(d.sim.shutdownReason, "Timer too close", "MCU reports Timer too close");
  eq(d.underruns, 1, "late command detected as underrun");
  eq(d.sim.position(0), 0, "late step not executed");
}

{
  const d = configured();
  d.command("queue_step", 0, 1000, 3, 0);
  d.flush();
  d.sim.injectTimerDelay(32000);
  const err = errorOf(() => d.finish());
  ok(err.includes("Rescheduled timer in the past"), "timer delay shutdown: " + err);
  eq(d.sim.position(0), 0, "overdue timer does not step");
}

{
  const sim = new KlipperMcuSim();
  const d = new KlipperDriver(sim);
  const h = new KlipperHost({ configure: true });
  let blocks = 0;
  const err = errorOf(() => {
    d.streaming = true;
    for (const b of h.gcode(["G1 X20 F1200", "G1 X40 F1200", "G1 X60 F1200"])) {
      if (++blocks === 2) d.stall(3);
      d.send(b, h);
    }
  });
  ok(err.includes("Timer too close") || err.includes("Move queue overflow"), "host stall shuts down MCU: " + err);
  ok(d.underruns > 0, "host stall records underrun");
}

{
  // 32-bit clock rollover and a long programmed dwell are not underruns.
  const initial = 4294967296 - 3200000;
  const sim = new KlipperMcuSim({ initialClock: initial, moveCount: 32 });
  const d = new KlipperDriver(sim, { bufferTime: 1 });
  const h = new KlipperHost({ configure: true, startClock: initial + 1600000, extruder: false });
  d.gcode(h, ["G1 X1 F1200", "G4 S280", "G1 X2 F1200"]);
  eq(sim.position(0), 160, "rollover and long dwell position");
  eq(d.underruns, 0, "rollover and dwell without underrun");
  eq(sim.shutdownReason, null, "rollover and dwell without shutdown");
}

log((fails ? "FAIL" : "PASS") + " test-klipper-driver: " + n + " checks, " + fails + " failures");
if (fails && typeof process !== "undefined") process.exitCode = 1;
