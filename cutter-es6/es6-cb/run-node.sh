#!/bin/sh
# Node: helix tests, formatter fuzz, streaming logic test, reference checksums.  sh run-node.sh
cd "$(dirname "$0")"
node test-helix.js > /dev/null && echo "test-helix ok"
node bench-fuzz-format.js
node bench-stream.js | tail -1
node bench-checksum.js
