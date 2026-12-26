// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// files.js -- file uploads: Myoni's own picker. Chromium's file chooser on
// Linux asks GTK or the xdg FileChooser portal, neither of which Sailfish
// has, so the page preload catches the file input's click (and showPicker),
// the bar shows a picker panel (ui/panels.js), and this side reads the chosen
// files and hands their bytes back to the preload, which puts them into the
// input as File objects.
//
// The picker only shows the folders a sailjail profile can give Myoni
// (Downloads, Documents, Pictures, Videos, Music, memory cards), and never
// reads anything outside them (real paths, so links can't lead out).
'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { app } = require('electron');
const { log } = require('./util');

const MAX_BYTES = 256 * 1024 * 1024;   // all files of one pick together
const RECENT = 12;

const TYPES = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml',
  tif: 'image/tiff', tiff: 'image/tiff',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus',
  wav: 'audio/wav', flac: 'audio/flac', amr: 'audio/amr',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json',
  html: 'text/html', htm: 'text/html', xml: 'application/xml', zip: 'application/zip', gz: 'application/gzip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation', epub: 'application/epub+zip',
  vcf: 'text/vcard', ics: 'text/calendar', gpx: 'application/gpx+xml', kml: 'application/vnd.google-earth.kml+xml',
};

function typeOf(name) {
  const m = /\.([^./]+)$/.exec(name);
  return (m && TYPES[m[1].toLowerCase()]) || '';
}

// The page's accept attribute: ".pdf", "image/*", "image/png" (comma list).
function matcher(accept) {
  const parts = String(accept || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!parts.length)
    return () => true;
  return (name) => {
    const n = name.toLowerCase();
    const t = typeOf(n);
    return parts.some((a) => a.startsWith('.') ? n.endsWith(a)
      : a.endsWith('/*') ? t.startsWith(a.slice(0, -1)) : t === a);
  };
}

class Files {
  // opts: ask(question) shows the picker in the bar, gone(id) takes it away,
  //       toast(text)
  constructor(opts) {
    this.ask = opts.ask;
    this.gone = opts.gone;
    this.toast = opts.toast;
    this.pending = null;   // { id, wc, resolve, accept, multiple }
    this.seq = 0;
  }

  // ---- the places

  roots() {
    const home = app.getPath('home');
    const list = [
      ['Downloads', path.join(home, 'Downloads')],
      ['Documents', path.join(home, 'Documents')],
      ['Pictures', path.join(home, 'Pictures')],
      ['Camera', path.join(home, 'Pictures', 'Camera')],
      ['Screenshots', path.join(home, 'Pictures', 'Screenshots')],
      ['Videos', path.join(home, 'Videos')],
      ['Camera videos', path.join(home, 'Videos', 'Camera')],
      ['Music', path.join(home, 'Music')],
    ];
    // memory cards and USB drives, as Sailfish mounts them
    const media = path.join('/run/media', path.basename(home));
    try {
      for (const d of fs.readdirSync(media))
        list.push([`Memory card ${d}`, path.join(media, d)]);
    } catch (e) { /* none */ }
    const out = [];
    for (const [name, p] of list) {
      try {
        if (fs.statSync(p).isDirectory())
          out.push({ name, path: fs.realpathSync(p) });
      } catch (e) { /* missing, or not given to Myoni */ }
    }
    return out;
  }

