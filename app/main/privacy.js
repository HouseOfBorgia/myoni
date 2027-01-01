// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// privacy.js -- what Myoni does to requests, per session:
//   - ad and tracker blocking, annoyances hidden: Ghostery's adblocker
//     (MPL-2.0), with the lists of main/adblock-worker.js, each with its
//     own switch (Settings, Filter lists);
//   - third-party cookies: none sent, none stored;
//   - Chrome's client-hint headers, for the identity (main/identity.js).
// Electron allows one handler per webRequest event, so this file owns them
// and calls Ghostery's from its own.
//
// Scriptlets (small scripts from the lists that change a page's own code,
// such as taking the ads out of YouTube's video data) must run before the
// page's scripts, as uBlock Origin runs them. Ghostery's Electron part
// runs them late, after a message round trip, and on YouTube that broke
// the player (black, or no player, when a video was opened from within
// YouTube). So the page preload asks for them synchronously at document
// start (page:scriptlets) and runs them in the page's world; Ghostery's
// own preload still asks for the element-hiding CSS.
//
// The filter engines ship with the app, compiled on the PC at build time
// (main/adblock-worker.js, one per list, in resources/app/adblock/), so the
// phone only loads them. The lists turned on are merged into one engine in a
// worker thread and kept in <userData>/adblock-<list set>/; until then the
// engine in use goes on, or at the first start the first list alone. The
// lists turned on are fetched again there, in a worker, once a week old.
'use strict';

