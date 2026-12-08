#!/bin/sh
# v94 host test: the G-code store (PUT / POST / DELETE /gcode/<name>.gcode, streamed from "flash" by file-ring.js) and
# the compile memory paths (pre-check refusal, restart to compile on a fresh heap) on the REAL Moddable HTTP server of
# the Linux host build, streaming to printer_sim.py over a pty pair like run-host.sh.
#   MODDABLE=~/Projects/moddable sh host/test-gcode-http.sh
# The heap numbers are simulated (ESP32_STREAM_simFree, host/memdiag-lin.js); MemDiag.restart() re-executes the program.
# The upload of the 1.1 MB file takes ~15 s here: the Linux socket module of the SDK polls every 20 ms for <= 1536 B
# (modules/embedded/io/socket/lin/tcp.c), ~75 KB/s; lwIP on the board is event driven.
# Needs: Moddable tools built for Linux, node, curl, socat, python3 + pyserial.
set -u
cd "$(dirname "$0")/.."
export PATH="$MODDABLE/build/bin/lin/release:$PATH"
mcconfig -i -m -p x-cli-lin -t build > /tmp/esp32-stream-build.log 2>&1 || { cat /tmp/esp32-stream-build.log; exit 1; }
T=$(mktemp -d); PORT=${HTTPPORT:-8099}; U=http://127.0.0.1:$PORT; FAIL=0
mkdir -p $T/scripts $T/fx && python3 host/job-fixtures.py $T/fx > /dev/null && node host/gcode-fixture.mjs $T/fx/spine.gcode
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }
chk() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', want '$3')"; fi; }
js() { python3 -c "import json,sys; d=json.load(open('$1')); print(eval('d'+sys.argv[1]))" "$2" 2>/dev/null; }
code() { curl -s -o $T/r -w '%{http_code}' "$@"; }
st() { curl -s $U/status > $T/s; js $T/s "$1"; }
waitdone() { for i in $(seq 1 600); do [ "$(st "['state']")" = "$1" ] && return 0; sleep 0.25; done; return 1; }
waitup() { for i in $(seq 1 80); do curl -s -o /dev/null $U/status && return 0; sleep 0.25; done; return 1; }
socat pty,raw,echo=0,link=$T/esp pty,raw,echo=0,link=$T/prn & SOCAT=$!
sleep 1
python3 pi/printer_sim.py --port $T/prn --fast --idle 300 --out $T/received.gcode > $T/sim.log 2>&1 & SIM=$!
boot() {   # boot [simFree]
  if [ -n "${1:-}" ]; then export ESP32_STREAM_simFree=$1; else unset ESP32_STREAM_simFree; fi
  ESP32_STREAM_ssid="Moddable Guest" ESP32_STREAM_password=simulated ESP32_STREAM_httpPort=$PORT \
  ESP32_STREAM_serialDevice=$T/esp ESP32_STREAM_scriptRoot=$T/scripts/ "$MODDABLE/build/bin/lin/instrument/esp32-stream" >> $T/dev.log 2>&1 & DEV=$!
  waitup
}
J='-H content-type:application/json'
boot

