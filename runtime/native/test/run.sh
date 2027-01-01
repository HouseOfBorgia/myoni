#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# The native parts with AddressSanitizer and UBSan, fed broken input. In the
# container of tools/nativetest.sh: /r = runtime/, read-only.
set -o pipefail
mkdir -p /tmp/w && cd /tmp/w
S="-g -O1 -fsanitize=address,undefined -fno-sanitize-recover=all -fno-omit-frame-pointer"
export ASAN_OPTIONS=detect_leaks=1 UBSAN_OPTIONS=print_stacktrace=1
rc=0
T=/r/native/test
(gcc $S -o cam $T/fuzz-camera.c -ldl -lpthread && timeout 90 ./cam 2>cam.log || { echo "FAIL camera"; grep -v '^\[cam\]' cam.log | head -40; exit 1; }) > cam.txt &
a=$!
(gcc $S -o cov $T/fuzz-cover.c -ldl -lpthread && mkdir cd && timeout 90 ./cov /tmp/w/cd 2>cov.log || { echo "FAIL cover"; grep -v "^\[cover\]" cov.log | head -40; exit 1; }; grep "^ok" cov.log) > cov.txt 2>&1 &
b=$!
(python3 -I $T/fuzz-helper.py > helper.txt 2>&1 || { echo "FAIL helper"; exit 1; }) >> helper.txt &
d=$!
(bash $T/test-window.sh > window.txt 2>&1 || { echo "FAIL window"; exit 1; }) >> window.txt &
e=$!
(bash $T/test-globals.sh > globals.txt 2>&1 || { echo "FAIL globals"; exit 1; }) >> globals.txt &
f5=$!
(gcc $S -o rate $T/test-rate.c -lm && timeout 60 ./rate > rate.txt 2>&1 || { echo "FAIL rate"; exit 1; }) >> rate.txt 2>&1 &
g=$!
for p in $a $b $d $e $f5 $g; do wait $p || rc=1; done
for f in cam cov helper window globals rate; do echo "== $f"; tail -25 $f.txt; done
exit $rc
