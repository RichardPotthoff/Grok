#!/bin/sh
# v92/v94 smoke test against a real board (from the Pi or any machine with curl + python3 on the same Wi-Fi):
# the /scripts store and POST /job, with the memory numbers the ESP32 reports for each compile, and (v94) the
# G-code-in-flash fallback: PUT /gcode/<name>.gcode (a 1 MB generated file), then stream it from flash.
#   sh pi/job-smoke.sh 10.0.0.39            store + compile only (start:false; nothing goes to the printer)
#   sh pi/job-smoke.sh 10.0.0.39 --print    also streams the duck job (paced) and the uploaded G-code file:
#        start printer_sim.py first, e.g.   python3 pi/printer_sim.py --port /dev/gcode-uart --buffer 4 --speed 20000 --idle 30
# v94: a job that does not fit the free heap is answered 503 (phase "memory", with the numbers) or, when a restart
# would give it enough, 202 + a restart: this script then waits for the new boot and shows job.last.
# Leaves duck.js on the board (DELETE: curl -X DELETE http://<board>/scripts/duck.js); the uploaded G-code
# (smoke.gcode) is deleted at the end.
set -u
cd "$(dirname "$0")/.."
B=${1:?board address, e.g. 10.0.0.39}; U=http://$B; PRINT=${2:-}
T=$(mktemp -d); python3 host/job-fixtures.py $T
J='-H content-type:application/json'
show() { python3 -c "import json,sys; d=json.load(open('$T/r')); print('   ', sys.argv[1], json.dumps({k: d.get(k) for k in sys.argv[2].split(',')}))" "$@"; }
# POST a job; on 202 (restarting to compile on a fresh heap) wait for the new boot and show its job.last
job() { # job <label> <json file> <fields>
  code=$(curl -s -o $T/r -w '%{http_code}' -X POST $J --data-binary @$2 $U/job); show "$3" "${4:-ok,ms,cursor,mem,error}"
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
echo "PUT duck.js:";   curl -s -o $T/r -X PUT --data-binary @$T/duck.js $U/scripts/duck.js; show put ok,name,size,total,used,error
echo "GET /scripts:";  curl -s -o $T/r $U/scripts; show list scripts,total,used
echo "syntax error:";  curl -s -o $T/r -X POST $J --data-binary @$T/job-syntax.json $U/job; show job ok,error
echo "runtime error:"; curl -s -o $T/r -X POST $J --data-binary @$T/job-runtime.json $U/job; show job ok,error
echo "spine example (compile only):"; job spine $T/job-full.json job
python3 - "$T/job-lib.json" <<'PY'
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["start"] = False; json.dump(d, open(p.replace(".json", "-nostart.json"), "w"))
PY
echo "duck via device library (compile only):"; job duck $T/job-lib-nostart.json job ok,ms,cursor,devScripts,mem,error
if [ "$PRINT" = --print ]; then
  echo "duck via device library (paced stream):"; job duck $T/job-lib.json job ok,started,error
  for i in $(seq 1 3600); do curl -s -o $T/r $U/status; [ "$(python3 -c "import json; print(json.load(open('$T/r'))['state'])")" != running ] && break; sleep 2; done
  show final state,lines,bytes,fnv,memdiag,heap,peak
fi
# v94: the G-code-in-flash fallback (no compile on the board): 30000 lines, ~1 MB, uploaded in chunks, streamed from flash
python3 - $T/smoke.gcode <<'PY'
import sys
with open(sys.argv[1], "w") as f:
    f.write("G28\nM83\nG92 E0\n")
    for i in range(30000):
        f.write("G1 X%.3f Y%.3f E0.0123 F1200\n" % (50 + (i % 100) * 0.5, 50 + (i // 100) * 0.1))
    f.write("M84\n")
PY
echo "PUT /gcode/smoke.gcode ($(wc -c < $T/smoke.gcode) B; start=1 only with --print):"
Q=""; [ "$PRINT" = --print ] && Q="?start=1&mode=paced"
curl -s -m 300 -o $T/r -X PUT --data-binary @$T/smoke.gcode "$U/gcode/smoke.gcode$Q"; show put ok,name,size,lines,ms,started,used,total,error
if [ "$PRINT" = --print ]; then
  for i in $(seq 1 3600); do curl -s -o $T/r $U/status; [ "$(python3 -c "import json; print(json.load(open('$T/r'))['state'])")" != running ] && break; sleep 2; done
  show final state,lines,bytes,fnv,memdiag
  python3 -c "import zlib" && python3 - $T/smoke.gcode <<'PY'
import sys
h = 0x811c9dc5
for b in open(sys.argv[1], "rb").read():
    h = ((h ^ b) * 0x01000193) & 0xffffffff
print("    expected fnv1a32 of the uploaded file: %08x" % h)
PY
fi
curl -s -o $T/r -X DELETE $U/gcode/smoke.gcode; show delete ok,deleted,error
rm -rf $T
