/*
 * The benchmark steps, shared by main.js (device: one step per timer tick) and bench-host/main.js (desktop
 * host build with the same preload, all steps in a row). Nothing here keeps rows or lines: they go to
 * counters or hashers. v107i: the callback path (es6-cb/cutter-cb) is gone; the steps use the generator.
 *
 *   1. arcs-only drain:  generator (job.arcs())
 *   2. full G-code:      shipped generator gcodeLines: lines/bytes counted, never stored
 *   3. formatter fuzz:   ~12k values (edge cases, halfway cases, tiny, huge) through the byte number formatters,
 *                        compared with fmt() = (Math.round(x*1000)/1000).toFixed(3) of THIS engine: mismatches must be 0
 *   4. checksum pass:    FNV-1a 32 of the whole G-code text (compare with README.md)
 * Gcode steps run once without warm-up (the arcs steps have filled the caches already).
 */
import { gcodeLines } from "es6/gcode";
import { buildDuck } from "es6-cb/bench-cases";
import { runFuzz } from "es6-cb/fuzz-format";
import { Hasher } from "es6-cb/bench-util";

/** @param {{log: (s: string) => void, snap: () => object, ms: () => number}} ctx */
export function makeSteps(ctx) {
  const { log, snap, ms } = ctx;
  let job, printer;

  function measure(label, reps, fn, warm = true) {
    if (warm) fn(); // warm (caches, first-use allocations)
    const s0 = snap();
    const t0 = ms();
    let r;
    for (let i = 0; i < reps; i++) r = fn();
    const dt = (ms() - t0) / reps;
    const s1 = snap();
    log(label + ": " + dt.toFixed(1) + " ms/drain (x" + reps + ")  n=" + r.n + " L=" + r.L.toFixed(3) + "  gc/drain=" + ((s1.gc - s0.gc) / reps).toFixed(1) + "  slotUsed=" + s1.slot + " chunkUsed=" + s1.chunk + " free=" + s1.free);
  }

  return [
    () => {
      log("esp32-bench: duck cookie cutter, generator");
      const s0 = snap(), t0 = ms();
      ({ block: job, printer } = buildDuck());
      const t1 = ms(), s1 = snap();
      log("build " + (t1 - t0) + " ms; before " + JSON.stringify(s0) + " after " + JSON.stringify(s1));
    },
    () => measure("arcs generator", 3, () => { let n = 0, L = 0; for (const a of job.arcs()) { n++; L += Math.abs(a[0]); } return { n, L }; }),
    () => {
      const t0 = ms();
      const r = runFuzz(1500);
      log("formatter fuzz: tested=" + r.tested + " mismatches=" + r.mismatches + " (bare toFixed(3) would differ from fmt in " + r.bareToFixedDiffersFromFmt + ") " + (ms() - t0) + " ms" + (r.mismatches ? " FIRST " + JSON.stringify(r.firstMismatches) : ""));
    },
    () => measure("gcode generator (gcodeLines)", 1, () => { let n = 0, L = 0; for (const l of gcodeLines(job, printer)) { n++; L += l.length + 1; } return { n, L }; }, false),
    () => {
      const t0 = ms();
      const h = new Hasher();
      for (const l of gcodeLines(job, printer)) h.add(l);
      log("checksum gen: fnv1a32=" + h.hex() + " lines=" + h.lines + " bytes=" + h.bytes + " yields=" + h.yields + " (" + (ms() - t0) + " ms incl. hashing)");
    },
    () => log("esp32-bench: done"),
  ];
}
