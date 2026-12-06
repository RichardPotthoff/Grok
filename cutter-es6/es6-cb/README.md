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
| `gcode-bytes.js` | byte emitters: `gcodeBytes(printer, put)` (per-character `put(byte)`, nothing buffered) and `gcodeBuf(printer, buf, flush)` (reused `Uint8Array`, `flush(buf, n)`): same file, no line strings; digits generated one by one |
| `fuzz-format.js`, `bench-fuzz-format.js` | fuzz test of the byte number formatters against `fmt()` (library, runs on the device too; CLI) |
| `cutter-cursor.js` | `cutterCursor(st)` / `cursorNext(c)`: the same rows as `cutterArcsCb` as a pull cursor (explicit state, no generator); for streaming with pauses |
| `gcode-ring.js` | `gcodeRing(printer, cursor)`: resumable byte emitter into a ring buffer, `produce(deadline)` stops between any two lines |
| `uart-stream.js` | `uartStream(ring, io, {mode: "free" | "paced", inflight})`: event-driven UART streaming with backpressure / `ok` handshake (`../esp32-stream`) |
| `bench-stream.js` | logic test of the three above with a simulated 128-byte UART FIFO and printer |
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

Byte emitters (`gcode-bytes.js`), same usage with `gcodeBuf(printer, new Uint8Array(512), (buf, n) => out(buf, n))`:
Node duck 11 → 4.9 ms and 23 MB → ~0 allocation for formatting, but in XS they are *slower* than the
string sink on the desktop (188 vs 110 ms; 1.1 M byte stores or calls at ~55 ns each) with 0 GC and
30 KB allocated instead of 23 MB. ESP32 hardware decides; see `../docs/benchmarks-callback-vs-generator.md` section 9.

Duck, desktop XS: arcs 4.62 MB → 696 B and 12.4 → 4.7 ms per drain; full G-code 50.3 → 23.2 MB
and 151 → 112 ms. spokeCam: arcs 404 MB → 576 B, 673 → 45 ms. Drawbacks: push only (no
pause/resume), a second code path that must follow changes in `../es6` (run
`node bench-compare.js` after every change there), and only the listed block shapes.
Everything — method, numbers, heap attribution, issues (the Helix 52-pass ring is fixed in v82; `ceil(len/seg)` is still open) — is in
`../docs/benchmarks-callback-vs-generator.md`.

Keep the bench scripts in this directory: xst does not collapse `..` in module paths, so a
subdirectory reaching `../es6` by another relative path would load the modules twice.
