#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# test-globals.c with ASan, in the container of tools/nativetest.sh.
set -e
T="$(cd "$(dirname "$0")" && pwd)"
D=$(mktemp -d)
gcc -Wall -Wextra -g -O1 -fsanitize=address,undefined -fno-omit-frame-pointer -o "$D/globals" "$T/test-globals.c" -lwayland-client -ldl -lpthread
timeout 50 "$D/globals"
