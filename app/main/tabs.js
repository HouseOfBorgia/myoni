// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// tabs.js -- tabs: one sandboxed WebContentsView per tab.
//
// The manager owns the tab list and which tab is shown; index.js puts the
// shown tab's view in the window and lays it out. Events for index.js:
// navigating, visited (an address is shown: history), titled, found (find
// in page), dom-ready, fullscreen, activated, closing, changed, session. Normal tabs use the default
// (on-disk) session, private tabs an in-memory one. Normal tabs are saved to
// <userData>/session.json and reopened on the next start. Pinned tabs (normal
// ones only) stay first in the list, in the order they were pinned: the tab
// view shows them small above the rest, and its Close all leaves them.
'use strict';

const { WebContentsView, session } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const { log, cfg, WEB, topOrigin } = require('./util');
const { watchTaps } = require('./taps');
let tldts = null;
try { tldts = require('tldts-experimental'); } catch (e) { /* sites by host name then */ }
const identity = require('./identity');

const PRELOAD = path.join(__dirname, '..', 'preload', 'page.js');
const PINCH_MAX = 5;   // pinch zoom up to 5x (as preload/page.src.js)

// One site to cookies: the same scheme and registered domain.
function sameSite(a, b) {
  try {
    const x = new URL(a), y = new URL(b);
    const site = (h) => (tldts && tldts.getDomain(h, { allowPrivateDomains: true })) || h;
    return x.protocol === y.protocol && site(x.hostname) === site(y.hostname);
  } catch (e) {
    return false;
  }
}

let nextId = 1;

// Mouse events from the compositor kept from pages (Tab, before-mouse-event),
// logged in 10 s batches.
const dropped = {};
let dropTimer = null;
function reportDropped() {
  dropTimer = null;
  const l = Object.entries(dropped).map(([k, v]) => `${k} ${v}`).join(', ');
  for (const k of Object.keys(dropped))
    delete dropped[k];
  if (l)
    log(`mouse events from the compositor kept from pages: ${l}`);
}

class Tab {
  constructor(mgr, { url, priv }) {
    this.mgr = mgr;
    this.id = nextId++;
    this.priv = !!priv;
    this.title = '';
    this.url = url || 'about:blank';
    this.loading = false;
    this.crashed = false;
    this.desktop = false;
    this.pinned = false;
    this.theme = null;
    this.thumb = null;
    this.status = 0;
    this.scrolls = new Map();  // history entry ("index url") -> scroll offset, for Back
    this.restore = null;   // asleep: the history to restore when shown (sleep())
    this.closeAsk = null;  // being closed, its page asked first: { to, at } (closeAsking)
    this.typed = false;    // the user typed in this page (preload page:typed)
    this.playing = false;  // a media element is playing
    this.hiddenAt = 0;     // when it last left the screen
    this.makeView();
  }

  // The tab's view and its page (webContents), set up as Myoni's tabs are.
  // A new one when the tab wakes from sleep.
  makeView() {
    const priv = this.priv, mgr = this.mgr;
    this.view = new WebContentsView({
      webPreferences: {
        session: priv ? mgr.privateSession() : session.defaultSession,
        preload: PRELOAD,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // The preload (no Node) runs in iframes too, so text fields there get
        // the keyboard.
        nodeIntegrationInSubFrames: true,
        webviewTag: false,
        spellcheck: false,
        // Electron's alert() boxes are GTK's, which Myoni hasn't got (one
        // took Myoni down): off here, Myoni's own through the preload
        // (main/index.js page:dialog).
        disableDialogs: true,
        navigateOnDragDrop: false,
        zoomFactor: this.zoom(),
      },
    });
    this.view.setBackgroundColor('#ffffffff');
    this.wc = this.view.webContents;
    this.applyIdentity();
    // WebRTC: Electron hands pages every local address of the phone (Chrome
    // hides them behind mDNS names); only the public one, which every site
    // sees anyway
    this.wc.setWebRTCIPHandlingPolicy('default_public_interface_only');
    // the identity's DevTools agent detaches when a renderer crashes
    this.wc.debugger.on('detach', (e, reason) => {
      log(`identity: agent detached (${reason})`);
      setTimeout(() => { if (!this.wc.isDestroyed()) this.applyIdentity(); }, 0);
    });
    // Pinch zoom, up to 5x as Chrome on Android. Electron starts every tab
    // at 1-1 (no pinch). This stores the limits in the tab's web
    // preferences, which go to every renderer the tab uses (a cross-site
    // page gets a new one); the page preload sets them too. Pages' own
    // viewport limits (user-scalable=no) don't count: desktop Chromium
    // ignores the viewport tag, and pinching is the reader's way to big text.
    Promise.resolve(this.wc.setVisualZoomLevelLimits(1, PINCH_MAX)).catch((e) => log(`pinch zoom: ${e.message}`));
    this.wire();
  }

