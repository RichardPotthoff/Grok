#!/bin/bash
# Build an instrumented xst ("xst_instr") from a Moddable SDK checkout, for bench-mem-xs.js.
#   MODDABLE=~/Projects/moddable sh build.sh      -> ./xst_instr
# Adds xsstats() / xsstatsReset() and XS_CHUNK, XS_CHUNK_INC, XS_HEAP, XS_HEAP_INC, XS_STACK
# environment overrides (xst-instr.patch.txt, made against Moddable SDK 10.1.1 xs/tools/xst.c).
# Needs gcc only (no make): objects come from the OBJECTS list in xs/makefiles/lin/xst.mk.
set -e
M=${MODDABLE:?set MODDABLE}; XS=$M/xs; HERE=$(cd $(dirname $0); pwd); T=$HERE/obj; mkdir -p $T
cp $XS/tools/xst.c $T/xst_instr.c && (cd $T && patch -p3 xst_instr.c < $HERE/xst-instr.patch.txt)
OPTS="-fno-common -DINCLUDE_XSPLATFORM -DXSPLATFORM=\\\"xst.h\\\" -DmxDebug=1 -DmxNoConsole=1 -DmxStringInfoCacheLength=4 \
 -DmxInstrument=1 -DmxMultipleThreads=1 -O2 -w \
 -I$XS/includes -I$XS/platforms -I$XS/sources -I$XS/tools -I$XS/tools/fdlibm -I$XS/tools/yaml -I$T"
SRCS=$(grep -o '\$(TMP_DIR)/[A-Za-z0-9_]*\.o' $XS/makefiles/lin/xst.mk | sed 's#.*/##; s/\.o$//' | sort -u | grep -v '^xst$')
find_src(){ for d in $XS/sources $XS/tools $XS/tools/fdlibm $XS/tools/yaml $M/modules/data/text/decoder $M/modules/data/text/encoder $M/modules/data/base64; do [ -f $d/$1.c ] && { echo $d/$1.c; return; }; done; echo MISSING:$1 >&2; exit 1; }
for s in $SRCS; do echo "$(find_src $s) $T/$s.o"; done > $T/list.txt
echo "$T/xst_instr.c $T/xst.o" >> $T/list.txt
export OPTS; cat $T/list.txt | xargs -P8 -L1 bash -c 'eval gcc $0 $OPTS -c -o $1'
gcc $T/*.o -rdynamic -ldl -lm -lpthread -latomic -o $HERE/xst_instr
echo built $HERE/xst_instr
