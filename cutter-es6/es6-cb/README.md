# es6-cb — callback (non-generator) arc streams for Moddable XS / ESP32

The browser front end uses the generator API in `../es6` (`Block.arcs()`); keep it that way.
These modules produce the **same rows, bit for bit**, by calling `emit(row, state)` instead of
yielding, so XS does not allocate generator objects, iterator results, closures and temporary
arrays per row. They import the unchanged modules from `../es6`; only the hot loops are rewritten.

| file | what |
| --- | --- |
| `cutter-cb.js` | `cutterCbState(job)`, `cutterArcsCb(emit, st)`: SpineBrickwork + Helix (`spineWithBlade`), optionally in `arrange([place(...)])` — the duck cookie cutter |
| `spoke-mesh-cb.js` | `SpokeMeshCb` (`cbState()`, `arcsCb(emit, st)`): spokeCam |
| `gcode-sink.js` | `gcodeSink(printer, onLine)` → `{begin, row(s, dθ, extra), end}`: push version of `gcodeLines`, same text |
| `bench-*.js`, `run-node.sh`, `run-xs.sh` | equality, timing and allocation benchmarks (Node and xst) |
| `xst-instr/` | build script + patch for the instrumented xst used for allocation numbers |

Usage:

```js
import { cutterCbState, cutterArcsCb } from "./cutter-cb.js";
import { gcodeSink } from "./gcode-sink.js";
const st = cutterCbState(job);                      // once
const sink = gcodeSink(printer, (line) => out(line));
sink.begin(); cutterArcsCb((r) => sink.row(r[0], r[1], r[2]), st); sink.end();
```

Duck, desktop XS: arcs 4.62 MB → 696 B and 12.4 → 4.7 ms per drain; full G-code 50.3 → 23.2 MB
and 151 → 112 ms. spokeCam: arcs 404 MB → 576 B, 673 → 45 ms. Drawbacks: push only (no
pause/resume), a second code path that must follow changes in `../es6` (run
`node bench-compare.js` after every change there), and only the listed block shapes.
Everything — method, numbers, heap attribution, open issues — is in
`../docs/benchmarks-callback-vs-generator.md`.

Keep the bench scripts in this directory: xst does not collapse `..` in module paths, so a
subdirectory reaching `../es6` by another relative path would load the modules twice.
