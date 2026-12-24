// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// dial.js -- the speed dial in the address editor (ui/bar.js): sites
// pinned to it, then bookmarks, then the most visited sites (one address a
// site, the one visited most), up to MAX tiles. Each with its site's icon:
// the page's own (page-favicon-updated, normal tabs only), fetched in the
// default session, drawn at 64 px as PNG and kept in the store per origin.
// Icons Chromium's image decoder here can't read (ICO, SVG) leave the tile
// with a letter.
'use strict';

const { nativeImage, session } = require('electron');
const { log } = require('./util');
const { fetchSafe } = require('./safefetch');

const MAX = 16;            // tiles in all
const MAX_BOOKMARKS = 8;   // bookmarks among them
const ICON_PX = 64;
const ICON_AGE = 7 * 24 * 3600 * 1000;   // an icon is fetched again after a week
const ICON_BYTES = 256 * 1024;

const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch (e) { return ''; } };
const siteOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return ''; } };

// An icon's size in pixels, from its header, or null. The main process decodes
// it (nativeImage: PNG and JPEG), and a small file can say it is huge: a page
// made it take 800 MB with 200 kB (tools/filetest.mjs).
const ICON_SIDE = 1024;
function sizeOf(b) {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR')
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let size = null;
    for (let i = 2; i + 4 <= b.length && b[i] === 0xff;) {
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; }
      if (m === 0xda) break;                        // the picture's data
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        if (size || i + 9 > b.length) return null;  // two sizes: not one to trust
        size = { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      }
      i += m >= 0xd0 && m <= 0xd9 ? 2 : 2 + b.readUInt16BE(i + 2);
    }
    return size;
  }
  return null;
}

class Dial {
  constructor(store) {
    this.store = store;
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
            return;
          }
        } catch (e) { /* the next one */ }
      }
    })().finally(() => this.busy.delete(origin));
  }

  async decode(u) {
    let buf;
    if (/^data:/i.test(u)) {
      const m = /^data:image\/[a-z+.-]+;base64,(.*)$/i.exec(u);
      if (!m || m[1].length > Math.ceil(ICON_BYTES / 3) * 4 + 4)
        return null;
      buf = Buffer.from(m[1], 'base64');
    } else {
      // public addresses only, at most ICON_BYTES read (main/safefetch.js)
      const r = await fetchSafe(session.defaultSession, u, { max: ICON_BYTES, timeout: 5000 });
      if (!r)
        return null;
      buf = r.buf;
    }
    if (!buf.length || buf.length > ICON_BYTES)
      return null;
    const said = sizeOf(buf);
    if (!said || said.width > ICON_SIDE || said.height > ICON_SIDE)
      return null;
    let img = nativeImage.createFromBuffer(buf);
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

module.exports = { Dial, sizeOf };