  zoom() {
    // the window's own scale (none for a desktop site), times the page zoom
    // (the setting, the site's own: main/index.js pageZoom)
    return (this.desktop ? 1 : cfg.zoom) * (this.mgr.pageZoom ? this.mgr.pageZoom(this.url, this.priv) / 100 : 1);
  }

  ensureZoom() {
    const want = this.zoom();
    if (Math.abs(this.wc.getZoomFactor() - want) > 0.01)
      this.wc.setZoomFactor(want);
  }

  wire() {
    const wc = this.wc;
    const changed = () => this.mgr.changed(this);
    // The user's last tap or key in this tab, from the browser side (a page
    // can't fake it): links for other apps need one, as Chromium's
    // transient activation (5 s).
    // (frameInput: a tap in a frame of another site doesn't show here; its
    // preload says it, page:tapped: believed for opening a tab only)
    // lastTouch: a finger put down as well, scrolling or not.
    this.lastInput = this.frameInput = this.lastTouch = 0;
    watchTaps(wc, { tap: () => { this.lastInput = Date.now(); }, touch: () => { this.lastTouch = Date.now(); } });
    wc.setWindowOpenHandler((d) => {
      // window.open and target=_blank: a new tab for a tap or key (Electron
      // has no popup blocker of its own): one each, within 5 s of it, as
      // Chromium's, and at most one per second per tab.
      const now = Date.now();
      const last = Math.max(this.lastInput, this.frameInput);
      const meant = now - last < 5000 && last > (this.openedFor || 0);
      if (this.mgr.emitOutside(this, d.url, true)) {
        /* another app's link (mailto:, tel:, ...) */
      } else if (!/^(https?|blob|about):/i.test(d.url)) {
        log(`popup refused, not a web page: ${String(d.url).split(':')[0].slice(0, 20)}:`);
      } else if (meant && now - (this.lastOpen || 0) > 1000) {
        this.lastOpen = this.openedFor = now;
        const bg = d.disposition === 'background-tab';
        // the frame that asked, if it said (else the page: its links with
        // rel=noreferrer to its own site need that site's cookies)
        const from = (d.referrer && d.referrer.url) || topOrigin(wc);
        setImmediate(() => this.mgr.create({ url: d.url, priv: this.priv, background: bg, opener: this, from }));
      } else {
        log(`popup refused${meant ? '' : ', no tap'}: ${String(d.url).slice(0, 100)}`);
        if (!meant)
          this.mgr.emit('popup-refused', this);
      }
      return { action: 'deny' };
    });
    wc.on('will-navigate', (e) => {
      if (!WEB.test(e.url)) {
        e.preventDefault();
        if (!this.mgr.emitOutside(this, e.url, true))
          log(`navigation to a non-web address refused: ${String(e.url).split(':')[0].slice(0, 20)}:`);
      }
    });
    // A page's "leave page?" (beforeunload) stopped an unload. Electron
    // cancels the step unless told otherwise; Chrome asks. Myoni's own step
    // (above, just now): asked in Myoni's dialog, Leave takes it again; the
    // page's own navigation (a tap in it): let through.
    wc.on('will-prevent-unload', (e) => {
      const now = Date.now();
      // closing this tab (closeAsking): Stay keeps it, Leave closes it
      if (this.closeAsk && now - this.closeAsk.at < 10000) {
        const to = this.closeAsk.to;
        this.closeAsk = null;
        this.mgr.emit('ask-leave', this, () => this.mgr.close(this, to));
        return;
      }
      if (now - (this.leaveOK || 0) < 3000 || !this.lastNav || now - this.lastNav.at > 2000) {
        this.leaveOK = 0;
        e.preventDefault();
        return;
      }
      this.mgr.emit('ask-leave', this, this.lastNav.fn);
    });
    // A new page shown: the last one's tap and its downloads count are its
    // own, as Chromium's activation (a download link never shows a page, so
    // its tap still counts when the download starts).
    // The count of downloads without a tap goes on when the page itself moved
    // on: one that loads itself again and again got one more each time.
    wc.on('did-navigate', () => {
      if (this.stepped || Date.now() - Math.max(this.lastInput, this.frameInput) < 5000)
        this.autoDownloads = 0;
      if (!this.fromPage)
        this.stepped = false;
      this.lastInput = this.frameInput = 0;
      this.typed = false;
      this.playing = false;
      this.reloadWhenShown = false;   // a new page has the settings of now
      this.mgr.emit('committed', this);
    });
    // what the site is told Myoni is goes with the address (main/identity.js)
    wc.on('did-redirect-navigation', (e) => {
      if (e.isMainFrame)
        this.identifyFor(e.url);
    });
    wc.on('did-start-navigation', (e) => {
      if (e.isMainFrame && !e.isSameDocument) {
        this.identifyFor(e.url);
        this.challenged = false;   // (main/privacy.js: the site answers with a check)
        // the site that sent the tab here ('': Myoni did, for the user)
        this.sentBy = e.initiator ? String(e.initiator.origin || 'null') : '';
        this.ensureZoom();
        this.mgr.emit('navigating', this, e.url);
      }
    });
    wc.on('did-start-loading', () => { this.loading = true; changed(); });
    // A load that ended with no new page (a download, an answer with nothing
    // in it): the old one is still shown, so is its address.
    wc.on('did-stop-loading', () => {
      this.loading = false;
      const shown = wc.getURL();
      if (shown && shown !== this.url && !wc.isLoading() && !this.fromPage) {
        this.url = shown;
        this.mgr.save();
      }
      if (shown && !wc.isLoading() && !this.fromPage)
        this.identifyFor(shown);
      changed();
    });
    wc.on('did-navigate', (e, url, code) => {
      if (this.fromPage && url === 'about:blank')
        return;   // on its way (loadFrom)
      this.fromPage = false;
      this.url = url;
      this.status = code;
      this.crashed = false;
      this.theme = null;
      this.dropBlank();
      this.ensureZoom();
      changed();
      this.mgr.save();
      this.mgr.emit('visited', this);
    });
    wc.on('did-navigate-in-page', (e, url, isMain) => {
      if (isMain) {
        this.url = url;
        changed();
        this.mgr.save();
        this.mgr.emit('visited', this);
      }
    });
    wc.on('page-title-updated', (e, title) => {
      if (this.pdf)
        return;   // the PDF's title (main/pdf.js), not the blocked page's under it
      this.title = title;
      changed();
      this.mgr.emit('titled', this);
    });
    wc.on('found-in-page', (e, r) => this.mgr.emit('found', this, r));
    wc.on('page-favicon-updated', (e, urls) => this.mgr.emit('favicons', this, urls));
    wc.on('did-change-theme-color', (e, color) => { this.theme = color || null; changed(); });
    wc.on('dom-ready', () => this.mgr.emit('dom-ready', this));
    wc.on('did-finish-load', () => {
      log(`load end tab=${this.id} status=${this.status} url=${wc.getURL().slice(0, 120)}`);
    });
    wc.on('did-fail-load', (e, code, desc, url, isMain) => {
      if (isMain && code !== -3) {  // -3: replaced by a newer navigation
        log(`load error tab=${this.id} ${code} ${desc} url=${String(url).slice(0, 120)}`);
        // an https upgrade that failed: the http address (main/privacy.js)
        const back = this.mgr.httpsFailed ? this.mgr.httpsFailed(this, url, code) : null;
        if (back) {
          // (the same step again: still the page's, if it was one)
          const by = this.sentBy, stepped = this.stepped;
          setImmediate(() => {
            if (wc.isDestroyed())
              return;
            if (by)
              this.loadFrom(back, by);
            else
              this.load(back);
            this.stepped = stepped;
          });
        }
      }
    });
    wc.on('did-navigate', () => {
      if (this.mgr.httpsDone)
        this.mgr.httpsDone(this);
    });
    wc.on('render-process-gone', (e, d) => {
      log(`render process gone: tab=${this.id} reason=${d.reason} exitCode=${d.exitCode}`);
      if (d.reason !== 'clean-exit') {
        this.crashed = true;
        this.loading = false;
        changed();
      }
    });
    // A phone: pages get taps (Chromium makes their mouse events itself),
    // not mouse events from the compositor. A pointer resting where the
    // finger last was made elements under it look hovered as the page
    // scrolled past. The wheel still passes; MYONI_MOUSE=1 lets all through.
    wc.on('before-mouse-event', (e, m) => {
      if (cfg.mouse || !m || m.type === 'mouseWheel')
        return;
      e.preventDefault();
      dropped[m.type] = (dropped[m.type] || 0) + 1;
      if (!dropTimer)
        dropTimer = setTimeout(reportDropped, 10000);
    });
    wc.on('enter-html-full-screen', () => this.mgr.emit('fullscreen', this, true));
    wc.on('leave-html-full-screen', () => this.mgr.emit('fullscreen', this, false));
    wc.on('media-started-playing', () => {
      log(`media started playing tab=${this.id}`);
      this.playing = true;
      this.mgr.emit('media', this, true);
    });
    wc.on('media-paused', () => {
      log(`media paused tab=${this.id}`);
      this.playing = false;
      this.mgr.emit('media', this, false);
    });
    wc.on('console-message', (e) => {
      if (cfg.verbose && typeof e.message === 'string')
        process.stderr.write(`[console] tab=${this.id} ${e.message.slice(0, 300)}\n`);
    });
  }

