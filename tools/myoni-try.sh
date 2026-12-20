#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# myoni-try.sh [ms] -- run the INSTALLED Myoni (harbour-myoni RPM) with
# Chromium sampling the finger <ms> before each frame while dragging
# (Chromium's own default: 5). No build needed: it runs a copy of the
# installed launcher with one switch added, and page stats on ([drag] lines).
# Close Myoni first. Log: ~/.cache/harbour-myoni/logs/myoni.log
#   sh myoni-try.sh 12    # the test: always between two real touches
#   sh myoni-try.sh 5     # Chromium's default, same script, for comparison
MS=${1:-12}
case "$MS" in ""|*[!0-9]*) echo "usage: $0 [ms back, e.g. 12]" >&2; exit 2 ;; esac
APP=/usr/share/harbour-myoni/myoni-app.sh
[ -f "$APP" ] || { echo "$APP not found: is harbour-myoni installed?" >&2; exit 1; }
T=$(mktemp "${TMPDIR:-/tmp}/myoni-try.XXXXXX") || exit 1
sed -e 's|^D=.*|D=/usr/share/harbour-myoni|' \
    -e "s|^FLAGS=\"--enable-logging=stderr |FLAGS=\"--enable-features=ResampleScrollEventsLatency:mode/fixed_ms/value/-$MS --enable-logging=stderr |" \
    "$APP" > "$T"
if [ "$(grep -c '^D=/usr/share/harbour-myoni$\|ResampleScrollEventsLatency' "$T")" != 2 ]; then
  echo "the installed launcher looks different: not started" >&2; rm -f "$T"; exit 1
fi
LOG="${XDG_CACHE_HOME:-$HOME/.cache}/harbour-myoni/logs/myoni.log"
mkdir -p "${LOG%/*}"
echo "[try] drag sampling $MS ms before each frame ($(date '+%H:%M:%S'))" >> "$LOG"
echo "drag sampling $MS ms before each frame; log $LOG"
MYONI_STATS=1 sh "$T"
rm -f "$T"
