#!/bin/sh
# Node: equality, G-code checksums, timing, approximate allocation.  sh run-node.sh
cd "$(dirname "$0")"
node test-helix.js
node bench-compare.js duck spoke
for c in duck spoke; do node bench-time.js $c; done
for c in duck spoke; do node --expose-gc --min-semi-space-size=512 --max-semi-space-size=512 bench-mem-node.js $c; done
