# Callback vs generator arc streams (XS / ESP32), and the G-code formatter

Recorded 2026-12-04/05 against cutter-es6 `es6/` at 3c7e5fd (unchanged in 05b56ff), plus the
`gcodeLines` change of this commit. Purpose: if this is revisited, the numbers, the method and the
reasons are here, and the scripts in `../es6-cb/` re-run everything.

**Decision.** The browser front end keeps the generator API (`Block.arcs()`), which V8 runs well.
For Moddable XS / ESP32 the callback versions in `../es6-cb/` are the recommended path.
`es6/gcode.js gcodeLines` now builds each line with plain string concatenation (same bytes).
Measured on the ESP32 (section 8): callback + `gcodeSink` is 1.3× faster than generator + `gcodeLines`
(35.2 s vs 46.7 s) and 3× fewer GCs. A byte-by-byte emitter (`../es6-cb/gcode-bytes.js`, section 9) builds
no strings at all: 2.5× faster than the string sink in Node, but on the desktop XS 1.7× *slower*; the
hardware run of its steps decides whether it is worth using on the device.

## 1. What was compared

Two jobs, both from the REPL examples (`es6-cb/bench-cases.js`):

| case | job | arc rows | path length | G-code (Node) |
| --- | --- | --- | --- | --- |
| duck | `arrange([place(spineWithBlade(duck, spine, …), plateCenter(duck))])` = Examples/duckCookieCutter | 2508 | 33673.552 mm | 35,329 lines, 1,125,017 B |
| spoke | `SpokeMesh` spokeCam, H = 10 | 7317 | 18834.802 mm | 17,376 lines, 647,645 B |

Variants:
- **arcs generator**: `for (const a of job.arcs())`, sum |s| (no G-code).
- **arcs callback**: `cutterArcsCb(emit, st)` (`es6-cb/cutter-cb.js`) or `SpokeMeshCb.arcsCb` (`es6-cb/spoke-mesh-cb.js`); one reused row.
- **gcode generator**: shipped `gcodeLines(job, printer)`, count lines and bytes.
- **gcode callback**: callback rows → `gcodeSink` (`es6-cb/gcode-sink.js`), count lines and bytes.

## 2. Method

- **XS allocation** uses an instrumented desktop xst (xst built with `-DmxInstrument=1` and a small
  patch adding `xsstats()` → `{chunkUsed, slotUsed, gc, …}`; `$262.gc()` from xst). Environment:
  `XS_CHUNK=2000000000 XS_CHUNK_INC=0 XS_HEAP=40000000 XS_HEAP_INC=0` (huge fixed heaps), so no GC
  runs during the measured drain: **gcDuring = 0 in every row below**. Allocated bytes = growth of
  `chunkUsed + slotUsed` over one drain after one warm-up drain (memo caches). Desktop slots are 32 B
  (16 B on ESP32, so slot bytes halve there; chunk bytes roughly stay).
  **One variant per process** (`bench-mem-xs.js case index`): running all in one process shifted
  some numbers by ~0.8 MB.
- **XS time**: same xst, default heap settings (GC on), `bench-time.js`: 3 warm-ups, then 5 batches
  of ≥ ~250 ms, median. xst's clock is ms, hence the .5 values. Plain (non-instrumented) xst is
  10–20 % slower or faster depending on the run; same ranking.
- **Node 24**: `bench-time.js` same scheme. Allocation (`bench-mem-node.js`) is only approximate:
  `heapUsed` growth with `--min/max-semi-space-size=512` so no scavenge happens in the drain
  (checked with a GC observer). V8's escape analysis removes many short-lived objects, and the
  reused callback row costs ~52 B/row because V8 boxes doubles stored into a generic array/object
  (HeapNumber); XS stores numbers in the slot. Node allocation is indicative only (±25 % between runs).
- **Equality** (`bench-compare.js`): every row compared with `Object.is` on s, dθ, width, dw, hl,
  dhl, dz, z, speed; second drain; early stop; G-code checksum gen vs callback. G-code files compared
  with md5/cmp.

## 3. Results

### duck (after this commit; old `gcodeLines` in parentheses)

