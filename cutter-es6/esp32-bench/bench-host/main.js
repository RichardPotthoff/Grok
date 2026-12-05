/*
 * Desktop host run of the esp32-bench steps (steps.js): same modules, same preload as the device build,
 * all steps in a row. Times are desktop times; XS instrumentation counters are mostly 0 here (-1 = none).
 */
import Instrumentation from "instrumentation";
import { makeSteps } from "steps";

const log = (s) => trace(s + "\n");
const get = (k) => { try { const i = Instrumentation.map(k); return i === undefined ? -1 : Instrumentation.get(i); } catch (e) { return -1; } };
const snap = () => ({ free: get("System Free Memory"), slot: get("XS Slot Heap Used"), chunk: get("XS Chunk Heap Used"), gc: get("XS Garbage Collection Count") });
const ms = () => Date.now();

try {
  for (const step of makeSteps({ log, snap, ms })) step();
} catch (e) {
  log("ERROR: " + e + (e && e.stack ? "\n" + e.stack : ""));
  throw e;
}
