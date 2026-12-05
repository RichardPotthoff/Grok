# Callback vs generator arc streams (XS / ESP32), and the G-code formatter

Recorded 2026-12-04/05 against cutter-es6 `es6/` at 3c7e5fd (unchanged in 05b56ff), plus the
`gcodeLines` change of this commit. Purpose: if this is revisited, the numbers, the method and the
reasons are here, and the scripts in `../es6-cb/` re-run everything.

**Decision.** The browser front end keeps the generator API (`Block.arcs()`), which V8 runs well.
For Moddable XS / ESP32 the callback versions in `../es6-cb/` are the recommended path.
`es6/gcode.js gcodeLines` now builds each line with plain string concatenation (same bytes).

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

ESP32 hardware: `../esp32-bench/README.md`.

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
