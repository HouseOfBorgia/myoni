#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# Build Myoni's phone bundle for the Jolla Phone 2026.
#   tools/build.sh [electron-linux-arm64.zip] [at-spi2-core-source]
# Electron is the prebuilt release (checked against its SHASUMS256.txt when
# downloaded), its binary renamed to "myoni". Next to it go our stand-in
# libraries, the real ATK, the EGL adapter, sfoshelper (built in the Sailfish
# SDK aarch64 target) and the app in resources/app. Writes only to
# xbuild-work/myoni/. Output there: myoni-bundle.tar.gz (everything, unpack in
# ~ on the phone) and myoni-update.tar.gz (all but Electron's own files).
# Settings (environment), with the defaults for a checkout beside the work
# folders (<dir>/myoni, <dir>/xbuild-work, <dir>/scratch):
#   MYONI_WORK        the work folder: the SDK sysroot (sfos-sysroot), output in myoni/
#   MYONI_DOWNLOADS   where Electron's zip and at-spi2-core's source were unpacked
#   ELECTRON_VERSION  45.6.2
#   SFDK              the Sailfish SDK's sfdk; SFDK_WORKSPACE, a folder it shares
#   SFOS_TARGET       SailfishOS-5.1.0.11-aarch64.default
set -euo pipefail
R="$(cd "$(dirname "$0")/.." && pwd)"
XB="${MYONI_WORK:-$(cd "$R/.." && pwd)/xbuild-work}"
DL="${MYONI_DOWNLOADS:-$(cd "$R/.." && pwd)/scratch}"
EV="${ELECTRON_VERSION:-45.6.2}"
EZIP="${1:-$DL/dl-electron-$EV/electron-v$EV-linux-arm64.zip}"
ATSPI_SRC="${2:-$(ls -d "$DL"/dl-at-spi2-core-*/x/at-spi2-core-* | sort -V | tail -1)}"
SFDK="${SFDK:-$HOME/.local/bin/sfdk}"
SFDK_WORKSPACE="${SFDK_WORKSPACE:-$(cd "$R/../.." && pwd)}"
OUT="$XB/myoni"
TARGET="${SFOS_TARGET:-SailfishOS-5.1.0.11-aarch64.default}"

rm -rf "$OUT" && mkdir -p "$OUT/electron" "$OUT/reallibs"
unzip -q "$EZIP" -d "$OUT/electron"
cp -a "$R/native" "$OUT/src"
cd "$SFDK_WORKSPACE"
# Real ATK first: gen-stubs.py must see it so no ATK symbol gets a stand-in.
"$SFDK" -c target="$TARGET" build-shell bash -c "
set -e
cmake -S '$OUT/src/atk' -B '$OUT/atk-build' -G Ninja -DCMAKE_BUILD_TYPE=Release -DATSPI_SRC='$ATSPI_SRC'
ninja -C '$OUT/atk-build' -j\${NPROC:-10}
strip --strip-unneeded -o '$OUT/reallibs/libatk-1.0.so.0' '$OUT/atk-build/libatk-1.0.so.0'
" > "$OUT/atk-build.log" 2>&1 || { tail -40 "$OUT/atk-build.log"; exit 1; }
# Electron's own libffmpeg.so ships with it, so it counts as present.
cp "$OUT/electron/libffmpeg.so" "$OUT/reallibs/"
python3 -I "$R/native/stubs/gen-stubs.py" "$OUT/electron/electron" "$XB/sfos-sysroot" "$OUT/stubs-src" "$OUT/reallibs"

"$SFDK" -c target="$TARGET" build-shell bash -c "
set -e
cmake -S '$OUT/src' -B '$OUT/build' -G Ninja -DCMAKE_BUILD_TYPE=Release -DSTUBS_DIR='$OUT/stubs-src'
ninja -C '$OUT/build' -j\${NPROC:-10}
strip --strip-unneeded '$OUT/build/sfoshelper' '$OUT/build/libeglshim.so' '$OUT/build/libpixbufstub.so' '$OUT/build/libcrashtrace.so' '$OUT/build/libgtkhide.so' '$OUT/build/libswapahead.so' '$OUT/build/libmyonicover.so' '$OUT/build/libtouchtime.so' '$OUT/build/libmyonicam.so' '$OUT/build/libmyonicam-gecko.so' '$OUT/build/myoni-camtest'
" > "$OUT/build.log" 2>&1 || { tail -40 "$OUT/build.log"; exit 1; }

