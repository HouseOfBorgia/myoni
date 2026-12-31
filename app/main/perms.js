// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// perms.js -- what web pages may use. Camera, microphone, location and
// notifications are asked once per site (origin) in the bar's prompt and the
// answer kept in the store; private tabs keep answers in memory only. A page
// asking for camera and microphone at once gets one question for both (kept
// as two answers). Fullscreen and writing to the clipboard are always
// allowed. Everything else is refused.
//
// A page inside another site's (a frame the page lets use the camera) has a
// question of its own that names both, whatever its site was allowed as a
// page: any site could show it. That answer is for the two together, until
// Myoni closes. Location and notifications aren't for such frames at all.
'use strict';

const { log, displayHost, topOrigin } = require('./util');

const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write']);
const NAMES = { camera: 'your camera', microphone: 'your microphone', cammic: 'your camera and microphone',
                location: 'your location', notifications: 'to show notifications' };
// the answers a question stands for
const PARTS = { cammic: ['camera', 'microphone'] };
// not for a frame of another site (as Chromium's default)
const FRAMES_NEVER = new Set(['location', 'notifications']);
const ASK_TIMEOUT_MS = 60000;

function originOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? u.origin : '';
  } catch (e) {
    return '';
  }
}

// Electron's permission name (and details) -> ours, or null if not askable.
function ours(perm, d) {
  if (perm === 'geolocation')
    return 'location';
  if (perm === 'notifications')
    return 'notifications';
  if (perm === 'media') {
    const types = (d && (d.mediaTypes || (d.mediaType ? [d.mediaType] : []))) || [];
    const video = types.includes('video'), audio = types.includes('audio');
    if (video && audio)
      return 'cammic';
    if (video)
      return 'camera';
    if (audio)
      return 'microphone';
  }
  return null;
}

// Every session starts with nothing allowed (Electron's own default is to
// allow); the pages' sessions get their rules in attach().
function refuseAll(s) {
  s.setPermissionRequestHandler((wc, perm, cb) => cb(ALWAYS.has(perm)));
  s.setPermissionCheckHandler((wc, perm) => ALWAYS.has(perm));
  s.setDevicePermissionHandler(() => false);
}

class Perms {
  // opts: store, tabOf(webContents), ask(prompt) shows it in the bar,
  // cancel(promptId) takes it away, changed(tabs): answers were taken back,
  // these tabs had the camera or microphone by them
  constructor(opts) {
    this.store = opts.store;
    this.tabOf = opts.tabOf;
    this.active = opts.active;   // the shown tab
    this.ask = opts.ask;
    this.cancelPrompt = opts.cancel;
    this.changed = opts.changed;
    this.capture = new Map();  // tab -> [{ origin, top, perm }]: camera or microphone given to its page
    this.memory = new Map();   // private tabs: "origin perm" -> bool
    this.session = new Map();  // answers not to remember: until Myoni closes
    this.pending = [];         // { id, tab, origin, top, perm, cbs: [] }; top: '' or the site it is shown in
    this.nextId = 1;
  }

  attach(s, { priv } = {}) {
    s.setPermissionRequestHandler((wc, perm, cb, d) => this.request(wc, perm, cb, d, priv));
    s.setPermissionCheckHandler((wc, perm, origin, d) => {
      if (ALWAYS.has(perm))
        return true;
      const p = ours(perm, d);
      // (no origin: a sandboxed frame; its address is not its site)
      // (no page: a service worker, which is its own site's)
      const o = originOf(origin), top = wc ? topOrigin(wc) : originOf(d && d.embeddingOrigin) || o;
      return !!(p && o && top && this.answer(o, p, priv, o === top ? '' : top) === true);
    });
    s.setDevicePermissionHandler(() => false);
    s.on('select-hid-device', (e, d, cb) => { e.preventDefault(); cb(''); });
    s.on('select-serial-port', (e, ports, wc, cb) => { e.preventDefault(); cb(''); });
    s.on('select-usb-device', (e, d, cb) => { e.preventDefault(); cb(); });
  }

  // top: the site the asking frame is shown in, when that is another
  answer(origin, perm, priv, top = '') {
    if (PARTS[perm]) {
      const a = PARTS[perm].map((p) => this.answer(origin, p, priv, top));
      return a.includes(false) ? false : a.every((x) => x === true) ? true : null;
    }
    if (top) {
      // blocked for either site: blocked; allowed for them says nothing here
      if (FRAMES_NEVER.has(perm) || this.answer(origin, perm, priv) === false || this.answer(top, perm, priv) === false)
        return false;
      const a = (priv ? this.memory : this.session).get(`${origin} in ${top} ${perm}`);
      return a === undefined ? null : a;
    }
    const k = origin + ' ' + perm;
    const normal = this.session.has(k) ? this.session.get(k) : this.store.perm(origin, perm);
    if (priv) {
      if (this.memory.has(k))
        return this.memory.get(k);
      // a private tab keeps the normal tabs' blocks, never their allows
      // (a site there is asked again, and the answer stays private)
      return normal === false ? false : null;
    }
    return normal;
  }

  // Settings: "Clear cookies and site data": the answers kept for this run
  // go with it (the remembered ones stay: Settings lists those).
  clearSession() {
    this.session.clear();
    this.recheck();
  }

  // Answers were taken back: the pages that use the camera or microphone by
  // one of them lose it (Chromium ends a capture only with its page).
  recheck() {
    const tabs = [];
    for (const [tab, l] of this.capture)
      if (l.some((c) => this.answer(c.origin, c.perm, !!tab.priv, c.top) !== true)) {
        this.capture.delete(tab);
        tabs.push(tab);
      }
    this.changed(tabs);
  }

