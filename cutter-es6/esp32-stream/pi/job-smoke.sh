#!/bin/sh
# v92/v94 smoke test against a real board (from the Pi or any machine with curl + python3 on the same Wi-Fi):
# the /scripts store and POST /job, with the memory numbers the ESP32 reports for each compile.
#   sh pi/job-smoke.sh 10.0.0.39            store + compile only (start:false; nothing goes to the printer)
#   sh pi/job-smoke.sh 10.0.0.39 --tripod   only the default Tripod, compile only (v118g)
#   v118j: --print [duck|cap|tripod|capstan] skips the compile-only tests and goes straight to the stream.
#   sh pi/job-smoke.sh 10.0.0.39 --print    streams the duck job (paced; uploads its duck.js library):
#   sh pi/job-smoke.sh 10.0.0.39 --print duck   same as --print
#   sh pi/job-smoke.sh 10.0.0.39 --print cap    streams the compact 4-part scriberCap job (paced) instead of the duck
#   sh pi/job-smoke.sh 10.0.0.39 --print tripod streams the default Tripod (paced) instead of the duck (v118h)
#        about 183k lines: ~15 min at ~200 lines/s (FTDI latency_timer 1)
#        start printer_sim.mjs first, e.g.   node pi/printer_sim.mjs --port /dev/gcode-uart --baud 115200 --speed 10000 --instant-temp --stats
#        Tripod in Node: 182961 lines, 6684955 bytes, fnv1a32 2b8cafcf; append --expect 2b8cafcf to verify.
#        ESP32 libm differences may change the hash (the cap matched before).
#        start printer_sim.py first, e.g.   python3 pi/printer_sim.py --port /dev/gcode-uart --buffer 4 --speed 20000 --idle 30
#   sh pi/job-smoke.sh 10.0.0.39 --print capstan streams the default Capstan example (paced) (v118j)
#        about 5 min on the ESP32 (~313 s). Capstan in Node: 34890 lines, 1224197 bytes, fnv1a32 4c88e18d;
#        start the simulator with --expect 4c88e18d to verify.
# v94: a job that does not fit the free heap is answered 503 (phase "memory", with the numbers) or, when a restart
# would give it enough, 202 + a restart: this script then waits for the new boot and shows job.last.
# Leaves duck.js on the board (DELETE: curl -X DELETE http://<board>/scripts/duck.js).
# v95: after a job's stream ends the board restarts (fresh heap); the last job / stream result is kept in /status.
# v96: the error jobs go through job() too (a 202 waits for the new boot); GET /run?name=jobscript&start=0 runs a saved job script.
# Leaves jobscript.js on the board too.
# v116: compile-only spiralDisk + conical annulus, 4-part scriberCap and scriberHandle jobs; --print cap streams the cap.
set -u
cd "$(dirname "$0")/.."
B=${1:?board address, e.g. 10.0.0.39}; U=http://$B; PRINT=${2:-}
T=$(mktemp -d); python3 host/job-fixtures.py $T
J='-H content-type:application/json'
show() { python3 -c "import json,sys; d=json.load(open('$T/r')); print('   ', sys.argv[1], json.dumps({k: d.get(k) for k in sys.argv[2].split(',')}))" "$@"; }
# POST a job; on 202 (restarting to compile on a fresh heap) wait for the new boot and show its job.last
job() { # job <label> <request: json file for POST /job, or a /run?... path> <fields>
  case "$2" in
    /run*) code=$(curl -s -o $T/r -w '%{http_code}' "$U$2") ;;
    *)     code=$(curl -s -o $T/r -w '%{http_code}' -X POST $J --data-binary @$2 $U/job) ;;
  esac
  show "$3" "${4:-ok,ms,cursor,mem,error}"
  if [ "$code" = 202 ]; then
    old=$(python3 -c "import json; print(json.load(open('$T/r')).get('bootId'))")
    echo "    HTTP 202: the board restarts to compile on a fresh heap; waiting for the new boot ..."
    for i in $(seq 1 60); do sleep 2; curl -s -m 3 -o $T/r $U/status || continue
      python3 -c "import json,sys; d=json.load(open('$T/r')); j=d.get('job',{}); sys.exit(0 if d.get('bootId')!='$old' and j.get('last') and not j.get('compiling') else 1)" && break; done
    python3 -c "import json; d=json.load(open('$T/r')); print('    after the restart:', json.dumps({'bootId': d.get('bootId'), 'last': d.get('job',{}).get('last'), 'memdiag': d.get('memdiag')}))"
  elif [ "$code" != 200 ]; then echo "    HTTP $code"; fi
}
curl -s -m 5 -o /dev/null $U/status || { echo "cannot reach $U/status (board address? same Wi-Fi?)"; rm -rf $T; exit 1; }
echo "status:";        curl -s -o $T/r $U/status; show status state,memdiag,heap
if [ "$PRINT" = --tripod ]; then
  echo "tripod (compile only):"; job tripod $T/job-tripod.json job
  rm -rf $T; exit 0
