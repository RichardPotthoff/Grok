/*
 * On-device benchmark (Moddable SDK, ESP32): duck cookie cutter (spine + helix).
 *   1. arcs-only drain: generator (job.arcs())  vs  callback (es6-cb/cutter-cb)
 *   2. full G-code:     shipped generator gcodeLines  vs  callback + es6-cb/gcode-sink
 *   3. checksum pass:   FNV-1a 32 of the whole G-code text for both (compare with the
 *                       values in README.md, computed by Node / xst with the same Hasher)
 * Lines are never stored: they go to a counter (timed passes) or a hasher (checksum pass).
 * Output via trace(): use `mcconfig -dl` (xsbug-log) or an instrumented build `-i` (serial monitor).
 * Heap numbers come from the Instrumentation module (debug and -i builds; undefined in release).
 */
import Timer from "timer";
import Time from "time";
import Instrumentation from "instrumentation";
import { gcodeLines } from "es6/gcode";
import { cutterCbState, cutterArcsCb } from "es6-cb/cutter-cb";
import { gcodeSink } from "es6-cb/gcode-sink";
import { buildDuck } from "es6-cb/bench-cases";
import { Hasher } from "es6-cb/bench-util";

const log = (s) => trace(s + "\n");
const I = {};
for (const k of ["System Free Memory", "XS Slot Heap Used", "XS Chunk Heap Used", "XS Garbage Collection Count", "XS Stack Used"]) {
  const i = Instrumentation.map(k);
  I[k] = i;
}
const get = (k) => (I[k] === undefined ? -1 : Instrumentation.get(I[k]));
const snap = () => ({ free: get("System Free Memory"), slot: get("XS Slot Heap Used"), chunk: get("XS Chunk Heap Used"), gc: get("XS Garbage Collection Count") });
const ms = () => Time.ticks;

let job, printer, st;
const acc = { n: 0, L: 0, lines: 0, bytes: 0 };
const sumEmit = (row) => { acc.n++; acc.L += Math.abs(row[0]); };
const countLine = (l) => { acc.lines++; acc.bytes += l.length + 1; };

function measure(label, reps, fn) {
  fn(); // warm (memo caches, first-use allocations)
  const s0 = snap();
  const t0 = ms();
  let r;
  for (let i = 0; i < reps; i++) r = fn();
  const dt = (ms() - t0) / reps;
  const s1 = snap();
  log(`${label}: ${dt.toFixed(1)} ms/drain (x${reps})  n=${r.n} L=${r.L.toFixed(3)}  gc/drain=${((s1.gc - s0.gc) / reps).toFixed(1)}  slotUsed=${s1.slot} chunkUsed=${s1.chunk} free=${s1.free}`);
}

const steps = [
  () => {
    log("esp32-bench: duck cookie cutter, generator vs callback");
    const s0 = snap(), t0 = ms();
    ({ block: job, printer } = buildDuck());
    const t1 = ms();
    st = cutterCbState(job);
    const t2 = ms(), s1 = snap();
    log(`build ${t1 - t0} ms, cutterCbState ${t2 - t1} ms; before ${JSON.stringify(s0)} after ${JSON.stringify(s1)}`);
  },
  () => measure("arcs generator", 3, () => { let n = 0, L = 0; for (const a of job.arcs()) { n++; L += Math.abs(a[0]); } return { n, L }; }),
  () => measure("arcs callback", 3, () => { acc.n = 0; acc.L = 0; cutterArcsCb(sumEmit, st); return { n: acc.n, L: acc.L }; }),
  () => measure("gcode generator (gcodeLines)", 1, () => { let n = 0, L = 0; for (const l of gcodeLines(job, printer)) { n++; L += l.length + 1; } return { n, L }; }),
  () => measure("gcode callback + gcodeSink", 1, () => {
    acc.lines = 0; acc.bytes = 0;
    const k = gcodeSink(printer, countLine); k.begin(); cutterArcsCb((r) => k.row(r[0], r[1], r[2]), st); k.end();
    return { n: acc.lines, L: acc.bytes };
  }),
  () => {
    const h = new Hasher(); const t0 = ms();
    for (const l of gcodeLines(job, printer)) h.add(l);
    log(`checksum gen: fnv1a32=${h.hex()} lines=${h.lines} yields=${h.yields} bytes=${h.bytes} (${ms() - t0} ms incl. hashing)`);
  },
  () => {
    const h = new Hasher(); const t0 = ms();
    const k = gcodeSink(printer, (l) => h.add(l)); k.begin(); cutterArcsCb((r) => k.row(r[0], r[1], r[2]), st); k.end();
    log(`checksum cb:  fnv1a32=${h.hex()} lines=${h.lines} yields=${h.yields} bytes=${h.bytes} (${ms() - t0} ms incl. hashing)`);
  },
  () => log("esp32-bench: done"),
];

let step = 0;
function next() {
  try { steps[step++](); }
  catch (e) { log("ERROR in step " + (step - 1) + ": " + e + (e && e.stack ? "\n" + e.stack : "")); return; }
  if (step < steps.length) Timer.set(next, 50); // let trace output drain between steps
}
Timer.set(next, 500);
