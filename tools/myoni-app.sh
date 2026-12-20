#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# myoni-app.sh -- Myoni from the App Grid, without a terminal:
#   sh ~/myoni/myoni-app.sh             Myoni itself (the "Myoni" icon,
#                                       myoni.desktop, which Myoni writes)
#   sh ~/myoni/myoni-app.sh <address>   a web app: one site, its own profile
#                                       and window (app/main/webapps.js
#                                       writes their entries)
#   sh ~/myoni/myoni-app.sh https://myoni-app.invalid/<key>
#                                       the same web app, from its App Grid
#                                       entry (a Link, opened through
#                                       myoni-url.desktop: its address is in
#                                       myoni-app-<key>.desktop; M4.3 used
#                                       x-myoni-app:<key>)
# The App Grid entries end with a marker word (myoni-browser, or
# myoni-app-<key> for a web app) that this script also hands to the binary:
# lipstick ties a window to its icon by finding a word of the entry's Exec
# line among the window process's arguments, whole or after their last '/'
# (the switcher's spinner tile, a second tap raising the running copy). The
# quoted paths never match. Chromium rewrites its process title into ONE
# argument ("<binary> <switches> <args>"), so the marker goes last, after a
# '/': myoni-entry:/<marker>; the part after the title's last '/' is then
# exactly the marker. (Positional, so it stays last: Chromium puts switches
# before arguments.)
# POSIX sh (BusyBox); sits next to myoni.sh in ~/myoni/, or in
# /usr/share/harbour-myoni/ (the harbour-myoni package: /usr/bin/harbour-myoni
# runs it). The setup is myoni.sh's default arm (std, swap-ahead); keep the
# two in step. No report: the log is logs/myoni.log or app-<key>.log, runs
# appended (a second start must not empty the running copy's log), "[run]"
# lines between them; moved to .old past 4 MB. logs/ is beside the bundle
# (~/myoni/logs), or for the package (root's, read-only) in
# ~/.cache/harbour-myoni/logs.
D=$(cd "$(dirname "$0")" && pwd)
URL="$1"
# myoni-browser <address>: a link from another app (the package entry's
# MimeType x-scheme-handler/http(s), Exec ... myoni-browser %u): a new tab
# in Myoni itself, not a web app. Only http(s); %u unexpanded is nothing.
OPEN=""
if [ "$1" = myoni-browser ]; then
  case "$2" in http://*|https://*) OPEN="$2" ;; esac
fi
# %u: started by D-Bus (the package entry's ExecDBus, unexpanded)
case "$URL" in myoni-browser|%u) URL="" ;; esac
case "$URL" in
  x-myoni-app:*|https://myoni-app.invalid/*|http://myoni-app.invalid/*)
    K=${URL#x-myoni-app:}
    K=${K#http*://myoni-app.invalid/}
    K=${K%%[/?#]*}
    case "$K" in
      [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;;
      *) echo "no such web app: $URL" >&2; exit 2 ;;
    esac
    URL=$(sed -n 's/^X-Myoni-WebApp=//p' "${XDG_DATA_HOME:-$HOME/.local/share}/applications/myoni-app-$K.desktop" 2>/dev/null | head -n 1)
    [ -n "$URL" ] || { echo "no such web app: $K" >&2; exit 2; } ;;
esac
[ "$(id -u)" = 0 ] && { echo "Run as defaultuser, not root." >&2; exit 1; }
if [ -w "$D" ]; then LOGS="$D/logs"; else LOGS="${XDG_CACHE_HOME:-$HOME/.cache}/harbour-myoni/logs"; fi
mkdir -p "$LOGS"
case "$URL" in
  "") L="$LOGS/myoni.log"; MARK=myoni-browser ;;
  http://*|https://*)
    KEY=$(printf %s "$URL" | sha256sum | cut -c1-12)
    L="$LOGS/app-$KEY.log"; MARK="myoni-app-$KEY" ;;
  *) echo "usage: $0 [https address]" >&2; exit 2 ;;
esac

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/100000}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/100000/dbus/user_bus_socket}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-../../display/wayland-0}"
export QT_QPA_PLATFORM=wayland
export NO_AT_BRIDGE=1
export MYONI_APP="$URL" MYONI_URL="" MYONI_ZOOM=2.5 MYONI_KBD=1
export EGLSHIM_FRAME_HZ=90 EGLSHIM_FRAME_LOCK=1
# The languages pages see (navigator.languages, Accept-Language): from LANG
# alone Chromium lists each twice ("en-GB, en, en"), which no phone's
# browser does; LANGUAGE set to the same gives "en-GB, en"
# (no LANG, or C/POSIX: en_US, as Chromium's default, so workers list it the
# same way too: "en-US, en", not "en-US" against the pages' "en-US, en")
if [ -z "$LANGUAGE" ]; then
  case "${LANG%%.*}" in
    ""|C|POSIX) export LANGUAGE=en_US ;;
    *) export LANGUAGE="${LANG%%.*}" ;;
  esac
fi

FLAGS="--enable-logging=stderr --touch-events=enabled --disable-background-networking --ui-toolkit=fallback"
# Debugging from the build PC (started by hand only, never by the launcher):
# MYONI_DEBUG_PORT=9222 opens Chromium's DevTools port on the phone's own
# loopback address, reached through an SSH tunnel (ssh -L 9222:127.0.0.1:9222)
case "${MYONI_DEBUG_PORT:-}" in
  "") ;;
  *[!0-9]*) echo "MYONI_DEBUG_PORT: a port number" >&2; exit 2 ;;
  *) FLAGS="$FLAGS --remote-debugging-address=127.0.0.1 --remote-debugging-port=$MYONI_DEBUG_PORT"
     echo "DevTools on 127.0.0.1:$MYONI_DEBUG_PORT" >&2 ;;
esac
GFX="--ozone-platform=wayland --in-process-gpu --use-gl=angle --use-angle=gles"
PRE="$D/libcrashtrace.so $D/libgtkhide.so $D/libswapahead.so"
[ -f "$D/libmyonicover.so" ] && PRE="$PRE $D/libmyonicover.so"
[ -f "$D/libmyonicam.so" ] && PRE="$PRE $D/libmyonicam.so"

cd "$D" || exit 1
[ -f "$L" ] && [ "$(wc -c < "$L")" -gt 4000000 ] && mv -f "$L" "$L.old"
echo "[run] ${URL:+web app }${URL:-myoni (App Grid)}${OPEN:+, a link from another app} $(date '+%Y-%m-%d %H:%M:%S') pid $$" >> "$L"
# the marker stays the last argument (above); the link goes before it
set -- "myoni-entry:/$MARK"
[ -n "$OPEN" ] && set -- "myoni-open:$OPEN" "$@"
LD_LIBRARY_PATH="$D" LD_PRELOAD="$PRE" exec "$D/myoni" $GFX $FLAGS "$@" < /dev/null >> "$L" 2>&1