| variant | Node ms | Node alloc ≈ | XS ms | XS allocated | rows / yields |
| --- | --- | --- | --- | --- | --- |
| arcs generator | 0.79 | 2.8 MB | 12.4 | 4,623,728 B | 2508 |
| arcs callback | 0.11 | 0.24 MB (boxing) | 4.7 | 696 B (constant) | 2508 |
| gcode generator `gcodeLines` | 16.0 (20.6) | 29.7 MB (39.0) | 151 (179) | 50,302,936 B (70,002,064) | 35,314 Node / 35,316 XS |
| gcode callback + `gcodeSink` | 11.0 | 22.9 MB | 112 | 23,150,568 B | same |

Callback setup (`cutterCbState`): 130 KB allocated once, 6.5 KB retained (XS).

### spokeCam H = 10

| variant | Node ms | Node alloc ≈ | XS ms | XS allocated |
| --- | --- | --- | --- | --- |
| arcs generator | 25.8 | 112 MB | 673 | 404,353,488 B |
| arcs callback | 1.57 | 0.9 MB (boxing) | 44.6 | 576 B (constant in H) |
| gcode generator `gcodeLines` | 35.0 (40.7) | 143 MB (147) | 786 (876) | 443,663,432 B (456,688,024) |
| gcode callback + `gcodeSink` | 9.2 | 17.8 MB | 132 | 14,704,368 B |

Earlier spoke runs (2026-12-04, huge fixed heap, no GC during timing): generator 1226 ms, a forward
pose-cursor generator variant 366 ms / 118.7 MB, callback 51 ms; `cbState` 8.3 MB once, 35.7 KB kept.

### Equality

- Generator vs callback, same engine: **duck 2508/2508, spoke 7317/7317 rows bit-identical** in
  Node 24, instrumented xst and plain xst; second drain identical; early stop works; G-code
  identical (FNV-1a and md5).
- `gcodeLines` old (words array + join) vs new (concatenation): byte-identical files.
  md5: duck Node `d05a192c4c279e8ff4b0ec57cd73a3c1`, duck xst_instr `041d252aa945bcdd9ebea4fb783ee7d1`,
  duck plain xst `c91e5ff1ccc6e172a8d1e972232f417f`, spoke (all three) `07e8bf48bd81b12c634bc7320130d733`.
  FNV-1a 32 (`Hasher` in `bench-util.js`, used by `../esp32-bench`): duck Node `21b25adc`
  (35,329 lines), xst_instr `2f230e05` (35,331), plain xst `56d204ec` (35,334).
- Node vs XS (duck): 2063 of 2508 rows differ in the last bits (max |Δs| 3.4e-12, |Δdθ| 6e-13;
  libm differences in sin/cos/atan2 propagate through biarc, offsets, poses). The G-code text differs
  only in 20 places, each one arc whose sample count `ceil(len/seg)` flips — see 5.1. The two xst
  builds also differ from each other in the same way (different compilers/flags/libm).

## 4. Where the allocations come from (XS, duck)

Unit costs measured on xst (desktop, 32 B slots):

| construct | bytes |
| --- | --- |
| generator object, created + drained, 0 yields | 560 |
| … with 1 yield | 688 (≈98 B per `{value, done}` result) |
| `yield*` wrapper generator (14 rows) | ~1840 once; ~1.4 B per row per level (results are passed through) |
| closure created inside a generator | ~470 (544 standalone) |
| `for (const x of smallArray)` | 256 (array iterator + results) |
| `[a, b, c]` of doubles | 304 |
| `[]` + 1–2 push | 128–160 |
| `for (const [a, b, c] of gen)` destructuring, per row | ~288 |
| `walkCtx()` new object | 224 |
| `{...ctx, scale, offset}` | 448 |
| `_remember` key string | ~487 |
| G-code point object `{x,y,z,e,travel,width,hl,f}` | 288 |
| `fmt(x)` number string | ~95 |
| line via words array + template + join | ~1039 |
| line via concatenation | ~566 |

Generator arc stream of the duck, 4.62 MB per drain:

- **Helix 3.34 MB (72 %).** `Helix.arcs` (`es6/blocks.js`, `for (let layer …)` / `for (const arc of
  this.outline.arcs(ctx))`) re-walks its outline every pass. The outline is
  `Slice(Scale(Seq(Seq(11 Arc), Seq(2 Arc))))`, and because the slice starts at the blade seam it
  wraps, so `Slice.arcs` runs `_once` twice per pass. Per drain: 52 `Slice.arcs`, 104 `_once`,
  104 `Scale.arcs` + ctx spreads, 262 `Seq.arcs`, 731 `Arc.arcs` generators, 788 `walkCtx` objects,
  54 `_remember` key strings, 728 fresh `[s*f, da*f, extra]` arrays and 728 destructuring
  iterators in `_once`. ≈ 63 KB per pass.
