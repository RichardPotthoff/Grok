// K3: host motion planning, step compression, and encoded MCU playback.
//   node cutter-es6/esp32-stream/host/test-klipper-host.js
import * as P from "../../es6/klipper-proto.js";
import { KlipperMcuSim } from "../../es6/klipper-mcu-sim.js";
import { PrinterSim, parseGcodeLine } from "../../es6/printer-sim.js";
import { KlipperHost, TrapezoidPlanner, stepDistance, roundSteps } from "../../es6/klipper-host.js";
import { spokeCamSlice } from "./klipper-spokecam-fixture.js";

const log = typeof print === "function" ? print : console.log;
const isNode = typeof process !== "undefined" && process.versions && process.versions.node;
let n = 0, fails = 0;
function ok(c, m) { if (c) n++; else { fails++; if (fails <= 40) log("FAIL: " + m); } }
function eq(a, b, m) { ok(a === b, m + ": " + a + " != " + b); }
function near(a, b, m, eps = 1e-7) { ok(Number.isFinite(a) && Math.abs(a - b) <= eps, m + " (" + a + " vs " + b + ")"); }

eq(stepDistance(40, 16), 0.0125, "rotation_distance / microsteps");
near(stepDistance(33.5, 32, 400, 3), 33.5 / (32 * 400 * 3), "geared step distance", 1e-15);
eq(roundSteps(-0.5), -1, "negative half step");
eq(roundSteps(0.5), 1, "positive half step");

{
  const p = new TrapezoidPlanner({ maxVelocity: 50, maxAccel: 100, squareCornerVelocity: 5, minimumCruiseRatio: 0 });
  p.add(20, 0, 0, 0, 80);
  p.plan(false);
  const m = p.front();
  near(m.startV, 0, "starts stopped");
  near(m.cruiseV, Math.sqrt(2000), "triangular peak below velocity limit");
  near(m.endV, 0, "ends stopped");
  // Cap: 50^2/100 = 25 > 20, so this is actually a triangle.
  // Verify below using the computed profile distance and time.
  near(m.accelD + m.cruiseD + m.decelD, 20, "profile distance");
  near(m.duration, 2 * Math.sqrt(10 / 50), "triangular duration");
  p.pop();

  const q = new TrapezoidPlanner({ maxVelocity: 50, maxAccel: 500, squareCornerVelocity: 5 });
  q.add(30, 0, 0, 0, 40);
  q.add(30, 30, 0, 0, 40);
  q.add(0, 30, 0, 0, 40);
  q.add(10, 30, 0, 0, 40);
  q.plan(false);
  const a = q.queue[q.head];
  near(a.cruiseV, 40, "trapezoid cruise");
  near(a.endV, 5, "square corner velocity");
  near(a.timeAt(a.accelD), a.accelT, "accel inversion");
  q.pop();
  near(q.front().startV, 5, "junction continuity");
  q.pop();
  near(q.front().startV, 5, "second square corner velocity");
  near(q.front().endV, 0, "reversal stops");
  q.pop();
  near(q.front().startV, 0, "starts after reversal");
  q.pop();

  const z = new TrapezoidPlanner({ squareCornerVelocity: 0 });
  z.add(10, 0, 0, 0, 20); z.add(10, 10, 0, 0, 20); z.plan(false);
  near(z.front().endV, 0, "zero corner velocity stops");
}

function reference(lines) {
  const p = new PrinterSim({ instantTemp: true });
  const off = [0, 0, 0, 0];
  for (const chunk of lines) {
    for (const line of String(chunk).split("\n")) {
      const g = parseGcodeLine(line);
      const before = [p.plan.x, p.plan.y, p.plan.z, p.plan.e];
      if (!p.feedLine(line)) throw new Error("reference full");
      p.runUntilIdle();
      if (g.cmd === "G92") {
        const after = [p.plan.x, p.plan.y, p.plan.z, p.plan.e];
        for (let i = 0; i < 4; i++) off[i] += before[i] - after[i];
      }
    }
  }
  return [p.cur.x + off[0], p.cur.y + off[1], p.cur.z + off[2], p.cur.e + off[3]];
}

class Trace {
  constructor(capacity) {
    this.times = new Float64Array(capacity);
    this.dirs = new Int8Array(capacity);
    this.head = 0; this.tail = 0; this.capacity = capacity;
    this.clock = 0; this.dir = 0; this.count = 0; this.position = 0;
  }
}

