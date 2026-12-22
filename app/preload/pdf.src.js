// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// preload/pdf.js -- the PDF viewer's bridge (ui/pdf.html, main/pdf.js): the
// document to show, and back the document's title and page count, the page
// shown, a link tapped, an error, the document to be saved, a password asked
// for, find's count, form fields filled in and the filled copy. Nothing else of Myoni's is reachable. Text in the pages
// (PDF.js's text layer) is selected Sailfish's way, as in pages
// (shared/select.js: a hold, the handles, copied); its form fields get the
// Sailfish keyboard (shared/kbdfield.js). Built from pdf.src.js by
// tools/gen-preload.py.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const isTop = true;
let pcfg = { stats: false };

// @include ../shared/keep.js
// @include ../shared/dom.js
// @include ../shared/kbdfield.js
// @include ../shared/select.js

// The Sailfish keyboard for the document's form fields (as in pages:
// shared/kbdfield.js, main/index.js page:kbd)
const kf = sfeKbdField((o) => {
  if (o && !o.vp)
    ipcRenderer.send('page:kbd', o);
});
ipcRenderer.on('kbd:apply', (e, t, isPre, rs, rl) => kf.apply(String(t), !!isPre, rs | 0, rl | 0));
ipcRenderer.on('kbd:closed', () => kf.closed());
ipcRenderer.on('kbd:key', (e, name) => kf.key(String(name)));
ipcRenderer.on('kbd:reveal', () => kf.reveal());
// the caret or a selection moved by Myoni's own handles (shared/select.js)
const selCaretMoved = () => kf.moved();

// the theme's ratio and highlight, for the handles (as pages have them)
ipcRenderer.invoke('page:cfg').then((c) => {
  if (c && typeof c === 'object')
    pcfg = Object.assign({}, c, { stats: false });
}).catch(() => {});

let handler = null, waiting = null, passwordCb = null, findCb = null, contentsCb = null, saveCb = null;
ipcRenderer.on('pdf:save', () => {
  if (saveCb)
    saveCb();
});
ipcRenderer.on('pdf:password', (e, text) => {
  const cb = passwordCb;
  passwordCb = null;
  if (cb)
    cb(typeof text === 'string' ? text : null);
});
ipcRenderer.on('pdf:find', (e, o) => {
  if (findCb && o && typeof o === 'object')
    findCb({ text: typeof o.text === 'string' ? o.text.slice(0, 200) : '', back: !!o.back, next: !!o.next, stop: !!o.stop });
});
ipcRenderer.on('pdf:contents', () => {
  if (contentsCb)
    contentsCb();
});
ipcRenderer.on('pdf:open', (e, o) => {
  if (handler)
    handler(o);
  else
    waiting = o;   // before the page asked: kept for it
});

contextBridge.exposeInMainWorld('pdfBridge', {
  onOpen(cb) {
    if (typeof cb !== 'function' || handler)
      return;
    handler = (d) => cb(d);
    if (waiting) {
      const o = waiting;
      waiting = null;
      cb(o);
    }
  },
  info(title, pages, contents) {
    ipcRenderer.send('pdf:info', { title: String(title || '').slice(0, 1000), pages: Number(pages) | 0, contents: !!contents });
  },
  // a password: asked in Myoni's dialog (reason 2: the last one was wrong);
  // the answer (null: none) comes back to cb
  password(reason, cb) {
    if (typeof cb !== 'function')
      return;
    passwordCb = cb;
    ipcRenderer.send('pdf:password', Number(reason) | 0);
  },
  // find in the document (Myoni's find bar): {text, back, next} or {stop}
  onFind(cb) {
    if (typeof cb === 'function')
      findCb = cb;
  },
  found(active, matches) {
    ipcRenderer.send('pdf:found', { active: Number(active) | 0, matches: Number(matches) | 0 });
  },
  // the page menu's Contents
  onContents(cb) {
    if (typeof cb === 'function')
      contentsCb = cb;
  },
  // a form field filled in (kept by main for the view made again), and the
  // filled copy for Download PDF (asked for with onSave)
  field(id, value) {
    ipcRenderer.send('pdf:field', { id: String(id), value });
  },
  onSave(cb) {
    if (typeof cb === 'function')
      saveCb = cb;
  },
  saved(bytes) {
    if (bytes instanceof Uint8Array)
      ipcRenderer.send('pdf:saved', bytes);
  },
  page(n) {
    ipcRenderer.send('pdf:page', Number(n) | 0);
  },
  link(url) {
    if (typeof url === 'string' && url.length < 100000)
      ipcRenderer.send('pdf:link', url);
  },
  error(msg) {
    ipcRenderer.send('pdf:error', String(msg || '').slice(0, 300));
  },
  download() {
    ipcRenderer.send('pdf:download');
  },
});
