#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# Build Myoni and the Sailfish Electron runtime for the Jolla Phone 2026.
#   tools/build.sh [electron-linux-arm64.zip] [at-spi2-core-source]
# The runtime (runtime/): Electron's prebuilt release (checked against its
# SHASUMS256.txt when downloaded) with its fuses set, our stand-in libraries,
# the real ATK, the EGL adapter, sfoshelper and the preloads (built in the
# Sailfish SDK aarch64 target), sfe-run.sh, and as its own app the loader
# (runtime/loader, with runtime/js beside it as electron-sailfish), which
# starts the app sfe-run.sh is given. Myoni's own folder: app/ (the browser),
# myoni-app.sh, icons/. Writes only to xbuild-work/myoni/. Output there:
#   sailfish-electron<major>-<electron version>-<release>.aarch64.rpm
#       (packaging/sailfish-electron.spec: the runtime in
#       /usr/lib64/sailfish-electron<major>)
#   harbour-myoni-<version>-<release>.aarch64.rpm (packaging/harbour-
#       myoni.spec: Myoni in /usr/share/harbour-myoni; needs the runtime of
#       this build or newer, so installing it pulls the runtime in from the
#       same repository, as Atlantic's engine packages are)
#   myoni-bundle.tar.gz (the runtime and Myoni in one folder, unpack in ~ on
#       the phone: ~/myoni, for tools/myoni.sh), myoni-update.tar.gz (that
#       bundle but Electron's own files)
# Myoni's version from app/package.json; the release 0.<UTC time> unless
# MYONI_RELEASE says (the runtime's then <that>.<Myoni's version>, a local
# build's 1.<Myoni's version>~<UTC time>), so each
# local build installs over the last and a published release, 1 and up, over
# them all.
# Settings (environment), with the defaults for a checkout beside the work
# folders (<dir>/myoni, <dir>/xbuild-work, <dir>/scratch):
#   MYONI_WORK        the work folder: output in myoni/
#   MYONI_SYSROOT     the SDK target's root, for the stand-ins (default
#                     <work>/sfos-sysroot)
#   MYONI_DOWNLOADS   where tools/fetch.sh put Electron's zip and at-spi2-core
#   ELECTRON_VERSION  default tools/deps.json's
#   MYONI_SDK_EXEC    how to run a command in the SDK's aarch64 target, as
#                     words before "bash -c <script>" (CI: docker exec into
#                     the Platform SDK container, sb2 -t <target> -m
#                     sdk-build); default the Sailfish SDK's sfdk build-shell:
#   SFDK              the Sailfish SDK's sfdk; SFDK_WORKSPACE, a folder it shares
#   SFOS_TARGET       SailfishOS-5.1.0.11-aarch64.default
set -euo pipefail
R="$(cd "$(dirname "$0")/.." && pwd)"
XB="${MYONI_WORK:-$(cd "$R/.." && pwd)/xbuild-work}"
DL="${MYONI_DOWNLOADS:-$(cd "$R/.." && pwd)/scratch}"
SYSROOT="${MYONI_SYSROOT:-$XB/sfos-sysroot}"
EV="${ELECTRON_VERSION:-$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["electron"]["version"])' "$R/tools/deps.json")}"
EZIP="${1:-$DL/dl-electron-$EV/electron-v$EV-linux-arm64.zip}"
ATSPI_SRC="${2:-$(ls -d "$DL"/dl-at-spi2-core-*/x/at-spi2-core-* | sort -V | tail -1)}"
SFDK="${SFDK:-$HOME/.local/bin/sfdk}"
SFDK_WORKSPACE="${SFDK_WORKSPACE:-$(cd "$R/../.." && pwd)}"
OUT="$XB/myoni"
TARGET="${SFOS_TARGET:-SailfishOS-5.1.0.11-aarch64.default}"
# sdk <script>: the script run by bash in the SDK's aarch64 target
sdk() {
  if [ -n "${MYONI_SDK_EXEC:-}" ]; then
    # shellcheck disable=SC2086  # words on purpose
    $MYONI_SDK_EXEC bash -c "$1"
  else
    (cd "$SFDK_WORKSPACE" && "$SFDK" -c target="$TARGET" build-shell bash -c "$1")
  fi
}

