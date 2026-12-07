#!/bin/sh
# v93 browser test: headless Chrome drives the single-file app against the Linux host build (real Moddable HTTP
# server, scripts in a temp dir, printer_sim.py on a pty): served same-origin from /app/, and as a downloaded copy on
# http://localhost:8000 (python http.server, like Pythonista) talking cross-origin (CORS) to the board.
#   MODDABLE=~/Projects/moddable sh host/test-app-browser.sh      (run python3 tools/build-app.py first)
# Needs: google-chrome (or CHROME=...), Node >= 22, socat, curl, python3 + pyserial. Not needed for the Pi.
set -u
cd "$(dirname "$0")/.."
E=$PWD; M=$MODDABLE; CHROME=${CHROME:-google-chrome}
export PATH="$M/build/bin/lin/release:$PATH"
[ -f appdata/cutter-app.raw ] || { echo "run: python3 tools/build-app.py"; exit 1; }
mcconfig -i -m -p x-cli-lin -t build > /tmp/esp32-stream-build.log 2>&1 || { cat /tmp/esp32-stream-build.log; exit 1; }
T=$(mktemp -d); mkdir -p $T/scripts $T/fx $T/www; python3 $E/host/job-fixtures.py $T/fx
cp $E/appdata/cutter-app.raw $T/www/cutter-drawing.html
cd $E
socat pty,raw,echo=0,link=$T/esp pty,raw,echo=0,link=$T/prn & SOCAT=$!
sleep 1
python3 pi/printer_sim.py --port $T/prn --buffer 4 --speed 20000 --idle 120 --out $T/received.gcode > $T/sim.log 2>&1 & SIM=$!
ESP32_STREAM_ssid="Moddable Guest" ESP32_STREAM_password=simulated ESP32_STREAM_httpPort=8101 ESP32_STREAM_appdata=$E/appdata \
ESP32_STREAM_serialDevice=$T/esp ESP32_STREAM_scriptRoot=$T/scripts/ $M/build/bin/lin/instrument/esp32-stream > $T/dev.log 2>&1 & DEV=$!
(cd $T/www && python3 -m http.server 8000 --bind 127.0.0.1 > $T/www.log 2>&1) & WWW=$!
$CHROME --headless=new --no-sandbox --disable-gpu --remote-debugging-port=9333 --user-data-dir=$T/chrome about:blank > $T/chrome.log 2>&1 & CHR=$!
for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:8101/status && curl -s -o /dev/null http://127.0.0.1:9333/json/version && break; sleep 0.5; done
curl -s -X PUT --data-binary @$T/fx/duck.js http://127.0.0.1:8101/scripts/duck.js > /dev/null
export FX=$(python3 -c "import json; print(json.dumps({'job': json.load(open('$T/fx/job-lib.json'))['script']}))")
echo "== same origin: http://127.0.0.1:8101/app/"
node host/cdp-app.mjs 9333 http://127.0.0.1:8101/app/ same; A=$?
curl -s -X DELETE http://127.0.0.1:8101/scripts/lib2.js > /dev/null
echo "== cross origin: http://localhost:8000/cutter-drawing.html -> 127.0.0.1:8101"
ADDR=127.0.0.1:8101 node host/cdp-app.mjs 9333 http://localhost:8000/cutter-drawing.html cross; B=$?
grep -c 'sw.js' $T/www.log | sed 's/^/sw.js requests to the local server: /'
kill $CHR $WWW $DEV $SOCAT 2>/dev/null; sleep 0.5; kill $SIM 2>/dev/null
grep -E 'job |scripts:' $T/dev.log | sed 's/^/  dev: /'
if [ $A = 0 ] && [ $B = 0 ]; then rm -rf $T; echo "app browser: all checks passed"; else echo "app browser: FAILED (logs in $T)"; exit 1; fi
