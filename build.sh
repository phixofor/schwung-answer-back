#!/bin/sh
# Builds dsp.so for Move (aarch64 Linux), tests everything, and packs answer-back-module.tar.gz.
# Needs node, `pip install ziglang`, and Schwung's sources: ./build.sh path/to/schwung/src/
set -e
cd "$(dirname "$0")"
mkdir -p build
rm -f build/failed
ZIG="${PYTHON:-python3} -m ziglang cc -Wall -Wextra -Isrc"
$ZIG -target wasm32-wasi -mexec-model=reactor -O2 -fvisibility=hidden -Wl,--export-dynamic tests/sim.c -o build/sim.wasm
# in parts, at the same time
rm -f build/test?.txt
for i in 0 1 2 3 4 5; do timeout 60 node tests/test.mjs build/sim.wasm "$1" $i/6 > build/test$i.txt 2>&1 || touch build/failed & done; wait
cat build/test?.txt
[ ! -e build/failed ]
$ZIG -target aarch64-linux-gnu.2.17 -O2 -s -shared -fPIC -fvisibility=hidden src/answer_back.c -o answer-back/dsp.so
cp LICENSE answer-back/
tar --owner=0 --group=0 -czf answer-back-module.tar.gz answer-back