  // A new tab's address that a page of another site gave (from: its address).
  // loadURL() is the user's own typing to Chromium: the site would get its
  // SameSite=Strict cookies and "Sec-Fetch-Site: none", so any site could
  // send the user to an address that acts for them. A step from a blank page
  // is a link from another site.
  loadFrom(url, from) {
    if (!/^https?:/i.test(url) || sameSite(url, from))
      return this.load(url);
    this.load('about:blank');
    this.fromPage = true;
    this.url = url;
    this.lastNav = { fn: () => this.loadFrom(url, from), at: Date.now() };
    const wc = this.wc;
    const go = () => {
      const on = this.fromPage && this.url === url && !wc.isDestroyed();
      if (on && wc.getURL() !== 'about:blank')
        return;   // the page before it, still loading
      wc.removeListener('dom-ready', go);
      if (on)
        wc.executeJavaScript(`location.replace(${JSON.stringify(url)})`).catch(() => { /* left */ });
    };
    wc.on('dom-ready', go);
  }

  load(url) {
    this.fromPage = false;
    this.stepped = true;   // the user's step, not the page's
    this.lastNav = { fn: () => this.load(url), at: Date.now() };
    this.url = url;
    this.crashed = false;
    this.wc.loadURL(url).catch(() => { /* reported by did-fail-load */ });
  }

