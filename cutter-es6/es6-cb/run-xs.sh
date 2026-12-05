#!/bin/sh
# Moddable xst: equality, timing and allocation (one variant per process).
#   XST=/path/to/xst sh run-xs.sh          (timing / equality; any xst)
#   XSTI=/path/to/xst_instr                (allocation; build it with xst-instr/build.sh)
# xst only takes file names, so the arguments go through small wrapper modules in a temp dir.
cd "$(dirname "$0")"; HERE=$(pwd); T=$(mktemp -d)
run() { # run <xst> <script> <args...>
  x=$1; s=$2; shift 2; a=""; for v in "$@"; do a="$a\"$v\","; done
  printf 'globalThis.__args=[%s];\nawait import("%s/%s");\n' "$a" "$HERE" "$s" > $T/w.mjs; $x $T/w.mjs; }
XST=${XST:-xst}
run $XST bench-compare.js duck spoke
for c in duck spoke; do run $XST bench-time.js $c; done
if [ -n "$XSTI" ]; then
  for c in duck spoke; do for i in 0 1 2 3 4 5 6 7 8 9; do
    XS_CHUNK=2000000000 XS_CHUNK_INC=0 XS_HEAP=40000000 XS_HEAP_INC=0 run $XSTI bench-mem-xs.js $c $i
  done; done
fi
rm -rf $T