const { app, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { log } = require('./util');
const identity = require('./identity');
const { fromInside } = require('./safefetch');
const { hostPublic } = require('./safefetch');
const { isPdfResponse } = require('./pdf');

let ghostery = null;
try {
  ghostery = require('@ghostery/adblocker-electron');
  require('./scriptlet.js');  // a list's arguments stay text
} catch (e) {
  log(`ad blocker not available: ${e.message}`);
}
let tldts = null;
try {
  tldts = require('tldts-experimental');
} catch (e) { /* third-party test falls back to host names */ }

const { LIST_SET, LISTS, IDS, listFile, comboFile, get } = require('./adblock-worker');
const SHIPPED = path.join(__dirname, '..', 'adblock');
const WORKER = path.join(__dirname, 'adblock-worker.js');
const REFRESH_MS = 7 * 24 * 3600 * 1000;

function mtime(p) {
  try {
    return fs.statSync(p).mtimeMs;
  } catch (e) {
    return 0;
  }
}

function site(url) {
  try {
    const h = new URL(url).hostname;
    return (tldts && tldts.getDomain(h)) || h;
  } catch (e) {
    return '';
  }
}

// The services sites ask whether a visitor is a bot, by domain (the setting
// botChecks). The lists block some (DataDome's, part of PerimeterX's), and a
// check that never answers counts as a bot's visit. They do look at the
// browser closely, so it is a setting; services that only tell visitors
// apart (fingerprint.com's) aren't among them.
const BOT_CHECKS = new Set(['datadome.co', 'captcha-delivery.com', 'perimeterx.net', 'px-cloud.net', 'px-cdn.net', 'px-client.net',
  'challenges.cloudflare.com', 'hcaptcha.com', 'recaptcha.net', 'arkoselabs.com', 'funcaptcha.com', 'awswaf.com', 'kasada.io',
  'geetest.com', 'friendlycaptcha.com']);
function botCheck(url) {
  let u;
  try { u = new URL(url); } catch (e) { return false; }
  for (let h = u.hostname; h.includes('.'); h = h.slice(h.indexOf('.') + 1))
    if (BOT_CHECKS.has(h))
      return true;
  return /^(www\.google\.com|www\.gstatic\.com)$/.test(u.hostname) && u.pathname.startsWith('/recaptcha/');
}

// A request's headers with the identity's, each where Chrome has it: the
// server sees the order, and one no browser has stands out. (Taken out and
// put back they all came last, up to 0.5.3; the language comes early by the
// DevTools agent's override.) h is changed in place.
function inOrder(h, ua, ch) {
  const all = Object.entries(h).filter(([k]) => !/^(user-agent|sec-ch-ua(-.*)?)$/i.test(k));
  const at = (name) => all.findIndex(([k]) => k.toLowerCase() === name);
  const lang = at('accept-language');
  if (lang >= 0) {
    const [l] = all.splice(lang, 1);
    const enc = at('accept-encoding'), cookie = at('cookie');
    all.splice(enc >= 0 ? enc + 1 : cookie >= 0 ? cookie : all.length, 0, l);
  }
  const up = at('upgrade-insecure-requests'), accept = at('accept');
  all.splice(up >= 0 ? up + 1 : accept >= 0 ? accept : all.length, 0, ['User-Agent', ua]);
  all.splice(up >= 0 ? up : at('user-agent'), 0, ...Object.entries(ch));
  for (const k of Object.keys(h))
    delete h[k];
  for (const [k, v] of all)
    h[k] = v;
}

class Privacy {
  // opts: store (settings), tabOf(webContents) -> tab or null,
  // identityOf(url, priv) -> what the site at url is told (main/identity.js)
  constructor(opts) {
    this.store = opts.store;
    this.upgrading = new Map();   // webContents id -> { host, http, at }: an https upgrade under way
    this.httpOnly = new Set();    // hosts whose https failed this session
    this.upgradedAt = new Map();  // host -> recent upgrade times (loops)
    this.tabOf = opts.tabOf;
    this.identityOf = opts.identityOf || (() => 'android');
    this.hints = new Map();       // session -> the client hints sites asked for
    this.onPdf = opts.onPdf || null;   // (tab, url) -> true: shown by main/pdf.js
    // the performance log (main/perf.js): the hooks' time on the main thread
    const perf = opts.perf;
    this.timed = perf ? (name, fn) => perf.wrap(name, fn) : (name, fn) => fn;
    this.blocker = null;
    this.sessions = new Set();
    this.blocked = new Map();  // webContents id -> count on the current page
    this.lists = '';           // the lists in this.blocker ('easylist+ubo-filters')
    this.merging = new Set();  // choices of lists being merged in a worker
    // named by list set, so engines built from other lists are never loaded
    this.dir = path.join(app.getPath('userData'), `adblock-${LIST_SET}`);
    this.ipcReady = false;
    this.scriptCache = new Map();  // host name -> scriptlets
  }

  // ---- the filter engine

  // the lists turned on, in LISTS' order (the setting names those turned off)
  listsOn() {
    const off = String(this.store.settings.adblockOff).split(',');
    return IDS.filter((id) => !off.includes(id));
  }

  // One list on or off (Settings, Filter lists).
  setList(id, on) {
    if (!IDS.includes(id))
      return false;
    const want = new Set(this.listsOn());
    if (on)
      want.add(id);
    else
      want.delete(id);
    this.store.set('adblockOff', IDS.filter((x) => !want.has(x)).join(','));
    this.load();
    return true;
  }

  // For Settings: every list, where it comes from and how old it is here.
  listsView() {
    const on = this.listsOn();
    return LISTS.map((l) => ({ id: l.id, kind: l.kind, name: l.name, sub: l.sub, from: new URL(l.url).hostname, home: l.home,
      on: on.includes(l.id), at: mtime(this.listPath(l.id)) }));
  }

  // a list's newest engine: fetched here, or the one the app came with
  listPath(id) {
    const mine = listFile(this.dir, id), shipped = listFile(SHIPPED, id);
    return mtime(mine) > mtime(shipped) ? mine : shipped;
  }

  ready() {
    return !!ghostery && (!!this.blocker || mtime(listFile(SHIPPED, IDS[0])) > 0);
  }

  // The engine for the lists turned on (at start, and when they change).
  load() {
    if (!ghostery)
      return;
    if (!this.cleaned) {
      this.cleaned = true;
      // engines of older versions' lists: one of 7 MB (M2..M4.8), then one
      // per kind (up to 0.4.x)
      for (const old of ['adblock-2.bin', 'adblock-3', 'adblock-4', 'adblock-5', 'adblock-6', 'adblock-7'])
        fs.rm(path.join(app.getPath('userData'), old), { recursive: true, force: true }, () => {});
    }
    const ids = this.listsOn();
    const key = ids.join('+');
    if (!ids.length) {
      this.use(null, '');
      return;
    }
    const srcs = ids.map((id) => this.listPath(id));
    if (ids.length === 1) {
      this.read(srcs[0], key);
    } else {
      const combo = comboFile(this.dir, ids);
      if (!(mtime(combo) >= Math.max(...srcs.map(mtime)) && this.read(combo, key))) {
        if (!this.blocker)
          this.read(srcs[0], ids[0]);
        this.merge(ids, srcs, combo);
      }
    }
    if (ids.some((id) => this.old(id)) && !this.refreshTimer)
      this.refreshTimer = setTimeout(() => this.refresh(), 60000).unref();
  }

  old(id) {
    return Date.now() - mtime(this.listPath(id)) > REFRESH_MS;
  }

  read(p, key) {
    const t0 = Date.now();
    try {
      const buf = fs.readFileSync(p);
      this.use(ghostery.ElectronBlocker.deserialize(new Uint8Array(buf)), key);
      log(`ad blocker: ${key.split('+').length} lists from ${path.basename(path.dirname(p))}/${path.basename(p)} in ` +
          `${Date.now() - t0} ms (${Math.round(buf.length / 1024)} kB, ${Math.round((Date.now() - mtime(p)) / 86400000)} days old)`);
      return true;
    } catch (e) {
      log(`ad blocker: ${p}: ${e.message}`);
      return false;
    }
  }

  use(blocker, key) {
    this.blocker = blocker;
    this.lists = key;
    this.scriptCache.clear();
  }

  merge(ids, srcs, out) {
    const key = ids.join('+');
    if (this.merging.has(key))
      return;
    this.merging.add(key);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (e) { /* the worker says */ }
    const w = new Worker(WORKER, { workerData: { task: 'merge', from: srcs, out } });
    w.on('message', (m) => {
      if (!(m && m.ok)) {
        log(`ad blocker: merging failed: ${m && m.error}`);
        return;
      }
      log(`ad blocker: ${ids.length} lists merged in ${m.ms} ms (${Math.round(m.bytes / 1024)} kB)`);
      if (this.listsOn().join('+') === key)
        this.read(out, key);
    });
    w.on('error', (e) => log(`ad blocker: merging failed: ${e.message}`));
    w.on('exit', () => this.merging.delete(key));
  }

  // The old ones of the lists turned on, fetched from their own projects:
  // here, with Chromium's network (encrypted DNS covers it; Node's fetch in
  // the worker asked the network's DNS), in a session that keeps nothing.
  async refresh() {
    const ids = this.listsOn().filter((id) => this.old(id));
    if (this.refreshing || !ids.length || !this.store.settings.adblock)
      return;
    this.refreshing = true;
    log(`ad blocker: refreshing ${ids.length} lists in the background`);
    const ses = session.fromPartition('myoni-lists', { cache: false });
    const texts = {};
    for (const l of LISTS.filter((x) => ids.includes(x.id))) {
      try {
        texts[l.id] = await get(l.url, (u, o) => ses.fetch(u, Object.assign({ cache: 'no-store' }, o)));
      } catch (e) {
        log(`ad blocker: ${l.id} not fetched (${e.message})`);
      }
    }
    const w = new Worker(WORKER, { workerData: { task: 'build', dir: this.dir, res: path.join(SHIPPED, 'resources.json'), ids, texts } });
    w.on('message', (m) => {
      if (!(m && m.ok)) {
        log(`ad blocker: refresh failed: ${m && m.error}`);
        return;
      }
      log(`ad blocker: ${m.done.length} lists refreshed (${m.filters} filters, ${m.ms} ms)${m.failed.length ? `; not ${m.failed.join(', ')}` : ''}`);
      if (m.done.length)
        this.load();
    });
    w.on('error', (e) => log(`ad blocker: refresh failed: ${e.message}`));
    w.on('exit', () => { this.refreshing = false; });
  }

  on() {
    return !!(this.blocker && this.store.settings.adblock);
  }

  // ---- per session

  // "Videos start: After a tap" has site exceptions: the page menu's
  // "Videos start here" (a site permission, autoplay allowed), for the top
  // page's site and its frames; normal tabs only (a private tab reads no
  // stored answers).
  autoplayHere(e, url) {
    const t = this.tabOf ? this.tabOf(e.sender) : null;
    if (!t || t.priv)
      return false;
    let top = url;
    try {
      if (e.senderFrame && e.senderFrame.parent && e.senderFrame.top)
        top = e.senderFrame.top.url;
      const o = new URL(top);
      return /^https?:$/.test(o.protocol) && this.store.perm(o.origin, 'autoplay') === true;
    } catch (err) {
      return false;
    }
  }

  attach(s, { priv } = {}) {
    if (this.sessions.has(s))
      return;
    this.sessions.add(s);
    const hints = new identity.Hints();
    this.hints.set(s, hints);
    if (ghostery) {
      // Cosmetic filters: Ghostery's own preload asks for them per frame.
      s.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
      if (!this.ipcReady) {
        this.ipcReady = true;
        ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', this.timed('cosmetic', (e, url, msg) => this.cosmetics(e, url, msg)));
        // (each frame's one synchronous call at its start: the scriptlets, and
        // whether videos wait for a tap, Settings, Performance: preload/page.js)
        ipcMain.on('page:scriptlets', this.timed('scriptlets', (e, url) => {
          e.returnValue = { scripts: this.scriptlets(url), autoplay: this.store.settings.autoplay === 'tap' && !this.autoplayHere(e, url) ? 'tap' : 'auto' };
        }));
        ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', () =>
          this.on() ? this.blocker.config.enableMutationObserver : false);
      }
    }

    s.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, this.timed('request', (d, cb) => {
      const up = this.upgrade(d);
      if (up)
        return cb({ redirectURL: up });
      if (d.resourceType === 'mainFrame' && d.webContentsId)
        this.blocked.set(d.webContentsId, 0);
      if (!this.on() || !/^(https?|wss?):/i.test(d.url) || (this.store.settings.botChecks && botCheck(d.url)))
        return cb({});
      this.blocker.onBeforeRequest(d, (r) => {
        if (r && (r.cancel || r.redirectURL) && d.webContentsId)
          this.blocked.set(d.webContentsId, (this.blocked.get(d.webContentsId) || 0) + 1);
        cb(r || {});
      });
    }));

    s.webRequest.onBeforeSendHeaders(this.timed('send', (d, cb) => {
      const h = d.requestHeaders;
      const t = d.webContents ? this.tabOf(d.webContents) : null;
      // What the site is told Myoni is (main/identity.js), in every request:
      // a page's own by its address (a redirect may lead to a site told
      // something else), what it loads by the page; a service worker has no
      // tab, so by the address it comes from.
      if (/^(https?|wss?):/i.test(d.url)) {
        const page = d.resourceType === 'mainFrame';
        const get = (name) => h[Object.keys(h).find((k) => k.toLowerCase() === name)] || '';
        const kind = t ? (page ? t.identityAt(d.url) : t.identity) : this.identityOf(get('referer') || get('origin') || d.url, !!priv);
        // Chrome's three low-entropy client hints, which Electron never
        // sends, to every https site; and those the site asked for
        const ch = {};
        if (/^(https|wss):/i.test(d.url)) {
          Object.assign(ch, identity.HINTS[kind]);
          hints.add(ch, d.url, page ? '' : t ? t.url : get('referer') || get('origin'), kind);
        }
        inOrder(h, identity.UA[kind], ch);
      }
      if (this.thirdParty(d, t)) {
        for (const k of Object.keys(h))
          if (k.toLowerCase() === 'cookie')
            delete h[k];
      }
      cb({ requestHeaders: h });
    }));

    s.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, this.timed('headers', (d, cb) => {
      if (fromInside(d))
        return cb({ cancel: true });
      const t = d.webContents ? this.tabOf(d.webContents) : null;
      if (d.resourceType === 'mainFrame') {
        hints.learn(d.url, d.responseHeaders);
        // Cloudflare's check in place of the page (main/index.js refusal)
        if (t)
          t.challenged = Object.keys(d.responseHeaders || {}).some((k) => k.toLowerCase() === 'cf-mitigated');
      }
      // a tab's PDF: Myoni's viewer has it (main/pdf.js), Chromium's doesn't
      if (t && this.onPdf && isPdfResponse(d) && this.onPdf(t, d.url))
        return cb({ cancel: true });
      const strip = this.thirdParty(d, t);
      const done = (r) => {
        if (!strip)
          return cb(r || {});
        const h = (r && r.responseHeaders) || Object.assign({}, d.responseHeaders || {});
        let n = 0;
        for (const k of Object.keys(h)) {
          if (k.toLowerCase() === 'set-cookie') {
            delete h[k];
            n++;
          }
        }
        cb(n || (r && r.responseHeaders) ? { responseHeaders: h } : {});
      };
      if (this.on() && (d.resourceType === 'mainFrame' || d.resourceType === 'subFrame'))
        this.blocker.onHeadersReceived(d, done);
      else
        done({});
    }));
  }

  // The reader view's session (main/reader.js). It shows a site's own HTML,
  // so its pictures get what the page's would: blocking, by the article's
  // address (the view sends no referrer; Chromium gives them no cookies). And nothing
  // from the phone or the local network, but for an article from there:
  // Chromium asks the user before a site reaches those, the reader's page is
  // Myoni's to it.
  //   article() -> the address of the article shown
  attachReader(s, article) {
    if (this.sessions.has(s))
      return;
    this.sessions.add(s);
    const may = async (url) => {
      const u = new URL(url);
      let own = '';
      try { own = new URL(article()).host; } catch (e) { /* none open */ }
      return u.host === own || hostPublic(s, u.hostname);
    };
    s.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, this.timed('reader', (d, cb) => {
      if (!/^(https?|wss?):/i.test(d.url))
        return cb({ cancel: /^file:/i.test(d.url) });
      may(d.url).catch(() => false).then((ok) => {
        if (!ok) {
          log('reader: a picture from a local address refused');
          return cb({ cancel: true });
        }
        if (!this.on())
          return cb({});
        this.blocker.onBeforeRequest(Object.assign({}, d, { referrer: article() }), (r) => cb(r || {}));
      });
    }));
  }

  // Clear cookies and site data, the last private tab closed
  forgetHints(s) {
    if (this.hints.has(s))
      this.hints.get(s).clear();
  }

  // Element hiding for Ghostery's preload: its onInjectCosmeticFilters
  // without the scriptlets (those come from scriptlets() at document start).
  // The top page only, by its own address: insertCSS styles that one, so a
  // frame could have put another site's rules on the page around it.
  cosmetics(e, said, msg) {
    const f = e.senderFrame;
    if (!this.on() || !f || f !== e.sender.mainFrame)
      return;
    const url = f.url;
    if (msg !== undefined) {
      const list = (l) => (Array.isArray(l) ? l.filter((x) => typeof x === 'string' && x.length < 5000).slice(0, 20000) : []);
      const m = msg && typeof msg === 'object' ? msg : {};
      msg = { classes: list(m.classes), hrefs: list(m.hrefs), ids: list(m.ids), lifecycle: m.lifecycle };
    }
    const p = tldts ? tldts.parse(url) : { hostname: '', domain: '' };
    const first = msg === undefined;  // later calls bring the page's classes, ids, links
    const { active, styles } = this.blocker.getCosmeticsFilters({
      domain: p.domain || '', hostname: p.hostname || '', url,
      classes: msg && msg.classes, hrefs: msg && msg.hrefs, ids: msg && msg.ids,
      getBaseRules: first, getInjectionRules: false, getExtendedRules: false,
      getRulesFromHostname: first, getRulesFromDOM: !first,
      callerContext: { frameId: e.frameId, processId: e.processId, lifecycle: msg && msg.lifecycle },
    });
    if (active !== false && styles.length > 0)
      e.sender.insertCSS(styles, { cssOrigin: 'user' }).catch(() => { /* the page went */ });
  }

  // The scriptlets for a frame's address (the page preload, synchronously).
  scriptlets(url) {
    if (!this.on() || typeof url !== 'string' || !/^https?:/i.test(url))
      return [];
    const p = tldts ? tldts.parse(url) : null;
    const host = (p && p.hostname) || '';
    if (!host)
      return [];
    let l = this.scriptCache.get(host);
    if (!l) {
      try {
        l = this.blocker.getCosmeticsFilters({
          domain: p.domain || '', hostname: host, url,
          getBaseRules: false, getInjectionRules: true, getExtendedRules: false,
          getRulesFromHostname: true, getRulesFromDOM: false,
        }).scripts || [];
      } catch (err) {
        log(`ad blocker: scriptlets for ${host} failed: ${err.message}`);
        l = [];
      }
      this.scriptCache.set(host, l);
      if (this.scriptCache.size > 40)
        this.scriptCache.delete(this.scriptCache.keys().next().value);
    }
    return l;
  }

  // A request to another site than the tab's page (subresources and frames).
  // ---- https first (the setting httpsUpgrade), as Chrome's "HTTPS-Upgrades"
  // (which lives in Chrome's own code, not in Electron's): an http address
  // a page is opened at goes to https; if that fails (no https, a bad
  // certificate, a refused connection) or the site sends it back to http,
  // the http address loads and its host stays on http this session.
  // Local addresses stay as they are (IP addresses, localhost, .local,
  // single-word intranet names).
  upgrade(d) {
    if (!this.store.settings.httpsUpgrade || d.resourceType !== 'mainFrame' || !d.webContentsId || !/^http:/i.test(d.url))
      return null;
    let u;
    try { u = new URL(d.url); } catch (e) { return null; }
    const host = u.hostname;
    if (!host.includes('.') || /^\[|^[\d.]+$|\.(local|lan|home|internal|localhost|test|invalid)$/i.test(host) || this.httpOnly.has(host))
      return null;
    const was = this.upgrading.get(d.webContentsId);
    if (was && was.host === host && Date.now() - was.at < 30000) {
      // back to http from the https address: the site wants http
      this.upgrading.delete(d.webContentsId);
      this.httpOnly.add(host);
      log(`https: ${host} sends https back to http; http this session`);
      return null;
    }
    // a page that loads over https and then sends itself to http (a script):
    // three upgrades of a host in 10 s and it's left on http
    const now = Date.now();
    const times = (this.upgradedAt.get(host) || []).filter((x) => now - x < 10000);
    if (times.length >= 3) {
      this.httpOnly.add(host);
      log(`https: ${host} keeps going back to http; http this session`);
      return null;
    }
    times.push(now);
    this.upgradedAt.set(host, times);
    this.upgrading.set(d.webContentsId, { host, http: d.url, at: now });
    u.protocol = 'https:';
    if (u.port === '80')
      u.port = '';
    return u.href;
  }
  // A tab's page loaded (index.js): its upgrade, if any, worked.
  upgradeDone(wcId) {
    this.upgrading.delete(wcId);
  }
  // A tab's page failed to load: the http address to load instead, if the
  // failure was an upgrade's.
  upgradeFailed(wcId, url, code) {
    const was = this.upgrading.get(wcId);
    // (-20: stopped here on purpose, a PDF for Myoni's viewer or a blocked
    // page: not https failing)
    if (!was || code === -3 || code === -20)
      return null;
    let host = '';
    try { host = new URL(url).hostname; } catch (e) { /* none */ }
    if (host !== was.host || !/^https:/i.test(url))
      return null;
    this.upgrading.delete(wcId);
    this.httpOnly.add(was.host);
    log(`https: ${was.host} failed over https (${code}); http this session`);
    return was.http;
  }

  thirdParty(d, t) {
    if (this.store.settings.thirdPartyCookies || d.resourceType === 'mainFrame' || !t)
      return false;
    const top = site(t.url);
    const req = site(d.url);
    return !!(top && req && top !== req);
  }

  blockedOn(wc) {
    return this.blocked.get(wc.id) || 0;
  }
}

module.exports = { Privacy };