  given(tab, origin, top, perm) {
    if (perm === 'location' || perm === 'notifications')
      return;
    if (!this.capture.has(tab))
      this.capture.set(tab, []);
    const l = this.capture.get(tab);
    if (!l.some((c) => c.origin === origin && c.top === top && c.perm === perm))
      l.push({ origin, top, perm });
  }

  // The tab shows a new page, or closed: the last one's capture ended.
  left(tab) {
    this.capture.delete(tab);
  }

  // The last private tab closed: its answers go with its data.
  clearPrivate() {
    this.memory.clear();
  }

  request(wc, perm, cb, d, priv) {
    if (ALWAYS.has(perm))
      return cb(true);
    const p = ours(perm, d);
    // (the camera's: the asking frame's origin; an address says too much for
    // a sandboxed frame, main/util.js frameOrigin)
    const origin = originOf(d && (typeof d.securityOrigin === 'string' ? d.securityOrigin : d.requestingUrl));
    const page = topOrigin(wc);
    const top = origin === page ? '' : page;
    const tab = this.tabOf(wc);
    if (!p || !origin || !page || !tab || (top && FRAMES_NEVER.has(p))) {
      log(`permission refused: ${perm} for ${displayHost(origin) || '?'}`);
      return cb(false);
    }
    const known = this.answer(origin, p, priv, top);
    if (known !== null) {
      log(`permission ${p} for ${displayHost(origin)}: ${known ? 'allowed' : 'blocked'} (remembered)`);
      if (known)
        this.given(tab, origin, top, p);
      return cb(known);
    }
    // Settings, "Sites may ask to send notifications" off
    if (p === 'notifications' && !this.store.settings.askNotifications) {
      log(`permission ${p} for ${displayHost(origin)}: refused, sites may not ask`);
      return cb(false);
    }
    // One prompt per site and permission; repeated requests wait for it.
    let q = this.pending.find((x) => x.tab === tab && x.origin === origin && x.top === top && x.perm === p);
    if (q) {
      q.cbs.push(cb);
      return;
    }
    q = { id: this.nextId++, tab, origin, top, perm: p, priv, cbs: [cb] };
    this.pending.push(q);
    q.timer = setTimeout(() => this.settle(q.id, false, false, 'no answer'), ASK_TIMEOUT_MS);
    log(`permission ${p} asked by ${displayHost(origin)}${top ? ` in ${displayHost(top)}` : ''}`);
    this.showNext();
  }

  // The bar shows one prompt at a time: the first one of the shown tab, never
  // another's (it would read as the current page's; it waits until its tab is
  // shown, tabShown).
  showNext(activeTab) {
    const t = activeTab || this.active();
    const q = (t && this.pending.find((x) => x.tab === t)) || null;
    if (q && !q.shown) {
      q.shown = true;
      this.ask({ id: q.id, host: displayHost(q.origin), on: q.top ? displayHost(q.top) : '', what: NAMES[q.perm], perm: q.perm, priv: !!q.priv });
    }
  }

  // From the bar: allow or block; remember = keep it for the site.
  settle(id, allow, remember = true, why = '') {
    const i = this.pending.findIndex((x) => x.id === id);
    if (i < 0)
      return;
    const q = this.pending.splice(i, 1)[0];
    clearTimeout(q.timer);
    for (const p of PARTS[q.perm] || [q.perm]) {
      if (q.top) {
        if (!why)
          (q.priv ? this.memory : this.session).set(`${q.origin} in ${q.top} ${p}`, !!allow);
      } else if (q.priv) {
        // private: in memory only, until the last private tab closes
        if (remember || !why)
          this.memory.set(q.origin + ' ' + p, !!allow);
      } else if (remember) {
        this.store.setPerm(q.origin, p, !!allow);
      } else if (!why) {
        // "Remember for this site" off: this answer until Myoni closes (pages
        // that ask again and again aren't asked each time)
        this.session.set(q.origin + ' ' + p, !!allow);
      }
    }
    log(`permission ${q.perm} for ${displayHost(q.origin)}: ${allow ? 'allowed' : 'blocked'}${why ? ` (${why})` : ''}`);
    if (allow)
      this.given(q.tab, q.origin, q.top, q.perm);
    for (const cb of q.cbs)
      cb(!!allow);
    if (q.shown)
      this.cancelPrompt(q.id);
    this.showNext();
  }

  // a question waiting for an answer in the tab
  hasPending(tab) {
    return this.pending.some((x) => x.tab === tab);
  }

  // The tab navigated or closed: its questions are void.
  dropTab(tab, why) {
    for (const q of this.pending.filter((x) => x.tab === tab))
      this.settle(q.id, false, false, why);
  }

  tabShown(tab) {
    for (const q of this.pending)
      if (q.shown && q.tab !== tab) {
        q.shown = false;
        this.cancelPrompt(q.id);
      }
    this.showNext(tab);
  }

  list() {
    return this.store.perms().map((r) => ({ origin: r.origin, host: displayHost(r.origin), perm: r.perm, allow: !!r.allow }));
  }

  reset(origin, perm) {
    this.session.delete(origin + ' ' + perm);
    for (const k of [...this.session.keys()])
      if (k.endsWith(' ' + perm) && (k.startsWith(origin + ' in ') || k.includes(` in ${origin} `)))
        this.session.delete(k);
    this.store.setPerm(origin, perm, null);
    this.recheck();
  }
}

module.exports = { Perms, NAMES, refuseAll };
