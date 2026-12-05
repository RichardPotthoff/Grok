// Allocation of ONE drain on the instrumented xst (xsstats(), $262.gc()); see run-xs.sh.
// Use a huge fixed heap so no GC runs during the drain (gcDuring must be 0); then
// allocated bytes = growth of chunkUsed + slotUsed. args: case [variantIndex]
import { variants } from "./bench-drains.js";
import { print, args } from "./bench-util.js";
const used = () => { const x = xsstats(); return x.chunkUsed + x.slotUsed; };
const name = args[0] || "duck";
const V = variants(name);
const pick = args[1] == null ? null : Number(args[1]);
for (const [label, fn] of (pick == null ? V : [V[pick]])) {
  fn(); // warm the memo caches
  $262.gc();
  const s0 = xsstats(), a0 = used();
  const r = fn();
  const a1 = used(), s1 = xsstats();
  print(JSON.stringify({ case: name, variant: label, n: r.n, allocBytes: a1 - a0, gcDuring: s1.gc - s0.gc }));
}