  // Myoni's own steps (address bar, Back, Forward, Reload): remembered for a
  // moment, so when a page's "leave page?" handler stops one, Myoni can ask
  // and take the step again (main/index.js askLeave).
  nav(fn) {
    this.stepped = true;
    this.lastNav = { fn, at: Date.now() };
    fn();
  }

  // What the tab tells the site at url it is (main/identity.js): "Desktop
  // site", or what the site's choice and the setting say
  identityAt(url) {
    return this.desktop ? 'desktop' : this.mgr.identityKind(url, this.priv);
  }

  applyIdentity() {
    this.identity = this.identityAt(this.url);
    identity.apply(this.wc, this.identity);
  }

  // on the way to url
  identifyFor(url) {
    const k = this.identityAt(url);
    if (k === this.identity || this.wc.isDestroyed())
      return;
    this.identity = k;
    identity.apply(this.wc, k, true);
  }

  setDesktop(on) {
    this.desktop = !!on;
    this.applyIdentity();
    this.ensureZoom();
    this.nav(() => this.wc.reload());
  }

  // The top of the page, for the tab grid (and the cover until it has its
  // own), taken while the tab is still shown. The grid's large covers and
  // the app cover show about a width's height of it (ui/bar.css .card),
  // the large covers 462 px wide on the phone: 480 px wide, 1.1 widths high.
  snapshot() {
    if (this.wc.isDestroyed() || this.url === 'about:blank')
      return Promise.resolve();
    // (what shows: Myoni's PDF view over the tab, main/pdf.js)
    const src = (this.mgr.shown && this.mgr.shown(this)) || this.wc;
    return src.capturePage().then((img) => {
      if (img.isEmpty())
        return;
      const { width, height } = img.getSize();
      const top = img.crop({ x: 0, y: 0, width, height: Math.min(height, Math.round(width * 1.1)) });
      this.thumb = 'data:image/jpeg;base64,' +
        top.resize({ width: Math.min(480, width), quality: 'good' }).toJPEG(75).toString('base64');
    }).catch(() => {});
  }

