#!/bin/sh
# Host test of esp32-stream (Linux): the same manifest / preload / heap sizes as the ESP32, with a pty pair
# (socat) instead of UART2, printer_sim.py on the other end and the SDK's simulated Wi-Fi.
#   MODDABLE=~/Projects/moddable sh host/run-host.sh [free|paced] [extra printer_sim.py args]
# Needs: Moddable tools built for Linux, socat, python3 + pyserial. Prints the device log and the simulator
# summary; the checksum must be the host XS value a3f28c7a (35,075 lines, 1,132,413 bytes, v107k; v106-v107j: 667f07fc, 35,247 lines, 1,135,887 bytes; v99-v105: 5caddcf2; v98: 7521b5ec, v82-v97: 9bf68209).
set -e
cd "$(dirname "$0")/.."
MODE=${1:-free}; shift 2>/dev/null || true
export PATH="$MODDABLE/build/bin/lin/release:$PATH"
mcconfig -i -m -p x-cli-lin -t build > /tmp/esp32-stream-build.log 2>&1 || { cat /tmp/esp32-stream-build.log; exit 1; }
T=$(mktemp -d)
mkdir -p $T/scripts                                     # v92: the flash script store
socat pty,raw,echo=0,link=$T/esp pty,raw,echo=0,link=$T/prn & SOCAT=$!
sleep 1
if [ "$MODE" = paced ]; then SIM="--buffer 4 --speed 20000"; else SIM="--fast"; fi   # paced: motion simulated, 20 m/s so the test takes seconds
python3 pi/printer_sim.py --port $T/prn $SIM --idle 4 --out $T/received.gcode --expect a3f28c7a "$@" > $T/sim.log 2>&1 & SIMPID=$!
sleep 0.5
ESP32_STREAM_ssid="Moddable Guest" ESP32_STREAM_password=simulated ESP32_STREAM_httpPort=${HTTPPORT:-8080} \
ESP32_STREAM_serialDevice=$T/esp ESP32_STREAM_scriptRoot=$T/scripts/ ESP32_STREAM_exitWhenDone=1 ESP32_STREAM_autostart=$MODE \
  "$MODDABLE/build/bin/lin/instrument/esp32-stream" | grep -v '^instruments'
wait $SIMPID || true
cat $T/sim.log
kill $SOCAT 2>/dev/null || true
echo "received G-code: $T/received.gcode"
