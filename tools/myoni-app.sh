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
# This is Myoni's part: which run (Myoni, a web app, a link), its log and
# its name on the bus; the runtime's sfe-run.sh does the rest (the Sailfish
# environment, graphics, the preloaded libraries) and runs Electron, whose
# own app (runtime/loader) starts Myoni from app/ here (SFE_APP_DIR).
# POSIX sh (BusyBox); sits next to myoni.sh in ~/myoni/ with the runtime
# beside it, or in /usr/share/harbour-myoni/ (the harbour-myoni package:
# /usr/bin/harbour-myoni runs it) with the runtime in
# /usr/lib64/harbour-myoni (RUNTIME below; tools/build.sh writes it). No
# report: the log is logs/myoni.log or app-<key>.log, runs
# appended, "[run]" lines between them. logs/ is beside the bundle
# (~/myoni/logs), or for the package (root's, read-only) in
# ~/.cache/harbour-myoni/logs.
D=$(cd "$(dirname "$0")" && pwd)
RUNTIME=@SFE_RUNTIME@
[ -f "$D/sfe-run.sh" ] && RUNTIME="$D"   # the ~/myoni bundle: the runtime beside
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
# Web apps are parked (PLAN.md, 2026-12-24): an address opens in Myoni itself
# (MYONI_WEBAPPS=1: as before, for development)
if [ "${MYONI_WEBAPPS:-}" != 1 ]; then
  case "$URL" in
    x-myoni-app:*|https://myoni-app.invalid/*|http://myoni-app.invalid/*) URL="" ;;
    http://*|https://*) OPEN="$URL"; URL="" ;;
  esac
fi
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

export MYONI_APP="$URL" MYONI_URL="" MYONI_ZOOM=2.5 MYONI_KBD=1
# Myoni for the runtime (runtime/sfe-run.sh): its folder, log and name on
# the bus. Only Myoni itself owns org.myoni.browser (links from other apps,
# Transfers' buttons); a web app holding it would take the links. The cover
# service follows sailjail's OrganizationName (packaging/harbour-myoni.desktop).
export SFE_APP_DIR="$D/app" SFE_LOG="$L" SFE_APP_NAME=Myoni SFE_ORG=org.myoni SFE_OPEN_PATH=/browser
if [ -z "$URL" ]; then export SFE_DBUS_NAME=org.myoni.browser; else export SFE_DBUS_NAME=""; fi
export SFE_RUN_LINE="[run] ${URL:+web app }${URL:-myoni (App Grid)}${OPEN:+, a link from another app} $(date '+%Y-%m-%d %H:%M:%S') pid $$"
# Debugging from the build PC: MYONI_DEBUG_PORT=9222 (sfe-run.sh), only with
# the file "debug" in the profile (app/main/index.js refuses it otherwise too)
DEBUG_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/myoni/debug"
unset SFE_DEBUG_PORT
[ -f "$DEBUG_FILE" ] && [ -n "${MYONI_DEBUG_PORT:-}" ] && export SFE_DEBUG_PORT="$MYONI_DEBUG_PORT"
# the marker stays the last argument (above); the link goes before it
set -- "myoni-entry:/$MARK"
[ -n "$OPEN" ] && set -- "myoni-open:$OPEN" "$@"
# Chromium's own lines (the runtime's --enable-logging) name the pages, their
# console messages among them, past Myoni's filter (app/main/util.js): only
# fatal ones, unless the file "debug" is in the profile (tools/privacytest.mjs)
[ -f "$DEBUG_FILE" ] || set -- --log-level=3 "$@"
exec /bin/sh "$RUNTIME/sfe-run.sh" "$@"