rm -rf "$OUT" && mkdir -p "$OUT/electron" "$OUT/reallibs"
unzip -q "$EZIP" -d "$OUT/electron"
cp -a "$R/runtime/native" "$OUT/src"
# Real ATK first: gen-stubs.py must see it so no ATK symbol gets a stand-in.
sdk "
set -e
cmake -S '$OUT/src/atk' -B '$OUT/atk-build' -G Ninja -DCMAKE_BUILD_TYPE=Release -DATSPI_SRC='$ATSPI_SRC'
ninja -C '$OUT/atk-build' -j${NPROC:-10}
strip --strip-unneeded -o '$OUT/reallibs/libatk-1.0.so.0' '$OUT/atk-build/libatk-1.0.so.0'
" > "$OUT/atk-build.log" 2>&1 || { tail -40 "$OUT/atk-build.log"; exit 1; }
# Electron's own libffmpeg.so ships with it, so it counts as present.
cp "$OUT/electron/libffmpeg.so" "$OUT/reallibs/"
python3 -I "$R/runtime/native/stubs/gen-stubs.py" "$OUT/electron/electron" "$SYSROOT" "$OUT/stubs-src" "$OUT/reallibs"

sdk "
set -e
cmake -S '$OUT/src' -B '$OUT/build' -G Ninja -DCMAKE_BUILD_TYPE=Release -DSTUBS_DIR='$OUT/stubs-src' -DSFE_APP_ID=harbour-myoni -DSFE_START_SCRIPT=/usr/share/harbour-myoni/myoni-app.sh
ninja -C '$OUT/build' -j${NPROC:-10}
strip --strip-unneeded '$OUT/build/sfoshelper' '$OUT/build/libeglshim.so' '$OUT/build/libpixbufstub.so' '$OUT/build/libcrashtrace.so' '$OUT/build/libgtkhide.so' '$OUT/build/libswapahead.so' '$OUT/build/libsfecover.so' '$OUT/build/libtouchtime.so' '$OUT/build/libsfecam.so' '$OUT/build/libsfecam-gecko.so' '$OUT/build/sfe-camtest' '$OUT/build/harbour-myoni'
" > "$OUT/build.log" 2>&1 || { tail -40 "$OUT/build.log"; exit 1; }

MAJOR="${EV%%.*}"
RTNAME="sailfish-electron$MAJOR"
# ---- the runtime: Electron and our platform parts, any app's
RT="$OUT/runtime/$RTNAME"
mkdir -p "$RT/locales"
# Everything from the release but the setuid sandbox helper (Chromium uses
# user namespaces here) and Electron's default app.
(cd "$OUT/electron" && cp -a $(ls | grep -vx 'chrome-sandbox\|locales') "$RT/")
python3 -I "$R/runtime/tools/fuses.py" "$RT/electron" --set   # Electron's fuses (M3): no Node mode, NODE_OPTIONS, --inspect, file:// extras
# All of Chromium's locales (2.3 MB packed): pages' dates and numbers (Intl)
# follow the phone's language; with en-US alone an en-GB phone showed en-US
# formats beside en-GB languages, a mismatch fingerprinting scripts notice
cp "$OUT/electron/locales/"*.pak "$RT/locales/"
rm -f "$RT/resources/default_app.asar"
while read -r so; do
  [ -n "$so" ] || continue
  t=$(printf '%s' "$so" | tr -c 'A-Za-z0-9_\n' '_')
  cp "$OUT/build/stubs/$t/libstub_$t.so" "$RT/$so"
