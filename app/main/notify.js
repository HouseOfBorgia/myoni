// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// notify.js -- web notifications (new Notification(...)) in lipstick's
// notification area. Electron shows them through libnotify, which Sailfish
// lacks, so none ever appeared; the page preload replaces the page's
// Notification (page.src.js) and sends them here, and sfoshelper hands them
// to lipstick (org.freedesktop.Notifications). Sites need the
// notifications permission (the bar's prompt, perms.js), as before.
// A tap brings Myoni up on the notification's tab and fires the page's
// click event. Service-worker notifications (push) are not covered.
'use strict';

const { ipcMain } = require('electron');
const { log, displayHost } = require('./util');

const MAX_LIVE = 50;

class Notify {
  // opts: helper (send(obj)), perms, tabOf(wc), focus(tab), raise()
  constructor(opts) {
    this.helper = opts.helper;
    this.perms = opts.perms;
    this.tabOf = opts.tabOf;
    this.focus = opts.focus;
    this.raise = opts.raise;
    this.icon = require('fs').existsSync(opts.icon || '') ? opts.icon : '';
    this.live = new Map();   // our id -> { wc, frame, pageId, origin, tag }
    this.nextId = 1;
  }

  attach() {
    ipcMain.handle('notify:show', (e, o) => this.show(e, o || {}));
    ipcMain.on('notify:close', (e, pageId) => {
      for (const [id, n] of this.live)
        if (n.wc === e.sender && n.frame === e.senderFrame && n.pageId === (pageId | 0)) {
          this.live.delete(id);
          this.helper.send({ op: 'notify-close', id });
        }
    });
  }

  show(e, o) {
    const wc = e.sender;
    const tab = this.tabOf(wc);
    const frame = e.senderFrame;
    let origin = '';
    try {
      origin = new URL(frame ? frame.url : wc.getURL()).origin;
    } catch (err) { /* none */ }
    if (!tab || !/^https?:/.test(origin) || this.perms.answer(origin, 'notifications', !!tab.priv) !== true)
      return { ok: 0 };
    const tag = String(o.tag || '').slice(0, 200);
    let replaces = 0;
    if (tag)
      for (const [id, n] of this.live)
        if (n.origin === origin && n.tag === tag) {
          replaces = id;
          this.live.delete(id);
        }
    const id = this.nextId++;
    this.live.set(id, { wc, frame, pageId: o.pageId | 0, origin, tag, tab });
    if (this.live.size > MAX_LIVE)
      this.live.delete(this.live.keys().next().value);
    const host = displayHost(origin);
    const title = String(o.title || '').slice(0, 200) || host;
    const body = String(o.body || '').slice(0, 1000);
    // the site's name with the text, as Sailfish Browser shows them
    this.helper.send({ op: 'notify', id, replaces, title, body: body ? `${body}\n${host}` : host, silent: !!o.silent, icon: this.icon });
    log(`notification from ${host}`);
    return { ok: 1 };
  }

  // From sfoshelper: notify-click (tapped) or notify-closed (refused).
  event(ev) {
    const n = this.live.get(ev.id | 0);
    if (!n)
      return;
    if (ev.ev === 'notify-closed') {
      this.live.delete(ev.id | 0);
      this.send(n, 'notify:closed');
      return;
    }
    if (ev.ev === 'notify-click') {
      this.live.delete(ev.id | 0);
      this.raise();
      if (n.tab && !n.wc.isDestroyed())
        this.focus(n.tab);
      this.send(n, 'notify:click');
    }
  }

  send(n, ch) {
    try {
      const gone = typeof n.frame.isDestroyed === 'function' ? n.frame.isDestroyed() : n.frame.detached;
      if (!n.wc.isDestroyed() && n.frame && !gone)
        n.frame.send(ch, n.pageId);
    } catch (e) { /* the page went */ }
  }

  // notifications still out from a page (a tap on one shows its tab)
  hasWc(wc) {
    for (const n of this.live.values())
      if (n.wc === wc)
        return true;
    return false;
  }

  dropWc(wc) {
    for (const [id, n] of this.live)
      if (n.wc === wc)
        this.live.delete(id);
  }
}

module.exports = { Notify };
