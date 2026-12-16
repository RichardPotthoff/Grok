#!/bin/sh
# Moddable xst: streaming logic test + reference checksums (v107i: generator path only).
#   XST=/path/to/xst sh run-xs.sh
# xst only takes file names, so the arguments go through a small wrapper module in a temp dir.
cd "$(dirname "$0")"; HERE=$(pwd); T=$(mktemp -d)
run() { # run <xst> <script> <args...>
  x=$1; s=$2; shift 2; a=""; for v in "$@"; do a="$a\"$v\","; done
  printf 'globalThis.__args=[%s];\nawait import("%s/%s");\n' "$a" "$HERE" "$s" > $T/w.mjs; $x $T/w.mjs; }
XST=${XST:-xst}
run $XST bench-stream.js
run $XST bench-checksum.js
rm -rf $T
