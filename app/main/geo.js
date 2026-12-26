// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// geo.js -- navigator.geolocation for pages. Chromium finds no location
// provider on Sailfish (it would ask Google's network service), so the page
// preload replaces getCurrentPosition/watchPosition (page.src.js) and asks
// here; positions come from Qt Positioning in sfoshelper (the phone's GPS
// and network positioning, what Sailfish's own apps use). Sites are asked
// first in the bar's prompt (perms.js, "location", once per site).
// MYONI_FAKE_LOC="lat,lon[,accuracy]" gives a fixed position (the PC tests).
// Positioning runs only while a page waits for a position or watches; it
// stops LINGER_MS after the last one.
'use strict';

const { ipcMain } = require('electron');
const { log, displayHost, frameOrigin, topOrigin } = require('./util');

const LINGER_MS = 15000;
const MAX_WAIT_MS = 60000;

class Geo {
  // opts: helper (send(obj)), perms (Perms), tabOf(webContents)
  constructor(opts) {
    this.helper = opts.helper;
    this.perms = opts.perms;
    this.tabOf = opts.tabOf;
    this.last = null;          // the latest position
    this.waiters = new Set();  // { high, resolve, origin, priv }
    this.watches = new Map();  // "<wc id>:<frame>:<id>" -> { wc, frame, id, high, origin, priv }
    this.running = null;       // null, 'low', 'high'
    this.stopTimer = null;
    this.error = '';
    const f = /^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:,\s*([\d.]+))?\s*$/.exec(process.env.MYONI_FAKE_LOC || '');
    this.fake = f ? { lat: +f[1], lon: +f[2], acc: f[3] ? +f[3] : 20 } : null;
  }

  attach() {
    ipcMain.handle('geo:get', (e, o) => this.get(e, o || {}));
    ipcMain.handle('geo:watch', (e, id, o) => this.watch(e, id | 0, o || {}));
    ipcMain.on('geo:clear', (e, id) => this.clear(e.sender, e.senderFrame, id | 0));
  }

  // Asks the site's permission (the bar's prompt, or the kept answer).
  allowed(e) {
    const wc = e.sender;
    const tab = this.tabOf(wc);
    // (its origin, not its address: a sandboxed frame has none; frames of
    // other sites: not by default, Chromium's permissions policy)
    const url = frameOrigin(e.senderFrame);
    if (!tab || !url || url !== topOrigin(wc))
      return Promise.resolve(false);
    // Chromium allows location only for secure pages (and localhost)
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))
        return Promise.resolve(false);
    } catch (err) {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => this.perms.request(wc, 'geolocation', resolve, { requestingUrl: url }, !!tab.priv));
  }

  // getCurrentPosition: {pos} or {code, msg} (1 denied, 2 unavailable, 3 timeout)
  async get(e, o) {
    const origin = frameOrigin(e.senderFrame), priv = !!(this.tabOf(e.sender) || {}).priv;
    if (!(await this.allowed(e)))
      return { code: 1, msg: 'User denied Geolocation' };
    const maxAge = Math.max(0, Number(o.maximumAge) || 0);
    if (this.last && Date.now() - this.last.t <= maxAge)
      return { pos: this.last };
    const timeout = Number.isFinite(Number(o.timeout)) && o.timeout !== null
      ? Math.max(0, Math.min(MAX_WAIT_MS, Number(o.timeout))) : MAX_WAIT_MS;
    if (timeout === 0)
      return { code: 3, msg: 'Timeout expired' };
    return new Promise((resolve) => {
      const w = { high: !!o.enableHighAccuracy, resolve: null, origin, priv };
      const timer = setTimeout(() => done({ code: 3, msg: 'Timeout expired' }), timeout);
      const done = (r) => {
        clearTimeout(timer);
        this.waiters.delete(w);
        this.update();
        resolve(r);
      };
      w.resolve = done;
      this.waiters.add(w);
      this.update();
    });
  }

  async watch(e, id, o) {
    const origin = frameOrigin(e.senderFrame), priv = !!(this.tabOf(e.sender) || {}).priv;
    if (!(await this.allowed(e)))
      return { code: 1, msg: 'User denied Geolocation' };
    const wc = e.sender;
    const frame = e.senderFrame;
    if (!frame)
      return { code: 2, msg: 'Position unavailable' };
    const key = `${wc.id}:${frame.processId}:${frame.routingId}:${id}`;
    this.watches.set(key, { wc, frame, id, high: !!o.enableHighAccuracy, origin, priv });
    if (!wc.geoHooked) {
      wc.geoHooked = true;
      wc.once('destroyed', () => this.dropWc(wc));
    }
    this.update();
    if (this.last)
      setImmediate(() => this.sendTo(this.watches.get(key), this.last));
    return { ok: 1 };
  }

  clear(wc, frame, id) {
    if (!frame)
      return;
    this.watches.delete(`${wc.id}:${frame.processId}:${frame.routingId}:${id}`);
    this.update();
  }

  // A page watching the position (tab sleeping leaves it awake)
  hasWc(wc) {
    for (const w of this.watches.values())
      if (w.wc === wc)
        return true;
    return false;
  }

  // The tab navigated or closed: its watches end.
  dropWc(wc) {
    for (const [k, w] of this.watches)
      if (w.wc === wc)
        this.watches.delete(k);
    this.update();
  }

  // Answers were taken back (main/perms.js): who waits or watches by one of
  // them gets no more positions.
  recheck() {
    const ok = (w) => this.perms.answer(w.origin, 'location', w.priv) === true;
    for (const w of [...this.waiters])
      if (!ok(w))
        w.resolve({ code: 1, msg: 'User denied Geolocation' });
    for (const [k, w] of this.watches)
      if (!ok(w))
        this.watches.delete(k);
    this.update();
  }

  sendTo(w, pos) {
    if (!w)
      return;
    try {
      const gone = typeof w.frame.isDestroyed === 'function' ? w.frame.isDestroyed() : w.frame.detached;
      if (!w.wc.isDestroyed() && !gone)
        w.frame.send('geo:pos', w.id, pos);
    } catch (e) {
      /* the frame went */
    }
  }

  // Starts, changes or (after a while) stops positioning.
  update() {
    const wanted = this.waiters.size + this.watches.size > 0;
    if (!wanted) {
      if (this.running && !this.stopTimer)
        this.stopTimer = setTimeout(() => this.stop(), LINGER_MS);
      return;
    }
    clearTimeout(this.stopTimer);
    this.stopTimer = null;
    let high = false;
    for (const w of this.waiters)
      high = high || w.high;
    for (const w of this.watches.values())
      high = high || w.high;
    const mode = high ? 'high' : 'low';
    if (this.running === mode)
      return;
    this.running = mode;
    log(`location on (${mode === 'high' ? 'GPS' : 'network'}) for ${this.users()}`);
    if (this.fake) {
      setTimeout(() => this.event({ ev: 'loc', lat: this.fake.lat, lon: this.fake.lon, acc: this.fake.acc, t: Date.now() }), 50);
      return;
    }
    this.helper.send({ op: 'loc-start', high: high ? 1 : 0 });
  }

  users() {
    const hosts = new Set();
    for (const w of this.watches.values())
      if (!w.wc.isDestroyed())
        hosts.add(displayHost(w.wc.getURL()));
    return hosts.size ? [...hosts].join(', ') : 'a page';
  }

  stop() {
    this.stopTimer = null;
    if (!this.running)
      return;
    this.running = null;
    log('location off');
    if (!this.fake)
      this.helper.send({ op: 'loc-stop' });
  }

  // From sfoshelper: {ev:'loc', lat, lon, acc, alt?, altacc?, heading?, speed?, t}
  // or {ev:'loc-error', msg}.
  event(ev) {
    if (ev.ev === 'loc-error') {
      if (ev.msg !== this.error)
        log(`location: ${ev.msg}`);
      this.error = String(ev.msg || '');
      for (const w of [...this.waiters])
        w.resolve({ code: 2, msg: 'Position unavailable' });
      return;
    }
    if (ev.ev !== 'loc' || !Number.isFinite(ev.lat) || !Number.isFinite(ev.lon))
      return;
    const num = (v) => (Number.isFinite(v) ? v : null);
    const pos = {
      lat: ev.lat, lon: ev.lon, acc: num(ev.acc) !== null ? Math.max(0, ev.acc) : 1000,
      alt: num(ev.alt), altacc: num(ev.altacc), heading: num(ev.heading), speed: num(ev.speed),
      t: num(ev.t) || Date.now(),
    };
    if (!this.last)
      log(`location: first position (accuracy ${Math.round(pos.acc)} m)`);
    this.last = pos;
    this.error = '';
    for (const w of [...this.waiters])
      w.resolve({ pos });
    for (const w of this.watches.values())
      this.sendTo(w, pos);
  }
}

module.exports = { Geo };
