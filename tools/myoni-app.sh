#!/bin/sh
# myoni-app.sh -- a web app from the App Grid: Myoni with one site, its own
# profile and window (app/main/webapps.js writes the launcher entries that
# run this). POSIX sh (BusyBox); sits next to myoni.sh in ~/myoni/.
#   sh ~/myoni/myoni-app.sh <address>
# The setup is myoni.sh's default arm (std, swap-ahead); keep the two in
# step. No report: the log is ~/myoni/logs/app-<key>.log, the last run's.
D=$(cd "$(dirname "$0")" && pwd)
URL="$1"
case "$URL" in
  http://*|https://*) ;;
  *) echo "usage: $0 <https address>" >&2; exit 2 ;;
esac
[ "$(id -u)" = 0 ] && { echo "Run as defaultuser, not root." >&2; exit 1; }
KEY=$(printf %s "$URL" | sha256sum | cut -c1-12)
mkdir -p "$D/logs"
L="$D/logs/app-$KEY.log"

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/100000}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/100000/dbus/user_bus_socket}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-../../display/wayland-0}"
export QT_QPA_PLATFORM=wayland
export NO_AT_BRIDGE=1
export MYONI_APP="$URL" MYONI_ZOOM=2.5 MYONI_KBD=1
export EGLSHIM_FRAME_HZ=90 EGLSHIM_FRAME_LOCK=1

FLAGS="--enable-logging=stderr --touch-events=enabled --disable-background-networking --ui-toolkit=fallback"
GFX="--ozone-platform=wayland --in-process-gpu --use-gl=angle --use-angle=gles"
PRE="$D/libcrashtrace.so $D/libgtkhide.so $D/libswapahead.so"
[ -f "$D/libmyonicover.so" ] && PRE="$PRE $D/libmyonicover.so"

cd "$D" || exit 1
echo "[run] web app $URL" > "$L"
LD_LIBRARY_PATH="$D" LD_PRELOAD="$PRE" exec "$D/myoni" $GFX $FLAGS < /dev/null >> "$L" 2>&1
