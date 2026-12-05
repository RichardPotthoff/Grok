/*
 * On-device benchmark (Moddable SDK, ESP32): duck cookie cutter (spine + helix); the steps are in steps.js.
 * One step per timer tick so trace output can drain between steps. Output via trace(): use
 * `mcconfig -i` (serial monitor) or `-dl` (xsbug-log). Heap numbers come from the Instrumentation
 * module (debug and -i builds; -1 in a release build).
 */
import Timer from "timer";
import Time from "time";
import Instrumentation from "instrumentation";
import { makeSteps } from "steps";

const log = (s) => trace(s + "\n");
const I = {};
for (const k of ["System Free Memory", "XS Slot Heap Used", "XS Chunk Heap Used", "XS Garbage Collection Count", "XS Stack Used"]) {
  const i = Instrumentation.map(k);
  I[k] = i;
}
const get = (k) => (I[k] === undefined ? -1 : Instrumentation.get(I[k]));
const snap = () => ({ free: get("System Free Memory"), slot: get("XS Slot Heap Used"), chunk: get("XS Chunk Heap Used"), gc: get("XS Garbage Collection Count") });
const ms = () => Time.ticks;

const steps = makeSteps({ log, snap, ms });
let step = 0;
function next() {
  try { steps[step++](); }
  catch (e) { log("ERROR in step " + (step - 1) + ": " + e + (e && e.stack ? "\n" + e.stack : "")); return; }
  if (step < steps.length) Timer.set(next, 50); // let trace output drain between steps
}
Timer.set(next, 500);
