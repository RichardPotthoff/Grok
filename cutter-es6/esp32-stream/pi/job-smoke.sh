#!/bin/sh
# v92 smoke test against a real board (from the Pi or any machine with curl + python3 on the same Wi-Fi):
# the /scripts store and POST /job, with the memory numbers the ESP32 reports for each compile.
#   sh pi/job-smoke.sh 10.0.0.39            store + compile only (start:false; nothing goes to the printer)
#   sh pi/job-smoke.sh 10.0.0.39 --print    also streams the duck job (paced): start printer_sim.py first, e.g.
#        python3 pi/printer_sim.py --port /dev/gcode-uart --buffer 4 --speed 20000 --idle 30
# Leaves duck.js on the board (DELETE: curl -X DELETE http://<board>/scripts/duck.js).
set -u
cd "$(dirname "$0")/.."
B=${1:?board address, e.g. 10.0.0.39}; U=http://$B; PRINT=${2:-}
T=$(mktemp -d); python3 host/job-fixtures.py $T
J='-H content-type:application/json'
show() { python3 -c "import json,sys; d=json.load(open('$T/r')); print('   ', sys.argv[1], json.dumps({k: d.get(k) for k in sys.argv[2].split(',')}))" "$@"; }
echo "status:";        curl -s -o $T/r $U/status; show status state,memdiag,heap
echo "PUT duck.js:";   curl -s -o $T/r -X PUT --data-binary @$T/duck.js $U/scripts/duck.js; show put ok,name,size,total,used,error
echo "GET /scripts:";  curl -s -o $T/r $U/scripts; show list scripts,total,used
echo "syntax error:";  curl -s -o $T/r -X POST $J --data-binary @$T/job-syntax.json $U/job; show job ok,error
echo "runtime error:"; curl -s -o $T/r -X POST $J --data-binary @$T/job-runtime.json $U/job; show job ok,error
echo "spine example (compile only):"; curl -s -o $T/r -X POST $J --data-binary @$T/job-full.json $U/job; show job ok,ms,cursor,mem,error
python3 - "$T/job-lib.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["start"] = False; json.dump(d, open(p.replace(".json", "-nostart.json"), "w"))
PY
echo "duck via device library (compile only):"; curl -s -o $T/r -X POST $J --data-binary @$T/job-lib-nostart.json $U/job; show job ok,ms,cursor,devScripts,mem,error
if [ "$PRINT" = --print ]; then
  echo "duck via device library (paced stream):"; curl -s -o $T/r -X POST $J --data-binary @$T/job-lib.json $U/job; show job ok,started,error
  for i in $(seq 1 3600); do curl -s -o $T/r $U/status; [ "$(python3 -c "import json; print(json.load(open('$T/r'))['state'])")" != running ] && break; sleep 2; done
  show final state,lines,bytes,fnv,memdiag,heap,peak
fi
rm -rf $T
