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
   and `stream done: {…}` at the end (including the FNV-1a 32 of all bytes sent, which must be `2f230e05`
   on the ESP32, 35,331 lines; `56d204ec` on the Linux host). `GET /uarttest` (button on the page, or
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
| `gc-delta.js` | accumulate the `-i` GC counter, which the instruments dump resets every second |
| `wifi-local.js` | optional local credentials stub (`export default null`); see "Passwords and special characters" |
| `serial-io.js` | ECMA-419 `embedded:io/serial` (UART2, GPIO16 RX / GPIO17 TX; `port`, `driver`, `route` options) for `es6-cb/uart-stream.js`; zero-copy cell writes; only `"output full"` is swallowed; receive is also polled every 5 ms |
| `diag-tests.js` | `/square`, `/pinread`, `/loopback`, `/fifoprobe`, `/regs` (injectable, tested by `host/test-diag.js`) |
| `uartdiag.js`, `uartdiag-native.c` | ESP32 only: UART / GPIO-matrix register reads, internal loopback bit, edge counter, forced GPIO-matrix routing, and the ESP-IDF uart driver as an alternative transport; `host/uartdiag-stub.js` on the Linux host |
| `manifest.json` | ESP32 + `x-cli-lin`; config defaults; heap sizes (see below) |
| `exit-device.js`, `host/` | host build: `host.c` (glib main loop), `exit-lin.js`, `config-lin.js` (config from `ESP32_STREAM_*` env), `run-host.sh`, `test-wifi-session.js`, `test-uart-kick.js`, `test-diag.js` |
| `pi/printer_sim.py` | printer simulator for the other end of UART2 (Raspberry Pi) |
| `pi/esp32log.py` | console logger: RTS reset, timestamps, repeated lines collapsed, stops at `stream done` |
| `../es6-cb/cutter-cursor.js` | the arc rows as a pull cursor (explicit state machine, no generator) |
| `../es6-cb/gcode-ring.js` | resumable byte emitter into a 2 KB ring (pauses between any two G1 lines) |
| `../es6-cb/uart-stream.js` | free / paced streaming over any ECMA-419-like serial port |

Config keys (`mcconfig … key=value`; defaults in `manifest.json`): `ssid`, `password`, `autostart` (`paced` |
`free` | `uarttest` | `loopback` | `loopback-internal` | `fifoprobe` | `regs` | `square` | `square-burst` |
`pinread` | empty), `baud` (115200), `inflight` (4), `sliceMs` (5), `ring` (2048), `hash` (1 = checksum while
sending), `httpPort` (80), `txPin` (17), `rxPin` (16), `uartPort` (2; 1 puts UART1 on the same GPIO17 / GPIO16
through the GPIO matrix), `uartDriver` (`moddable` | `idf`), `uartRoute` (`iomux` | `matrix`), `testBytes` (98304).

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
`2f230e05`.

### v77 hardware result: writes accepted, nothing on the wire (what v78 adds)

`/uarttest` at 115200 logged `uart test N written onWritable=0 last=0` for N = 1…29, no write errors, and
`tio` on `/dev/gcode-uart` showed nothing; the FTDI RX LED never lit. Two facts and one inference:

- Confirmed (source): `xs_serial_write` refuses (`"output full"`) when the request is larger than the free
  TX FIFO space (`128 - txfifo_cnt`). 29 lines of about 14 bytes (about 400 bytes) were accepted with no
  refusal at 14 B/s, so the hardware FIFO counter went down: the UART2 transmitter is clocked and shifting
  (inferred from the counter; the registers were not read).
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
`port=1|2` (UART number; default config `uartPort`), `driver=moddable|idf`, `route=iomux|matrix`, `tx=`, `rx=`.
`port=1` uses UART1 on GPIO17 / GPIO16 through the GPIO matrix (UART1's own pins are the flash pins).
`driver=idf` replaces the Moddable serial with the ESP-IDF uart driver (`uart_driver_install`, its own ring
buffers and ISR, `uartdiag-native.c`); writes go to its 1 KB ring and are refused (`output full`) when they
do not fit, reads are polled. `route=matrix` forces the GPIO matrix (pad function GPIO, TX through
`gpio_matrix_output`, RX through `gpio_matrix_input`) after the port is open. None of these is the default.
Receive polling (every 5 ms) is now always on, so paced mode no longer depends on the UART interrupt.

**Test sequence (do them in order; each result tells you what to do next)**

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
   paced stream; the checksum must be `2f230e05`.

**What this does and does not prove**: the register decode (`/regs`, and the `regs:` line in `/loopback`
and `/fifoprobe`) is new, untested on hardware code (it was compiled for esp32/nodemcu on IDF 6.1 and the
logic is unit tested on a simulated UART, but never run on a chip). The registers are read, not changed
(except the loopback bit during `/loopback?internal=1` and `route=matrix`, which reconfigures the two pads).
Moddable's older `pins/serial` is not in this SDK version (10.1.1), so there is no second Moddable driver to
fall back on; `driver=idf` is the fallback.