  destroy() {
    if (!this.wc.isDestroyed())
      this.wc.close();
  }

  // Tab sleeping (main/index.js decides which, Settings, Performance): the
  // page closes, its renderer's memory goes; the tab keeps its history
  // (entries with each page's state: scroll position, form fields) and gets
  // a new, empty page, which starts no renderer until it loads. Shown again,
  // wake() restores the history, as Chrome brings back a discarded tab.
  sleep() {
    const old = this.view;
    const h = this.history();
    if (!h)
      return false;
    this.restore = h;
    this.makeView();
    old.webContents.close();
    return true;
  }

  // A new tab's empty page, once a page is over it (the speed dial, the
  // address bar): not a page to go back to.
  dropBlank() {
    try {
      const h = this.wc.navigationHistory;
      if (h.getActiveIndex() > 0 && (h.getEntryAtIndex(0) || {}).url === 'about:blank')
        h.removeEntryAtIndex(0);
    } catch (e) { /* stays */ }
  }

  // Its back/forward list, each page's state in it: { entries, index }, or null.
  history() {
    if (this.restore)
      return this.restore;
    try {
      const h = this.wc.navigationHistory;
      const entries = h.getAllEntries(), index = h.getActiveIndex();
      return index >= 0 && index < entries.length ? { entries, index } : null;
    } catch (e) {   // its page went
      return null;
    }
  }

  wake() {
    const r = this.restore;
    this.restore = null;
    if (!r)
      return;
    this.stepped = true;
    this.lastNav = { fn: () => this.load(r.entries[r.index].url), at: Date.now() };
    Promise.resolve(this.wc.navigationHistory.restore(r)).catch((e) => {
      log(`tab ${this.id}: history not restored (${e.message}), loading its address`);
      this.load(r.entries[r.index].url);
    });
  }

  info() {
    return {
      id: this.id,
      url: this.url,
      title: this.title,
      priv: this.priv,
      pinned: this.pinned,
      asleep: !!this.restore,
      thumb: this.thumb,
      active: this.mgr.active === this,
    };
  }
}

const CLOSED_MAX = 20;

class TabManager extends EventEmitter {
  constructor(userData) {
    super();
    this.tabs = [];
    this.active = null;
    this.file = path.join(userData, 'session.json');
    this.saveTimer = null;
    this.privSession = null;
    this.closed = [];      // recently closed tabs, the last first (keepClosed)
    this.closedId = 0;
  }

  // what the site at url is told (index.js sets identityOf)
  identityKind(url, priv) {
    return this.identityOf ? this.identityOf(url, priv) : 'android';
  }

  // A link for another app (mailto:, tel:, ...): true if it is one. The
  // 'outside' listener decides (main/lipstick.js); at most one a second.
  // fromPage: the page asked (window.open, a navigation), so only within 5 s
  // of the user's tap or key in it, one each; otherwise refused (and still
  // true: handled).
  emitOutside(t, url, fromPage) {
    if (!this.outsideTest || !this.outsideTest(url))
      return false;
    const now = Date.now();
    if (fromPage && !(t && now - (t.lastInput || 0) < 5000 && t.lastInput > (t.outsideFor || 0))) {
      log(`link for another app refused, no tap: ${String(url).split(':')[0]}:`);
      return true;
    }
    if (fromPage)
      t.outsideFor = now;   // (one for a tap)
    if (now - (this.lastOutside || 0) > 1000) {
      this.lastOutside = now;
      this.emit('outside', t, String(url));
    }
    return true;
  }

