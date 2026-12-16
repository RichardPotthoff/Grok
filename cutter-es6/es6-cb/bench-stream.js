// Logic test of the UART streamer (uart-stream.js + gcode-ring.js + job-cursor.js) with a simulated
// ESP32 UART (128-byte FIFO, onWritable when it drains below 10 bytes) and a simulated Marlin-style printer
// (answers "ok" per line after `delay` loop turns, at most `inflight` lines in flight). Deterministic event
// loop of its own, so it runs in Node and in xst alike.
//   node bench-stream.js [duck]      checks: received bytes == gcodeLines bytes (FNV), in-flight limit
import { setup, gcodeTo } from "./bench-drains.js";
import { jobCursor } from "../esp32-stream/job-cursor.js";
import { gcodeRing } from "./gcode-ring.js";
import { uartStream } from "./uart-stream.js";
import { print, Hasher, ByteHasher } from "./bench-util.js";

function run(c, mode, ringSize, drainPerTurn, delay, inflight, opts) {
  const useWritable = !opts || opts.writable !== false;
  let clock = 0;
  const tasks = [];
  const later = [];
  const io = {
    defer: (fn) => tasks.push(fn),
    later: (fn, ms) => later.push({ fn, at: clock + ms }),
    now: () => clock,
  };
  const jc = jobCursor(c.block); jc.reset();
  const g = gcodeRing(c.printer, jc.cursor, { ring: ringSize, now: io.now, next: jc.next });
  const fifo = []; let armed = true, maxInflight = 0, inflightNow = 0, okDue = [];
  const rx = new ByteHasher();
  io.write = (pos, k) => {
    if (fifo.length + k > 128) return false;   // ESP32 / serial-io: "output full" -> false
    for (let i = 0; i < k; i++) fifo.push(g.buf[pos + i]);
    armed = true;
    return true;
  };
  let done = null;
  const s = uartStream(g, io, { mode, inflight, sliceMs: 1, hash: true, onDone: (st) => { done = st; } });
  const OK = new Uint8Array([111, 107, 10]);
  s.start();
  let turns = 0;
  while (!done && turns < 5e7) {
    turns++; clock += 0.25;
    for (let i = 0; i < drainPerTurn && fifo.length; i++) {        // the wire
      const b = fifo.shift(); rx.put(b);
      if (b === 10) { inflightNow++; if (inflightNow > maxInflight) maxInflight = inflightNow; okDue.push(turns + delay); }
    }
    if (useWritable && armed && fifo.length < 10) { armed = false; s.writable(128 - fifo.length); }
    while (okDue.length && okDue[0] <= turns) { okDue.shift(); inflightNow--; if (mode === "paced") s.readable(OK, 3); }
    const n = tasks.length;
    for (let i = 0; i < n; i++) tasks.shift()();
    for (let i = later.length - 1; i >= 0; i--) {
      if (later[i].at <= clock) { const fn = later[i].fn; later.splice(i, 1); fn(); }
    }
  }
  while (fifo.length) rx.put(fifo.shift());        // done = all bytes handed to the UART; let the FIFO drain
  return { mode, ring: ringSize, drainPerTurn, delay, inflight: mode === "paced" ? inflight : 0, writable: useWritable, fnvRx: rx.hex(), linesRx: rx.lines, bytesRx: rx.bytes,
    fnvTx: done && done.fnv, maxInflight: mode === "paced" ? maxInflight : undefined, slices: done && done.slices, writes: done && done.writes, onWritable: done && done.onWritable, turns };
}

const name = "duck";
const c = setup(name);
const ref = new Hasher(); gcodeTo(name, "gen", (l) => ref.add(l));
let ok = true;
const cases = [
  ["free", 2048, 3, 0, 0], ["free", 512, 40, 0, 0], ["free", 4096, 1, 0, 0],
  ["paced", 2048, 8, 3, 4], ["paced", 1024, 2, 0, 1], ["paced", 2048, 64, 40, 8],
];
for (const [mode, ring, drain, delay, n] of cases) {
  const r = run(c, mode, ring, drain, delay, n);
  r.ok = r.fnvRx === ref.hex() && r.fnvTx === ref.hex() && r.bytesRx === ref.bytes && (mode !== "paced" || r.maxInflight <= n);
  ok = ok && r.ok;
  print(JSON.stringify(r));
}
// v77: onWritable never fires; write returns false when the 128-byte FIFO is full; later() kicks pump.
for (const [mode, ring, drain, delay, n] of [["free", 2048, 8, 0, 0], ["paced", 2048, 8, 3, 4]]) {
  const r = run(c, mode, ring, drain, delay, n, { writable: false });
  r.ok = r.fnvRx === ref.hex() && r.fnvTx === ref.hex() && r.bytesRx === ref.bytes && (mode !== "paced" || r.maxInflight <= n) && r.onWritable === 0;
  ok = ok && r.ok;
  print(JSON.stringify(r));
}
print(JSON.stringify({ reference: [ref.hex(), ref.lines, ref.bytes], allOk: ok }));
if (!ok) throw new Error("stream test failed");
