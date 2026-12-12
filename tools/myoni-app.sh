#!/bin/sh
# myoni-app.sh -- Myoni from the App Grid, without a terminal:
#   sh ~/myoni/myoni-app.sh             Myoni itself (the "Myoni" icon,
#                                       myoni.desktop, which Myoni writes)
#   sh ~/myoni/myoni-app.sh <address>   a web app: one site, its own profile
#                                       and window (app/main/webapps.js
#                                       writes their entries)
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
# POSIX sh (BusyBox); sits next to myoni.sh in ~/myoni/. The setup is
# myoni.sh's default arm (std, swap-ahead); keep the two in step. No report:
# the log is ~/myoni/logs/myoni.log or app-<key>.log, runs appended (a
# second start must not empty the running copy's log), "[run]" lines
# between them; moved to .old past 4 MB.
D=$(cd "$(dirname "$0")" && pwd)
URL="$1"
[ "$URL" = myoni-browser ] && URL=""
[ "$(id -u)" = 0 ] && { echo "Run as defaultuser, not root." >&2; exit 1; }
mkdir -p "$D/logs"
case "$URL" in
  "") L="$D/logs/myoni.log"; MARK=myoni-browser ;;
  http://*|https://*)
    KEY=$(printf %s "$URL" | sha256sum | cut -c1-12)
    L="$D/logs/app-$KEY.log"; MARK="myoni-app-$KEY" ;;
  *) echo "usage: $0 [https address]" >&2; exit 2 ;;
esac

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/100000}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/100000/dbus/user_bus_socket}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-../../display/wayland-0}"
export QT_QPA_PLATFORM=wayland
export NO_AT_BRIDGE=1
export MYONI_APP="$URL" MYONI_URL="" MYONI_ZOOM=2.5 MYONI_KBD=1
export EGLSHIM_FRAME_HZ=90 EGLSHIM_FRAME_LOCK=1

FLAGS="--enable-logging=stderr --touch-events=enabled --disable-background-networking --ui-toolkit=fallback"
GFX="--ozone-platform=wayland --in-process-gpu --use-gl=angle --use-angle=gles"
PRE="$D/libcrashtrace.so $D/libgtkhide.so $D/libswapahead.so"
[ -f "$D/libmyonicover.so" ] && PRE="$PRE $D/libmyonicover.so"

cd "$D" || exit 1
[ -f "$L" ] && [ "$(wc -c < "$L")" -gt 4000000 ] && mv -f "$L" "$L.old"
echo "[run] ${URL:+web app }${URL:-myoni (App Grid)} $(date '+%Y-%m-%d %H:%M:%S') pid $$" >> "$L"
LD_LIBRARY_PATH="$D" LD_PRELOAD="$PRE" exec "$D/myoni" $GFX $FLAGS "myoni-entry:/$MARK" < /dev/null >> "$L" 2>&1
