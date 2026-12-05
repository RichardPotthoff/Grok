# esp32-stream — duck cookie cutter G-code over UART2, Wi-Fi status page, latency / GC numbers

Runs on an ESP32 (Moddable SDK, `-i` instrumented build, same as `../esp32-bench`) and, for testing, as a
Linux host build with a pty instead of the UART (`host/run-host.sh`).

What it does after boot (console = the board's own USB port, `trace()` lines):

1. builds the duck job and the callback state (as esp32-bench);
2. **latency without Wi-Fi**: 5 forced GCs (`Debug.gc()`, timed with `Time.ticks`, ms resolution) and the
   G-code producer alone for 96 KB in 5 ms slices: max slice, max event-loop gap (10 ms heartbeat timer),
   bytes/s, GC count — lines `gc no-wifi: …` and `gen no-wifi: {…}`;
3. **Wi-Fi station** with `ssid` / `password` from the mcconfig command line (never in the repo). The
   ESP32 bind reports `connection=200` on every disconnect and does not retry by itself, so this app
   retries forever with backoff (1, 2, 4, … s, capped at 10 s). After about 20 s without an IP, boot
   continues without Wi-Fi (streaming still works); retries keep going, and the HTTP server starts
   when an IP arrives. The first failure also runs one Wi-Fi scan (configured SSID visible? channel,
   RSSI, security, and a count of other networks — the password is never printed). On the first IP it
   prints `wifi: IP address 192.168.x.y` and `wifi: open http://192.168.x.y/`, the heap after connecting
   (warns if system free memory is below 40 KB), then step 2 again with Wi-Fi up (`gc wifi-up`,
   `gen wifi-up`). A later drop is retried the same way; the wifi-up tests run only once;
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
| `wifi-session.js` | connect / retry / scan state machine (injectable `WiFi` + `Timer`, tested by `host/test-wifi-session.js`) |
| `gc-delta.js` | accumulate the `-i` GC counter, which the instruments dump resets every second |
| `wifi-local.js` | optional local credentials stub (`export default null`); see "Passwords and special characters" |
| `serial-io.js` | ECMA-419 `embedded:io/serial` (UART2, GPIO16 RX / GPIO17 TX) for `es6-cb/uart-stream.js`; zero-copy cell writes |
| `manifest.json` | ESP32 + `x-cli-lin`; config defaults; heap sizes (see below) |
| `exit-device.js`, `host/` | host build: `host.c` (glib main loop), `exit-lin.js`, `config-lin.js` (config from `ESP32_STREAM_*` env), `run-host.sh`, `test-wifi-session.js` |
| `pi/printer_sim.py` | printer simulator for the other end of UART2 (Raspberry Pi) |
| `pi/esp32log.py` | console logger: RTS reset, timestamps, repeated lines collapsed, stops at `stream done` |
| `../es6-cb/cutter-cursor.js` | the arc rows as a pull cursor (explicit state machine, no generator) |
| `../es6-cb/gcode-ring.js` | resumable byte emitter into a 2 KB ring (pauses between any two G1 lines) |
| `../es6-cb/uart-stream.js` | free / paced streaming over any ECMA-419-like serial port |

Config keys (`mcconfig … key=value`; defaults in `manifest.json`): `ssid`, `password`, `autostart` (`paced` |
`free` | empty), `baud` (115200), `inflight` (4), `sliceMs` (5), `ring` (2048), `hash` (1 = checksum while
sending), `httpPort` (80), `txPin` (17), `rxPin` (16), `testBytes` (98304).

## Wiring (FTDI TTL-232R-3V3 cable = G-code port)

The FTDI names the pins from the **cable's** side: TXD is what the cable sends, RXD is what it listens on.
Cross TX and RX.

| FTDI colour | FTDI name | ESP32 devkit |
| --- | --- | --- |
| orange | TXD (cable transmits) | GPIO16 (UART2 RX) |
| yellow | RXD (cable receives) | GPIO17 (UART2 TX) |
| black | GND | GND |
| red | VCC (+5 V, even on the 3V3 cable) | **not connected** |
| brown | CTS | **not connected** |
| green | RTS | **not connected** |

The 3V3 version of the cable only runs its **signal** lines at 3.3 V; the red wire is still +5 V. Do not
connect red to the ESP32. If the cable is labelled 5V rather than 3V3, its orange TXD would put 5 V into
GPIO16, which the ESP32 is not rated for.

Connect the black ground wire even though the board and the adapter already share a ground through the
Pi's two USB ports. That USB path is long; the UART return current would take it and can garble bytes,
especially at 921600 baud. A short ground next to TX and RX is the clean return. The extra loop is
harmless here: both ends are powered from the same Pi, so the two grounds are at the same voltage.

The board's own USB port (the CP2102) stays the console and flashing port. GPIO16 and GPIO17 do not
affect how the chip boots, so the G-code cable can be connected before or after flashing.

A generic adapter (not this FTDI) is the same idea: adapter TX to GPIO16, adapter RX to GPIO17, GND to
GND, leave its power pin unconnected. If it has a 5 V / 3.3 V jumper, set it to 3.3 V.

## Stable port names on the Pi (udev)

With two adapters, `/dev/ttyUSB0` / `ttyUSB1` depend on the order they were plugged in. Give them names.

1. Plug in both, then read their IDs:
   ```sh
   ls -l /dev/serial/by-id/
   udevadm info -q property -n /dev/ttyUSB0 | grep -E 'ID_SERIAL|ID_VENDOR_ID|ID_MODEL_ID|ID_SERIAL_SHORT'
   udevadm info -q property -n /dev/ttyUSB1 | grep -E 'ID_SERIAL|ID_VENDOR_ID|ID_MODEL_ID|ID_SERIAL_SHORT'
   ```
2. Create `/etc/udev/rules.d/99-esp32.rules` (the file is not there until you create it):
   ```sh
   sudo nano /etc/udev/rules.d/99-esp32.rules
   ```
   Paste these two lines (Richard's adapters; change the `ATTRS` values if yours differ):
   ```
   SUBSYSTEM=="tty", ATTRS{idVendor}=="10c4", ATTRS{idProduct}=="ea60", ATTRS{serial}=="0001", SYMLINK+="esp32-console"
   SUBSYSTEM=="tty", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="6001", ATTRS{serial}=="AFUC8DQP", SYMLINK+="gcode-uart"
   ```
   The first is the CP2102 on the ESP32 board (console + flashing). The second is the FTDI TTL-232R-3V3
   cable (UART2). Save with Ctrl-O then Enter, and exit with Ctrl-X.
3. Load the rules and check the names:
   ```sh
   sudo udevadm control --reload-rules && sudo udevadm trigger
   ls -l /dev/esp32-console /dev/gcode-uart
   ```
   You should see `esp32-console -> ttyUSB0` and `gcode-uart -> ttyUSB1` (or the other way around if they
   were enumerated in the other order). The names stay with the adapters.

Notes:
- `0001` is the CP2102's factory-default serial number. That is fine while it is your only CP2102; a
  second board with the same default would match the same rule. The FTDI cable has a real unique serial
  (`AFUC8DQP`), so that rule is solid.
- Many cheap CH340 adapters have no serial number at all (and some CP2102s all report `0001`). Then match
  the physical USB port instead: `KERNELS=="1-1.3"` (from `udevadm info -a -n /dev/ttyUSB1 | grep -m1 KERNELS`).
  It stays correct as long as each adapter stays in the same USB socket.
- Without root: `/dev/serial/by-id/usb-…` (by vendor/model/serial, same caveat for identical adapters) and
  `/dev/serial/by-path/platform-…-usb-0:1.3:1.0-port0` (by USB port) already exist and can be used for
  `--port` / `UPLOAD_PORT` directly.
- Your user must be in `dialout` (`groups`; else `sudo usermod -aG dialout $USER` and log in again).

## Passwords and special characters on the mcconfig command line

`mcconfig` is a small bash wrapper that passes its arguments to the Moddable `tools` program, which parses
`ssid=…` and `password=…` in JavaScript and writes them to `mc.config.js` **before** `make` runs. The
password is not a makefile variable, so make does not mangle `#` or spaces in it.

What is safe, and what is not:

- Use `read -rs WIFI_PW` and then `password="$WIFI_PW"` (double quotes). The quotes keep spaces, `#`, `$`,
  `*`, and quotes inside the password as one argument. Unquoted `password=$WIFI_PW` is expanded by the
  shell and will break on those characters.
- mcconfig splits only on the first `=`, so an `=` in the password is fine.
- `JSON.stringify` writes the value into `mc.config.js`, so quotes and backslashes in the password are
  escaped correctly for JavaScript.
- **The one real trap:** if the password contains `$(NAME)`, mcconfig treats it as a Moddable / environment
  variable and substitutes it when writing `mc.config.js` (`ConfigFile` in `tools/mcconfig.js`). A
  password like `ab$(HOME)cd` would not be stored as typed. This also applies to config values coming from
  an included manifest, so `wifi.local.json` does not avoid it.

Workarounds if the password contains `$(…)`:

1. Put the credentials in `wifi-local.js` (a JavaScript module, not config — no `$(VAR)` substitution):
   ```js
   export default { ssid: "YourSSID", password: "ab$(weird)cd" };
   ```
   The stub in the repo exports `null`. A filled-in copy is compiled into the firmware; do not commit it
   and do not include it in a patch zip.
2. Optional convenience (does **not** avoid the `$(…)` trap): copy `wifi.local.json.example` to
   `wifi.local.json` (gitignored) and add `"./wifi.local.json"` to the `include` list in `manifest.json`
   for a local-only build. Command-line `ssid=` / `password=` override the file. Do not commit the file
   or the manifest edit.

## Pi commands

Build, then flash (or one command without `-t` that builds, flashes, and opens the serial monitor).
`-t deploy` alone needs a firmware that is already built; that is why a bare deploy fails with
"Please build before deploy". Credentials only on the command line; they are compiled into the firmware
and land in `$MODDABLE/build/tmp/…`, never in the repo. `read -rs` keeps the password out of the shell
history. `WIFI_PW` stays set in the same shell, so you do not need to type it again between build and
deploy.

```sh
export MODDABLE=~/Projects/moddable
export PATH=$MODDABLE/build/bin/lin/release:$PATH
export IDF_PATH=~/esp32/esp-idf-v6.1
source $IDF_PATH/export.sh
export UPLOAD_PORT=/dev/esp32-console          # the board, not the G-code adapter
cd ~/path/to/Grok/cutter-es6/esp32-stream
read -rs WIFI_PW                                # type the Wi-Fi password, Enter
mcconfig -i -m -p esp32/nodemcu -t build  ssid="YourSSID" password="$WIFI_PW"
mcconfig -i -m -p esp32/nodemcu -t deploy ssid="YourSSID" password="$WIFI_PW"
#   or one step (build + flash + monitor; quit the monitor and use esp32log.py):
#   mcconfig -i -m -p esp32/nodemcu ssid="YourSSID" password="$WIFI_PW"
#   optional extras: autostart=paced  baud=921600  inflight=8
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

iPad: when the console shows `wifi: IP address 192.168.1.57` and `wifi: open http://192.168.1.57/`, open
that URL in Safari (same Wi-Fi). Tap **start paced** (or **start free**), pick the baud rate first; the
page refreshes `/status` every second (state, lines, bytes, lines/s, Z, max loop gap, GC count, heap).
Plain `http://`; no password on the page; anyone on the LAN can start / stop it.

If Wi-Fi does not come up in 20 s, the board still prints `ready:` and you can stream over UART2. The
console will keep logging `wifi: attempt N` and, after the first failure, a scan line saying whether
`YourSSID` was visible. Open the web page only after an IP is printed.

Host test (no hardware; Linux with socat + pyserial): `MODDABLE=… sh host/run-host.sh free` and
`… paced` — both must end with `checksum MATCHES expected 56d204ec`. The retry state machine:
`node host/test-wifi-session.js`.

## Heap sizes

`creation` in `manifest.json`: chunk 40 KB (+4 KB steps), slots 4096 × 16 B = 64 KB (+512 steps), stack
1024 slots. Lower than esp32-bench (64 KB / 96 KB) because Wi-Fi + lwIP need system memory: the static RAM
of this build is 36 KB instead of 13 KB (`.bss` + `.data`, esp_idf_size), and connecting allocates more.
XS grows its heaps in steps when the live data needs it (they never shrink), so smaller initial sizes cost a
few more GCs during the job build but cannot run out earlier. If the console warns
`system free … < 40000 after connect`, check `peak` in `/status` and lower `heap.initial` further.
