#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
"""Merge hosttest.mjs screenshots: the bar view drawn over the page, as the
window shows them. Writes <step>.png next to <step>.page.png/.bar.png and a
contact sheet all.png.

Usage: composite.py <out dir>
Development only.
"""
import glob
import json
import os
import sys

from PIL import Image


def main():
    out = sys.argv[1]
    frames = []
    for meta in sorted(glob.glob(os.path.join(out, "*.json"))):
        base = meta[:-5]
        m = json.load(open(meta))
        W, H = m["W"], m["H"]
        canvas = Image.new("RGBA", (W, H), (0, 0, 0, 255))
        pg = Image.open(base + ".page.png").convert("RGBA")
        canvas.paste(pg, (0, 0))
        bar = Image.open(base + ".bar.png").convert("RGBA")
        canvas.alpha_composite(bar, (0, H - bar.height))
        canvas.save(base + ".png")
        frames.append(canvas)
    if frames:
        w, h = frames[0].size
        sheet = Image.new("RGBA", (w * len(frames) + 10 * (len(frames) - 1), h), (60, 60, 60, 255))
        for i, f in enumerate(frames):
            sheet.paste(f, (i * (w + 10), 0))
        sheet.save(os.path.join(out, "all.png"))


if __name__ == "__main__":
    main()