# 1. the app's G-code (V8 bytes, as "Send G-code" uploads it), stored and streamed paced
SIZE=$(wc -c < $T/fx/spine.gcode | tr -d ' ')
chk "GET /gcode (empty)" "$(code $U/gcode)/$(js $T/r "['files']")" "200/[]"
chk "PUT /gcode/spine.gcode -> 200, lines counted" "$(code -X PUT -H 'content-type: text/plain' --data-binary @$T/fx/spine.gcode $U/gcode/spine.gcode)/$(js $T/r "['size']")/$(js $T/r "['lines']")" "200/$SIZE/35084"
echo "     upload: $(js $T/r "['ms']") ms for $SIZE B"
chk "loaded as the job (gcode-file, expect 35084)" "$(st "['job']['loaded']['cursor']")/$(st "['job']['loaded']['expect']['lines']")" "gcode-file/35084"
chk "GET /gcode lists it" "$(code $U/gcode)/$(js $T/r "['files'][0]['name']")/$(js $T/r "['files'][0]['lines']")" "200/spine/35084"
chk "PUT bad name -> 400" "$(code -X PUT --data-binary 'G1' "$U/gcode/a%2F..%2Fb.gcode")" 400
chk "PUT not .gcode -> 404" "$(code -X PUT --data-binary 'G1' "$U/gcode/a.txt")" 404
chk "POST /gcode/spine.gcode?mode=paced -> started" "$(code -X POST $U/gcode/spine.gcode?mode=paced)/$(js $T/r "['started']['ok']")" "200/True"
chk "while streaming: PUT -> 409" "$(code -X PUT --data-binary 'G1' $U/gcode/x.gcode)" 409
chk "while streaming: DELETE -> 409" "$(code -X DELETE $U/gcode/spine.gcode)" 409
chk "/status job.streaming" "$(st "['job']['streaming']['cursor']")" "gcode-file"
waitdone done || bad "stream did not finish"
chk "stream done: checksum = the app's (V8) 6b7c6f19" "$(st "['fnv']")" 6b7c6f19
chk "lines 35084, acks 35084" "$(st "['lines']")/$(st "['acks']")" "35084/35084"
echo "     z at the end: $(st "['z']") mm; heap $(st "['memdiag']['xs']")"
chk "/start?gcode=spine&mode=free restarts it" "$(curl -s "$U/start?gcode=spine&mode=free" > $T/r; js $T/r "['ok']")" True
waitdone done || bad "free stream did not finish"
chk "free stream checksum 6b7c6f19" "$(st "['fnv']")" 6b7c6f19
chk "PUT a second file replaces the first (single)" "$(printf 'G1 X1\nG1 Z0.4' > $T/two.gcode; code -X PUT --data-binary @$T/two.gcode $U/gcode/two.gcode)/$(js $T/r "['files']")" "200/[{'name': 'two', 'size': 13, 'lines': 2}]"
chk "DELETE /gcode/two.gcode" "$(code -X DELETE $U/gcode/two.gcode)/$(js $T/r "['files']")" "200/[]"
chk "DELETE again -> 404" "$(code -X DELETE $U/gcode/two.gcode)" 404
chk "after delete, POST -> 404" "$(code -X POST $U/gcode/two.gcode)" 404
kill $DEV; wait $DEV 2>/dev/null

# 2. a job that does not fit: refused with the numbers (no restart: the heap has not grown, a restart would not help)
boot 40000
chk "PUT /scripts/duck.js" "$(code -X PUT --data-binary @$T/fx/duck.js $U/scripts/duck.js)" 200
python3 -c "import json; d=json.load(open('$T/fx/job-lib.json')); d['start']=False; json.dump(d, open('$T/lib-nostart.json','w'))"
chk "POST /job with 40 KB free -> 503 memory" "$(code -X POST $J --data-binary @$T/lib-nostart.json $U/job)/$(js $T/r "['error']['phase']")/$(js $T/r "['error']['free']")" "503/memory/40000"
echo "     message: $(js $T/r "['error']['message']")"
chk "  the estimate is in the reply" "$(js $T/r "['error']['need']")" "$(python3 -c "import json; print(12288 + 19 * len(json.load(open('$T/fx/job-lib.json'))['script']))")"
# 3. after the XS heaps grew (the built-in duck streamed once), a restart would give enough: saved, restart, compiled
B0=$(st "['bootId']")
curl -s "$U/start?mode=free" > /dev/null; waitdone done || bad "duck stream did not finish"
chk "POST /job -> 202, restarting" "$(code -X POST $J --data-binary @$T/lib-nostart.json $U/job)/$(js $T/r "['restarting']")/$(js $T/r "['error']['phase']")" "202/True/memory"
echo "     message: $(js $T/r "['error']['message']")"
sleep 2; waitup || bad "no restart"
for i in $(seq 1 40); do [ "$(st "['job']['last']['ok']")" = True ] && break; sleep 0.25; done
chk "new boot id" "$( [ "$(st "['bootId']")" != "$B0" ] && echo yes)" yes
chk "job compiled after the restart (job.last ok, from flash)" "$(st "['job']['last']['ok']")/$(st "['job']['last']['devScripts']")/$(st "['job']['loaded']['name']")" "True/['duck']/duck via device library"
chk "the saved job is gone (once only)" "$( [ -e $T/scripts/pending-job.json ] && echo still-there || echo gone)" gone

kill $DEV $SOCAT 2>/dev/null; sleep 0.5; kill $SIM 2>/dev/null; wait $DEV $SIM $SOCAT 2>/dev/null
# the printer got the uploaded file byte for byte (first stream; the later ones are appended to received.gcode)
cmp -s -n $SIZE $T/received.gcode $T/fx/spine.gcode && ok "printer received the uploaded file byte for byte (paced)" || bad "received.gcode differs"
grep -E 'gcode:|job |restart' $T/dev.log | sed 's/^/     dev: /'
[ $FAIL = 0 ] && { rm -rf $T; echo "gcode http: all checks passed"; } || { echo "gcode http: FAILED (logs in $T)"; exit 1; }
