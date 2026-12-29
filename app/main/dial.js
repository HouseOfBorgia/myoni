// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// dial.js -- the speed dial in the address editor (ui/bar.js): sites
// pinned to it, then bookmarks, then the most visited sites (one address a
// site, the one visited most), up to MAX tiles. Each with its site's icon:
// the page's own (page-favicon-updated, normal tabs only), fetched in the
// default session, drawn at 64 px as PNG and kept in the store per origin.
// The tab view shows them too (icons()). A private tab's is fetched in its own
// session and kept with the tab only.
// An SVG, which Electron's decoder can't read, leaves the tile with a letter
// (ICO: main/ico.js).
'use strict';

const { nativeImage, session } = require('electron');
const { log } = require('./util');
const { fetchSafe } = require('./safefetch');
const { sizeOf } = require('./imgsize');
const { ico } = require('./ico');

const MAX = 20;            // tiles in all
const MAX_BOOKMARKS = 8;   // bookmarks among them
const ICON_PX = 64;
const ICON_AGE = 7 * 24 * 3600 * 1000;   // an icon is fetched again after a week
const ICON_BYTES = 256 * 1024;

const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch (e) { return ''; } };
const siteOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return ''; } };

const ICON_SIDE = 1024;    // an icon that says it is larger isn't decoded

class Dial {
  // changed(): a site's icon came
  constructor(store, changed) {
    this.store = store;
    this.changed = changed || (() => {});
    this.busy = new Set();   // origins being fetched
  }

  list() {
    const st = this.store;
    const marks = st.dialMarks();
    const hidden = new Set(marks.filter((m) => m.kind === 'hide').map((m) => m.url));
    const out = [], seen = new Set(), sites = new Set();
    const add = (url, title, kind) => {
      if (out.length >= MAX || seen.has(url) || hidden.has(url))
        return false;
      seen.add(url);
      sites.add(siteOf(url));
      const ic = st.icon(originOf(url));
      out.push({ url, title: title || '', kind, site: siteOf(url), icon: ic && ic.data ? ic.data : '' });
      return true;
    };
    for (const m of marks)
      if (m.kind === 'pin')
        add(m.url, m.title, 'pin');
    let b = 0;
    for (const r of st.bookmarks()) {
      if (b >= MAX_BOOKMARKS)
        break;
      if (add(r.url, r.title, 'bookmark'))
        b++;
    }
    for (const r of st.topVisited()) {
      if (out.length >= MAX)
        break;
      const s = siteOf(r.url);
      if (!s || sites.has(s) || !/^https?:/i.test(r.url))
        continue;
      add(r.url, r.title, 'top');
    }
    return out;
  }

  // the dial's menu: pin (with the title shown), unpin, take off (hide)
  mark(op, url, title) {
    url = String(url || '');
    if (!/^https?:/i.test(url))
      return;
    if (op === 'pin')
      this.store.dialMark(url, 'pin', String(title || '').slice(0, 300));
    else if (op === 'unpin')
      this.store.dialMark(url, null);
    else if (op === 'hide')
      this.store.dialMark(url, 'hide');
  }

  // A tab's icon for the tab view: '' if none is known
  icon(t) {
    const origin = originOf(t.url);
    if (!origin)
      return '';
    if (t.priv)
      return t.icon && t.icon.origin === origin ? t.icon.data : '';
    const ic = this.store.icon(origin);
    return (ic && ic.data) || '';
  }

  // A private tab's page named its icons: nothing of it is written anywhere
  async privateFavicons(t, urls) {
    const origin = originOf(t.url);
    if (!origin || (t.icon && t.icon.origin === origin) || !Array.isArray(urls))
      return;
    t.icon = { origin, data: '' };
    for (const u of urls.filter((x) => /^(https?:|data:image\/)/i.test(String(x))).slice(0, 4)) {
      let img = null;
      try { img = await this.decode(u, t.wc.session); } catch (e) { /* the next one */ }
      if (!t.icon || t.icon.origin !== origin || t.wc.isDestroyed())
        return;   // another site by now
      if (img) {
        t.icon.data = img;
        this.changed();
        return;
      }
    }
  }

  // A normal tab's page named its icons: the first one that reads, kept
  // for its origin unless a fresh one is already there.
  favicons(pageUrl, urls) {
    const origin = originOf(pageUrl);
    if (!origin || this.busy.has(origin) || !Array.isArray(urls) || !urls.length)
      return;
    const have = this.store.icon(origin);
    if (have && Date.now() - have.updated < ICON_AGE)
      return;
    this.busy.add(origin);
    const list = urls.filter((u) => /^(https?:|data:image\/)/i.test(String(u))).slice(0, 4);
    (async () => {
      for (const u of list) {
        try {
          const img = await this.decode(u);
          if (img) {
            this.store.setIcon(origin, img);
            log(`site icon kept for ${origin}`);
            this.changed();
            return;
          }
        } catch (e) { /* the next one */ }
      }
    })().finally(() => this.busy.delete(origin));
  }

  async decode(u, ses = session.defaultSession) {
    let buf;
    if (/^data:/i.test(u)) {
      const m = /^data:image\/[a-z+.-]+;base64,(.*)$/i.exec(u);
      if (!m || m[1].length > Math.ceil(ICON_BYTES / 3) * 4 + 4)
        return null;
      buf = Buffer.from(m[1], 'base64');
    } else {
      // public addresses only, at most ICON_BYTES read (main/safefetch.js)
      const r = await fetchSafe(ses, u, { max: ICON_BYTES, timeout: 5000 });
      if (!r)
        return null;
      buf = r.buf;
    }
    if (!buf.length || buf.length > ICON_BYTES)
      return null;
    let img = null;
    const inIco = ico(buf, ICON_PX);
    if (inIco && inIco.bgra) {
      img = nativeImage.createFromBitmap(inIco.bgra, { width: inIco.width, height: inIco.height });
    } else {
      buf = inIco ? inIco.png : buf;
      const said = sizeOf(buf);
      if (!said || said.width > ICON_SIDE || said.height > ICON_SIDE)
        return null;
      img = nativeImage.createFromBuffer(buf);
    }
    if (img.isEmpty())
      return null;
    const { width, height } = img.getSize();
    if (width < 8 || height < 8)
      return null;
    if (width > ICON_PX || height > ICON_PX)
      img = img.resize({ width: ICON_PX, height: ICON_PX, quality: 'best' });
    return img.toDataURL();
  }
}

module.exports = { Dial };
