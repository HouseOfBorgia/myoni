// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// bar.js -- preload for the bar (ui/bar.html): sandboxed, isolated world.
// Gives the bar's page a small, fixed API as window.myoni; the main process
// checks every message comes from the bar's own view. Built from
// bar.src.js (tools/gen-preload.py): the text fields' caret and selection
// are the pages' (shared/select.js), pasted in below.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const SEND = new Set(['nav', 'tab', 'size', 'menu', 'kbd', 'do', 'cover']);
const INVOKE = new Set(['tabs', 'get', 'pw']);
const EVENTS = new Set(['state', 'toast', 'context', 'open', 'kbd-apply', 'kbd-closed', 'prompt', 'prompt-gone',
                        'downloads', 'found', 'theme', 'place', 'turn', 'vstate', 'selection', 'notice', 'files', 'files-gone',
                        'choose', 'choose-gone', 'icons',
                        'cover', 'float', 'pw']);

contextBridge.exposeInMainWorld('myoni', {
  send(ch, data) {
    if (SEND.has(ch))
      ipcRenderer.send('bar:' + ch, data);
  },
  invoke(ch, data) {
    return INVOKE.has(ch) ? ipcRenderer.invoke('bar:' + ch, data) : Promise.reject(new Error(ch));
  },
  on(ch, cb) {
    if (EVENTS.has(ch) && typeof cb === 'function')
      ipcRenderer.on('ui:' + ch, (e, ...a) => cb(...a));
  },
});

// ---- the bar's text fields (the address, find in page, the editors):
// Silica's caret, its drag with the 2x zoom, the hold that selects (word,
// then all) and the handles, as in pages (shared/select.js), with
// Chromium's own caret handle, selection handles and Cut/Copy/Paste menu
// kept away (operator 2026-12-22: a tap gave Chromium's caret, a tap on a
// selection its handles and menu, and the caret couldn't be moved). Only in
// fields (selFieldsOnly): the rest of the bar has no selectable text. What
// select.js would tell the main process goes the bar's own ways: a copied
// selection as the address editor's copy ('copytext': "Copied" shown),
// the handle pictures from the theme; nothing else.
const barIpc = ipcRenderer;
{
  const real = barIpc;
  const ipcRenderer = {
    send(ch, d) {
      if (ch === 'page:copy' && d && typeof d.text === 'string')
        real.send('bar:do', { a: 'copytext', text: d.text });
    },
    sendSync(ch, name) {
      return ch === 'page:image' ? real.sendSync('page:image', name) : null;
    },
    on() {},
  };
  const isTop = true;
  const selFieldsOnly = true;
  // the caret moved by the handles: the bar page's own keyboard bridge
  // (ui/bar.js, another world) hears of it from an event
  const selCaretMoved = () => document.dispatchEvent(new Event('myoni-caret-moved'));
  // the theme's pixel ratio (device px per Silica unit), as pages get it
  const pcfg = { ratio: 0 };
  real.invoke('page:cfg').then((c) => { if (c && c.ratio > 0) pcfg.ratio = c.ratio; }).catch(() => {});
  // @include ../shared/dom.js
  // @include ../shared/select.js
}