fi
if [ "$PRINT" != --print ]; then
echo "PUT duck.js:";   curl -s -o $T/r -X PUT --data-binary @$T/duck.js $U/scripts/duck.js; show put ok,name,size,total,used,error
echo "GET /scripts:";  curl -s -o $T/r $U/scripts; show list scripts,total,used
echo "syntax error:";  job syntax $T/job-syntax.json job ok,error
echo "runtime error:"; job runtime $T/job-runtime.json job ok,error
echo "spine example (compile only):"; job spine $T/job-full.json job
python3 - "$T/job-lib.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["start"] = False; json.dump(d, open(p.replace(".json", "-nostart.json"), "w"))
PY
echo "duck via device library (compile only):"; job duck $T/job-lib-nostart.json job ok,ms,cursor,devScripts,mem,error
python3 -c "import json,sys; open(sys.argv[2],'w').write(json.load(open(sys.argv[1]))['script'])" $T/job-lib-nostart.json $T/jobscript.js
echo "PUT jobscript.js:"; curl -s -o $T/r -X PUT --data-binary @$T/jobscript.js $U/scripts/jobscript.js; show put ok,name,size,error
echo "GET /run jobscript.js (compile only):"; job run "/run?name=jobscript&start=0" run ok,ms,cursor,error
# v116: compact spiral / scriber jobs, compile only (job-cap-nostart.json is job-cap.json with start:false)
python3 - "$T/job-cap.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["start"] = False; json.dump(d, open(p.replace(".json", "-nostart.json"), "w"))
PY
echo "spiralDisk + conical annulus, Math.pow / Math.cbrt (compile only):"; job spiral $T/job-spiral.json job
echo "scriberCap 4-part (compile only):"; job cap $T/job-cap-nostart.json job
echo "scriberHandle (compile only):"; job handle $T/job-handle.json job
echo "tripod (compile only):"; job tripod $T/job-tripod.json job
elif [ "${3:-duck}" = duck ]; then
  # The duck stream needs its library on the board; skip the compile-only tests.
  echo "PUT duck.js:"; curl -s -o $T/r -X PUT --data-binary @$T/duck.js $U/scripts/duck.js; show put ok,name,size,total,used,error
fi
WHAT=${3:-duck}
if [ "$PRINT" = --print ]; then
  case "$WHAT" in
    duck) echo "duck via device library (paced stream):"; job duck $T/job-lib.json job ok,started,error ;;
    cap)  echo "scriberCap 4-part (paced stream):"; job cap $T/job-cap.json job ok,started,error ;;
    tripod|capstan)
      python3 - "$T/job-$WHAT.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d.pop("start", None)
d.update(mode="paced", printer={"filamentDiameter": 1.75})
json.dump(d, open(p, "w"))
PY
      if [ "$WHAT" = tripod ]; then echo "tripod (paced stream, about 183k lines, ~15 min):"; else echo "capstan (paced stream, about 35k lines, ~5 min):"; fi
      job "$WHAT" "$T/job-$WHAT.json" job ok,started,error ;;
    *) echo "unknown --print target '$WHAT' (duck, cap, tripod or capstan)"; rm -rf $T; exit 1 ;;
  esac
  for i in $(seq 1 3600); do curl -s -o $T/r $U/status; [ "$(python3 -c "import json; print(json.load(open('$T/r'))['state'])")" != running ] && break; sleep 2; done
  show final state,lines,bytes,fnv,memdiag,heap,peak
fi
rm -rf $T
