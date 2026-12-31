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
4. **HTTP server** on port 80: `/` (status page with start / stop / uart-test buttons, refreshes every second),
   `/status` (JSON), `/start?mode=paced|free&baud=115200&n=4`, `/uarttest?baud=115200`, `/stop`;
5. streams when asked (`/start`, or at once with `autostart=paced|free` on the mcconfig command line),
   prints `progress: …` every 10 s (including `onWritable`, last count, writes, refused, writeErrors, acks)
   and `stream done: {…}` at the end (including the FNV-1a 32 of all bytes sent). As of v82 that is
   `9bf68209` on the Linux host (35,089 lines, 1,117,848 B); Node is `6b7c6f19` (35,084 lines, 1,117,699 B).
   The ESP32 value was `2f230e05` (35,331 lines) through v81 and changes with this G-code — take it from
   `stream done` after flashing v82. `GET /uarttest` (button on the page, or
   `autostart=uarttest`) writes `uart2 test N\n` once a second on UART2 and logs any bytes received on
   GPIO16 as text — jumper GPIO16 to GPIO17 for a loopback, or watch the FTDI in tio.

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
| `main.js` | boot sequence, Wi-Fi, HTTP (`/start`, `/uarttest`, `/status`, `/stop`), stream control, status, heartbeat |
| `wifi-session.js` | connect / retry / scan state machine (injectable `WiFi` + `Timer`, tested by `host/test-wifi-session.js`) |
| `app-route.js` | v91: `/app/`, `/app`, `/app/download`: the single-file Drawing app from flash, chunked, gzip, refused while a stream runs (injectable `Resource`, tested by `host/test-app-route.js`) |
| `job-runner.js` | v92: `POST /job`: compiles a script on the device (`new Function`, the app's `DrawingRepl` with a device API), runs it, returns the block to print or a syntax / runtime / library error (tested by `host/test-job.js`) |
| `job-cursor.js` | v92, v107i: the row source for a job: the block's `arcs()` generator |
| `script-store.js`, `fs-file.js` | v92: `/scripts`: names, streaming upload to `<file>.tmp` + rename, limits; `fs-file.js` = the Moddable `file` module (LittleFS in the `storage` partition, a directory on the host) |
| `http-body.js` | v92: request bodies for the Moddable HTTP server (`onReadable` pieces), JSON / text replies, CORS allow-list |
| `memdiag.js`, `memdiag-native.c` | v92: IDF heap numbers (free, largest block, low-water mark in a window); `host/memdiag-lin.js` + malloc counters in `host.c` on Linux |
| `../es6/device-client.js` | v93: the app's client for the board (`/scripts`, `/job`, `/status`), Printer panel rows, Device folder nodes (tested by `host/test-device-client.js`; the app end to end by `host/test-app-browser.sh`) |
| `partitions.csv` | v92: 3.56 MB app + 384 KB LittleFS `storage` (4 MB flash) |
| `tools/build-app.py` | v91: builds the single-file app (`es6_iife_drawing_anyui.py` + inlined CSS/icons), gzips it, writes `appdata/` (git-ignored) that `manifest.json` `data` embeds as flash resources |
| `gc-delta.js` | accumulate the `-i` GC counter, which the instruments dump resets every second |
| `wifi-local.js` | optional local credentials stub (`export default null`); see "Passwords and special characters" |
| `serial-io.js` | ECMA-419 `embedded:io/serial` (UART2, GPIO16 RX / GPIO17 TX; `port`, `driver`, `route` options) for `es6-cb/uart-stream.js`; zero-copy cell writes; only `"output full"` is swallowed; receive is also polled every 5 ms |
| `diag-tests.js` | `/square`, `/pinread`, `/loopback`, `/fifoprobe`, `/regs` (injectable, tested by `host/test-diag.js`) |
| `serial-fixed.js`, `serial-fixed-native.c` | ESP32 only (`host/serial-fixed-stub.js` on Linux): temporary renamed copy of Moddable's serial driver with the UART2 branch fixed for IDF 6.1 (`driver=moddablefix`) |
| `pi/rxsend.py` | on the Pi: sends the known pattern that `/rxtest` checks |
| `uartdiag.js`, `uartdiag-native.c` | ESP32 only: UART / GPIO-matrix register reads, internal loopback bit, edge counter, forced GPIO-matrix routing, and the ESP-IDF uart driver as an alternative transport; `host/uartdiag-stub.js` on the Linux host |
| `manifest.json` | ESP32 + `x-cli-lin`; config defaults; heap sizes (see below) |
| `exit-device.js`, `host/` | host build: `host.c` (glib main loop), `exit-lin.js`, `config-lin.js` (config from `ESP32_STREAM_*` env), `run-host.sh`, `test-wifi-session.js`, `test-uart-kick.js`, `test-diag.js`, `test-app-route.js`, `test-app-http.sh` (real HTTP server of the host build; `host.c` maps `Resource` names to files in `appdata/` via `ESP32_STREAM_appdata`) |
| `pi/printer_sim.py` | printer simulator for the other end of UART2 (Raspberry Pi) |
| `pi/esp32log.py` | console logger: RTS reset, timestamps, repeated lines collapsed, stops at `stream done` |
| `../es6-cb/cutter-cursor.js` | the arc rows as a pull cursor (explicit state machine, no generator) |
| `../es6-cb/gcode-ring.js` | resumable byte emitter into a 2 KB ring (pauses between any two G1 lines) |
| `../es6-cb/uart-stream.js` | free / paced streaming over any ECMA-419-like serial port |

Config keys (`mcconfig … key=value`; defaults in `manifest.json`): `ssid`, `password`, `autostart` (`paced` |
`free` | `uarttest` | `loopback` | `loopback-internal` | `fifoprobe` | `regs` | `square` | `square-burst` |
`pinread` | empty), `baud` (115200), `inflight` (4), `sliceMs` (5), `ring` (2048), `hash` (1 = checksum while
sending), `httpPort` (80), `txPin` (17), `rxPin` (16), `uartPort` (2; 1 puts UART1 on the same GPIO17 / GPIO16
through the GPIO matrix), `uartDriver` (`idf` default | `moddable` | `moddablefix`), `uartRoute` (`iomux` | `matrix`), `uartClk` (0, not the default to force), `uartTxOe` (1, default: enable the TX pad after open; 0 to leave it), `testBytes` (98304), `wifiPreDisconnect` (0; 1 = `disconnect()` before the first `connect()`, a v89 experiment), `wifiLog` (0; 1 = IDF `wifi` log at INFO), `wifiAttemptMs` (0; a per-attempt timeout in ms, then disconnect and retry), `wifiRetryMs` (0; delay before the first retry only, then 1, 2, 4, … s backoff). v92: `scriptRoot` (`/`, the LittleFS root; a directory on the host), `corsOrigins` (empty: only `http://localhost:*` / `http://127.0.0.1:*`; comma-separated extra origins, `*` = any), `maxJob` (24576, max script characters in `POST /job`), `jobMinFree` (32768, refuse to compile below this system heap).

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

### Persistent FTDI latency on the Pi

The FTDI FT232R `ftdi_sio` driver uses a default `latency_timer` of 16 ms. On December 28, 2026, setting `echo 1 > /sys/bus/usb-serial/devices/<ttyUSBx>/latency_timer` (as root) raised the `scriberCap` plate stream from 124.2 to 198.9 lines/s (209.1 s → 130.5 s). That manual change lasts only until the cable is unplugged or the Pi reboots.

To make it persistent, add this separate line to `/etc/udev/rules.d/99-esp32.rules`:

```
ACTION=="add", SUBSYSTEM=="usb-serial", ATTRS{idVendor}=="0403", ATTRS{idProduct}=="6001", ATTRS{serial}=="AFUC8DQP", ATTR{latency_timer}="1"
```

`latency_timer` is an attribute of the `usb-serial` device itself (`/sys/bus/usb-serial/devices/<ttyUSBx>/latency_timer`), so this rule matches that subsystem. Keep the existing `tty` rule that creates `/dev/gcode-uart`. Reload the rules, replug the FTDI cable, and check:

```sh
sudo udevadm control --reload-rules
cat /sys/bus/usb-serial/devices/$(basename $(readlink -f /dev/gcode-uart))/latency_timer
```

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

(v91: run `/usr/bin/python3 tools/build-app.py` once before `mcconfig` — see "v91: the Drawing app served from the ESP32" — or `/app` answers 503 "app not built".)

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
python3 pi/printer_sim.py --port /dev/gcode-uart --speed 25 --expect 9bf68209
#   9bf68209 is the Linux-host XS / v82 duck file. After flashing the ESP32, replace this with the
#   fnv from that board's `stream done` (it was 2f230e05 through v81; v82 changes the G-code).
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
console will keep logging `wifi: attempt N`. A first-attempt `AUTH_FAIL` then a successful join is
normal after a reset (the router dropping a stale station entry); the diagnostic scan and hint run
only if a later attempt also fails. Open the web page only after an IP is printed.

Host test (no hardware; Linux with socat + pyserial): `MODDABLE=… sh host/run-host.sh free` and
`… paced` — both must end with `checksum MATCHES expected 9bf68209` (v82 host XS). The retry state machine:
`node host/test-wifi-session.js`. UART kick (no `onWritable`, 128-byte FIFO, `write` throws
`output full`): `node host/test-uart-kick.js` and `node ../es6-cb/bench-stream.js`.

## Heap sizes

`creation` in `manifest.json`: chunk 40 KB (+4 KB steps), slots 4096 × 16 B = 64 KB (+512 steps), stack
1024 slots. Lower than esp32-bench (64 KB / 96 KB) because Wi-Fi + lwIP need system memory: the static RAM
of this build is 36 KB instead of 13 KB (`.bss` + `.data`, esp_idf_size), and connecting allocates more.
XS grows its heaps in steps when the live data needs it (they never shrink), so smaller initial sizes cost a
few more GCs during the job build but cannot run out earlier. If the console warns
`system free … < 40000 after connect`, check `peak` in `/status` and lower `heap.initial` further.

## Troubleshooting a stream that never sends

On the first v76 hardware stream, Wi-Fi and the status page were fine, `start paced` at 115200 printed
`stream start`, and every 10 s the console showed `progress: lines=0 bytes=0 … z=0.2 maxSlice=19
maxWriteGap=0`. The producer had run (Z moved, the 2 KB ring filled and paused) but no bytes reached
`/dev/gcode-uart`.

What that means: `uart-stream.pump()` only wrote while `txFree>0`, and `txFree` is set by the Serial
`onWritable` callback. The Moddable ESP32 driver enables the TX-empty interrupt in the constructor but
does not set `txInterruptEnabled`; `onWritable` is posted only if that ISR fires, and `xs_serial_write`
re-enables the interrupt only after a successful write (it throws `"output full"` before that). So the
first `onWritable` may never arrive, and the stream waits forever. v77 no longer depends on it: it tries
a write even when `txFree` is 0 and retries every 8 ms; `onWritable` is still used when it does fire.
Only `"output full"` / `"would overflow"` are treated as "no room"; any other exception is logged once
(`serial write error: …`) and counted as `writeErrors`.

The progress line now includes `onWritable=… last=… writes=… refused=… writeErrors=… acks=…`. After
starting a stream:

- `writes=0 onWritable=0` for several seconds would have been the v76 deadlock; v77 should show `writes`
  climbing even with `onWritable=0`.
- `writes>0` but nothing on the FTDI / `tio`: wiring (orange TXD → GPIO16, yellow RXD → GPIO17, black
  GND; red / brown / green unconnected). Run the uart test below.
- `writeErrors>0` and a `serial write error:` line: the exception was not `"output full"` — send that
  message.
- `writes>0` and `acks=0` in paced mode: bytes left the ESP32 but no `ok` came back (cable, printer, or
  `printer_sim.py` not running).

### UART2 self-test (`/uarttest`)

This uses the same `serial-io` path, without the G-code producer. It writes `uart2 test N\n` once a
second and logs any bytes received on GPIO16 as `uart rx: …`.

1. Flash v77 (`-t build` then `-t deploy`, same `ssid=` / `password=` as before).
2. When the console shows the IP, open `http://<IP>/` and tap **uart test** (pick the baud rate first),
   or `mcconfig … autostart=uarttest`, or `curl 'http://<IP>/uarttest?baud=115200'`.
3. Watch the console for `uart test 1 written`, then `2`, `3`, …
4. To see the lines on the Pi: `tio /dev/gcode-uart -b 115200` (or whatever you usually use). They should
   appear once a second.
5. For a loopback that does not use the cable: disconnect the FTDI data wires, jumper ESP32 GPIO16 to
   GPIO17, run the test, and look for `uart rx: "uart2 test 1\n"` on the console.

Then `/stop` (or the Stop button), start `printer_sim.py` if you want a paced run, and tap **start paced**.
The progress line should show `writes` and `lines` increasing, and the checksum at the end must be
the v82 value for that engine (Linux host `9bf68209`; ESP32: the `stream done` fnv after flashing v82;
it was `2f230e05` through v81).

### v77 hardware result: writes accepted, nothing on the wire (what v78 adds)

`/uarttest` at 115200 logged `uart test N written onWritable=0 last=0` for N = 1…29, no write errors, and
`tio` on `/dev/gcode-uart` showed nothing; the FTDI RX LED never lit. Two facts and one inference:

- Confirmed (source): `xs_serial_write` refuses (`"output full"`) when the request is larger than the free
  TX FIFO space (`128 - txfifo_cnt`). 29 lines of about 14 bytes (about 400 bytes) were accepted with no
  refusal. v78 first read this as "the FIFO drained, so the transmitter runs". **That was wrong**: the v78
  fifo probe (below) showed the counter at 0 right after bytes were accepted, i.e. the writes never reached
  a FIFO that counts them.
- Confirmed (source): `uart_param_config()` in IDF 6.1 enables the UART2 bus clock and resets it, so a gated
  UART clock is unlikely. The TX pin is connected by `uart_set_pin()`: for UART2 and GPIO17 / GPIO16 that is
  the direct IO_MUX connection, otherwise the GPIO matrix.
- Not explained: `onWritable` stayed 0 although the TX-empty interrupt is enabled in the constructor and the
  FIFO was empty (level interrupt: it should have fired at once). So either the UART2 interrupt does not
  reach `serial_isr`, or `serialDeliver` is not reached. Together with "no LED" that points at (a) the pin /
  cable / board (nothing leaves GPIO17), and (b) a separate, probably interrupt-level problem. v78 separates
  them. The suspects, in the order the tests below check them: the TX pin or the cable; the pin routing
  (`uart_set_pin` IO_MUX direct vs GPIO matrix); the UART peripheral (clock / baud); the UART interrupt.

**v78 tools** (buttons on the page, `curl 'http://<IP>/…'`, or `autostart=`; all log to the console and
put the result under `diag` in `/status`; the stream must be stopped first):

| URL | does | needs |
| --- | --- | --- |
| `/fifoprobe?baud=9600&port=2` | closes the pins' other users, writes 8 byte chunks until `output full`, then polls the hardware TX FIFO counter every 5 ms until it is empty. Reports bytes accepted, the measured drain time vs. the expected one (`bytes x 10 / baud`), and whether room returned | nothing connected |
| `/loopback?internal=1` | sets the UART's internal loopback bit (TX wired to RX inside the chip), writes 64 bytes, reads them back by polling the RX FIFO and compares. Reports bytes written / read, `match`, FIFO counts over time, edge counts on the UART TXD signal, the GPIO17 pad and the UART RXD signal, and how many bytes came through the interrupt callback vs. polling | nothing connected |
| `/loopback` | same with the pins: GPIO17 -> GPIO16 | jumper GPIO17 to GPIO16, FTDI wires off those pins |
| `/square?pin=17&hz=2` | closes the UART and toggles GPIO17 with `embedded:io/digital` every 250 ms (`hz` 0.1…200); `&burst=1` instead does 2000 back-to-back toggles every 200 ms (logs the toggle rate). Idles high on `/stop` | FTDI RXD (yellow) on GPIO17 |
| `/pinread?pin=16` | logs every level change of the pin (pull-up on; `&pull=0` off). Type in `tio`: each byte drops the line low | FTDI TXD (orange) on GPIO16 |
| `/regs?port=2&tx=17&rx=16` | decoded UART status / interrupt / clock registers and the pad / IO_MUX / GPIO-matrix registers, as one console line and JSON | – |
| `/uarttest` | as before, plus `txFifo before->after` per write, `rxCallback` / `rxPolled`, and a register line every 5th write | – |

Query options accepted by `/start`, `/uarttest`, `/loopback`, `/fifoprobe`, `/regs` (and the page selects):
`port=1|2` (UART number; default config `uartPort`), `driver=moddable|moddablefix|idf`, `route=iomux|matrix`, `tx=`, `rx=`.
`port=1` uses UART1 on GPIO17 / GPIO16 through the GPIO matrix (UART1's own pins are the flash pins).
`driver=idf` (the default since v88) uses the ESP-IDF uart driver (`uart_driver_install`, its own ring
buffers and ISR, `uartdiag-native.c`); writes go to its 1 KB ring and are refused (`output full`) when they
do not fit, reads are polled. Stock `moddable` cannot transmit on UART2 under IDF 6.1/5.4 (`UART_NUM_MAX`
is an enum, so port 2 aliases UART1; see v84); `idf` is the vendor-supported driver. `moddable` and
`moddablefix` stay selectable with `driver=` / `uartDriver=`. `route=matrix` forces the GPIO matrix (pad
function GPIO, TX through `gpio_matrix_output`, RX through `gpio_matrix_input`) after the port is open;
`port=1` and `route=matrix` are not defaults.
Receive polling (every 5 ms) is now always on, so paced mode no longer depends on the UART interrupt.

**Test sequence for v78 (superseded by the v79 order at the end of this file, which also needs `&boot=<bootId>` on the URLs)**

1. Flash v78 (build, deploy). Open `http://<IP>/`. Leave the FTDI connected for now.
2. **fifo probe 9600** (page button, or `/fifoprobe?baud=9600`). Expect `accepted 128`, `drainedAtMs` about
   133, verdict "transmitter runs at the right baud".
   - `accepted` 128 and `drainedAtMs=-1` ("never drained"): the UART transmitter is not running; look at
     the `regs:` line (`clk=OFF` / `reset=ASSERTED`) and send it.
   - drain time far from 133 ms: baud / clock problem; send the `regs:` line (`baud~`).
   - verdict "runs": the transmitter works; continue.
3. **loopback internal** (`/loopback?internal=1`). Expect `wrote 64 read 64 match=true`.
   - OK: UART2's TX and RX state machines work, with no pins involved. Note `viaCallback` vs `viaPoll`: if
     `viaCallback` is 0 the UART2 interrupt does not reach JS (v78 does not need it any more, but send it).
   - `TXD toggles but the internal loopback received nothing`: send the whole `diag loopback RESULT` line.
4. Remove the FTDI data wires from GPIO16 / GPIO17 (leave GND if you like) and jumper GPIO17 to GPIO16.
   **loopback jumper** (`/loopback`). Expect `read 64 match=true`.
   - OK: the pins and routing are fine; the problem is on the FTDI side (cable, adapter, which wire is on
     which pin, `tio` device). Go to step 6.
   - `UART TXD toggles but the GPIO pad does not follow` (edges `txPad=0`): pin routing. Try
     `/loopback?route=matrix`, then `/loopback?port=1`, then `/loopback?driver=idf`, and send which one works.
   - `the TX pad toggles but the UART RXD signal does not`: the jumper is on the wrong pin / loose (or GPIO16
     is not RX2 on this board; try `&tx=17&rx=16` against the silkscreen RX2 / TX2).
5. If step 4 failed and a variant works, use it for real: `mcconfig … uartRoute=matrix` (or `uartPort=1`,
   `uartDriver=idf`), or the page selects for a one-off.
6. Reconnect the FTDI: orange (cable TXD) to GPIO16, yellow (cable RXD) to GPIO17, black to GND. Start
   `tio -b 115200 -d 8 -p none -s 1 -f none /dev/gcode-uart`. Then **square 17 @2Hz**: the FTDI RX LED should
   blink about twice a second (the line is low for 250 ms, so `tio` may also show `\0` bytes), or
   **square 17 burst** (clear flicker, `tio` shows garbage).
   - LED blinks: GPIO17 -> yellow -> FTDI is fine; the UART signal just was not reaching the pin (step 4 would
     have failed) or the baud differs; run `/uarttest` with the variant that worked in step 4.
   - No LED: the pin, board or cable: GPIO17 may not be the TX2 pad on your board, or the yellow wire is on
     the wrong pin. Try `/square?pin=16` (move the yellow wire to GPIO16) to find out which pin works.
7. **read pin 16** (`/pinread?pin=16`), then type in `tio`. Each keystroke should log `pin 16 -> 0` and
   `-> 1` lines: the FTDI TX -> GPIO16 path works. No edges: orange wire / pin / the FTDI TX LED does not
   light either (`tio` device).
8. **uart test** again with whatever fixed it; the FTDI should show `uart2 test N`. Then `/stop`, start the
   paced stream; the checksum must be the v82 value for that engine (Linux host `9bf68209`; ESP32 from `stream done`).

**What this does and does not prove**: the register decode (`/regs`, and the `regs:` line in `/loopback`
and `/fifoprobe`) is new, untested on hardware code (it was compiled for esp32/nodemcu on IDF 6.1 and the
logic is unit tested on a simulated UART, but never run on a chip). The registers are read, not changed
(except the loopback bit during `/loopback?internal=1` and `route=matrix`, which reconfigures the two pads).
Moddable's older `pins/serial` is not in this SDK version (10.1.1), so there is no second Moddable driver to
fall back on; `driver=idf` is the fallback.

### v78 hardware result and v79 (UART2 clock / reset)

Richard's wiring is verified (`/square` on GPIO17 blinks the FTDI RX LED, `/pinread` on GPIO16 sees edges), so
the pins and the cable are fine. Two v78 runs went wrong:

1. `/fifoprobe?baud=9600`: `accepted 320 B before "output full" (txFifo 0->0)`, then
   `XS abort: unhandled exception invalid buffer` and a reset (`rst:0xc SW_CPU_RESET`); the browser retried the
   GET after the reboot and crashed it again.
2. `/loopback?internal=1`: no `diag` line, then `# Chunk allocation: failed for 40968 bytes`,
   `XS abort: memory full`, reset.

What they mean:

- **320 bytes accepted at 9600 baud with the FIFO counter at 0** (it takes 333 ms to send 320 bytes, the loop took
  microseconds, and `xs_serial_write` refuses only when `txfifo_cnt > 128 - n`): the bytes are not landing in a FIFO
  that counts them, or the status register is not reading UART2. This also explains the v77 result (29 lines
  accepted, `onWritable=0` because the TX-empty interrupt never changes state, nothing on the wire). The
  v77 / v78 text that said "the transmitter drains the FIFO" was a wrong inference.
- **`invalid buffer`**: my v78 native functions took a `Uint32Array`. `_xsmcGetBuffer` in `xs/sources/xsmc.c`
  accepts typed arrays only with 1-byte elements (`if (1 != slot->value.typedArray.dispatch->size) goto bail`),
  so `UartDiag.regs()` / `edges()` threw. In `/fifoprobe` that was in a timer callback (unhandled: XS abort); in
  `/loopback` it was in the HTTP handler.
- **memory full**: v78 collected received bytes with `got.push()`. The first read after the throw left an open
  port with internal loopback and a callback that kept appending; an XS array of 2560 entries is exactly 40,960
  bytes of chunk heap, the size of the failing request. v79 uses fixed buffers, bounded read loops and counts
  the overflow instead.
- **retry loop**: the browser re-sent the GET after the reboot. Diagnostic URLs now need `&boot=<bootId>`; the id is
  random per boot (shown in `/status`, read by the page), so a retried request from before the reboot is refused.

**What IDF 6.1 says about the UART clock** (read in `components/esp_driver_uart/src/uart.c` and
`esp_hal_uart/esp32/include/hal/uart_ll.h`):

- At boot, `esp_perip_clk_init()` (`esp_system/port/soc/esp32/clk.c`) clears the bus clock bits and sets the
  reset bits of UART1 and UART2 (only the console UART, 0, is left alone): `DPORT_PERIP_CLK_EN` bit 23 is 0 and
  `DPORT_PERIP_RST_EN` bit 23 is 1 for UART2 until something enables it.
- `uart_param_config()` calls the static `uart_module_enable()` (uart.c 216-290). For a port that is not the
  console it runs `uart_ll_enable_bus_clock()` (sets `DPORT_UART2_CLK_EN`), clears `mem_conf.mem_pd`, then
  `uart_ll_reset_register()` (set then clear `DPORT_UART2_RST`), once, guarded by `hw_enabled`. So in the source,
  Moddable's constructor does enable the UART2 clock and release its reset (without `uart_driver_install`).
- It does not touch `DPORT_UART_MEM_CLK_EN` (bit 24, the shared FIFO memory) or `DPORT_UART_MEM_RST`; the clock
  init does not clear them either.
- `uart_ll_sclk_enable()` is an empty function on the ESP32; the baud clock comes from `uart_hal_set_sclk()`
  (APB) and `uart_hal_set_baudrate()` inside `uart_param_config`, which returns an error (Moddable then throws
  `uart failed`) if the baud rate is unachievable.

So the source says the clock should be on; it cannot say whether it is on after Moddable's constructor on this
chip. v79 reads the real bits (and uses the SMP-safe `DPORT_REG_READ` for them; v78 used a plain read) and lets
you force them on.

**v79 tools** (new URLs are in the list below; all need `&boot=<bootId>` except `/regs`, which only reads):

| URL | does |
| --- | --- |
| `/regs?port=2` | now one line with `clk=on/OFF memclk= reset=`, `clkEn=0x… rstEn=0x…` (DPORT_PERIP_CLK_EN / RST_EN), `status=0x…` (txfifo_cnt is bits 23:16), `clkdiv=0x…`, `conf0=0x…`, and for GPIO17 `txIoMux=0x…` / `txOutSel=0x…`; `baud~` uses APB 80 MHz or 1 MHz REF_TICK as `conf0` bit 27 says |
| `/fifoprobe?baud=9600` | logs the register line before writing and after; writes 8 bytes, reads the FIFO counter, and if it is 0 pokes 4 bytes by the AHB FIFO address (HAL / Moddable) and by the APB address while watching `txfifo_cnt` and the UART TXD signal for 20 ms each; then keeps writing (no more than 320 bytes). The verdict names: clock bit off, reset asserted, AHB-only failure, transmit-at-once (baud divider), or "writes land nowhere" |
| `/uartclk?port=2` | sets `DPORT_UART2_CLK_EN`, `DPORT_UART_MEM_CLK_EN`, clears `DPORT_UART2_RST`, `DPORT_UART_MEM_RST`, `mem_pd`; `&pulse=1` also pulses the reset. Returns the register values before / after |
| `uartclk=1` (or `2` = also pulse the reset first) on `/uarttest`, `/start`, `/loopback`, `/fifoprobe`, the page checkbox, `mcconfig … uartClk=1` | forces those bits on **before and after** Moddable's serial (or the IDF driver) opens the port; not the default |

**Test order for the v79 firmware** (superseded by the v80 order at the end of this file; v80 also needs `&boot=<bootId>`) (open `http://<IP>/`; the page adds the boot id; with curl, first
`curl http://<IP>/status` and copy `bootId`, then add `&boot=<id>`; if the board resets, reload the page):

1. **registers** (`/regs?port=2`) first, before anything opens UART2. Send the line. If `clk=OFF` or
   `reset=ASSERTED` the source's promise is not being kept at this point (it is expected to be OFF before a
   port is opened, because the clock init turned it off).
2. **uart test** (9600 or 115200, one run) then **registers** again: does `clkEn` bit 23 (0x800000) come on and
   `rstEn` bit 23 go off after Moddable opened UART2? If not, that is the bug.
3. **fifo probe 9600**. Now it cannot crash. Send the whole `diag fifoprobe` lines (they include the `poke` results).
4. **uartclk** (the button, or `/uartclk?port=2`), then **registers**, then **fifo probe 9600** again: does the
   FIFO counter now read ~7-8 after the first chunk and drain in ~333 ms?
5. Tick **uartclk**, **uart test**: the FTDI should now show `uart2 test N`.
6. If step 5 works: `mcconfig … uartClk=1` makes it permanent for the stream.
7. If step 4 does not change anything, run **loopback internal**, then tick `driver=idf` in the page and run
   **fifo probe** and **uart test** again (the IDF driver does its own module enable and ring buffer).

`driver=idf` safety: it opens with `uart_driver_install` (512 B RX, 1 KB TX ring, no event queue), refuses a
write that does not fit the ring (`output full`), polls reads, closes with `uart_driver_delete`, and every call
checks the port is open (it throws a JS error instead of touching a missing driver). Errors surface as JSON
`{"error": …}`, never as an abort.

### v79 hardware result and v80 (TX pad output enable)

Richard's v79 run showed the clock hypothesis was wrong, and located the silence in the pad's output enable.

Hardware facts (ESP32-D0WDQ6, Moddable 10.1, IDF 6.1):

- `/regs` after UART2 was opened: `clk=on memclk=on reset=off`, `clkdiv` is a correct 9600 or 115201 divider, `iomuxFunc=4` (U2TXD, the right IO_MUX function), `outSig=256` (GPIO matrix not used, as expected on the default pins), `txOutSel=0x500`, pin 17 pad level stuck at 1. `/uartclk` changed nothing (already on).
- `/fifoprobe?baud=9600` poke: AHB `{afterWrite:3,max:3,txdEdges:39,end:0}` and APB the same. Four bytes into the FIFO, the hardware counter goes to 3, the UART TXD signal toggles ~40 times (10 bits x 4), then the FIFO drains. The UART2 transmitter works internally, and both FIFO addresses accept writes.
- The same probe then said `accepted 320 B (never refused) in 59 ms; drainedAtMs 10`. That is not a 9600-baud drain (320 bytes need ~333 ms). See below.
- `/uarttest` (moddable, iomux, uartclk=1): 115 lines "written", `onWritable=0`, `txFifo 0->0`, `rxPolled=385536`, repeating identical `uart rx:` garbage although `/regs` `rxFifo` is 0, green FTDI LED never lit.

**Root cause (pad driver off).** `txOutSel=0x500` is `OUT_SEL=256` plus bit 10 set. On the ESP32, `GPIO_FUNCn_OUT_SEL_CFG.OEN_SEL` (bit 10) chooses the pad's output enable: 0 = the peripheral's OE, 1 = `GPIO_ENABLE_REG`. `OEN_INV` is bit 11 (0 here). With `OEN_SEL=1` and GPIO 17's enable bit presumably 0, the pad is high-Z (the FTDI pull-up holds it at 1) even though IO_MUX `MCU_SEL=4` routes U2TXD to the pin.

Evidence from IDF 6.1 and older IDF, and from Moddable:

- Moddable `serial.c` only calls `uart_param_config` then `uart_set_pin`. It does not program the GPIO matrix or the OE bits itself.
- `uart_set_pin` / `_uart_set_pin6` (`esp_driver_uart/src/uart.c`) on the default UART2 pins (GPIO17 TX, GPIO16 RX) calls `uart_try_set_iomux_pin` -> `gpio_iomux_output` -> `gpio_hal_iomux_out`.
- In IDF 5.x, `gpio_ll_iomux_out()` explicitly did `hw->func_out_sel_cfg[gpio_num].oen_sel = 0` then selected the IOMUX function (e.g. [esp-idf gpio_ll.h](https://github.com/espressif/esp-idf/blob/b86fe0c66ca17d5907ae26ecdffc9d4eb79cec07/components/hal/esp32/include/hal/gpio_ll.h)).
- In IDF 6.1, `gpio_hal_iomux_out()` (`components/esp_hal_gpio/gpio_hal.c`) only calls `gpio_ll_func_sel` (sets `MCU_SEL`). A comment claims "as long as the func sel is not GPIO, the oe can only be controlled by the peripheral". That is not how the classic ESP32 register works: the gpio_struct comment says if `OUT_SEL` is 256 **or** `OEN_SEL` is 1, OE comes from `GPIO_ENABLE_DATA`.
- `gpio_output_disable()` (used by `uart_release_pin`, `gpio_reset_pin`, and Moddable Digital close after `/square`) sets `oen_sel=1` and clears the ENABLE bit, then sets `MCU_SEL` to GPIO. A later `uart_set_pin` puts `MCU_SEL` back to U2TXD and leaves `OEN_SEL=1` and ENABLE off. That matches the measured `txOutSel=0x500` with `iomuxFunc=4`.

**v80 fix (default on):** after the port opens (IO_MUX or matrix), clear `OEN_SEL` and `OEN_INV` on the TX pin and set its `GPIO_ENABLE` bit (`UartDiag.txoe`). The matrix route already uses `esp_rom_gpio_connect_out_signal` (sets `OEN_SEL=0` and ENABLE); the same helper is still applied so both routes end in a driven pad. Opt out with `txoe=0` on `/uarttest`, `/start`, `/loopback`, `/fifoprobe`, the page checkbox, or `mcconfig … uartTxOe=0`.

`/regs` now prints `oenSel=`, `oenInv=`, `gpioEn17=` (the ENABLE bit for the TX pin) and the full `gpioEn=` value of `GPIO_ENABLE_REG`.

**The fifoprobe 59 ms / drainedAtMs 10 anomaly.** This was a measurement and a reporting problem, not a wrong baud:

- The first 8-byte Moddable/JS write left `txFifo=0`. At 9600 baud those 8 bytes need ~8 ms to leave the FIFO, so a counter of 0 right after the write means the bytes did not land in UART2's FIFO (or landed in another UART; the probe now also logs UART0/1/2 counts before and after that write).
- Because the counter was 0, the probe then ran the two 20 ms AHB and APB pokes (which *do* land). v79 included those busy-waits in `writeMs`, so 40 ms + the tight JS loop ≈ 59 ms. v80 times only the write loops.
- It then wrote the rest of the 320 bytes. `xs_serial_write` refuses only when `requested > 128 - txfifo_cnt`. If the counter stays 0 there is always room, so nothing is refused, in a few tens of milliseconds of JS, not 333 ms of wire time.
- `drainedAtMs 10` was the first drain sample after that loop. The FIFO was already empty (it never held the JS-written bytes). v80 does not report a drain time when the first chunk left the counter at 0.
- The poke result is the baud evidence: 39 TXD edges and a FIFO count of 3 after 4 bytes, then a drain, at a `clkdiv` that decodes to 9600. The UART2 transmitter and divider are fine. Why the JS / Moddable write path did not increment the same FIFO is still surprising (poke uses the same AHB address as `uart_ll_write_txfifo` / `xs_serial_write`) and is logged; it is separate from the pad OE bug. If the other-UART counts move, that is the answer.

**The `uart rx:` garbage flood.** `xs_serial_read` uses `uart_ll_get_rxfifo_len`, which trusts the RX FIFO write/read pointers as well as `STATUS.rxfifo_cnt`. When the pointers are stale it can return a non-zero length even though `rxfifo_cnt` is 0, and reading an empty FIFO returns repeating junk. v79 polled every 5 ms and logged every chunk (`rxPolled=385536`). v80 only reads when `STATUS.rxfifo_cnt` is greater than 0, and only that many bytes, and logs at most one `uart rx:` line per second as hex with counts.

**Test order for the v80 firmware** (open `http://<IP>/`; the page adds the boot id and leaves **txoe on** unless you tick "txoe=0"; with curl, get `bootId` from `/status` first):

1. **registers** (`/regs?port=2`) after a uart test or after opening the port: confirm `clk=on`, and look at `oenSel=` / `gpioEn17=`. On a v79-like board, before the fix (or with `txoe=0`) you should still see `oenSel=1 gpioEn17=0`. With the default fix, `oenSel=0` and `gpioEn17=1`, and `txOutSel` should lose bit 10 (0x500 -> 0x100 if the matrix is unused).
2. **uart test** at 115200, with `tio -b 115200 /dev/gcode-uart` (the FTDI, not the console) watching for `uart2 test N` once a second. The green LED should blink. The console should not flood `uart rx:` lines; at most one summary line per second.
3. If step 2 works: **start paced** with `printer_sim` on the same FTDI (`/dev/gcode-uart`). Watch the progress lines (`acks`, `lines`, `bytes`).
4. Optional, if you want to see the old pin state: tick **txoe=0**, run **uart test** again (LED should stay dark), then **registers**.
5. Optional: **fifo probe 9600** (now with a correct writeMs and no false drain time). Send the `diag fifoprobe` lines, including the other-UART counts and the poke results.

The log lines to send back: the `uart2 regs:` line (with the new `oenSel` / `gpioEn` fields) after the port is open, the `uart test 1 written …` line, and whether `tio` on `/dev/gcode-uart` showed `uart2 test N`.

### v80 hardware: IDF TX works, paced acks stalled (v81)

With `driver=idf` the uart test printed `uart2 test N` in tio on `/dev/gcode-uart` and `/regs` showed
`oenSel=0 gpioEn17=1 txOutSel=0x100`. A paced start sent the inflight window (4 lines, 38 B, `writes=2`);
`printer_sim` received them and replied `ok\n` four times, but the ESP stayed at `acks=0` / `rxPolled=0`
and never sent another line. `driver=moddable` still produces nothing on the wire (open; the uart test now
logs `txFifoAll` for UART0/1/2 around each write).

v80 `drainRx` used `UartDiag.rxCount()` (hardware `rxfifo_cnt`) as a gate for every native driver. The IDF
uart driver ISR had already drained that FIFO into its ring, so the gate was always 0 and `idfRead` was
never called. v81 skips the gate when `driver=idf` and reads until `serial.read` returns 0 (MAX_DRAIN still
applies). The Moddable path still refuses to read when `rxfifo_cnt` is 0. `port.rxCount()` on the IDF path
reports the ring length (`uart_get_buffered_data_len`) so loopback / `/status` are not looking at an empty
hardware counter.

Flash v81, then on the Pi: `python3 pi/printer_sim.py --expect 2f230e05` on `/dev/gcode-uart`, and on the
page set `driver=idf` and **start paced**. Progress should show `acks` rising with `lines`, and the
simulator should finish with checksum `2f230e05`.

## v103: printer digital twin, 3D Print Sim (app + Pi tool, firmware unchanged)

* `es6/printer-sim.js`: Marlin-like printer model (planner buffer, ok pacing, M104/M109/M140/M190/M105/M400, G28, G90/G91, M82/M83, G92, N/checksum, FNV-1a 32 of all bytes like printer_sim.py). One file for the app and the Pi.
* `pi/printer_sim.mjs`: Node version of printer_sim.py, no npm packages: `node pi/printer_sim.mjs --port /dev/gcode-uart --baud 115200 --expect 2f230e05` (`--speed` is now a time factor; moves run at the F of the file; `--stdio` and `--selftest` for tests without a port). Run it from the repo checkout: it imports `../../es6/printer-sim.js`.
* App: 3D view has a **Print Sim** bar (play / pause / restart, 1–100×, timeline, temperatures, buffer, line count, nozzle cone). Details in Progress.md.
* Service worker `sw.js`: `cutter-offline-v103-20261212` (`.css` network-first; `printer-sim.js` cached).

## v102: Z clip RGBA + Δz with presets; rail and stacked-view polish (app only)

* 3D settings: Z clip checkbox, top/bottom inside color + alpha, Δz, presets See through / Solid / Depth / Hot filament. Translucent insides use a two-pass draw. Old clipMode sessions migrate.
* Rails: stronger active / dimmed inactive / dashed remembered buttons; full-screen cue on the only open rail. Stacked views: tinted headers, dividers, even height split (fixes the one-line Editor under Files).
* Service worker `sw.js`: `cutter-offline-v102-20261212`. Details in Progress.md.

## v101: side rails with all views, separate Files / Editor; Z clip z-fighting fix (app only)

* Both rails have Files, Editor, Preview, 3D, Objects, Log, Printer; hide/show toggles flip `<`/`>` and restore views; the two sides never both collapse. Layout is saved in the session.
* `ringAt`: bead bottoms lifted by 0.002 mm so the cut face in Solid / Depth shaded no longer z-fights. G-code unchanged. Details in Progress.md.
* Service worker `sw.js`: `cutter-offline-v101-20261211`.

## v100: 3D preview Z clip with inside-cut modes (app only)

* v99 checked on the board: duck `5caddcf2`, 35,247 lines, 1,122,556 bytes, 260.3 s; min free 37,520 during the paced print.
* Browser 3D preview only: 3D settings → Z clip (Off / See through / Solid / Depth shaded) + Layer height; vertical slider on the
  right of the 3D preview sets the clip height. No firmware or job change. Details in Progress.md.
* Service worker `sw.js`: `cutter-offline-v100-20261211`. The app served from the ESP32 is rebuilt with `tools/build-app.py` (appdata is git-ignored).

## v99: one G-code checksum on Node, xst and the board; ataBest with signed radius lists

* v98's Node / xst / host checksums differed because the spine's 10 mm / 5 mm bead pieces carry 1e-14 noise and `ceil(len / seg)` flips on it (not the
  ata sign choice). `ceil(len / seg - 1e-9)` now (es6/gcode.js, es6-cb/gcode-sink.js, gcode-bytes.js): duck `5caddcf2`, 35,247 lines, 1,122,556 bytes on
  Node, xst and the host build (board: expect the same). spokeCam `4cc997d2`, helixDuck `f39de378` unchanged.
* `ataBest(from, to, r0, rt, r1)` (es6/ata.js, `load("geom/ataBest")`): each spec is a number, 0, ±Infinity or a list of signed radii; see the file header.
* Service worker `sw.js`: `cutter-offline-v99-20261210`.

## v98: nothing is computed before printing starts

* **Script result**: a job script may `return {print, render3D, render2D, info, printer?}`; the job runner calls only `print(p)` (p = `printer()` with
  `job.printer` as the base and the result's `printer` on top) and streams the block it returns (`via: "print"`). Nothing else runs on the board:
  no gcodeStats, no bead list, no preview. Scripts that call `stream` / `downloadGcode` / `show3D` work as before.
* **Spine and blade are separate parts**, `stack(spine(outline, cross, opts), blade(outline, {H, ew_bottom, ew_top}))` (es6/place.js `Stack`,
  es6/brickwork.js `spine` / `blade`): the spine ends at the outline start, offset 0, z = hs, which is where the blade starts, so the move-to between
  them is empty. Seams run on by overlap + wipe + transition per bead (no counting pass). Part poses are direct, so `cutterCbState` does not walk the
  spine (`cutter-cb` / `cutter-cursor` mirror the new spine end and seams; rows bit-identical to the generator).
* The REPL `ata` (es6/ata.js) solves line–fillet–arc directly (`oo` is a true line; no 1e6 radius / rt scan).
* Host (x-cli-lin): "compiled in" 92 → 4 ms; xst script run 35 → 2 ms, cutterCbState 14–31 → 1–2 ms. New checksums: host `7521b5ec`
  (35,266 lines, 1,123,111 bytes), xst duck `f44ff1ec`, Node `3c848596`. Live slots after compile 3,173 → 3,151, stream peak 7,151 → 6,138.
* Service worker `sw.js`: `cutter-offline-v98-20261210`.

## v97: the spine is streamed brick by brick; the block trees are released after setup

* `SpineBrickwork` no longer keeps the bead list (84 objects for the duck) or a copy of the brick rows: a counting pass finds the stop layer,
  the bead count and the blade, and printing streams the bricks again from the brick generator (cross-section captured once as a Float64Array,
  `flatArrange`); the outline is a Float64Array table. `cutter-cb` / `cutter-cursor` use the same stream.
* `job-cursor.js`: once the cursor is set up, the spine's `outline` / `cross` and the helix `outline` (block trees) are released for the GC.
* G-code unchanged (host `9bf68209`, xst duck `2097e510`). Host measurement (forced GC, slots x 16 B for the ESP32): live after compile
  −40 KB, at stream start −39 KB, at the end of the example script −12 KB; the cursor drain is ~4 ms slower per full stream (xst), setup faster.
* Service worker `sw.js`: `cutter-offline-v97-20261209`.

## v96: GET /run for a saved script, 503 while restarting, short stream-end log

* **`GET /run?name=<saved script>`** runs `/scripts/<name>.js` from flash as the main job, exactly as if its text had been POSTed to `/job`
  (its `show3D` / `stream` picks the print; same restart-first / 202 path, same error replies, same JSON answer).
  Optional query parameters: printer settings `temp`, `bed`, `filament` (or `filamentDiameter`), `nozzle` (as the app's job form sends them),
  `mode=paced|free`, `baud`, `inflight`, `start` (default 1; `start=0` compiles and loads only).
  409 while a stream runs or a job compiles; 404 if the script is not saved; 400 without `name`.
  Because it is a GET that starts a job, a request with an `Origin` header that is not the board's own origin (or in `corsOrigins`) gets 403.
  Examples (Safari, curl):
  ```
  http://10.0.0.39/run?name=duck                      run the saved duck.js and print it
  http://10.0.0.39/run?name=duck&start=0              compile and load only
  curl "http://10.0.0.39/run?name=duck&mode=paced&nozzle=0.4&temp=205"
  ```
* **503 while a restart is pending** (after a 202, after a job's stream ended, or when the board has booted with a saved job not compiled yet):
  further `POST /job` and `GET /run` get `503 {"ok": false, "error": {"phase": "restarting", ...}}`, and the first saved job is kept
  (v95: each new request overwrote the saved pending job, so job-smoke's error jobs and the spine job replaced each other).
* **Stream-end log**: the console line `stream done:` / `stream stopped:` is now a short line with state, lines, bytes, acks, fnv, memdiag
  (free, largest, minFree), XS slot/chunk, heap, peak and the job names; the rx dump is not printed there (nor by `/stop` before a restart).
  v95 printed the whole `/status` JSON plus the rx dump at stream end, and the board's memdiag minFree went to 60 B.
* `pi/job-smoke.sh`: the syntax and runtime error jobs go through `job()`, so a 202 waits for the new boot and shows `job.last`; a `GET /run` step.
* Service worker `sw.js`: `cutter-offline-v96-20261209`.

## v95: restart after a print, same-origin CORS, G-code upload removed

* **Restart after a job's print** (`jobFresh`, default on): when a job's stream ends (done or stopped), the board saves the last job and stream
  result to `last-result.json` in flash, disconnects Wi-Fi (so the access point sees the station leave and does not reject the rejoin), and restarts
  about 2 s later. It comes back with a fresh heap (~90 KB free). Streams of the built-in duck (`GET /start`) do not restart. The 202 path
  (compile on a fresh heap) disconnects Wi-Fi the same way.
* **A new `POST /job` while a previous job is still loaded** (a compile-only job with `start: false`, or anything left over) takes the same 202 path:
  the job is saved and compiled after the restart, instead of compiling on the heap that still holds the previous design (v94: a second job with
  ~45 KB free passed `jobMinFree` and hit `XS abort: memory full`).
* **`/status` after the restart** still shows the last job and the last stream (state, lines, checksum) from before it: restored from
  `last-result.json` at boot (the file is removed after reading).
* **CORS**: an `Origin` whose host[:port] equals the request's `Host` header or the board's own IP is allowed, so the app served from
  `http://10.0.0.39/app/` can `POST /job` (it sends `Origin: http://10.0.0.39`; v94 answered 403 "origin not allowed").
* **Removed**: the v94 G-code-to-flash upload (`/gcode` endpoints, `file-ring.js`, the app's **Send G-code** button, the client methods).
  `partitions.csv` is unchanged from v94 (no re-format of storage when flashing v95 over v94).
* Service worker `sw.js`: `cutter-offline-v95-20261209`.

## v94: why "invalid script", and how the compile now fits

v93 on the board: both the spine example and the duck-library job failed with `SyntaxError: invalid script`
(`peakExtra 61864`, `minFree 860/712`), and the very first run aborted with `XS abort: native stack overflow` and a reboot.
The script text was fine.

### Root cause (measured, 32-bit xst built with `-m32`, parser `creation.parser {buffer: 1024, table: 17}` as in the manifest)

The first guess (parser buffer/table defaults) was wrong: `examples/manifest_base.json` already sets 1024/17. The cost is the XS
**parser arena**: the syntax tree and the coder list are allocated in 4 KB chunks, and the finished byte code and the symbol table are
`malloc`ed **while the arena is still alive**.

| script | chars | parser arena | of it tree | byte code | symbols |
|---|---|---|---|---|---|
| spine example | 2,968 | 61,440 | 36,864 | 3,268 | 768 |
| duck-library job | 2,560 | 49,152 | 28,672 | 2,439 | 710 |
| duck library (device script) | 1,270 | 32,768 | 20,480 | 1,594 | 477 |

(64-bit host arenas are 98,304 / 77,824 / 49,152, which matches the host build exactly.) A good estimate is
`compileNeed(chars) = 12,288 + 19 * chars` bytes, i.e. ~68.7 KB for the spine example. The v93 board had 62.8 KB free
(`largest 61,440`): the peak (61,864 taken) hit the limit; at that moment the `malloc` for the byte code returned NULL, `fxParserCode` returns NULL
and XS reports that as `SyntaxError: invalid script` (a failed parser *chunk* allocation would instead call `fxAbort(not enough memory)` and reboot).
Real syntax errors carry their own text (`missing expression`).

Why only 62.8 KB was free: **XS heaps never shrink.** The slot heap starts at 4,096 slots (64 KB) and grows by 8 KB; it was 98,224 B when the board
was ready because the boot built the built-in duck once (about +33 KB), and the chunk heap held 40,960 B. And the first run's reboot:
`main.c` gives the XS task `kStack` = 10 KB for `-i` builds; `fxCStackLimit` is the base + 1 KB and the parser's recursion hit it.

### What v94 changes

* **Free memory before compiling**: the boot-time duck build and the boot gen tests are skipped (`bootTests` config, default `"0"`; use
  `mcconfig … bootTests=1` for the old behaviour). That keeps ~33 KB of XS growth out of the heap.
* **Bigger native stack**: `creation: {nativeStack: 16384}` (+6 KB): no more stack-overflow aborts in the parser.
* **Pre-check with numbers**: before every compile (and before each device library script) `memCheck` compares the free heap and the largest
  block with `compileNeed(chars) + jobMargin` (8 KB). A job that cannot fit is refused with **503** `phase: "memory"`, `name: "RangeError"`:
  `out of memory: the compile of 2968 chars needs ~68.7 KB (+8.0 KB margin), the system heap has 57.0 KB free (largest 54.0 KB) ...`.
  `invalid script` is also mapped to that memory error (never "syntax"), and a memory error carries `need`, `margin`, `free`, `largest`, `chars`.
* **Restart to get a fresh heap** (`jobFresh`, default on): XS heaps do not shrink, so after a first job the board often has less free heap than at boot.
  When a restart would be enough (`freshFree` from the XS growth since boot), the board saves the job to `pending-job.json`, answers **202**
  `{restarting: true, freshFree}`, restarts (700 ms later) and compiles it once on the fresh heap (the file is removed first, so no boot loop).
  `/status` `job.last` shows the result; the app waits for the new `bootId`. After a restart, a job that still does not fit gets the 503 with the hint
  "already on a fresh heap: make the script smaller, or split off a library script on the device".
* **App**: a job answered 202 is followed until the board is back (`restartDone`). The Printer panel row **heap** also shows the XS
  heaps and the spare stack; **last job** shows "restarting …". (v94 also had a **Send G-code** button that uploaded G-code to flash; v95 removed it.)
* `partitions.csv`: app partition 0x240000 (2.25 MB; the v94 firmware is 1,965,232 B = 83 %), `storage` 0x250000 + 0x1B0000 (1.69 MB). **Flashing this table re-formats the storage partition: copy your device scripts first** (`curl http://10.0.0.39/scripts/<name>.js`).
* New natives in `memdiag`: `parserPeak()`, `stack()`, `xs()`, `restart()`; `/status` `memdiag` gets `xs {chunkUsed, chunkHeld, slotUsed, slotHeld}` and `stackFree`;
  every job reply has `mem.parser` (the parser's peak arena, with instruments) and `stackFree`.

### Expected free heap at compile time (estimates from the v93 numbers; please send back `/status` and the job's `mem`)

| situation | free before | spine (needs ~68.7 KB + 8 KB) | duck-library job (needs ~61 KB + 8 KB) |
|---|---|---|---|
| v93 | 62.8 KB | fails (invalid script) | fails |
| v94 fresh boot (bootTests off, stack +6 KB) | ≈ 62.8 + 32.7 − 6 ≈ **89 KB** | fits, ~12 KB spare | fits, ~20 KB spare |
| v94 after one job (heaps stay grown, ≈ 57 KB) | ≈ 57 KB | 503 or 202 restart (a restart gives the 89 KB) | 202 restart |

The 4 KB `largest` block is also required; with a first compile the margin is thin: if your board says 503 "needs ~X", save the
big script's library part on the device and keep the job small. Library scripts saved on the device (`lib/x.js`) are smaller jobs, but they run
in the same heap.

### Not done (and why)

* **Caching library compiles**: it would not reduce the peak (the compile itself is the peak), so it was left out.
* **Trimming the Wi-Fi/lwIP `sdkconfig`** (e.g. static RX buffers 6 → 4 saves ~3 KB): not decisive, so it was not touched. BT is already off.

### Pi: build, flash, test (v94)

```sh
export MODDABLE=~/Projects/moddable
export PATH=$MODDABLE/build/bin/lin/release:$PATH
export IDF_PATH=~/esp32/esp-idf-v6.1
source $IDF_PATH/export.sh
export UPLOAD_PORT=/dev/esp32-console
cd ~/Grok/cutter-es6/esp32-stream
# optional: keep the device scripts, the new partition table re-formats storage
#   for n in $(curl -s http://10.0.0.39/scripts | python3 -c "import json,sys; print(*[e['name'] for e in json.load(sys.stdin)['scripts']])"); do curl -s -o ~/$n.js http://10.0.0.39/scripts/$n.js; done
python3 tools/build-app.py                      # the single-file app into appdata/
read -rs WIFI_PW                                # type the Wi-Fi password, Enter
mcconfig -i -m -p esp32/nodemcu -t build  ssid="YourSSID" password="$WIFI_PW"
mcconfig -i -m -p esp32/nodemcu -t deploy ssid="YourSSID" password="$WIFI_PW"
sh pi/job-smoke.sh 10.0.0.39                    # store + compile checks with the memory numbers (a 202 waits for the restart)
python3 pi/printer_sim.py --port /dev/gcode-uart --buffer 4 --speed 20000 --idle 30 &
sh pi/job-smoke.sh 10.0.0.39 --print            # also streams the duck job
```

Config keys (all optional, on the `mcconfig` line): `bootTests=1` (old boot tests), `jobMargin=8192`, `jobFresh=0` (never restart for a job).

### Tests (host)

`node host/test-job.js` (memory errors, `compileNeed`, invalid-script mapping, pre-check, CORS), `node host/test-device-client.js`,
`sh host/test-job-http.sh`, `sh host/test-app-browser.sh`, and the v93 tests (`run-host.sh free|paced` 9bf68209, `test-app-http.sh`, `test-app-route.js`).
`es6-cb/run-xs.sh` prints 2097e510 / 35,086 lines for the `duck` bench case with stock xst on v93 and on v94 alike: that case is a different G-code
(bench printer settings) from the board's built-in duck (9bf68209, 35,089 lines); the Node value for the built-in duck is 6b7c6f19.


###  v83: free mode with driver=idf, "output full", and a tio disconnect

`/start?mode=free&driver=idf` used to throw `Exception Error: output full` once the 1024-byte IDF
TX ring filled (paced mode, 4 lines in flight, almost never fills it). v83 writes only as many
bytes as the ring will take and retries the remainder on the 8 ms kick; timer callbacks are
guarded so that exception should not reach XS.

If tio on the **console** (`/dev/esp32-console`) prints `Disconnected` after those errors, the
board may have reset (an uncaught exception in a Timer callback aborted XS in v78) or the CP2102
USB device may have dropped. After it happens, check rather than assume:

- Re-open the console (`tio /dev/esp32-console` or `python3 pi/esp32log.py`) and look for a fresh
  boot banner / a new `bootId` in `/status` (a live board that did not reset keeps the same id).
- `ls -l /dev/esp32-console /dev/gcode-uart` (udev names gone or a new `ttyUSB*`?).
- `dmesg -T | tail` for `usb`, `cp210`, `ttyUSB`, or `disconnect`.

The G-code itself uses LF line endings. A raw tio session on `/dev/gcode-uart` will look
"staircased"; that is not a baud or data error. View it with:

```sh
tio -m INLCRNL /dev/gcode-uart -b 115200
```


## v84: Moddable's serial driver on IDF 6.1 (port 2 is compiled to UART1)

**Cause.** `modules/embedded/io/serial/esp32/serial.c` selects UART2 inside `#if UART_NUM_MAX > 2`. In IDF 6.1
(and 5.4) `UART_NUM_MAX` is an enum constant, not a macro, so that test is always false: port 2 uses
UART1's registers, TX FIFO, RX FIFO and interrupt source. `uart_param_config` and `uart_set_pin` still configure UART2, which is why `/regs`
looked healthy while `txFifo` stayed 0 after every write. `driver=idf` and the v79 poke address UART2 explicitly, so they work.
The fix is `SOC_UART_HP_NUM` (`soc/soc_caps.h`) instead of `UART_NUM_MAX` (`/workspace/out/moddable-serial-idf61.patch`).

**`driver=moddablefix`** is a renamed copy of Moddable's driver with only that change, so one firmware holds both the stock and the fixed driver.
Use it exactly like `driver=moddable` (`/uarttest?driver=moddablefix`, `/start?mode=paced&driver=moddablefix`, `mcconfig … uartDriver=moddablefix`).
The default was still `moddable` until v88, which switched it to `idf`.

**`/uartregs`** (needs `&boot=<bootId>` like the other hardware diagnostics; also on the page as "uart regs")
runs stock Moddable, `moddablefix` and `idf` on UART2 in one go (about 1.5 s) and prints, per driver, three compact lines at `before-open`,
`<driver> opened`, `<driver> after-write` and `<driver> drained`:

```
uartregs moddable after-write: txFifo u0=0 u1=36 u2=0 | rxFifo ... | txState ... | clk u0=on u1=on u2=on memclk=on | reset u0=off u1=off u2=off (clkEn=0x... rstEn=0x...)
uartregs moddable after-write: u2 conf0=... clkdiv=... (~115200 baud) memConf=... intRaw=[...] intEna=[...] txMem=... rxMem=... fifoAddr=0x6002e000
uartregs moddable after-write: u1 conf0=... | pads: tx17 outSig=256 oenSel=0 gpioEn=1 func=4 lvl=1 | rx16 func=4 lvl=1 u2rxdIn=...
uartregs moddable: wrote 36 B accepted=true -> txFifo u0=0 u1=36 u2=0; UART2 TXD edges 0, pad17 edges 0 in 3600 us
diag uartregs verdict: CONFIRMED: stock Moddable serial.c does not drive UART2 ...
```

What the outcome means: stock `moddable` with bytes in `u1` (or nowhere) and no TXD edges, while `moddablefix` and `idf` show bytes in `u2`, TXD edges
and text on the FTDI, confirms the alias. If `moddablefix` also fails and `idf` works, the cause is something else (compare the `clk`, `reset`,
`conf0`, `clkdiv`, `memConf` lines of the two drivers).
Options: `port=`, `baud=`, `drivers=moddable,moddablefix,idf` (subset), `cb=1` (open with onReadable / onWritable callbacks, i.e. the ISR path).
Autostart: `mcconfig … autostart=uartregs`.

## v85: phantom receive bytes with driver=moddablefix, the receive capture and /rxtest

**Symptom (v84 hardware).** `driver=moddablefix` paced: acks and checksum right, but 2328 bytes were drained for 59 `ok\n` lines (177 bytes);
`driver=idf` drains exactly 3 bytes per ack. The line parser ignores non-`ok` junk, so the stream stayed correct.

**Likely cause.** The classic ESP32's `UART_STATUS.rxfifo_cnt` is "not credible" after reads through the APB FIFO address
(comment in IDF's `uart_ll.h`): after the last real byte it can keep its old value for a while. Our drain loop re-checked it after every read, and
`uart_ll_get_rxfifo_len()` (used by `xs_serial_read` and `serialDeliver`) returns **128** for a FIFO with equal read / write pointers and a non-zero counter,
so each pass read stale FIFO memory (`cnt` bytes per pass; ~12 passes of 3 bytes = ~36 per ack). IDF's own driver reads once per interrupt and never re-checks.

**Fix in `moddablefix`** (default on there; `rxfix=0` = v84 behaviour): equal pointers mean "full" only if the counter says 128 (`serialfix_rxfifo_len` in
`serial-fixed-native.c`), and the drain loop is gated on the pointer based count (`rx-drain.js` `makeRxGate`). `driver=moddable` and `driver=idf` are unchanged.
Options: `rxfix=0|1` on `/start`, `/uarttest`, `/rxtest` and the page checkbox; `mcconfig … uartRxFix=0`.

**Receive capture.** Every stream / `/uarttest` / `/rxtest` records the first 256 received bytes, the last 64 and per-read facts. Console lines when it ends:

```
rx dump (stopped):
rx capture [moddablefix rxfix=1]: 177 B in 71 reads (zero=0 stale=0 ghostReads=0 ghostBytes=0 maxRead=3) first 128 B:
rx[0000] 6f6b0a6f6b0a... |ok.ok.|
rx reads: #0 req3 cnt3>0 rw5/8>8/8 n3 | #1 ...      (req = size asked, cnt = rxfifo_cnt before>after, rw = rd/wr pointers before>after, n = returned)
```

`stale` = reads that started with equal pointers and a counter of 1..127 (IDF's count would have said "128"); `ghostBytes` = bytes returned by reads that started
when the pointers said the FIFO was empty. `/status` has the same numbers under `rx` (first 48 bytes in hex and ascii).

**`/rxtest`** (`&boot=<bootId>`; page button "rx test"): `GET /rxtest?driver=moddablefix&n=200&pattern=lines` opens UART2 with that driver and waits (up to `wait=10` s, ends 1 s after the last byte)
for what `pi/rxsend.py` sends: `lines` = `R000\n R001\n ...` (5 B each), `ok` = `ok\n` x n. It prints `diag rxtest verdict [...]`: `exact`, `PHANTOM BYTES: N received for M sent`, `N byte(s) missing`, out-of-sequence tokens,
the first mismatch, plus the capture lines. Options: `driver=moddable|moddablefix|idf`, `rxfix=0|1`, `cb=0` (no onReadable callback, poll only), `poll=0` (callbacks only), `n`, `pattern`, `wait`.

## v86: RX diagnostic counters counted some bytes twice; onWritable causes

**Hardware (v85).** `rx.total` was exact (3 bytes per `ok\n`) with both `rxfix=1` and `rxfix=0`. The earlier "phantom bytes"
were the `rxCallback` / `rxPolled` counters, not extra FIFO reads: with `rxfix=1` they summed to 134619 against `rx.total` 105258;
with `rxfix=0` they were about right. `stale` and `ghostBytes` were 0.

**Cause.** `drainRx` used to deliver into `stream.readable` in the middle of the read loop (shared 64-byte buffer). That immediately
`pump()`s and `write()`s, which can re-enter `drainRx` (another `onReadable`, the 5 ms poll, or `poll()`). The same bytes could then
be added to both counters, and the buffer could change under `deliver`. `attach()` also did not reset the counters, so a reused port
kept leftover totals.

**Fix.** `makeRxLoop` (in `rx-drain.js`, used by `serial-io.js`): no nested drain (`diag.rxNested` counts the attempts), each byte is
added to `rxCallback` or `rxPolled` at the `serial.read`, a staging buffer is delivered only after the loop, and `attach()` zeros the
counters. At stream end (and `/stop`, uart-test stop) the console prints:

```
rx check (done): rxCallback=105258 + rxPolled=0 = 105258, rx.total=105258 MATCH nested=0
onWritable 569 last=64 idle=554 inDrain=12 inWrite=3 inDrainWrite=0 txEmpty=400 txRoom=169 lastTxFifo=0 writesInDrain=120 refusedInDrain=0
```

`MATCH` means the counters equal the capture. `inDrain` / `inDrainWrite` are `onWritable` callbacks that ran inside a receive drain
(ack -> pump -> write). `txEmpty` vs `txRoom` is the hardware TX FIFO at the callback (`txRoom` = it fired with bytes still in the FIFO).
Compare `rxfix=1` and `rxfix=0` (and `driver=idf`) on the same paced duck; the counters should MATCH in every case. `rxfix=0` is still
available to compare onWritable rates (v85: 15230 vs 569).

## v87: pointer gate by default, leftover flush, ack timeout

**Hardware (v86).** `rxfix=1` exact. `rxfix=0` after closing and reopening the port hung: 35086 lines sent, 35085 acks. In every read the
read / write pointers showed 2 bytes more than `rxfifo_cnt` (`#0 cnt12 rw764/650`: pointer difference 14), so a gate that reads only
`rxfifo_cnt` bytes leaves 2 bytes behind ("k\n" of the last ack) and nothing ever pushes them out.

**Now.**
- Driver `moddable` and `moddablefix` gate on the pointers (`rxAvailFixed`) by default. `rxfix=0` (page checkbox, `&rxfix=0`) is the count gate, kept only to reproduce the problem.
- `attach()` flushes the FIFO by the pointers before the stream starts and logs it:
  `rx flush at start: discarded 2 B in 1 reads staleCnt 0 residual 0; fifo cnt 0 rd 12 wr 12; conf {"full":N,"tout":N,"toutEn":1} (values as read from UART_CONF1); gate=pointers`.
- Paced ack watchdog: `ackTimeoutMs` (default 5000) / `stuckMs` (default 60000, 0 = never). After the last line, no ack for 5 s -> state `done`, `missingAcks: K`,
  `WARN missing acks: K (all N lines sent, A acked, no ack for T ms) fifo {"cnt":0,"rd":..,"wr":..,"avail":2,"offset":2}` and the usual `rx check` + dump.
  Mid-stream: `WARN no ack for 5000 ms: 4 lines outstanding ...` (again at 10 s, 20 s ...), no abort until `stuckMs`.
- `rx check` has `count-vs-pointer: mismatch M/R reads maxOffset O lastOffset L stranded S first read #k cnt.. rd.. wr..`, then
  `rx fifo now: ...; start flush: ...; conf {...}`.
- `/status`: `rx.fifo` (live cnt / rd / wr / avail / offset), `rx.conf` (UART_CONF1 receive thresholds), `rx.flush`, `rx.mismatch` ...;
  `maxLoopGapMs` / `gcDuringStream` stop at the end of the stream (`maxLoopGapSinceStreamEndMs`, `gcSinceStreamEnd` count afterwards);
  gen self-tests print `overshoot` (the stop test runs per time-sliced step, so bytes / lines differ by up to one step between boots).
- `/reopen?n=3&boot=<bootId>[&rxfix=0|1]` closes and reopens the port n times and logs `reopen #i: rx fifo at open cnt .. rd .. wr .. avail .. offset ..`.

**Pi / ESP steps** (boot id from `/status`; `B=<bootId>`):
1. Normal: `/start?mode=paced&boot=` ... expect `rx flush at start: discarded 0 B`, `gate=pointers`, `rx check ... MATCH`, `count-vs-pointer: mismatch 0/..` or a small constant offset (e.g. `maxOffset 2`) and `stranded 0`, state `done`, `missingAcks 0`.
2. Reproduce the offset on purpose: `/start?mode=paced` (rxfix=1) to the end, `/reopen?n=3&boot=B` (note `offset` in each `rx fifo at open`), then `/start?mode=paced&rxfix=0&boot=B` (the port is reopened because the options differ).
   Old behaviour expected: stream sends everything, `acks` one short; after 5 s: `state done`, `missingAcks 1`, `WARN missing acks: 1 ...`, `rx fifo now: cnt 0 ... avail 2 offset 2`, `stranded` > 0.
3. Stop / restart: `/start?mode=paced`, after ~10 s `/stop?boot=B` (acks in flight), `/start?mode=paced` again (same port): `rx flush at start: discarded N B` with N = the bytes of the in-flight acks.
4. Missing-ack timeout on purpose: start the simulator with `python3 pi/printer_sim.py --drop-ack-at 35086 ...` (no ok for the last line; `--drop-ack-at 1000` drops one in the middle: the window shrinks to 3 and the stream still finishes). The run must end by itself 5 s after the last line: `state done`, `missingAcks 1`, `WARN missing acks: 1 (all 35086 lines sent, 35085 acked, ...)`, then `rx check` and the dump.

## v88: default UART driver is idf

Stock `moddable` cannot transmit on UART2 under IDF 6.1 (and 5.4): `UART_NUM_MAX` is an enum, so the
`#if UART_NUM_MAX > 2` test in Moddable's `serial.c` is false and port 2 aliases UART1 (v84). `idf` is
Espressif's uart driver, so it is now the default (`manifest.json` `uartDriver`, the fallback in `main.js`
and `serial-io.js`, and the first choice on the status page). `moddable` and `moddablefix` stay selectable
with `driver=` / `mcconfig … uartDriver=`. The pointer-based RX gate (v87) still applies only to the
moddable variants; `idf` always reads (its ISR owns the FIFO). A `/start` with no `driver=` uses `idf`.

## v89: Wi-Fi disconnect reason codes (why two attempts?)

Every boot on Richard's Xfinity AP has taken two join attempts (`wifi.attempts 2`, `connectMs` about 10002,
same IP `10.0.0.39`, scan found the SSID on channel 1 at rssi -52). That is more likely a stale association
making the first auth/assoc time out than a DHCP refusal (an IP problem would show up after association,
not as a second `connect()`).

**What Moddable exposes.** `embedded:network/interface/wifi` (`wifi-esp32.c`) delivers only
`onChanged("connection")` / `onChanged("address")`. `connection` is 200 (down), 300 (connecting), 400
(associated, no IP yet) or 500 (got IP). The IDF reason code is not passed. The older `wifi` module's
`onNotify("disconnect", reason)` is only `0` or `-1` (password-ish handshake failure); it never forwards
`wifi_event_sta_disconnected_t.reason`.

**What we added (no SDK patch).** `wifidiag-native.c` registers a *second* IDF event handler (allowed;
Moddable's handler is left alone) and records `STA_CONNECTED`, `STA_DISCONNECTED` (with the reason) and
`GOT_IP`. `wifi-session.js` logs one line per event and puts `wifi.attemptsLog` / `wifi.events` /
`wifi.firstAttemptAssociated` on `/status`.

Example console lines (times are ms from the start of the session):

```
wifi: attempt 1 at 12 ms
wifi: associated at 812 ms (attempt 1)
wifi: disconnect 202 AUTH_FAIL at 2812 ms (attempt 1, associated yes)
wifi: retry in 1000 ms (attempt 1, 2812 ms elapsed)
wifi: attempt 2 at 3814 ms
wifi: associated at 4120 ms (attempt 2)
wifi: IP address 10.0.0.39  (attempt 2, connect 4500 ms)
```

If the first attempt never associates: `wifi: disconnect 201 NO_AP_FOUND at 2012 ms (attempt 1, associated no)`
and `/status` has `firstAttemptAssociated: false`.

**What the reason codes mean** (IDF `wifi_err_reason_t`; 4 is named `DISASSOC_DUE_TO_INACTIVITY` in IDF 6.1
and `ASSOC_EXPIRE` in older headers — we log `ASSOC_EXPIRE`):

| code | name | likely meaning |
| --- | --- | --- |
| 2 | AUTH_EXPIRE | AP dropped / refused authentication; a leftover station entry on the router is a common cause |
| 4 | ASSOC_EXPIRE | AP disassociated the station for inactivity (or a stale association) |
| 15 | 4WAY_HANDSHAKE_TIMEOUT | 4-way handshake timed out (password, AP busy, or stale PTK) |
| 200 | BEACON_TIMEOUT | lost beacons — weak signal or the AP went away (less likely at rssi -52) |
| 201 | NO_AP_FOUND | the AP was not seen (wrong SSID, 5 GHz-only, out of range) — unlikely if the scan finds it |
| 202 | AUTH_FAIL | AP rejected authentication |
| 203 | ASSOC_FAIL | authenticated but association was rejected (table full, or stale) |
| 204 | HANDSHAKE_TIMEOUT | handshake timed out (similar to 15) |

`firstAttemptAssociated: yes` plus a reason in the 2 / 4 / 202 / 203 group, before any IP, is a
link/auth problem (router-side stale association is in this bucket). `associated yes` and then a long
sit at `connection=400` with no disconnect would look like DHCP. `associated no` plus 201 / 202 / 203
is "never joined", not an IP issue.

**Experiment knobs** (all off by default; they are not a fix):

- `mcconfig … wifiPreDisconnect=1` — call `wifi.disconnect()` before the first `connect()`, in case the
  radio still looks associated to the AP from a previous boot.
- `mcconfig … wifiLog=1` — `esp_log_level_set("wifi", INFO)` so IDF lines like `wifi:state: auth -> init (0x…)`
  also appear (only if that log level was compiled in).
- `mcconfig … wifiAttemptMs=8000` — if an attempt is still not up after 8000 ms, disconnect and retry.
- After boot, without reflashing: `wget -qO- 'http://10.0.0.39/wificycle?preDisconnect=1&boot=<bootId>'`
  (page button "wifi cycle (pre-disconnect)"). `idfLog=1` and `attemptTimeout=` are accepted on that URL too.
  Needs `&boot=` like the other diagnostics. This closes the current station session and starts a new one.

No change to the default retry behaviour otherwise. Credentials stay on the mcconfig command line.

## v90: first AUTH_FAIL retries immediately (no scan)

**Hardware (v89, boot `7d07a32a`, after an RTS hard reset).** Attempt 1 at 90 ms, `disconnect 202 AUTH_FAIL
at 2681 ms (attempt 1, associated no)`, then a diagnostic scan (ended ~5112 ms) plus the old
wrong-password hint, a 1000 ms retry delay, attempt 2 at 6119 ms, associated at 8572 ms, IP at
connect 10003 ms. The router rejected the first 802.11 auth (a stale station entry for our MAC after
reset). The password is fine, and DHCP is not involved. About 3.4 s of that 10 s was our own
overhead (scan + 1 s delay).

**Now.** After a failure on attempt 1 (any reason), retry immediately (`wifiRetryMs`, default 0) with
no scan and no hint. A 0 ms delay is safe: `onChanged` already runs after the IDF disconnect handler
has returned, so no extra tick is required. The diagnostic scan and the hint run only if attempt 2
(or a later attempt) also fails. The hint now says that a single AUTH_FAIL (or AUTH_EXPIRE /
ASSOC_FAIL) on the first attempt then a successful join is normal — the router often rejects 802.11
auth for a MAC it still thinks is associated after a reset — and that the password is not the first
suspect. Later retries still use 1, 2, 4, … s backoff (`wifiRetryMs` only affects the first retry).

Expected console after a reset (times from the v89 run, with the 3.4 s overhead removed: first
AUTH_FAIL still takes ~2.6 s, the second join ~3.9 s, total around 6–7 s):

```
wifi: attempt 1 at 90 ms
wifi: disconnect 202 AUTH_FAIL at 2681 ms (attempt 1, associated no)
wifi: retry in 0 ms (attempt 1, 2681 ms elapsed)
wifi: attempt 2 at 2681 ms
wifi: associated at ~5100 ms (attempt 2)
wifi: IP address 10.0.0.39  (attempt 2, connect ~6500 ms)
```

`mcconfig … wifiRetryMs=50` if you want a short first-retry delay instead of 0.

## v91: the Drawing app served from the ESP32 (`/app/`)

**Idea (Richard, pt148u).** The single-file IIFE page (`es6_iife_drawing_anyui.py`) runs without the PWA: from the iPad's local
files (Files app / Textastic / a local `http.server`) or straight from the ESP32. The ESP32 holds one copy in flash and can hand
it out (**Download app**), so the app works offline on the iPad; scripts move by Upload/Download (zip) and by the clipboard.
v91 is step 1 (the app). Step 2 (scripts stored on the ESP32) is only planned, see the end of this section.

### Build and flash (Pi)

```sh
cd ~/path/to/Grok/cutter-es6
sudo apt install python3-bs4                    # once (the bundler uses bs4; or: pip install beautifulsoup4)
/usr/bin/python3 esp32-stream/tools/build-app.py   # -> esp32-stream/appdata/cutter-app.{gz,raw,meta}   (run again after any app change)
#   run it BEFORE `source $IDF_PATH/export.sh` or with /usr/bin/python3: the IDF python has no bs4
cd esp32-stream
# then exactly the build / deploy commands of "Pi commands" above (mcconfig -i -m -p esp32/nodemcu -t build|deploy ssid=… password="$WIFI_PW")
```

`build-app.py` converts `drawing_anyui.html` + its modules to one page, inlines `drawing_anyui.css`, embeds `favicon.svg` and
`icon-180.png` as `data:` URLs (the manifest link is dropped), and prefixes a head script that sets `window.CUTTER_APP_DOWNLOAD`
**only** when the page is served over http(s) from a path starting with `/app` (so the **Download app** button never shows on
`file://`, a local web server or GitHub Pages). The output is reproducible (PYTHONHASHSEED is pinned). Without `appdata/` the
firmware still builds (mcconfig warns "no data match") and `/app` answers 503 "app not built".

### URLs (iPad, same Wi-Fi; the board is usually 10.0.0.39)

| URL | |
| --- | --- |
| `http://10.0.0.39/app/` (also `/app`) | the app (gzip when the browser accepts it; 304 on a repeat visit via the etag) |
| `http://10.0.0.39/app/download` | the same page uncompressed with `content-disposition: attachment; filename="cutter-drawing.html"` |
| `http://10.0.0.39/app/download?gz=1` | the same bytes gzip-encoded (for testing what your browser saves) |
| `http://10.0.0.39/` | status page, now with a link to `/app/` |

In the app: open the Files rail button, **Download app** (only on `/app*` over http) saves `cutter-drawing.html`; **Paste** makes a new script
from the clipboard text; Copy (script / log) works without a secure context.

### How it is served

* The three files are flash resources (manifest `data`), looked up with `Resource`; a response body is a `Uint8Array` **view** of the
  resource written in `onWritable(count)` pieces, never copied to the heap. Only the socket buffers are used per transfer.
* Headers: `content-type: text/html; charset=utf-8`, `content-length`, `content-encoding: gzip` (page), `vary: accept-encoding`,
  `etag` (`"<sha256[:16]>"`, `-gz` suffix for the gzip variant), `cache-control: no-cache` (revalidate, 304) for the page and `no-store`
  for the download, `x-content-type-options: nosniff`.
* **While a G-code stream runs `/app*` is refused** (503, `retry-after: 30`, text says to try again after `/stop`). Reason: the printer feeds
  on the paced "ok" handshake and the 10 ms heartbeat, a page transfer is 71 KB (gzip) / 243 KB (download) of TCP plus extra sockets on a
  board with ~70 KB free heap, and the app is not needed during a print. `/status`, `/stop` and the rest of the status page are unaffected.
  At most 2 app transfers run at once (the third gets 503, `retry-after: 5`; slots of vanished clients expire after 60 s).
* `/app/download` serves the **uncompressed** copy on purpose: it is the same file on every browser and needs no `content-encoding`
  support on the save path. The flash cost of keeping both copies is 243 KB.

### Sizes and flash (measured, `mcconfig -p esp32/nodemcu` with IDF 6.1, instruments on)

| | bytes |
| --- | --- |
| bundle, raw | 242,952 (237.3 KiB) |
| bundle, gzip -9 | 71,144 (69.5 KiB), 29 % |
| resources in flash (gz + raw + meta) | 314,152 |
| firmware `xs_esp32.bin` | 1,726,480 (0x1a5810) |
| app partition (`factory`) | 4,128,768 (0x3f0000) |
| free in the app partition | 2,402,288 (58 %) |

Partition table (stock `esp32/nodemcu`, 4 MB): `nvs` 0x9000 +0x6000, `phy_init` 0xf000 +0x1000, `factory` 0x10000 +0x3f0000. The values
change slightly with every code change; the build prints "xs_esp32.bin binary size … free".

### Clipboard and secure contexts

`http://10.0.0.39/app/` is **not** a secure context: no `navigator.clipboard`, no service worker. The app now works there:

* `es6/clipboard.js`: `copyText` uses `navigator.clipboard.writeText` when `isSecureContext`, else (or when it rejects) a hidden
  `<textarea>` + `document.execCommand("copy")` (needs the button tap as the user gesture; iOS needs `setSelectionRange`, done).
  `pasteText` uses `navigator.clipboard.readText` when available, else a visible dialog with a `<textarea>` (long-press, Paste, OK).
* The service worker registration is skipped unless `window.isSecureContext` and is wrapped in try/catch; GitHub Pages (https) and the
  PWA are unchanged (`sw.js` precaches `es6/clipboard.js`, VERSION `cutter-offline-v91-20261207`).
* The other clipboard users (`cutter_anyui_main.js`, `widget-upgrader.js`, `drawing.html`, `index_anyui.html`) are not part of the Drawing
  bundle and are unchanged.

### Two bugs found in the bundler (fixed)

`es6_iife_drawing_anyui.py` produced a page that did not even parse: (1) its comment stripper cut the line at `/^Examples\//` in
`saveExampleCopy` (regex literal ending in `\/` followed by `/`: now `/^Examples\x2f/`); (2) `import { isTrashPath, … }` was rewritten
to `isTr:hPath` (the regex `(\w+)\s*as\s*(\w+)` matched the letters "as" inside identifiers; `export { … }` lists had the same
`split('as')`): now the keyword `as` only. `host/test-app-route.js` parses every inline script and checks that each imported name is
exported by the module it comes from (151 names).

### iOS Safari notes (not testable on the box; please try)

* Page: gzip with `content-encoding` is standard and Safari decodes it. If it ever shows raw gzip bytes, open `/app/download` instead.
* Download: Safari offers "Download" for an `attachment`; the file lands in Files > Downloads as `cutter-drawing.html`. If Safari saved a
  `.gz` for `?gz=1` that would be a browser bug; that is why `/app/download` is the raw copy.
* A downloaded `cutter-drawing.html` tapped in the Files app opens a preview that may not run the script; open it in a browser instead
  (Textastic's preview, or Pythonista's `python3 -m http.server` and `http://localhost:8000/cutter-drawing.html`). `localStorage` there is separate from the
  `http://10.0.0.39` origin: scripts do not carry over; use Download (zip) / Upload, or Copy / **Paste**.
* `navigator.share` (Download scripts as a share sheet) is also secure-context only; on `http://` the Download button falls back to a normal
  blob download (`scripts.zip`).
* Safari keeps `http://` pages' storage only until ITP's 7-day rule evicts it for sites you did not use: export scripts you care about.

### Tests

`node host/test-app-route.js` (Node: route headers, every window size 1..∞ with complete bytes, 304, gzip-only / raw-only builds, 503 policy,
2-transfer cap and stale slots, "not built"; **the bundle builds**, is self-contained and reproducible, the gz resource round-trips to the raw
page and all inline scripts parse; clipboard fallback and paste dialog with a fake DOM). `MODDABLE=… sh host/test-app-http.sh`: the Linux host
build's real Moddable HTTP server serves the real resources: `curl` compares every byte of `/app/`, `/app`, `/app/download`, `?gz=1`,
checks headers, 304, two parallel downloads, then `/start`, 503 while streaming, `/stop`, 200 again. The 9bf68209 (host XS) and 6b7c6f19
(Node) checksums are unchanged.

### Step 2 (planned in v91, built in v92 — see "v92" below): scripts stored on the ESP32

* **Partitions.** The stock table has no data partition besides `nvs` (24 KB, key/value: `Preference`) and `phy_init`. Moddable creates a
  file partition itself: with `"defines": {"file": {"partition": "#storage"}}` (set by `$(MODULES)/files/file/manifest.json` on esp32) and
  no `storage` line in the CSV, `mcmanifest.js` carves `storage, data, spiffs` of **0x10000 (64 KB)** out of `factory` (0x90000 with
  `file.fat32`). That leaves a 0x3e0000 app partition (3.88 MB, firmware 1.65 MB). The size is fixed in `mcmanifest.js` unless
  `PARTITIONS_FILE` points at an own CSV; a 64 KB SPIFFS holds dozens of 2–5 kB scripts (SPIFFS has a per-file overhead of a few hundred bytes to one page).
* **Filesystems.** `modules/files/file/esp32/modFile.c` (the `file` module, root `/mod/`) mounts SPIFFS (`esp_vfs_spiffs`) by default, FAT with
  wear levelling with `file.fat32`; `modules/files/file/manifest_littlefs.json` (used on nrf52 / pico, and it has an esp32 branch: partition
  `#storage`, dependency `esp_partition`) gives LittleFS (`modLittlefs.c`, `lfs.c` in the SDK) with power-loss safety, which is the better
  fit for "write a script, never corrupt the others". Needs the `"include"` of the right manifest; costs some tens of KB of flash code and a few KB of heap (not measured).
* **Flash while streaming.** A flash erase/write disables the flash cache for its duration (typically tens of ms for a 4 KB sector; not measured here), which can stall the stream and Wi-Fi: refuse writes while a stream runs,
  same policy as `/app`. Reads are fine.
* **Plan.** `GET /scripts` (list), `GET /scripts/<name>.js`, `PUT /scripts/<name>.js` (small, buffered, <= 16 KB), `DELETE`; the app gets a
  "Device" folder in the file tree that talks to these routes when served from `/app/`. `HTTPServer` in this SDK reads request bodies in
  `onReadable` pieces, so PUT needs the same chunked pattern as the response side.

## v92: print jobs from script text, and scripts saved in flash

v92 is the device half of task GB-10: `POST /job` and the `/scripts` store. The app half (a read-only **Device** folder,
"Save to device" / "Send job", and a **Printer** status panel on the right rail) is v93.

### Feasibility (measured on the box with IDF 6.1, `mcconfig -i -m -p esp32/nodemcu`, unless marked)

* **Compiling at run time works.** XS on the ESP32 keeps its parser if the firmware's bytecode references
  `eval`, `new Function` or `Compartment`. `"strip": "*"` in `manifest_base.json` drops only the natives that nothing references.
  A probe build (`globalThis.__probe = (s) => new Function(s)`, nothing else changed) was **+88,560 B** of flash: 1,815,040 B
  against 1,726,480 B for v91.
* **v92 firmware: 1,919,728 B** (0x1d4af0), which is +193,248 B over v91. That covers the parser, `DrawingRepl` and its modules
  (`drawing-repl`, `spoke-mesh`, `site`, `ata`, `intersect`; the `EXAMPLES` texts come along), LittleFS, the job and store
  modules, and memdiag. The new 3,648 KB app partition still has **1,815,824 B (49%) free**. Static DRAM is 36,352 B
  (`.data` 16,576 + `.bss` 19,776); IRAM is 58,075 of 131,072.
* **Heap.** The ESP32 itself is not measured yet; the numbers below are estimates or host figures.
  * v75 measured ~132 KB system free before Wi-Fi and ~99 KB after `wifi_init`.
  * While a stream runs, the system heap is nearly flat. On the host it peaks ~0.5 KB above idle; the UART driver's
    buffers are allocated when the port opens. The XS chunk / slot heap is sized at boot (see "Heap sizes").
  * Compiling allocates the parser from the system heap.
    * Host (64-bit malloc counters): peak **+99,160 B** for the app's 3 KB spine example (first job; ~70 KB of that is XS heap
      growth the job keeps), and **+77,808 B** for the duck-via-library job.
    * Expect roughly half of that on the 32-bit ESP32 (pointers are 4 bytes).
    * Every `POST /job` reply and `/status` (`job.last.mem`) reports the device's real numbers:
      `mem.before.free`, `mem.after.free`, `mem.peakExtra` (`heap_caps_monitor_local_minimum_free_size_*`), and `largest` / `minFree`.
      Please paste one reply after flashing.
  * Below `jobMinFree` (32768 B system free) a job is refused with 503, because XS reboots the board when the parser runs out of memory.
* **Line numbers.** XS release / instrument builds keep no line table. A syntax error is reported as `phase: "syntax"` with
  the XS message (for example `missing expression`) and no line. Runtime errors give the message, plus a line only on a debug build.
  For lines, run the script in the app first (V8 / JavaScriptCore report them). v93 will check the syntax in the browser before sending.
* **Imports (v107l).** A job script has the same API as an app script: its only globals are `load` and `print` (print also
  goes to the console); `ui` is undefined on the board. A script's return value is its default export and `load(path)` returns it.
  For `load(path)`, the lookup order is:
  1. a built-in site library (es6/site.js, preloaded and frozen in flash): `blocks`, `spoke`, `gcode`, `geom`, `brickwork`;
  2. a built-in Example (`load("Examples/hotendPrimer")`; the text is in flash, es6/drawing-repl.js EXAMPLES);
  3. the saved device script of exactly that name (`load("duck")` runs `/scripts/duck.js` and returns its result).
  Each loaded script runs once per job; a load cycle fails with `load cycle: a → b → a` (phase "library").
* **Fallback (not needed).** Had the parser been too big, the fallback was JSON job descriptors that call built-in builders with parameters.
* **Chosen: `new Function` + the app's own `DrawingRepl`**, subclassed for the device. One script language on both sides, and
  the app's examples run unchanged: the `SPINE_PRINT_SCRIPT` example as a job prints the same bytes as the built-in duck
  (host XS 9bf68209, Node 6b7c6f19). The rejected options:
  * `Compartment` / `ModuleSource`: more code, and import maps for little gain.
  * Moddable mods (`mcrun`): they need host-side compilation.

### Job format and endpoints

```
POST /job            content-type: application/json (required: a cross-site page cannot send it without CORS preflight)
{ "name": "duck",                       optional, for /status and the log
  "script": "const { outline } = await load(\"duck\"); … return { print3D: (p) => job };",
  "printer": { "temp": 205, "bed": 60, "filament": 1.75 },   optional: defaults for printer() in the script (es6/gcode.js printerDefaults)
  "start": true,                        optional, default true: stream at once; false = compile only, /start streams it
  "mode": "paced", "baud": 115200, "inflight": 4 }           optional, as /start
```

What gets printed (v107l): the block from the result's `print3D(p)`, p = printer(job.printer + result.printer). The old
`stream` / `downloadGcode` / `show3D` globals are gone; render2D / render3D are never called on the board.

Replies:

| status | when | body |
| --- | --- | --- |
| 200 | compiled | `{id, name, ok: true, ms, via, cursor: "generator", devScripts, mem, log, started, status}` |
| 400 | the script failed | `{ok: false, error: {phase: "syntax"\|"runtime"\|"library"\|"result"\|"request", name, message, line?, script?}, log}` (`library` = a saved script failed; `script` names it) |
| 409 | busy | a stream is running (GET /stop first) or another job is compiling |
| 411 / 413 / 415 | bad request | no content-length / over `maxJob` + 4 KB / not JSON |
| 503 | low memory | system heap below `jobMinFree` |

The last result (without log) stays in `/status` as `job.last`. `job.loaded` is what `/start` streams and `job.streaming` is
what is on the wire. A failed job leaves the built-in duck loaded. The duck is released while a job compiles and rebuilt
when it is needed again.

```
GET    /scripts                {ok, scripts: [{name, size}], bytes, total, used, maxScript}   (total / used: LittleFS bytes)
GET    /scripts/<name>.js      the text (text/javascript)
PUT    /scripts/<name>.js      body = the text (content-length required, <= 32 KB); streamed to <file>.tmp, then renamed over the old one
DELETE /scripts/<name>.js
```

* **Names:** segments of `A-Z a-z 0-9 space - _ .`, `/` between segments, no `..`, 64 characters at most. `lib/duck.js` is
  stored as the file `lib%2Fduck.js`.
* **While a stream runs:** PUT and DELETE return 409 (a flash write stalls the cache). GET works.
* **When full:** 507.

**CORS.** Same-origin use from `http://10.0.0.39/app/` needs no CORS. For an offline copy on `http://localhost:8000`
(Pythonista `http.server`):
* `Origin: http://localhost:*` or `http://127.0.0.1:*`, plus the `corsOrigins` config, gets `access-control-allow-origin: <origin>`
  and `vary: origin`.
* `OPTIONS` answers 204 with `allow-methods GET, POST, PUT, DELETE, OPTIONS`, `allow-headers content-type`,
  `allow-private-network true` (Chrome's private-network preflight) and `max-age 600`.
* Any other origin gets 403 for OPTIONS and for every non-GET.
* An https page (GitHub Pages) cannot call `http://10.0.0.39` at all: browsers block it as mixed content.
* The old `GET /start` and `/stop` can still be triggered by any page on the LAN, as before v92.

### Flash layout (`partitions.csv`)

```
nvs      data nvs     0x9000    24K
phy_init data phy     0xf000     4K
factory  app  factory 0x10000  3648K    (was 0x3E0000 with the 64 KB default storage)
storage  data spiffs  0x3A0000  384K    LittleFS ($(MODULES)/files/file/manifest_littlefs.json, root "/")
```

* LittleFS gives each file its own 4 KB block. 384 KB holds roughly 80 scripts; the default 64 KB would have held ~13.
* The first boot after flashing the new table formats `storage`: the mount fails and the module formats it. Nothing else is
  lost; the factory app is rewritten by the deploy.

### Pi: build, flash, test

```sh
cd ~/Grok/cutter-es6/esp32-stream
/usr/bin/python3 tools/build-app.py                 # the /app bundle (before export.sh: the IDF python has no bs4)
export MODDABLE=~/Projects/moddable PATH=~/Projects/moddable/build/bin/lin/release:$PATH IDF_PATH=~/esp32/esp-idf-v6.1
source $IDF_PATH/export.sh
export UPLOAD_PORT=/dev/esp32-console
read -rs WIFI_PW                                    # never in the repo
mcconfig -i -m -p esp32/nodemcu -t build  ssid="YourSSID" password="$WIFI_PW"   # check: "Smallest app partition is 0x390000 bytes"
mcconfig -i -m -p esp32/nodemcu -t deploy ssid="YourSSID" password="$WIFI_PW"   # writes the new partition table too
# console as in "Pi commands" (pi/esp32log.py); wait for "scripts: 0 in /" and "wifi: open http://10.0.0.39/"
# other tab: store + compile only (nothing is printed); prints the device's mem numbers for each job
sh pi/job-smoke.sh 10.0.0.39
# full print of the duck through a saved library script: printer_sim first, then
python3 pi/printer_sim.py --port /dev/gcode-uart --buffer 4 --speed 20000 --idle 30 &
sh pi/job-smoke.sh 10.0.0.39 --print                # fnv must equal the board's built-in duck fnv
```

By hand:

```sh
curl -X PUT --data-binary @myparts.js http://10.0.0.39/scripts/myparts.js
curl -H content-type:application/json -d '{"script":"stream(await load(\"myparts/cutter\"), printer({temp: 205}))","start":false}' http://10.0.0.39/job
```

### Tests (host)

* `node host/test-job.js`
  * the store: names, streaming upload, replace, abort / incomplete, limits, full.
  * the runner: the spine example becomes the duck, V8 6b7c6f19; printer settings; the device library (store / load), whose
    show3D is ignored; errors (syntax, runtime line, library with its line, nothing printed, bad requests).
  * `job-cursor`, and `http-body` (CORS, body route: chunks, 411 / 413, async, errors).
* `MODDABLE=… sh host/test-job-http.sh` uses the real Moddable HTTP server of the Linux host build, with the scripts in a
  temp directory. It checks:
  * PUT / GET / list / replace / bad name / 413 / 404, and 415 / syntax / runtime / nothing-printed jobs;
  * compile only, CORS preflight and 403;
  * a paced stream of the duck loaded from the saved `duck.js`, with 409 for job / PUT / DELETE while streaming;
  * the device checksum 9bf68209 and 35,089 lines, then DELETE and a job that now fails.
* The existing tests all pass unchanged: `run-host.sh free|paced` (9bf68209), `test-app-http.sh`, `test-app-route.js`, and
  the other `host/test-*.js`. `es6-cb/bench-compare.js` gives 6b7c6f19 under Node for the built-in duck; `es6-cb/run-xs.sh` (stock xst) prints
  2097e510 / 35,086 lines for its `duck` bench case, which uses different printer settings than the board's built-in duck (9bf68209, 35,089 lines).

## v93: the app's Device folder, Send job, and the Printer panel

The app half of GB-10, on top of v92. The board side is unchanged except for two things:
* optional `expect: {lines}` in a job, for a progress %;
* the finished stream and the UART port are released before a compile (see "Memory" below).

### In the app (`drawing_anyui_main.js`, `es6/device-client.js`)

* **Printer address.** When the app is opened from the board (`http://10.0.0.39/app/`), the address is the board itself.
  Elsewhere, tap **Printer** on the right rail, then **Address** (for example `10.0.0.39`). The address is kept in
  localStorage (`cutter.device`); clear the field to forget it.
* **Device/** is a read-only folder next to **Examples/**: it lists `GET /scripts`.
  * Tap a script to open the device copy, like an example. **Save copy** keeps an edited copy in the app; **To device**
    replaces the copy on the board; **Delete** removes it from flash after a confirmation.
  * New scripts, Paste, Rename and zip upload are refused inside Device/.
  * **Refresh** in the file toolbar re-reads the list. A "tap to retry" leaf is shown while the board is unreachable.
* **To device** (in the editor bar) saves the open script on the board. The name is asked and defaults to its app path
  (unsupported characters become `_`); replacing an existing script needs a confirmation. The browser checks the syntax first.
* **Send job** (in the editor bar):
  1. checks the syntax in the browser (Safari and Firefox also give the line). A broken script is not sent.
  2. asks for the printer settings: nozzle °C, bed °C, filament, nozzle diameter, mode `paced` / `free`, baud, and
     start now / load only. They are kept in localStorage (`cutter.jobSettings`).
  3. posts the job and opens the Printer and Log panels. The board's `print()` lines are relayed to the Log as `device: …`.
     A device error shows phase, line if any, and message: `err device job: library error in device script duck line 3: …`.
  * The settings become the defaults of `printer()` in the script; values the script sets itself win.
* **Printer panel** (right rail, new printer icon). It polls `/status` only while the panel is visible and the page is
  not hidden: every 1 s while printing or compiling, 3 s when idle, 5 s when unreachable (the last numbers are then shown dimmed).
  * It shows: state and mode, the job printing / loaded, progress (lines · KB · z, and % when the job is known), acks
    (and missing acks), time and lines/s, checksum, Wi-Fi, the system heap (free / largest / low-water mark; red below 32 KB),
    the last job (✓ ms, cursor, compile heap) or its error, warnings and UART write errors.
  * **Stop** asks for confirmation, then sends `GET /stop`.
* **load() in the app** (v107l): site library, Example, then the app script of that name, then the device's copy (`Device/name`
  or a bare name, as on the board). So a job script that uses `load("duck")` also runs in the app before you send it.
* **Service worker:** none in the single-file bundle (v92). `sw.js` is `cutter-offline-v99-20261210` (v98: `-v98-20261210`) and precaches
  `es6/device-client.js`.

### Cross-origin use (downloaded copy on Pythonista's http.server)

`http://localhost:8000/cutter-drawing.html` → **Printer** → **Address** `10.0.0.39`. The board allows `http://localhost:*` and
`http://127.0.0.1:*` (v92 CORS), so list / read / save / delete / job / status all work. That is tested with Chrome below.
Safari on iPad should behave the same way (not testable here).
An https copy (GitHub Pages) cannot reach the board: the Printer panel says "an https page cannot reach http://… (mixed
content): open the app from http://…/app/".

### Memory

Before a compile, the board now closes the UART port and drops the finished stream. They held the previous job's cursor
state and the UART driver buffers. `/start` reopens the port, and `/status` keeps the last stream's numbers. On the host
this brought the second job's compile peak from +162 KB back to +78 KB.

### Tests

* `node host/test-device-client.js` (no browser): addresses, request URLs / methods / headers, unreachable / timeout / HTTP / job
  errors, mixed content, the syntax check, device names, Printer panel rows, Device folder nodes.
* `MODDABLE=… sh host/test-app-browser.sh`: headless Chrome against the Linux host build. Not needed on the Pi; it needs Chrome.
  1. First, same origin: the app from `/app/`.
     * Printer panel: state and Wi-Fi.
     * Device/ lists `duck` (uploaded with curl); opening it shows the device copy read-only with Delete.
     * `+ Script` is refused inside Device/. A new script with a syntax error is caught in the browser and not sent.
     * **Run** locally imports `duck/outline` from the device.
     * **Send job** (form) → compiled on the device, printing paced; the device log is relayed.
     * The panel shows progress, then done with checksum 9bf68209.
     * **To device** saves `lib2.js`.
  2. Then the same run from `http://localhost:8000/cutter-drawing.html`, cross-origin with the address set in the panel.
  3. Finally, it checks that the bundle never requests `sw.js`.
* The v92 tests pass unchanged: `test-job.js`, `test-job-http.sh`, `run-host.sh free|paced` (9bf68209), `test-app-http.sh`,
  `test-app-route.js` (the bundle builds, is self-contained, and all inline scripts parse), and the other `host/test-*.js`.
###  v83: free mode with driver=idf, "output full", and a tio disconnect

`/start?mode=free&driver=idf` used to throw `Exception Error: output full` once the 1024-byte IDF
TX ring filled (paced mode, 4 lines in flight, almost never fills it). v83 writes only as many
bytes as the ring will take and retries the remainder on the 8 ms kick; timer callbacks are
guarded so that exception should not reach XS.

If tio on the **console** (`/dev/esp32-console`) prints `Disconnected` after those errors, the
board may have reset (an uncaught exception in a Timer callback aborted XS in v78) or the CP2102
USB device may have dropped. After it happens, check rather than assume:

- Re-open the console (`tio /dev/esp32-console` or `python3 pi/esp32log.py`) and look for a fresh
  boot banner / a new `bootId` in `/status` (a live board that did not reset keeps the same id).
- `ls -l /dev/esp32-console /dev/gcode-uart` (udev names gone or a new `ttyUSB*`?).
- `dmesg -T | tail` for `usb`, `cp210`, `ttyUSB`, or `disconnect`.

The G-code itself uses LF line endings. A raw tio session on `/dev/gcode-uart` will look
"staircased"; that is not a baud or data error. View it with:

```sh
tio -m INLCRNL /dev/gcode-uart -b 115200
```

## v104: job sinks and POST /gcode/exchange (app loopback / 3D mirror)

`POST /job` (and `GET /run?...&sink=`, `/start?...&sink=`) take `sink`:

- `"uart"` (default): as before.
- `"app"`: loopback. The stream writes into a 2 KB line queue instead of UART2; the app's PrinterSim fetches lines with
  `POST /gcode/exchange` and returns its replies (`ok`, `ok T:...`) in the next request, so paced inflight backpressure works end to end
  (default inflight 32 for this sink). No app polling for 60 s ends the stream as "stopped" (stuck watchdog).
- `"both"`: mirror. UART2 keeps the ok flow control; every byte UART2 accepted is also copied into a drop-oldest 2 KB queue.

`POST /gcode/exchange` body `{rx?: string[], maxLines?: 32}` (max 64) → `{ok, sink, state, done, lines, dropped?, stats: {lines, bytes, fnv, inflight}}`.
`/status` shows `sink` and `appQueue`. Code: `es6-cb/app-sink.js` (manifest es6-cb list), app side `es6/device-client.js runLoopback`.

Tests: `node host/test-loopback.js`, `MODDABLE=... node host/test-loopback-http.mjs` (host build, real HTTP server),
`node host/test-printer-sim.js`. `printer_sim.mjs` no longer counts sim time while it waits for the first line.

## v105: print3D, preheated simulator, loopback retry

* **Script result key renamed `print` → `print3D`** (no fallback): the job runner calls only `print3D(p)` and reports `via: "print3D"`;
  a script without it (and without stream / downloadGcode / show3D) is "printed nothing". Reflash so the board matches the app.
* **App loopback retry:** `es6/device-client.js runLoopback` removes the sim's ok replies from its queue only after `POST /gcode/exchange`
  answered; a failed request sends them again on the retry (v104 lost them and the board's stuck watchdog stopped the job after 60 s).
* **PrinterSim `preheatFirst`** (the app's loopback / mirror sim and the 3D Print Sim): the first non-zero nozzle and bed setpoints
  are reached at once; later changes ramp at 3 / 1.5 °C/s (nozzle) and 1 / 0.5 °C/s (bed).
* Tests: `node host/test-printer-sim.js` (preheatFirst), `node host/test-loopback.js` (retry keeps the oks), `node host/test-job.js`,
  `MODDABLE=... node host/test-loopback-http.mjs` (duck job via print3D, fnv 5caddcf2).

## v106: seq + goto placement, examples

* Placement is seq(goto(pose), part, …) (es6/blocks.js Goto, place.js); place / arrange build the same seq. es6-cb/cutter-cb.js
  follows seq + goto (stored travel rows), so cutter jobs keep the allocation-free cutter-cb path; no new modules in manifest.json
  (place.js now imports turtle-graphics.js, already in the manifest).
* The duck example puts its centroid at (100, 100): **duck checksum 667f07fc** (35,247 lines, 1,135,887 B; v99–v105: 5caddcf2), updated in
  host/test-job.js, test-loopback-http.mjs, cdp-app.mjs, run-host.sh, test-job-http.sh (test-idf-free.js / test-loopback.js build
  their own duck with the old arrange([place(...)]) form and still get 5caddcf2 — the compatibility check).
* New examples hotendPrimer, starCutter, buildPlate run on the board as they are (load("brickwork").cookieCutter). Reflash
  (~/bin/flash-cutter.sh) so the board and 10.0.0.39/app/ get v106.
* Tests: node host/test-place.js (goto / start / rigid nesting / arrange compat / area + centroid / the four examples as jobs,
  cutter-cb == generator), node host/test-job.js, MODDABLE=... node host/test-loopback-http.mjs (duck job, fnv 667f07fc).

## v107: placeat (travel computed while walking), G-code file from printer_sim

* **placeat([x, y, θ, z?], block)** replaces goto (removed). Inside a seq the walk tracks the head's actual pose from the rows it
  emitted and, at a placeat, travels from there to pose ∘ block.start (Z up, turn, line, turn, Z down, as in v106), then prints the
  block. A block that ends early (a Helix that breaks at its z) or has no interface() (the hotend primer) is no problem; v106
  predicted the end with interface(), so in buildPlate the duck after the primer started 4 mm off (buildPlate fnv 8ee839ad → 36f6c166).
  Duck 667f07fc (35,247 lines, 1,135,887 B), star and primer are unchanged. place(b, pose) = placeat(pose, b); arrange([...]) = seq of placeats.
  Limits: under reverse() there is no travel (only the order is reversed); scale / mirror scale / mirror the target; interface() /
  length() / bound() use a planning pass with predicted travels. Tracking stops after a seq's last placeat.
* es6-cb/cutter-cb.js and cutter-cursor.js: seq + placeat jobs keep the ESP32 fast path ("enter" / "placeat" ops; the travel rows are
  computed when the op is reached, from a tracker that integrates the emitted rows only while a later placeat needs them; the duck job
  tracks nothing, so its rows and 667f07fc are unchanged). No new modules in manifest.json.
* **Capture G-code to a file** (for OctoPrint / Klipper): on the Pi, with the ESP32 wired to /dev/gcode-uart (UART2),

      node ~/Grok/cutter-es6/esp32-stream/pi/printer_sim.mjs --port /dev/gcode-uart --baud 115200 --out ~/job.gcode

  then Send job in the app. `--out FILE` writes every line the simulated printer accepts as plain G-code: N<number> and *<checksum>
  removed, blank lines, comments, the host-protocol-only M105 / M110 / M114 / M115 / M155 and lines the printer rejects (bad checksum or
  line number, the sender resends them) left out; `--comments` keeps ; comments. The file is closed when the run ends (DONE, --idle S,
  --lines N, Ctrl-C, SIGTERM) and the path and line count are printed. printer_sim.py: `--out job.gcode --clean [--comments]` (it does not
  check N / checksums). Use --instant-temp --speed 1000 to finish sooner than the print would take; the file is the same.
  `node pi/printer_sim.mjs --stdio --instant-temp --speed 100000 --out job.gcode < part.gcode` cleans a G-code file the same way.
* Tests: `node host/test-place.js` (71 checks, incl. an early-ending block and a Helix cut off at z = 2), `node pi/printer_sim.mjs --selftest`
  (13), `node ../es6-cb/test-helix.js`, `node host/test-job.js`. sw.js cache cutter-offline-v107-20261213. Reflash (~/bin/flash-cutter.sh) to get v107 on the board.

## v107b: mirror memory fix (sink "both" / POST /gcode/exchange)

* Board log of a mirrored buildPlate (generator cursor): system free 46,792 B before the stream, ~20,000 at its start, then 10,812 -> 1,628 as the XS
  heaps grew once (slot 130,928 -> 139,088 B, chunk 40,960 -> 45,056 B), network bytes 0, "XS abort: memory full", SW_CPU_RESET. Slot used was
  115-135 K of 131 K and chunk used 33-42 K of 41-45 K throughout; sink uart with the same job is fine.
* es6-cb/app-sink.js popLines: one string per line (was one per character, ~25 temporaries per line). exchange() uses new uartStream
  getters linesSent, bytes, acks; stats() (with fnv) only when the stream is over. Reply format unchanged.
* Heap creation (manifest.json: slot heap 4096 slots + 512, chunk 40960 + 4096) is left as is: the increments only size the growth steps.
* Test: node host/test-loopback.js (37 checks). Confirm on the board: instruments "System bytes free" stays > ~10,000 during a mirrored buildPlate and
  slot / chunk available stop growing. Reflash (~/bin/flash-cutter.sh); the app / sw.js are unchanged.

## v107c: App Sim / mirror loop never stops silently (app side; includes v107b)

* Board log (sink app, buildPlate): 896 lines sent, 864 acks, no network traffic, "stuck: no ack for 60074 ms with 32 lines outstanding".
  The board was fine; the app had stopped polling POST /gcode/exchange without a message.
* es6/device-client.js: runLoopback races each exchange against exchangeTimeoutMs (12 s), retries failed / unreadable replies with the oks kept
  (onRetry, 5 times), ends through .catch so onEnd always runs, and has a watchdog (stallMs 15 s, onStall(s, why)). makeDevice.req keeps its timeout
  while the body is read and throws on a 200 reply that is not JSON. drawing_anyui_main.js logs retries and stalls. sw.js cache cutter-offline-v107c-20261214.
* No board change: reflash only to get the new app (/app/) onto the board. Test: node host/test-loopback.js (44 checks).

## v107e: progress sync (Mirror to 3D over UART)

- POST /job accepts `hash` (string, the app's id of the job: FNV-1a of script + printer settings); GET /status returns it as `hash` (first 16 chars). Nothing else is new on the board; the app uses sink "uart" and no longer uses POST /gcode/exchange for UART jobs (still there for sink "app" / "both").
- v107f: the app polls GET /progress every 2 s (`{hash, state, mode, lines, acks}`, small; /status is ~3 KB and polling it during a job ran the board out of memory), re-runs the saved script locally and feeds its printer simulator the first `acks` lines. A different hash means the preview is not the printing job. Reflash needed.

## v107b: mirror memory fix (sink "both" / POST /gcode/exchange)

* Board log of a mirrored buildPlate (generator cursor): system free 46,792 B before the stream, ~20,000 at its start, then 10,812 -> 1,628 as the XS
  heaps grew once (slot 130,928 -> 139,088 B, chunk 40,960 -> 45,056 B), network bytes 0, "XS abort: memory full", SW_CPU_RESET. Slot used was
  115-135 K of 131 K and chunk used 33-42 K of 41-45 K throughout; sink uart with the same job is fine.
* es6-cb/app-sink.js popLines: one string per line (was one per character, ~25 temporaries per line). exchange() uses new uartStream
  getters linesSent, bytes, acks; stats() (with fnv) only when the stream is over. Reply format unchanged.
* Heap creation (manifest.json: slot heap 4096 slots + 512, chunk 40960 + 4096) is left as is: the increments only size the growth steps.
* Test: node host/test-loopback.js (37 checks). Confirm on the board: instruments "System bytes free" stays > ~10,000 during a mirrored buildPlate and
  slot / chunk available stop growing. Reflash (~/bin/flash-cutter.sh); the app / sw.js are unchanged.

## v107c: App Sim / mirror loop never stops silently (app side; includes v107b)

* Board log (sink app, buildPlate): 896 lines sent, 864 acks, no network traffic, "stuck: no ack for 60074 ms with 32 lines outstanding".
  The board was fine; the app had stopped polling POST /gcode/exchange without a message.
* es6/device-client.js: runLoopback races each exchange against exchangeTimeoutMs (12 s), retries failed / unreadable replies with the oks kept
  (onRetry, 5 times), ends through .catch so onEnd always runs, and has a watchdog (stallMs 15 s, onStall(s, why)). makeDevice.req keeps its timeout
  while the body is read and throws on a 200 reply that is not JSON. drawing_anyui_main.js logs retries and stalls. sw.js cache cutter-offline-v107c-20261214.
* No board change: reflash only to get the new app (/app/) onto the board. Test: node host/test-loopback.js (44 checks).

## v107g: switchable sync modes (poll / lean / ws-json / ws-bin), one board link in the app

Long UART jobs crashed the board only while the app polled it (instruments: sockets 1 -> 2-3, system heap shrinking). v107g keeps the
v107f polling as a baseline and adds three alternatives, all in the same firmware, so they can be compared on the same plate.

* Board: GET /progress now returns all progress traits: `{hash, state, mode, lines, acks, bytes, z, free, name}` (free = system free bytes,
  name = the streaming / loaded job). New **GET /sync** on the HTTP port (80): a WebSocket (Moddable `embedded:network/http/server/route/ws/handshake`
  + `embedded:network/websocket/client` attached to the detached socket, no extra port). `ws://10.0.0.39/sync` = JSON text frames,
  `ws://10.0.0.39/sync?bin=1` = binary frames. On connect the board sends every trait, then once a second only the ones that changed. One
  client at a time: a new connection closes the old one; close / error drops it. The hub, its 64-byte frame buffer and state are created on the
  first /sync request (sync-ws.js is preloaded but has nothing mutable at module level). Log lines: `sync: client N connected (ws-json)`,
  `sync: client closed`.
* Shared schema `es6/sync-schema.js` (board and app): trait ids 1 hash u32, 2 state u8 (idle/running/done/stopped), 3 mode u8 (paced/free),
  4 lines u32, 5 acks u32, 6 bytes u32, 7 z f32, 8 free u32; binary frame = repeated `[id u8][value LE]`. Text traits (name) go as JSON text.
* App: `es6/device-client.js makeBoardLink` is one anywidget-like model (`get`, `traits()`, `on("change")`) fed by the chosen mode; the Mirror
  sync and the Printer panel read it.
  - **poll** (default, v107f): GET /progress every 2 s while the Mirror sync runs; the Printer panel polls /status (5 s during a job).
  - **lean**: one GET /progress every 10 s, none while the page is hidden (one at once when it is visible again). During a job the Printer
    panel shows the link's traits over its last /status instead of fetching /status (idle: /status every 10 s).
  - **ws-json** / **ws-bin**: one WebSocket while the Mirror sync runs or the Printer panel is open; reconnects after 3 s if it drops. No
    /status during a job (as lean).
* Select: **Send job** form, last field "Sync (poll / lean / ws-json / ws-bin)"; remembered in localStorage `cutter.syncMode`. Changing it
  stops a running Mirror sync (the next job starts it again).
* HTTP connections: the Moddable server already keeps connections alive (10 s idle timeout) for our replies (all have content-length) and
  closes them on errors; no missing close found. The 2-3 sockets during polling are those keep-alive / closing connections.
* Boot: nothing to remove. The boot duck build and the gc / gen tests are off since v94 (`bootTests` default 0); the "compiled in N ms"
  line is the POST /job compile, not a boot test.

### Test (same plate, dashboard / Printer panel open, Mirror to 3D on)
For each mode (poll, lean, ws-json, ws-bin): pick it in the Send job form, send the plate, keep the app open until DONE, and note from the
instruments lines columns 5 (sockets), 12 (system free bytes) and 15 (chunk heap used): start, minimum / maximum, end. Also note whether the
job finished (line count, fnv). Expected: poll as in v107f; lean fewer sockets; ws modes 1 extra socket that stays open, free bytes flat.
Tests on the box: `node host/test-device-client.js` (schema + link in all modes), test-app-route, test-loopback, test-printer-sim, test-place.
Not built or run on the board / host XS here (no Moddable tools on the box): reflash and check the boot log first.

## v107h: memory trial (on-the-fly bead scan, no per-block caches, stack trees released)
* Spine beads come from a per-layer scan of the cross-section block (no flatArrange / outline table cached on the block); no `_memo` / `_paintCache` Maps on blocks; job-cursor also releases stack(...).outline / .cross. G-code unchanged (buildPlate 36f6c166, 54,813 lines; star 6a475c39; duck 667f07fc).
* XS host estimate for the ESP32: buildPlate live heap ~45-50 KB lower (stream peak ~130 -> ~85 KB); more short-lived garbage per stream (re-scans), so more GCs. Watch slot / chunk used and system free in the instruments during the plate.


## v107i: generator cursor only, ws-json only
* The `cutter-cb` / `cutter-cursor` callback path is removed. Every job (and the built-in duck) streams through job-cursor.js, which pulls rows from the block's `arcs()` generator. `/job` and `/status` report `cursor: "generator"`; the board log line is `job N "name": compiled in M ms via ..., peak +K B`.
* The app always uses the `/sync` WebSocket with JSON text frames (ws-json). The poll / lean / ws-bin modes and the "Sync" field in the Send job form are gone. `GET /progress` still answers with all traits as JSON for curl, but the app does not poll it.

## v107j: Mirror to 3D starts after a 202 restart-compile (app only)
* If POST /job answers 202 (restart to compile on a fresh heap), the app now starts the Mirror sync after the restart when Mirror to 3D is on and the job compiled. Before, the mirror was never started in that case and the 3D view did not move. App change only: reload the app (the board serves the rebuilt app after a rebuild/reflash, or use the downloaded copy); the firmware is unchanged from v107i.

## v107k: start move, Start/End G-code fields, Download uses the dialog
* No initial `G1 X0 Y0 Z0`; repeated identical travel moves are skipped everywhere (gcodeLines, ring/bytes, gcodeSink, 3D preview). The first move goes straight to the first print point with `Z0.000 F6000`.
* Send job dialog: optional Start G-code / End G-code (empty = default, shown as placeholder), remembered like the other settings, sent as `printer.start` / `printer.end`.
* Download and Simulate use the dialog settings; a script's own printer values win over the dialog. Reflash needed. SW cutter-offline-v107k-20261216.

## v107l: load() is import; script globals are only load and print
* A script's return value is its default export; `load(path)` returns it (the whole object). Paths: site libraries (`blocks`, `spoke`, `gcode`, `geom`, `brickwork`), `Examples/...`, the user's scripts (app) and device scripts (app and board). Example: `const { seq, placeat, deg } = await load("blocks"); const { HotendPrimer } = await load("Examples/hotendPrimer");`.
* Cache: a loaded result keeps the hash of its source and the paths it loaded; a later load re-runs it only when that source or a dependency changed (Examples never). Cycles throw `load cycle: a → b → a`. On the board the cache lives for one job (the board restarts after each job).
* Removed: `store`, `define`, `ref`, `forget`, `resetStore`, `list`, `which`, `script` and every other injected global; the board's `stream` / `downloadGcode` / `show3D` print paths (only `print3D(p)` prints). The app's drawing functions are one `ui` object: `render2D(ui)`, `render3D(ui, p)`, and the body's third parameter (undefined on the board).
* Board: the site libraries are plain objects built once in es6/site.js at preload and frozen into flash (never written), so the same paths work in a job. buildPlate now loads HotendPrimer from `Examples/hotendPrimer` on the board too (job `devScripts: ["Examples/hotendPrimer"]`); its own text is 2,173 chars (was 2,644), the primer example 1,409 chars is compiled separately (compile memory is checked for it like for a device script).
* G-code unchanged: star 6df3a793 (15,692 lines), buildPlate 6c30620c (54,463), duck a3f28c7a (35,075), hotendPrimer 5379bc14, spokeCam 46b73e3d, helixDuck f39de378 (Node and xst_instr). Firmware files changed: es6/site.js, es6/drawing-repl.js, es6/blocks.js (Ref removed), esp32-stream/job-runner.js, plus the /app/ bundle. Reflash needed. SW cutter-offline-v107l-20261216.

## v107m: Pose class, fewer allocations in interface / spoke mesh

* es6/blocks.js: `Pose` (x, y, th, z; `init`, `add`, `addArc`) and internal `ifaceInto(ctx, out)` replace the per-compose `{dx, dy, dtheta, dz}` objects; recycled scratch Poses / ctx copies are depth-indexed and created on first use (preload-safe). Scale / Mirror / Reverse / Offset / Paint use recycled ctx copies instead of spreads.
* es6/spoke-mesh.js: per-outline walker reuses one Slice and one Pose and steps from the previous spoke position; `_spoke` reuses its arc buffer.
* CamPlate H=10 (Node): about 1.5x faster streaming, minor GCs 40 -> 14, allocation about 10.1 -> 3.6 KB/line. G-code byte-identical to v107l for all printable Examples and CamPlate (Node and xst_instr). Firmware JS changed (es6/blocks.js, es6/spoke-mesh.js): reflash needed. SW `cutter-offline-v107m-20261217`.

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
* es6/blocks.js: BulgePolyline (bulge = tan(turn / 4), segments + corner hinges on the fly, startPose for placeat) and cxfGlyph(text) for QCAD CXF (PLC, PL, L, A, AR); closed loops flipped so the outer loop is CCW and holes CW. Both exported from load("blocks"). reverseBulges(v) reverses a closed loop in place.
* es6/drawing-ui.js fillPass keeps one fill path across pen-up moves (moveTo for the next subpath) and fills on fill-colour change or at the end, so holes show in 2D.
* Examples/cxfBrickwork: CXF "b" scaled 2.4 (0.6 mm wall), filled + brickPreview. 220 bricks / 108 layers, 0 unmatched cuts.
* Firmware JS changed (blocks.js, site.js, drawing-ui.js, drawing-repl.js): reflash needed. SW cutter-offline-v108c-20261218.

## v108d: nonzero winding in brickwork, cxfGlyph verbatim, .addreverse()
* brickwork spansAt uses the nonzero winding count over the same two min-heaps (down edges +1, up edges -1): a span starts where the count leaves 0 and ends where it returns to 0. Loops may wind either way (CXF/TrueType style), holes opposite. Open subpaths are closed implicitly by a straight segment back to their start, as Canvas fill does.
* cxfGlyph(text) keeps CXF loops as written (no auto-reverse, no { ccw } option).
* .addmirror() is renamed .addreverse() = seq(b, reverse(b)); the star and rounded-rectangle examples use .addreverse().
* CXF "b" as written: 220 bricks / 108 layers, 0 unmatched cuts, narrowest 0.537 mm.
* G-code byte-identical to v108c. Firmware JS changed (brickwork.js, blocks.js, drawing-repl.js): reflash needed. SW cutter-offline-v108d-20261219.

## v108e: new rail / editor icons, Examples/Icons, Download G-code settings dialog, dialog button colour
* Side-rail and editor-bar icons are now multi-stroke blocks (seq + placeat) in es6/rail-icons.js; strokesOf() splits the strokes at the pen-up travels of placeat.
* New app-only Examples/Icons/railIcons (es6/icon-examples.js) with the icon source, shown in the 2D preview. drawing-repl.js unchanged.
* Download G-code asks for the printer settings first (same dialog as Send job); Cancel cancels the download.
* Dialog buttons: anyui/anyui.css set a white button background without a text colour; in dark mode the text was light on white. drawing_anyui.css now sets color-scheme: light and a dark text colour for buttons and fields.
* G-code byte-identical to v108d. No firmware JS changed: no reflash needed (only the /app/ bundle on the board stays old until a reflash). SW cutter-offline-v108e-20261220.
## v108f: read-only Examples, printable buttons in the 3D toolbar, 3D camera from the south / straight down, two-finger zoom + pan
* Built-in Examples are really read-only in the editor (textarea readOnly). The first edit attempt (typing, paste, cut, drop) offers "Save copy"; the copy opens editable, the Example stays unchanged. Switching away from an Example no longer asks about edits. Device/ scripts stay editable.
* The 3D Preview toolbar has the Send job, Download G-code and Simulate buttons (same icons and actions as the editor bar) when the current script is printable.
* 3D view starts from the south (-y, azim -80 deg). Elevation goes to +-90 deg (straight down / up) without gimbal lock.
* Two-finger pinch zooms and pans the plate; it no longer also orbits. Pointer events only, tracked by id; lifting one finger does not jump the view.
* G-code identical to v108e. No firmware JS changed: no reflash needed (only the /app/ bundle on the board stays old until a reflash). SW cutter-offline-v108f-20261220.

## v108g: Gallery replaces Objects
* The Objects rail button / panel became Gallery (2 x 2 grid icon). Folder mode like Files, thumbnail cards, folders without registered items hidden.
* A script is registered when it is run or load()ed and its result has gallery: true or renderGalleryPreview (unless gallery === false). Thumbnails: renderGalleryPreview -> render2D -> render3D, rendered offscreen and stored in localStorage cutter.gallery. Opening the Gallery runs no script.
* Clicking a card makes the script current without opening a closed Editor, opens 3D Preview and renders it there; the 3D toolbar send / download / simulate buttons follow it.
* Examples/buildPlate returns gallery: true. G-code identical to v108f. SW cutter-offline-v108g-20261220.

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
* 3D Preview starts in Surface LOD; Full / Lines remain selectable and the chosen LOD is now saved with the session.
* Phong specular light mirrored in z: vec3(0.3, 0.4, -0.8) + 0.5 * V, so vertical walls show highlights when viewed from above. Normal colours unchanged.
* Examples/spokeCamPlate: primer at (115, 100), 20 mm beside the cam at (95, 100), about 4 mm between bead centres.
* SW cutter-offline-v108k-20261220.

## v108j: first-run Gallery + 3D, upright Tree / Heart, outward Full normals, spokeCamPlate
* Fresh / private-mode load: Gallery (Examples/CookieCutters) on the left, 3D Preview (mixedPlate) on the right, Editor closed. Built-in Examples are seeded into the Gallery once per Examples version (key in localStorage "cutter.gallerySeed"); stale Examples entries are pruned.
* Examples/CookieCutters/Outlines/heart and tree start with a 180 deg turn so they are upright (CCW unchanged).
* Full LOD tube normals (es6/gcode.js loft) were computed opposite to the emitted triangle winding and pointed inward; now outward, matching Surface (top +z blue-ish, bottom -z yellow-ish).
* New Examples/spokeCamPlate (cam + hotend primer, gallery: true, Surface 3D renderGalleryPreview).
* SW cutter-offline-v108j-20261220.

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

* brickwork.js: threadShell(opts) / ThreadShell: symmetric single-wall thread (pitch, starts, leftHand, rValley, rTip, valleyFlat, tipFlat, flankAngle from radial, height, hl, width). Half wave = flats + 2 biarcs, reversed for the second half, repeated; wave angle 2 pi / |hand*starts - hl/pitch|. flankInfo() reports flank clamping.
* lod-mesh.js: ThreadShell surface mesh.
* App: Params rail view for scripts returning {params, build(values)}; Examples/NutsAndBolts/threadShell uses it.
* SW cutter-offline-v110-20261224. Tests: node esp32-stream/host/test-v108.js --only v110.

- **v110a (2026-12-24):** Helical twist-extrusion `addThreadShellSurface` with exact twisted side-wall normals and shared rings; trait-synced `anyui` `FloatSlider`/`IntSlider`/`Checkbox` widgets for Params + working Reset; **Copy** snippet and **Add to Plate** modal (`es6/plate-snippet.js`); primer-free `Examples/NutsAndBolts/threadShell` (`pitch: 6` default); 1,077/1,077 `test-v108.js` checks pass.

- **v110b (2026-12-25):** Non-redundant fundamental-triangle `ThreadShell` (`majorDia, pitch, threadAngle, majorFlat, majorFillet, minorFlat, minorFillet`, `profileInfo()`, `radiusAtU()`); short-diagonal helical quad split in `addThreadShellSurface` (`badW = 0` on fine pitches); script-driven **Calculator** bar in Params pane (`Dropdown` + **Set parameters**); `Examples/NutsAndBolts/threadShell` ISO/Acme/Printable 45° bolt & nut calculator (`>= 0.299 mm` radial clearance at M20 `tol = 0.3`); 1,093/1,093 `test-v108.js` checks pass.

- **v111 (2026-12-25):** Polar shape helpers (`smoothstep`, `lerp`, `rPoly`, `rD`, `rDoubleD`, `rFlute`) and `ProfiledSpokeMesh` / `profiledSpokeMesh(opts)` (`rOuter(phi, z)`, `rInner(phi, z)`, helical central-difference headings, adaptive `computeBiarc` rims, reused `Ata` spokes, `printInfo` volume); `addProfiledSpokeMeshSurface` in `lod-mesh.js` (`fallback: 0`, `badW: 0`); `Examples/Mechanical/scriberHandle` + `plate-snippet.js` `load("spoke")` auto-imports; benchmark (85 mm handle, 135,794 G-code lines): Node 207.4 ms, XS 4,083 ms, +27.5 KB delta peak live RAM above baseline; 1,144/1,144 `test-v108.js` checks pass.

### v112 (2026-12-26)
- Added `es6/spiral-disk.js` (`SpiralDisk`, `SpiralAnnulus`, `computeCoolingSpeed`) and preloaded `../es6/spiral-disk` in `esp32-stream/manifest.json`.
- Added `fourierProfile`, `envelopeFromPath`, `splitClosedOutline`, `spokeCountForSides`, `autoWidth`, `cooling`, and `endPose()` in `es6/spoke-mesh.js`, plus upgraded wide-down/chamfered/capped `Examples/Mechanical/scriberHandle`.
- Host `xst_instr` benchmark (85 mm `scriberHandle`, 71,697 arcs / 101,093 G-code lines): 4,268 ms, **+40.1 KB** delta peak live RAM above XS baseline (+0.2 KB after GC, 23.6 KB stack peak); `spiralDisk` 15 ms (+2.1 KB); `spiralAnnulus` 11 ms (+2.1 KB). All 1,200 `test-v108.js` checks pass.

### v113 (2026-12-26)
- Upgraded `es6/spiral-disk.js` with exact integer half-circle per-layer width adjustment (`diskLayerLayout`, `annulusLayerLayout`), variable-width perimeter transition half-circles with outward nozzle nudge, and `chamferTop` support (+ `lod-mesh.js` surface cap).
- Fixed `ProfiledSpokeMesh` spoke gaps (`go = rfo * gfo`, `gi = rfi * gfi`), defaulted `wo = 0.85, wi = 0.55`, and clamped `autoWidth` to `[0.5, 1.0]` mm.
- Upgraded `Examples/Mechanical/scriberHandle` (hex `sides=6, n=18, m=5`, real metal-insert 6.5×12 mm knurled bore + 8×6 mm chamfered solid collar, flared opening, 9 mm detent) and added `Examples/Mechanical/scriberCap` (chamfered `spiralDisk` head + 180° snap-bump sleeve).
- Host `xst_instr` benchmarks (delta live RAM above baseline): `scriberHandle` (140,470 lines) 4,366 ms, **+38.8 KB** delta peak (+9.7 KB after GC, 21.8 KB stack); `scriberCap` (36,629 lines) 463 ms, **+36.1 KB** delta peak (+7.6 KB after GC); `spiralDisk` 18 ms (+14.1 KB); `spiralAnnulus` 18 ms (+14.2 KB). All 1,257 `test-v108.js` checks pass.

### v114 (2026-12-26)
- Fixed Surface-view `SpiralDisk`/`SpiralAnnulus` center offset (`addSpiralCapSurface` + `placeat(stack)` in `es6/lod-mesh.js`), added full-height conical `rTop` surface support, and added `addProfiledHelixSurface` (`fallback: 0`).
- Overhauled `es6/spiral-disk.js`: `hl`-ramped perimeter transitions (constant `width = wEff`, `dw === 0`), always outside-in `SpiralAnnulus` (180° per layer, no inner circle, rising `z + hl` inter-layer ramp), targeted nozzle nudge, and optional full-height cone `rTop`.
- Added single-wall `ProfiledHelix` / `profiledHelix(opts)` (`es6/spoke-mesh.js`, `load("spoke")`, `printInfo`, `plate-snippet.js`).
- Updated `Examples/Mechanical/scriberHandle` (flush disk/mesh OD + full-height conical top collar) and rebuilt `Examples/Mechanical/scriberCap` as a 4-part ~25 mm OD cap (5L `spiralDisk` + hex `ProfiledSpokeMesh` + 3L `spiralAnnulus` + single-wall `profiledHelix` with 180° snap bumps).
- Host `xst_instr` benchmarks (arcs + G-code; delta live RAM above baseline): `scriberHandle` (140,522 lines) 7,514 ms, **+33.5 KB** delta peak (+1.8 KB after GC, 20.1 KB stack); `scriberCap` (33,463 lines) 1,455 ms, **+35.1 KB** delta peak (+1.8 KB after GC, 19.5 KB stack); `spiralDisk` 17 ms (+11.7 KB); `spiralAnnulus` 13 ms (+11.8 KB); `profiledHelix` 458 ms (+16.6 KB). All 1,308 `test-v108.js` checks pass.

### v115 (2026-12-26)
- Fixed the `scriberHandle` top step: the conical collar now matches the `autoWidth`-effective outer plastic edge of `ProfiledSpokeMesh` at `zCollar` (about 6.296 mm, previously 6.425 mm) in Full and Surface views, via `layerWidths(z)`.
- Reshaped `scriberCap` with a hex bulge in the middle and circular ends of OD 20 mm (`rCapEnd = 10`), with the bottom disk and top annulus matching those ends and tapering further toward the outside.
- Replaced the detent sleeve with a plain cookie-cutter `helix` blade (`ew_bottom = 1.0`, `ew_top = 0.5`) whose bottom outside radius equals the handle straight-section inside plastic radius (4.225 mm).
- `test-v108.js`: 1,340 checks pass. SW `cutter-offline-v115-20261226`.

### v116 (2026-12-26)
- `scriberHandle` and `scriberCap` return `print3D: () => part` (job-runner print contract).
- `host/job-fixtures.py` also writes `job-spiral.json`, `job-cap.json` and `job-handle.json` (compact, < 2.5 KB scripts). It works again: the duck spine text, which left `es6/drawing-repl.js` in v108i, is kept in the generator, and the old fixtures are byte-identical.
- `pi/job-smoke.sh 10.0.0.39` also compiles the spiral, cap and handle jobs (nothing to the UART). `--print` or `--print duck` streams the duck; `--print cap` streams the 4-part scriberCap.
- Reflash (`~/bin/flash-cutter.sh`) so the board has v116 (`es6/spiral-disk`, updated `es6/spoke-mesh`).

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
