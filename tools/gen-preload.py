#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
"""Build a preload from its .src.js by inlining "// @include <path>" lines.

Usage: gen-preload.py <in.src.js> <out.js>

Sandboxed preloads can't require files of their own, so shared code
(app/shared/*.js; kbdfield.js there is the runtime's, runtime/js) is
pasted in at build time. Include paths are relative to
the source file; includes don't nest.
"""
import os
import re
import sys


def main():
    src, out = sys.argv[1], sys.argv[2]
    base = os.path.dirname(os.path.abspath(src))
    lines = []
    with open(src, encoding="utf-8") as f:
        for line in f:
            m = re.match(r"^\s*//\s*@include\s+(\S+)\s*$", line)
            if not m:
                lines.append(line)
                continue
            path = os.path.normpath(os.path.join(base, m.group(1)))
            with open(path, encoding="utf-8") as inc:
                lines.append(f"// ---- {m.group(1)}\n")
                lines.append(inc.read())
                lines.append(f"// ---- end of {m.group(1)}\n")
    with open(out, "w", encoding="utf-8") as f:
        f.writelines(lines)


if __name__ == "__main__":
    main()
