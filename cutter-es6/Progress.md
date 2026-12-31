# Drawing REPL — progress

Handoff for the `next` chat. Last updated 2026-12-14 (v107e).

**Goal:** arc-only turtle. Primitive is the circular arc. Live geometry is `[[s, Δθ], …]` plus a start pose. The document is a tree of **blocks** (stream operators); flatten only to draw, hit-test, or export. 3D-printing extrusion paths are the goal.

**Source of truth:** `cutter-es6/` in this workspace and `RichardPotthoff/Grok` on `main`. Drawing REPL: `drawing_anyui.html`.

Pages: https://richardpotthoff.github.io/Grok/cutter-es6/drawing_anyui.html

Service worker: bump VERSION in `sw.js` when sources change. Hard-refresh after a deploy.

## Next conversation — ExtrudeBrickwork / cookie cutter

Start here. Combine a brickwork spine with a helical blade to reproduce the original cookie cutter.

**Reference (Python):**
https://github.com/RichardPotthoff/3D_Printing/blob/7f4f22a3acdbe1608a0a072b46d6e73ddfded936/cookiecutter.ipynb

**New block to add:** `ExtrudeBrickwork`
- Prints a brickwork of extrusions in layers, at offsets to an outline path in the XY plane.
- On top of that spine sits a `Helix` as the blade.
- Result is the cookie cutter.

**What already exists and should be reused:**

- `helix(outline, {hl, H, ew_bottom, ew_top})` — helical extrusion. Mid-point + gradient extras (`width`/`dw`, `hl`/`dhl`, `dz`). Bottom bead ramps 0→hl; top holds Z at H and tapers hl→0 over the last loop. `interface()` Δz = H.
- `spokeMesh({ostart, oline, istart, iline, H, hl, n, m, rfo, rfi, sa, wo, wi})` — alternating ATA spokes. Z is turns-based: `z = (parameter / L) * (hl / m)`, so hub and rim rise together. Extra m turns at the top taper hl. `sa` drifts the seam.
- Relative extras: `{ width, dw, hl, dhl, dz }`. `width`/`hl` are mid-arc; `d*` are the total change start→end. `Reverse` flips the sign of the gradients. Walkers interpolate. Absolute `extra.z` still accepted.
- `interface()` returns `[dx, dy, Δθ, Δz]`.
- `composeInto(out, A, B)` writes a pose composition into a caller-supplied array (no allocation).
- Placement: `place(block, [x, y, θ, z])`, `arrange([place, …])`, `plateCenter(block)`. `arrange` inserts a zero-width travel before each part: Z first if going up, XY first if going down. For now used to position parts on the 200 mm plate. Stacking and combining parts later — same mechanism. Collision rule is the Z-then-XY / XY-then-Z split; combining parts will usually have no Z component because they print directly on each other.
- Connectors (`ata`, `line`, `biarc`) accept a 4th z and gradient extras. Spoke Δz/Δwidth/Δhl are distributed across ATA arcs by length so a multi-arc connector does not multiply the step.
- G-code preview: `gcodeToMesh(source)` streams a File/Blob/async iterable (never buffers the whole file). `showGcode` and the 3D panel G-code button. Width inferred from ΔE.
- 3D preview: Phong (default) and flat shaders, 200×200 build plate at z=0 (10 mm grid, thicker origin, transparent from below, ignored by camera fit). Settings dialog. Clear button. Shader and showPlate persist.
- Examples: `Examples/helixDuck`, `Examples/spokeCam`, `Examples/spineBrickwork`, `Examples/spinePrint`, `Examples/duckCookieCutter` (same script as spinePrint). `Block` is on the REPL. The Examples folder is read-only; built-in strings are used directly and are not stored in localStorage.

**Open for the brickwork pass:**

- Layer offsets of the outline (the brickwork courses).
- How the Helix blade attaches to the top of the spine (shared outline, Z handoff via interface Δz).
- Whether `arrange` / `place` is the way to stack spine + blade, or a single block that owns both.
- Collisions when combining: the Z/XY travel split covers the obvious cases; true part-on-part combining will need a closer look.

## Spine printing (v71)

`brickwork.js`: `SpineBrickwork(outline, crossSection, opts)` and `spineWithBlade(outline, crossSection, opts)` (Examples/spinePrint). One closed bead per brick, `x` = offset, bead `z` = layer top, nozzle at that z all the time. Per bead: `hl` ramps 0→full over `rampLen` (10 mm), one full lap, complementary ramp-down over `overlap` (10 mm, the two ramps add up to one bead), zero-flow `wipe` (5 mm), pen-up jog, `next` seam `jog` (25 mm) further along the neutral outline, over all beads and layers. The spine stops at the first single-brick layer; the Helix blade continues at the `next` seam on the neutral axis with that layer's width as `ew_bottom`.

`gcode.js`: E is the integral of `width*hl` per sample (gradients exact). Speed rule `v = min(maxSpeed, nominalSpeed*nominalWidth/width)` (printer: 20 mm/s at 0.75 mm, max 30 mm/s; `nominalSpeed: 0` uses `speed`); `extra.speed` (mm/min) overrides. `tubeMesh` / `gcodeToMesh` start a new strand after a travel and skip the zero-flow wipe.


## Examples folder, trash, and 3D grid (v72)

- `Examples/duckCookieCutter` is the complete duck cookie cutter print (spine + Helix blade). It reuses the `SPINE_PRINT_SCRIPT` text already used by `Examples/spinePrint`.
- Examples is a read-only folder: opening an example uses the JS string constant and is not copied into localStorage. Stored `Examples/...` copies that still match the built-in text are dropped on load; edited copies are moved to `trash/Examples/...`. Edits can be kept with **Save copy** under a user path.
- **Empty trash** in the file toolbar permanently deletes all `trash/...` scripts after a confirmation dialog. If the open script was in the trash, the file list is shown afterwards.
- 3D build-plate grid uses the same opacity from above and below (depth writes off so the see-through plate does not hide the model). Center lines at x=100 and y=100 have 1 mm / 5 mm / 10 mm ruler ticks.

## App Sim / mirror loop never stops silently (v107c, includes v107b; reflash)
- **Symptom (Richard, source ESP32 -> App Sim, buildPlate, board v107):** the app log ended at "ESP32 -> App Sim: started"; the board got 896 lines,
  864 acks, then no network traffic at all (sockets 3 -> 1) and stopped itself with "stuck: no ack for 60 s, 32 lines outstanding". The board was healthy.
- **What the code allows (es6/device-client.js runLoopback, v107):** the loop is an async function whose promise is only observed through
  .then(onEnd). (1) Any exception in it (a reply that is not an object, a throw from the sim) rejected an unobserved promise: no log, no onEnd,
  no more polling. makeDevice.req returned null for a 200 reply whose JSON did not parse, and the loop then died on r.lines (reproduced in
  host/test-loopback.js: "Cannot read properties of null (reading 'lines')"). (2) req() cleared its 8 s timer once the headers had arrived, so a
  body that never finished (iOS Safari) hung the loop forever; fetch ignoring abort did the same. Both end exactly as logged: no requests, the board
  waits for its 32 acks, "stuck" after 60 s. Which of the two happened on the iPad is not proven (nothing was logged); the board shows only that the
  app stopped asking.
- **Checked and ruled out:** the loop is driven by setTimeout, not requestAnimationFrame; the 3D view only reads sim.getState() in followFrame (with no mesh
  it calls view.setSim(null) and shows the label), nothing waits for a mesh, index count or the Print Sim player. No planner / rxLimit deadlock: 32 in flight
  <= rxLimit 64 and the sim frees its 16 slots by time; the host run of Richard's buildPlate (sink app, inflight 32, speed 20) ran 8,500 lines without a stall.
