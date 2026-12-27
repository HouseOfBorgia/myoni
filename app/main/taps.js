// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// taps.js -- the user's taps and keys in a view, told from the browser side
// (Electron's input-event), where a page can't make one up.
//   watchTaps(wc, { tap, touch })
//     tap()    a finished tap, a click or a key: what opening a tab, another
//              app or the share sheet needs. Not a scroll: a finger that
//              moves the page asks for nothing (audit, 2026-12-26).
//     touch()  any of those and any finger put down
'use strict';

const KEYS = /^(mouseDown|mouseUp|gestureTap|keyDown|rawKeyDown|char)$/;

function watchTaps(wc, { tap, touch }) {
  let scrolled = false;
  wc.on('input-event', (e, i) => {
    const type = i && i.type;
    if (type === 'touchStart') {
      scrolled = false;
      if (touch)
        touch();
    } else if (type === 'gestureScrollBegin' || type === 'touchScrollStarted') {
      scrolled = true;
    } else if (KEYS.test(type) || (type === 'touchEnd' && !scrolled)) {
      // (touchEnd: a page that handles touches itself gets no gestureTap)
      tap();
      if (touch)
        touch();
    }
  });
}

module.exports = { watchTaps };
