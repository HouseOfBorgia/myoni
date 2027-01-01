#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# The EGL adapter (eglshim.c) over a stand-in for hybris's libEGL
# (fakeegl.c) and for libwayland-client (fakewl.c: frame callbacks done
# 11 ms after the commit): Chromium's swap interval passed on while one
# frame ahead is off, no Wayland calls of ours then; on: hybris at 0, a
# callback per swap, switching through EGLSHIM_AHEAD_FILE, the wrapper gone
# with the surface. Caught the 2026-12-21 phone crash (off took Chromium's
# interval 0 for "on"). Runs in the Sailfish SDK's aarch64 target (qemu):
#   sfdk -c target=SailfishOS-5.1.0.11-aarch64.default build-shell \
#     bash runtime/native/eglshim/test/run.sh <empty work folder>
set -e -o pipefail
T=$(cd "$(dirname "$0")" && pwd)
W="${1:?an empty work folder}"
cd "$W"
gcc -shared -fPIC -O1 -o libfakeegl.so "$T/fakeegl.c" -lm
gcc -shared -fPIC -O1 -o libwayland-client.so.0 -Wl,-soname,libwayland-client.so.0 "$T/fakewl.c" -lpthread
gcc -shared -fPIC -O2 -o libeglshim.so "$T/../eglshim.c" -ldl -lm -lpthread
gcc -O1 -o eglshim-test "$T/test.c" -ldl
export EGLSHIM_REAL="$W/libfakeegl.so" SHIM="$W/libeglshim.so" FAKEWL="$W/libwayland-client.so.0"
export EGLSHIM_FRAME_HZ=90 EGLSHIM_FRAME_LOCK=1
rc=0
echo "== off (the default)"; ./eglshim-test off 2>&1 | grep -v '^\[' || rc=1
echo "== off, no libwayland"; ./eglshim-test nowl 2>&1 | grep -v '^\[' || rc=1
for hz in 60 90 120; do
  echo "== a $hz Hz screen"; FAKE_HZ=$hz ./eglshim-test rate 2>&1 | grep -v '^\[' || rc=1
done
echo 2 > "$W/ahead"
echo "== on (the setting's file says 2)"; EGLSHIM_AHEAD_FILE="$W/ahead" ./eglshim-test on 2>&1 | grep -v '^\[' || rc=1
exit $rc
