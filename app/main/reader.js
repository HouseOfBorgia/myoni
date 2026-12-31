// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// reader.js -- reader view: the page's article alone, in the ambience's
// colours. Mozilla's Readability (app/vendor/readability, Apache-2.0) finds
// the article inside the tab, in an isolated world of its own (the page's
// scripts don't see it). The article is shown in a view of its own over the
// page (ui/reader.html): sandboxed, its own in-memory session, no scripts of
// the page's (removed, and the view's CSP allows only its own). Links in it
// open in the tab. Back, a navigation or another tab closes it.
//
// The view's page comes from myoni-reader://view/, which only the reader's
// own sessions know (as main/pdf.js): not from file://, whose pages may read
// other files.
'use strict';

const fs = require('fs');
const path = require('path');
const { WebContentsView, session } = require('electron');
const { log, displayHost, WEB } = require('./util');

const WORLD = 1069;
const SCHEME = 'myoni-reader';
// For main/index.js to register before the app is ready. Not "secure": the
// article's http pictures would be asked for over https only.
const READER_SCHEME = { scheme: SCHEME, privileges: { standard: true } };
const UI = path.join(__dirname, '..', 'ui');
const FILES = { '/reader.html': 'text/html; charset=utf-8', '/reader.css': 'text/css', '/reader.js': 'text/javascript' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src https: http: data:; media-src https:; " +
  "font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
async function serve(req) {
  let u = null;
  try { u = new URL(req.url); } catch (e) { /* no address */ }
  const type = u && u.host === 'view' && Object.hasOwn(FILES, u.pathname) && FILES[u.pathname];
  if (!type)
    return new Response('', { status: 404 });
  try {
    const body = await fs.promises.readFile(path.join(UI, u.pathname.slice(1)));
    return new Response(body, { headers: { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': CSP } });
  } catch (e) {
    return new Response('', { status: 404 });
  }
}

const MIN_TEXT = 250;  // characters: less is no article

let source = null;
function readability() {
  if (source === null) {
    try {
      const src = fs.readFileSync(path.join(__dirname, '..', 'vendor', 'readability', 'Readability.js'), 'utf8');
      source = `(() => { const module = {}; ${src}\n; return module.exports || Readability; })()`;
    } catch (e) {
      log(`reader: Readability missing (${e.message})`);
      source = '';
    }
  }
  return source;
}

class Reader {
  // opts: zoom, look() -> {dark, colors, font}, changed() (bar state),
  // open(url, from), session(s, article): sets a session of its own up
  constructor(opts) {
    this.opts = opts;
    this.view = null;
    this.tab = null;
    this.opening = 0;
    this.wanted = null;   // the tab an article is being read from
    this.article = '';    // its address
  }

  // In memory, and private tabs' apart from the others' (pictures in the
  // cache of one told a site about the other).
  partition(priv) {
    const s = session.fromPartition(priv ? 'myoni-reader-private' : 'myoni-reader');
    if (!s.protocol.isProtocolHandled(SCHEME))
      s.protocol.handle(SCHEME, serve);
    this.opts.session(s, () => this.article);
    return s;
  }

  // The user cleared the site data, or the last private tab closed.
  clear(priv) {
    const s = this.partition(!!priv);
    Promise.all([s.clearStorageData(), s.clearCache(), s.clearAuthCache()]).catch(() => {});
  }

  // The tab's page went (or the tab): so does its article, also one that is
  // still being read.
  left(t) {
    if (this.wanted === t)
      this.opening++;
    if (this.isOpen(t))
      this.close();
  }

  isOpen(t) {
    return !!this.view && (!t || this.tab === t);
  }

  // Reads the tab's article; null if there is none.
  async extract(t) {
    const src = readability();
    if (!src)
      return null;
    const run = `(() => {
      const R = ${src};
      const doc = document.cloneNode(true);
      const a = new R(doc, { charThreshold: ${MIN_TEXT} }).parse();
      if (!a || !a.content) return null;
      return { title: String(a.title || ''), byline: String(a.byline || ''), site: String(a.siteName || ''),
               content: String(a.content), lang: String(a.lang || ''), dir: String(a.dir || ''),
               length: a.length | 0, published: String(a.publishedTime || '') };
    })()`;
    try {
      const a = await t.wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: run }], false);
      return a && a.length >= MIN_TEXT ? a : null;
    } catch (e) {
      log(`reader: ${e.message}`);
      return null;
    }
  }

  // win: the window; above: views to keep over it (the bar)
  async open(t, win, bounds, above) {
    if (this.view)
      this.close();
    const gen = ++this.opening;
    this.wanted = t;
    const url = t.url;
    const a = await this.extract(t);
    if (gen === this.opening)
      this.wanted = null;
    if (!a)
      return false;
    // while the article was read: another open, the tab closed or no
    // longer the shown one: nothing opens over the wrong page
    if (gen !== this.opening || t.wc.isDestroyed() || (this.opts.shown && !this.opts.shown(t)))
      return true;
    const view = new WebContentsView({
      webPreferences: {
        session: this.partition(t.priv),
        preload: path.join(__dirname, '..', 'preload', 'reader.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        disableDialogs: true,   // Electron's are GTK's (main/tabs.js)
        javascript: true,             // its own script only (CSP)
        zoomFactor: this.opts.zoom,
        spellcheck: false,
      },
    });
    const wc = view.webContents;
    // What the view does, in Myoni's log (its page logs nothing otherwise:
    // M2.11 on the phone showed an empty view and said nothing)
    wc.on('preload-error', (e, p, err) => log(`reader: preload error (${err && err.message})`));
    wc.on('console-message', (e) => log(`reader console: ${String(e.message).slice(0, 200)}`));
    wc.on('did-fail-load', (e, code, desc) => log(`reader: load failed (${code} ${desc})`));
    wc.on('render-process-gone', (e, d) => log(`reader: renderer gone (${d.reason})`));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler((d) => {
      if (WEB.test(d.url))
        this.opts.open(d.url, url);
      return { action: 'deny' };
    });
    wc.on('did-finish-load', () => {
      wc.setZoomFactor(this.opts.zoom);
      wc.send('reader:article', Object.assign({ url, host: displayHost(url) }, a, { look: this.opts.look() }));
      // did the article arrive? (bridge, title, paragraphs)
      setTimeout(() => {
        if (wc.isDestroyed())
          return;
        wc.executeJavaScript(`[typeof window.reader, document.getElementById('title').textContent.length,
          document.querySelectorAll('#body p').length, innerWidth + 'x' + innerHeight].join(' ')`)
          .then((r) => log(`reader view shows: bridge=${String(r).replace(/ /, ' title=').replace(/ (\d+) /, ' paragraphs=$1 size=')}`),
                (err) => log(`reader view check failed (${err.message})`));
      }, 1500);
    });
    this.view = view;
    this.tab = t;
    this.article = url;
    this.win = win;
    view.setBounds(bounds);
    win.contentView.addChildView(view);
    for (const v of above)
      win.contentView.addChildView(v);  // back on top
    wc.loadURL(`${SCHEME}://view/reader.html`).catch(() => {});   // (did-fail-load says why)
    log(`reader view: ${displayHost(url)} (${a.length} characters)`);
    this.opts.changed();
    return true;
  }

  // Theme or page colours changed while open.
  restyle() {
    if (this.view && !this.view.webContents.isDestroyed())
      this.view.webContents.send('reader:look', this.opts.look());
  }

  setBounds(b) {
    if (this.view)
      this.view.setBounds(b);
  }

  // From the reader's preload: a link tapped.
  link(e, url) {
    if (!this.view || e.sender !== this.view.webContents)
      return;
    const t = this.tab, from = this.article;
    if (WEB.test(String(url))) {
      this.close();
      t.loadFrom(String(url), from);   // (the article's link, not the user's typing)
    }
  }

  close() {
    this.opening++;
    if (!this.view)
      return;
    const v = this.view;
    this.view = null;
    this.tab = null;
    try {
      this.win.contentView.removeChildView(v);
    } catch (e) { /* the window went */ }
    if (!v.webContents.isDestroyed())
      v.webContents.close();
    this.opts.changed();
  }
}

module.exports = { Reader, READER_SCHEME };
