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
// The filter engine ships with the app, compiled on the PC at build time
// (tools/adblock-engine.mjs -> resources/app/adblock.bin), so the phone only
// loads it. A copy in <userData>/adblock.bin is refreshed in a worker thread
// (main/adblock-worker.js) once it is a week old.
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

const SHIPPED = path.join(__dirname, '..', 'adblock.bin');
const REFRESH_MS = 7 * 24 * 3600 * 1000;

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
    // named by list set, so a copy built from other lists is never loaded
    this.cachePath = path.join(app.getPath('userData'), `adblock-${require('./adblock-worker').LIST_SET}.bin`);
    this.ipcReady = false;
    this.scriptCache = new Map();  // host name -> scriptlets
  }

  // ---- the filter engine

  load() {
    if (!ghostery)
      return;
    const t0 = Date.now();
    for (const p of [this.cachePath, SHIPPED]) {
      try {
        const buf = fs.readFileSync(p);
        this.blocker = ghostery.ElectronBlocker.deserialize(new Uint8Array(buf));
        this.scriptCache.clear();
        const age = Date.now() - fs.statSync(p).mtimeMs;
        log(`ad blocker: ${path.basename(path.dirname(p))}/${path.basename(p)} loaded in ` +
            `${Date.now() - t0} ms (${Math.round(buf.length / 1024)} kB, ${Math.round(age / 86400000)} days old)`);
        if (age > REFRESH_MS)
          setTimeout(() => this.refresh(), 60000).unref();
        return;
      } catch (e) {
        if (p === SHIPPED)
          log(`ad blocker: no engine (${e.message})`);
      }
    }
  }

  refresh() {
    if (this.refreshing)
      return;
    this.refreshing = true;
    log('ad blocker: refreshing the lists in the background');
    const w = new Worker(path.join(__dirname, 'adblock-worker.js'), { workerData: { out: this.cachePath } });
    w.on('message', (m) => {
      if (m && m.ok) {
        log(`ad blocker: lists refreshed (${m.filters} filters, ${m.ms} ms)`);
        try {
          this.blocker = ghostery.ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(this.cachePath)));
          this.scriptCache.clear();
        } catch (e) {
          log(`ad blocker: new engine unreadable: ${e.message}`);
        }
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
