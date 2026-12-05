/*
 * The benchmark steps, shared by main.js (device: one step per timer tick) and host/main.js (desktop
 * host build with the same preload, all steps in a row). Nothing here keeps rows or lines: they go to
 * counters or hashers.
 *
 *   1. arcs-only drain:  generator (job.arcs())  vs  callback (es6-cb/cutter-cb)
 *   2. full G-code:      shipped generator gcodeLines  vs  callback + gcodeSink (lean string concatenation)
 *                        vs  callback + byte emitters of es6-cb/gcode-bytes.js (per-char put, 512 B buffer,
 *                        and the buffer with the digit-loop number formatter for an A/B comparison).
 *                        Byte emitters only COUNT bytes here, so the number formatting cost is not mixed
 *                        with a sink cost; the checksum steps below pay for hashing.
 *   3. formatter fuzz:   ~12k values (edge cases, halfway cases, tiny, huge) through the byte number formatters,
 *                        compared with fmt() = (Math.round(x*1000)/1000).toFixed(3) of THIS engine: mismatches must be 0
 *   4. checksum passes:  FNV-1a 32 of the whole G-code text for all four (compare with README.md)
 * Gcode steps run once without warm-up (the arcs steps have filled the memo caches already).
 */
import { gcodeLines } from "es6/gcode";
import { cutterCbState, cutterArcsCb } from "es6-cb/cutter-cb";
import { gcodeSink } from "es6-cb/gcode-sink";
import { gcodeBytes, gcodeBuf } from "es6-cb/gcode-bytes";
import { buildDuck } from "es6-cb/bench-cases";
import { runFuzz } from "es6-cb/fuzz-format";
import { Hasher, ByteHasher } from "es6-cb/bench-util";

/** @param {{log: (s: string) => void, snap: () => object, ms: () => number}} ctx */
export function makeSteps(ctx) {
  const { log, snap, ms } = ctx;
  let job, printer, st;
  const acc = { n: 0, L: 0, lines: 0, bytes: 0 };
  const sumEmit = (row) => { acc.n++; acc.L += Math.abs(row[0]); };
  const countLine = (l) => { acc.lines++; acc.bytes += l.length + 1; };
  const countByte = (b) => { acc.bytes++; };
  const countBuf = (buf, n) => { acc.bytes += n; };

  function measure(label, reps, fn, warm = true) {
    if (warm) fn(); // warm (memo caches, first-use allocations)
    const s0 = snap();
    const t0 = ms();
    let r;
    for (let i = 0; i < reps; i++) r = fn();
    const dt = (ms() - t0) / reps;
    const s1 = snap();
    log(`${label}: ${dt.toFixed(1)} ms/drain (x${reps})  n=${r.n} L=${r.L.toFixed(3)}  gc/drain=${((s1.gc - s0.gc) / reps).toFixed(1)}  slotUsed=${s1.slot} chunkUsed=${s1.chunk} free=${s1.free}`);
  }
  const runBytes = (g) => { acc.bytes = 0; g.begin(); cutterArcsCb((r) => g.row(r[0], r[1], r[2]), st); g.end(); return { n: acc.bytes, L: acc.bytes }; };
  const checksum = (label, feed) => {
    const t0 = ms();
    const h = feed();
    log(`checksum ${label}: fnv1a32=${h.hex()} lines=${h.lines} bytes=${h.bytes}${h.yields ? " yields=" + h.yields : ""} (${ms() - t0} ms incl. hashing)`);
  };

  return [
    () => {
      log("esp32-bench: duck cookie cutter, generator vs callback vs byte emitters");
      const s0 = snap(), t0 = ms();
      ({ block: job, printer } = buildDuck());
      const t1 = ms();
      st = cutterCbState(job);
      const t2 = ms(), s1 = snap();
      log(`build ${t1 - t0} ms, cutterCbState ${t2 - t1} ms; before ${JSON.stringify(s0)} after ${JSON.stringify(s1)}`);
    },
    () => measure("arcs generator", 3, () => { let n = 0, L = 0; for (const a of job.arcs()) { n++; L += Math.abs(a[0]); } return { n, L }; }),
    () => measure("arcs callback", 3, () => { acc.n = 0; acc.L = 0; cutterArcsCb(sumEmit, st); return { n: acc.n, L: acc.L }; }),
    () => {
      const t0 = ms();
      const r = runFuzz(1500);
      log(`formatter fuzz: tested=${r.tested} mismatches=${r.mismatches} (bare toFixed(3) would differ from fmt in ${r.bareToFixedDiffersFromFmt}) ${ms() - t0} ms${r.mismatches ? " FIRST " + JSON.stringify(r.firstMismatches) : ""}`);
    },
    () => measure("gcode generator (gcodeLines)", 1, () => { let n = 0, L = 0; for (const l of gcodeLines(job, printer)) { n++; L += l.length + 1; } return { n, L }; }, false),
    () => measure("gcode callback + gcodeSink", 1, () => {
      acc.lines = 0; acc.bytes = 0;
      const k = gcodeSink(printer, countLine); k.begin(); cutterArcsCb((r) => k.row(r[0], r[1], r[2]), st); k.end();
      return { n: acc.lines, L: acc.bytes };
    }, false),
    () => measure("gcode cb + char put (count bytes)", 1, () => runBytes(gcodeBytes(printer, countByte)), false),
    () => measure("gcode cb + buffer 512 (count bytes)", 1, () => runBytes(gcodeBuf(printer, new Uint8Array(512), countBuf)), false),
    () => measure("gcode cb + buffer 512, digit loop (count bytes)", 1, () => runBytes(gcodeBuf(printer, new Uint8Array(512), countBuf, { loop: true })), false),
    () => checksum("gen", () => { const h = new Hasher(); for (const l of gcodeLines(job, printer)) h.add(l); return h; }),
    () => checksum("cb+sink", () => {
      const h = new Hasher();
      const k = gcodeSink(printer, (l) => h.add(l)); k.begin(); cutterArcsCb((r) => k.row(r[0], r[1], r[2]), st); k.end();
      return h;
    }),
    () => checksum("char put", () => {
      const h = new ByteHasher(); const g = gcodeBytes(printer, (b) => h.put(b));
      g.begin(); cutterArcsCb((r) => g.row(r[0], r[1], r[2]), st); g.end();
      return h;
    }),
    () => checksum("buffer", () => {
      const h = new ByteHasher(); const g = gcodeBuf(printer, new Uint8Array(512), (b, n) => h.flush(b, n));
      g.begin(); cutterArcsCb((r) => g.row(r[0], r[1], r[2]), st); g.end();
      return h;
    }),
    () => log("esp32-bench: done"),
  ];
}
