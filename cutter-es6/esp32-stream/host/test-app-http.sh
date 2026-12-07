#!/bin/sh
# v91 host test: the REAL Moddable HTTP server of the Linux host build serves /app/ from "flash" (host.c reads
# the Resource files from appdata/), checks headers and complete bytes with curl, then checks the policy while a stream runs.
#   MODDABLE=~/Projects/moddable sh host/test-app-http.sh        (run python3 tools/build-app.py first)
# Needs: Moddable tools built for Linux, curl, socat, python3 + pyserial (as host/run-host.sh).
set -u
cd "$(dirname "$0")/.."
export PATH="$MODDABLE/build/bin/lin/release:$PATH"
A=$PWD/appdata
[ -f "$A/cutter-app.gz" ] || { echo "run: python3 tools/build-app.py"; exit 1; }
mcconfig -i -m -p x-cli-lin -t build > /tmp/esp32-stream-build.log 2>&1 || { cat /tmp/esp32-stream-build.log; exit 1; }
T=$(mktemp -d); PORT=${HTTPPORT:-8097}; U=http://127.0.0.1:$PORT; FAIL=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; FAIL=1; }
chk() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (got '$2', want '$3')"; fi; }
hdr() { grep -i "^$2:" "$1" | head -1 | cut -d: -f2- | tr -d '\r' | sed 's/^ //'; }
socat pty,raw,echo=0,link=$T/esp pty,raw,echo=0,link=$T/prn & SOCAT=$!
sleep 1
python3 pi/printer_sim.py --port $T/prn --buffer 4 --speed 300 --idle 40 --out $T/received.gcode > $T/sim.log 2>&1 & SIM=$!
ESP32_STREAM_ssid="Moddable Guest" ESP32_STREAM_password=simulated ESP32_STREAM_httpPort=$PORT \
ESP32_STREAM_serialDevice=$T/esp ESP32_STREAM_appdata=$A "$MODDABLE/build/bin/lin/instrument/esp32-stream" > $T/dev.log 2>&1 & DEV=$!
for i in $(seq 1 60); do curl -s -o /dev/null $U/status && break; sleep 0.5; done
GZ=$(wc -c < $A/cutter-app.gz | tr -d ' '); RAW=$(wc -c < $A/cutter-app.raw | tr -d ' ')

curl -s -H 'Accept-Encoding: gzip' -o $T/b1 -D $T/h1 $U/app/
chk "/app/ gzip status" "$(head -1 $T/h1 | tr -d '\r')" "HTTP/1.1 200 OK"
chk "/app/ content-encoding" "$(hdr $T/h1 content-encoding)" gzip
chk "/app/ content-length = gz size" "$(hdr $T/h1 content-length)" "$GZ"
chk "/app/ content-type" "$(hdr $T/h1 content-type)" "text/html; charset=utf-8"
cmp -s $T/b1 $A/cutter-app.gz && ok "/app/ body is the gz resource, all $GZ bytes" || bad "/app/ body differs"
python3 -c "import gzip,sys; assert gzip.decompress(open('$T/b1','rb').read())==open('$A/cutter-app.raw','rb').read()" && ok "/app/ gunzips to the raw page" || bad "gunzip"
curl -s -H 'Accept-Encoding: identity' -o $T/b2 -D $T/h2 $U/app
chk "/app identity content-length = raw size" "$(hdr $T/h2 content-length)" "$RAW"
chk "/app identity has no content-encoding" "$(hdr $T/h2 content-encoding)" ""
cmp -s $T/b2 $A/cutter-app.raw && ok "/app identity body is the raw page" || bad "/app identity body differs"
curl -s -o $T/b3 -D $T/h3 $U/app/download
chk "/app/download content-disposition" "$(hdr $T/h3 content-disposition)" 'attachment; filename="cutter-drawing.html"'
chk "/app/download no content-encoding" "$(hdr $T/h3 content-encoding)" ""
cmp -s $T/b3 $A/cutter-app.raw && ok "/app/download body is the raw page" || bad "/app/download body differs"
curl -s -o $T/b4 -D $T/h4 "$U/app/download?gz=1"
chk "/app/download?gz=1 content-encoding" "$(hdr $T/h4 content-encoding)" gzip
cmp -s $T/b4 $A/cutter-app.gz && ok "/app/download?gz=1 body is the gz resource" || bad "download gz body differs"
ET=$(hdr $T/h1 etag)
curl -s -o /dev/null -D $T/h5 -H 'Accept-Encoding: gzip' -H "If-None-Match: $ET" $U/app/
chk "/app/ If-None-Match -> 304" "$(head -1 $T/h5 | tr -d '\r')" "HTTP/1.1 304 Not Modified"
curl -s --compressed -o $T/b6 $U/app/; cmp -s $T/b6 $A/cutter-app.raw && ok "curl --compressed decodes to the raw page" || bad "compressed"
# two slow-ish parallel transfers + keep-alive reuse: both complete
curl -s -o $T/p1 $U/app/download & P1=$!; curl -s -o $T/p2 $U/app/download & P2=$!; wait $P1 $P2
cmp -s $T/p1 $A/cutter-app.raw && cmp -s $T/p2 $A/cutter-app.raw && ok "two parallel downloads complete" || bad "parallel downloads"
chk "/status still answers" "$(curl -s $U/status | head -c 1)" "{"
chk "status page links /app/" "$(curl -s $U/ | grep -c 'href="/app/"')" 1

# policy: refused while a stream runs
curl -s "$U/start?mode=paced" > /dev/null; sleep 1.5
curl -s -o $T/b7 -D $T/h7 -H 'Accept-Encoding: gzip' $U/app/
chk "/app/ while streaming -> 503" "$(head -1 $T/h7 | tr -d '\r')" "HTTP/1.1 503 Service Unavailable"
chk "503 retry-after" "$(hdr $T/h7 retry-after)" 30
chk "/app/download while streaming -> 503" "$(curl -s -o /dev/null -w '%{http_code}' $U/app/download)" 503
chk "/status answers while streaming" "$(curl -s $U/status | head -c 1)" "{"
curl -s $U/stop > /dev/null; sleep 1
chk "/app/ after /stop -> 200" "$(curl -s -o $T/b8 -w '%{http_code}' -H 'Accept-Encoding: gzip' $U/app/)" 200
cmp -s $T/b8 $A/cutter-app.gz && ok "/app/ after /stop: all bytes" || bad "after stop body"
chk "unknown /app/x -> 404" "$(curl -s -o /dev/null -w '%{http_code}' $U/app/x)" 404

kill $DEV $SIM $SOCAT 2>/dev/null; wait $DEV $SIM $SOCAT 2>/dev/null
rm -rf $T
[ $FAIL = 0 ] && echo "app http: all checks passed" || { echo "app http: FAILED"; exit 1; }
