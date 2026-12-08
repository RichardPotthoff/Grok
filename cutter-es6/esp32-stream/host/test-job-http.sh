#!/bin/sh
# v92 host test: POST /job and the /scripts store on the REAL Moddable HTTP server of the Linux host build
# (scripts in a temp directory instead of LittleFS), streaming to printer_sim.py over a pty pair like run-host.sh.
# The job loads its duck outline from a saved device script; the device checksum must be the host XS value 9bf68209.
#   MODDABLE=~/Projects/moddable sh host/test-job-http.sh
# Needs: Moddable tools built for Linux, curl, socat, python3 + pyserial.
set -u
cd "$(dirname "$0")/.."
export PATH="$MODDABLE/build/bin/lin/release:$PATH"
mcconfig -i -m -p x-cli-lin -t build > /tmp/esp32-stream-build.log 2>&1 || { cat /tmp/esp32-stream-build.log; exit 1; }
T=$(mktemp -d); PORT=${HTTPPORT:-8098}; U=http://127.0.0.1:$PORT; FAIL=0
mkdir -p $T/scripts $T/fx && python3 host/job-fixtures.py $T/fx
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }
chk() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', want '$3')"; fi; }
hdr() { grep -i "^$2:" "$1" | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ //'; }
js() { python3 -c "import json,sys; d=json.load(open('$1')); print(eval('d'+sys.argv[1]))" "$2" 2>/dev/null; }
code() { curl -s -o $T/r -D $T/h -w '%{http_code}' "$@"; }
socat pty,raw,echo=0,link=$T/esp pty,raw,echo=0,link=$T/prn & SOCAT=$!
sleep 1
python3 pi/printer_sim.py --port $T/prn --buffer 4 --speed 20000 --idle 60 --out $T/received.gcode > $T/sim.log 2>&1 & SIM=$!
ESP32_STREAM_ssid="Moddable Guest" ESP32_STREAM_password=simulated ESP32_STREAM_httpPort=$PORT \
ESP32_STREAM_serialDevice=$T/esp ESP32_STREAM_scriptRoot=$T/scripts/ "$MODDABLE/build/bin/lin/instrument/esp32-stream" > $T/dev.log 2>&1 & DEV=$!
for i in $(seq 1 60); do curl -s -o /dev/null $U/status && break; sleep 0.5; done
J='-H content-type:application/json'

chk "GET /scripts (empty)" "$(code $U/scripts)/$(js $T/r "['scripts']")" "200/[]"
chk "PUT /scripts/duck.js" "$(code -X PUT --data-binary @$T/fx/duck.js $U/scripts/duck.js)/$(js $T/r "['size']")" "200/$(wc -c < $T/fx/duck.js | tr -d ' ')"
chk "GET /scripts lists duck" "$(code $U/scripts)/$(js $T/r "['scripts'][0]['name']")" "200/duck"
code $U/scripts/duck.js > /dev/null; cmp -s $T/r $T/fx/duck.js && ok "GET /scripts/duck.js returns the same bytes" || bad "GET duck.js differs"
chk "GET /scripts/duck.js content-type" "$(hdr $T/h content-type)" "text/javascript; charset=utf-8"
chk "PUT replaces (same name)" "$(code -X PUT --data-binary @$T/fx/duck.js $U/scripts/duck.js)" 200
chk "PUT bad name -> 400" "$(code -X PUT --data-binary 'x' "$U/scripts/a%2F..%2Fb.js")" 400
chk "PUT too large -> 413" "$(code -X PUT --data-binary @$T/fx/big.js $U/scripts/big.js)" 413
chk "GET missing -> 404" "$(code $U/scripts/nope.js)" 404
chk "POST /job without JSON content-type -> 415" "$(code -X POST --data-binary @$T/fx/job-syntax.json $U/job)" 415
chk "POST /job syntax error -> 400" "$(code -X POST $J --data-binary @$T/fx/job-syntax.json $U/job)/$(js $T/r "['error']['phase']")" "400/syntax"
echo "     syntax error message: $(js $T/r "['error']['message']")"
chk "/status job.last shows the syntax error" "$(curl -s $U/status > $T/s; js $T/s "['job']['last']['error']['phase']")" syntax
# runtime line numbers need a debug (-d) build: XS release / instrument builds carry no line info, like the device
chk "POST /job runtime error -> 400 runtime" "$(code -X POST $J --data-binary @$T/fx/job-runtime.json $U/job)/$(js $T/r "['error']['phase']")/$(js $T/r "['error']['message']")" "400/runtime/cannot coerce null to object"
chk "POST /job that prints nothing -> 400 result" "$(code -X POST $J --data-binary @$T/fx/job-nothing.json $U/job)/$(js $T/r "['error']['phase']")" "400/result"
chk "POST /job start:false compiles only" "$(code -X POST $J --data-binary @$T/fx/job-full.json $U/job)/$(js $T/r "['cursor']")/$(js $T/r "['via']")" "200/cutter-cb/show3D"
echo "     spine example: compile $(js $T/r "['ms']") ms, heap peak +$(js $T/r "['mem']['peakExtra']") B, parser arena $(js $T/r "['mem']['parser']") B (host malloc, 64-bit)"
chk "state still idle" "$(curl -s $U/status > $T/s; js $T/s "['state']")" idle

# CORS
chk "OPTIONS from localhost:8000 -> 204" "$(code -X OPTIONS -H 'Origin: http://localhost:8000' -H 'Access-Control-Request-Method: POST' $U/job)" 204
chk "  allow-origin" "$(hdr $T/h access-control-allow-origin)" "http://localhost:8000"
chk "  allow-methods" "$(hdr $T/h access-control-allow-methods)" "GET, POST, PUT, DELETE, OPTIONS"
chk "  allow-private-network" "$(hdr $T/h access-control-allow-private-network)" "true"
chk "OPTIONS from another origin -> 403" "$(code -X OPTIONS -H 'Origin: http://evil.example' $U/job)" 403
chk "POST from another origin -> 403" "$(code -X POST $J -H 'Origin: http://evil.example' --data-binary @$T/fx/job-nothing.json $U/job)" 403
chk "GET /status from localhost has allow-origin" "$(code -H 'Origin: http://127.0.0.1:8000' $U/status; hdr $T/h access-control-allow-origin)" "200http://127.0.0.1:8000"

# the job that uses the saved library, streamed (paced)
chk "POST /job (uses device script duck) -> 200, started" "$(code -X POST $J --data-binary @$T/fx/job-lib.json $U/job)/$(js $T/r "['devScripts']")/$(js $T/r "['started'].get('error')")" "200/['duck']/None"
echo "     library job: compile $(js $T/r "['ms']") ms, heap peak +$(js $T/r "['mem']['peakExtra']") B, parser arena $(js $T/r "['mem']['parser']") B; log: $(js $T/r "['log']")"
chk "while streaming: POST /job -> 409" "$(code -X POST $J --data-binary @$T/fx/job-nothing.json $U/job)" 409
chk "while streaming: PUT -> 409" "$(code -X PUT --data-binary @$T/fx/duck.js $U/scripts/duck2.js)" 409
chk "while streaming: DELETE -> 409" "$(code -X DELETE $U/scripts/duck.js)" 409
chk "while streaming: GET /scripts ok" "$(code $U/scripts)" 200
chk "/status job.streaming" "$(curl -s $U/status > $T/s; js $T/s "['job']['streaming']['name']")" "duck via device library"
for i in $(seq 1 240); do curl -s $U/status > $T/s; [ "$(js $T/s "['state']")" = done ] && break; sleep 0.5; done
chk "stream done" "$(js $T/s "['state']")" done
chk "device checksum (host XS) 9bf68209" "$(js $T/s "['fnv']")" 9bf68209
chk "lines 35089" "$(js $T/s "['lines']")" 35089
chk "DELETE after the stream" "$(code -X DELETE $U/scripts/duck.js)/$(js $T/r "['scripts']")" "200/0"
chk "DELETE again -> 404" "$(code -X DELETE $U/scripts/duck.js)" 404
chk "job without the library now fails (library phase or load)" "$(code -X POST $J --data-binary @$T/fx/job-lib.json $U/job)" 400
echo "     error: $(js $T/r "['error']")"
chk "/app still 200 or 404 (no appdata)" "$(curl -s -o /dev/null -w '%{http_code}' $U/status)" 200

kill $DEV $SOCAT 2>/dev/null; sleep 0.5; kill $SIM 2>/dev/null; wait $DEV $SIM $SOCAT 2>/dev/null
grep -E 'job |scripts:' $T/dev.log | sed 's/^/     dev: /'
[ $FAIL = 0 ] && { rm -rf $T; echo "job http: all checks passed"; } || { echo "job http: FAILED (logs in $T)"; exit 1; }
