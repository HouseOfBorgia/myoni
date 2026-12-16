// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// bar.js -- preload for the bar (ui/bar.html): sandboxed, isolated world.
// Gives the bar's page a small, fixed API as window.myoni; the main process
// checks every message comes from the bar's own view.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const SEND = new Set(['nav', 'tab', 'size', 'menu', 'kbd', 'do', 'cover']);
const INVOKE = new Set(['tabs', 'get']);
const EVENTS = new Set(['state', 'toast', 'context', 'open', 'kbd-apply', 'kbd-closed', 'prompt', 'prompt-gone',
                        'downloads', 'found', 'theme', 'place', 'turn', 'vstate', 'selection', 'notice', 'files', 'files-gone',
                        'choose', 'choose-gone',
                        'cover', 'float']);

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