function relieve(sim) {
  // Find a time that frees approximately half of the currently queued commands.
  let lo = sim.clock, hi = sim.clock;
  for (const s of sim.oids) {
    if (!s || s.kind !== "stepper") continue;
    let t = s.base;
    for (let j = s.head; j < s.end; j++) {
      const m = s.queue[j];
      t += m.interval * m.remaining + m.add * m.remaining * (m.remaining - 1) / 2;
    }
    if (t > hi) hi = t;
  }
  const target = Math.floor(sim.usedMoves / 2);
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    let freed = 0;
    for (const s of sim.oids) {
      if (!s || s.kind !== "stepper") continue;
      let t = s.base;
      for (let j = s.head; j < s.end; j++) {
        const m = s.queue[j];
        t += m.interval * m.remaining + m.add * m.remaining * (m.remaining - 1) / 2;
        if (t > mid) break;
        freed++;
      }
    }
    if (freed >= target) hi = mid;
    else lo = mid + 1;
  }
  sim.advanceTo(lo);
}

function run(name, source, options = {}, kind = "gcode", verify = true) {
  const initialClock = options.startClock ? Math.max(0, options.startClock - 100) : 0;
  const sim = new KlipperMcuSim({ initialClock });
  const cap = 4096;
  const traces = [new Trace(cap), new Trace(cap), new Trace(cap), new Trace(cap)];
  let overflow = false;
  const o = Object.assign({}, options, { configure: true });
  if (verify) o.onStep = (axis, time, dir) => {
    const tr = traces[axis];
    if (tr.tail - tr.head >= cap) { overflow = true; return; }
    const k = tr.tail++ % cap;
    tr.times[k] = time; tr.dirs[k] = dir;
  };
  const h = new KlipperHost(o);
  const dict = sim.dict, vals = [0, 0, 0, 0, 0, 0, 0, 0];
  let maxError = 0, badTime = 0, badDir = 0, badInterval = 0, decoded = 0, extra = 0;
  let maxQueue = 0, maxCompressor = 0, badBlocks = 0;
  const start = Date.now();
  const stream = h[kind](source);
  for (const b of stream) {
    if (h.syncRequired && h.syncClock > sim.clock) sim.advanceTo(h.syncClock);
    if (sim.usedMoves > sim.moveCapacity - 64) relieve(sim);
    if (P.checkBlock(b, 0, b.length) !== b.length) badBlocks++;
    let pos = P.MESSAGE_HEADER_SIZE;
    while (pos < b.length - P.MESSAGE_TRAILER_SIZE) {
      const def = dict.decodeInto(b, pos, vals, b.length - P.MESSAGE_TRAILER_SIZE);
      pos = dict.cursor.pos;
      const tr = traces[vals[0]];
      if (def.name === "reset_step_clock") {
        let c = vals[1];
        // Expand around the current decoded time / configured start.
        const ref = Math.max(tr.clock, h.startClock);
        const sync = h.syncRequired ? h.syncClock : ref;
        c += Math.round((sync - c) / 4294967296) * 4294967296;
        tr.clock = c;
      } else if (def.name === "set_next_step_dir") {
        tr.dir = vals[1] ? 1 : -1;
      } else if (def.name === "queue_step") {
        decoded++;
        let interval = vals[1];
        for (let j = 0; j < vals[2]; j++) {
          if (interval <= 0) badInterval++;
          tr.clock += interval;
          tr.count++; tr.position += tr.dir;
          if (verify) {
            if (tr.head >= tr.tail) extra++;
            else {
              const k = tr.head++ % cap;
              const err = Math.abs(tr.clock - tr.times[k]);
              if (err > maxError) maxError = err;
              if (err > Math.max(0.5, h.maxError * h.clockFreq) + 1e-6) badTime++;
              if (tr.dirs[k] !== tr.dir) badDir++;
            }
          }
          interval += vals[3];
        }
      }
    }
    sim.receive(b);
    if (sim.shutdownReason) break;
    maxQueue = Math.max(maxQueue, h.planner.count);
    for (let i = 0; i < h.axisCount; i++) maxCompressor = Math.max(maxCompressor, h.axes[i].comp.capacity);
  }
  sim.advanceTo(Math.max(sim.clock, Math.ceil(h.startClock + h.time * h.clockFreq) + 1000));
  const elapsed = Date.now() - start;
  eq(sim.shutdownReason, null, name + " MCU shutdown");
  eq(badBlocks, 0, name + " block framing");
  eq(decoded, h.queueSteps, name + " decoded queue_step count");
  eq(badInterval, 0, name + " positive intervals");
  eq(overflow, false, name + " bounded verification trace");
  eq(extra, 0, name + " no extra steps");
  eq(badTime, 0, name + " timing within max_error");
  eq(badDir, 0, name + " step directions");
  ok(maxQueue <= h.planner.capacity, name + " bounded lookahead");
  ok(maxCompressor <= (options.compressBuffer || 512), name + " bounded compressor");
  let remaining = 0;
  for (let i = 0; i < h.axisCount; i++) {
    eq(sim.position(i), h.axes[i].position, name + " MCU axis " + i);
    eq(sim.position(i), traces[i].position, name + " decoded axis " + i);
    remaining += traces[i].tail - traces[i].head;
  }
  if (verify) eq(remaining, 0, name + " all steps reconstructed");
  eq(sim.usedMoves, 0, name + " MCU queue drained");
  near(h.planner.velocity, 0, name + " final stop");
  if (kind === "gcode") {
    const ref = reference(source);
    for (let i = 0; i < h.axisCount; i++)
      eq(sim.position(i), roundSteps(ref[i] * h.stepsPerMm(i)), name + " printer-sim axis " + i);
  }
  log(name + ": " + h.steps + " steps, " + h.queueSteps + " queue_step, " +
    (h.steps / Math.max(1, h.queueSteps)).toFixed(2) + " steps/command, max error " +
    (maxError / h.clockFreq * 1e6).toFixed(3) + " us, " + elapsed + " ms");
  return { h, sim, maxError, elapsed };
}

