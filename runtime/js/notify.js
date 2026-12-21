// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// notify.js -- an app's notifications in lipstick's notification area,
// through sfoshelper (org.freedesktop.Notifications; runtime/native/
// sfoshelper/sfos.cpp). Electron's own Notification goes through libnotify,
// which Sailfish lacks: none ever appears.
//   const n = new Notifications(helper, { icon })   helper: a started Helper
//   n.show({ title, body, silent, replaces })        -> its id (0: not sent)
//   n.close(id)                                      takes it away
//   n.onClick = (id) => ...     tapped (the app raises itself: Cover.raise())
//   n.onClosed = (id) => ...    lipstick refused it
//   n.event(ev)                 the helper's events (Helper.onOther): true
//                               when ev was one of these notifications'
// The ids are random 31-bit numbers: lipstick's tap comes over the bus from a
// connection that can't be told from anyone else's, so sfoshelper takes a tap
// only for an id that is out, and only the app knows them.
'use strict';

const crypto = require('crypto');
const fs = require('fs');

const MAX_LIVE = 200;

class Notifications {
  constructor(helper, opts = {}) {
    this.helper = helper;
    this.icon = opts.icon && fs.existsSync(opts.icon) ? opts.icon : '';
    this.live = new Set();
    this.onClick = null;
    this.onClosed = null;
  }

  show(o = {}) {
    // replaces: one of ours still out, which this takes the place of
    const replaces = this.live.has(o.replaces | 0) ? o.replaces | 0 : 0;
    if (replaces)
      this.live.delete(replaces);
    let id;
    do
      id = crypto.randomInt(1, 0x7fffffff);
    while (this.live.has(id));
    this.live.add(id);
    if (this.live.size > MAX_LIVE)
      this.live.delete(this.live.values().next().value);
    this.helper.send({
      op: 'notify', id, replaces,
      title: String(o.title || '').slice(0, 200),
      body: String(o.body || '').slice(0, 2000),
      silent: !!o.silent, icon: this.icon,
    });
    return id;
  }

  close(id) {
    if (this.live.delete(id | 0))
      this.helper.send({ op: 'notify-close', id: id | 0 });
  }

  event(ev) {
    if (!ev || (ev.ev !== 'notify-click' && ev.ev !== 'notify-closed'))
      return false;
    const id = ev.id | 0;
    if (!this.live.delete(id))
      return true;
    const cb = ev.ev === 'notify-click' ? this.onClick : this.onClosed;
    if (cb)
      cb(id);
    return true;
  }
}

module.exports = { Notifications };
