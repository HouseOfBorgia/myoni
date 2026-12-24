#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# Every native source through GCC's analyzer and extra warnings.
# In the container of tools/nativetest.sh, /r = runtime/.
cd /tmp
qt=$(pkg-config --cflags Qt5Core Qt5DBus Qt5Positioning)
W="-Wall -Wextra -Wno-unused-parameter -Wno-missing-field-initializers -Wformat=2 -Wformat-truncation=2 -Wshadow"
for f in /r/native/{camera,preload,eglshim,launcher,stubs}/*.c; do
  echo "== ${f#/r/native/}"
  gcc $W -fanalyzer -O1 -fPIC -S "$f" -o /dev/null -DSFE_START_SCRIPT='"x"' -DSFE_APP_ID='"x"' 2>&1 | grep -iE 'warning:|error:' | sed 's|/r/native/||' | head -30
done
moc=$(pkg-config --variable=host_bins Qt5Core)/moc
$moc -DQT_NO_KEYWORDS /r/native/sfoshelper/sfos.cpp -o /tmp/sfos.moc
for f in /r/native/camera/gecko.cpp /r/native/sfoshelper/*.cpp; do
  echo "== ${f#/r/native/}"
  g++ $W -std=c++17 -fanalyzer -O1 -fPIC -DQT_NO_KEYWORDS -I/tmp $qt -c "$f" -o /dev/null 2>&1 | grep -iE 'warning:|error:' | grep -v '^/usr' | sed 's|/r/native/||' | head -20
done