B="$OUT/bundle/myoni"
mkdir -p "$B/locales"
# Everything from the release but the setuid sandbox helper (Chromium uses
# user namespaces here), Electron's default app and unneeded locales.
(cd "$OUT/electron" && cp -a $(ls | grep -vx 'chrome-sandbox\|locales\|electron') "$B/")
cp "$OUT/electron/electron" "$B/myoni"
python3 -I "$R/tools/fuses.py" "$B/myoni" --set   # Electron's fuses (M3): no Node mode, NODE_OPTIONS, --inspect, file:// extras
cp "$OUT/electron/locales/en-US.pak" "$OUT/electron/locales/fi.pak" "$B/locales/"
rm -f "$B/resources/default_app.asar"
while read -r so; do
  [ -n "$so" ] || continue
  t=$(printf '%s' "$so" | tr -c 'A-Za-z0-9_\n' '_')
  cp "$OUT/build/stubs/$t/libstub_$t.so" "$B/$so"
done < "$OUT/stubs-src/stubs.list"
cp "$OUT/build/libpixbufstub.so" "$B/libgdk_pixbuf-2.0.so.0"
cp "$OUT/reallibs/libatk-1.0.so.0" "$B/"
cp "$OUT/build/libeglshim.so" "$B/libEGL.so.1"
install -m 755 "$OUT/build/sfoshelper" "$B/sfoshelper"
cp "$OUT/build/libcrashtrace.so" "$OUT/build/libgtkhide.so" "$OUT/build/libswapahead.so" "$OUT/build/libmyonicover.so" "$OUT/build/libtouchtime.so" "$B/"   # preloaded by myoni.sh
cp "$OUT/build/libmyonicam.so" "$OUT/build/libmyonicam-gecko.so" "$B/"   # the cameras (libmyonicam.so preloaded)
install -m 755 "$OUT/build/myoni-camtest" "$B/myoni-camtest"
# The app. Preloads are generated (shared code inlined); the .src.js stays out.
A="$B/resources/app"
mkdir -p "$A"
cp -a "$R/app/package.json" "$R/app/main" "$R/app/ui" "$R/app/shared" "$R/app/vendor" "$A/"
mkdir -p "$A/preload"
python3 -I "$R/tools/gen-preload.py" "$R/app/preload/page.src.js" "$A/preload/page.js"
# the others as they are (bar, reader view); page.js is the generated one
for f in "$R"/app/preload/*.js; do
  case "$f" in *.src.js|*/page.js) ;; *) cp "$f" "$A/preload/" ;; esac
done
# every preload the main process names must be in the bundle (M2's reader
# view shipped without its preload: an empty grey view on the phone)
for f in $(grep -ho "'preload', '[a-z.-]*'" "$R"/app/main/*.js | sed "s/.*, '//; s/'\$//" | sort -u); do
  [ -f "$A/preload/$f" ] || { echo "build: preload/$f missing from the bundle" >&2; exit 1; }
done
# Packages (pure JS: Ghostery's ad blocker), exactly as package-lock.json
# says; npm's peer install of a second Electron is left out.
(cd "$R/app" && npm ci --omit=dev --ignore-scripts --legacy-peer-deps --no-audit --no-fund >/dev/null)
cp -a "$R/app/node_modules" "$A/"
# The ad blocker's filter engines (one per kind of list), compiled here from
# today's lists so the phone only loads them (app/main/privacy.js). Kept in
# app/ too for PC tests.
node "$R/app/main/adblock-worker.js" "$R/app/adblock"
cp -r "$R/app/adblock" "$A/"
# which build this is, in the log's first lines (main/index.js)
echo "$(date -u +%Y%m%d-%H%M) $(git -C "$R" rev-parse --short HEAD 2>/dev/null || echo nogit)$(git -C "$R" diff --quiet HEAD 2>/dev/null || echo +changes)" > "$A/build-id"
install -m 755 "$R/tools/myoni.sh" "$B/myoni.sh"
install -m 755 "$R/tools/myoni-app.sh" "$B/myoni-app.sh"
mkdir -p "$B/icons" && cp -r "$R/icons/." "$B/icons/"   # harbour-myoni (App Grid, notifications)
chmod 755 "$B"/*.so* "$B/myoni"

tar -C "$OUT/bundle" -czf "$OUT/myoni-bundle.tar.gz" myoni
(cd "$OUT/bundle" && { ls myoni/myoni.sh myoni/myoni-app.sh myoni/sfoshelper; find myoni/icons myoni/resources/app -type f
   sed 's|^|myoni/|' "$OUT/stubs-src/stubs.list" | grep .
   echo myoni/libgdk_pixbuf-2.0.so.0; echo myoni/libatk-1.0.so.0; echo myoni/libEGL.so.1
   echo myoni/libcrashtrace.so; echo myoni/libgtkhide.so; echo myoni/libswapahead.so; echo myoni/libmyonicover.so; echo myoni/libtouchtime.so
   echo myoni/libmyonicam.so; echo myoni/libmyonicam-gecko.so; echo myoni/myoni-camtest; } \
   | tar -czf "$OUT/myoni-update.tar.gz" -T -)
du -sh "$B"; ls -l "$OUT/myoni-bundle.tar.gz" "$OUT/myoni-update.tar.gz"
sha256sum "$OUT/myoni-bundle.tar.gz" "$OUT/myoni-update.tar.gz" "$B/myoni"