- **Spine (the offset path) 1.26 MB.** The offset arithmetic allocates nothing; the loop idioms do.
  Per outline piece (1329 per drain) `const cuts = []`, `for (const mk of marks) … cuts.push`,
  `for (const ub of cuts)` ≈ 0.88 MB. Per bead (84): `hlAt` closure (~470 B), `marks = [R, Lo, Lo+Ro]`
  (304 B), `seamPose` `pose = [0, d, 0]` (304 B), a `_travel` generator; plus 1777 yields × 98 B.
  Experiment: the same `SpineBrickwork.arcs` with `marks`/`cuts` as reused `Float64Array`s and
  indexed loops: **1.26 MB → 0.37 MB**, rows identical (not part of this commit; the callback version
  has it).
- **arrange/place ~30 KB.** `Arrange._travel` builds `line(...)` = Paint(Seq(3 Arc)) (5 Blocks with
  memo Maps and uid strings) on every drain; `pose3(interface)` after the place.
- **G-code on top** (old shipped `gcodeLines`, 70.0 MB): `arcSamples` generator per arc (2508) +
  point object and result per line (35k) ≈ 21.7 MB; words array + templates + join ≈ 19.7 MB
  (removed by this commit → 50.3 MB); the rest ≈ 24 MB (~680 B/line) is the text itself: `toFixed`
  strings and concatenation intermediates. A single template literal per line was worse in XS
  (39 MB) than plain concatenation (24 MB).

In plain terms: the offset path is not the heap problem; the generator machinery around it is,
mostly the helix rebuilding its generator stack 52 times. The callback removes it (4.62 MB → ~0).
For a full G-code file the formatter dominates, so the overall gain there is ~2x in allocation
(50 → 23 MB) and ~1.35x in time on desktop XS.

## 5. Known open issues (not fixed: they change the output)

### 5.1 `ceil(len/seg)` on lengths that are "exactly" 10 or 5 mm

