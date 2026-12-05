// ms per drain: 3 warmups, then 5 batches (each >= ~250 ms), median. node bench-time.js duck|spoke
import { variants } from "./bench-drains.js";
import { print, args, now } from "./bench-util.js";
const name = args[0] || "duck";
for (const [label, fn] of variants(name)) {
  fn(); fn(); fn();
  const t0 = now(); fn(); const one = Math.max(0.01, now() - t0);
  const reps = Math.max(1, Math.min(2000, Math.round(250 / one)));
  const ts = []; let r;
  for (let b = 0; b < 5; b++) { const t = now(); for (let i = 0; i < reps; i++) r = fn(); ts.push((now() - t) / reps); }
  ts.sort((a, b) => a - b);
  print(`${name} ${label.padEnd(30)} ${ts[2].toFixed(3).padStart(9)} ms/drain (min ${ts[0].toFixed(3)}, ${reps}x5)  n=${r.n} ${r.L.toFixed(3)}`);
}
