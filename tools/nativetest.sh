#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# The runtime's native code on the PC, in a throwaway container: GCC's
# analyzer (runtime/native/test/analyze.sh), then the parts under ASan and
# UBSan with broken input (run.sh). The image is built once (network), the
# tests run with none. Run before releases; about 3 minutes.
set -e
R="$(cd "$(dirname "$0")/.." && pwd)"
if ! docker image inspect sfe-santest >/dev/null 2>&1; then
  docker build -t sfe-santest - <<'IMG'
FROM ubuntu:24.04
RUN apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q --no-install-recommends gcc g++ cmake ninja-build pkg-config qtbase5-dev qtpositioning5-dev libwayland-dev libegl-dev libgles-dev libdrm-dev dbus python3 ca-certificates
IMG
fi
run() { docker run --rm --network none -v "$R/runtime:/r:ro" sfe-santest bash "/r/native/test/$1"; }
run analyze.sh
run run.sh
# The EGL adapter has arm64 assembly: its own test runs in the Sailfish SDK
# (runtime/native/eglshim/test/run.sh).