  privateSession() {
    if (!this.privSession) {
      // No "persist:" prefix: in memory, gone when Myoni closes.
      this.privSession = session.fromPartition('myoni-private');
      this.emit('session', this.privSession);
    }
    return this.privSession;
  }

  // lazy: keep the address, load it only when the tab is first shown
  // (restored background tabs).
  // from: the page's address when a page chose this one, not the user
  // place: its place among the tabs (one brought back).
  create({ url, priv, background, opener, lazy, pinned, from, place } = {}) {
    const t = new Tab(this, { url, priv });
    // Back on a tab a link opened, before its first page, closes it and
    // returns to the page that opened it (as on Android).
    t.opener = opener || null;
    t.pinned = !!pinned && !t.priv;
    const pins = this.pinnedCount();
    let at = opener ? this.tabs.indexOf(opener) + 1 : 0;
    if (at <= 0)
      at = Number.isInteger(place) ? Math.min(place, this.tabs.length) : this.tabs.length;
    this.tabs.splice(t.pinned ? Math.min(at, pins) : Math.max(at, pins), 0, t);
    log(`tab ${t.id} opened${priv ? ' (private)' : ''}${background ? ' in the background' : ''}`);
    if (background && this.active)
      t.hiddenAt = Date.now();
    if (lazy && url)
      t.pending = url;
    else if (from !== undefined)
      t.loadFrom(url, from);
    else
      t.load(url || 'about:blank');
    if (!background || !this.active)
      this.activate(t);
    else
      this.changed(t);
    this.save();
    return t;
  }

  activate(t) {
    if (!t || t === this.active)
      return;
    const old = this.active;
    const show = () => {
      if (t.wc.isDestroyed())
        return;
      this.active = t;
      if (old && old !== t)
        old.hiddenAt = Date.now();
      if (t.restore) {
        t.wake();
        t.pending = null;
      } else if (t.pending) {
        t.load(t.pending);
        t.pending = null;
      }
      this.emit('activated', t, old);
      this.changed(t);
    };
    // Take the old tab's picture before it leaves the screen.
    if (old && !old.wc.isDestroyed())
      old.snapshot().finally(show);
    else
      show();
  }

  pinnedCount() {
    let n = 0;
    while (n < this.tabs.length && this.tabs[n].pinned)
      n++;
    return n;
  }

  // Pinned: to the end of the pinned tabs; unpinned: to the first place
  // after them. Private tabs aren't pinned (they aren't kept).
  pin(t, on) {
    on = !!on && !t.priv;
    const i = this.tabs.indexOf(t);
    if (i < 0 || t.pinned === on)
      return;
    this.tabs.splice(i, 1);
    const pins = this.pinnedCount();
    t.pinned = on;
    this.tabs.splice(pins, 0, t);
    log(`tab ${t.id} ${on ? 'pinned' : 'unpinned'}`);
    this.changed(t);
    this.save();
  }

  // The tab Back returns to from t's first page (see create), or null.
  openerOf(t) {
    const o = t && t.opener;
    return o && this.tabs.includes(o) && !o.wc.isDestroyed() ? o : null;
  }

  // Closing the shown tab as Chrome does, its page's "leave page?" first
  // (the audit: Myoni closed it at once): Electron's close() with
  // waitForBeforeUnload runs the page's beforeunload; a page that objects
  // (after a tap in it: Chromium's rule) gets Myoni's Stay/Leave (the tab's
  // will-prevent-unload, ask-leave); otherwise its page closes, and the tab
  // with it. Tabs closed from the tab view go at once (as Chrome on Android
  // closes them from its tab switcher), as do asleep or crashed ones.
  closeAsking(t, to) {
    if (!t || !this.tabs.includes(t))
      return;
    if (t.wc.isDestroyed() || t.restore || t.crashed)
      return this.close(t, to);
    if (t.closeAsk && Date.now() - t.closeAsk.at < 10000)
      return;   // asking already
    const wc = t.wc;
    t.closeAsk = { to, at: Date.now() };
    t.closeHistory = t.history();   // (its page is gone when close() comes)
    wc.once('destroyed', () => {
      if (t.closeAsk && t.wc === wc && this.tabs.includes(t)) {
        const back = t.closeAsk.to;
        t.closeAsk = null;
        this.close(t, back);
      }
    });
    wc.close({ waitForBeforeUnload: true });
  }

