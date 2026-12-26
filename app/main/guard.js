// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// guard.js -- a message from a page can hold anything, also an object that
// can't be made a text or number: String(x) throws. In a listener nothing
// catches that (a handle()'s error goes back to the page), and Electron's own
// answer is a GTK dialog, which Sailfish hasn't got. Loaded before anything
// that listens: an error in a listener ends that message, one anywhere else
// is logged, and Myoni goes on.
'use strict';

const { ipcMain } = require('electron');
const { log } = require('./util');

const said = (e) => String((e && e.stack) || e).split('\n').slice(0, 3).join(' ');

const on = ipcMain.on;
ipcMain.on = function (channel, fn) {
  return on.call(this, channel, function (e, ...args) {
    const failed = (err) => {
      log(`message ${channel} failed: ${said(err)}`);
      // (a page waiting in sendSync is let go)
      if (e && e.returnValue === undefined)
        try { e.returnValue = null; } catch (x) { /* not one that waits */ }
    };
    try {
      const r = fn.call(this, e, ...args);
      if (r && typeof r.then === 'function')
        r.then(null, failed);
    } catch (err) {
      failed(err);
    }
  });
};

process.on('uncaughtException', (e) => log(`Uncaught Exception: ${said(e)}`));