`SpineBrickwork.arcs` splits each arc at the ramp marks with `frac = (ub - ua) / s; ss = s * frac`
(`es6/brickwork.js`), so a 10 mm ramp piece comes out as 10, 10.000000000000028 or
9.999999999999943 depending on rounding (and on the engine's libm). `arcSamples` then uses
`Math.ceil(len / seg)` (`es6/gcode.js`), giving 11 samples instead of 10. Duck: Node has 17 printed
arcs just above an integer, XS 18; 20 arcs differ between Node and XS → 35,329 vs 35,331 lines.
**Proposed fix** in `arcSamples`: `const nLen = Math.max(1, Math.ceil(len / seg - 1e-9));`.
Tested locally: Node, instrumented xst and plain xst then produce byte-identical G-code
(35,313 lines). Not applied.

### 5.2 Helix prints one flat ring twice (52 passes instead of 51)

`Helix.arcs` loops `for (let layer = 0; layer < this.H + this.hl; layer += this.hl)`. With H 10,
hl 0.2 the accumulated `layer` is 9.999999999999996 at pass 50 and 10.199999999999996 at pass 51,
which is still `< 10.2`, so passes 50 and 51 are both flat rings at z = H with full hl 0.2
(the duck's top ring, ~231 mm, is extruded twice). **Proposed fix**: an integer pass count,
`const passes = Math.round(this.H / this.hl) + 1; for (let k = 0; k < passes; k++) { const layer = k * this.hl; … }`
(or compare against `this.H + 0.5 * this.hl`). Changes the G-code; not applied. `es6-cb/cutter-cb.js`
reproduces the current behaviour on purpose.

### 5.3 Minor

- `SpineBrickwork.arcs` counts clamped negative offset lengths in `plan().clamped`, which is
  cached, so the counter grows across drains. The duck never clamps (smallest margin
  `s − d·dθ` = 0.83 mm: bead offset 2.14 mm vs smallest duck radius 2.42 mm).
- Clamping a negative offset length to 0 keeps the turn; it is not a true inner-corner trim.
- Helix slice wrap is correct: the rows sum to Ln = 231.371286630059 exactly; the seam arc is split
  into two rows (14 per pass for 13 duck arcs).
- xst does not collapse `..` in module paths: `../es6/x.js` reached through two different relative
  paths loads the module twice (two `Block` classes, `instanceof` fails). Keep the importers in one
  directory (hence the flat `es6-cb/`), and `cutter-cb.js` recognises parts by `Block.type`.

## 6. Re-running

Node (from `cutter-es6/es6-cb`): `sh run-node.sh` (= `node bench-compare.js duck spoke`,
`node bench-time.js duck|spoke`, `node --expose-gc --min-semi-space-size=512 --max-semi-space-size=512 bench-mem-node.js duck|spoke`).
G-code files: `node bench-gcode.js duck gen > duck.gcode` (kind `gen` | `cb`). Device checksums:
`node bench-checksum.js`.

xst: `XST=/path/xst XSTI=/path/xst_instr sh run-xs.sh`. xst accepts only file names, so the script
writes a wrapper module that sets `globalThis.__args` and imports the bench script.
The instrumented xst: `MODDABLE=/path/to/moddable sh es6-cb/xst-instr/build.sh` builds
`es6-cb/xst-instr/xst_instr` with gcc only: Moddable's xst sources with `-DmxInstrument=1 -DmxDebug=1 -O2`,
plus `xst-instr.patch.txt` (against Moddable SDK 10.1.1 `xs/tools/xst.c`), which adds `xsstats()` →
`{chunkUsed, chunkPeak, slotUsed, slotPeak, gc, keys, …}` and reads `XS_CHUNK`, `XS_CHUNK_INC`,
`XS_HEAP`, `XS_HEAP_INC`, `XS_STACK` into the creation record. Without it, `run-xs.sh` still runs
equality and timing.

ESP32 hardware: `../esp32-bench/README.md`. The byte emitters: `node bench-fuzz-format.js 2` (millions of
values, 0 mismatches expected; xst via the wrapper as for the other scripts), `node bench-compare.js duck spoke`
(checks gen = cb = put = buffer = digit loop for the whole file), variants 4–8 of `bench-drains.js`
(`run-xs.sh` loops 0..8), `bench-mem-xs.js` for allocation and float-op counts, and
`../esp32-bench/bench-host/run.sh` for the device script on the desktop with the device's preload.

## 7. Preloaded modules on ESP32 (fixed in this follow-up)

Modules listed under `preload` in `esp32-bench/manifest.json` are executed at
link time and stored frozen in flash. Writing to a module-level array or
typed array then throws `TypeError: not extensible or not writable`.

The first device run died in step 0 (`buildDuck` → `plan` → `brickGenerator` →
`spansAt` → `cutsY`) because `cutsY` wrote into a module-level
`const _cut = new Float64Array(6)` in `es6/brickwork.js`. The same file also
had module-level heaps / span arrays (`_enter`, `_leave`, `_span`) and the
stagger tables (`_pa`, `_pb`, …). `xsl` already warned that some of those
could not be frozen; `_cut` was frozen silently (typed arrays *can* be placed
in flash). The three identical TypeError traces were the three element writes
in the first `cutsY` call (`buf[0]`, `buf[1]`, `buf[2]`).

Those scratch buffers are now allocated inside `spansAt` / `brickGenerator`,
so they live in RAM. Front-end behaviour and G-code output are unchanged
(same md5s as section 3). The other preloaded modules (`blocks`, `gcode`,
`place`, `cutter-cb`, …) have no remaining module-level writable arrays;
`nextId` in `blocks.js` is a `let` (xsl: "no const") and stays writable, and
`P.clamped` is a field of a runtime plan object.

Reproduced and verified with a Linux `x-cli-lin` host build that uses the same
manifest / preload / heap settings (mcsim is not required). After the fix the
host run completed: duck arcs 2508 / 2508, G-code gen and cb checksums equal
(`56d204ec`, same as plain xst).

Heap (from the failed on-device run, mid-plan): chunk 42,256 / 65,536, slot
42,000 / 98,288, stack 8,144 / 16,384, 31 GCs, ~107 KB system free. The same
`creation` sizes were used on the host, which finished the full G-code drains.
Live state is small (lines are streamed); the tens of MB in the tables above
are total garbage, not peak. Leave the sizes as they are; if a later on-device
run reports an out-of-memory, raise `chunk.initial` first (there is ~100 KB
system free to borrow).

## 8. ESP32 hardware results (measured by Richard, 2026-12-05)

ESP-WROOM-32, 240 MHz, `mcconfig -i -m -p esp32/nodemcu` (instrumented release build), Moddable 10.1.x,
code = v73 + v73b (preload fix), manifest `creation` as in `esp32-bench/manifest.json`
(chunk 64 KB + 4 KB, slots 6144 + 512, stack 1024). Ratios are against the desktop xst_instr numbers of
section 3 (12.4 / 4.7 / 151 / 112 ms).

| step | ESP32 ms / drain | GC / drain | desktop xst_instr ms | ESP32 / desktop |
| --- | --- | --- | --- | --- |
| build duck job (`buildDuck`) | 6034 | | | |
| `cutterCbState` | 3225 | | | |
| arcs generator `job.arcs()` | 3209.7 | 31 | 12.4 | 259× |
| arcs callback `cutterArcsCb` | 988.3 | 0 | 4.7 | 210× |
| G-code generator `gcodeLines` | 46,691 | 441 | 151 | 309× |
| G-code callback + `gcodeSink` | 35,215 | 137 | 112 | 314× |

- Checksums: generator and callback both `2f230e05`, 35,331 lines = the instrumented desktop xst value,
  so the device produces the same text as xst_instr (and `ceil(len/seg)` flips the same way).
- Heap: peak chunk ≈ 50 KB of 64 KB, slot ≈ 68 KB of 98 KB, ≈ 107 KB system free. Nothing near out-of-memory.
- The device runs XS ~210–314× slower than the desktop xst_instr, fairly uniform across steps. The ESP32
  has only a single-precision FPU, so every double operation (`Math.sin`, `/`, `toFixed`) is a software
  routine.
- The callback path wins on the device as on the desktop: 3.2 s → 1.0 s for the arcs alone, and ~47 s →
  ~35 s for the whole file, with GCs 441 → 137 (G-code) and 31 → 0 (arcs). Its ratio to the desktop is a
  little worse (314× vs 309×), i.e. the device does not make the callback advantage larger or smaller.
- A full duck file takes ~35–47 s at 1.1 MB, i.e. ~24–32 KB/s of G-code text (about 190–260 kbit/s).
  A 115200 baud UART moves 11.5 KB/s, so the formatter is *not* the bottleneck when sending to a
  printer over a serial line; it is when writing to SD / Wi-Fi.

## 9. Byte-by-byte G-code emitters (`es6-cb/gcode-bytes.js`, v74)

Idea (Richard): format the numbers without building strings: generate the digits one by one,
most significant first, and hand each character on at once, so nothing is concatenated, nothing is
allocated and nothing is buffered. Two variants, same bytes as `gcodeLines`:

- `gcodeBytes(printer, put, opts)`: calls `put(byte)` for every character. Nothing is buffered
  anywhere; the consumer sees a byte stream (a UART FIFO, a hasher, an `Array.push`, a `Uint8Array`).
- `gcodeBuf(printer, buf, flush, opts)`: same emitter writing into one reused `Uint8Array`
  (≥ 256 B, e.g. 512), calling `flush(buf, n)` when it is nearly full (and once at the end, then `n` may be
  smaller). In XS a typed-array store costs about as much as a call, so there is no speed difference to
  `put`; it is the natural shape for `file.write(buf)` / `serial.write(buf)`.

Sampling is the same as in `gcodeSink`: callback arcs → `n = Math.ceil(len / seg)` (no epsilon) → `s`, `θ`
per sample → words. `opts.loop = true` selects the formatter that extracts digits with `(a / p) | 0` and a
powers-of-ten table (one float division per digit) instead of 3-digit table lookups.

### 9.1 What is printed (`toFixed` equivalence)

`gcodeLines` prints `fmt(x) = (Math.round(x * 1000) / 1000).toFixed(3)`, **not** bare `toFixed(3)`.
Bare `toFixed(3)` is a different function: in ~8 % of random inputs the two differ ("1.0005".toFixed(3)
is "1.000" because the double is 1.000499999999999989…, while `x * 1000` rounds to exactly 1000.5 in floating
point, `Math.round` gives 1001 and `fmt` prints "1.001"). So the emitter computes
`v = Math.round(x * 1000)` (the same double product, the same JS rounding: half up, toward +∞) and then
only has to print the integer `v` with a dot before the last three digits:

- at least four digits (`0.050`, `0.000`), `-` only if `v < 0`, so `-0`, `-0.0004` print `0.000`,
  exactly as `fmt` does (`(-0).toFixed(3)` is `"0.000"`, and `Math.round(-0.4)` is `-0` whose sign `toFixed`
  drops; `-0.0005` rounds to `-0` as well → `0.000`, `-0.0006` → `-0.001`);
- `NaN`, `±Infinity`, `|v| ≥ 1e15` (table version: 1e9), or a `v` that is not an integer: fall back to the
  string `fmt(x)` ("NaN", "1e+21") written character by character. Never hit by a print, but it keeps the
  output equal to `fmt` for every double. The non-integer case is real: an older plain xst returns the
  subnormal `Math.round(±5e-324 * 1000)` unchanged (current XS, V8 and xst_instr give ±0) and the fuzz
  found that; `fmt` then prints "-0.000" for it, so the formatter checks `(v | 0) !== v`;
- F words are `Math.round(f || speed)` and printed with the integer printer (`putInt` / `bufInt`);
  `F` only when it changed, header / footer from `startText` / `endText` as text.

Digits: for |v| < 1e9 (every coordinate on a plate), `lo = a % 1000` and `ip = ((a - lo) / 1000) | 0`
(`a = |v|`), then the integer part is printed with at most 3 table lookups in `D3` ("000".."999", filled at
load time, i.e. at build time with preload, living in flash) and the fraction with one lookup. That is **one**
float division per number; the digit-loop variant needs one per digit. On XS `/` is always a double operation
(soft-float on the ESP32: instrumentation "Floating Point" counts it), while `%`, `-`, `*` and `|` on
integers stay integer operations.

### 9.2 Equality and fuzz (desktop)

- Whole files, duck and spokeCam: generator, callback + sink, callback + char `put`, callback + buffer
  (512) and buffer + digit loop are byte-identical in Node, xst, xst_instr (md5 values of section 3;
  FNV-1a Node `21b25adc` / `4cc997d2` (spoke), xst_instr `2f230e05`, plain xst `56d204ec`; the host preload
  build prints `56d204ec`, 35,334 lines, 1,125,166 B for all four checksums). Line splitting of the byte
  stream (`LineSplitter`) gives the same line list as the line strings.
- `es6-cb/fuzz-format.js`: put, buffer, put-loop and buffer-loop formatters against `fmt(x)`; `putInt` /
  `bufInt` against `String(v)`; in the engine it runs on (the same script runs in the ESP32 bench with
  ~12k values). Deterministic xorshift PRNG; categories: ±edge values ±1 ulp (0, -0, ±5e-324, 0.0005,
  0.0015, …, 1e9 limits, 1e15, 2^53, Infinity, NaN); uniform ±300; E in 0..5000; k/2000 ±ulps (exact halves,
  the hard case); k/1000 ±ulps; 0.001 added repeatedly (accumulated error as in the arcs); tiny log-uniform;
  around the table limit; |x| < 0.002; log-uniform 1e-3..1e30; around 1e12; random bit patterns; F integers.
  **Result (final code): Node 24 16,000,362 values, 0 mismatches; plain xst 8,000,362, 0; xst_instr
  8,000,362, 0.** (The first run on plain xst had 29,568 mismatches, all ±5e-324-type values, see 9.1;
  fixed by the integrality guard, re-run clean in all three.)
  Bare `toFixed(3)` differs from `fmt` in 7.7 % of the same values (informational counter in the output).
- The fuzz catches deliberate bugs (mutation test: `+1e-9` in the rounding gives 99,076 mismatches,
  `v <= 0` for the sign 67,995), so a clean run means something.

### 9.3 Measurements (desktop; XS = xst_instr with huge fixed heaps, no GC while timing)

duck (35,319 yields, 1,125,166 B):

| variant | Node ms | Node alloc | XS ms | XS allocated | XS float ops |
| --- | --- | --- | --- | --- | --- |
| generator + `gcodeLines` | 17 | 29.7 MB | 152.5 | 50,302,936 | 2,096,188 |
| callback + `gcodeSink` (strings) | 11–12 | 23.1 MB | 110.5 | 23,150,568 | 2,066,784 |
| callback + char `put` (bytes counted) | 4.5 | 13.3 MB† | 193 | 30,232 | 2,102,243 |
| callback + buffer 512 | 4.9 | 13.6 MB† | 188 | 32,192 | 2,102,243 |
| callback + buffer 512, digit loop | 7.0 | 13.0 MB† | 235 | 32,256 | 3,514,836 |
| (ref) sampling only, no text | 2.0 | 13.8 MB† | 60.7 | 6,072 | 1,712,979 |
| (ref) 1.125 M empty `put` calls | 1.3 | 6 KB | 64.0 | 576 | 2 |

spokeCam H = 10 (17,376 lines, 647,645 B): generator 41 ms / 882 ms XS / 443,663,432 B; sink 9.7 / 136.5 /
14,704,368; put 5.9 / 193 / 30,112; buffer 6.3 / 194 / 32,072; digit loop 8.8 / 233 / 32,136; sampling
only 3.3 / 106.7. † Node alloc for the emitters is V8 boxing doubles in the shared sampling code
(formatting itself allocates nothing); "bytes counted" means the consumer only counts, so the timings are
the producer's cost. Run-to-run noise in Node ±10 %, in XS ±2 %.

Reading the table:

- **Node**: 2.5× faster than the string sink, 3.8× than the generator + `gcodeLines`, no GC pressure.
- **XS, desktop**: 1.7× *slower* than the sink (193 / 188 vs 110.5 ms). The sampling alone is 60.7 ms,
  1.125 M empty `put` calls are 64 ms and ~1.1 M typed-array stores cost about the same: **in XS a call or
  a store costs ~55 ns, and 32 bytes per line add up to more than the native `toFixed` + `+` that
  the string path uses** (both are single native calls that do the work in C). The table formatter
  cuts the float operations from 3.5 M to 2.1 M and the time from 235 to 188 ms vs the digit loop.
- The emitters allocate 30 KB instead of 23 MB: 0 GC during the whole file, versus 137 GCs (sink) and
  441 (generator) on the device. GC pauses are what make the device runs uneven, but the hardware run of the
  generator → sink step (46.7 → 35.2 s) shows GC is a small part of the time.
- When the consumer is itself per byte (a hash, a UART FIFO, a CRC), the emitter is as fast or faster:
  checksum pass on the host build (Hasher on lines vs ByteHasher): sink 378 ms, put 354 ms, buffer 336 ms.
  The string path then pays `charCodeAt` per character on top.

### 9.4 ESP32 estimate (not measured)

At the measured ~310× (210× for call-heavy code): char `put` ≈ 60 s, buffer ≈ 58 s, digit loop ≈ 73 s (≈ 40 s
at 210×), against 35.2 s measured for the sink. The ratio on the device may be better than the desktop's:
the soft-float `toFixed` (dtoa) is a long routine of 64-bit integer operations on a 32-bit core, while the
emitter's integer `%` / `|` / table lookups stay in 31-bit integers — or worse, if the per-call cost of the
interpreter grows relative to native code. Only the hardware run decides: `esp32-bench` prints all variants
plus the checksum for each. Expect `gc/drain=0.0` and `chunkUsed` unchanged for the emitters.

### 9.5 Benefits, drawbacks, complexity

Benefits: no per-line strings, ~0 allocation and 0 GC in XS; 2.5× faster in Node; consumer sees
bytes (matches `file.write`, serial, hashing); output is identical to `gcodeLines` and the equivalence is
tested by fuzz on the device itself.

Drawbacks: slower than the string sink in desktop XS (and probably on the ESP32 unless `toFixed` is slow);
a second copy of the line format (word order, optional words) that must be kept in sync by hand with
`gcode.js` / `gcode-sink.js` (the md5 and `bench-compare.js` checks catch drift); about 350 lines of code (`gcode-bytes.js`, mostly comments)
and a hand-written number formatter, whose rounding has to equal `fmt`, instead of `toFixed(3)`; the
fallback path for out-of-range numbers; `D3` is a 3 KB table (flash with preload, RAM otherwise).

Not done (possible): `DataView.setUint32` / `Uint32Array` stores of 4 digits at a time would halve
the number of stores in the buffer variant; the per-line fixed text ("G1 X", " Y", " E") could be copied
with one `buf.set(prefix, n)` call instead of byte by byte (a native copy, ~ one call); both would
reduce the 1.1 M stores, and only a measurement tells whether they beat the string sink in XS.