  // The real path, if it is inside one of the places.
  allowed(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p))
      return null;
    let real;
    try {
      real = fs.realpathSync(p);
    } catch (e) {
      return null;
    }
    for (const r of this.roots())
      if (real === r.path || real.startsWith(r.path + path.sep))
        return real;
    return null;
  }

  // ---- a pick, from a page (preload page:files)

  request(e, opts) {
    // One at a time: another frame's (another tab's, an iframe's) request
    // while one is open gets nothing rather than taking the user's answer.
    const busy = this.pending;
    if (busy && !e.own && (busy.wc !== e.sender || busy.frame !== e.senderFrame))
      return Promise.resolve(null);
    this.cancel();
    const id = ++this.seq;
    let host = '';
    try {
      // (a sandboxed frame's: no site's name)
      host = new URL(e.senderFrame ? e.senderFrame.origin : e.sender.getURL()).hostname;
    } catch (err) { /* about:blank and such */ }
    const o = opts && typeof opts === 'object' ? opts : {};
    return new Promise((resolve) => {
      this.pending = { id, wc: e.sender, frame: e.senderFrame, resolve, accept: String(o.accept || '').slice(0, 500), multiple: !!o.multiple,
                       withPath: !!(e.own && o.withPath) };   // (Myoni's own pick only: a page never gets a path)
      log(`file pick ${id} for ${host || '?'}${o.accept ? ` (accept ${String(o.accept).slice(0, 60)})` : ''}${o.multiple ? ', several' : ''}`);
      this.ask({ id, host, accept: this.pending.accept, multiple: this.pending.multiple });
    });
  }

  // The page went away (navigated, closed, crashed): nothing to give it.
  tabGone(wc) {
    if (this.pending && this.pending.wc === wc)
      this.cancel();
  }

  cancel() {
    const p = this.pending;
    if (!p)
      return;
    this.pending = null;
    p.resolve(null);
    this.gone(p.id);
  }

  // ---- the bar: folder contents and the answer

  list(dir, all) {
    const p = this.pending;
    const ok = all || !p ? () => true : matcher(p.accept);
    if (!dir) {
      // the places, and the newest matching files in the main ones
      const roots = this.roots();
      const recent = [];
      for (const r of roots) {
        if (/^Memory card/.test(r.name))   // can be big and slow
          continue;
        for (const f of this.entries(r.path))
          if (!f.dir && ok(f.name))
            recent.push(f);
      }
      recent.sort((a, b) => b.mtime - a.mtime);
      return { path: '', roots: roots.map((r) => ({ name: r.name, path: r.path })), recent: recent.slice(0, RECENT) };
    }
    const real = this.allowed(dir);
    if (!real)
      return null;
    const entries = this.entries(real);
    const dirs = entries.filter((f) => f.dir).sort((a, b) => a.name.localeCompare(b.name));
    const files = entries.filter((f) => !f.dir && ok(f.name)).sort((a, b) => b.mtime - a.mtime);
    const root = this.roots().find((r) => r.path === real);
    return {
      path: real,
      name: root ? root.name : path.basename(real),
      up: root ? '' : path.dirname(real),
      hidden: entries.filter((f) => !f.dir).length - files.length,
      entries: dirs.concat(files),
    };
  }

  entries(dir) {
    const out = [];
    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch (e) {
      return out;
    }
    for (const name of names) {
      if (name.startsWith('.'))
        continue;
      const p = path.join(dir, name);
      try {
        const st = fs.statSync(p);
        const isDir = st.isDirectory();
        if (!isDir && !st.isFile())
          continue;
        const t = typeOf(name);
        out.push({ name, path: p, dir: isDir, size: st.size, mtime: st.mtimeMs,
                   thumb: t.startsWith('image/') && !/heic|heif|tiff/.test(t) ? pathToFileURL(p).href : '' });
      } catch (e) { /* gone, or unreadable */ }
    }
    return out;
  }

  async settle(id, paths) {
    const p = this.pending;
    if (!p || p.id !== id)
      return;
    this.pending = null;
    const list = Array.isArray(paths) ? paths.slice(0, p.multiple ? 100 : 1) : [];
    const out = [];
    let total = 0;
    try {
      for (const q of list) {
        const real = this.allowed(q);
        if (!real)
          continue;
        const st = await fs.promises.stat(real);
        if (!st.isFile())
          continue;
        total += st.size;
        if (total > MAX_BYTES) {
          this.toast(`Too big to upload (over ${MAX_BYTES / 1024 / 1024} MB)`);
          log(`file pick ${id}: over ${MAX_BYTES} bytes, not given`);
          p.resolve(null);
          return;
        }
        out.push(Object.assign({ name: path.basename(real), type: typeOf(real), lastModified: Math.round(st.mtimeMs),
                                 data: await fs.promises.readFile(real) }, p.withPath ? { path: real } : {}));
      }
    } catch (e) {
      log(`file pick ${id}: ${e.message}`);
      this.toast('The file could not be read');
      p.resolve(null);
      return;
    }
    log(`file pick ${id}: ${out.length ? `${out.length} file(s), ${Math.round(total / 1024)} kB` : 'cancelled'}`);
    p.resolve(out.length ? out : null);
  }
}

module.exports = { Files, matcher, typeOf };
