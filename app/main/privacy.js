// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// privacy.js -- what Myoni does to requests, per session:
//   - ad and tracker blocking, annoyances hidden: Ghostery's adblocker
//     (MPL-2.0), with the lists of its "full" preset (EasyList, EasyPrivacy,
//     uBlock filters, uBlock annoyances) less the cookie-banner ones (cookie
//     pop-ups are answered by main/consent.js instead);
//   - third-party cookies: none sent, none stored;
//   - client hints that say "phone" (unless the tab is in desktop mode).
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
// (main/adblock-worker.js, one per kind of list: ads, trackers, annoyances,
// in resources/app/adblock/), so the phone only loads them. The kinds turned
// on (settings) are merged into one engine in a worker thread and kept in
// <userData>/adblock-<list set>/; until then the first kind serves alone.
// The lists are fetched again there, in a worker, once they are a week old.
'use strict';

const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { log } = require('./util');

let ghostery = null;
try {
  ghostery = require('@ghostery/adblocker-electron');
} catch (e) {
  log(`ad blocker not available: ${e.message}`);
}
let tldts = null;
try {
  tldts = require('tldts-experimental');
} catch (e) { /* third-party test falls back to host names */ }

const { LIST_SET, KINDS, kindFile, comboFile } = require('./adblock-worker');
const SHIPPED = path.join(__dirname, '..', 'adblock');
const WORKER = path.join(__dirname, 'adblock-worker.js');
const REFRESH_MS = 7 * 24 * 3600 * 1000;
// the setting for each kind (main/store.js)
const KIND_KEY = { ads: 'adblockAds', trackers: 'adblockTrackers', annoyances: 'adblockAnnoyances' };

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

class Privacy {
  // opts: store (settings), tabOf(webContents) -> tab or null
  constructor(opts) {
    this.store = opts.store;
    this.tabOf = opts.tabOf;
    this.blocker = null;
    this.sessions = new Set();
    this.blocked = new Map();  // webContents id -> count on the current page
    this.kinds = '';           // the kinds in this.blocker ('ads+trackers')
    this.merging = new Set();  // kinds being merged in a worker
    // named by list set, so engines built from other lists are never loaded
    this.dir = path.join(app.getPath('userData'), `adblock-${LIST_SET}`);
    this.ipcReady = false;
    this.scriptCache = new Map();  // host name -> scriptlets
  }

  // ---- the filter engine

  kindsOn() {
    return KINDS.filter((k) => this.store.settings[KIND_KEY[k]] !== false);
  }

  // a kind's newest engine: fetched here, or the one the app came with
  kindPath(k) {
    const mine = kindFile(this.dir, k), shipped = kindFile(SHIPPED, k);
    return mtime(mine) > mtime(shipped) ? mine : shipped;
  }

  ready() {
    return !!ghostery && (!!this.blocker || mtime(kindFile(SHIPPED, 'ads')) > 0);
  }

  // The engine for the kinds turned on (at start, and when they change).
  load() {
    if (!ghostery)
      return;
    if (!this.cleaned) {
      this.cleaned = true;
      // list set 2's single engine (M2..M4.8), 7 MB
      fs.rm(path.join(app.getPath('userData'), 'adblock-2.bin'), { force: true }, () => {});
    }
    const kinds = this.kindsOn();
    const key = kinds.join('+');
    if (!kinds.length) {
      this.use(null, '');
      return;
    }
    const srcs = kinds.map((k) => this.kindPath(k));
    if (kinds.length === 1) {
      this.read(srcs[0], key);
    } else {
      const combo = comboFile(this.dir, kinds);
      if (!(mtime(combo) >= Math.max(...srcs.map(mtime)) && this.read(combo, key))) {
        // for now the first kind alone (ads, the most of it)
        if (this.kinds !== key)
          this.read(srcs[0], kinds[0]);
        this.merge(kinds, srcs, combo);
      }
    }
    const age = Date.now() - mtime(this.kindPath('ads'));
    if (age > REFRESH_MS && !this.refreshTimer)
      this.refreshTimer = setTimeout(() => this.refresh(), 60000).unref();
  }

