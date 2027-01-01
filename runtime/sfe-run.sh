#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# sfe-run.sh -- the Sailfish Electron runtime's start: an Electron app in
# lipstick with the runtime's setup (Wayland, the GPU through ANGLE and
# eglshim with its 90 Hz frame clock, the preloaded libraries, the Sailfish
# session's environment). An app's own start script (Myoni's: myoni-app.sh)
# says who the app is and runs this with the app's Electron arguments:
#   SFE_APP_DIR     the app's folder (its package.json and main script), as
#                   an absolute path: the runtime's own app (resources/app,
#                   runtime/loader) starts it
#   SFE_EXE         the Electron binary's file name in this folder (default
#                   electron)
#   SFE_LOG         the log file: appended (a second start must not empty
#                   the running copy's log), moved to .old past 4 MB; unset:
#                   stderr
#   SFE_RUN_LINE    a line for the log before the run (Myoni's "[run] ...")
#   SFE_APP_NAME, SFE_ORG, SFE_DBUS_NAME, SFE_OPEN_PATH
#                   the app on the bus, for sfoshelper (runtime/native/
#                   sfoshelper/ident.h)
#   SFE_OPEN_SCHEMES
#                   the link schemes the app may hand to other apps through
#                   lipstick (runtime/js/cover.js open()), names with commas
#                   between ("mailto,tel,https"); unset: mailto:, tel:, sms:,
#                   geo: and other apps' own (no web addresses: a browser's
#                   list, Myoni's; runtime/native/preload/cover.c)
#   SFE_DEBUG_PORT  Chromium's DevTools port on the phone's own loopback
#                   address, reached through an SSH tunnel (ssh -L
#                   9222:127.0.0.1:9222); by hand only, never the launcher
#   SFE_ADRENO      Qualcomm's graphics (Adreno), where ANGLE hides the BGRA
#                   pixel format of the driver but Chromium still asks for it
#                   for the page tiles the GPU draws, and shows none of them
#                   (issue #3, Xperia 1 IV). Unset: on such a phone ANGLE
#                   offers the format after all ("bgra"; right on that phone,
#                   2027-01-01). For one that still shows no pages: "cpu" =
#                   the processor draws the tiles (the GPU still puts the
#                   page together), slower; "off" = nothing changed
# POSIX sh (BusyBox). Myoni's tools/myoni.sh (the phone test runs) has the
# same setup as its default arm (std, swap-ahead): keep the two in step.
D=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] && { echo "Run as defaultuser, not root." >&2; exit 1; }
EXE="${SFE_EXE:-electron}"
case "$EXE" in ""|*/*) echo "SFE_EXE: a file name in $D" >&2; exit 2 ;; esac
[ -x "$D/$EXE" ] || { echo "no $D/$EXE" >&2; exit 2; }
case "${SFE_APP_DIR:-}" in /*) ;; *) echo "SFE_APP_DIR: the app's folder, an absolute path" >&2; exit 2 ;; esac
[ -f "$SFE_APP_DIR/package.json" ] || { echo "no app in $SFE_APP_DIR" >&2; exit 2; }
export SFE_APP_DIR
# the preloaded libraries find the app's browser process by its binary
export SFE_EXE="$EXE"

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/100000}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/100000/dbus/user_bus_socket}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-../../display/wayland-0}"
export QT_QPA_PLATFORM=wayland
export NO_AT_BRIDGE=1
# (90 to begin with; another screen's rate is found as it runs: ratefind.h)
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
case "${SFE_DEBUG_PORT:-}" in
  "") ;;
  *[!0-9]*) echo "SFE_DEBUG_PORT: a port number" >&2; exit 2 ;;
  *) FLAGS="$FLAGS --remote-debugging-address=127.0.0.1 --remote-debugging-port=$SFE_DEBUG_PORT"
     echo "DevTools on 127.0.0.1:$SFE_DEBUG_PORT" >&2 ;;
esac
GFX="--ozone-platform=wayland --in-process-gpu --use-gl=angle --use-angle=gles"
ADRENO="${SFE_ADRENO:-}"
if [ -z "$ADRENO" ]; then
  for f in /dev/kgsl-3d0 /sys/class/kgsl /vendor/lib64/egl/libEGL_adreno.so /vendor/lib64/egl/libGLESv2_adreno.so; do
    [ -e "$f" ] && ADRENO=bgra && break
  done
fi
case "$ADRENO" in
  cpu) GFX="$GFX --disable-gpu-rasterization" ;;
  bgra) GFX="$GFX --disable-angle-features=bgraTexImageFormatsBroken" ;;
esac
[ -n "$ADRENO" ] && SFE_RUN_LINE="${SFE_RUN_LINE:-[run]}, Adreno: $ADRENO"
PRE="$D/libcrashtrace.so $D/libgtkhide.so $D/libswapahead.so"
[ -f "$D/libsfecover.so" ] && PRE="$PRE $D/libsfecover.so"
[ -f "$D/libsfecam.so" ] && PRE="$PRE $D/libsfecam.so"

cd "$D" || exit 1
if [ -n "${SFE_LOG:-}" ]; then
  [ -f "$SFE_LOG" ] && [ "$(wc -c < "$SFE_LOG")" -gt 4000000 ] && mv -f "$SFE_LOG" "$SFE_LOG.old"
  [ -n "${SFE_RUN_LINE:-}" ] && printf '%s\n' "$SFE_RUN_LINE" >> "$SFE_LOG"
  LD_LIBRARY_PATH="$D" LD_PRELOAD="$PRE" exec "$D/$EXE" $GFX $FLAGS "$@" < /dev/null >> "$SFE_LOG" 2>&1
fi
LD_LIBRARY_PATH="$D" LD_PRELOAD="$PRE" exec "$D/$EXE" $GFX $FLAGS "$@" < /dev/null
