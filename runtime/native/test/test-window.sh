#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# The app's window linked to its cover while hybris makes its EGL window anew
# again and again (test-window.c, issue #3), with ASan. Needs libwayland's
# development files: run in the container of tools/nativetest.sh.
set -eo pipefail
T="$(cd "$(dirname "$0")" && pwd)"
D=$(mktemp -d)
cd "$D"
S="-g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer"
gcc $S -shared -fPIC -o libswapahead.so "${SWAPAHEAD:-$T/../preload/swapahead.c}" -ldl -lpthread
gcc $S -DLIPSTICK -c -o lipstick.o "$T/test-window.c"
gcc $S -c -o app.o "$T/test-window.c"
gcc $S -o window app.o lipstick.o -L. -Wl,--no-as-needed -lswapahead -lwayland-client -Wl,--as-needed -lwayland-server -ldl -lpthread
# freed memory is overwritten, as it soon is on a phone: a wrapper used after its
# end then names an object lipstick does not know
ASAN_OPTIONS=detect_leaks=0:max_free_fill_size=4096:free_fill_byte=90 LD_LIBRARY_PATH="$D" SFE_COVER=0 timeout 60 ./window 2>&1 | grep -v "^\[cover\] window linked"
