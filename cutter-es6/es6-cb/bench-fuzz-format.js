// CLI for fuzz-format.js: node bench-fuzz-format.js [millionsOfRandomValues=2]   (xst: wrapper like run-xs.sh)
import { runFuzz } from "./fuzz-format.js";
import { print, args } from "./bench-util.js";
const r = runFuzz(Math.round((Number(args[0]) || 2) * 1e6));
print(JSON.stringify(r));
if (r.mismatches) throw new Error("formatter mismatches: " + r.mismatches);
