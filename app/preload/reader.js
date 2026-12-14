// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// reader.js -- preload for the reader view (ui/reader.html): sandboxed,
// isolated world. Gives the page the article and the look, and sends tapped
// links back (main/reader.js).
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('reader', {
  on(ch, cb) {
    if ((ch === 'article' || ch === 'look') && typeof cb === 'function')
      ipcRenderer.on('reader:' + ch, (e, d) => cb(d));
  },
  link(url) {
    ipcRenderer.send('reader:link', String(url));
  },
});
