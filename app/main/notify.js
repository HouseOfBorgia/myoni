// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// notify.js -- web notifications (new Notification(...)) in lipstick's
// notification area. Electron shows them through libnotify, which Sailfish
// lacks, so none ever appeared; the page preload replaces the page's
// Notification (page.src.js) and sends them here, and sfoshelper hands them
// to lipstick (org.freedesktop.Notifications). Sites need the
// notifications permission (the bar's prompt, perms.js), as before.
// A tap brings Myoni up on the notification's tab and fires the page's
// click event. Service-worker notifications (push) are not covered. The
// notifications themselves and their ids are the runtime's (electron-
// sailfish Notifications, runtime/js/notify.js); the pages, sites and tabs
// are Myoni's, here.
'use strict';

const { ipcMain } = require('electron');
const { Notifications } = require('electron-sailfish');
const { log, displayHost, frameOrigin, topOrigin } = require('./util');

const MAX_LIVE = 50, MAX_SITE = 15;   // out at a time; the oldest go

class Notify {
  // opts: helper (the runtime's Helper), perms, tabOf(wc), focus(tab), raise(), icon
  constructor(opts) {
    this.n = new Notifications(opts.helper, { icon: opts.icon });
    this.n.onClick = (id) => this.tapped(id);
    this.n.onClosed = (id) => this.refused(id);
    this.perms = opts.perms;
    this.tabOf = opts.tabOf;
    this.focus = opts.focus;
    this.raise = opts.raise;
    this.live = new Map();   // its id -> { wc, frame, pageId, origin, tag, tab }
  }

  attach() {
    ipcMain.handle('notify:show', (e, o) => this.show(e, o || {}));
    ipcMain.on('notify:close', (e, pageId) => {
      for (const [id, n] of this.live)
        if (n.wc === e.sender && n.frame === e.senderFrame && n.pageId === (pageId | 0)) {
          this.live.delete(id);
          this.n.close(id);
        }
    });
  }

  show(e, o) {
    const wc = e.sender;
    const tab = this.tabOf(wc);
    const frame = e.senderFrame;
    // the page's own site only: not a sandboxed frame, nor another site's
    // (Chromium has none from those either)
    const origin = frameOrigin(frame);
    if (!tab || !origin || origin !== topOrigin(wc) || this.perms.answer(origin, 'notifications', !!tab.priv) !== true)
      return { ok: 0 };
    const tag = String(o.tag || '').slice(0, 200);
    let replaces = 0;
    if (tag)
      for (const [id, n] of this.live)
        if (n.origin === origin && n.tag === tag) {
          replaces = id;
          this.live.delete(id);
        }
    const host = displayHost(origin);
    const title = String(o.title || '').slice(0, 200) || host;
    const body = String(o.body || '').slice(0, 1000);
    // the site's name with the text, as Sailfish Browser shows them; a
    // random id (the runtime's: only Myoni knows it, sfoshelper takes a
    // tap only for one that is out)
    const id = this.n.show({ replaces, title, body: body ? `${body}\n${host}` : host, silent: !!o.silent });
    this.live.set(id, { wc, frame, pageId: o.pageId | 0, origin, tag, tab });
    const site = [...this.live].filter(([, n]) => n.origin === origin);
    if (site.length > MAX_SITE)
      this.drop(site[0][0]);
    if (this.live.size > MAX_LIVE)
      this.drop(this.live.keys().next().value);
    log(`notification from ${host}`);
    return { ok: 1 };
  }

  // Taken off the Events view too: one only forgotten stayed there, a tap on
  // it doing nothing, and a private tab's outlived its tab.
  drop(id) {
    const n = this.live.get(id);
    this.live.delete(id);
    this.n.close(id);
    if (n)
      this.send(n, 'notify:closed');
  }

  // Myoni closes: nothing of the private tabs' stays on the phone.
  dropPrivate() {
    for (const [id, n] of this.live)
      if (n.tab && n.tab.priv) {
        this.live.delete(id);
        this.n.close(id);
      }
  }

  // From sfoshelper (the runtime's Helper): true when it was a notification's
  event(ev) {
    return this.n.event(ev);
  }

  tapped(id) {
    const n = this.live.get(id);
    if (!n)
      return;
    this.live.delete(id);
    this.raise();
    if (n.tab && !n.wc.isDestroyed())
      this.focus(n.tab);
    this.send(n, 'notify:click');
  }

  refused(id) {
    const n = this.live.get(id);
    if (!n)
      return;
    this.live.delete(id);
    this.send(n, 'notify:closed');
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

  // A closed tab's: forgotten; a private tab's also taken off the Events view.
  dropWc(wc) {
    for (const [id, n] of this.live)
      if (n.wc === wc) {
        this.live.delete(id);
        if (n.tab && n.tab.priv)
          this.n.close(id);
      }
  }
}

module.exports = { Notify };