done < "$OUT/stubs-src/stubs.list"
cp "$OUT/build/libpixbufstub.so" "$RT/libgdk_pixbuf-2.0.so.0"
cp "$OUT/reallibs/libatk-1.0.so.0" "$RT/"
cp "$OUT/build/libeglshim.so" "$RT/libEGL.so.1"
install -m 755 "$OUT/build/sfoshelper" "$RT/sfoshelper"
cp "$OUT/build/libcrashtrace.so" "$OUT/build/libgtkhide.so" "$OUT/build/libswapahead.so" "$OUT/build/libsfecover.so" "$OUT/build/libtouchtime.so" "$RT/"   # preloaded by sfe-run.sh, myoni.sh
cp "$OUT/build/libsfecam.so" "$OUT/build/libsfecam-gecko.so" "$RT/"   # the cameras (libsfecam.so preloaded)
install -m 755 "$OUT/build/sfe-camtest" "$RT/sfe-camtest"
install -m 755 "$R/runtime/sfe-run.sh" "$RT/sfe-run.sh"   # the runtime's start, run by an app's start script
# its own app: the loader, and the runtime's JS for the apps (electron-sailfish)
mkdir -p "$RT/resources/app/node_modules"
cp "$R/runtime/loader/package.json" "$R/runtime/loader/main.js" "$RT/resources/app/"
cp -a "$R/runtime/js" "$RT/resources/app/node_modules/electron-sailfish"
chmod 755 "$RT"/*.so* "$RT/electron"

# ---- Myoni: app/, its start script, its icons
AP="$OUT/app/harbour-myoni"
A="$AP/app"
mkdir -p "$A"
# (-L: app/shared/kbdfield.js is a link to the runtime's, runtime/js)
cp -aL "$R/app/package.json" "$R/app/main" "$R/app/ui" "$R/app/shared" "$R/app/vendor" "$A/"
mkdir -p "$A/preload"
for f in "$R"/app/preload/*.src.js; do   # page.js, written.js, pdf.js, bar.js
  python3 -I "$R/tools/gen-preload.py" "$f" "$A/preload/$(basename "$f" .src.js).js"
done
# the others as they are (reader view, service worker); the generated ones not again
for f in "$R"/app/preload/*.js; do
  case "$f" in *.src.js) continue ;; esac
  [ -f "${f%.js}.src.js" ] || cp "$f" "$A/preload/"
done
# every preload the main process names must be in the bundle (M2's reader
# view shipped without its preload: an empty grey view on the phone)
for f in $(grep -ho "'preload', '[a-z.-]*'" "$R"/app/main/*.js | sed "s/.*, '//; s/'\$//" | sort -u); do
  [ -f "$A/preload/$f" ] || { echo "build: preload/$f missing from the bundle" >&2; exit 1; }
done
# Packages (pure JS: Ghostery's ad blocker), exactly as package-lock.json
# says; npm's peer install of a second Electron is left out. electron-
# sailfish is the runtime's (its loader hands the runtime's copy to the app).
(cd "$R/app" && npm ci --omit=dev --ignore-scripts --legacy-peer-deps --no-audit --no-fund >/dev/null)
cp -a "$R/app/node_modules" "$A/"
rm -f "$A/node_modules/electron-sailfish"   # (npm links it: a symlink)
# The ad blocker's filter engines (one per list), compiled here from
# today's lists so the phone only loads them (app/main/privacy.js). Kept in
# app/ too for PC tests.
node "$R/app/main/adblock-worker.js" "$R/app/adblock"
cp -r "$R/app/adblock" "$A/"
# which build this is, in the log's first lines (main/index.js)
echo "$(date -u +%Y%m%d-%H%M) $(git -C "$R" rev-parse --short HEAD 2>/dev/null || echo nogit)$(git -C "$R" diff --quiet HEAD 2>/dev/null || echo +changes)" > "$A/build-id"
# the start script, with the installed runtime's folder
sed "s|@SFE_RUNTIME@|/usr/lib64/$RTNAME|" "$R/tools/myoni-app.sh" > "$AP/myoni-app.sh"
chmod 755 "$AP/myoni-app.sh"
grep -q '@SFE_RUNTIME@' "$AP/myoni-app.sh" && { echo "build: myoni-app.sh without its runtime" >&2; exit 1; }
mkdir -p "$AP/icons" && cp -r "$R/icons/." "$AP/icons/"   # harbour-myoni (App Grid, notifications)

# ---- the ~/myoni test bundle: the runtime and Myoni in one folder, and
# tools/myoni.sh (the phone's measuring runs)
B="$OUT/bundle/myoni"
mkdir -p "$B"
cp -a "$RT/." "$B/"
cp -a "$AP/." "$B/"
install -m 755 "$R/tools/myoni.sh" "$B/myoni.sh"

tar -C "$OUT/bundle" -czf "$OUT/myoni-bundle.tar.gz" myoni
(cd "$OUT/bundle" && { ls myoni/myoni.sh myoni/myoni-app.sh myoni/sfe-run.sh myoni/sfoshelper; find myoni/icons myoni/app myoni/resources/app -type f
   sed 's|^|myoni/|' "$OUT/stubs-src/stubs.list" | grep .
   echo myoni/libgdk_pixbuf-2.0.so.0; echo myoni/libatk-1.0.so.0; echo myoni/libEGL.so.1
   echo myoni/libcrashtrace.so; echo myoni/libgtkhide.so; echo myoni/libswapahead.so; echo myoni/libsfecover.so; echo myoni/libtouchtime.so
   echo myoni/libsfecam.so; echo myoni/libsfecam-gecko.so; echo myoni/sfe-camtest; } \
   | tar -czf "$OUT/myoni-update.tar.gz" -T -)

# The RPMs, in the SDK's target (its rpm is the phone's). The runtime's own
# libraries go in as a list, so rpm asks nothing of the system for them.
V=$(python3 -I -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"])' "$R/app/package.json")
REL="${MYONI_RELEASE:-0.$(date -u +%Y%m%d%H%M)}"
# The runtime's release: a published one (MYONI_RELEASE) with Myoni's version
# after it (1.0.4.0, then 1.0.4.1: its files change between Myoni's releases,
# so the same name could not update). A local build's is 1.<Myoni's version>~
# <time>: over the last published one and under this version's own. (0.<time>
# was older than the published 1.0.4.1 on the phone: the install was refused,
# or Myoni went in with the old runtime, which its Requires allowed.)
if [ -n "${MYONI_RELEASE:-}" ]; then RTREL="$REL.$V"; else RTREL="1.$V~${REL#0.}"; fi
BUNDLED=$(cd "$RT" && ls | grep -E '^lib[A-Za-z0-9_.+-]*[.]so([.][0-9]+)*$' | paste -sd'|')
rm -rf "$OUT/rpmbuild"
sdk "
set -e
rpmbuild -bb --define '_topdir $OUT/rpmbuild' --define 'sfe_runtime $RT' --define 'sfe_packaging $R/packaging' \
  --define 'sfe_major $MAJOR' --define 'sfe_version $EV' --define 'sfe_release $RTREL' --define 'sfe_bundled $BUNDLED' \
  '$R/packaging/sailfish-electron.spec'
rpmbuild -bb --define '_topdir $OUT/rpmbuild' --define 'myoni_bundle $AP' --define 'myoni_packaging $R/packaging' \
  --define 'myoni_version $V' --define 'myoni_release $REL' \
  --define 'sfe_major $MAJOR' --define 'sfe_version $EV' --define 'sfe_release $RTREL' \
  --define 'myoni_launcher $OUT/build/harbour-myoni' '$R/packaging/harbour-myoni.spec'
" > "$OUT/rpm.log" 2>&1 || { tail -40 "$OUT/rpm.log"; exit 1; }
RTRPM="$OUT/rpmbuild/RPMS/aarch64/$RTNAME-$EV-$RTREL.aarch64.rpm"
RPM="$OUT/rpmbuild/RPMS/aarch64/harbour-myoni-$V-$REL.aarch64.rpm"
cp "$RTRPM" "$RPM" "$OUT/"

du -sh "$RT" "$AP" "$B"; ls -l "$OUT/myoni-bundle.tar.gz" "$OUT/myoni-update.tar.gz" "$OUT/$(basename "$RTRPM")" "$OUT/$(basename "$RPM")"
sha256sum "$OUT/myoni-bundle.tar.gz" "$OUT/myoni-update.tar.gz" "$OUT/$(basename "$RTRPM")" "$OUT/$(basename "$RPM")" "$RT/electron"