  read(p, key) {
    const t0 = Date.now();
    try {
      const buf = fs.readFileSync(p);
      this.use(ghostery.ElectronBlocker.deserialize(new Uint8Array(buf)), key);
      log(`ad blocker: ${key} from ${path.basename(path.dirname(p))}/${path.basename(p)} in ` +
          `${Date.now() - t0} ms (${Math.round(buf.length / 1024)} kB, ${Math.round((Date.now() - mtime(p)) / 86400000)} days old)`);
      return true;
    } catch (e) {
      log(`ad blocker: ${p}: ${e.message}`);
      return false;
    }
  }

  use(blocker, key) {
    this.blocker = blocker;
    this.kinds = key;
    this.scriptCache.clear();
  }

  merge(kinds, srcs, out) {
    const key = kinds.join('+');
    if (this.merging.has(key))
      return;
    this.merging.add(key);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
    } catch (e) { /* the worker says */ }
    const w = new Worker(WORKER, { workerData: { task: 'merge', from: srcs, out } });
    w.on('message', (m) => {
      if (!(m && m.ok)) {
        log(`ad blocker: merging ${key} failed: ${m && m.error}`);
        return;
      }
      log(`ad blocker: ${key} merged in ${m.ms} ms (${Math.round(m.bytes / 1024)} kB)`);
      if (this.kindsOn().join('+') === key)
        this.read(out, key);
    });
    w.on('error', (e) => log(`ad blocker: merging ${key} failed: ${e.message}`));
    w.on('exit', () => this.merging.delete(key));
  }

  refresh() {
    if (this.refreshing)
      return;
    this.refreshing = true;
    log('ad blocker: refreshing the lists in the background');
    const w = new Worker(WORKER, { workerData: { task: 'build', dir: this.dir } });
    w.on('message', (m) => {
      if (m && m.ok) {
        log(`ad blocker: lists refreshed (${m.filters} filters, ${m.ms} ms)`);
        this.load();
      } else {
        log(`ad blocker: refresh failed: ${m && m.error}`);
      }
    });
    w.on('error', (e) => log(`ad blocker: refresh failed: ${e.message}`));
    w.on('exit', () => { this.refreshing = false; });
  }

  on() {
    return !!(this.blocker && this.store.settings.adblock);
  }

  // ---- per session

  attach(s, { priv } = {}) {
    if (this.sessions.has(s))
      return;
    this.sessions.add(s);
    if (ghostery) {
      // Cosmetic filters: Ghostery's own preload asks for them per frame.
      s.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
      if (!this.ipcReady) {
        this.ipcReady = true;
        ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (e, url, msg) => this.cosmetics(e, url, msg));
        ipcMain.on('page:scriptlets', (e, url) => { e.returnValue = this.scriptlets(url); });
        ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', () =>
          this.on() ? this.blocker.config.enableMutationObserver : false);
      }
    }

    s.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
      if (d.resourceType === 'mainFrame' && d.webContentsId)
        this.blocked.set(d.webContentsId, 0);
      if (!this.on() || !/^(https?|wss?):/i.test(d.url))
        return cb({});
      this.blocker.onBeforeRequest(d, (r) => {
        if (r && (r.cancel || r.redirectURL) && d.webContentsId)
          this.blocked.set(d.webContentsId, (this.blocked.get(d.webContentsId) || 0) + 1);
        cb(r || {});
      });
    });

    s.webRequest.onBeforeSendHeaders((d, cb) => {
      const h = d.requestHeaders;
      const t = d.webContents ? this.tabOf(d.webContents) : null;
      if (!(t && t.desktop)) {
        for (const k of Object.keys(h)) {
          const l = k.toLowerCase();
          if (l === 'sec-ch-ua-mobile') { delete h[k]; h['Sec-CH-UA-Mobile'] = '?1'; }
          else if (l === 'sec-ch-ua-platform') { delete h[k]; h['Sec-CH-UA-Platform'] = '"Android"'; }
        }
      }
      if (this.thirdParty(d, t)) {
        for (const k of Object.keys(h))
          if (k.toLowerCase() === 'cookie')
            delete h[k];
      }
      cb({ requestHeaders: h });
    });

    s.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => {
      const t = d.webContents ? this.tabOf(d.webContents) : null;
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
    });
  }

  // Element hiding for Ghostery's preload: its onInjectCosmeticFilters
  // without the scriptlets (those come from scriptlets() at document start).
  cosmetics(e, url, msg) {
    if (!this.on() || typeof url !== 'string')
      return;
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
      e.sender.insertCSS(styles, { cssOrigin: 'user' });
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
