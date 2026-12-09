// perms.js -- what web pages may use. Microphone, location and notifications
// are asked once per site (origin) in the bar's prompt and the answer kept in
// the store; private tabs keep answers in memory only. Fullscreen and writing
// to the clipboard are always allowed. Everything else, the camera included
// (no camera support yet: PLAN.md), is refused.
'use strict';

const { log, displayHost } = require('./util');

const ALWAYS = new Set(['fullscreen', 'clipboard-sanitized-write']);
const NAMES = { microphone: 'your microphone', location: 'your location', notifications: 'to show notifications' };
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
    if (types.includes('video'))
      return null;  // camera: not yet
    if (types.includes('audio'))
      return 'microphone';
  }
  return null;
}

class Perms {
  // opts: store, tabOf(webContents), ask(prompt) shows it in the bar,
  // cancel(promptId) takes it away
  constructor(opts) {
    this.store = opts.store;
    this.tabOf = opts.tabOf;
    this.ask = opts.ask;
    this.cancelPrompt = opts.cancel;
    this.memory = new Map();   // private tabs: "origin perm" -> bool
    this.pending = [];         // { id, tab, origin, perm, cbs: [] }
    this.nextId = 1;
  }

  attach(s, { priv } = {}) {
    s.setPermissionRequestHandler((wc, perm, cb, d) => this.request(wc, perm, cb, d, priv));
    s.setPermissionCheckHandler((wc, perm, origin, d) => {
      if (ALWAYS.has(perm))
        return true;
      const p = ours(perm, d);
      const o = originOf(origin || (d && d.requestingUrl) || '');
      return !!(p && o && this.answer(o, p, priv) === true);
    });
    s.setDevicePermissionHandler(() => false);
    s.on('select-hid-device', (e, d, cb) => { e.preventDefault(); cb(''); });
    s.on('select-serial-port', (e, ports, wc, cb) => { e.preventDefault(); cb(''); });
    s.on('select-usb-device', (e, d, cb) => { e.preventDefault(); cb(); });
  }

  answer(origin, perm, priv) {
    if (priv && this.memory.has(origin + ' ' + perm))
      return this.memory.get(origin + ' ' + perm);
    return this.store.perm(origin, perm);
  }

  request(wc, perm, cb, d, priv) {
    if (ALWAYS.has(perm))
      return cb(true);
    const p = ours(perm, d);
    const origin = originOf((d && d.requestingUrl) || wc.getURL());
    const tab = this.tabOf(wc);
    if (!p || !origin || !tab) {
      log(`permission refused: ${perm}${p === null && perm === 'media' ? ' (camera)' : ''} for ${displayHost(origin) || '?'}`);
      return cb(false);
    }
    const known = this.answer(origin, p, priv);
    if (known !== null) {
      log(`permission ${p} for ${displayHost(origin)}: ${known ? 'allowed' : 'blocked'} (remembered)`);
      return cb(known);
    }
    // One prompt per site and permission; repeated requests wait for it.
    let q = this.pending.find((x) => x.tab === tab && x.origin === origin && x.perm === p);
    if (q) {
      q.cbs.push(cb);
      return;
    }
    q = { id: this.nextId++, tab, origin, perm: p, priv, cbs: [cb] };
    this.pending.push(q);
    q.timer = setTimeout(() => this.settle(q.id, false, false, 'no answer'), ASK_TIMEOUT_MS);
    log(`permission ${p} asked by ${displayHost(origin)}`);
    this.showNext();
  }

  // The bar shows one prompt at a time: the first one of the shown tab.
  showNext(activeTab) {
    const t = activeTab || (this.pending[0] && this.pending[0].tab);
    const q = this.pending.find((x) => x.tab === t) || null;
    if (q && !q.shown) {
      q.shown = true;
      this.ask({ id: q.id, host: displayHost(q.origin), what: NAMES[q.perm], perm: q.perm, priv: !!q.priv });
    }
  }

  // From the bar: allow or block; remember = keep it for the site.
  settle(id, allow, remember = true, why = '') {
    const i = this.pending.findIndex((x) => x.id === id);
    if (i < 0)
      return;
    const q = this.pending.splice(i, 1)[0];
    clearTimeout(q.timer);
    if (remember) {
      if (q.priv)
        this.memory.set(q.origin + ' ' + q.perm, !!allow);
      else
        this.store.setPerm(q.origin, q.perm, !!allow);
    }
    log(`permission ${q.perm} for ${displayHost(q.origin)}: ${allow ? 'allowed' : 'blocked'}${why ? ` (${why})` : ''}`);
    for (const cb of q.cbs)
      cb(!!allow);
    if (q.shown)
      this.cancelPrompt(q.id);
    this.showNext();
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
    this.store.setPerm(origin, perm, null);
  }
}

module.exports = { Perms, NAMES };
