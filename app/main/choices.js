// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// choices.js -- dropdowns: Myoni's own list for a page's <select>.
// Chromium on Linux opens a select's options as a desktop pop-up window of
// its own (an xdg popup); on the phone it comes up desktop-styled and takes
// no touches, so nothing can be chosen. The page preload catches the tap
// (and showPicker), the bar shows the options as a panel (ui/panels.js), and
// the chosen option's index goes back to the preload, which selects it and
// fires the events a real choice fires.
'use strict';

const { log } = require('./util');

const MAX_OPTIONS = 3000;
const MAX_LABEL = 300;

class Choices {
  // opts: ask(question) shows the list in the bar, gone(id) takes it away
  constructor(opts) {
    this.ask = opts.ask;
    this.gone = opts.gone;
    this.pending = null;   // { id, wc, resolve, count }
    this.seq = 0;
  }

  // From a page (preload page:choose): { title, selected, options: [{ label,
  // group, disabled, hidden }] }. Resolves with the chosen index, or -1.
  request(e, opts) {
    // One at a time: another frame's (another tab's, an iframe's) request
    // while one is open gets nothing rather than taking the user's answer.
    const busy = this.pending;
    if (busy && !e.own && (busy.wc !== e.sender || busy.frame !== e.senderFrame))
      return Promise.resolve(-1);
    this.cancel();
    const o = opts && typeof opts === 'object' ? opts : {};
    const list = Array.isArray(o.options) ? o.options.slice(0, MAX_OPTIONS) : [];
    const options = list.map((x) => {
      const p = x && typeof x === 'object' ? x : {};
      return { label: String(p.label || '').slice(0, MAX_LABEL), group: String(p.group || '').slice(0, MAX_LABEL),
               disabled: !!p.disabled, hidden: !!p.hidden };
    });
    if (!options.length)
      return Promise.resolve(-1);
    const id = ++this.seq;
    let host = '';
    try {
      // (a sandboxed frame's: no site's name)
      host = new URL(e.senderFrame ? e.senderFrame.origin : e.sender.getURL()).hostname;
    } catch (err) { /* about:blank and such */ }
    const selected = Number.isInteger(o.selected) ? o.selected : -1;
    return new Promise((resolve) => {
      this.pending = { id, wc: e.sender, frame: e.senderFrame, resolve, count: options.length };
      log(`dropdown ${id} for ${host || '?'}: ${options.length} options`);
      this.ask({ id, host, title: String(o.title || '').slice(0, 120), selected, options });
    });
  }

  // The bar's answer: an index, or -1 (closed without a choice).
  settle(id, index) {
    const p = this.pending;
    if (!p || p.id !== id)
      return;
    this.pending = null;
    p.resolve(Number.isInteger(index) && index >= 0 && index < p.count ? index : -1);
  }

  // The page went away (navigated, closed, crashed): nothing to give it.
  tabGone(wc) {
    if (this.pending && this.pending.wc === wc)
      this.cancel();
  }

  cancel() {
    const p = this.pending;
    if (!p)
      return;
    this.pending = null;
    p.resolve(-1);
    this.gone(p.id);
  }
}

module.exports = { Choices };
