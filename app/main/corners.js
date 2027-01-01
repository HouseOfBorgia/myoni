// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// corners.js -- the window's corners, lightly rounded: the phone's screen is
// round-cornered and lipstick puts the window off its corners between two
// black edges, where square ones look cut off. Four small pictures, black
// outside the arc, over the views: the page's own drawing isn't clipped
// (that would cost a pass over the whole window each frame). With the
// keyboard up the window ends above it, off the screen's corners: no low ones.
'use strict';

const { ImageView, nativeImage } = require('electron');

// A corner r px a side: black, how much of each pixel is outside the circle
// (4 x 4 points of it); right, low: which corner.
function corner(r, right, low) {
  const b = Buffer.alloc(r * r * 4);
  for (let y = 0; y < r; y++)
    for (let x = 0; x < r; x++) {
      let out = 0;
      for (let k = 0; k < 16; k++) {
        const dx = r - (x + ((k & 3) + 0.5) / 4), dy = r - (y + ((k >> 2) + 0.5) / 4);
        if (dx * dx + dy * dy > r * r)
          out++;
      }
      b[((low ? r - 1 - y : y) * r + (right ? r - 1 - x : x)) * 4 + 3] = Math.round((out * 255) / 16);
    }
  return nativeImage.createFromBitmap(b, { width: r, height: r });
}

class Corners {
  constructor(win) {
    this.win = win;
    this.r = 0;
    this.views = [];
    this.tall = new Map();   // window width -> its height without the keyboard, the most seen
  }

  // the window's size, the radius in px (0: none now)
  place(W, H, r) {
    if (r && r !== this.r) {
      if (!this.views.length)
        this.views = [0, 1, 2, 3].map(() => {
          const v = new ImageView();
          // A blur of nothing, for what comes with it: a layer of its own.
          // Without one a view is painted in the window's, under every page
          // (0.5.2's first build: no corners to be seen on the phone).
          v.setBackgroundBlur(0);
          return v;
        });
      this.views.forEach((v, i) => v.setImage(corner(r, !!(i & 1), i > 1)));
      this.r = r;
    }
    const tall = Math.max(H, this.tall.get(W) || 0);
    this.tall.set(W, tall);
    const low = H >= tall * 0.85;
    this.views.forEach((v, i) => {
      v.setVisible(r > 0 && (i < 2 || low));
      if (r)
        v.setBounds({ x: i & 1 ? W - r : 0, y: i > 1 ? H - r : 0, width: r, height: r });
    });
    // over the views added since
    const top = this.win.contentView.children;
    if (this.views.some((v, i) => top[top.length - 4 + i] !== v))
      for (const v of this.views)
        this.win.contentView.addChildView(v);
  }
}

module.exports = { Corners };
