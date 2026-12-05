#!/bin/sh
# Build and run the esp32-bench steps on the desktop with the SAME manifest / preload / heap sizes as the
# device (Linux, Moddable tools built, MODDABLE set, gio-2.0 dev files installed; no display needed).
#   MODDABLE=~/Projects/moddable sh run.sh
# Catches preload freeze errors ("not extensible or not writable") and checks the checksums
# without flashing. Output goes to the terminal; the build prints xsl warnings first.
set -e
cd "$(dirname "$0")"
export PATH="$MODDABLE/build/bin/lin/release:$PATH"
mcconfig -i -m -p x-cli-lin -t build
"$MODDABLE/build/bin/lin/instrument/bench-host"
