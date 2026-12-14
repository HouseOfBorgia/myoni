#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# fetch.sh -- download what tools/build.sh (arm64) and the PC checks (x64)
# take from outside, as tools/deps.json pins it, each file checked against
# its sha256 there before it is used. Into MYONI_DOWNLOADS (default: the
# scratch folder beside the checkout), laid out as build.sh expects:
#   dl-electron-<v>/electron-v<v>-linux-arm64.zip
#   dl-electron-<v>/host-x64/electron            (unpacked, for m1test.mjs)
#   dl-at-spi2-core-<v>/x/at-spi2-core-<v>/      (unpacked)
#   tools/fetch.sh [arm64|x64|all]               (default all)
# A file already there with the right hash is kept.
set -euo pipefail
R="$(cd "$(dirname "$0")/.." && pwd)"
DL="${MYONI_DOWNLOADS:-$(cd "$R/.." && pwd)/scratch}"
WHAT="${1:-all}"
dep() { python3 -I -c 'import json, sys
d = json.load(open(sys.argv[1]))
for k in sys.argv[2].split("."):
    d = d[k]
print(d)' "$R/tools/deps.json" "$1"; }

# get <url> <file> <sha256>: download unless there with that hash; check it
get() {
  local url="$1" f="$2" want="$3"
  if [ -f "$f" ] && [ "$(sha256sum "$f" | cut -d' ' -f1)" = "$want" ]; then
    echo "fetch: $(basename "$f") already here"
    return 0
  fi
  mkdir -p "$(dirname "$f")"
  echo "fetch: $url"
  curl -fsSL --retry 3 --proto '=https' -o "$f.part" "$url"
  local got
  got=$(sha256sum "$f.part" | cut -d' ' -f1)
  if [ "$got" != "$want" ]; then
    echo "fetch: $(basename "$f"): sha256 $got, tools/deps.json says $want" >&2
    rm -f "$f.part"
    exit 1
  fi
  mv -f "$f.part" "$f"
}

EV=$(dep electron.version)
electron() {
  local p="$1" url
  url=$(dep electron.url)
  url=${url//\{version\}/$EV}
  url=${url//\{platform\}/$p}
  get "$url" "$DL/dl-electron-$EV/electron-v$EV-$p.zip" "$(dep "electron.sha256.$p")"
}

if [ "$WHAT" = all ] || [ "$WHAT" = arm64 ]; then
  electron linux-arm64
  AV=$(dep at-spi2-core.version)
  A="$DL/dl-at-spi2-core-$AV"
  get "$(dep at-spi2-core.url)" "$A/at-spi2-core-$AV.tar.xz" "$(dep at-spi2-core.sha256)"
  if [ ! -f "$A/x/at-spi2-core-$AV/meson.build" ]; then
    mkdir -p "$A/x"
    tar -xJf "$A/at-spi2-core-$AV.tar.xz" -C "$A/x"
  fi
fi
if [ "$WHAT" = all ] || [ "$WHAT" = x64 ]; then
  electron linux-x64
  H="$DL/dl-electron-$EV/host-x64"
  if [ ! -x "$H/electron" ]; then
    mkdir -p "$H"
    unzip -q -o "$DL/dl-electron-$EV/electron-v$EV-linux-x64.zip" -d "$H"
  fi
  echo "fetch: x64 Electron for the PC checks: $H/electron"
fi
