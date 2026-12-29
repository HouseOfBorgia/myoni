// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// pdf.js -- Myoni's PDF viewer: a tab whose page is a PDF shows it in a view
// of its own over the tab (as the reader view), drawn by Mozilla's PDF.js
// (app/vendor/pdfjs): pages to fit the width, pinch zoom, a page counter,
// links. (Chromium's own viewer isn't on in Myoni: a PDF was a download.)
// One it can't show (a password, broken) is saved instead, from its message or
// the menu (Download PDF), for Sailfish's Documents.
//
// How: main/privacy.js stops a tab's PDF at its response headers (the tab
// keeps the address, so Back, reload, bookmarks and Share go as for a page;
// under the view, Chromium's "blocked" page) and calls caught(). The view's
// page (ui/pdf.html) comes from myoni-pdf://viewer/, in a session of its own
// in memory, the only one that knows the scheme (pages can't reach it), and
// reads the document from myoni-pdf://viewer/doc/<token>: fetched here again
// with the tab's own session (its cookies, its cache), at most MAX_BYTES.
// The view is sandboxed, its CSP allows only its own scripts, and PDF.js runs
// none of the PDF's (no scripting sandbox shipped).
//
// The view is the tab's page while the tab shows the PDF: it opens again when
// the tab is shown again (at the page it was at), and goes when the tab
// navigates elsewhere or closes.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebContentsView, protocol, session } = require('electron');
const { log, displayHost, WEB } = require('./util');

const VALUES_MAX = 4e6;   // characters of filled-in form fields kept for a PDF, all together
const { watchTaps } = require('./taps');

const SCHEME = 'myoni-pdf';
const PARTITION = 'myoni-pdf';   // in memory: nothing of a document kept
const UI = path.join(__dirname, '..', 'ui');
const VENDOR = path.join(__dirname, '..', 'vendor', 'pdfjs');
const UI_FILES = new Set(['/pdf.html', '/pdf.css', '/pdf-view.js']);
const MAX_BYTES = 200 * 1024 * 1024;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf', '.icc': 'application/octet-stream',
};
// its own scripts and PDF.js's worker and decoders (WebAssembly); images and
// fonts PDF.js makes (blob:, data:); the inline style attributes it sets
const CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; " +
  "img-src 'self' blob: data:; font-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Before the app is ready (main/index.js).
function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  ]);
}

// Is this response a PDF to show (main/privacy.js onHeadersReceived)? The
// tab's own page (not a frame's: Chrome on Android shows none there), a GET
// that answered 200 with a PDF type and isn't meant to be saved (attachment:
// a download, as before).
function isPdfResponse(d) {
  if (d.resourceType !== 'mainFrame' || d.method !== 'GET' || d.statusCode !== 200 || !/^https?:/i.test(d.url))
    return false;
  const h = d.responseHeaders || {};
  let type = '', disp = '';
  for (const k of Object.keys(h)) {
    const v = Array.isArray(h[k]) ? h[k].join(',') : String(h[k]);
    if (k.toLowerCase() === 'content-type')
      type = v;
    else if (k.toLowerCase() === 'content-disposition')
      disp = v;
  }
  return /^\s*application\/(x-)?pdf\s*(;|$)/i.test(type) && !/^\s*attachment/i.test(disp);
}

class Pdf {
  // opts: zoom, look() -> {dark, hl}, changed() (bar state, layout),
  // link(t, url) (a link in the document: the tab goes there), shown(t),
  // password(t, wrong, cb(text|null)) (Myoni's dialog), found(t, {active,
  // matches}) (the find bar's count), save(t, name, buf) (a filled form's
  // copy to Downloads)
  constructor(opts) {
    this.opts = opts;
    this.view = null;
    this.tab = null;
    this.docs = new Map();      // token -> { url, ses }
    this.pages = new Map();     // address -> the page it was at (this run)
    this.ses = null;
  }

  isOpen(t) {
    return !!this.view && this.tab === t;
  }

  // The tab's document title, or its file name, for the bar.
  title(t) {
    if (!t || !t.pdf)
      return '';
    if (t.pdf.title)
      return t.pdf.title;
    try {
      const name = decodeURIComponent(new URL(t.pdf.url).pathname.split('/').pop() || '');
      return name || displayHost(t.pdf.url);
    } catch (e) {
      return displayHost(t.pdf.url);
    }
  }