  // to: the tab to show if t was on the screen (Back to the opener).
  close(t, to) {
    const i = this.tabs.indexOf(t);
    if (i < 0)
      return;
    this.keepClosed(t, i);
    this.tabs.splice(i, 1);
    log(`tab ${t.id} closed${to ? `, back to tab ${to.id}` : ''}`);
    for (const x of this.tabs)
      if (x.opener === t) {
        x.opener = null;
        this.emit('opener-gone', x);
      }
    this.emit('closing', t);
    if (this.active === t) {
      this.active = null;
      // Prefer a neighbour of the same kind (private stays private).
      const next = (to && this.tabs.includes(to) && to) ||
        this.tabs.slice(i).concat(this.tabs.slice(0, i).reverse())
        .find((x) => x.priv === t.priv) || this.tabs[Math.min(i, this.tabs.length - 1)];
      if (next)
        this.activate(next);
      else
        this.create({});
    }
    t.destroy();
    // The last private tab: its cookies, storage and cache go now, not when
    // Myoni closes (the in-memory session lives as long as Myoni otherwise).
    if (t.priv && this.privSession && !this.tabs.some((x) => x.priv)) {
      const s = this.privSession;
      Promise.all([s.clearStorageData(), s.clearCache(), s.clearAuthCache()]).catch(() => {});
      log('last private tab closed: its data cleared');
      this.emit('private-ended');
    }
    this.changed(null);
    this.save();
  }

  // Recently closed tabs (the tab view's pull-down menu): in memory only,
  // until Myoni closes or the history is cleared; private tabs never.
  keepClosed(t, place) {
    const url = t.pending || t.url;
    if (t.priv || !/^https?:/i.test(url))
      return;
    this.closed.unshift({ id: ++this.closedId, url, title: t.title, pinned: t.pinned, place, at: Date.now(),
                          history: t.history() || t.closeHistory || null });
    this.closed.length = Math.min(this.closed.length, CLOSED_MAX);
  }

  closedList() {
    return this.closed.map(({ id, url, title, at }) => ({ id, url, title, at }));
  }

  // url: only the tabs closed on that page
  forgetClosed(url) {
    this.closed = url === undefined ? [] : this.closed.filter((c) => c.url !== url);
    this.changed(null);
  }

  // Brought back where it was, with its history (wake, as from sleep).
  reopen(id) {
    const i = this.closed.findIndex((c) => c.id === id);
    if (i < 0)
      return;
    const c = this.closed.splice(i, 1)[0];
    const t = this.create({ url: c.url, background: true, lazy: true, pinned: c.pinned, place: c.place });
    t.title = c.title;
    t.restore = c.history;
    this.activate(t);
  }

  byWebContents(wc) {
    return this.tabs.find((t) => t.wc === wc) || null;
  }

  byId(id) {
    return this.tabs.find((t) => t.id === id) || null;
  }

  changed(t) {
    this.emit('changed', t);
  }

  // ---- session restore (normal tabs only)

  save() {
    if (this.saveTimer)
      return;
    this.saveTimer = setTimeout(() => this.saveNow(), 1000);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const list = this.tabs.filter((t) => !t.priv && (t.pending || t.url) !== 'about:blank');
    const data = {
      tabs: list.map((t) => ({ url: t.pending || t.url, title: t.title, ...(t.pinned ? { pinned: true } : {}) })),
      active: list.indexOf(this.active),
    };
    try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(data));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (e) {
      log(`session save failed: ${e.message}`);
    }
  }

  restore() {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      return false;
    }
    const list = (data && Array.isArray(data.tabs) ? data.tabs : [])
      .filter((x) => x && typeof x.url === 'string' && WEB.test(x.url)).slice(0, 50);
    if (!list.length)
      return false;
    const act = Math.min(Math.max(data.active | 0, 0), list.length - 1);
    list.forEach((x, i) => {
      const t = this.create({ url: x.url, background: i !== act, lazy: i !== act, pinned: x.pinned === true });
      t.title = typeof x.title === 'string' ? x.title : '';
    });
    log(`session restored: ${list.length} tabs`);
    return true;
  }
}

module.exports = { TabManager };
