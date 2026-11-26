# Drawing REPL — progress

Handoff for the next chat. Last updated 2026-11-26.

**Goal:** arc-only turtle. Primitive is the circular arc. Live geometry is `[[s, Δθ], …]` plus a start pose. The document is a tree of **blocks** (stream operators); flatten only to draw, hit-test, or export. 3D-printing extrusion paths are the goal.

**Source of truth:** `cutter-es6/` in this workspace and `RichardPotthoff/Grok` on `main`. Drawing REPL: `drawing_anyui.html`. Drawing reference: `drawing.html`. Cutter reference: `standalone.html`.

Pages: https://richardpotthoff.github.io/Grok/cutter-es6/drawing_anyui.html

Service worker: `cutter-offline-v68-20261124`. Hard-refresh after a deploy. Bump VERSION in sw.js when sources change.

## Next conversation — 3D printing preview

Start here. The layer-slicing and ATA work is far enough along that the next focus is the 3D preview of the extrusion path.

**What already exists for print / 3D:**

- `gcode(block, printer)` streams G1 lines. `downloadGcode` shares the file. `show3D(block, printer)` builds a rectangular tube and opens the 3D rail.
- Z, bead width, and layer height ride on the arc extra: `seg(s, dθ, { z, hl, width })`. Volume is `width * hl * length`. No per-arc `z` falls back to `z0 + pitch * s`.
- Print example (`Examples/print`) loads `await load("MeshCam/camMesh")` and uses `form()` for the dialog. It does not read the 2D page.
- Right rail already has a 3D view (`preview3d`).

**Layer cutting (usable, still rough):**

- Horizontal cuts of an outline are done with a small `arcCutsY` + `walk` pair (buffer in, count out). `(z, T, κ)` view; `κ = 0` is the straight case. Interval `(0, s]`.
- Enter/leave via `sin(heading) > 0`. Two `MinHeap`s, leapfrog pairing, no epsilon. User `Pose` class reuses one instance (`init`); lazy sin/cos cache is optional and probably a net loss on a single walk.
- Outline + hole = array of `[startPose, block]`. Invisible arcs (`width === 0`) advance the pose but are not cut.

**ATA / intersect (site modules):**

- `es6/intersect.js` + `es6/ata.js`. `load("geom")` or `load("geom/ataSigned")`. User store shadows site. `which` / `help`.
- `rt = 0` line-line and circle-line use signed parameters. Finite-`rt` fillet and straight-middle still incomplete.
- Examples live in a read-only `Examples/` folder in the Files tree. Activating one copies it into the user tree.

**For the 3D preview pass, consider:**

- Drive the tube / layer stack from the same `[pose, block]` pieces and the cut/fill segments, not from a separate MeshCam key.
- Show per-layer beads (or the continuous tube) with the real `width` / `hl` / `z`.
- Keep the preview allocation-light: reuse buffers, no per-arc objects on the hot path.
- Confirm the existing `show3D` / `preview3d` path still works, then extend it.

## Recent fixes (2026-11-26)

**Helix / extrusion Z (nozzle position):**

The tube was centered on the given `z` (`±hl/2`). The nozzle sits at `z` and the bead fills below it. `ringAt` now places the top of the rectangle at `z` and the bottom at `z - hl`. Topmost layer no longer floats above the intended height.

**Sampling smoothness (`tol`):**

`printer.tol` (default 0.05 mm) limits chord error in addition to max step `seg`. Tighter `tol` (and smaller `seg`) for the real printer; preview can stay looser. Sampling is shared by G-code and the mesh.

**Shaders / normals:**

Mesh loft now averages face normals at shared vertices so lighting can be smooth. Preview keeps the original directional shader (`"custom"`) and adds a Phong shader. Double-click / double-tap the 3D canvas to toggle. Model trait `shader` also selects (`"custom"` | `"phong"`).

## What landed since 2026-11-04

### Print and Z (2026-11-09 … 2026-11-17)
...

**Reported bug (2026-11-17):** with `rt` set to `0`, the length of the second arc was not zero. The user expected a zero middle (or second) arc for that input.

**Current convention, which may be the bug:** in `ataCurve`, `Object.is(rt, 0)` selects `rtmax` and `Object.is(rt, -0)` selects `rtmin` — the extreme radii that still touch both circles with every arc length positive. A literal `0` is therefore not “no middle arc”; it is “largest valid radius.” `rt` omitted or non-finite keeps the tangent straight (`ataBlock`). Decide whether `+0`/`-0` should stay as the extremes, or whether `rt = 0` should collapse the middle arc to `s = 0`.

**Where to look:**

- `ata` / `ataArcs` / `ataCurve` / `ataBlock` / `solveCurve` / `buildCurve` / `rtBounds` in `es6/connector.js`.
- `rtBounds` probes `solveCurve` repeatedly (`v *= 0.6` from a 16× span). That search is also the hot-path cost.
- Infinite `r0`/`r1` still uses a `1e6` stand-in, then `flattenWide` collapses a huge radius to `Δθ = 0`.
- `ataArcs` only avoids allocation for the straight-tangent case. Other cases call `ata()` and copy out.
- End-pose check in `buildCurve` rejects a solution whose interface misses `(rx, ry, dh)` by more than `1e-3`. A near-miss can fall through to `ataBlock` and look like a wrong length.

Keep exact arcs. Prefer a closed form or a tighter bound over the probe loop. Profile both correctness (end pose, arc lengths, the `rt = 0` case) and allocation.

## What landed since 2026-11-04

### Print and Z (2026-11-09 … 2026-11-17)

- `gcode(block, printer)` streams G1 lines. `downloadGcode` shares the file alone (no title — a title became a second `text N.txt` on iPad). `show3D(block, printer)` builds the tube and opens the 3D rail.
- Z, bead width, and layer height ride on the arc extra: `seg(s, dθ, { z, hl, width })`. Volume is `width * hl * length`. A `Z` word is written only when it changes. No per-arc `z` falls back to `z0 + pitch * s`.
... [rest of file unchanged]