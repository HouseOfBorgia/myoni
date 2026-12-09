// bar.js -- preload for the bar (ui/bar.html): sandboxed, isolated world.
// Gives the bar's page a small, fixed API as window.myoni; the main process
// checks every message comes from the bar's own view.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const SEND = new Set(['nav', 'tab', 'size', 'menu', 'kbd']);
const INVOKE = new Set(['tabs']);
const EVENTS = new Set(['state', 'scroll', 'toast', 'open', 'kbd-apply', 'kbd-closed']);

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
