#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
"""Symbolise "[crash] #NN lib+0xOFF" lines with a breakpad .sym file.

Usage: bpsym.py <module.sym> <module name> < crash-lines
Prints each frame of that module with its function and source line. Return
addresses (all but the pc frame) are looked up one instruction earlier, at
the call. One pass over the (large) .sym file. Run with python3 -I.
"""
import re
import sys


def main():
    sym, module = sys.argv[1], sys.argv[2]
    frames = []
    for line in sys.stdin:
        m = re.search(r"\[crash\] #(\d+) (\S+)\+0x([0-9a-f]+)(.*)", line)
        if m:
            frames.append((int(m.group(1)), m.group(2), int(m.group(3), 16),
                           m.group(4).strip()))
    want = {}
    for n, lib, off, note in frames:
        if lib == module:
            want[n] = off if "(pc)" in note else off - 4
    files, found = {}, {}
    func = None
    with open(sym, encoding="utf-8", errors="replace") as f:
        for line in f:
            c = line[0]
            if c == "F" and line.startswith("FILE "):
                _, num, name = line.rstrip("\n").split(" ", 2)
                files[num] = name
            elif c == "F" and line.startswith("FUNC "):
                p = line.rstrip("\n").split(" ")
                if p[1] == "m":
                    p = p[1:]
                a, s = int(p[1], 16), int(p[2], 16)
                hits = [n for n, o in want.items() if a <= o < a + s]
                func = (hits, " ".join(p[4:])) if hits else None
                for n in hits:
                    found[n] = [" ".join(p[4:]), ""]
            elif func and c in "0123456789abcdef":
                p = line.split(" ")
                if len(p) == 4:
                    a, s = int(p[0], 16), int(p[1], 16)
                    for n in func[0]:
                        if a <= want[n] < a + s:
                            found[n][1] = "%s:%s" % (files.get(p[3].strip(), "?"), p[2])
    for n, lib, off, note in frames:
        if n in found:
            name, where = found[n]
            print("#%02d %s+0x%x %s  %s" % (n, lib, off, name[:160], where))
        else:
            print("#%02d %s+0x%x %s" % (n, lib, off, note))


if __name__ == "__main__":
    main()