- **Fix:** runLoopback: each POST /gcode/exchange is raced against exchangeTimeoutMs (12 s); a failed / timed-out / unreadable reply is retried with the oks
  kept (onRetry -> log "exchange failed (...), retry n"), after 5 failures onError + end; any exception in the loop ends it through .catch so
  onEnd always runs ("err ESP32 -> App Sim: ..."); watchdog (own timer, stallMs 15 s) logs "ESP32 -> App Sim: no progress for N s (why)" with the
  reason (waiting for the board's reply / simulated printer takes no lines + buffer / page hidden / no exchange finished). makeDevice.req: the
  timeout covers the body, and a 200 JSON reply that does not parse throws "unreadable reply". Drawing app: onRetry / onStall write to the log.
- Tests: node host/test-loopback.js (44; new: null reply, exception in the loop, hung request + watchdog, healthy run without a stall report, stalled body,
  non-JSON reply). sw.js cache cutter-offline-v107c-20261214. Reflash (~/bin/flash-cutter.sh): the app is served from the board.
- If it happens again the log now says why. A "waiting N s for the board's reply" means Safari / Wi-Fi; "page hidden" means iPadOS paused the page
  (screen lock, tab switch): keep the screen on, or use sink uart.

## Mirror memory fix (v107b, on top of v107; reflash)
- **Symptom (Richard, buildPlate, ESP32 -> UART + Mirror to 3D):** the console showed "XS abort: memory full" ~10 s into the print (UART 1,197 lines,
  mirror 366), then SW_CPU_RESET; the Wi-Fi was already dead before that. Instruments: system bytes free 46,792 before the stream, ~20,000 at its
  start, 10,812 -> 1,628 once the XS heaps grew (slot available 130,928 -> 139,088 = +512 slots, chunk 40,960 -> 45,056 = +4,096 B); network bytes
  went to 0; slot used 115-135 K of 131 K and chunk used 33-42 K of 41-45 K the whole time. The same job with sink uart runs to the end.
- **Cause:** with ~12 KB of slack in each XS heap and ~20 KB of system heap left after the generator job is compiled, every
  POST /gcode/exchange has to fit its garbage there. v107 made it large: popLines built each line with s += String.fromCharCode(b), ~25
  temporary strings (slot + chunk) per line, ~750 per 30-line reply (the app polls ~4 / s with ~30 lines each: network read 1.8-3.2 KB/s, written
  5-10 KB/s), plus stream.stats() (26 fields, 3 strings) per poll. That garbage forced GCs and the heap growth steps (malloc of 8 KB / 4 KB from
  the system heap that lwIP and Wi-Fi also use) until malloc failed. The duck (cutter-cb, no generator) leaves much more room, which is why it was fine.
- **Fix:** es6-cb/app-sink.js popLines makes ONE string per line (String.fromCharCode.apply on a 160-byte scratch view; plain loop fallback;
  longer lines are joined from pieces). exchange() reads the stream's counters through three new getters in es6-cb/uart-stream.js
  (linesSent, bytes, acks) instead of stats(); stats() (fnv) is built only once the stream is over. The JSON reply is unchanged for the app.
  Per 30-line reply: ~750 temporary strings -> 30; no 26-field object per poll. Not changed: queue size (2 KB), maxLines (64), poll interval, heap
  creation settings (slot incremental 512, chunk incremental 4096 only set the growth steps; a cap would just abort earlier).
- **Not measured on the board** (no XS here). Watch in the console instruments during a mirrored buildPlate: "System bytes free" (column 12) should
  stay above ~10,000 for the whole print (v107: 20,000 -> 1,600 in 5 s), slot / chunk available should stop growing (130,928 / 40,960, then flat),
  and network bytes read / written must not drop to 0. If it still falls, the `next` step is a governor (stop mirroring when system free < 8 KB).
- Tests: node host/test-loopback.js (37; new: one fromCharCode per line, long / CR / blank lines across a ring wrap, no stats() while running).
  All other host tests unchanged. No app file changed, so sw.js stays cutter-offline-v107-20261213. Reflash (~/bin/flash-cutter.sh).

## placeat (walk-time travel), G-code file output (v107)
- **placeat([x, y, θ, z?], block)** (es6/blocks.js PlaceAt, re-exported by place.js, on the REPL) replaces v106's goto, which is
  **removed** (it looked like a turtle move; no fallback). Inside a seq it means: travel (pen up, same Z up / turn / line / turn / Z down
  style as before) from where the head IS to pose ∘ block.start, then print the block. The pose is in the enclosing seq's own frame
  (it starts at [0, 0, 0]); z = absolute travel height (omitted: keep).
- **How the pose is known:** a seq with placeat children (Seq._walkPlaced) tracks the head's actual pose [x, y, θ, z] in its own frame,
  integrated (trackRow) from every row its children really yield (z = extra.z, else z + extra.dz, as gcode.js). The travel is computed
  when the walk reaches the placeat, so a block that ends elsewhere than its interface() (an early break, a custom Block with no
  interface, like the hotend primer) is handled. v106 predicted the end with interface() / endPose(): after the primer in
  buildPlate the duck's travel landed 4 mm off (buildPlate checksum 8ee839ad → 36f6c166, 1,762,167 → 1,759,556 B). The duck, star and
  primer jobs are bit-identical to v106 (duck **667f07fc**, 35,247 lines, 1,135,887 B).
- interface() / length() / area() / bound() still need sizes up front: they use a planning pass (Seq._planKids) with the PREDICTED
  travels, which is wrong exactly when a block's end is not what its interface() says (documented limit; the printed rows are right).
- Limits: under reverse() the head position is unknown (rows play last to first), so placeat only reorders (no travel); under
  scale / mirror the target is scaled / mirrored with the rows; offset is ignored for the travel; a placeat-seq nested in another
  starts from z = the enclosing seq's z at that point (else 0). Tracking stops after a seq's last placeat (the duck job tracks nothing).
- place(block, pose) = placeat(pose, block); arrange([...]) = seq of placeats (thin wrappers, kept). Examples switched to placeat.
- es6-cb/cutter-cb.js + cutter-cursor.js: ops "enter" / "placeat" (a seq's last placeat ends its tracking); the travel rows are computed when the op is
  reached from the tracker (placeOp), rows are integrated only while a later placeat needs them. Same arithmetic as the generator walk
  (test-place.js: cutter-cb == generator, fnv, for all four examples).
- **G-code file output:** pi/printer_sim.mjs --out FILE writes every accepted line as plain G-code (N / checksum stripped; blank,
  comment-only (unless --comments), M105 / M110 / M114 / M115 / M155 and rejected lines left out), closed on DONE / idle / Ctrl-C, prints path
  and line count. pi/printer_sim.py: --out ... --clean (--comments). Pi: node ~/Grok/cutter-es6/esp32-stream/pi/printer_sim.mjs --port /dev/gcode-uart --baud 115200 --out ~/job.gcode
- sw.js cache cutter-offline-v107-20261213. Tests: node esp32-stream/host/test-place.js (71 checks, incl. a block that stops early
  and a Helix cut off at z = 2), node esp32-stream/pi/printer_sim.mjs --selftest (13), node es6-cb/test-helix.js (findHelix now walks seq items).

## seq + goto placement, block.start, cookie area, build plate (v106; goto was replaced by placeat in v107)
- **goto([x, y, θ, z?])** (es6/blocks.js, re-exported by place.js, on the REPL): inside seq(...) a pen-up travel to that pose in
  the seq's **own local frame** (the seq starts at [0, 0, 0, 0]), aimed at target ∘ next.start. z (optional) = absolute travel height
  (higher: Z up first; lower: Z down last; omitted: keep z). The seq resolves its gotos once into zero-width Arc travels (Seq._kids), so
  every row stays relative and the whole seq is rigid: seq(goto(P), seq(goto([0,0,0]), primer, goto([0,0,0]), cutter)) moves as one part.
  A seq without goto keeps the old fast path.
- **block.start = [x, y, θ, z?]** (else startPose(), else 0): where a part's path starts relative to its origin (cookie centroid,
  spiral centre). place(b, pose) = seq(goto(pose), b); arrange([...]) is a thin wrapper building the same seq (v105's
  Arrange.computeInterface composed travels in the wrong frame; the Place / Arrange classes are gone).
- **Cookie area:** centroid(b) → {area mm², cx, cy} (exact arcs, TurtlePathLengthArea), scaleToArea(b, mm2), centerOn(part, outline).
  load("brickwork"): cookieCutter(outline, {area = 2000 mm², hs, H, hl, …}) (spine + blade, start = centroid) and spineCross().
- **Examples:** spinePrint / duckCookieCutter return {DuckCutter, duckOutline, block, print3D, …}; the duck centroid is now at
  (100, 100) (was: bound centre) → duck checksum **667f07fc** (35,247 lines, 1,135,887 B; was 5caddcf2). New Examples/hotendPrimer
  (Richard's spiral, start = centre, z 0.2 on its rows), Examples/starCutter (one 3-segment ata ray, mirrored + repeated n, all
  parameters + area), Examples/buildPlate (primer inside a 2500 mm² duck as a rigid sub-assembly at (52, 100) + a 2500 mm² star at
  (150, 100, 90°)). The Python 3-segment example was not found in this repo (only star6 / spokeCam); StarCutter is the parametric version.
- es6-cb/cutter-cb.js streams seq + goto jobs (travel rows stored); duck and star stay on the ESP32 cutter-cb fast path (bit-identical to
  block.arcs()); buildPlate (custom primer block) uses the generator path. printInfo walks seqs.
- Hot filament preset Δz 0.4 → 0.1. sw.js cache cutter-offline-v106-20261213. Test: node esp32-stream/host/test-place.js (63 checks).

## print3D, Printable scripts, Editor Send / Download / Simulate, preheated sim (v105)
- **`print` → `print3D`** (no backwards compatibility): a script returns `{print3D: (p) => block, render3D, render2D, info, printer}`.
  Renamed in `es6/drawing-repl.js` (isScriptResult, `isPrintable`, Examples/spinePrint + duckCookieCutter), `esp32-stream/job-runner.js`
  (`via: "print3D"`), host tests. Reflash the board (`~/bin/flash-cutter.sh`) so its job runner accepts `print3D`.
- **Printable registry:** every Run of a script records whether its result has `print3D` (`localStorage cutter.printableScripts`;
  built-in printable examples are seeded, paths that no longer exist are dropped on load). The "Save G-code?" question after Run is gone.
- **Editor bar:** Done and Output on/off removed (Output hid the script's drawing in the 2D Preview). For a printable script three icon
  buttons: Send job (ESP32), Download G-code, Simulate G-code (script → G-code → `gcodeToMesh` → 3D view → Print Sim plays it at once).
- **Printer panel:** printable-script picker beside ▶ Run / Send job (default: the Editor's script / the 3D view). A picked script open in
  the Editor uses the live text, else its stored / built-in / device copy. App Sim + a picked script = Simulate G-code of that script.
- **printer-sim.js `preheatFirst`:** the first non-zero M104/M109 and M140/M190 start at their setpoint; later changes, cooldown and
  dashboard Set ramp at the real rates; same for line arrays and streamed loopback batches. Also `preheat(n, b)`, `preheatFromLines()`.
  3D Print Sim toggle `🔥 Preheated` (default) / `🌡 Cold start`; the ESP32 loopback / mirror sim uses preheatFirst too.
- **Fixes from the v104 board test:** `runLoopback` keeps the ok replies until `/gcode/exchange` succeeds (a failed request lost 32 acks →
  board "stuck: no ack for 60 s"). A 3D view re-render (layout change) hands the Print Sim over to the new view: player, Play state,
  drawn progress, nozzle and a followed loopback sim survive.
- `window.drawingRepl.preview3d` (tests / console). sw.js cache `cutter-offline-v105-20261212`.

## Printer dashboard, ESP32 loopback / mirror, anyui rail fix (v104)
- **Rail / panel styles on the ESP32 /app/ bundle:** the bundle's minifier squeezed the space out of `/^(Hide|Show) (left|right)$/`
  in `decorateLayout()`, so the v102 classes were never added there (now `\s`). `anyui/button.js` now replaces only its own
  `anyui-btn*` classes, so `rail-btn` / `rail-active` / ... survive `apply()`. Reflash the board (`~/bin/flash-cutter.sh`) to get it on 10.0.0.39.
- **iPad .gcode picker:** the 3D G-code upload has no `accept` filter (iPadOS greyed out .gcode).
- **sw.js:** `skipWaiting()` in install (one reload updates the PWA), cache `cutter-offline-v104-20261212`.
- **printer-sim.js:** `simTime` runs only while the printer works (planner, waiting line, M109/M190/M400/G28); heaters still ramp
  when idle. `M106 S`/`M107` → `state.fan` / `state.fanPct`. `setTarget()` / `setFan()` for the dashboard (no ok, not hashed).
- **3D Print Sim:** `🔥 Fast heat` toggle (default on: Play starts at once; tap for real heat-up), fan % in the readout,
  `view.printSim` API (play / pause / sim / follow a live PrinterSim).
- **Printer panel:** Source = App Sim (offline) / ESP32 → UART (+ Mirror to 3D = sink both) / ESP32 → App Sim (sink app, loopback);
  ▶ Run / ▶ Send job, ■, speed; T / B / Fan readout with Set (M104 / M140 / M106 into the active PrinterSim).
- **ESP32:** job `sink: "uart" | "app" | "both"` (POST /job, GET /run &sink=, /start &sink=), POST /gcode/exchange, `es6-cb/app-sink.js`
  (2 KB line queue only while sink ≠ uart). Loopback default inflight 32.
- Tests: `host/test-printer-sim.js` (25), `host/test-loopback.js` (28, Node), `host/test-loopback-http.mjs` (real host build:
  loopback 35,247 lines fnv 5caddcf2 board = app, mirror, /run), printer_sim.mjs --selftest.

## Printer digital twin + 3D Print Sim (v103)

- **es6/printer-sim.js** (new, pure ES6, same file in browser and Node): `PrinterSim` is a Marlin-like receiver. Same protocol as `pi/printer_sim.py`: every line (also empty / comment) gets `ok`, FNV-1a 32 + byte count over all received bytes (`getState().fnv1a32`), "ok" held back while the planner (`bufferSize`, default 16) is full or during M109 / M190 / M400 / G28. Parses `N<n>` and `*<xor>` (Marlin `Error:…` / `Resend:` / `ok`), G0/G1 (X Y Z E F), G28, G90/G91 (XYZ), M82/M83 (E), G92, M104/M109/M140/M190, M105 (`ok T:21.9 /0.0 B:22.0 /0.0`), M106/M107, M110, M400; other commands just `ok`. Move time = 3D length / F (clamped 0.5–300 mm/s, no acceleration). Heaters from 22 °C: nozzle +3 / −1.5 °C/s, bed +1 / −0.5 °C/s, `instantTemp` for fast runs. API: `feedLine(line)` (false = receive queue of `rxLimit` lines full), `step(dtSim)`, `runUntilIdle()`, `getState()` (interpolated `pos {x,y,z,e}`, temps, `bufferUsed/Size`, `linesReceived/Completed`, `moveIndex`, `extrudedMm`, `simTime`, `blocked`), `reset()`, `onReply(text)`. `GcodePlayer(lines)`: host side with 4 lines in flight, `update(dt)`, `seekToMove(i)` / `seekFraction(f)` (replays from the start with instant temperatures, ~8 ms for 6000 moves).
- **es6/gcode.js**: `tubeMesh` and `gcodeToMesh` results get `moveEndIdx` (Uint32Array: index count after the k-th G0/G1; every prefix of `indices` is a partial print), `moveOffset` (G0/G1 lines of the start text) and a non-enumerable `getLines()` (G-code lines, generated only when called; absent for a one-shot async iterable). G-code output and mesh vertices / indices unchanged (sha256 of gcodeLines, tubeMesh, gcodeToMesh before / after identical).
- **es6/preview3d.js**: `PathView.setSim({count, nozzle})` draws only the first `count` indices (works in the one-pass and the two-pass translucent Z clip) and a brass nozzle cone (`nozzleVerts`). **▶ Print Sim** button (bottom left of the 3D view) opens a bar: close, play / pause, back to start, speed 1× / 5× / 20× / 100×, timeline 0–100 % of the moves, readout `T: 200/200° B: 60/60° buf 12/16 line n/N m:ss` (+ `wait M109` …). G-code is generated on the first Play / scrub. Closed, or stopped at 100 %: the view is the v102 full mesh without nozzle.
- **esp32-stream/pi/printer_sim.mjs** (new): Node wrapper (no npm packages: `stty` + the tty as a file) around the same module, `--port --baud --buffer --speed --instant-temp --quiet --stats --idle --lines --expect --stdio --selftest`. `--speed` is a time factor here (printer_sim.py: fixed mm/s; now the F word is used).
- **Fixes**: `drawing_anyui.css` had the v102 block three times (two copies from applying the patch on top of itself): one kept. `sw.js`: `.css` is network-first; `es6/printer-sim.js` precached; cache `cutter-offline-v103-20261212`.
- Tested on the box (Node 24): 88 checks (backpressure, ok pacing, temps, M400, G28, modes, G92, N / checksum, fnv, scrub = play, nozzle = last mesh ring, ring table), `printer_sim.mjs --selftest`, `--stdio`, serial through a pty with a host that keeps 4 lines in flight; headless Chrome: Print Sim opens, plays, scrubs, closes, no GL errors, also with Z clip on. Not tested: a real Pi / FTDI port, iPad Safari.
- Next: ESP32 `sink: "app" | "both"` with `POST /gcode/exchange` feeding `PrinterSim.feedLine`.

## Z clip RGBA + Δz with presets; rail and stacked-view polish (v102)

- **Z clip settings** (3D settings dialog): the v100 mode dropdown is replaced by a **Z clip** checkbox, **Top color / alpha** and **Bottom color / alpha** (color input + alpha slider 0–1 step 0.05 with readout), **Δz (mm)** (default 0.2, `step=any` so 0.2 and 0.4 are valid), and one-tap presets **See through** (black, alpha 0 / 0), **Solid** (#e07a38, alpha 1 / 1), **Depth** (#ffb857 → #3d1c0d, Δz 0.2), **Hot filament** (#ff3b1f alpha 1 → #ff3b1f alpha 0, Δz 0.4). A preset fills the inputs and turns Z clip on; OK applies.
- **Rendering** (es6/preview3d.js): both shaders take `u_clipOn, u_clipZ, u_clipDz, u_clipTop, u_clipBot`. Fragments above clipZ are discarded; back (inside) faces get `mix(top, bottom, clamp((clipZ - z)/Δz))`, discarded when its alpha < 0.005. Draw: both alphas ~0 → back faces culled, one draw; both ~1 → one opaque draw; otherwise two passes (opaque front faces, then blended back faces with depth writes off), then state restored before the build plate. The vertical slider shows while Z clip is on.
- **Session**: `clipOn, clipTop, clipBot, clipDz` saved. v100/v101 sessions with `clipMode` are migrated by `clipSettings()` in es6/drawing-repl.js (seethrough / solid / depth → matching RGBA, clipLayerH → Δz).
- **Rails**: visible buttons are filled dark green with white icons; off buttons are dimmed (opacity 0.38); views remembered on a hidden side get a dashed outline. When one side is closed, the open rail gets `rail-fullscreen` (tinted column, accent stripe) and its toggle is filled, with tooltip "Full screen: click to restore the other side".
- **Stacked views**: each panel has a tinted header strip with a hairline; a panel stacked below another has a 2 px top divider. Stacked panels share the pane height evenly (`flex: 1 1 0`); Files + Editor on the left measured 389 / 391 px of 779, editor textarea 346 px. Printer when stacked takes its content height, max 45 %.
- Headless Chrome: shaders compile/link, presets, persistence across reload, v101 depth migration, two-pass Hot filament in Phong and Flat, no-collapse rails, 0 app console errors.
- Code: es6/preview3d.js, es6/drawing-ui-cls.js, es6/drawing-repl.js, drawing_anyui_main.js, drawing_anyui.css. SW `cutter-offline-v102-20261212`. App only; firmware unchanged.
- Later: live print progress simulation.

## Side rails with all views, separate Files / Editor; Z clip z-fighting fix (v101)

- **Z clip cut face** (Richard: Solid / Depth shaded cut showed ~50 % inside and 50 % outside in a spotty pattern; See through was fine): z-fighting. `ringAt` (gcode.js) put layer N's inside bottom at `z - hl`, exactly layer N-1's outside top. Now the bottom is lifted by `min(0.002, 0.05·hl)` mm (0 for zero-flow samples), so layer bottoms sit 0.002 mm above the top of the layer below (box G-code mesh z levels: 0.002, 0.2, 0.202, 0.4, … instead of 0, 0.2, 0.4, …). `ringAt` is only used by `tubeMesh` / `gcodeToMesh`; G-code output is unchanged. The corner slivers noted in v100 are separate and unchanged.
- **Side rails** (drawing_anyui_main.js): both rails have all seven views — Files, Editor, Preview, 3D, Objects, Log, Printer — plus the hide/show button. Each side is multi-select; a view is a single widget, so turning it on on one rail moves it off the other. Views stack in the fixed order above. New Editor rail icon (page with two lines) in es6/rail-icons.js.
- **Files and Editor are separate views.** Opening a script / example / device script shows the Editor: where it already is (opening that side if hidden), otherwise on the right when Files is on the left, on the left when Files is on the right, else on the left. **Done** closes the Editor view (Files stays where it is; if the Editor was alone on its side, Files takes its place).
- **Hide / show**: the left toggle shows `<` while open and `>` while closed; the right toggle `>` while open and `<` while closed (aria-labels Hide/Show left/right). Re-opening restores that side's views (an empty side gets Files on the left / Preview on the right, or another view if that one is on the other side). Clicking a view on a closed rail opens that side with the view. Turning off the last view of a side closes that side.
- **No total collapse**: hiding a side while the other is closed closes it and opens the other with its remembered views.
- **Button state**: primary = visible; outlined, slightly faded (`remembered`, drawing_anyui.css) = selected on a hidden side; plain = off.
- **Session**: `layout: {leftViews, rightViews, leftOpen, rightOpen}` saved with the session (drawing-repl.js). Old sessions without it start from Files left (open), right closed; boot then opens the Editor on the right. A saved layout is restored as it was on reload.
- Headless Chrome: both rails show 7 views + toggle; toggles flip and restore; hiding the right while the left was closed re-opened the left; Files + Editor side by side; moving views across rails; Done; reload restored the layout; 0 console errors.
- Code: drawing_anyui_main.js, es6/drawing-repl.js, es6/rail-icons.js, drawing_anyui.css, es6/gcode.js. SW `cutter-offline-v101-20261211`.
- Later: live print progress simulation.

## 3D preview Z clip and inside-cut modes (v100)

- **v99 verified on the board** (Richard, 2026-12-11): duck `5caddcf2`, 35,247 lines, 1,122,556 bytes, 260.3 s, same as Node / xst / host. Lowest free memory during the paced print 37,520 (v98 36,784); duck compile peakExtra 52,580 (same as v98). Loading the app and running `Device/jobscript` in the app worked (3D duck, 2D outline / spine / blade).
- **Z clip** (3D settings → **Z clip**: Off / See through / Solid / Depth shaded, and **Layer height (mm)**, default 0.2, used by Depth shaded). When a mode other than Off is chosen, a vertical slider appears on the right edge of the 3D preview with a `z` readout in mm; it runs from 0 (bottom) to the top of the mesh (top) and starts at the top. Dragging it moves a clip plane parallel to the build plate: fragments with `z > clipZ` are discarded in the phong and flat fragment shaders (highp), mesh stays in GPU memory. The build plate is not clipped.
- **Inside of the cut**: See through drops the inside faces, so one looks into the cut (voids, tops of lower beads). Solid paints them amber `vec3(0.88, 0.48, 0.22)`. Depth shaded fades them from bright `vec3(1.0, 0.72, 0.34)` at the clip plane to dark `vec3(0.24, 0.11, 0.05)` one layer height below.
- **Inside = back-facing**: a fragment is inside when `!gl_FrontFacing` (phong and flat). `tubeMesh` (gcode.js `loft`) winds its faces CCW outward; the earlier impression of inward / mixed winding came from `faceNormal(a, b, c)` = (b − a) × (c − a), which points opposite to the triangle order (i0, i2, i1). Only the small first triangle of each top quad, where the ring turns at a corner, is wound the other way, so tiny slivers at corners can show the inside color.
- **Fix after the iPad test** (inside color visible on outside side walls, especially from −x, −y): the first v100 used `dot(normal, eye − pos) < 0` with averaged corner normals, which flips on grazing outside walls; and `u_viewPos` had sin(az) / cos(az) swapped versus `M4.camPos`. Now `!gl_FrontFacing`, and `u_viewPos` matches `M4.camPos` (x: cos(az), y: sin(az)). Headless Chrome, uncut solid, az −135°: 10,923 front-facing (green) pixels vs 242 back-facing (magenta), the latter at corner slivers / strand ends.
- The slider is a custom pointer-driven track (not a native range input), so touch works the same on iPad Safari; its pointer / touch events are stopped so dragging it does not orbit the camera.
- `clipMode` and `clipLayerH` are saved in the session with `shader` and `showPlate` (drawing-repl.js loadSession / saveSession list the keys explicitly). `clipZ` is not saved.
- Code: es6/preview3d.js (shaders, `PathView.setClip`, slider), es6/drawing-ui-cls.js (`Preview3dWidget` clipMode / clipZ / clipLayerH, setters), drawing_anyui_main.js (settings form, session). SW `cutter-offline-v100-20261211`.
- Later (not started): live print progress simulation (draw the mesh up to the printed line, nozzle marker).

## One checksum on every platform, ataBest with signed radius lists (v99)

- **Cause of the v98 mismatch** (Node `3c848596`, xst/board `f44ff1ec`, host `7521b5ec`): not the ata sign choice. The spine's bead pieces are cut at the ramp marks, so many of its arcs are 10 mm (ramp / overlap) or 5 mm (wipe) long up to float noise (e.g. 10, 10.000000000000028, 9.999999999999972); the three engines' libm differ in the last digits of the outline, and `arcSamples` takes `ceil(len / seg)` of them: 5 → 6 samples, 10 → 11. 24 of the 2454 rows differ in sample count between Node and xst (+4 lines), the host has its own other rounding. The ata/biarc calls of the duck each have exactly one valid solution (rejected alternatives have errors 1.65–7.6, or t < 0), so no near-tie; ataBest is not on the print path at all. Fix: `ceil(len / seg - 1e-9)` in gcode.js, gcode-sink.js, gcode-bytes.js (docs 5.1's proposed fix). Duck is now `5caddcf2` (35,247 lines, 1,122,556 bytes) on Node, xst and the host build; spokeCam `4cc997d2` and helixDuck `f39de378` unchanged.
- **ataBest(from, to, r0, rt, r1)**: each of r0 / rt / r1 is a number (radius in both directions, as before), `0`, `±Infinity`, or a list of SIGNED radii (+ left, − right; a single element fixes the direction): only the listed combinations are tried, so 8 become 4, 2 or 1. The old `ataBest(from, to, [r0, rt, r1])` still works (every old non-null result is unchanged). Ties within 1e-9 of total |Δθ| go to the earlier combination. `ataSigned` now also solves arc–line–arc (rt = Infinity, a straight middle) and straight–fillet–arc / arc–fillet–line (signed rt) directly.
- The print path's ata calls have fixed directions already, so it keeps the REPL `ata`.

## Nothing computed before printing: script result, spine + blade as parts, direct ata (v98)

- **Script interface.** A script may `return {print, render3D, render2D, info, printer?, name?}` (it runs via `new Function`, so no `export`). `print(p)` returns the block to print (not G-code); `render3D(p)` = show3D; `render2D()` = the bead/brick preview; `info(p)` = `{volume, minutes}`. Nothing is computed until a consumer calls one: the board's job runner calls only `print(printer(result.printer))`; the app calls render2D, render3D, info and then offers the G-code file of `print`. Old scripts (show3D / stream / downloadGcode) work as before (same G-code, e.g. spokeCam, helixDuck).
- **Part interface** (es6/place.js `stack`): a part has `arcs()` (rows from its frame origin), `startPose()`, `endPose(z)`, `zRange()`; `stack(a, b, …)` prints parts in one frame, one after the other, with a pen-up move-to between them (Z up, turn, line, turn, Z down), and a move of zero length, no turn (mod 2π) and no Z change emits nothing. Poses come from the parts directly (spine: the outline end at z1; helix: the outline end at z + H), so `cutterCbState` and `Arrange` no longer walk the spine rows.
- **Spine** (`spine(outline, cross, opts)` = SpineBrickwork): layers up to `z1` = hs (no counting pass, no stopAtSingle, no blade inside); running seam, `+ overlap + wipe + transition` (default 5 mm) per bead; after the last bead it steps in to offset 0 at z = hs and follows the neutral outline (zero flow) back to the outline start. **Blade** (`blade(outline, {H, ew_bottom = 1.0, ew_top = 0.5, hl})`): a Helix on the outline, from the outline start, its own widths (not clamped to wmax). `spineWithBlade` = `stack(spine, blade)` with `.spine` / `.helix` (jog / stopAtSingle ignored).
- **ata**: the REPL's `ata` is `es6/ata.js` `ata` (same arguments): `oo` is a true straight side; line–fillet–arc and arc–fillet–line with a finite rt are solved directly (no 1e6 radius, no rt scan). rt ±0 / omitted and all-finite cases are connector.js `ata` unchanged (spokeCam G-code unchanged). connector.js `ataCurve` runs the rt range scan only for rt ±0 or an rt that does not solve. `ataSigned` circle–line: the middle hinge turn fixed.
- Duck example: 84 beads, 25 layers (as v97), filament 1885 mm (v97 1885), 26.6 min (v97 26.5); printInfo 4546 mm³, ~25.3 min. G-code changes: Node `3c848596`, xst `f44ff1ec`, host firmware `7521b5ec` (35,266 lines). Generator = callback = cursor rows (bench-compare, Node and xst).
- Time (xst, desktop): script run 35 → 2 ms, cutterCbState 14–31 → 1–2 ms; host firmware "compiled in" 92 → 4 ms. Host, forced GC (slots): after compile 3,173 → 3,151 live, held 7,161 → 5,628; stream peak 7,151 → 6,138. SW `cutter-offline-v98-20261210`.

## Spine streamed brick by brick, block trees released (v97)

- `SpineBrickwork` (es6/brickwork.js) keeps no bead list: `table()` (outline S/T/C as Float64Array), `layout()` (one counting pass over the brick generator: stop layer, bead count, blade, blade seam, zEnd), `bricks()` (a fresh brick stream for every drain; the cross-section is captured once by the new `flatArrange()`, a Float64Array of walkArrange rows). `arcs()` streams the bricks a second time; seam = seam0 + k·jog. `plan()` / `beads()` still work but build the list on demand (not cached).
- es6-cb `cutterCbState` / `spineArcsCb` / `cutterCursor`: the same brick stream instead of `plan().beads`. `esp32-stream/job-cursor.js`: after setup the spine's `outline` / `cross` and the helix `outline` are released.
- Travel and ramp/overlap/wipe arithmetic unchanged (an ata connector / Slice would change the G-code). G-code byte-identical: xst duck `2097e510`, host firmware `9bf68209`, Node `6b7c6f19`; generator = callback = cursor rows (bench-compare).
- Host, forced GC: live slots after compile 5,710 → 3,173 (−40 KB on the ESP32), at stream start 7,653 → 5,240 (−39 KB), end of the example script 7,160 → 6,432 (−12 KB). SW `cutter-offline-v97-20261209`.

## /run for saved scripts, 503 while restarting, short stream-end log (v96)

- `GET /run?name=<saved script>[&temp=&bed=&filament=&nozzle=&mode=&baud=&inflight=&start=0]`: the saved `/scripts/<name>.js` as the main job (same path as POST /job). 409 busy, 404 missing, 403 for a foreign Origin.
- While a restart is pending (restart armed, or a saved pending job not compiled yet after boot): `/job` and `/run` → 503 `error.phase: "restarting"`; the saved job is kept.
- Stream end: short console line instead of the full `/status` JSON; no rx dump there (v95 hardware: minFree 60 B).
- `pi/job-smoke.sh`: error jobs through `job()`; `/run` step. SW `cutter-offline-v96-20261209`.

## Restart after a print, same-origin CORS, no G-code upload (v95)

- Board: when a job's stream ends (done / stopped) the board saves the last job / stream result to `last-result.json`, disconnects Wi-Fi and restarts (fresh heap, ~90 KB). A new `POST /job` while a previous job is still loaded (compile-only job) takes the 202 restart-and-compile path. `/status` after the restart shows the restored last result. The built-in duck's `/start` does not restart.
- CORS: an Origin whose host equals the request's `Host` header or the board's IP is allowed (the app served from `http://10.0.0.39/app/`).
- Removed the v94 G-code-to-flash upload (`/gcode`, `file-ring.js`, app **Send G-code**, client methods). `partitions.csv` unchanged from v94.
- SW `cutter-offline-v95-20261209`.

## Compile fits the ESP32; Send G-code (v94)

- Root cause of "invalid script" on the board: the XS parser arena (spine example 61,440 B for 2,968 chars; the byte code `malloc` happens while the arena is alive) against 62.8 KB free; XS heaps never shrink and the boot built a duck (+33 KB). Details and numbers: `esp32-stream/README.md` "v94".
- Board: `bootTests` off, `nativeStack` 16 KB, memory pre-check (503 `phase: memory` with numbers; "invalid script" is mapped to it), restart-to-fresh-heap (202 + `pending-job.json`), `PUT/POST/GET/DELETE /gcode/<name>.gcode` (G-code in LittleFS, streamed by `file-ring.js`, progress in `/status`), `partitions.csv` app 2.25 MB / storage 1.69 MB (re-formats storage).
- App: **Send G-code** (runs the script, uploads the G-code, streams from flash), `stream()` in the app, a memory error suggests it, a 202 is followed to the result; heap row shows XS heaps and stack.
- Tests: `test-job.js` 11, `test-file-ring.js` 5, `test-device-client.js` 8, `test-gcode-http.sh`, `test-job-http.sh`, `test-app-browser.sh` (Send G-code), v93 tests unchanged.
- SW `cutter-offline-v94-20261208`.

## Device folder, Send job, Printer panel in the app (v93)

- `es6/device-client.js` (no DOM): board address (`/app/` origin, or set in the panel; localStorage `cutter.device`), `/scripts` + `/job` + `/status` client with unreachable / timeout / HTTP / mixed-content errors, browser syntax pre-check (line on Safari / Firefox), status rows, Device folder nodes.
- App: read-only **Device/** folder (open a device copy like an example; Save copy, To device, Delete), **To device** and **Send job** (printer settings form, kept in localStorage) in the editor bar, **Printer** panel on the right rail (polls `/status` 1 s printing / 3 s idle / 5 s unreachable, only while visible; Stop). `load()` in the app falls back to the device's copy (same longest-prefix rule as the board).
- Board: optional `expect.lines` (progress %); a compile first releases the finished stream and closes the UART port (host: 2nd job peak +162 KB → +78 KB).
- Tests: `node esp32-stream/host/test-device-client.js`; `sh esp32-stream/host/test-app-browser.sh` (headless Chrome, same-origin `/app/` and cross-origin `localhost:8000` → host build; job printed, checksum 9bf68209 in the panel; no `sw.js` request).
- SW `cutter-offline-v93-20261207` (precaches `es6/device-client.js`).

## Print jobs from script text; scripts in flash (v92)

- `POST /job` (JSON: `script` + optional `printer` settings, `start`, `mode`, `baud`, `inflight`) compiles the script **on the ESP32** with `new Function` through the app's own `DrawingRepl` (device subclass `esp32-stream/job-runner.js`) and streams the picked block over the existing UART path (`cutter-cb` cursor when possible, else `block.arcs()`; `es6-cb/gcode-ring.js` gained an `opts.next` row source). Refused (409) while a stream runs or another job compiles. Errors come back as `{phase: syntax|runtime|library|result|request, message, line?}` and stay in `/status` `job.last`.
- Flash script store: `GET /scripts`, `GET/PUT/DELETE /scripts/<name>.js` on LittleFS in a new 384 KB `storage` partition (`esp32-stream/partitions.csv`; app partition 3,648 KB). Uploads stream to `<file>.tmp` and are renamed when complete; writes are refused while streaming. A job's `load("lib/x")` runs the saved `lib` script (longest prefix) once, quietly.
- CORS for an offline copy on `http://localhost:*` / `127.0.0.1` (+ `corsOrigins` config), OPTIONS preflight incl. private-network; other origins 403. `POST /job` requires `application/json`.
- Feasibility numbers: parser **+88.6 KB** flash (probe); v92 firmware 1,919,728 B, 49% of the app partition free. Host compile peak +78–99 KB (64-bit malloc counts; device ≈ half, to be measured: each job reply has `mem.before/after/peakExtra` from IDF `heap_caps`, `esp32-stream/memdiag*.{js,c}`). `jobMinFree` (32 KB) guards against an out-of-memory reboot. XS non-debug builds have no line numbers (syntax message only).
- Tests: `node esp32-stream/host/test-job.js` (store, runner: the spine example → duck 6b7c6f19, library imports, errors; CORS; body route), `sh esp32-stream/host/test-job-http.sh` (real host HTTP server: store + jobs + CORS + a paced stream of a library-based job, 9bf68209). Pi: `sh esp32-stream/pi/job-smoke.sh 10.0.0.39 [--print]`.
- The single-file bundle no longer registers a service worker (only `drawing_anyui.html`, which loads `drawing_anyui_main.js` by URL, does): no more `/sw.js` 404 under Pythonista's `http.server`. SW `cutter-offline-v92-20261207`.
- App side (Device folder, To device / Send job, Printer panel): v93.

## The Drawing app served from the ESP32 (v91)

- `esp32-stream` serves the single-file IIFE page from flash at `http://<board>/app/` (gzip; 243 KB raw / 71 KB gzip), `/app/download` = raw copy with `content-disposition: attachment; filename="cutter-drawing.html"`. Built before mcconfig by `python3 esp32-stream/tools/build-app.py` (git-ignored `esp32-stream/appdata/`, manifest `data` resources, zero-copy chunked). Refused (503) while a G-code stream runs. Details, sizes, flash headroom, iOS notes and the Step 2 storage plan: `esp32-stream/README.md` "v91".
- App: **Download app** button (only when served at `/app*` over http(s); hidden on file:// / local server / GitHub Pages), **Paste** (new script from the clipboard), `es6/clipboard.js` (`navigator.clipboard` when secure, else textarea + `execCommand("copy")`; paste dialog), service worker registered only in a secure context.
- Bundler fixes (`es6_iife_drawing_anyui.py`): the regex literal `/^Examples\//` broke the comment stripper, and `as` inside identifiers (`isTrashPath`, `pasteText`) was rewritten as an import alias; the old bundle did not parse. Tests parse the bundle and check every imported name.
- SW `cutter-offline-v91-20261207` (precaches `es6/clipboard.js`).

## First AUTH_FAIL retries immediately (v90)

- Hardware (v89, boot `7d07a32a`, RTS hard reset): attempt 1 `disconnect 202 AUTH_FAIL at 2681 ms (associated no)`, then our scan + 1 s delay (~3.4 s overhead), attempt 2 associated, IP at 10003 ms. Diagnosis: the router rejected the first 802.11 auth (stale station entry after reset). Password fine, DHCP not involved.
- After a failure on attempt 1 (any reason), retry immediately (`wifiRetryMs`, default 0; 0 is safe — `onChanged` already runs after the IDF disconnect handler). No scan and no hint on that first retry. Scan + hint only if attempt 2 (or later) also fails. Hint reworded: a single AUTH_FAIL then success is normal after a reset, not a wrong password. Later retries still use 1, 2, 4, … s backoff. Expected connect ~6–7 s.
- SW `cutter-offline-v90-20261206`.

## Wi-Fi disconnect reason codes (v89)

- Every boot takes two join attempts (`attempts 2`, `connectMs` ~10002, same IP, scan finds the SSID). More likely a stale association timing out the first auth/assoc than a DHCP refusal.
- Moddable's ECMA-419 Wi-Fi only delivers `onChanged("connection"|"address")`; the reason code does not reach JS. The older `wifi` `onNotify` second argument is only 0 or -1. No SDK patch: `wifidiag-native.c` registers a second IDF event handler and records STA_CONNECTED, STA_DISCONNECTED (with `reason`) and GOT_IP.
- Console: one line per event (`associated`, `disconnect 202 AUTH_FAIL … associated yes|no`, retry delay). `/status` gains `wifi.attemptsLog`, `wifi.events`, `wifi.firstAttemptAssociated`.
- Experiment knobs, off by default: `wifiPreDisconnect=1`, `wifiLog=1` (IDF wifi INFO), `wifiAttemptMs=` (per-attempt timeout), and `/wificycle?preDisconnect=1&boot=`.
- SW `cutter-offline-v89-20261206`.

## Default UART driver is idf (v88)

- Richard (t134u): stock `moddable` does not make sense when it cannot transmit on UART2; `idf` is the vendor-supported driver.
- Default is now `idf` (`manifest.json` `uartDriver`, `main.js` / `serial-io.js` fallbacks, status-page select). `moddable` and `moddablefix` remain selectable with `driver=` / `uartDriver=`. The pointer-based RX gate stays the default only for the moddable variants (`rxfix=0` is still the count-gate diagnostic there); `idf` is unchanged (always read).
- Why: stock Moddable `serial.c` uses `#if UART_NUM_MAX > 2`, but `UART_NUM_MAX` is an enum in IDF 6.1/5.4, so the test is false and port 2 aliases UART1 (v84). `idf` is Espressif's uart driver.
- Console: `http: listening on port …, bootId …, uartDriver idf`. Host test: `test-diag.js` asserts a `/loopback` with no `driver=` opens `idf`.
- SW `cutter-offline-v88-20261206`.

## RX gate by the pointers; leftover flush; ack timeout (v87)

- Hardware (v86, same boot): `rxfix=1` paced full duck exact (`rx check MATCH 105258`). `rxfix=0` after a port close / reopen hung twice: all 35086 lines sent, acks stuck at 35085. Per read the read / write pointers showed 2 more bytes than `rxfifo_cnt`, so the count gate (read only `rxfifo_cnt` bytes) always left 2 bytes in the FIFO: the "k\n" of the last "ok\n". Nothing pushes them out once the sender waits for that ack, and the `next` run read them first.
- Gate: the pointer based count (`rxAvailFixed`) is now the default for driver `moddable` **and** `moddablefix`. `rxfix=0` stays as an explicit diagnostic (old count gate). Stock Moddable `serial.c` itself reads by the pointers (`uart_ll_get_rxfifo_len`), so only our gate could strand (see `moddable-serial-rx-findings.md`; the upstream submission stays transmit-only).
- Leftover flush: `attach()` first throws away what the FIFO holds, by the pointers (read until rd == wr, bounded to 32 reads, never trusts the count alone). The console prints `rx flush at start: discarded N B in R reads staleCnt .. residual ..; fifo cnt/rd/wr; conf {...}; gate=pointers|count|idf`. The reset bit is not used anywhere (IDF's ESP32 `uart_ll_rxfifo_rst` reads the bytes out for the same reason; its loop is unbounded with a stale count, ours is bounded).
- Ack watchdog (`uart-stream.js`, paced): all lines sent and no ack for `ackTimeoutMs` (default 5000; `mcconfig ackTimeoutMs=`, `/start?ackTimeout=`): the stream ends `done` with `missingAcks` and `warning: "missing acks: K ..."` plus the FIFO cnt/rd/wr at that moment; `rx check` and the dump are printed. Mid-stream: a `WARN no ack for N ms ...` with the FIFO state at 5 s, 10 s, 20 s ...; no abort unless nothing is acked for `stuckMs` (default 60000; `stuckMs=` / `&stuck=`; 0 = never), then state `stopped`. `ackTimeoutMs=0` turns the watchdog off.
- Count vs pointers: `rx check` gets `count-vs-pointer: mismatch M/R reads maxOffset O lastOffset L stranded S first read #k cnt rd wr` (also `/status` `rx.mismatch/maxOffset/stranded/lastOffset/firstMismatch`). `stranded` = reads after which the count said empty but the pointers still showed bytes. `/status` `rx.fifo` is the live FIFO, `rx.conf` the UART_CONF1 receive thresholds, `rx.flush` the last start flush. New `/reopen?n=3&boot=` closes and reopens the port and logs the FIFO state after each open.
- `maxLoopGapMs` / `gcDuringStream` are frozen when the stream ends; what happens afterwards (HTTP, `/status`, GC) is `maxLoopGapSinceStreamEndMs` / `gcSinceStreamEnd`.
- Self-test 3492 vs 3491 lines: `genTest` stops after the first `produce()` step that reaches 98304 B. A step ends when the ring is full or the 5 ms slice is over, and where that falls depends on timing, so the stop point moves by up to a step (here one 30-byte line); the G-code is identical (`host/test-rx-gate.js` shows it). Results now carry `overshoot`.
- Host tests: `host/test-rx-gate.js` (count lagging by 2: default gate exact, old gate strands 2; flush; ack timeout; stall warnings; stuck abort; gen overshoot), `test-rx-fifo.js` updated for the new gate default.
- SW `cutter-offline-v87-20261206`.

## Diagnostic counters: count each RX byte once; onWritable causes (v86)

- Hardware (v85, paced, `driver=moddablefix`, full duck, checksum 2097e510, 35086 acks): `rx.total` was exactly 3 bytes per ack with both `rxfix=1` and `rxfix=0` (stale=0, ghostBytes=0). The v85 stale-FIFO hypothesis is not confirmed. What was wrong was the diagnostic counters: with `rxfix=1`, `rxCallback+rxPolled` was 134619 against `rx.total` 105258 (overcount 29361); with `rxfix=0` the same counters were about right (105246).
- Cause (code): `onReadable` / the 5 ms poll / `poll()` each did `rxCallback += drainRx()` or `rxPolled += drainRx()`. `drainRx` delivered into `stream.readable` mid-loop, which immediately `pump()`s and `write()`s, and that can re-enter `drainRx` (a later `onReadable` or `poll`) while the outer call still holds the shared 64-byte RX buffer. A nested return added to one counter, and those same bytes could also sit in the outer return (or a second caller). `attach()` also forgot to reset `rxCallback` / `rxPolled`, so a reused port (same `openPortFor` key) would carry leftover counts into the `next` stream. Host test (`host/test-rx-counters.js`) reproduces the nested path: without a guard the shared buffer is overwritten mid-deliver; with `makeRxLoop` the bytes are counted once, `nested` is incremented, and deliver gets a stable copy.
- Fix: `makeRxLoop` in `rx-drain.js` — refuse to nest (`rxNested++`, return 0), attribute each byte to "callback" or "poll" at the `serial.read` itself, copy into a staging buffer, and only then call deliver. `attach()` zeros the RX and onWritable counters. Stream done / `/stop` / uart-test stop print `rx check (...): rxCallback=A + rxPolled=B = S, rx.total=T MATCH|MISMATCH delta=… nested=N` and a compact `onWritable` line (`idle` / `inDrain` / `inWrite` / `inDrainWrite`, `txEmpty` vs `txRoom`, `writesInDrain`).
- Default driver is still `moddable`. The upstream receive-FIFO patch is dropped from the issue text (not reproduced on hardware); the patch to submit is `moddable-serial-idf61-tx-only.patch`.
- SW `cutter-offline-v86-20261206`.

## Moddable RX path: phantom bytes with driver=moddablefix; receive capture, /rxtest, fix (v85)

- Hardware (v84): `driver=moddablefix` TX is right (free run, full duck, checksum 2097e510). Paced run: acks and checksum correct, but `rxCallback + rxPolled` counted 2328 bytes for 59 `ok\n` lines (177 bytes); `driver=idf` counts exactly 3 bytes per ack.
- Hypothesis (ranked): (1) our drain loop gated on `UART_STATUS.rxfifo_cnt`, which the IDF itself calls "not credible" after APB-address FIFO reads (`uart_ll.h`): after the 3 real bytes it keeps showing the old count while the read / write pointers are already equal; IDF's `uart_ll_get_rxfifo_len()` (used by `xs_serial_read` and `serialDeliver`) returns 128 for equal pointers with a non-zero counter, so each loop pass reads `cnt` stale FIFO bytes (about 12 passes x 3 bytes = 36 per ack, which is what was measured). IDF's driver reads once per interrupt and never re-checks, so it does not see it. (2) `serial.read(buf)` itself is not the issue: it returns `min(buf.length, count)`, never more than asked, but the count it trusts is the broken one. (3) wire noise or printer_sim sending more than `ok\n`: unlikely (same sim, idf gives exactly 3). The v85 capture decides between these on the board.
- v85: `rx-drain.js` `makeRxCapture` records the first 256 received bytes, the last 64 and per-read facts (requested, rxfifo_cnt before / after, rd / wr pointers before / after, returned) and counts `stale` (equal pointers + counter 1..127), `ghostReads` / `ghostBytes` (bytes returned by reads that started with an empty FIFO by the pointers). Printed on the console as `rx dump (...)` + `rx capture [...]` / `rx[0000] hex |ascii|` / `rx reads:` lines when a stream ends or is stopped, when `/uarttest` stops, and in `/status` under `rx`. `UartDiag.rxInfo/rxMode/rxStats` read the counters.
- Fix, in `driver=moddablefix` (on by default there, `rxfix=0` restores the v84 behaviour for comparison): `serial-fixed-native.c` `serialfix_rxfifo_len()` calls equal pointers "full" only when `rxfifo_cnt` itself is 128, and `serial-io.js` gates the drain loop on that pointer based count (`makeRxGate`). Stock `driver=moddable` and `driver=idf` are unchanged. Not the default driver.
- New `/rxtest?driver=moddablefix&n=200&pattern=lines|ok[&rxfix=0|1][&cb=0][&poll=0]` plus `pi/rxsend.py` on the Pi: counts and checks what arrives (exact / phantom / missing / out of sequence) and prints the capture.
- Host tests: `host/test-rx-fifo.js` (simulated FIFO whose counter lags after reads: the stock loop returns ~12x too many bytes, the fixed one is exact), `host/test-diag.js` (`/rxtest`).
- `/workspace/out/moddable-serial-idf61.patch` now carries the receive fix too (`moddable-serial-idf61-tx-only.patch` is the UART2-only part).
- SW `cutter-offline-v85-20261206`.

## Moddable serial on IDF 6.1: port 2 was compiled to UART1; diagnostic + fixed copy (v84)

- Why `driver=moddable` never put a byte on the wire (`txFifo 0->0`, no tio output, the earlier `rxPolled=385536` garbage), while `driver=idf` and the v79 register poke work: Moddable's `modules/embedded/io/serial/esp32/serial.c` picks the UART with `#if UART_NUM_MAX > 2 / if (2 == uart) { &UART2, ETS_UART2_INTR_SOURCE } else #endif { uart ? &UART1 : &UART0 ... }`. In IDF 6.1 `UART_NUM_MAX` is an enum constant (`esp_hal_uart/include/hal/uart_types.h`), not a macro, so the preprocessor reads it as 0, the UART2 branch is compiled out, and port 2 silently uses UART1's registers, FIFO and interrupt. Evidence: a preprocess test (`#error` fires), and `nm` / `objdump -r` on the stock `serial.c.o` (only UART0 and UART1 referenced; the fixed copy references UART2). Upstream `public` still has the same `#if`; the IDF `release/v5.4` header also has `UART_NUM_MAX` as an enum, so ESP32 on IDF 5.x is probably affected too (older IDF not checked).
- `uart_param_config` / `uart_set_pin` (called by serial.c) were fine all along: they enable and reset UART2's bus clock, set the divider and the pins on UART2. Only the later FIFO / status / interrupt accesses went to the wrong UART. Ruled out by source: clock gating or reset (v79 regs showed clk on, reset off), `uart_ll_write_txfifo` / `uart_ll_get_txfifo_len` semantics (unchanged, they are per-`uart_dev_t`), AHB vs APB address (the poke used the same address and worked).
- New `driver=moddablefix` (`serial-fixed.js`, `serial-fixed-native.c`): a renamed copy of Moddable's serial driver (`xs_serialfix_*`, class `SerialFixed`) whose only change is `kUARTCount` from `SOC_UART_HP_NUM` instead of `#if UART_NUM_MAX`. Not the default driver. `/workspace/out/moddable-serial-idf61.patch` is the same change as a patch against Moddable's tree (for you to submit; nothing was pushed).
- New `/uartregs` diagnostic (`diag-tests.js`; `UartDiag.snap`, `UartDiag.build`): for each driver in turn (`moddable`, `moddablefix`, `idf`; `drivers=` picks a subset) it opens UART2, snapshots all three UARTs (txFifo / rxFifo / txState, clock and reset bits, conf0 / clkdiv / mem conf / interrupts, TX and RX pad), writes one ASCII line, snapshots again right after the write, counts UART2 TXD edges, snapshots after the drain, closes, and prints a verdict. It also prints what stock serial.c's `#if UART_NUM_MAX > 2` evaluates to against these headers (FALSE on IDF 6.1).
- Host test: `host/test-diag.js` (simulated UART where the stock driver's bytes land in UART1's FIFO).
- SW `cutter-offline-v84-20261206`.

## IDF free-mode stream: no more "output full" exceptions (v83)

- "start free" with `driver=idf` sent G-code to `/dev/gcode-uart`, but the console printed `Exception Error: output full` five times and tio then said `Disconnected`.
- Cause: `idfSerial.write` threw if `idfWrite` could not take the whole chunk (the IDF TX ring is 1024 bytes; free mode fills it almost immediately). Paced mode only has 4 lines in flight, so the ring almost never fills and the throw almost never happens. `uart-stream` kick/slice timers in `main.js` were bare `Timer.set` with no try/catch; an exception there is printed as `Exception Error:` and is known (v78) to abort XS and can reset the board (which would drop the CP2102 and make tio disconnect). Confirm a reset by reconnecting the console and looking for a new boot banner / `bootId`, `ls -l /dev/esp32-console`, and `dmesg` for a USB disconnect.
- Fix: `idfWrite` is a non-blocking partial write (copies only the free TX-ring space, returns the count, 0 if full, never throws "output full"). The pump keeps the unsent remainder and retries on the 8 ms kick. Every timer/callback path is guarded (`uart-stream` catches "output full"; `main.js` `guard()` wraps Timer bodies). Host test: `esp32-stream/host/test-idf-free.js` (simulated IDF port, 115200, partial writes and 0-when-full, whole duck, checksum `6b7c6f19`).
- The staircase in tio on the G-code port is bare LF (the file is already CRLF-correct on a printer); use `tio -m INLCRNL /dev/gcode-uart -b 115200`.
- SW `cutter-offline-v83-20261206`.

## Helix finishing pass: 51 loops, not 52 (v82)

- The duck's blade printed 52 helix passes; the last two were the same full-hl ring at z = H (~231 mm duplicated). The cause was `layer += hl` float drift against `layer < H + hl`, not the `z = z1` assignment (that only tracks clamped height along a pass).
- The loop is now an integer pass count (`layer = i * hl`, `nPasses = Math.ceil((H + hl) / hl - 1e-9)`): rising loops plus one finishing pass that holds Z at H. A bound of `H + 0.5 * hl` is only safe when H is a multiple of hl (it would skip the finishing pass for H = 10, hl = 0.3). There is no inner-loop break (that would truncate the last ring).
- Bead height uses unclamped z (`helixBeadHl`) so the finishing pass actually tapers hl to 0, including H < hl. `computeLength` is `L * nPasses`. Same arithmetic in `es6/blocks.js`, `es6-cb/cutter-cb.js`, and `es6-cb/cutter-cursor.js`. Host tests: `es6-cb/test-helix.js`.
- Duck G-code: 51 helix passes, max Z 15.000. Node FNV-1a `6b7c6f19`, 35,084 lines, 1,117,699 B (was 52 passes, `21b25adc`, 35,329 lines, 1,125,017 B). Plain xst `9bf68209`, 35,089 lines, 1,117,848 B. Linux-host printer_sim `--expect 9bf68209`. The ESP32 / instrumented-xst value was `2f230e05` and will change; take it from `stream done` after flashing v82.
- SW `cutter-offline-v82-20261206`.

## IDF driver RX: do not gate on the hardware FIFO (v81)

- v80 hardware: UART2 TX works with `driver=idf` (`uart2 test N` on `/dev/gcode-uart`, `oenSel=0 gpioEn17=1`). A paced stream sent 4 lines (38 B, the inflight window); printer_sim replied `ok\n` four times, but the ESP showed `acks=0` and `rxPolled=0` and stalled. `driver=moddable` still puts nothing on the wire (open question, not blocking).
- Cause: v80 `drainRx` gated every native read on `UartDiag.rxCount()` (hardware `rxfifo_cnt`). The IDF driver's ISR had already moved those bytes into its ring, so the count was 0 and `idfRead` (`uart_read_bytes` / `uart_get_buffered_data_len`) never ran.
- Fix: for `driver=idf`, `drainRx` calls `serial.read` until it returns 0 (still capped at 512 B per call). The `rxfifo_cnt` gate stays for the Moddable driver. `port.rxCount()` on the IDF path reports the driver ring length, not the hardware FIFO (loopback / `/status` / snaps).
- Cheap extra: uart test with `driver=moddable` logs `txFifoAll` for UART0/1/2 before and after each write, in case those bytes are landing on another UART.
- SW `cutter-offline-v81-20261206`.

## UART2 TX pad output enable, RX poll, fifoprobe timing (v80)

- v79 hardware: clock/reset already on (`clk=on memclk=on reset=off`); `/uartclk` changed nothing. FIFO poke by AHB and APB both worked (`afterWrite:3`, 39 TXD edges). `/uarttest` still put nothing on the wire: pin 17 pad level stayed 1, green LED dark. `txOutSel=0x500` is OUT_SEL=256 plus OEN_SEL=1; IO_MUX MCU_SEL=4 (U2TXD) was already right.
- Cause: IDF 6.1 `gpio_hal_iomux_out` only sets MCU_SEL. Older `gpio_ll_iomux_out` also wrote `oen_sel=0`. On the ESP32, OEN_SEL=1 takes the pad OE from GPIO_ENABLE_REG; after `gpio_output_disable` / `uart_release_pin` / Digital close that bit is 0, so the pad driver is off. Moddable serial.c only calls `uart_set_pin`.
- Fix (default on): after the port opens, clear OEN_SEL / OEN_INV and set GPIO_ENABLE for the TX pin. Opt out with `txoe=0` / `uartTxOe=0`. Matrix route already used `esp_rom_gpio_connect_out_signal` (OE + ENABLE) and gets the same helper.
- Also: `/regs` prints oenSel, oenInv, gpioEn17 and GPIO_ENABLE_REG. RX poll reads only when STATUS.rxfifo_cnt > 0 (the v79 garbage flood was `uart_ll_get_rxfifo_len` trusting stale pointers). `uart rx:` is at most one hex summary line per second. fifoprobe no longer includes the poke busy-waits in writeMs and does not report a drain time when the first JS write left the FIFO at 0 (the 59 ms / drainedAtMs 10 figures were that, not a 9600-baud drain).
- SW `cutter-offline-v80-20261206`.

## UART2 clock hunt, crash fixes, boot-id guard (v79)

- v78 hardware: wiring fine (/square blinks the FTDI LED, /pinread sees edges). /fifoprobe 9600: 320 B accepted, txFifo 0->0, then `XS abort: unhandled exception invalid buffer`; the browser re-sent the GET after the reset and crashed it again. /loopback?internal=1: `Chunk allocation: failed for 40968 bytes`, `XS abort: memory full`.
- Causes: `_xsmcGetBuffer` accepts only 1-byte-element typed arrays, my native `regs` / `edges` took a Uint32Array; received bytes were pushed into a growing array (2560 entries = 40,960 B chunk) after an exception left a port open.
- Fixes: native outputs are Uint8Array (words via a Uint32Array view), fixed buffers, bounded read loops (512 B per call), every handler / timer / serial callback in try/catch (errors come back as JSON or end the activity with `{error}`), HTTP `onRoute` in try/catch, diagnostic URLs need `&boot=<bootId>` (random per boot, in /status; stale ids are refused). `/regs` and fifoprobe report CLK_EN / RST_EN bits (SMP-safe DPORT reads), CLKDIV, CONF0, STATUS and the pin-17 IO_MUX / OUT_SEL registers; fifoprobe pokes the FIFO by AHB and APB address when the counter stays 0.
- Correction: v77 / v78 said "the FIFO drained, the transmitter runs". The counter was 0 because the writes never landed. IDF 6.1 `uart_param_config` does enable the UART2 clock and release reset (uart_module_enable), after `esp_perip_clk_init` turned them off; whether that holds on this chip is what `/regs` now shows.
- New: `/uartclk[?pulse=1]` and option `uartclk=1|2` (`uartClk` in mcconfig) force the UART bus + FIFO-memory clock on and reset off before and after the port opens. Not the default.
- SW `cutter-offline-v79-20261205`.

## UART2 diagnostics: loopback, square wave, FIFO probe, port / driver / route options (v78)

- v77 hardware: `/uarttest` at 115200 logged `written onWritable=0` for 29 lines (no `output full`, so the TX FIFO counter drained), `tio` saw nothing, FTDI RX LED dark. Wiring orange->GPIO16, yellow->GPIO17, black->GND on an ESP-WROOM-32 (D0WDQ6, no PSRAM), IDF 6.1.
- New (diag-tests.js + uartdiag-native.c, ESP32 only): `/square?pin=17&hz=2[&burst=1]`, `/pinread?pin=16`, `/loopback?baud=&port=[&internal=1][&n=]`, `/fifoprobe?baud=9600`, `/regs`; page buttons; `autostart=loopback|loopback-internal|fifoprobe|regs|square|square-burst|pinread`. Loopback reports written / read / match, FIFO counts over time, edges on the UART TXD signal / GPIO17 pad / UART RXD signal, interrupt callback vs polled bytes, and a verdict naming the fault. FIFO probe measures the drain time against bytes x 10 / baud.
- Options: `uartPort` / `?port=` (UART1 or UART2 on GPIO17 / GPIO16), `uartDriver=idf` (ESP-IDF uart driver instead of Moddable serial.c), `uartRoute=matrix` (force the GPIO matrix). None is the default: the root cause is not proven. RX is now polled every 5 ms in addition to the interrupt callback (harmless, makes paced mode independent of the UART ISR).
- Research (IDF 6.1 uart.c, Moddable serial.c): `uart_param_config` enables + resets the UART2 bus clock; `uart_set_pin` uses IO_MUX direct for GPIO17 / GPIO16 on UART2; serial.c is consistent with that. The never-firing onWritable (the TX-empty interrupt is enabled in the constructor and the FIFO is empty) is not explained by the source. Not tested on hardware; the ESP32 firmware compiles (esp32/nodemcu, IDF 6.1) and the logic runs against a simulated UART in `host/test-diag.js`.
- SW `cutter-offline-v78-20261205`.

## UART2 kick: don't wait for onWritable (v77)

- First v76 stream (Richard, Wi-Fi up at 10.0.0.39, start paced 115200): `progress` every 10 s showed `lines=0 bytes=0 z=0.2 maxSlice=19 maxWriteGap=0`. The producer ran (ring filled, Z moved) but nothing reached the FTDI. `uart-stream.pump()` only wrote while `txFree>0`, and `txFree` is set by `onWritable`.
- Cause (inferred from `serial.c` + the log; see README): the ESP32 constructor enables the TX-empty interrupt but does not set `txInterruptEnabled`; `onWritable` is delivered only if that ISR fires, and `xs_serial_write` re-enables the interrupt only after a successful write. A first `onWritable` may never come, so the stream deadlocks. `write()` also swallowed every exception, including ones other than `output full`.
- Fix: probe writes when `txFree==0` (FIFO is 128 bytes; `write` itself refuses if full) and an 8 ms `later()` kick while running with unsent data. Swallow only `output full` / `would overflow`; log any other error once. Progress and `/status` report `onWritable`, last count, writes, refused, writeErrors, acks. `GET /uarttest` (and `autostart=uarttest`) writes `uart2 test N\n` once a second on the same path and logs RX as text (GPIO16–17 loopback, or watch the FTDI in tio).
- SW `cutter-offline-v77-20261205`.

## Wi-Fi retry, udev / wiring docs, v75 board numbers (v76)

- First v75 run on the ESP32 (Richard, `-i`, 240 MHz): Wi-Fi printed `disconnected` ~1–2 s after `wifi_init` and never started HTTP (the first `connection<=200` was treated as final; ESP-IDF does not retry). Forced GC no-Wi-Fi 2, 3, 2, 2, 3 ms; gen no-wifi 98,378 bytes / 3,492 lines in 4,816 ms (20,427 B/s), 551 slices, max slice 17 ms, max loop gap 17 ms; system free 132,408 B before Wi-Fi and ~99,000 after `wifi_init`; ready heap chunk 19,868 / slot 64,640; build 6,257 ms, cutterCbState 3,302 ms. The `gen no-wifi` line reported `"gc":-5` because the `-i` dump resets the GC counter every second.
- `esp32-stream`: retry connect() with 1, 2, 4, … s backoff (cap 10 s), forever; after 20 s without an IP, boot continues and retries stay in the background; HTTP + wifi-up tests start on the first IP (and again after a later drop, tests only once). One scan on the first failure (SSID visible? channel, RSSI, security, count of others; password never logged). `host/test-wifi-session.js`.
- README: step-by-step udev rules (his CP2102 + FTDI), `-t build` then `-t deploy`, FTDI colour wiring and why GND is connected, how mcconfig treats special characters in the password.
- SW `cutter-offline-v76-20261205`.

## G-code streaming over UART2 + Wi-Fi status page (v75)

- ESP32 v74 results (Richard): byte emitters 0 GC, buffer 40.4 s vs string sink 32.6 s (counting) but 66.0 vs 73.8 s with a per-byte consumer; device ratio ~295× (sink) vs ~215× (emitters); fuzz 12,365 / 0 on the device. Docs 8.1 / 9.4.
- `es6-cb/cutter-cursor.js` (pull cursor, bit-identical rows), resumable sampler in `gcode-bytes.js`, `gcode-ring.js` (ring producer), `uart-stream.js` (free / paced streaming), `bench-stream.js`.
- `esp32-stream/`: UART2 streaming (ECMA-419 serial), Wi-Fi station (ssid / password on the mcconfig command line), HTTP `/`, `/status`, `/start`, `/stop`, GC and event-loop latency tests; Linux host build against a pty + `pi/printer_sim.py`; `pi/esp32log.py`; udev port names in the README. Docs section 10.
- SW `cutter-offline-v75-20261205`.

## Byte G-code emitters, device numbers (v74)

- `es6-cb/gcode-bytes.js`: `gcodeBytes(printer, put)` (per-character) and `gcodeBuf(printer, buf, flush)` (reused Uint8Array). Same G-code bytes as `gcodeLines` (md5 / FNV checked, duck + spokeCam, Node + xst + xst_instr), digits generated one by one from `Math.round(x*1000)` (what `fmt` does), 3-digit table. Fuzzed against `fmt` (16 M values Node, 8 M per xst build): 0 mismatches. Node 11 → 4.9 ms, XS desktop slower than the string sink (188 vs 110 ms), 30 KB instead of 23 MB allocated, 0 GC. Hardware decides.
- `esp32-bench`: steps moved to `steps.js` (+ char put / buffer / digit-loop steps, formatter fuzz on the device, byte checksums); `esp32-bench/bench-host/` runs the same steps on the desktop with the same preload.
- ESP32 numbers measured by Richard (v73b, `-i`, 240 MHz) are in `docs/benchmarks-callback-vs-generator.md` section 8.
- SW `cutter-offline-v74-20261205`.

## Preload-safe brickwork scratch buffers (v73b)

- On-device `esp32-bench` died in `buildDuck` (`TypeError: not extensible or not writable` in `cutsY`): preloaded `es6/brickwork.js` had frozen module-level typed arrays. Scratch buffers for `spansAt` / `brickGenerator` are now function-local. G-code output is unchanged. SW `cutter-offline-v73b-20261205`.

## G-code formatter, callback streams for XS/ESP32 (v73)

- `gcodeLines` builds each line by plain string concatenation instead of a words array + template strings + `join`. Output is byte-identical (duck and spokeCam, Node and xst). Duck in XS: 70.0 → 50.3 MB garbage per file, 179 → 151 ms; Node 20.6 → 16.0 ms.
- New `es6-cb/`: callback (non-generator) versions for Moddable XS / ESP32 — `cutter-cb.js` (spine + helix, e.g. the duck), `spoke-mesh-cb.js`, `gcode-sink.js`, and the Node/xst benchmark scripts. The front end keeps the generators.
- New `docs/benchmarks-callback-vs-generator.md`: method, all numbers, heap attribution, open issues (ceil(len/seg) on 10 mm ramp pieces; Helix prints 52 passes instead of 51).
- New `esp32-bench/`: Moddable project that runs the duck benchmark on an ESP32.
- SW `cutter-offline-v73-20261205`.

## Recent state (2026-11-26 … 2026-12-02)

- Nozzle Z is the top of the bead; tube fills `[z - hl, z]`.
- `printer.tol` (default 0.05 mm) limits chord error. Shared by G-code and mesh.
- Walkers start at z = 0. No phantom first ring.
- Right rail: Preview / 3D / Objects / Log. Run does not auto-open views.
- SW was `cutter-offline-v68-20261124`. Bump it.

## v107d: mirror scratch buffer made at run time (reflash)
- v107c board test: every POST /gcode/exchange failed with "not extensible or not writable". Cause: v107b put the 160 B line scratch (`const LINE = new Uint8Array(160)`) at module level in es6-cb/app-sink.js; preloaded modules are frozen into flash on the board, so writing it threw. Node tests could not see it. Fix: the scratch is created inside lineQueue() at run time. Rule: no mutable module-level objects in preloaded es6-cb modules.
- Next (agreed, not built): v108 placeat composition, pose patterns (grid/hexGrid/ring), Block chain methods; see GB plan in memory / v108-plan.md.

## v107e: UART progress sync replaces the mirror; views cleared on Run; z-slider reset (reflash)
- Mirror to 3D (Source ESP32 → UART) now sends a plain sink "uart" job: the board keeps no line queue for the app (the old "both" / POST /gcode/exchange code is still on the board, unused by the app). ESP32 → App Sim (sink "app") is unchanged.
- The job carries `hash` (FNV-1a 32 of script text + printer settings); the app also saves {name, script, printer, hash} in localStorage `cutter.printJob`. The board stores the hash (16 chars max) and /status reports it as `hash`.
- App: while the job runs it polls GET /status every 1.5 s, re-runs the saved script in its own DrawingRepl (printer = job.printer + the script's, as the board does; same G-code as Download), shows the mesh in the 3D view (cleared first) and feeds the PrinterSim the first `acks` lines (`lines` in free mode). Lost polls / Safari in the background: the `next` poll jumps ahead. Hash differs → "Mirror: this preview isn't the job on the printer", sync stops. Stops on done / stopped, a board restart, or 8 failed polls. Not started after a 202 restart-compile.
- Run clears the 2D and 3D views first (also if the run fails). PathView.setMesh resets clipZ for a new mesh (z-slider back on top).
- SW `cutter-offline-v107e-20261214`. Reflash needed (board main.js). Untested on the board; host tests: test-loopback, test-device-client, test-job pass.

## v107f: small GET /progress for the Mirror sync (reflash)
- v107e board test: XS abort (memory full) at ~38.9k lines of a UART job; the app polled the ~3 KB /status twice (panel every 1 s + sync every 1.5 s). New GET /progress -> {hash, state, mode, lines, acks}; the sync polls it every 2 s; the Printer panel polls /status every 5 s while a job runs.

## v107g: sync modes to compare (reflash)
- Four switchable modes (Send job form, "Sync", localStorage `cutter.syncMode`): poll (v107f baseline), lean (GET /progress every 10 s, paused while hidden, no /status during a job), ws-json and ws-bin (one WebSocket GET /sync on port 80, full state on connect then changed traits every 1 s; ws-bin: binary frames from the shared es6/sync-schema.js). One app model (device-client makeBoardLink) feeds the Mirror sync and the Printer panel.
- Board: /progress has all traits {hash, state, mode, lines, acks, bytes, z, free, name}; sync-ws.js (one client, lazily created hub); uart-stream `z` getter. No HTTP connection leak found (server keep-alive 10 s). No boot tests left to remove (bootTests=0 since v94).
- Test: same plate with the Printer panel open in each mode; compare instruments columns 5 (sockets), 12 (system free), 15 (chunk heap used). SW `cutter-offline-v107g-20261215`. Untested on the board.

## v107h: memory trial: beads scanned on the fly, no per-block caches, stack trees released (reflash)
- Measured in the XS host (instrumented 64-bit xst, forced GC; ESP32 estimate = slots/2 + chunks): buildPlate live heap about 45-50 KB lower in every phase (job built 79 -> 47 KB, ~45k lines 130 -> 83 KB, stream end 129 -> 80 KB); primer removed (cutter-cb) 126 -> 74 KB at ~45k lines. Churn per stream went up (generator 16.7 -> 26.3 MB, cutter-cb 1.3 -> 10.5 MB) because every layer re-scans the cross-section block; that is short-lived garbage, not live heap.
- SpineBrickwork (es6/brickwork.js): no `_table` / `_bricksSrc`. bricks() runs brickGenerator over the cross-section block itself (spansAt per layer, Richard's design); table() is computed per walk and passed on (seamPose / offsetLength take it as an optional argument). `_zTop` (one number) stays.
- es6/blocks.js: no `_memo` Map per block (_remember computes every time; invalidate() is a no-op); Arc paint: no `_paintCache` Map, only one merged object for the last parent (`_pp` / `_pr`).
- cutter-cb / cutter-cursor: the outline table lives in the op (`op.T`); job-cursor releases spine/helix outlines AND stack(...).outline / .cross (they held the same trees, so v97's release freed nothing); the spine keeps its cross-section block for the scan.
- G-code byte-identical to v107g (Node and xst; gcodeLines, generator ring, cutter-cb ring, cutter-cb + gcodeSink): starCutter 6a475c39, buildPlate 36f6c166 (54,813 lines), duckCookieCutter 667f07fc, hotendPrimer fa65f7d8, buildPlate without primer 319488e3. All host tests and bench-compare pass. SW `cutter-offline-v107h-20261215`.
- Left in place (riskier): Seq planning list (`_gk`, placeat seqs), PlaceAt `_s` solo seq, stored travel rows / helix rows in cutter-cb ops, DrawingRepl store (dict) while a repl lives.


## v107i: callback path removed, ws-json sync hardcoded (reflash + app update)
- Removed es6-cb/cutter-cb.js, cutter-cursor.js, spoke-mesh-cb.js and the callback benches bench-compare / bench-time / bench-mem-node / bench-mem-xs. gcode-sink.js stays (gcode-ring.js, gcode-bytes.js and fuzz-format.js use its startText / endText / fmt helpers). job-cursor.js always uses the block's generator `arcs()`; gcode-ring.js has its own generator `cursorNext` as the default `next`. The built-in duck streams through the generator cursor too. bench-drains / bench-stream / bench-checksum and esp32-bench/steps.js now use the generator path.
- Sync is ws-json only: poll / lean / ws-bin, the Send job "Sync" field and localStorage `cutter.syncMode` are gone; binary frames removed from sync-ws.js, sync-schema.js and device-client.js. The board's GET /progress stays (for curl); the app no longer calls it.
- G-code identical on the generator path (Node and xst): starCutter 6a475c39, buildPlate 36f6c166 (54,813 lines), duckCookieCutter 667f07fc. Host tests pass. SW `cutter-offline-v107i-20261216`.

## v107j: Mirror to 3D after a 202 restart-compile (app only, no reflash)
- Bug: when POST /job answered 202 (the board restarts to compile on a fresh heap, e.g. buildPlate after an earlier job), sendJob waited for the restart but never started the Mirror sync, so the 3D view stayed at the start (nozzle at [0,0,0]). Known since v107e ("Not started after a 202 restart-compile"); v107g ws-json and v107i behave the same, so not a v107i regression.
- Fix: waitRestart returns its result; after a successful restart-compile with Mirror on, the app starts the Mirror sync. startSync activates the /sync WebSocket link if it is not open.
- Without a restart the mirror follows ws-json normally (checked in headless Chrome against a fake board, Printer panel open or closed). Host test: test-device-client "v107j mirror progress over ws-json". SW cutter-offline-v107j-20261216.

## v107k: start move, Start/End G-code fields, Download uses the dialog
- The G-code no longer starts with `G1 X0 Y0 Z0` (the move to the turtle's start pose), and consecutive identical travel moves (same X Y Z, no E) are skipped. The rule is in gcodeLines, gcodeSink, the sampler (ring/bytes) and tubeMesh (so the 3D preview stays aligned). A skipped line does not update prevZ/lastF, so the first written move carries `Z0.000 F6000`. buildPlate 54813 -> 54463 lines (350 removed), duck 35247 -> 35075 (172), star 15864 -> 15692 (172). New fnv: star 6df3a793, buildPlate 6c30620c, duck a3f28c7a (Node and XS agree; ring bytes == gcodeLines == gcodeSink).
- The printer settings dialog (Send job) has optional multi-line Start G-code / End G-code fields; empty = default, shown as the placeholder. Saved in JOB_KEY as gstart/gend; sent as printer.start/end (JSON, body limit maxJob + 4096).
- Download/Simulate use the dialog settings; a script's own printer values win. job-runner toPrinter merges a plain-object p with job.printer (old stream/downloadGcode scripts).
- Host tests: duck checksums updated. Reflash needed (firmware G-code generation and the /app/ bundle changed). SW cutter-offline-v107k-20261216.

## v107l: explicit script API — load() is import (reflash + app update)
- Script globals are only `load` and `print`. A script's return value is its default export; `load(path)` returns it. Site libraries (es6/site.js): `blocks` (seg, turn, ah, seq/cat, repeat/loop, scale, offset, helix, paint, slice, reverse, mirror, orbit, circle, nearest, line, biarc, ata, ataArcs, asPose, asBlock, placeat, place, arrange, stack, centroid, scaleToArea, centerOn, plateCenter, deg, Block), `spoke` (spokeMesh, SpokeMesh), `gcode` (printer, gcode, gcodeStats), `geom`, `brickwork` (unchanged).
- Resolution: site library, Examples/... (read-only, never stale), then DrawingRepl.source(path) (app: user script by name, then device copy; board: flash script store). Cache entry = {value, hash of source, deps}; re-run when the hash or a dependency changed. An Editor run is cached too. Cycle → "load cycle: a → b → a".
- UI functions are one object: `render2D(ui)`, `render3D(ui, p)`, body parameter `ui` (undefined on the board): show, show3D, showGcode, size, clear, shown, help, form, downloadGcode, tube.
- Removed store/define/ref/forget/resetStore/list/which/script, the quiet run mode, the app's _import/_stale/importFromDevice, the Ref block, the board's stream/downloadGcode/show3D print paths. Objects panel lists loaded scripts; "Clear store" is "Clear loaded". Mirror (syncLines) uses the same source hook.
- All Examples and button scripts converted; buildPlate loads HotendPrimer from Examples/hotendPrimer (also on the board). G-code byte-identical to v107k for every printable example (star 6df3a793, buildPlate 6c30620c, duck a3f28c7a, hotendPrimer 5379bc14, spokeCam 46b73e3d, helixDuck f39de378) in Node and xst_instr; 2D views identical.
- Tests: host Node tests (test-job 11, test-place 72), headless Chrome (all Examples, load of Examples/buildPlate from a user script, re-run only after a source change, cycle error, Richard's cam plate), same in the built /app/ bundle. SW cutter-offline-v107l-20261216.

## v107m: Pose class, fewer allocations in interface / spoke mesh (reflash)
- es6/blocks.js: new plain `Pose` class (x, y, th, z) with `init()` (zero / copy a Pose, array or {dx, dy, dtheta, dz} / positional), `add(b)` (compose; reads b into locals first, so p.add(p) is safe) and `addArc(s, dtheta, dz)`. Internal `ifaceInto(ctx, out)` writes the interface into a Pose; `interface(ctx)` still returns [dx, dy, dtheta, dz]. Seq, Slice, poseAt, Orbit and the wrappers compose into recycled Poses instead of allocating {dx, dy, dtheta, dz} per compose. Scratch Poses and ctx copies live in small stacks indexed by call depth, created on first use (no mutable module-level objects; preload-safe).
- Scale / Mirror / Reverse / Offset / Paint: length, area, arcCount, bound and arcs use a recycled normalized ctx copy (borrowCtx) instead of `{ ...c, ... }` spreads. Public `interface(ctx)` / `length(ctx)` hand the subclasses an owned normalized copy.
- es6/spoke-mesh.js: each outline gets a walker (one reused Slice + accumulated Pose) created inside `SpokeMesh.arcs()`; a spoke pose steps from the previous spoke position instead of a new Slice(outline, 0, s) from 0; `_outline` reuses the walker Slice; `_spoke` reuses its arc buffer.
- Node bench (median of 3, streaming through job-cursor + gcode-ring): CamPlate H=10 about 93 -> 60 ms, minor GCs 40 -> 14, sampled allocation about 10.1 -> 3.6 KB/line; buildPlate about 57 -> 53 ms, GCs 7 -> 7, about 480 -> 460 B/line.
- G-code byte-identical to v107l (Node and xst_instr): hotendPrimer 5379bc14, duck/spinePrint a3f28c7a, starCutter 6df3a793, buildPlate 6c30620c, spokeCam 46b73e3d, helixDuck f39de378, CamPlate (primer first) H=10 87514c08 (17,609 lines). 2D views: same paths within 3e-14 (last-bit float differences). Host Node tests pass. SW cutter-offline-v107m-20261217. Not yet run on the board.

## v108: placeat composition, pose patterns, Block chain methods (reflash)

* es6/blocks.js `placeat(poses, block)`: one pose (Pose or [x, y, θ, z?]) records at ∘ start(block) as before; the single pen-up travel is still emitted by the enclosing seq at walk time from the tracked head pose (v107k: no initial origin move, no repeated identical moves). Nested `placeat(P, placeat(S, b))` collapses at construction to `placeat(P ∘ S, b)`; placing a seq made only of placeats (a sub-assembly) composes P into each copy. `startPoseOf(PlaceAt)` is its placed start. poses may also be an array of poses, a reusable iterable, or a function returning one (several poses → seq of placed copies); a one-shot iterator (generator object) throws TypeError. No startat, no travel merging.
* New pose patterns, exported from blocks.js and load("blocks"): `grid(nx, ny, dx, dy)` (serpentine rows), `hexGrid(n, pitch)` (n rings around the centre, 1 + 3n(n+1) poses), `ring(n, R, {rotate})` (rotate true = heading outward, a number = outward + that heading in radians).
* Block chain methods, returning new blocks: `.placeat(poses)`, `.addmirror()` = seq(b, reverse(mirror(b))), `.repeat(n)`, `.reverse()`, `.mirror(axisDeg)`, `.pipe(f, ...args)`. Free functions stay.
* New Example `Examples/roundedRectCutter`: quarter outline closed with `seq(quarter, quarter.reverse()).repeat(2)`, cookieCutter, four copies with `cutter.placeat(grid(2, 2, 80, 80)).placeat([60, 60, 0])`. Node: 33,793 lines, 1,093,291 bytes, fnv1a32 d031e4a8.
* G-code vs v107m: hotendPrimer 5379bc14, duck a3f28c7a, star 6df3a793, helixDuck f39de378, spokeCam 46b73e3d, CamPlate 836e5713 unchanged. buildPlate changed 6c30620c → 4990e369 (54,463 → 54,462 lines): the primer inside the placed duck sub-assembly is now reached by one travel straight to the primer start (52, 93) instead of a travel to the duck origin (52, 100) plus the primer's own start move; the rest of the file is identical.
* Tests: new esp32-stream/host/test-v108.js (59 checks); es6-cb/run-node.sh, run-xs.sh and all host test-*.js pass. Firmware JS changed (es6/blocks.js, es6/site.js, es6/drawing-repl.js with the new Example in flash): reflash needed. SW `cutter-offline-v108-20261217`.

## v108a: reusable Ata block for SpokeMesh (reflash)
* New class Ata extends Seq in es6/blocks.js: 3 pre-allocated Arcs, init(from, to, r0, r1, rt, extra) rewrites them in place and returns the Ata (or a Paint of it when extra sets paint, like ata()). children is an alias of items. The ata geometry moved from connector.js into blocks.js and now writes straight into those Arcs (no temporary arc arrays or result objects); ata(...) = new Ata().init(...). ataArcs() now goes through ata() for every case. Ata exported from blocks.js and load("blocks").
* SpokeMesh.arcs() creates one Ata and _spoke() calls spoke.init(from, to, r0, r1, Infinity) and reads the 3 Arcs directly, instead of a new ata() block (Seq + 3 Arcs) and the arcBuf copy per spoke. Zero (0, 0) arcs are skipped.
* Behaviour note: ata() now always returns 3 arcs; cases that used to return fewer (e.g. a zero-length line: 1 hinge arc) are padded with (0, 0) arcs, which emit nothing.
* Node CamPlate H=10 (median of 3): stream about 55.8 -> 52.7 ms, minor GCs 14 -> 12, sampled allocation about 3.64 -> 3.15 KB/line.
* G-code byte-identical to v108: CamPlate 87514c08, buildPlate 4990e369, spokeCam 46b73e3d, roundedRectCutter d031e4a8, starCutter 6df3a793, duckCookieCutter a3f28c7a, hotendPrimer 5379bc14, helixDuck f39de378. test-v108.js 69 checks; es6-cb/run-node.sh, run-xs.sh (xst64 + xst_instr) and all host test-*.js pass. Firmware JS changed (blocks.js, connector.js, site.js, spoke-mesh.js): reflash needed. SW cutter-offline-v108a-20261217.

## v108b: fix .addmirror(), guard scaleToArea
* Block.prototype.addmirror() is now seq(b, reverse(b)) instead of seq(b, reverse(mirror(b))). reverse(b) is b mirrored across the plane perpendicular to its end heading, so b.addmirror() closes a half outline into a symmetric one (ata(...).addmirror().repeat(n) is a star). The old version flipped the angle signs, so the turns cancelled and the outline had zero area, which made cookieCutter scale it by ~1e8 and crash Safari.
* scaleToArea (es6/place.js) now checks the outline first: it throws RangeError "scaleToArea: outline is not closed (gap X mm)" when the distance from the end point back to the start (hypot of interface() x, y) is more than max(1e-3, 1e-6 * length) mm. Largest gap among the example outlines: the cam inner line in spokeCam, 1.4e-5 mm; duck, star, rounded rectangle, star6, helixDuck and the cam outer line close to within 3e-14 mm.
* scaleToArea also throws RangeError "scaleToArea: outline area is near zero" when |area| <= 1e-9, instead of scaling by a huge factor. Behaviour change: an exactly zero area used to return the block unscaled.
* Examples/starCutter, Examples/buildPlate (starOutline) and Examples/roundedRectCutter now use .addmirror().repeat(n).
* G-code byte-identical to v108a. Firmware JS changed (blocks.js, place.js, drawing-repl.js): reflash needed. SW cutter-offline-v108b-20261218.

## v108c: BulgePolyline, CXF glyph "b", fill holes in 2D
* es6/blocks.js: new class BulgePolyline (flat [x, y, bulge, ...] or [[x, y, b?], ...], { closed }). Bulge b = tan(turn / 4), positive = CCW. It yields one arc per segment and a hinge at each corner (closed: also the closing corner), computed on the fly without Arc objects. Its frame starts at the first vertex along the first segment's start tangent; startPose = [x0, y0, th0] for placeat(startPose, poly). Under ctx.reverse the rows play last to first unchanged, like Seq; mirror / scale / offset go through emitArc, so it matches an equivalent Seq of Arcs (checked for rows, length, area, interface, bound, arcCount, slice).
* reverseBulges(v): reverses a closed loop's winding in (x, y): vertices last to first, bulge of edge i -> i+1 negated onto the reversed edge.
* cxfGlyph(text, { ccw = true }): parses QCAD CXF: PLC (closed bulge polyline), PL (open), L x1,y1,x2,y2, A (CCW) and AR (CW) arcs cx,cy,r,a1,a2 in degrees; skips [code] headers, # comments and blank lines. If the closed loop with the largest |area| is CW, all closed loops are reversed, so the outer loop is CCW and holes CW. Each part is placed with placeat; returns seq(...) or the single placed part.
* es6/site.js: BulgePolyline and cxfGlyph exported from load("blocks").
* es6/drawing-ui.js fillPass: pen-up moves no longer end the fill path; the next pen-down arc starts a new subpath with moveTo. ctx.fill() runs only when a pen-down arc changes the fill colour (or becomes unfilled) and at the end. Opposite-wound holes (glyph "b") are punched out by the nonzero fill rule.
* New Examples/cxfBrickwork: Richard's CXF "b" (wall 0.25 units) scaled by 2.4 -> 0.6 mm wall. Net area 5.5174 units^2 = 31.780 mm^2. Default brickwork (hl 0.2, wmin 0.5, wmax 1.0): 220 bricks in 108 layers, 42 one-span layers and 66 two-span layers (where the hole cuts the bowl), 0 unmatched cuts, narrowest brick 0.537 mm. render2D shows the filled b and brickPreview(b) side by side.
* test-v108.js: 105 checks. Firmware JS changed (blocks.js, site.js, drawing-ui.js, drawing-repl.js): reflash needed. SW cutter-offline-v108c-20261218.

## v108d: nonzero winding in brickwork, cxfGlyph verbatim, .addreverse()
* es6/brickwork.js spansAt: the leapfrog pairing is replaced by the nonzero winding count (as Canvas ctx.fill() and CXF use). The two min-heaps stay: enters (edge points down, +1) and leaves (edge points up, -1). The smallest x of either heap is popped, all cuts within 1e-9 of it are applied together, a span starts where the winding count leaves 0 and ends where it returns to 0; spans shorter than 1e-9 are dropped. stats.unmatched += |winding count| if it is not 0 at the end of the scanline. Outer loops may be CW or CCW as long as holes wind the opposite way, and CW and CCW islands may share a scanline.
* spansAt closes open subpaths implicitly, like Canvas fill: a jump between pen-down rows (pen-up travel) ends a subpath; if its end is more than 1e-9 from its start, the straight closing segment is cut too.
* es6/blocks.js: cxfGlyph(text) no longer takes { ccw } and never reverses loops; CXF loops pass through as written. reverseBulges stays exported.
* Block.prototype.addmirror renamed to .addreverse() (still seq(b, reverse(b)); reversing keeps the winding sense, mirroring flips it). Examples/starCutter, Examples/buildPlate and Examples/roundedRectCutter use .addreverse().
* Examples/cxfBrickwork: the "b" is used as written (outer CW, hole CCW): still 220 bricks in 108 layers (42 one-span, 66 two-span), 0 unmatched cuts, narrowest brick 0.537 mm. Note: the glyph's area() is now -29.980 mm^2 (was +31.780 mm^2); the signed loop areas sum to -5.205 units^2 = -29.980 mm^2, and the old +31.780 included +0.3125 units^2 from the pen-up travel between the reversed loops.
* test-v108.js: 111 checks (verbatim "b" winding, mixed CW/CCW islands, touching squares, open 3-sided rectangle closed implicitly). G-code byte-identical to v108c. Firmware JS changed (brickwork.js, blocks.js, drawing-repl.js): reflash needed. SW cutter-offline-v108d-20261219.

## v108e: new rail / editor icons, Examples/Icons, Download G-code settings dialog, dialog button colour
* es6/rail-icons.js rewritten: the 10 side-rail icons (files, filesOpen, editor, log, objects, preview, preview3d, printer, hideLeft, hideRight) and the 3 editor-bar icons (send, download, simulate, exported as ED_ICON) are blocks built from seq / seg / turn with separate strokes placed by placeat. New strokesOf(block, opts) walks block.arcs() like the 2D preview, tracks the pose, and starts a new stroke after every pen-up travel (extra.width === 0), so placeat jumps draw no connecting line. arcs() turns are radians; the turtle strokes of tool-icons are degrees, so strokesOf converts them. drawingToSvg draws the strokes as exact SVG arcs.
* drawing_anyui_main.js: the editor-bar buttons use ED_ICON from es6/rail-icons.js instead of inline SVG strings.
* New es6/icon-examples.js (app only): Examples/Icons/railIcons holds the icon source (helpers poly / rpoly / circle / bulges, the 13 icon blocks) and shows them in the 2D preview (rail icons in the top row, editor-bar icons below). drawing_anyui_main.js adds it to EXAMPLES, so es6/drawing-repl.js (in the ESP32 flash) is unchanged. The Files tree now shows Examples subfolders as branches. Existing examples are not moved or removed.
* Download G-code (editor bar) opens the printer settings dialog first, the same dialog as Send job (title "Download G-code: printer settings"); the G-code uses the confirmed settings, and Cancel cancels the download.
* drawing_anyui.css: anyui/anyui.css loads after it and paints every button / input / select / textarea white but sets no text colour, so the text colour was the browser default. On a device in dark mode that default is light, which gives light text on white (the plain-white OK button of the dialogs). Fix: html.drawing-anyui gets color-scheme: light, and html.drawing-anyui button/input/select/textarea get color #2a241c. The rail buttons keep their own colours (more specific selectors).
* test-v108.js: 145 checks (strokesOf splits at placeat, stroke counts of the 13 icons, RAIL / ED_ICON, Examples/Icons/railIcons runs). G-code of the printable examples byte-identical to v108d (Node). No firmware JS changed: no reflash needed (the /app/ bundle on the board only changes after a reflash). SW cutter-offline-v108e-20261220.
## v108f: read-only Examples, printable buttons in the 3D toolbar, 3D camera from the south / straight down, two-finger zoom + pan
* Read-only Examples: es6/drawing-ui.js renderScript honours model "readOnly" (textarea.readOnly, so scrolling, selecting and copying still work). drawing_anyui_main.js sets it while a built-in Example is open (Device/ scripts stay editable, they can be saved back with To device). An edit attempt (beforeinput, paste, cut, drop, or a non-navigation / non-Ctrl/Cmd keydown; at most one report per 800 ms) sends "editAttempt": the dialog "Examples is read-only ... Save a copy to edit it?" offers Save copy, which asks for the name as before and opens the editable copy. Cancel leaves the Example unchanged. Because nothing can be typed into an Example, switching away no longer shows the "Save a copy of your edits, or discard them?" dialog.
* 3D Preview toolbar: btn3dSend / btn3dDownload / btn3dSimulate (ED_ICON send / download / simulate) after Settings / G-code / Clear, shown when the current script is printable (same printable registry as the editor bar, updated by updateEditorHead) and calling sendJob(), downloadScriptGcode() (printer settings dialog first) and simulateScript().
* 3D camera (es6/preview3d.js): default view from the south, azim -80 deg, elev 28 deg (eye at -y, slightly right; +x right, +y away). Elevation clamp +-1.2 rad replaced by +-90 deg. M4.camMat already uses the analytic spherical basis (right = (-sin az, cos az, 0), up = (-cos az sin el, -sin az sin el, cos el)), so looking straight down / up has no gimbal lock; new exports cameraBasis(azim, elev), DEFAULT_AZIM, DEFAULT_ELEV.
* 3D touch: the canvas listened to pointer events (orbit) and touchmove (pinch) at the same time, so a two-finger pinch also orbited and mixed up the fingers. Now pointer events only, pointers tracked by id: 1 pointer orbits, 2 pointers pinch-zoom and pan (never orbit). Pan moves the target along camera right / up by the midpoint movement, scaled so the plate follows the fingers. Adding or lifting a pointer re-anchors the gesture, so going from 2 to 1 finger does not jump. touch-action: none was already set. Wheel zoom unchanged.
* test-v108.js: 540 checks (camera basis at el = +-90 deg and near: finite, unit, orthogonal, equals M4.camMat, continuous through the poles; top view +x right / +y up; south default; pointer-only handlers; toolbar wiring; read-only wiring). G-code of the printable examples identical to v108e (Node). Headless Chrome: default camera az -80; 3D toolbar shows the three buttons for a printable script; top-down view renders; synthetic two-finger pinch zoomed and panned without changing az / el; one-finger drag reached el 90; Example textarea readOnly, typing / Backspace offers Save copy, Cancel keeps it, Save copy opens editable starCopy, switching away from an untouched Example shows no dialog. No firmware JS changed: no reflash needed (the /app/ bundle on the board only changes after a reflash). SW cutter-offline-v108f-20261220.
* Next: Gallery instead of Objects (v108g?), lod for render3D, Examples reorganisation (Examples/CookieCutters with Outlines / CrossSections, outlines from Notebooks/cookiecutter_marimo.py).

## v108g: Gallery replaces Objects
* Rail: the Objects button / panel is now Gallery (tooltip "Gallery"). New 2 x 2 grid icon gallery in es6/rail-icons.js (RAIL.gallery, replaces RAIL.objects); Examples/Icons/railIcons (es6/icon-examples.js) shows the same icon. A saved layout with "objects" opens Gallery. The Objects view (renderObjects, ObjectsWidget) and its "Clear loaded" button are removed; repl.namedList() stays.
* Gallery view (es6/drawing-ui.js renderGallery, es6/drawing-ui-cls.js GalleryWidget): folder mode like Files (.. up row, subfolders, thumbnail cards of the items in the current folder). The card shows the thumbnail with a faint small name; the full path is the tooltip. Folders without registered items (recursively) are hidden. Empty state: "No gallery objects yet ...".
* Registration (new app-only es6/gallery.js + drawing_anyui_main.js): after a run (repl.onResult, which also covers scripts it load()ed) every cached result in repl.modules that opts in is registered: gallery: true or a renderGalleryPreview function, unless gallery === false. A re-run without opt-in removes the entry; deleted / trashed paths and paths that no longer exist are dropped. Opening the Gallery or a folder never runs a script.
* Thumbnails: renderGalleryPreview(ui) -> render2D(ui) -> render3D(ui, p) (then print3D). Rendered with a capturing ui: ui.show collects blocks for a 2D SVG thumbnail (usesToSvgStrokes splits at pen-up travels), ui.show3D / showGcode capture a mesh drawn by an offscreen PathView (180 x 135, default south view) to a PNG. The visible 2D / 3D views and repl.uses are not touched. Stored as { path: { thumb, updatedAt, hash } } in localStorage "cutter.gallery"; on quota errors the oldest thumbnail is dropped.
* Gallery pick: makes the script current without opening the Editor if it is closed (openExample / openEditor with reveal = false; an open Editor shows the picked script), opens 3D Preview and runs it (render3D, else print3D); updateEditorHead() updates the 3D toolbar send / download / simulate buttons.
* Examples/buildPlate (the ready-to-print plate with the hotend primer) returns gallery: true.
* test-v108.js: 561 checks (gallery icon, opt-in / gallery: false, fallback order, folder listing / empty-folder hiding, pruning, buildPlate registration, wiring). G-code of the printable examples byte-identical to v108f (Node). Headless Chrome: run buildPlate -> Gallery shows Examples -> buildPlate card with duck + star thumbnail; survives reload without running a script; with the Editor closed, clicking the card opened 3D Preview with the plate, Editor stayed closed, 3D toolbar showed send / download / simulate; opening the Editor afterwards showed Examples/buildPlate. drawing-repl.js changed only by the gallery: true line (ignored by the board): no reflash needed for the firmware. SW cutter-offline-v108g-20261220.
* Next: lod for render3D (v108h?), Examples reorganisation (Examples/CookieCutters with Outlines / CrossSections, outlines from Notebooks/cookiecutter_marimo.py).

## v108h: render3D LOD modes (Full / Lines / Surface)
* New app-only es6/lod-mesh.js (not in ESP32 flash): meshForLod(block, opts, lodArg) with three modes:
  * "full": existing bead-by-bead tubeMesh (unchanged).
  * "lines": color-coded GL_LINES centerline — travel moves (width === 0) in sky blue, wipe moves (width > 0, hl === 0) in warm orange, and normal extrusions in warm ivory with brightness scaled by bead cross-sectional area (width * hl).
  * "surface": fast simplified outer-surface 3D shell walking Seq / PlaceAt / Stack trees — sweeps the cross-section outer envelope around the outline for SpineBrickwork and tapered walls for Helix blades, extrudes inner/outer walls + ear-clipped top/bottom ring caps for SpokeMesh (skipping internal spokes), and falls back to centerline strokes for non-solid blocks (e.g. HotendPrimer).
  * Benchmarks: Examples/buildPlate drops from 425,608 tris (170.9 ms) to 11,908 tris (10.6 ms); Examples/spokeCam drops from 138,752 tris (107.4 ms) to 212 tris (2.6 ms).
* es6/preview3d.js: PathView supports GL_LINES meshes (with Z-clip and Print Sim drawCount) and hybrid surface + fallback-line meshes.
* drawing_anyui_main.js & es6/drawing-ui-cls.js: compact LOD selector (Full / Lines / Surface) in the 3D Preview toolbar (persisted in session, re-renders the active 3D block immediately); repl.ui() wrapped in the app so ui.show3D(b, opts, lodArg) respects opts.lod or the toolbar LOD without modifying ESP32 firmware files; Gallery 3D thumbnails default to "surface" LOD.
* test-v108.js: 583 checks passed. G-code identical to v108g. No firmware JS changed: no reflash needed. SW cutter-offline-v108h-20261220.

## v108i: SpokeMesh smooth surface normals, modular Examples/CookieCutters, Files toolbar cleanup
* SpokeMesh surface LOD (`es6/lod-mesh.js`): uses the printed-part `tol` (`p.tol > 0 ? p.tol : 0.05`) instead of clamping up to `0.12`, and replaces flat wall quads with `addSmoothVerticalWall` emitting smooth per-vertex horizontal normals `(nx, ny, 0)` (creased only at sharp 2D outline corners, `dot < 0.85`) while keeping separate `(0, 0, ±1)` top/bottom cap vertices so 90° edges stay crisp.
* Modular `Examples/CookieCutters` (`es6/drawing-repl.js`):
  * `Examples/CookieCutters/Outlines/`: `circle`, `scalloped`, `heart`, `star`, `duck`, `tree` (ported from `Notebooks/cookiecutter_marimo.py` with exact symmetric closure for `heart` and `tree`), and `roundedRect`.
  * `Examples/CookieCutters/CrossSections/standard`: shared brickwork spine cross-section (`standardCross`), `makeCutter` (attaching centroid-aligned `.preview` outline), and `PRINTER` defaults.
  * `Examples/CookieCutters/`: 7 ready-to-print plates (`gallery: true`, with `HotendPrimer` and fast placed-outline `render2D`): `duckPlate`, `starPlate`, `heartPlate`, `treePlate`, `scallopedPlate`, `roundedRectPlate`, `mixedPlate`.
  * Kept `Examples/hotendPrimer`, `Examples/spokeCam`, `Examples/cxfBrickwork`, and app-only `Examples/Icons/railIcons`. Removed 12 redundant/early examples (`spoke`, `star6`, `slice`, `print`, `geom`, `helixDuck`, `spineBrickwork`, `spinePrint`, `duckCookieCutter`, `starCutter`, `roundedRectCutter`, `buildPlate`). Fresh launches default to `mixedPlate`.
* Files toolbar cleanup (`drawing_anyui_main.js`): removed the old example-launcher buttons (`Spoke`, `Star6`, `Slice`, `Print`) and the `Refresh` (`btnDevScripts`) button; `Empty trash` now shows only when `trash` is open; replaced the Device-only `Delete` button in the Files toolbar with a contextual `Delete` that appears only when a deletable user script/folder (moves to `trash/`) or `Device/` script (confirms board delete) is selected and is hidden on `Examples/`.
* Tests & checks: `test-v108.js` (649 checks), `test-job.js` (11 tests), `test-place.js` (72 checks), `test-app-route.js`, and all remaining host tests pass. Headless Chrome verified smooth Phong shading + crisp 90° edges on `Examples/spokeCam` in `Surface` LOD, cleaned Files toolbar, and `Examples/CookieCutters` tree.
* ESP32 flash note: `es6/drawing-repl.js` is bundled into the ESP32 firmware, so reflash the board if you want jobs sent directly to the ESP32 to `load("Examples/CookieCutters/...")` from flash (the browser app works immediately without reflashing). SW `cutter-offline-v108i-20261220`.

## v108l: heart / tree rotated outside the loop, stray "Arc" toolbar removed
* Heart / Tree mirrored in Full mode and simulation: the v108j fix put seq(seg(0, 180 * deg), ...) inside heartOutline() / treeOutline(), so every lap started 180 deg flipped (heading 540 deg per lap). The turn is removed; both outlines close at (0, 0) with heading 360 deg. They are rotated upright outside the loop with placeat([100, 100, Math.PI], cutter) in heartPlate / treePlate (plate and render2D), and Outlines/heart / Outlines/tree render2D shows placeat([0, 0, Math.PI], outline). mixedPlate is duck + star only, unchanged.
* heartPlate G-code box Y 61.60..126.12 (64.52 mm tall, was 112.68); treePlate Y 69.02..144.73 (75.71 mm tall, was 147.12).
* drawing_anyui_main.js: removed the "Arc" title and the empty top toolbar HBox; the root is just the stage row. The unused .toolbar-title CSS stays (harmless).
* Tests: test-v108.js 757 checks (v108j upright checks now look at the rotated render2D output; v108k SW check accepts later versions). SW cutter-offline-v108l-20261220. drawing-repl.js changed: reflash only if board jobs must load the new Examples from flash.

## v108k: Surface as default 3D LOD, specular from above, spokeCamPlate primer closer
* Default 3D LOD is now "surface" (drawing_anyui_main.js initialLod, Preview3dWidget default). Full and Lines stay in the toolbar dropdown. The LOD choice is now saved with the session (saveSession / loadSession in es6/drawing-repl.js; persist() already passed it but it was never stored), so a saved Full or Lines choice is kept on reload. meshForLod / normalizeLod defaults are unchanged.
* Specular from above: the Phong light is vec3(0.3, 0.4, 0.8) + 0.5 * V, i.e. above the plate. On a vertical wall the reflected ray R = reflect(-L, N) points downward (R.z = -L.z), so highlights showed when looking from below. The specular light base is mirrored across the build plate: vec3(0.3, 0.4, -0.8) + 0.5 * V. Viewing from elevation +e now gives exactly the vertical-wall highlight the old shader gave from -e. Diffuse / normal colours and the flat shader are unchanged; the top-face highlights move as the mirror implies (slanted upward faces that were shiny from above are now shiny from below).
* Examples/spokeCamPlate: hotend primer moved from (150, 100) to (115, 100), 20 mm centre-to-centre right of the cam at (95, 100). Bead-centre boxes: cam x 85.5..104.5, primer x 108.52..122.0; nearest extruded points 4.02 mm apart (about 3 mm between bead edges). The cam prints first and starts at its bottom (about (95.7, 90.5)); left and right are equally close to that start, so the primer stays on the right.
* Tests: test-v108.js 700 checks. SW cutter-offline-v108k-20261220. drawing-repl.js changed (session lod, spokeCamPlate): reflash only if board jobs must load the new Examples from flash.

## v108j: first-run Gallery + 3D, upright Tree / Heart, outward Full normals, spokeCamPlate
* First run (drawing_anyui_main.js): when nothing is stored yet (fresh install / private mode), the left side opens Gallery in Examples/CookieCutters, the right side opens 3D Preview with Examples/CookieCutters/mixedPlate, and the Editor stays closed. Later visits restore the saved layout.
* Gallery seeding: the built-in read-only Examples are run once in a separate headless DrawingRepl and every result that opts in (gallery: true or renderGalleryPreview) is registered with its thumbnail. The key of the Examples sources (examplesSeedKey in es6/gallery.js) is stored in localStorage "cutter.gallerySeed"; seeding runs again only when that key changes. Examples entries that were removed or no longer opt in are dropped; user-script entries are kept. Thumbnails are published one by one, yielding to the UI between them.
* Tree / Heart upside-down: the marimo segments draw the heart point-up and the tree tip-down when started at heading 0. Both stay CCW; winding was not the cause. Both outline functions now start with a 180 deg turn (seq(seg(0, 180 * deg), ...)), so the heart point and the tree base are at the bottom. G-code of heartPlate and treePlate changes (rotated path, same shape); the other plates are unchanged.
* Full vs Surface normal colours: in the Full tube mesh (loft in es6/gcode.js) the face normal was computed for the vertex order (a, b, c), but the triangles are emitted as (a, c, b), so every stored normal pointed inward (top -z yellowish, bottom +z bluish, specular on the wrong side). It is now computed in the emitted order, so Full matches Surface: top +z blue-ish, bottom -z yellow-ish, outward walls, specular on the lit side. Surface (es6/lod-mesh.js) was already correct and is unchanged. The shaders are unchanged.
* New Examples/spokeCamPlate: loads Examples/spokeCam and Examples/hotendPrimer, places the cam at (95, 100) with the primer beside it at (150, 100); gallery: true; renderGalleryPreview(ui) calls ui.show3D(mesh, { lod: "surface" }) for a 3D Surface thumbnail of the cam. Examples/spokeCam is kept as the part script.
* Tests: test-v108.js 683 checks. SW cutter-offline-v108j-20261220. drawing-repl.js changed (outlines, new plate): reflash only if board jobs must load the new Examples from flash.

## v108m: ISO 3098/1 Lettering B text and dimensions for 2D previews (app only)
* New es6/shp-font.js: parseShp() reads AutoCAD .shp fonts (codes 0, 1, 2, 8, 9, 10 octant arcs, 12/13 bulge arcs, 14 vertical-only skip; numbers with a leading 0 are octal). The ISO 3098/1 Lettering B source (99 glyphs) is embedded. Each glyph becomes a blocks.js block that ends at (advance, 0), heading 0, so glyphs chain along the baseline.
* drawing_anyui_main.js registers it as load("font"): { text, dim, measureText, parseShp }. site.js and drawing-repl.js are unchanged, so nothing is added to the ESP32 flash.
* text(str, { height = 5, align = left|center|right, valign = baseline|bottom|middle|top, lineSpacing = 1.8, tracking = 0 }) returns a block; height is the cap height in mm; "\n" starts a new line. measureText(str, opts) returns { width, height, xMin, xMax, yMin, yMax }.
* Symbols: ° ± Ø ø, minus U+2212 / en / em dash → "-", ß drawn in the same style. Accents: the string is normalized to NFD; combining grave, acute, circumflex, tilde, diaeresis, ring (and cedilla below) are centred over the base letter's ink and placed above its top (ï / í use a dotless i, j likewise). The advance is unchanged.
* dim(p0, p1, label?, { offset = 8, textHeight = 3.5, extGap = 1, extOver = 2, arrowL = 3, arrowW = 1, decimals = 1, unit = "" }): extension lines, dimension line with open arrowheads, label centred above the line (default the distance); vertical labels read from the right.
* New app-only Examples/isoText (listed in Files under Examples, not in the Gallery): alphabet, digits, punctuation, Ø ± °, accented words, a dimensioned 60 x 30 rectangle and Ø24 circle.
* Tests: test-v108.js 851 checks. SW cutter-offline-v108m-20261221 (also precaches shp-font.js, icon-examples.js, site.js). App only: no ESP32 reflash needed.

## v108n: Norm Stroke bulge font (ISO 3098 Type B) with Greek and math symbols (app only)
* es6/shp-font.js now uses the compact bulge table NORM_STROKE instead of the AutoCAD .shp source: glyphs from font/NormStroke.svg of octycs/norm-stroke (CC0 1.0, ISO 3098 Type B), one line per glyph "char advance subpath | subpath", vertices "x,y" separated by ";", "x,y,Abulge" = arc leaving that vertex, bulge = tan(sweep/4). Grid: baseline 0, x-height 12, cap height 18, descenders to -6; height / 18 scales to mm. Each arc is one seg(length, sweep), never split into small lines. Comments in the file explain the format, grid, bulge and NFD accents.
* 189 glyphs + 13 combining marks, table 9039 bytes (the v108m .shp source was about 11 KB for ASCII only): all printable ASCII (space, ^ ` | ; ^ ` | and ° are drawn in the same style because NormStroke has no glyphs for them), Latin specials ß Æ æ œ Ð ð þ ł Ħ ħ ŋ º ¢ £ ¥ © ® « », all 48 Greek letters, math / drafting symbols ± × ÷ ≡ ≤ ≥ ≠ ≈ ∑ ∫ √ ∞ ∅ ∡ ⊳ ⊲ ≙ □ ⋂ ℄ ↷ ₧. The .shp parser parseShp was removed; load("font") = { text, dim, measureText }.
* Accents: NFD splits accented letters into base + combining mark (grave, acute, circumflex, tilde, macron, breve, dot above, diaeresis, ring, double acute, caron, cedilla, ogonek); marks are centred over the base letter, i / j lose their dot. The tilde is NormStroke's full S-wave (up at both ends), which fixes ñ Ñ ã õ. ß comes from NormStroke. ≠ stays its own glyph (NFD would split it).
* Arc directions were checked against the SVG arc flags geometrically (all 241 arcs of the 185 converted glyphs within 0.008 grid units of the SVG arcs) and visually.
* Examples/isoText: ASCII + digits + punctuation, accented Latin and specials, Greek upper / lower case, math symbols, "θ = 2πr, Δx ≤ ±0.1", dimensioned 60 x 30 rectangle and Ø24 circle. Still app-only, not in the Gallery.
* Tests: test-v108.js 885 checks. SW cutter-offline-v108n-20261221. App only: no ESP32 reflash needed.


## v108o: atato / .ataTo(), football cookie cutter, canvas arc() in 2D, ISO labels on Gallery thumbnails (app only)
* es6/blocks.js: atato(to, r0, r1, rt, extra) is an AtaTo block: inside seq(...) the seq replaces it by ata(current pose, to, ...) from its running pose in the seq's own frame (starts at [0, 0, 0]); walked alone it connects [0, 0, 0] to to. b.ataTo(to, r0, r1, rt, extra) appends ata(b.interface(), to, ...). Both forms give identical arcs, also under reverse / addreverse / mirror. Exported by load("blocks"). No module-level state.
* Examples/CookieCutters/Outlines/football (lace seam + .ataTo([0, D, 180 deg], 30, 30, 3.5) + .addreverse(); a 3, d 25, D 28, r0 30, r1 30, rt 3.5) and Examples/CookieCutters/footballPlate (hotend primer centred inside, gallery: true).
* es6/drawing-ui.js: traceArc uses native ctx.arc instead of short line segments; turns over 180 deg are split into pieces of at most 180 deg so full circles never collapse; nearly straight / huge-radius arcs stay lines.
* Gallery: thumbnails carry the script name (file name without folder) as halo-stroked ISO 3098 text bottom-left (2D SVG thumbnails: paper halo + ink; 3D PNG thumbnails: dark halo + light ink). The caption line below each card is removed (title / alt keep the full path).
* Removed the duplicate trailing blocks that a second apply of v108n had appended to Progress.md, esp32-stream/README.md and drawing_anyui.css.
* Tests: test-v108.js 912 checks. SW cutter-offline-v108o-20261221. App only: no ESP32 reflash needed.

## v108p: ISO line width h / 10, Gallery label placement, Download app from GitHub Pages (app only)
* es6/shp-font.js: text(str, { ..., width = height / 10 }) draws with the ISO 3098 Type B line width d = h / 10 (5 mm → 0.5 mm, 7 mm → 0.7 mm); opts.width overrides it. Pen-down strokes carry { width }, pen-up travel moves keep { width: 0 } (invisible). Scale does not change widths. The 2D canvas already strokes with round caps / joins and uses the arc width in mm.
* dim(): extension lines, dimension line and arrowheads use textHeight / 20 (half the text line width, ISO 128); the label keeps textHeight / 10.
* Examples/isoText: adds "5 mm" and "7 mm" samples at the bottom so the proportional line width is visible.
* Gallery thumbnails: label line width h / 10 (was 0.09 h). 2D thumbnails: label stays bottom-left (paper halo + ink); the viewBox is shifted down by 9 % of its height, so the object moves up and leaves room for the label. 3D thumbnails (spokeCamPlate): label top-left, white with a dark halo.
* Download app: when window.CUTTER_APP_DOWNLOAD is not set (not the ESP32 /app/ route) and the page is http(s), the app sends HEAD ./index_drawing_anyui.html (cache no-store) at startup and shows the button only if it exists (GitHub Pages after the manual build action). sw.js never answers index_drawing_anyui.html from its cache, so a reload after the build sees the new file without a SW version change. The click fetches the file fresh and saves it as cutter-drawing.html (same name as on the ESP32) through a Blob URL.
* Primer first: Examples/spokeCamPlate now builds seq(placeat([115, 100, 0], primer), cam), so the hotend primer prints before the spoke cam (the other 8 plate examples already had the primer first).
* Uploaded G-code in 3D: after 3D → G-code upload, the 3D Play / Print Sim buttons (3D and Editor toolbars) and the Printer panel ▶ Run (App Sim) play the uploaded .gcode shown in the 3D view instead of generating the active script's G-code. The editor label then reads "<file> (uploaded G-code; script inactive)"; running a script, showing a script's 3D view, Clear or Mirror restores the script label.
* Tests: node host/test-v108.js --only v108p runs only the v108p checks (a few ms); without --only the full suite runs.
* Tests: test-v108.js 934 checks. SW cutter-offline-v108p-20261221. App only: no ESP32 reflash needed.

## v109: auto-helix brickwork, one-piece cookie-cutter cross-section, ToDos
* `SpineBrickwork` option `autoHelix: true` (default false = unchanged). Layers with one span no wider than wmax form single-walled runs; a run of at least `minHelixLayers` (3) layers is printed as a helix m·hl tall: entry turn (bead height 0 → hl while rising one layer), rising turns, flat closing turn at the top (hl → 0). The wall centre / width are sampled from `spansAt` at every offset step (step = Ln / (2 + φ) ≈ 0.276·Ln, so steps never line up vertically); offset changes are limited to hl per turn (45°) and bridged by a biarc across a ~3 mm gap, so the path stays arcs + lines, tangent-continuous. The wall is also checked 4× per layer (`helixSteps`); the helix ends at the layer boundary before the wall widens or splits.
* `onePieceCross()` / `onePieceCutter(outline, {autoHelix})`: spine + tapered blade (1.0 → 0.5 mm) as one cross-section. `flangedCross()`: base, leaning single wall, rim (brickwork → helix → brickwork).
* Gallery: `Examples/CookieCutters/CrossSections/onePiece`, `Examples/CookieCutters/autoHelixCutter` (duck, `autoHelix` switch), `Examples/CookieCutters/flangedRing`.
* ToDos: uploaded .gcode in 3D deselects the script and shows the first 80 lines of the file read-only, label `<file> (uploaded G-code)`; removed the leftover "Page" label; editor font `Menlo, ui-monospace, monospace`; ISO font: closed θ at U+03B8, open-loop ϑ at U+03D1, new final sigma ς U+03C2, φ unchanged.
* SW cutter-offline-v109-20261223. Tests: `node esp32-stream/host/test-v108.js --only v109`.

## v109a: auto-helix and Gallery fixes
* _helixAlong (and seamPose): a position within 1e-11 below an arc end or Ln now belongs to the next arc (Ln wraps to 0). Before, the lookup fell through to the last arc, which put heading changes into the duck helix about every 4 turns. Zero-length corner hinges are emitted once, like the brickwork beads. The duck blade (offset 0) gets no offset-step connectors.
* onePieceCutter attaches a centred cutter.preview; autoHelixCutter render2D uses it, so the 2D preview matches the 3D placement.
* flangedRing: ring centred at (100, 100); the ring hole (inner radius about 4.3 mm) is too small for the 7 mm primer, so the primer is at (128, 100) beside the ring, about 13 mm clear. render2D shows the 2D ringPreview + primer; renderGalleryPreview shows the ring in 3D (surface).
* New Gallery example Examples/CookieCutters/brickworkCutter: duck on the one-piece cross-section, all brickwork layers (autoHelix: false), primer first.
* SW cutter-offline-v109a-20261223. Tests: node esp32-stream/host/test-v108.js --only v109a.


## v109b: revolved helix, 3-part flanged ring, Block cleanups
* Removed autoHelix from SpineBrickwork (and _spans/_single/_wall/_helixRun/_arcsAuto/_bead/_endRun/_helixSection/_helixZ/_helixHl/_helixAlong), the autoHelix option of onePieceCutter, flangedCross, and Examples/CookieCutters/autoHelixCutter. onePieceCross, onePieceCutter (regular brickwork) and Examples/CookieCutters/brickworkCutter stay. seamPose no longer falls back silently to arc n-1: it takes the first arc containing the position, else the last arc with length.
* New RevolvedHelix / revolvedHelix(r, height, {hl=0.2, width=0.75, z0=0, speed}), r and width numbers or functions of absolute z. Single-wall helix on a surface of revolution centred at (0, 0), made of shifted half circles: the half circle from radius r0 to r1 has radius (r0+r1)/2 with its centre at ((r0-r1)/2, 0), so position and tangent match at every seam. Starts at (+r(z0), 0) heading +pi/2 (startPose). m = round(height/hl) layers, z1 = z0 + m*hl: entry turn (2 half turns, bead height 0 -> hl), 2*(m-1) rising half turns, flat closing turn at z1 (bead height hl -> 0). Rows use extra.dz; printInfo counts its volume from the rows. Exported from load("brickwork").
* Examples/CookieCutters/flangedRing moved to Examples/flangedRing and rebuilt from 3 stacked parts placed at (100, 100): brickwork bottom flange z 0..2 (cross-section x -3..3), revolvedHelix sleeve z 2..10 (cone radius R .. R+2, wall 0.9 -> 0.7 mm), brickwork top flange z 10..12 (z0 10, cross-section drawn at absolute y = z via a pen-up move). Primer first at (128, 100), about 16.7 mm clear. The plate places the 3 parts directly, because a seq of placeats placed again as a whole does not apply its .start / the outer placement correctly. ringPart (the 3 parts in the ring frame) is used for the 3D thumbnail.
* Block: _remember() removed; lazy per-instance caches _bound, _iface, _len, _area, _arcCount, filled only for the default context and never on frozen blocks; invalidate() clears them. Mirror.computeBound no longer flips cy a second time. Mirror, Scale, Seq and Repeat compose computeBound from their children's bound() when offset is 0 (Seq/Repeat bounds become slightly larger enclosing circles). Block.flatten() removed; turtlePath and drawing-repl flattenUse iterate arcs() and copy the rows.
* brickGenerator: the 6 stagger span arrays are gone; stagger uses the layer parity wantOdd = (k & 1) === 0 (even layers prefer an odd brick count). One scratch {cut, enter, leave, span} is reused across the layers' spansAt calls. Output differs only where the old rule compared with the overlapping span below (e.g. scaled "b" glyph: 220 -> 221 bricks).
* Removed unused exports ataArcsBuf (ata.js), ctxKey (blocks.js), emptyPath and evalTurtle (turtle-cmd.js). encloseCircles is now used by the composed bounds.
* Benchmark (area 2500, no primer, median of 3), XS arcs / G-code ms: duckPlate 26 / 214 -> 25 / 216; brickworkCutter 57 / 243 -> 54 / 241; flangedRing (old autoHelix) 56 / 105 -> new 3-part 7 / 58. XS live RAM unchanged (~0.65-0.67 MB).
* SW cutter-offline-v109b-20261224. Tests: node esp32-stream/host/test-v108.js --only v109b.

## v109c: spokeCam loops fix, RevolvedHelix surface mesh, flangedRing top flange support

* blocks.js: Slice and Ata override _cacheable() to return false (both are reused and mutated in place, e.g. spoke-mesh.js changes Slice.from / to), which fixes the v109b lazy _iface cache returning a stale interface. Examples/spokeCam and Examples/spokeCamPlate are back to 0 arcs turning > 180 deg (1089 in v109b).
* lod-mesh.js: "surface" LOD draws RevolvedHelix: the closed wall profile (r(z) +/- w(z)/2, z) is swept around the axis (rings every <= 0.5 mm in z). The axis centre is r(z0) to the left of the incoming start pose, so placed and unplaced sleeves line up with the spine flanges. Side normals follow the profile slope; top / bottom caps are flat (+z / -z). surfaceMesh(ringPart) fallback 0 (plate: only the primer lines).
* Examples/flangedRing: the top flange (z 10..14, z0 10) starts on the sleeve's top bead (offsets 1.65..2.35 at z 10) and flares at 45 deg to offsets -1..3 (outer reaches 3 at z 10.65, inner reaches -1 at z 12.65), then straight up to z 14. The spine mirrors the cross-section x, so the polygon is written with negated offsets. First layer at z 10.2 spans 1.55..2.45.
* SW cutter-offline-v109c-20261224. Tests: node esp32-stream/host/test-v108.js --only v109c.

## v110: parametric ThreadShell, side-rail Params pane, Examples/NutsAndBolts/threadShell

* brickwork.js: new ThreadShell / threadShell(opts) (also in load("brickwork")): single-wall thread shell centred like RevolvedHelix, startPose [rValley, 0, pi/2, z0]. Parameters: pitch 3, starts 1, leftHand false, rValley 8, rTip 10, valleyFlat 0.15, tipFlat 0.15 (fractions of the pitch; > 0.45 = mm), flankAngle 45 (from the radial direction: 45 = 45 deg overhang, 30 = ISO 60 deg), height 12, hl 0.2, width 0.75, z0 0, speed, p 1 (biarc). One thread wave spans dPhiWave = 2 pi / |hand*starts - hl/pitch| of bead rotation. The symmetric half wave (valley centre -> tip centre) is valley half flat (exact arc) + two biarcs through the flank midpoint (exact flank tangent) + tip half flat; the second half repeats it in reverse order. The half wave is computed once and repeated. If the straight flank needs more axial space than pitch/2*(1 - valleyFlat - tipFlat), its axial length is clamped (flankInfo()). Note: the defaults (pitch 3, depth 2, flats 0.15, 45 deg) are clamped: the 45 deg flank would need 2 mm but only 1.05 mm is available; pitch 6 keeps 45 deg. Entry / rising / closing turns as RevolvedHelix; arcs split at the turn boundaries by polar angle. printInfo counts its volume.
* lod-mesh.js: "surface" LOD draws ThreadShell: grid in phi and z of the profile r(phi, z) +/- width/2, side normals from the surface derivatives, flat top / bottom caps.
* App: new "Params" view on both side rails. A script result {params, build(values)} fills it with slider + number + unit (or checkbox) per parameter and a Reset button; changes call build(values) after ~80 ms and refresh the 2D / 3D preview and info. Values are kept until another script runs or Reset.
* Examples/NutsAndBolts/threadShell: gallery example with params + build for all thread parameters, primer beside it (>= 10 mm clearance), 2D preview and 3D Surface thumbnail.
* Benchmark (no primer, median of 3): threadShell XS arcs 2 ms, G-code 24 ms, live 642 KB; Node arcs 0.2 ms, G-code 3.2 ms (revolvedHelix r 9: XS 0 / 16 ms).
* SW cutter-offline-v110-20261224. Tests: node esp32-stream/host/test-v108.js --only v110.

## v110a (2026-12-24) — Helical twist-extrusion mesh, trait-synced Params controls, Copy & Add to Plate

- **Helical twist-extrusion `addThreadShellSurface` (`es6/lod-mesh.js`, `es6/brickwork.js`):** Computes the closed `z = 0, hl = 0` cross-section once from `ThreadShell._halfWave(2π / starts)`, offsets `±width/2` perpendicular to the 2D path, and twist-extrudes upward by `Δφ = ω·(z − z0)` (`ω = hand·2π / (starts·pitch)`) with shared vertices across rings and exact twisted side-wall vertex normals `N = normalize(Rz(a)·(ty, −tx, ω·(tx·qx + ty·qy)))`. Cuts `pitch: 6` mesh to 7,236 verts / 14,040 tris with `< 0.018 mm` bead alignment and `< 1e-5` normal orthogonality.
- **Trait-synced `anyui` controls (`anyui/float-slider*`, `anyui/int-slider*`, `anyui/checkbox*`):** Adapted `FloatSlider` and `IntSlider` from `RichardPotthoff/anyui` to the current `anyui-model.js` / IIFE conventions and added `Checkbox`. Rebuilt the Params pane in `drawing_anyui_main.js` with real `anyui` widgets so **Reset** syncs sliders, numeric inputs, checkboxes, and preview via traits.
- **Copy snippet & Add to Plate (`es6/plate-snippet.js`, `drawing_anyui_main.js`, `drawing_anyui.css`):** Added **Copy** (copies `snippet(values)` with `"Copied"` flash) and **Add to Plate** modal (creates a new printable plate script with `HotendPrimer` + `placeat([x, y, 0], part1)`, or inserts `partN` before the final `return` in an existing script).
- **Primer-free `Examples/NutsAndBolts/threadShell` (`es6/drawing-repl.js`):** Pure part designer with `snippet(values)` and unclamped 45° default (`pitch: 6`).
- **Tests & SW:** `test-v108.js` all 1,077 checks pass (30 new `--only v110a` checks); `sw.js` bumped to `cutter-offline-v110a-20261224`; `es6_iife_drawing_anyui.py` builds cleanly.

## v110b (2026-12-25) — Fundamental-triangle ThreadShell profile & script-driven Calculator bar

- **Fundamental-triangle `ThreadShell` (`es6/brickwork.js`):** Replaced over-constrained `(rValley, rTip, valleyFlat, tipFlat, flankAngle)` with non-redundant `(majorDia, pitch, threadAngle, majorFlat, majorFillet, minorFlat, minorFillet)` derived from `H = P / (2 tan α)`. Supports sharp corners (`fillet = 0`), full tangent root/clearance fillets (`flat = 0, fillet > 0`, matching ISO 68-1 bolt `H/6` root and nut `H/12` clearance), and flat + tangent corner fillets (Acme / Printable 45°), plus `profileInfo()` and `radiusAtU(u)`. Equal-angle fillet biarcs keep polar profile error `< 0.02 mm` and half-wave closure `< 1e-13 mm`.
- **Helical surface mesh diagonal fix (`es6/lod-mesh.js`):** Split helical side-wall quads along their short diagonal (`omega >= 0` vs `omega < 0`) and skip zero-length sharp corner turns cleanly, eliminating sliver normal flips on fine-pitch threads (`badW = 0` across ISO, Acme, Printable 45°, multi-start, and left-hand).
- **Script-driven Calculator bar (`drawing_anyui_main.js`, `drawing_anyui.css`):** Scripts returning `calculator: { title?, fields, apply(calcValues, currentParams) }` get a bordered calculator card at the top of the Params pane using real `anyui` `Dropdown` / slider / checkbox widgets and a **Set parameters** button that populates the parameter traits in one batch.
- **`Examples/NutsAndBolts/threadShell` (`es6/drawing-repl.js`):** Updated to the fundamental-triangle parameters with a Thread calculator (**Standard**: ISO / Acme / Printable 45°, **Thread**: Outside (bolt) / Inside (nut), **Size**: M8–M30, **Tolerance**) shifting `majorDia = D ± (width + tolerance)` so printed M20 bolt & nut clear by `>= 0.299 mm` radially everywhere, and reporting derived `major / pitch / minor` diameters in `info`.
- **Tests & SW:** `test-v108.js` all 1,093 checks pass (18 new `--only v110b` checks); `sw.js` bumped to `cutter-offline-v110b-20261225`; `es6_iife_drawing_anyui.py` builds cleanly.

## v111 (2026-12-25) — Polar shape helpers, `ProfiledSpokeMesh`, and `Examples/Mechanical/scriberHandle`

- **Polar shape helpers (`es6/spoke-mesh.js`, `load("spoke")`):** Added pure, XS-safe helpers `smoothstep(a, b, x)`, `lerp(a, b, t)`, `rPoly(phi, R, sides, round, angle)` (exact flat faces at `R·cos(π/n)` with C¹ circular corner fillets), `rD(phi, R, flat, angle, round)`, `rDoubleD(phi, R, flat, angle, round)`, and `rFlute(phi, R, count, depth, angle)`.
- **`ProfiledSpokeMesh` / `profiledSpokeMesh(opts)` (`es6/spoke-mesh.js`, `es6/brickwork.js`):** Polar-profiled spoke mesh accepting `rOuter(phi, z)` and `rInner(phi, z)` (numbers or functions returning `r` or `[r, dr]`), using central differences along the helical path for exact polar tangent headings, adaptive `computeBiarc` rim spans, reused `Ata` spokes with local angular gap compensation (zero phase drift as `r(z)` changes), `startPose()` on the outer rim, entry/closing `hl` ramps, and `printInfo` volume accounting.
- **Surface LOD (`es6/lod-mesh.js`):** Added `addProfiledSpokeMeshSurface` for `"profiledSpokeMesh"` with shared `(nPhi, nZ)` ring vertices, exact central-difference outward/inward side normals, and sharp `±z` annular caps (`fallback: 0`, `badW: 0`).
- **`Examples/Mechanical/scriberHandle` & Add to Plate (`es6/drawing-repl.js`, `es6/plate-snippet.js`):** Primer-free parametric tool handle designer (`gallery: true`, 13 live Params controls, `snippet(values)`) morphing from a conical neck to a swelled rounded-polygon grip and smooth snap-groove top rim over a stepped insert→storage inner bore; `plate-snippet.js` now auto-imports `load("spoke")` symbols.
- **Benchmark (85 mm scriber handle, no primer, median of 3):** Node 207.4 ms (74,472 arcs / 135,794 G-code lines); XS `xst_instr` 4,083 ms, **+27.5 KB** delta peak live RAM above XS baseline (+3.7 KB after GC, 19.0 KB stack peak).
- **Tests & SW:** `test-v108.js` all 1,144 checks pass (51 new `--only v111` checks); `sw.js` bumped to `cutter-offline-v111-20261225`; `es6_iife_drawing_anyui.py` builds cleanly.

## v112 — `SpiralDisk` / `SpiralAnnulus`, Fourier & Path-Envelope Profiles, Auto-Width & Cooling Throttle, Upgraded `scriberHandle` (2026-12-26)

- **`SpiralDisk` & `SpiralAnnulus` (`es6/spiral-disk.js`, `load("spoke")`, `es6/brickwork.js`, `es6/lod-mesh.js`, `esp32-stream/manifest.json`):**
  - `SpiralDisk` prints an outer Brickwork-style perimeter circle (overlap + zero-flow wipe), an inward 2-center half-circle Archimedean spiral (pitch `2w`, partial outer clip) terminating at exact `(0, 0)` with innermost radius `w/2`, an exact G¹ S-turn through `(0, 0)` into the mirrored outward spiral filling every gap, and mirrors layer `k+1`.
  - `SpiralAnnulus` prints outer/inner overlap+wipe circles and a continuous `1w`-pitch 2-center half-circle spiral, alternating outside→inside (even layers, rot 0) and inside→outside (odd layers, rotated 180° so every bead centers on the seam below with zero cross-annulus travel). Both support optional 45° `chamferBottom`, `endPose()`, `printInfo`, and `surfaceMesh` (`fallback: 0`).
- **Fourier & path-envelope profiles (`es6/spoke-mesh.js`, `load("spoke")`):** Added `envelopeFromPath(blockOrBulgedPoly, opts)` (supports 2D turtle `Block`s and CXF-style bulged polylines, callable as `fn(z)` or `fn(phi, z)`), `splitClosedOutline(blockOrPoly)` (auto-splits an arbitrary closed 2D outline at exact `zMin`/`zMax` into `{ rInner, rOuter, zMin, zMax, H }`), and `fourierProfile({ base, harmonics })`.
- **Auto extrusion width, thermal cooling throttle, & coprime spokes (`es6/spoke-mesh.js`, `es6/spiral-disk.js`):** Added `spokeCountForSides(sides, targetN, targetM)` (`n % sides === 0`, `gcd(n, m) === 1`), `ProfiledSpokeMesh` `autoWidth` (default `true`, caps `wo`/`wi` whenever layer extruded volume would exceed `maxFill * V_layer`), `endPose()`, and shared `computeCoolingSpeed` surface-area thermal throttle (`S_eff = P_lat * hl + topWeight * A_layer`, `t_cool = V_extr / (kCool * S_eff)`, emitted on `extra.speed` in mm/min).
- **Upgraded `Examples/Mechanical/scriberHandle` (`es6/drawing-repl.js`, `es6/plate-snippet.js`):** Flipped wide-side down on the build plate with a 45° `2*hl` bottom chamfer against Elephant's Foot, 3-layer `spiralAnnulus` bottom & top caps stacked cleanly with `ProfiledSpokeMesh`, `fourierProfile` faceted grip, inside snap-cap detent groove recessed into the bottom storage bore, coprime `spokeCountForSides`, `autoWidth: true`, and `cooling` enabled. `plate-snippet.js` auto-imports all new `load("spoke")` symbols and `stack`.
- **Benchmarks (85 mm upgraded `scriberHandle`, 71,697 arcs / 101,093 G-code lines):** Node 201.3 ms; XS `xst_instr` 4,268 ms, **+40.1 KB** delta peak live RAM above XS baseline (+0.2 KB after GC, 23.6 KB stack peak). Standalone `spiralDisk` (R=15, 3 layers): Node 4.4 ms, XS 15 ms (+2.1 KB delta peak). Standalone `spiralAnnulus` (R=15, rIn=6, 3 layers): Node 2.3 ms, XS 11 ms (+2.1 KB delta peak).
- **Tests, SW & Bundler:** `test-v108.js` all 1,200 checks pass (56 new `--only v112` checks); restored `sw.js` `fetch` handler, precached `./es6/spiral-disk.js`, bumped to `cutter-offline-v112-20261226`; `es6_iife_drawing_anyui.py` builds cleanly.

### v113 (2026-12-26) — Exact Half-Circle Spiral Transitions, Spoke Gap Fix, Hex `scriberHandle` & Snap-On `scriberCap`
- **Exact half-circle `SpiralDisk` & `SpiralAnnulus` + variable-width perimeter transitions (`es6/spiral-disk.js`, `es6/lod-mesh.js`):**
  - Per-layer extrusion width adjustment (`diskLayerLayout`: `wEff = Rk / (K + 1.5)`; `annulusLayerLayout`: `wEff = (Rk - rIn) / (Nfill + 2)`) eliminates all fractional clip arcs so every spiral segment is an exact 180° half-circle.
  - Added variable-width perimeter transition half-circles via `extra.width` / `extra.dw` (`0 → wEff` and `wEff → 0` on `SpiralDisk`; `0 → wEff/2 → wEff` and reverse on `SpiralAnnulus`) nudged `0.15 * wEff` toward the perimeter edge to close the crescent gap cleanly. Added `chamferTop` support to both classes and `addSpiralCapSurface` in `lod-mesh.js`.
- **`ProfiledSpokeMesh` spoke gap fix & `[0.5, 1.0]` mm `autoWidth` bounds (`es6/spoke-mesh.js`):**
  - Fixed outer/inner spoke gaps to match `SpokeMesh` (`go = rfo * gfo`, `gi = rfi * gfi` instead of `gfo * wo + rfo`).
  - Defaulted `wo = 0.85`, `wi = 0.55` (wider outer bead than inner), and clamped `autoWidth` to `[minWidth = 0.5, maxWidth = 1.0]` mm for a 0.35 mm nozzle.
- **Hexagonal `Examples/Mechanical/scriberHandle` & matching `Examples/Mechanical/scriberCap` (`es6/drawing-repl.js`):**
  - Upgraded `scriberHandle` to 85 mm hexagonal grip (`sides = 6`, `n = 18, m = 5`, 3 spokes per flat, ~19 mm OD), flared bottom entry chamfer, inside detent groove at `z = 9.0 mm`, and real metal-insert dimensions (6.5 mm Ø × 12 mm knurled bore inside the spoke mesh + 8.0 mm Ø × 6 mm chamfered solid `spiralAnnulus` shoulder collar).
  - Added `Examples/Mechanical/scriberCap` (`gallery: true`): prints flat head-down (`spiralDisk` chamfered head + thin-walled `ProfiledSpokeMesh` sleeve with two 180° opposing `fourierProfile` `k = 2` snap protrusions at `detentZ = 9.0 mm`).
- **Benchmarks (delta live RAM above XS baseline):**
  - `scriberHandle` (hex, 85 mm, 71,525 arcs / 140,470 G-code lines): Node 228 ms; XS `xst_instr` 4,366 ms, **+38.8 KB** delta peak (+9.7 KB after GC, 21.8 KB stack peak).
  - `scriberCap` (7,594 arcs / 36,629 G-code lines): Node 44 ms; XS 463 ms, **+36.1 KB** delta peak (+7.6 KB after GC, 21.3 KB stack peak).
  - `spiralDisk` (`R=15`, 3L): Node 7 ms; XS 18 ms, **+14.1 KB** delta peak (+2.2 KB after GC). `spiralAnnulus` (`R=15, rIn=6`, 3L): Node 6 ms; XS 18 ms, **+14.2 KB** delta peak (+2.2 KB after GC).
- **Tests, SW & Bundler:** `test-v108.js` all 1,257 checks pass (57 new `--only v113` checks); bumped `sw.js` to `cutter-offline-v113-20261226`; `es6_iife_drawing_anyui.py` builds cleanly.

### v114 (2026-12-26) — Surface-View Disk Alignment Fix, `hl`-Ramped Spirals, Conical Top Collar, `ProfiledHelix` & 4-Part `scriberCap`
- **Surface-view alignment fix & new surface LODs (`es6/lod-mesh.js`):**
  - Fixed `addSpiralCapSurface` center offset by recovering `(cx, cy)` from `pose` minus rotated `blk.startPose()`, and fixed `placeat(stack)` double-composition so stacked `spiralDisk`/`spiralAnnulus`/`profiledSpokeMesh`/`profiledHelix` parts align at exact `(100, 100)`.
  - Added full-height conical outer wall support (`rTop`) with exact cone normals to `addSpiralCapSurface`, and added `addProfiledHelixSurface` (`fallback: 0`).
- **`SpiralDisk` & `SpiralAnnulus` physical flow overhaul (`es6/spiral-disk.js`):**
  - Replaced variable-width transitions with `hl`-ramped transitions (`dw === 0`, constant `width = wEff`) so `gcode.js` speed control never spikes to `maxSpeed`.
  - `SpiralAnnulus` now always prints outside → inside (still rotated 180° per layer), drops the separate inner full-circle bead (petering out `hl → 0` cleanly at the inner bore), and transitions between layers with a rising `z + hl` lead-in ramp on the outer perimeter.
  - Nozzle nudge (`0.15 * wEff`) applied only on the first/last turn of `SpiralAnnulus` and the first (inward entry) half-turn of `SpiralDisk` (un-nudged return half-turn). Added optional full-height conical taper `rTop`.
- **Single-wall `ProfiledHelix` (`es6/spoke-mesh.js`, `es6/site.js`, `es6/brickwork.js`, `es6/plate-snippet.js`):**
  - Added `ProfiledHelix` / `profiledHelix(opts)` (cookie-cutter-style continuous rising single-wall helix driven by polar `r(phi, z)`, entry/closing `hl` ramps, `computeBiarc` segments, reused scratch arrays/objects, `printInfo`, `load("spoke")`, and `plate-snippet.js` auto-import).
- **Flush `scriberHandle` & 4-part `scriberCap` (`es6/drawing-repl.js`):**
  - Made `scriberHandle` bottom & top `spiralAnnulus` caps flush with `ProfiledSpokeMesh` outer/inner plastic edges, and tapered the top 6 mm collar as a full cone (`rTop`) from the bottom of the collar.
  - Rebuilt `scriberCap` (~25 mm OD, ~6 mm larger than the handle) as Richard's 4-part stack: 5-layer (1.0 mm) chamfered `spiralDisk` base + hex `ProfiledSpokeMesh` body (circle → hex over 3 mm → circle) + 3-layer (0.6 mm) `spiralAnnulus` transition (slightly smaller ID than helix for support) + single-wall flexible `profiledHelix` sleeve with two 180° opposing `k = 2` snap protrusions at `detentZ = 9 mm`.
- **Benchmarks (arcs + G-code generation; delta live RAM above XS baseline):**
  - `scriberHandle` (71,316 arcs / 140,522 lines): Node 382 ms; XS `xst_instr` 7,514 ms, **+33.5 KB** delta peak (+1.8 KB after GC, 20.1 KB stack peak).
  - `scriberCap` (4-part, 14,932 arcs / 33,463 lines): Node 115 ms; XS `xst_instr` 1,455 ms, **+35.1 KB** delta peak (+1.8 KB after GC, 19.5 KB stack peak).
  - `spiralDisk` (R=15, 3L): Node 8 ms; XS 17 ms, **+11.7 KB** delta peak (+1.8 KB after GC). `spiralAnnulus` (R=15, rIn=6, 3L): Node 7 ms; XS 13 ms, **+11.8 KB** delta peak (+1.8 KB after GC). `profiledHelix` (H=11, 3,650 lines): Node 35 ms; XS 458 ms, **+16.6 KB** delta peak (+1.8 KB after GC).
- **Tests, SW & Bundler:** `test-v108.js` all 1,308 checks pass (56 new `--only v114` checks); bumped `sw.js` to `cutter-offline-v114-20261226`; `es6_iife_drawing_anyui.py` builds cleanly.

### v115 (2026-12-26) — Handle top-collar flush fix, bulged `scriberCap`, plain cookie-cutter blade
- **Handle top step (`es6/drawing-repl.js`, `es6/spoke-mesh.js`, `es6/lod-mesh.js`):** At `zCollar = 79 mm` the narrow neck (`rNeck = 6.0`) makes `autoWidth` scale `wo` from 0.85 mm to about 0.593 mm, so the printed outer plastic edge is `rOuter + woEff/2 ≈ 6.296 mm`. The top conical `spiralAnnulus` had used the unscaled `wo/2`, giving `R = 6.425 mm`, an outward step of about 0.13 mm. `ProfiledSpokeMesh.layerWidths(z)` now exposes the effective `wo`/`wi`, and both the handle build and its snippet size the collar (and the bottom cap) from those widths. `addProfiledSpokeMeshSurface` uses the same effective widths, so Full and Surface views agree. Measured: mesh outer plastic at `zCollar` 6.2965 mm, collar `R` 6.2964 mm, Surface 6.2964 mm; bottom remains flush at 9.642 mm.
- **Bulged `scriberCap`:** Hex middle unchanged (vertex plastic radius 13.326 mm). Circular ends at `baseH` and `zTrans` are OD 20.0 mm (`rCapEnd = 10`). Bottom 5-layer `spiralDisk` `R = 10`, `chamferBottom = baseH` (1.0 mm, 45°). Top 3-layer `spiralAnnulus` `R = 10`, `rTop = 9.4`.
- **Plain blade:** Replaced the detent `profiledHelix` sleeve with `placeat([0, -rBladeCenter, 0], helix(seg(...), { ew_bottom: 1.0, ew_top: 0.5 }))`, centered at (100, 100) in Full and Surface views. Handle straight inside plastic radius is 4.225 mm; blade bottom outer radius 4.225 mm, top outer radius 3.975 mm. Transition ID `rCapInner = 2.9 mm` supports the 1.0 mm blade base (inside radius 3.225 mm). `ProfiledHelix` remains exported.
- **Plate snippets:** `plate-snippet.js` auto-imports `helix` and `seg` from `blocks` when a snippet calls them.
- **Tests, SW & Bundler:** `test-v108.js` all 1,340 checks pass (34 new `--only v115` checks); `sw.js` bumped to `cutter-offline-v115-20261226`; `es6_iife_drawing_anyui.py` builds cleanly.
- **Benchmarks (arcs + G-code; XS delta live RAM above the loaded-module baseline, sampled with GC):** `scriberHandle` (71,309 arcs / 140,337 lines): Node 366 ms; XS 7,432 ms, peak live +67.1 KB (+37.7 KB after GC, stack peak 20.7 KB). `scriberCap` (11,294 arcs / 29,265 lines): Node 70 ms; XS 1,062 ms, peak live +72.5 KB (+42.6 KB after GC, stack peak 20.9 KB).

### v116 (2026-12-26) — `print3D` on the scriber examples, ESP32 smoke fixtures for the spiral / scriber jobs
- **Print contract (`es6/drawing-repl.js`):** `scriberHandle` and `scriberCap` now return `print3D: () => part` next to `block: part`, so `job-runner.js` can print them (it only calls `print3D`).
- **Fixtures (`esp32-stream/host/job-fixtures.py`):** added compact jobs, each returning `{ print3D, printer: { tol: 0.05, nominalWidth: 0.7, nominalSpeed: 20, maxSpeed: 30 } }`:
  - `job-spiral.json` (`start: false`): 3-layer `spiralDisk` + 3-layer conical `spiralAnnulus` (`rTop`).
  - `job-cap.json` (`mode: "paced"`, streams with `--print cap`): snippet-style v115 4-part `scriberCap`.
  - `job-handle.json` (`start: false`, compile only): snippet-style v115 `scriberHandle`.
  - Also fixed the generator: `SPINE_PRINT_SCRIPT` left `es6/drawing-repl.js` in the v108i Examples reorg, so `job-fixtures.py` failed with `ValueError`. The same spine text is now kept in `job-fixtures.py`; `duck.js`, `job-lib.json`, `job-full.json`, `job-syntax.json`, `job-runtime.json`, `job-nothing.json` and `big.js` are byte-identical to the pre-v108i output.
- **Smoke test (`esp32-stream/pi/job-smoke.sh`):** after `GET /run jobscript.js`, compile-only checks for spiral, scriberCap (a `start: false` copy) and scriberHandle. `--print` / `--print duck` still streams the duck; `--print cap` streams the cap and prints `final`.
- **Tests:** `test-v108.js --only v116`; `sw.js` bumped to `cutter-offline-v116-20261226`.

### v116a (2026-12-26) — Drop uncompressed `cutter-app.raw` from ESP32 flash
- Removed `./appdata/cutter-app.raw` (339 KB) from `esp32-stream/manifest.json` `data` so `xs_esp32.bin` stays well under the 2.25 MB `factory` partition without changing `partitions.csv` or re-formatting `/scripts`. `app-route.js` already serves `cutter-app.gz` (103 KB) automatically when `.raw` is absent.

### v117 (2026-12-27) — Continuous spiral paths, bed-conduction cooling, scriberCap defaults, Add to plate
- **SpiralDisk / SpiralAnnulus (es6/spiral-disk.js):** each layer's outer bead starts at the current nozzle angle. The inward spiral is rotated to start where that bead ended and runs in the same direction. SpiralDisk reverses only through the center S-turn, and the next layer continues in that mirrored direction. SpiralAnnulus keeps the outside-in sense; the next layer's outer bead starts at the angle where the previous spiral ended, so the inter-layer move is radial. endPose() replays arcs().
- **Cooling:** computeCoolingSpeed(..., z) returns full speed for z <= 2 mm. Above that, topWeight defaults to 0.05, a bed term bedWeight 0.04 * A_layer * (2 / z) fades with height, minSpeed is 2.5 mm/s, and the speed blends from full speed over z = 2..4 mm. scriberCap defaults: bodyH 7.5, wi 0.50, cooling: true on all four parts, blade is profiledHelix (w 1.0 -> wTop 0.5, centerline 3.725 mm, bottom/top outer radii 4.225 / 3.975 mm). scriberHandle uses cooling: true. ProfiledHelix accepts optional wTop; Surface view follows the taper.
- **Add to plate (drawing_anyui_main.js):** addScript is async and awaits openEditor before returning; the new-plate branch awaits it before runScript, and inserting into an existing plate also runs the script so the 3D preview updates.
- **Fixtures:** job-cap.json matches the v117 cap (bodyH 7.5, wi 0.50, profiledHelix, cooling: true). job-handle.json uses cooling: true.
- SW cutter-offline-v117-20261227. Tests: --only v117 plus updated v114/v115 expectations for the continuous annulus start and the profiledHelix blade.

### v117a (2026-12-27) — Wider scriberCap base, shorter bottom morph, handle detent groove

- **scriberCap:** `rCapBot` 12.0 mm (24 mm OD, matching the hex flats so they rise straight up) and `rCapTop` 10.0 mm (20 mm OD). `morphBot` 1.5 mm, `morphTop` 3.0 mm, `bodyH` 6.5 mm (2.0 mm full-hex grip). Base `spiralDisk` R = 12; transition `spiralAnnulus` R = 10, rTop = 9.4. `wi` 0.50, cooling, and the `profiledHelix` blade are unchanged.
- **scriberHandle:** inner bell detent from `detentZ` 7.5 mm over `detentH` 2.5 mm, depth `detentDepth` 0.4 mm (peak at z = 8.75 mm). Replaces the Gaussian bump centered at 9 mm.
- SW `cutter-offline-v117a-20261227`. Fixtures job-cap.json / job-handle.json regenerated from the snippets.

### v118 (2026-12-28) — Brickwork annulus, narrower inner beads, true bore sizes

- `SpiralAnnulus`: concentric rings instead of the outside-in spiral. Ring `i` is centered at `Rk - wEff/2 - i*wEff`, so the outer edge of ring 0 is exactly `Rk` and the inner edge of the last ring is exactly `rIn`. Print order is even rings outward-to-inward, then odd rings inward-to-outward (`annulusRingOrder`). Each ring starts at the current nozzle angle. The first ring of a layer after the first ramps z from the previous layer.
- Cooling defaults: `zBed` 0.8 mm (was 2.0), `kCool` 0.038 (was 0.05).
- `ProfiledSpokeMesh` auto width: total fill target 0.82 (was 0.98). Inner bead may thin to `wiMin` 0.35 mm; outer bead floor `woMin` stays 0.50 mm. An inner-band estimate (rim plus spoke crossings, scaled by 1.15) caps the inner bead when that band would exceed 95% fill.
- `scriberHandle`: storage, knurl and shoulder bore radii are now plastic inner edges. The bead centerline is shifted outward by half the local inner width. The cap blade outer radius follows the storage bore (4.5 mm).
- Add to plate: primer spiral at `[x, y - 20]` (default `[100, 80]`), same x as the part.
- SW cache `cutter-offline-v118-20261228`.

### v118a (2026-12-28) — Annulus rename, alternating ring count, longer overlap/wipe

- Renamed `SpiralAnnulus` / `spiralAnnulus` to `Annulus` / `annulus` (block type `"annulus"`) everywhere, including `load("spoke")`, the scriber snippets and the host fixtures. No alias for the old name.
- `Annulus` ring count: odd layers use `N + 1` rings when `span / (N + 1) >= wMin` (`wMin` default 0.5 mm, `opts.wMin`), so the radial seams between rings no longer stack on every layer. Even layers and layer 0 keep `N = round(span / w)`.
- Default `overlap` 6 mm (was 1.5) and `wipe` 4 mm (was 1.5) on both `Annulus` and `SpiralDisk`; still capped at a quarter of the ring circumference.
- Ramped segments (overlap ramp-up, ramp-down, rising inter-layer lead-in) are split into steps of about 1 mm.
- SW cache `cutter-offline-v118a-20261228`.

### v118b (2026-12-28) — scriberCap blade clearance and detent bumps

- `scriberCap`: new `bladeClearance` (0.1 mm). Blade outer radius at the base = `rStorage - wiHandle/2 - bladeClearance` = 4.125 mm (OD 8.25 mm; top OD 7.75 mm), 0.1 mm smaller radius than v118a's 4.225 mm.
- `scriberCap`: two opposite C1-smooth detent bumps on the `profiledHelix` blade (`nSeg` 64), analytic `r(phi, z) -> [r, drdphi, drdz]`, no `Math.pow`. Defaults: `detentPos` 9.0 mm from the blade base, `detentH` 2.5 mm, `detentAmp` 0.55 mm, `detentHalfDeg` 25. Peak centerline r 4.175 mm (outer radius about 4.47 mm, OD about 8.94 mm). Set `detentAmp` 0 for a plain blade.
- `scriberHandle` snippet and host `job-fixtures.py`: the detent groove `Math.pow(sin(...), 2)` is now `0.5 * (1 - cos(2*pi*u))`, same shape, no `Math.pow`.
- SW cache `cutter-offline-v118b-20261228`.

### v118c (2026-12-28) — nested-generator optimization, identical G-code

- Pure performance pass, no geometry change: `gcodeLines()` inlines `arcSamples()` (no generator per arc, no point object per G-code line; `arcSamples()` stays for `tubeMesh`).
- `ProfiledSpokeMesh.arcs()`: `emitRim` (recursive `yield*`) and `emitSpoke` are plain helpers that fill a local 3-row scratch buffer; rim subdivision uses a local iterative stack (left-to-right). `ProfiledHelix.arcs()`: `emitSeg` flattened the same way. `SpokeMesh.arcs()`: `_outline` / `_spoke` inlined. All scratch is local to each `arcs()` call (nothing mutable at module level).
- `biarc.js`: new `biarcArcsInto()` computes the same biarc with scalar locals (no `{ x, y }` temporaries) and writes into a caller-local result; used by the profiled rim/helix segments. `computeBiarc()` is unchanged for other callers.
- Host XS (`xst-big`), median of 3 runs, `block.arcs()` / `gcodeLines()` ms, before -> after: scriberHandle H=20 538 / 1037 -> 401 / 791; scriberHandle plate H=85 2726 / 5373 -> 1874 / 3934; scriberCap plate 531 / 998 -> 225 / 610; spokeCam 526 / 808 -> 517 / 756. Peak RSS unchanged (~102.9 MB, spokeCam ~70.1 MB).
- Output bit-for-bit identical (lines / bytes / fnv1a32), XS and Node: scriberHandle H=20 26,985 / 930,364 / e1192a86; scriberHandle plate 141,523 / 5,192,762 / d76c3440; scriberCap plate 25,952 / 888,360 / 1cda622d (XS), e270ca29 (Node); spokeCam 17,359 / 647,610 / 46b73e3d.
- SW cache `cutter-offline-v118c-20261228`.

### v118d (2026-12-28) — scriberCap and scriberHandle detent and clearance tweaks

- `scriberCap`: `bladeClearance` 0.1 -> 0.05 mm (`rHandleBoreIn` 4.175 mm, `rBladeCenter` 3.675 mm, nominal OD 8.35 -> 7.85 mm). Detent bumps: `detentPos` 9.0 -> 8.0 mm, `detentH` 2.5 -> 2.0 mm (7.0..9.0 mm), `detentAmp` 0.55 -> 0.65 mm.
- `scriberHandle`: `detentZ` stays 7.5 mm; `detentH` 2.5 -> 3.5 mm, widening the groove to 7.5..11.0 mm so the cap bumps do not hit its far end. Handle fixture updated to match.
- SW cache `cutter-offline-v118d-20261228`.

### v118e (2026-12-28) — firmware built-ins for runtime jobs; separate preview Play and Print-page simulation

- Firmware keeps common `Math` functions and a few common String / Number / Array built-ins for runtime-compiled jobs through references in the preloaded `job-runner.js`; other unused built-ins are still stripped. Reflash the ESP32 to apply this. `pi/job-smoke.sh` now runs `Math.pow` and `Math.cbrt` in the spiral job.
- Standard 3D / Editor preview Play uses `tubeMesh` progressive reveal. Uploaded `.gcode`, App Sim, ESP32 → App Sim and Mirror use `gcodeToMesh`.
- Added a persistent FTDI `latency_timer` udev rule to `esp32-stream/README.md` ("Stable port names on the Pi").
- SW cache `cutter-offline-v118e-20261229`.

### v118f (2026-12-28) — native C G-code helper; flattened SpiralDisk and Annulus generators

- Native C arc sampling and G1 formatting (`esp32-stream/gcode-native*`) are used by `gcodeLines()` and `gcodeRing()` on the ESP32 only; other environments use the JS fallback. The host gcc harness matched JS byte for byte: scriberHandle plate 141538 lines / 5192753 B / fnv `74e31eae`; scriberCap plate 25960 lines / 887961 B / fnv `b65a951c`.
- The XS glue is untested and requires an ESP32 reflash. Check firmware size (2.25 MB factory partition) and run `pi/job-smoke.sh` after flashing.
- `SpiralDisk.arcs()` and `Annulus.arcs()` are single generators with bit-identical output and less live memory: Annulus arcs 12.3 → 8.6 ms, peak live memory for arcs 9.7 → 6.0 KB and for G-code 12.9 → 9.2 KB. The host RSS rise is a GC-timing artifact.
- Tests: `node esp32-stream/host/test-v108.js --only v118f`. SW cache `cutter-offline-v118f-20261229`.

### klipper-sim K1–K4 (2026-12-28) — Klipper protocol digital twin

- Added Klipper binary protocol, simulated MCU, and streaming Cartesian host planner with step compression.
- Exposed the modules through the drawing REPL and site loader, ESP32 manifest, and offline service-worker cache.
- SW cache cutter-offline-v118f-20261229.
- Klipper K5: serial flow control and retransmission, MCU timing and underrun checks, minimum_cruise_ratio planning, probed endstop homing, SET_KINEMATIC_POSITION, and simulated extruder/bed heaters.
- Klipper O1: batched MCU stepper playback across independent axes, collapsing compressed moves and fast-forwarding single-axis homing while preserving event ordering.

### v118g (2026-12-29) — Hingebot designs and Klipper modules

- Merged New Bot's Hingebot work (Tripod, Capstan, path weights, layer cooling, linear mesh, hinge kinematics, Slice loop guard and streaming bounds; examples under Examples/Mechanical) and Klipper protocol/planner/digital-twin modules from klipper-sim 9cde8ca, which already contains hingebot-v118d a8a39ac. No conflicts. The native ESP32 G-code helper and flattened SpiralDisk/Annulus are unchanged; the PWA keeps G-code downloads and sending to printer IPs.
- All these modules are in the ESP32 manifest. Added host bytecode is 199,974 B in total: 68,621 B new Hingebot modules, 106,062 B Klipper modules, and +25,291 B in existing modules. Check the firmware size against the 2.25 MB factory partition when building; reflash required.
- Host xst_instr peak live RAM (slots + chunks) above the loaded-module baseline while iterating default G-code: Tripod **+68.7 KiB** (182,946 lines, 3.79 s on xst64), Capstan +29.9 KiB (34,875 lines, 1.24 s), scriberCap +40.8 KiB, scriberHandle +39.6 KiB. Capstan should fit on the ESP32; Tripod uses about 29 KiB more host memory than the handle, so it is tight and may approach the 32 KB jobMinFree limit. Not yet tested on the board.
- Board test, after flashing: from `/Grok/cutter-es6/esp32-stream run `sh pi/job-smoke.sh 10.0.0.39 --tripod` (or the default `sh pi/job-smoke.sh 10.0.0.39`, which includes the same Tripod job). This compiles and builds the default Tripod with start:false; it does not stream the full G-code.
- Tests: test-frozen.js (Node and xst64), test-tripod.js, test-klipper-smoke.js, test-job.js, test-v108.js `--only v118f --only v118e`. SW cache `cutter-offline-v118g-20261229`.

### v118h (2026-12-29) — surface preview placement and Tripod streaming test

- Fixed the PWA "surface" 3D preview for placed stacks with an explicit `start`, such as cookie cutters: it now puts the centroid on the target, like the full preview and G-code. The primers, scriberCap and scriberHandle already matched and remain unchanged. G-code is unchanged.
- `sh pi/job-smoke.sh 10.0.0.39 --print tripod` streams the default Tripod (paced): about 183k lines, ~15 min at ~200 lines/s with FTDI latency_timer 1. Start the simulator first from `~/Grok/cutter-es6/esp32-stream`:
  `node pi/printer_sim.mjs --port /dev/gcode-uart --baud 115200 --speed 10000 --instant-temp --stats`
  Node output: 182,961 lines, 6,684,955 bytes, fnv1a32 `2b8cafcf` (optional `--expect 2b8cafcf`). ESP32 libm differences may change the hash; the cap matched before. `--tripod` is still compile only.
- SW cache `cutter-offline-v118h-20261229`.

### v118i (2026-12-29) — less live memory while streaming spoke meshes

- `SpokeOutlineSlice` records each outline once per run instead of twice: the arc tape and the interface tape are shared when their normalized walk flags match (they were identical for Tripod). It also has a non-generator row cursor (`beginRows` / `nextRow`) that yields the same rows as `arcs()`, and `SpokeMesh.arcs()` uses it for its outline windows, so the suspended `Slice.arcs` + `_once` generator frames are no longer kept alive while streaming.
- Host XS (64-bit): Tripod streaming peak about +91.0 KB -> +85.4 KB (about -5.6 KB); arcs generator suspended mid-stream +64.8 KB -> +61.4 KB. Capstan unchanged (it does not use SpokeMesh). Host XS stream time unchanged.
- `job-cursor.js`: `next()` drops the finished arcs generator (`c.it = null`), so XS frees its frame right after the stream (about 33 KB for Tripod, 7.6 KB for Capstan, until the restart).
- G-code unchanged: Tripod 182,961 lines / 6,684,955 B / `2b8cafcf`; Capstan 34,890 / 1,224,197 / `4c88e18d`; scriber plates unchanged.
- SW cache `cutter-offline-v118i-20261229`.

### v118j (2026-12-30) — revert v118i streaming changes, direct print tests, Tripod and Capstan parameters

- Reverted `es6/blocks.js`, `es6/spoke-mesh.js` and `esp32-stream/job-cursor.js` to v118h: on the ESP32, v118i gave no gain. Tripod minFree was 32,740 B (v118h: 33,968 B), peak slots were 106,400 B in both, and speed was 158.3 lines/s (v118h: 164.0).
- `pi/job-smoke.sh IP --print [duck|cap|tripod|capstan]` skips the compile-only tests and goes straight to the stream; duck still uploads its required `duck.js` library. Plain and `--tripod` runs are unchanged.
- `--print capstan` loads the default `Examples/Mechanical/capstan` (paced, filament 1.75 mm): 34,890 lines, 1,224,197 bytes, fnv1a32 `4c88e18d`, about 313 s on the ESP32. Verify with the simulator's `--expect 4c88e18d`.
- `Examples/Mechanical/tripod` and `Examples/Mechanical/capstan` now have nine Params pane controls each and `gallery: true`, with unchanged defaults. The Tripod thumbnail lazily renders a 1 mm high copy; printing still uses the full part.
- Board-path G-code unchanged: Tripod 182,961 lines / 6,684,955 B / `2b8cafcf`; Capstan 34,890 / 1,224,197 / `4c88e18d`.
- SW cache `cutter-offline-v118j-20261230`.

### v118k (2026-12-30) — Tripod and Capstan notebook parameters, dropdowns and plates

- Params pane preserves select values, including string and numeric dropdowns, and the dropdown display follows reset values.
- Tripod exposes 30 geometry parameters and Capstan 28, in the notebook's order, from a compact table. The parameter spec is created only when read, so the ESP32 job runner skips building it. Capstan uses dropdowns for shaft type and cable tunnels.
- Both examples provide snippets containing only changed values; Add to plate imports the corresponding module for new and existing plates.
- Default board-path G-code unchanged: Tripod `2b8cafcf`, Capstan `4c88e18d`.
- SW cache `cutter-offline-v118k-20261230`.

### v118l (2026-12-30) — direct-pose spoke mesh experiment

- New module `es6/polar-spoke-mesh.js` (`load("polar-spoke")`) and new example `Examples/NutsAndBolts/polarThreadMesh`. Existing examples and classes are unchanged.
- Each rim/hub section between spoke attachments is built from samples of r(phi, z). Methods: `arc` (one three-point arc), `circle` (one eccentric circle per period), `biarc` (three biarcs per section), `profiled` (ProfiledSpokeMesh baseline).
- Params: kind bolt|nut, method, major dia, pitch, thread angle, starts, left-hand, wall, height, layer height, width, spokes, strands, round corners. Gallery and Add to plate (`polarThreadMesh({...})`) included.
- At 17 spokes, `arc` matches or beats ProfiledSpokeMesh on radial error for the M20 bolt and M8 nut, with fewer arcs and similar time; suspended memory is about 3–4 KB higher. Details in the v118l report.
- Existing G-code unchanged: Tripod `2b8cafcf`, Capstan `4c88e18d`, threadShell `47f8e9ed`, scriberHandle `cd76272f`.
- SW cache `cutter-offline-v118l-20261230`.

### v118m (2026-12-30) — sliced thread mesh example

- New example `Examples/NutsAndBolts/slicedThreadMesh`, with the same parameters and defaults as `polarThreadMesh` and the original ISO thread fillets. It is in the Gallery and supports Add to plate.
- `slicedThreadMesh()` in `load("polar-spoke")` repeats ThreadShell's wave through SpokeMesh, with arc-length spacing and no PathWeight. Optional `lturnO` / `lturnI` give SpokeMesh the arc length of one full turn.
- The surface preview of this mesh uses the full helical thread profile.
- Node job runner: bolt 18,926 lines, `7dfd06f4`; nut 19,566 lines, `a2eca50a`. Tripod remains `2b8cafcf`.
- SW cache `cutter-offline-v118m-20261230`.

### v118n (2026-12-30) — optional three-point biarc

- Biarc solving through a third point also solves the reversed problem, so points on either arc are handled.
- `ProfiledSpokeMesh` accepts `mid3: true` to pass each rim biarc through the profile at the middle angle. Default off.
- `Examples/NutsAndBolts/polarThreadMesh` adds the method `profiled3`.
- SW cache `cutter-offline-v118n-20261230`.

### v118o (2026-12-31) — preview defaults and regrouped Examples

- Printer simulation defaults to 5×.
- Z-clip defaults: Hot filament in Full and Lines, Solid in Surface. Enabling Z clip switches to Full view; explicit saved clip settings are preserved.
- The 3D preview starts with slow auto-rotation and hidden controls. Touching or clicking it stops rotation and shows the controls; Start animation restarts it.
- Examples are grouped into CookieCutters, ThreadsAndFasteners, PowerTransmission, ToolsAndFixtures, PrinterTests and Plates, with method tags in Files and Gallery.
- SW cache `cutter-offline-v118o-20261231`.

### v118p (2026-12-31) — cookie-cutter examples and thread Surface previews

- Removed Examples/Plates. The mixed plate is Examples/CookieCutters/mixedPlate and its G-code is unchanged (`f7f88ea0`, 52,327 lines). spokeCamPlate is Examples/PowerTransmission/spokeCamPlate, G-code unchanged (`b797b023`).
- The single-shape plates are single cookie cutters in Examples/CookieCutters/: duck, football, star, heart, tree, scalloped and roundedRect. Each has Params (cookie area, spine height, blade height, layer height, plus the outline's own shape values), gallery: true, and Add to plate. They load the existing Outlines/ scripts, which stay outline-only libraries and are not in the Gallery.
- DrawingRepl.load() maps the v118n example paths and the removed Plates paths to the new locations. A removed shape plate loads the matching single cutter.
- slicedThreadMesh Surface looked weird because the profiled surface sampled z every 0.75 mm, so the grid diagonals cut across the thread flanks. z sampling is now every 0.15 mm. polarThreadMesh (type polarSpokeMesh) now uses the same profiled Surface renderer instead of falling back to Lines.
- Tripod board-path hash remains `2b8cafcf`.
- SW cache `cutter-offline-v118p-20261231`.

### v118q (2026-12-31) — remove method tags and append to existing plates

- Removed method tags completely, including their data and their display in Gallery and the Files tree. No category tags were added.
- Add to plate now defaults to the open user plate or the last plate used by Add to plate, and appends the part to that same file. Previously the dialog always defaulted to a new script and created another file without checking existing names; manually choosing an existing script also did not add the part to the printed plate.
- Added parts are placed without overlap, rearranging a generated plate if needed. Only missing imports are added. An existing name that belongs to a non-plate file is rejected without changing that file. If the plate is full, the dialog shows an error and leaves the file unchanged.
- Printer simulation default of 5× is unchanged.
- Verified with test-place.js (100 checks) and a headless browser check of the Add to plate UI.
- SW cache `cutter-offline-v118q-20261231`.
