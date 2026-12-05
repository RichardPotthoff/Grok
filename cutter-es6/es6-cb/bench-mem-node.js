// Approximate Node allocation of one drain: heapUsed growth with a young generation so large that
// no scavenge runs during the drain (checked: gcDuring). V8 escape analysis removes some objects;
// treat as indicative only.  node --expose-gc --min-semi-space-size=512 --max-semi-space-size=512 bench-mem-node.js duck
import { variants } from "./bench-drains.js";
import { PerformanceObserver } from "node:perf_hooks";
let gcs = 0; new PerformanceObserver((l) => { gcs += l.getEntries().length; }).observe({ entryTypes: ["gc"] });
const tick = () => new Promise((r) => setTimeout(r, 0));
const name = process.argv[2] || "duck";
for (const [label, fn] of variants(name)) {
  for (let i = 0; i < 30; i++) fn();
  globalThis.gc(); await tick();
  const g0 = gcs, a0 = process.memoryUsage().heapUsed;
  const r = fn();
  const a1 = process.memoryUsage().heapUsed;
  await tick();
  console.log(JSON.stringify({ case: name, variant: label, n: r.n, allocBytes: a1 - a0, gcDuring: gcs - g0 }));
}
