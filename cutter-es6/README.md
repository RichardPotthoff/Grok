# cutter-es6

Vanilla cookie-cutter designer. No Node, no bundler.

| File | What |
| --- | --- |
| `standalone.html` | Reference cutter: HTML chrome + `es6/` editor + WebGL |
| `drawing.html` | Multi-stroke drawing app + icon gallery (no WebGL) |
| `cutter_anyui.html` | Same app, chrome built from copied `anyui/` widgets |
| `cutter_anyui_main.js` | Programmatic widget tree (VBox / HBox / Button / …) |
| `anyui/` | Copied UI widgets (from the anyui project) |
| `es6/` | Turtle math, curve editor, WebGL cutter, app widgets |
| `cutter_widgets/` | Python anywidget twins (`_esm` → Pages `es6/*-widget.js`) |
| `cutter_anyui.ipynb` | Jupyter layout twin |
| `es6_html_to_iife_html.py` | Converter → single-file `index.html` |

`turtlePath` is `[length, angleDegrees]`.

Open `cutter_anyui.html` or `standalone.html` next to `es6/` and `anyui/`.

## Klipper digital twin

- es6/klipper-proto.js: Klipper MCU binary protocol.
- es6/klipper-mcu-sim.js: simulated MCU with a virtual clock.
- es6/klipper-host.js: streaming Cartesian planner and compressed queue_step / set_next_step_dir generator for G-code, moves, and radian arcs.

Load klipper-host and klipper-mcu-sim in the drawing REPL. Create a host with new KlipperHost({ configure: true });
deliver each yielded block before requesting the next one, and advance the simulated MCU regularly to free its move queue.
If host.syncRequired is true for a block, advance the MCU to host.syncClock before delivering that reset block.
KlipperDriver connects a host stream to the MCU simulator with a timed serial link, retransmission, and MCU move-queue flow control.
new KlipperTwin({ thermal: true }).gcode(lines) runs an interactive twin with endstop homing, SET_KINEMATIC_POSITION, and heater simulation.
The twin starts at [100, 100, 30] without moving; G28 is skipped when all of xyz are already homed.

Tests: node cutter-es6/esp32-stream/host/test-klipper-host.js (from the repository root).
