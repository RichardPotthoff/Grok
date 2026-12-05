# esp32-stream — duck cookie cutter G-code over UART2, Wi-Fi status page, latency / GC numbers

Runs on an ESP32 (Moddable SDK, `-i` instrumented build, same as `../esp32-bench`) and, for testing, as a
Linux host build with a pty instead of the UART (`host/run-host.sh`).

What it does after boot (console = the board's own USB port, `trace()` lines):

1. builds the duck job and the callback state (as esp32-bench);
2. **latency without Wi-Fi**: 5 forced GCs (`Debug.gc()`, timed with `Time.ticks`, ms resolution) and the
   G-code producer alone for 96 KB in 5 ms slices: max slice, max event-loop gap (10 ms heartbeat timer),
   bytes/s, GC count — lines `gc no-wifi: …` and `gen no-wifi: {…}`;
3. **Wi-Fi station** with `ssid` / `password` from the mcconfig command line, prints
   `wifi: IP address 192.168.x.y -> open http://192.168.x.y/` and the heap after connecting (warns if the
   system free memory is below 40 KB), then step 2 again with Wi-Fi up (`gc wifi-up`, `gen wifi-up`);
4. **HTTP server** on port 80: `/` (status page with start / stop buttons, refreshes every second),
   `/status` (JSON), `/start?mode=paced|free&baud=115200&n=4`, `/stop`;
5. streams when asked (`/start`, or at once with `autostart=paced|free` on the mcconfig command line),
   prints `progress: …` every 10 s and `stream done: {…}` at the end (including the FNV-1a 32 of all bytes
   sent, which must be `2f230e05` on the ESP32, 35,331 lines; `56d204ec` on the Linux host).

Modes:
- **paced** (default for printing): Marlin-style handshake, at most `n` lines (default 4) sent and not
  yet answered by `ok`. A real printer answers each line once it is in its planner buffer.
- **free**: as fast as UART2 takes bytes (onWritable = backpressure, nothing lost), no handshake. For
  throughput measurements only (a printer would overflow).

Note: `printer_sim.py` answers `ok` for every line. A real Marlin may not answer lines that are empty after
removing the comment (the header has `;` lines), so paced mode would stall on a real printer at the first
comment line. Comment stripping is not implemented yet (it changes the bytes; checksums would no longer match).

## Files

| file | |
| --- | --- |
| `main.js` | boot sequence, Wi-Fi, HTTP, stream control, status, heartbeat |
| `serial-io.js` | ECMA-419 `embedded:io/serial` (UART2, GPIO16 RX / GPIO17 TX) for `es6-cb/uart-stream.js`; zero-copy cell writes |
| `manifest.json` | ESP32 + `x-cli-lin`; config defaults; heap sizes (see below) |
| `exit-device.js`, `host/` | host build: `host.c` (glib main loop), `exit-lin.js`, `config-lin.js` (config from `ESP32_STREAM_*` env), `run-host.sh` |
| `pi/printer_sim.py` | printer simulator for the other end of UART2 (Raspberry Pi) |
| `pi/esp32log.py` | console logger: RTS reset, timestamps, repeated lines collapsed, stops at `stream done` |
| `../es6-cb/cutter-cursor.js` | the arc rows as a pull cursor (explicit state machine, no generator) |
| `../es6-cb/gcode-ring.js` | resumable byte emitter into a 2 KB ring (pauses between any two G1 lines) |
| `../es6-cb/uart-stream.js` | free / paced streaming over any ECMA-419-like serial port |

Config keys (`mcconfig … key=value`; defaults in `manifest.json`): `ssid`, `password`, `autostart` (`paced` |
`free` | empty), `baud` (115200), `inflight` (4), `sliceMs` (5), `ring` (2048), `hash` (1 = checksum while
sending), `httpPort` (80), `txPin` (17), `rxPin` (16), `testBytes` (98304).

## Wiring (second USB-serial adapter = G-code port)

| adapter | ESP32 devkit |
| --- | --- |
| TX | GPIO16 (UART2 RX) |
| RX | GPIO17 (UART2 TX) |
| GND | GND |
| VCC / 5V / 3V3 | **not connected** (the board is powered by its own USB) |

3.3 V logic only: if the adapter has a 5 V / 3.3 V jumper (many CH340 boards), set it to 3.3 V.
The board's own USB port stays the console and flashing port.

## Stable port names on the Pi (udev)

With two adapters, `/dev/ttyUSB0` / `ttyUSB1` depend on the order they were plugged in. Give them names.

1. Plug in both, then for each one:
   ```sh
   ls -l /dev/serial/by-id/
   udevadm info -q property -n /dev/ttyUSB0 | grep -E 'ID_SERIAL|ID_VENDOR_ID|ID_MODEL_ID|ID_SERIAL_SHORT'
   udevadm info -q property -n /dev/ttyUSB1 | grep -E 'ID_SERIAL|ID_VENDOR_ID|ID_MODEL_ID|ID_SERIAL_SHORT'
   udevadm info -a -n /dev/ttyUSB1 | grep -m1 -E 'KERNELS=="[0-9]+-[0-9.]+"'    # USB port path, e.g. 1-1.3
   ```
2. Write `/etc/udev/rules.d/99-esp32.rules` (`sudo nano …`) with your values:
   ```
   # ESP32 devkit's own USB-UART: console + flashing (example: CP2102, has a serial number)
   SUBSYSTEM=="tty", ATTRS{idVendor}=="10c4", ATTRS{idProduct}=="ea60", ATTRS{serial}=="0001", SYMLINK+="esp32-console", GROUP="dialout", MODE="0660"
   # adapter wired to UART2 (example: CH340, no serial number -> match the physical USB port instead)
   SUBSYSTEM=="tty", ATTRS{idVendor}=="1a86", ATTRS{idProduct}=="7523", KERNELS=="1-1.3", SYMLINK+="gcode-uart", GROUP="dialout", MODE="0660"
   ```
3. `sudo udevadm control --reload-rules && sudo udevadm trigger`, then `ls -l /dev/esp32-console /dev/gcode-uart`.

Notes:
- Many CP2102 / CH340 adapters have the same vendor / product ID. If both are the same type, `ATTRS{serial}`
  (`ID_SERIAL_SHORT`) tells them apart, but cheap CH340s often have no serial number at all (and some CP2102s
  all report `0001`). Then use `KERNELS=="1-1.3"`: the physical USB port path. It stays correct as long as
  each adapter stays in the same USB socket (or the same port of the same hub); moving an adapter moves the name.
- Without root: `/dev/serial/by-id/usb-…` (by vendor/model/serial, same caveat for identical adapters) and
  `/dev/serial/by-path/platform-…-usb-0:1.3:1.0-port0` (by USB port) already exist and can be used for
  `--port` / `UPLOAD_PORT` directly.
- Your user must be in `dialout` (`groups`; else `sudo usermod -aG dialout $USER` and log in again).

## Pi commands

Build and flash (credentials only on the command line; they are compiled into the firmware and land in
`$MODDABLE/build/tmp/…`, never in the repo; `read -rs` keeps the password out of the shell history):

```sh
export MODDABLE=~/Projects/moddable
export PATH=$MODDABLE/build/bin/lin/release:$PATH
export IDF_PATH=~/esp32/esp-idf-v6.1
source $IDF_PATH/export.sh
export UPLOAD_PORT=/dev/esp32-console          # the board, not the G-code adapter
cd ~/path/to/Grok/cutter-es6/esp32-stream
read -rs WIFI_PW                                # type the Wi-Fi password, Enter
mcconfig -i -m -p esp32/nodemcu -t deploy ssid="YourSSID" password="$WIFI_PW"
#   optional: autostart=paced  baud=921600  inflight=8
```

Then two Termius tabs (both inside `source $IDF_PATH/export.sh`, which has pyserial; or `pip install pyserial`):

```sh
# tab 1: the printer (start it first). Realistic paced print at 25 mm/s (~22 min for the duck):
python3 pi/printer_sim.py --port /dev/gcode-uart --speed 25 --expect 2f230e05
#   throughput test instead: --fast  (answers ok at once; also use it for mode=free)
#   921600 baud: --baud 921600 here and /start?mode=free&baud=921600 on the ESP32

# tab 2: the console (resets the board, timestamps, stops 2 s after "stream done")
python3 pi/esp32log.py --log stream-$(date +%H%M).txt
#   attach without reset: --no-reset; never stop: --done ''
```

iPad: when the console shows `wifi: IP address 192.168.1.57 -> open http://192.168.1.57/`, open that URL in
Safari (same Wi-Fi). Tap **start paced** (or **start free**), pick the baud rate first; the page refreshes
`/status` every second (state, lines, bytes, lines/s, Z, max loop gap, GC count, heap). Plain `http://`; no
password on the page; anyone on the LAN can start / stop it.

Host test (no hardware; Linux with socat + pyserial): `MODDABLE=… sh host/run-host.sh free` and
`… paced` — both must end with `checksum MATCHES expected 56d204ec`.

## Heap sizes

`creation` in `manifest.json`: chunk 40 KB (+4 KB steps), slots 4096 × 16 B = 64 KB (+512 steps), stack
1024 slots. Lower than esp32-bench (64 KB / 96 KB) because Wi-Fi + lwIP need system memory: the static RAM
of this build is 36 KB instead of 13 KB (`.bss` + `.data`, esp_idf_size), and connecting allocates more.
XS grows its heaps in steps when the live data needs it (they never shrink), so smaller initial sizes cost a
few more GCs during the job build but cannot run out earlier. If the console warns
`system free … < 40000 after connect`, check `peak` in `/status` and lower `heap.initial` further.
