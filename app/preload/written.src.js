// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// written.js -- Myoni's text selection and caret (shared/select.js) for a
// frame its page writes itself: an iframe with no address (about:blank)
// filled by document.open()/write() (w3schools' Try it result, editors'
// previews). Electron runs no preload there (ShouldNotifyClient: no Node
// environment for about:blank subframes), so Chromium's own tiny handles
// showed and a caret drag had no zoom (operator 2026-12-21). The parent
// frame's preload (page.js, "frames the page writes") runs this in the
// frame's isolated world (999, the preload's: the page can't see it), and
// passes its messages on: window.parent.__myoniKit, the parent's
// ipcRenderer for a few channels. Built from written.src.js by
// tools/gen-preload.py; main sends its text (page:written).
(() => {
'use strict';

if (window.__myoniPre || window.__myoniSel)
  return;
let kit = null;
try {
  kit = window.parent && window.parent !== window && window.parent.__myoniKit;
} catch (e) { /* another site's frame */ }
if (!kit)
  return;
window.__myoniSel = true;
window.__myoniKit = kit;   // for frames written inside this one

const isTop = false;
const ipcRenderer = {
  send: (ch, ...a) => kit.send(ch, ...a),
  sendSync: (ch, ...a) => kit.sendSync(ch, ...a),
  invoke: (ch, ...a) => kit.invoke(ch, ...a),
  on: (ch, fn) => kit.on(ch, fn),
};
let pcfg = { stats: false };
// the caret moved by the handles here: the parent's keyboard bridge (its kit)
const selCaretMoved = () => { if (typeof kit.moved === 'function') kit.moved(); };

// @include ../shared/keep.js
// @include ../shared/dom.js
// @include ../shared/select.js

// the parent's settings (the theme's ratio and highlight), as a frame's
const frameCfg = (c) => {
  if (c && typeof c === 'object')
    pcfg = Object.assign({}, c, { stats: false });
};
ipcRenderer.invoke('page:cfg').then(frameCfg).catch(() => {});
ipcRenderer.on('page:cfg', (e, c) => frameCfg(c));
// a field that had the focus before this ran gets its caret now
gripSoon();
})();