run("line", ["G1 X10 F1200"]);
run("square and retract", [
  "G90\nM83", "G1 X10 Y0 Z0.2 E0.4 F1800", "G1 X10 Y10 E0.4",
  "G1 X0 Y10 E0.4", "G1 X0 Y0 E0.4", "G1 E-1 F1200",
  "G1 E0.5", "M400", "G1 X-3.333 Y-2.222 Z1 F3000"
]);
run("relative and offsets", [
  "G91", "M82", "G1 X2.5 Y-3 E1 F900", "G1 X-1.25 Y4 Z0.4 E2",
  "G92 X0 Y0 E0", "G90", "G1 X3 Y-2 E1.5 F600", "G92",
  "G1 X-4 Y2 Z-1 E-0.7", "G28 X0", "G1 Y1.007 F1000"
]);
run("custom axes", ["G1 X-2 Y3 Z-0.3 E-0.4 F2400", "G1 X1 Y-1"], {
  x: { rotation_distance: 20, microsteps: 32 },
  y: { rotation_distance: 60, microsteps: 8 },
  z: { rotation_distance: 4, microsteps: 16, gear_ratio: 2 },
  compressBuffer: 16, lookahead: 4, maxError: 10e-6
});
run("quantized timing", ["G1 X1 Y2 F1200", "G1 X-1 Y0"], { maxError: 0 });
run("clock wrap", ["G1 X3 Y-2 F1200", "G1 X-2 Y1"], { startClock: 4294967296 - 100000 });

{
  const r = run("dwell and long idle", ["G1 X1 F1200", "G4 S60", "G1 X2", "G4 S400", "G1 X1"]);
  ok(r.h.time >= 460, "dwell time included");
}

// spokeCam fixture on both runtimes; Node may additionally receive the full file
// through KLIPPER_SPOKECAM for a full-program run.
run("spokeCam slice", [spokeCamSlice]);
if (isNode && process.env.KLIPPER_SPOKECAM) {
  const fs = await import("node:fs");
  run("spokeCam full", fs.readFileSync(process.env.KLIPPER_SPOKECAM, "utf8").split("\n"));
}

{
  // Direct move stream, with bounded input consumption.
  let consumed = 0;
  function* many() {
    for (let i = 1; i <= 300; i++) {
      consumed++;
      yield i % 2 ? { x: i * 0.1, y: 0, speed: 30 } : [i * 0.1, 0.02, 0, 0, 30];
    }
  }
  const h = new KlipperHost({ lookahead: 8 });
  const it = h.moves(many());
  const first = it.next();
  ok(!first.done && consumed < 300, "streaming starts before consuming all input");
  let blocks = 1;
  while (!it.next().done) blocks++;
  ok(blocks > 1, "streaming continues");
  eq(h.axes[0].position, roundSteps(30 * h.stepsPerMm(0)), "direct move stream end");

  const m = run("move objects", [{ x: 4, y: 2, speed: 20 }, { x: -1, y: 3 }, { dwell: 0.1 }, { e: 1 }], {}, "moves");
  eq(m.sim.position(0), -80, "move stream x");

  const arc = run("arc stream", [[2 * Math.PI * 5, 2 * Math.PI, { dz: 1, de: 2 }]], {}, "arcs");
  eq(arc.sim.position(0), 0, "closed arc x");
  eq(arc.sim.position(1), 0, "closed arc y");
  eq(arc.sim.position(2), 400, "helical arc z");
  eq(arc.sim.position(3), roundSteps(2 * arc.h.stepsPerMm(3)), "arc extrusion");

  const three = run("three axes", ["G1 X1 Y1 E2 F600"], { extruder: false });
  eq(three.sim.twin.axes.e, undefined, "extruder optional");
}

log((fails ? "FAIL" : "PASS") + " test-klipper-host: " + n + " checks, " + fails + " failures" + (isNode ? " (Node)" : " (xst)"));
if (fails) throw new Error("test-klipper-host failed");
