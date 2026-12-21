#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
"""fuses.py -- Electron's fuses (build-time switches in the binary) for the
Sailfish Electron runtime (Myoni's choice, for every app on it).

    python3 -I tools/fuses.py <electron binary>          show them
    python3 -I tools/fuses.py <electron binary> --set    set them as below

The fuse wire: a sentinel, a version byte (1), a count, then one byte per
fuse ('0' off, '1' on, 'r' removed), in Electron's order (build/fuses/
fuses.json5; @electron/fuses FuseV1Options). Myoni's choice (M3, PLAN.md):

  off  run as Node (ELECTRON_RUN_AS_NODE): Myoni never runs Electron as
       Node; anyone who could start it could run any script with its rights
  off  NODE_OPTIONS: no code or flags slipped into the main process by an
       environment variable
  off  --inspect arguments: no debugger on the main process from the command
       line (Chromium's --remote-debugging-port is another switch; the PC
       tests use it)
  off  extra rights for file:// pages: Myoni's own pages (the bar) load files
       beside them only as Chrome's file:// pages may
  kept cookie encryption off: on Sailfish OSCrypt finds no keyring and would
       use Chromium's fixed "peanuts" key (nothing gained, cookies of today
       unreadable after); Sailfish Secrets later
  kept app archive (asar) integrity and asar-only loading off: not on Linux
       (integrity), and the app sits in root-owned /usr/share once packaged
  kept browser-process V8 snapshot off, WebAssembly trap handlers on
"""
import sys

SENTINEL = b'dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX'
NAMES = ['run as Node', 'cookie encryption', 'NODE_OPTIONS', '--inspect arguments',
         'asar integrity', 'only load app from asar', 'browser V8 snapshot',
         'extra file:// rights', 'WebAssembly trap handlers']
MYONI = {0: '0', 2: '0', 3: '0', 7: '0'}


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    path = sys.argv[1]
    data = bytearray(open(path, 'rb').read())
    i = data.find(SENTINEL)
    if i < 0 or data.find(SENTINEL, i + 1) >= 0:
        sys.exit(f'{path}: no single fuse wire')
    j = i + len(SENTINEL)
    if data[j] != 1:
        sys.exit(f'{path}: fuse wire version {data[j]}, not 1')
    n = data[j + 1]
    at = j + 2
    if n != len(NAMES):
        sys.exit(f'{path}: {n} fuses, expected {len(NAMES)} (a new Electron: check its fuses.json5)')
    if '--set' in sys.argv[2:]:
        for k, v in MYONI.items():
            if chr(data[at + k]) == 'r':
                sys.exit(f'{path}: fuse {NAMES[k]} removed')
            data[at + k] = ord(v)
        with open(path, 'r+b') as f:
            f.seek(at)
            f.write(bytes(data[at:at + n]))
    for k in range(n):
        print(f'{NAMES[k]}: {"on" if data[at + k] == ord("1") else "off" if data[at + k] == ord("0") else "removed"}')


if __name__ == '__main__':
    main()