  // The history was cleared: where each PDF was read to is part of it.
  clearHistory() {
    this.pages.clear();
  }

  // main/privacy.js: this tab's PDF was stopped at its headers. True if it
  // is to be shown here (false: let Chromium have it).
  caught(t, url) {
    if (!t || !WEB.test(url))
      return false;
    // (values: the form's fields as filled in here, kept while the tab
    // shows this load, for the view made again after a tab switch; pw: the
    // password given, in memory only, for the same)
    t.pdf = { url, title: '', pages: 0, page: (!t.priv && this.pages.get(url)) || 1, values: new Map(), pw: null };
    log(`pdf: ${displayHost(url)} in Myoni's viewer (tab=${t.id})`);
    // (the tab's navigation ends first: its error page, then the view)
    setTimeout(() => {
      if (t.pdf && t.pdf.url === url && this.opts.shown(t))
        this.opts.changed('show', t);
    }, 0);
    return true;
  }

  // The tab left its PDF (a navigation; closed): the view goes.
  forget(t) {
    if (!t || !t.pdf)
      return;
    if (this.isOpen(t))
      this.close();
    t.pdf = null;
  }

  session() {
    if (this.ses)
      return this.ses;
    const ses = session.fromPartition(PARTITION);
    ses.protocol.handle(SCHEME, (req) => this.serve(req));
    // nothing but its own files and the document (no network of its own)
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !d.url.startsWith(`${SCHEME}://viewer/`) && !/^(blob|data|devtools):/.test(d.url) }));
    ses.setPermissionRequestHandler((wc, perm, cb) => cb(false));
    this.ses = ses;
    return ses;
  }

  async serve(req) {
    let u;
    try {
      u = new URL(req.url);
    } catch (e) {
      return new Response('', { status: 400 });
    }
    if (u.host !== 'viewer')
      return new Response('', { status: 404 });
    const p = decodeURIComponent(u.pathname);
    if (p.startsWith('/doc/'))
      return this.document(p.slice(5));
    let file = null;
    if (UI_FILES.has(p)) {
      file = path.join(UI, p.slice(1));
    } else if (p.startsWith('/vendor/')) {
      const f = path.normalize(path.join(VENDOR, p.slice('/vendor/'.length)));
      if (f.startsWith(VENDOR + path.sep))
        file = f;
    }
    const type = file && TYPES[path.extname(file)];
    if (!type)
      return new Response('', { status: 404 });
    try {
      const body = await fs.promises.readFile(file);
      const headers = { 'content-type': type, 'cache-control': 'no-store' };
      if (type.startsWith('text/html'))
        headers['content-security-policy'] = CSP;
      return new Response(body, { headers });
    } catch (e) {
      return new Response('', { status: 404 });
    }
  }

  // The document, fetched with the tab's session (its cookies); at most
  // MAX_BYTES of it.
  async document(token) {
    const d = this.docs.get(token);
    if (!d)
      return new Response('', { status: 404 });
    let r;
    try {
      r = await d.ses.fetch(d.url, { credentials: 'include', redirect: 'follow' });
    } catch (e) {
      log(`pdf: fetch failed (${e.message})`);
      return new Response('', { status: 502 });
    }
    if (!r.ok || !r.body) {
      log(`pdf: fetch answered ${r.status}`);
      return new Response('', { status: r.status || 502 });
    }
    const headers = { 'content-type': 'application/pdf', 'cache-control': 'no-store' };
    const enc = r.headers.get('content-encoding');
    const len = r.headers.get('content-length');
    if ((!enc || enc === 'identity') && len && /^\d+$/.test(len)) {
      if (Number(len) > MAX_BYTES)
        return new Response('', { status: 413 });
      headers['content-length'] = len;
    }
    let n = 0;
    const cap = new TransformStream({
      transform(chunk, ctl) {
        n += chunk.byteLength;
        if (n > MAX_BYTES)
          ctl.error(new Error('too big'));
        else
          ctl.enqueue(chunk);
      },
    });
    return new Response(r.body.pipeThrough(cap), { status: 200, headers });
  }

  // The view over the tab, for the tab's PDF.
  show(t, win, bounds, above) {
    if (!t || !t.pdf)
      return;
    if (this.view)
      this.close();
    const token = crypto.randomBytes(18).toString('base64url');
    this.docs.set(token, { url: t.pdf.url, ses: t.wc.session });
    const view = new WebContentsView({
      webPreferences: {
        session: this.session(),
        preload: path.join(__dirname, '..', 'preload', 'pdf.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        disableDialogs: true,   // Electron's are GTK's (main/tabs.js)
        javascript: true,       // its own scripts only (CSP)
        zoomFactor: this.opts.zoom,
        spellcheck: false,
        backgroundThrottling: true,
      },
    });
    const wc = view.webContents;
    wc.setVisualZoomLevelLimits(1, 6).catch(() => {});   // pinch zoom
    wc.on('preload-error', (e, p, err) => log(`pdf: preload error (${err && err.message})`));
    wc.on('console-message', (e) => {
      if (e.level === 'warning' || e.level === 'error')
        log(`pdf view: ${String(e.message).slice(0, 200)}`);
    });
    wc.on('did-fail-load', (e, code, desc) => log(`pdf: view load failed (${code} ${desc})`));
    wc.on('render-process-gone', (e, d) => log(`pdf: view renderer gone (${d.reason})`));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    // A real tap on the view, from the browser side: the view's own requests
    // for a download need one (as main/tabs.js lastInput), and a filled copy
    // is taken only when Myoni has just asked for it.
    this.tapped = 0;
    this.saving = false;
    watchTaps(wc, { tap: () => { this.tapped = Date.now(); } });
    wc.on('did-finish-load', () => {
      wc.setZoomFactor(this.opts.zoom);
      wc.send('pdf:open', {
        doc: `${SCHEME}://viewer/doc/${token}`, url: t.pdf.url, host: displayHost(t.pdf.url),
        page: t.pdf.page || 1, look: this.opts.look(),
        values: Object.fromEntries(t.pdf.values), password: t.pdf.pw,
      });
    });
    this.view = view;
    this.tab = t;
    this.token = token;
    this.win = win;
    view.setBounds(bounds);
    win.contentView.addChildView(view);
    for (const v of above)
      win.contentView.addChildView(v);  // back on top
    wc.loadURL(`${SCHEME}://viewer/pdf.html`);
    this.opts.changed('shown', t);
  }

  close() {
    if (!this.view)
      return;
    const v = this.view;
    this.view = null;
    this.tab = null;
    if (this.token)
      this.docs.delete(this.token);
    this.token = null;
    try {
      this.win.contentView.removeChildView(v);
    } catch (e) { /* the window went */ }
    this.opts.changed('closed', null, v.webContents);
    if (!v.webContents.isDestroyed())
      v.webContents.close();
  }

  setBounds(b) {
    if (this.view)
      this.view.setBounds(b);
  }

  // From the view (preload/pdf.js): what the document is, where the reader
  // is in it, its links.
  message(e, ch, d) {
    const t = this.tab;
    if (!this.view || e.sender !== this.view.webContents || !t || !t.pdf)
      return;
    if (ch === 'info' && d && typeof d === 'object') {
      t.pdf.title = typeof d.title === 'string' ? d.title.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300) : '';
      t.pdf.pages = Math.max(0, Math.min(1e6, Number(d.pages) | 0));
      t.pdf.contents = !!d.contents;
      log(`pdf: ${t.pdf.pages} pages${t.pdf.contents ? ', with contents' : ''}`);
      this.opts.changed('info', t);
    } else if (ch === 'password') {
      // (answered to this view only: another may have come since)
      const view = this.view;
      this.opts.password(t, (Number(d) | 0) === 2, (text) => {
        if (this.view === view && !view.webContents.isDestroyed()) {
          if (t.pdf && text !== null)
            t.pdf.pw = text;
          view.webContents.send('pdf:password', text);
        }
      });
    } else if (ch === 'field' && d && typeof d === 'object') {
      // a form field filled in: kept (a string, true/false, the choices)
      const v = d.value;
      const ok = typeof v === 'boolean' || (typeof v === 'string' && v.length <= 100000) ||
        (Array.isArray(v) && v.length <= 1000 && v.every((x) => typeof x === 'string' && x.length <= 1000));
      const len = (x) => (typeof x === 'string' ? x.length : Array.isArray(x) ? x.reduce((n, y) => n + y.length, 0) : 1);
      if (typeof d.id !== 'string' || !/^[\w-]{1,40}$/.test(d.id) || !ok || (!t.pdf.values.has(d.id) && t.pdf.values.size >= 5000))
        return;
      // (all of them together too: the main process keeps them)
      const all = (t.pdf.valuesLen || 0) - (t.pdf.values.has(d.id) ? len(t.pdf.values.get(d.id)) : 0) + len(v);
      if (all > VALUES_MAX)
        return;
      t.pdf.valuesLen = all;
      const first = !t.pdf.values.size;
      t.pdf.values.set(d.id, v);
      if (first) {
        log('pdf: a form filled in');
        this.opts.changed('info', t);   // the menu: Save filled PDF
      }
    } else if (ch === 'saved') {
      // the filled copy (Download PDF on a filled form): to Downloads
      if (!this.saving || !(d instanceof Uint8Array) || !d.length)
        return;
      this.saving = false;
      const buf = Buffer.from(d.buffer, d.byteOffset, d.byteLength);
      if (buf.length > 300 * 1024 * 1024 || buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
        log('pdf: the filled copy was refused (not a PDF, or too big)');
        return;
      }
      this.opts.save(t, this.fileName(t), buf);
    } else if (ch === 'found' && d && typeof d === 'object') {
      this.opts.found(t, { active: Math.max(0, Number(d.active) | 0), matches: Math.max(0, Number(d.matches) | 0) });
    } else if (ch === 'page') {
      const n = Math.max(1, Math.min(t.pdf.pages || 1e6, Number(d) | 0));
      t.pdf.page = n;
      if (t.priv)
        return;   // (a private tab's stays with the tab)
      this.pages.set(t.pdf.url, n);
      if (this.pages.size > 200)
        this.pages.delete(this.pages.keys().next().value);
    } else if (ch === 'link' && typeof d === 'string' && /^https?:/i.test(d) && d.length < 100000 && Date.now() - this.tapped < 5000) {
      this.tapped = 0;   // (one a tap: a document's own script can't open tabs)
      this.opts.link(t, d);
    } else if (ch === 'error') {
      log(`pdf: the viewer couldn't show it (${String(d).slice(0, 120)})`);
    } else if (ch === 'download' && Date.now() - this.tapped < 5000) {
      this.tapped = 0;   // (one a tap)
      this.download(t);
    }
  }

  // Find in the document (the find bar; the viewer searches its text), and
  // the page menu's Contents (the viewer's list of the outline).
  find(o) {
    if (this.view && !this.view.webContents.isDestroyed())
      this.view.webContents.send('pdf:find', o);
  }

  contents(t) {
    if (this.isOpen(t) && !this.view.webContents.isDestroyed())
      this.view.webContents.send('pdf:contents');
  }

  // The tab's PDF to Downloads (the menu, the viewer's message): asked for by
  // a tap, so not counted as one the page started (main/index.js).
  download(t) {
    if (!t || !t.pdf || t.wc.isDestroyed())
      return;
    // a filled form: the viewer's copy with the values in it
    if (t.pdf.values.size && this.isOpen(t) && !this.view.webContents.isDestroyed()) {
      this.saving = true;
      this.view.webContents.send('pdf:save');
      return;
    }
    t.lastInput = Date.now();
    t.wc.downloadURL(t.pdf.url);
  }

  // A name for the filled copy: the address's file name, or the title.
  fileName(t) {
    let name = '';
    try {
      name = decodeURIComponent(new URL(t.pdf.url).pathname.split('/').pop() || '');
    } catch (e) { /* none */ }
    if (!/\.pdf$/i.test(name))
      name = (t.pdf.title || name || 'document').slice(0, 100) + '.pdf';
    return name.replace(/[\/\\\u0000-\u001f]/g, '_');
  }
}

module.exports = { Pdf, registerScheme, isPdfResponse, SCHEME };
