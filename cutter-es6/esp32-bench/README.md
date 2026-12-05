# esp32-bench — duck cookie cutter on real hardware (Moddable SDK, ESP32)

Runs on the device, one after the other (output via `trace()`); the steps are in `steps.js` (shared with
`bench-host/`, the desktop build of the same script), `main.js` only runs them from a `Timer`:

1. build the duck job (`es6-cb/bench-cases.js`) and the callback state
2. arcs-only drain: generator `job.arcs()` vs callback `cutterArcsCb` (3 drains each)
3. formatter fuzz on the device (~12k values, a few tens of seconds): the byte number formatters of
   `es6-cb/gcode-bytes.js` against `fmt()` of this very engine; `mismatches=` must be 0
4. full G-code (1 drain each, lines/bytes counted, never stored): shipped generator `gcodeLines`;
   callback + `gcodeSink` (strings); callback + per-character `put(byte)` emitter (`gcode-bytes.js`);
   callback + 512-byte buffer emitter; callback + 512-byte buffer emitter with the digit loop (no table)
5. checksum passes: FNV-1a 32 of the whole G-code text for gen, cb+sink, char put and buffer
   (`Hasher` / `ByteHasher`, `es6-cb/bench-util.js`); all four must print the same value

Each step prints ms per drain (`Time.ticks`), rows / lines / bytes, GC count per drain and
`XS Slot Heap Used`, `XS Chunk Heap Used`, `System Free Memory` from the `Instrumentation`
module (debug and `-i` builds; `-1` in a release build).

Modules come from `../es6` (unchanged) and `../es6-cb` and are **preloaded** (bytecode in flash).
Heap (manifest `creation`): chunks 64 KB + 4 KB steps, slots 6144 (×16 B = 96 KB) + 512 steps,
stack 1024 slots. The duck job itself is small; the G-code text is streamed, so RAM use does not
grow with the file. App binary ≈ 0.7 MB (4 MB flash).

Checked here (Moddable SDK 10.1.1, ESP-IDF v6.1, Linux x86_64): `mcconfig -i|-d|(release) -m -p esp32/nodemcu -t build`
all build. The first on-device run (v73) died in `buildDuck` with
`TypeError: not extensible or not writable` in `cutsY` — a preloaded,
flash-frozen `Float64Array` in `es6/brickwork.js`. That is fixed (scratch
buffers are now function-local; see `../docs/benchmarks-callback-vs-generator.md`
section 7). After the fix a desktop host build with the same preload completed
the whole script.


## Headless commands (Raspberry Pi, ESP-WROOM-32 on /dev/ttyUSB0)

Environment (as in the Moddable ESP32 setup guide; adjust paths):

```sh
export MODDABLE=~/Projects/moddable
export PATH=$MODDABLE/build/bin/lin/release:$PATH
export IDF_PATH=~/esp32/esp-idf-v6.1          # the ESP-IDF version your SDK expects
source $IDF_PATH/export.sh
export UPLOAD_PORT=/dev/ttyUSB0
cd ~/path/to/Grok/cutter-es6/esp32-bench
```

`-p esp32/nodemcu` is a plain ESP32 (WROOM) devkit target. Recent SDKs require a subplatform
(`-p esp32` alone stops with "esp32 subplatform required"); older SDKs accept `-p esp32`.
If the build complains about the ESP-IDF version, use the one named in
`$MODDABLE/documentation/devices/esp32.md`.

**A. Instrumented release build (recommended for timing, no debugger needed):**

```sh
mcconfig -i -m -p esp32/nodemcu            # build + flash + idf.py monitor (quit: Ctrl-])
```

or flash only, then watch the serial port yourself (115200 baud in non-debug builds), and press
EN/RST on the board to run again:

```sh
mcconfig -i -m -p esp32/nodemcu -t deploy
python3 -m serial.tools.miniterm /dev/ttyUSB0 115200     # or: screen /dev/ttyUSB0 115200
```

An instrumented build also prints its own instrumentation block about once a second between steps.

**B. Debug build with console log (xsbug-log; no GUI):**

```sh
(cd $MODDABLE/tools/xsbug-log && npm install)   # once
mcconfig -dl -m -p esp32/nodemcu
```

`-d` would launch the xsbug GUI, which is not available headless. Debug builds run slower
(debugger hooks), so use A for the timing numbers.

A plain release build (no `-d`, no `-i`) suppresses serial output, so it shows nothing.

## What to compare

- On the device, all four `checksum …` lines must be equal (same text from every path), and the
  formatter fuzz must say `mismatches=0`. Richard's first run (v73b) printed `2f230e05`, 35,331 lines.
- New in v74: compare `gcode cb + char put`, `cb + buffer 512` and `cb + buffer 512, digit loop` with
  `gcode callback + gcodeSink` (35.2 s measured before). Prediction from the desktop xst ratio (~310×):
  about 60 s / 58 s / 73 s, 0 GC. If the device is faster than that, soft-float `toFixed` was the
  expensive part and the emitters win. See `../docs/benchmarks-callback-vs-generator.md` 9.
- Host check of the same script and preload (no device): `cd bench-host && MODDABLE=… sh run.sh`.
- Desktop reference (same `Hasher`; `node ../es6-cb/bench-checksum.js`):
  Node `21b25adc`, 35,329 lines, 1,125,017 B; xst (instrumented, Linux) `2f230e05`, 35,331 lines;
  plain xst `56d204ec`, 35,334 lines. Engines differ only where `ceil(len/seg)` flips on ~10 mm
  ramp pieces (`../docs/benchmarks-callback-vs-generator.md` 5.1), so the device value may match
  none of them; the line count should be within a few lines of 35,330.
- Desktop xst timings for scale (ms per drain): arcs gen 12.4 / cb 4.7; G-code gen 151 / cb 112.

After a successful flash you should see `build … ms, cutterCbState … ms`, then
the four timed drains, then `checksum gen` and `checksum cb` with the same
`fnv1a32`, and finally `esp32-bench: done`. Heap snapshots print as
`slotUsed` / `chunkUsed` / `free`. An instrumented build also emits a raw
`instruments:` line about once a second; those numbers are cumulative and
will keep updating after `done` even though the script itself has finished.
