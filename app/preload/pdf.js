// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// preload/pdf.js -- the PDF viewer's bridge (ui/pdf.html, main/pdf.js): the
// document to show, and back the document's title and page count, the page
// shown, a link tapped, an error, the document to be saved. Nothing else of Myoni's is reachable.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let handler = null, waiting = null;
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
  info(title, pages) {
    ipcRenderer.send('pdf:info', { title: String(title || '').slice(0, 1000), pages: Number(pages) | 0 });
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
