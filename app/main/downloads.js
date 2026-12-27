// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// downloads.js -- downloads: saved to ~/Downloads without asking, listed in
// Myoni (menu > Downloads) and in Sailfish Transfers, through sfoshelper
// (runtime/native/sfoshelper/xfer.cpp). Interrupted downloads resume: in the same
// run with item.resume(), after a restart with
// session.createInterruptedDownload() from what the store kept (address
// chain, ETag, Last-Modified) and the size of the partial file.
// Downloads from private tabs are saved, but listed only here and until Myoni
// closes: not in Transfers, whose list stays.
'use strict';

const { app, session } = require('electron');
const fs = require('fs');
const path = require('path');
const { log } = require('./util');

// Sailfish Transfers statuses (TransferEngine-qt5/transfertypes.h).
const X_CANCELED = 3, X_FINISHED = 4, X_INTERRUPTED = 5;

class Downloads {
  // opts: store, helper (send(obj), onXfer), toast(text), changed(),
  // allow(webContents) (false: refused before it starts)
  constructor(opts) {
    this.allow = opts.allow || (() => true);
    this.store = opts.store;
    this.helper = opts.helper;
    this.toast = opts.toast;
    this.changed = opts.changed;
    this.live = new Map();     // record id -> { item, xfer, priv, lastP, lastT }
    this.memory = new Map();   // private downloads: id -> record (not stored)
    this.nextPriv = -1;
    this.resuming = new Map(); // save path -> record id (createInterruptedDownload)
    this.helper.onXfer = (ev) => this.xferEvent(ev);
    // Myoni was closed mid-download (killed): those are interrupted now.
    for (const d of this.store.downloads())
      if (d.state === 'progressing')
        this.store.updateDownload(d.id, { state: 'interrupted' });
  }

  attach(s, { priv } = {}) {
    s.on('will-download', (e, item, wc) => {
      if (!this.resuming.has(item.getSavePath()) && !this.allow(wc)) {
        e.preventDefault();
        return;
      }
      this.started(item, !!priv);
    });
  }

  // ---- a download starts (new, or resumed after a restart)

  started(item, priv) {
    let id = this.resuming.get(item.getSavePath());
    if (id !== undefined) {
      this.resuming.delete(item.getSavePath());
    } else {
      const p = this.pathFor(item.getFilename());
      item.setSavePath(p);
      const rec = {
        url: item.getURL(), path: p, mime: item.getMimeType(), total: item.getTotalBytes(),
        etag: item.getETag(), modified: item.getLastModifiedTime(), chain: item.getURLChain(),
      };
      if (priv) {
        id = this.nextPriv--;
        this.memory.set(id, Object.assign({ id, received: 0, state: 'progressing', started: Date.now(), xfer: 0 }, rec));
      } else {
        id = this.store.addDownload(rec);
      }
      log(`download ${id} started: ${Math.round(item.getTotalBytes() / 1024)} kB${priv ? ' (private tab)' : ''}`);
      this.toast(`Downloading ${path.basename(p)}`);
    }
    const L = { item, xfer: 0, priv, lastP: -1, lastT: 0 };
    this.live.set(id, L);
    const rec = this.get(id);
    if (rec && rec.xfer > 0) {
      L.xfer = rec.xfer;
      this.helper.send({ op: 'xfer-start', xfer: L.xfer });
    } else if (!priv) {   // (Transfers keeps its list: nothing of a private tab's)
      this.helper.send({ op: 'xfer-new', dl: id, name: path.basename(item.getSavePath()), path: item.getSavePath(),
                         mime: item.getMimeType() || 'application/octet-stream', size: item.getTotalBytes() });
    }
    this.update(id, { state: 'progressing' });

    item.on('updated', (e, state) => {
      const f = { received: item.getReceivedBytes(), total: item.getTotalBytes(),
                  etag: item.getETag(), modified: item.getLastModifiedTime() };
      if (state === 'interrupted') {
        f.state = 'interrupted';
        log(`download ${id} interrupted at ${Math.round(f.received / 1024)} kB` +
            (item.canResume() ? '' : ' (the server does not allow resuming)'));
        if (L.xfer)
          this.helper.send({ op: 'xfer-done', xfer: L.xfer, status: X_INTERRUPTED, reason: 'Connection lost' });
      } else if (state === 'progressing' && !item.isPaused()) {
        f.state = 'progressing';
        this.progress(L, f);
      }
      this.update(id, f, state !== 'interrupted');
    });
    item.once('done', (e, state) => {
      this.live.delete(id);
      const f = { state, received: item.getReceivedBytes(), total: item.getTotalBytes() };
      log(`download ${id} ${state}`);
      if (L.xfer) {
        const st = state === 'completed' ? X_FINISHED : state === 'cancelled' ? X_CANCELED : X_INTERRUPTED;
        this.helper.send({ op: 'xfer-done', xfer: L.xfer, status: st, reason: state === 'completed' ? 'success' : state });
      }
      this.update(id, f);
      const name = path.basename(item.getSavePath());
      this.toast(state === 'completed' ? `Saved ${name}` : state === 'cancelled' ? `Cancelled ${name}` : `Download failed: ${name}`);
    });
  }

  // A file Myoni made itself (a PDF form filled in, main/pdf.js): written to
  // Downloads at once and listed there as done.
  saveBytes(filename, buf, { priv, url, mime } = {}) {
    const p = this.pathFor(filename);
    try {
      fs.writeFileSync(p, buf, { flag: 'wx' });
    } catch (e) {
      log(`saving a file failed (${e.code || e.message})`);
      this.toast(`Couldn't save ${path.basename(p)}`);
      return null;
    }
    const rec = { url: url || '', path: p, mime: mime || 'application/octet-stream', total: buf.length, etag: '', modified: '', chain: url ? [url] : [] };
    let id;
    if (priv) {
      id = this.nextPriv--;
      this.memory.set(id, Object.assign({ id, received: 0, state: 'progressing', started: Date.now(), xfer: 0 }, rec));
    } else {
      id = this.store.addDownload(rec);
    }
    this.update(id, { state: 'completed', received: buf.length, total: buf.length });
    log(`download ${id} saved by Myoni: ${Math.round(buf.length / 1024)} kB${priv ? ' (private tab)' : ''}`);
    this.toast(`Saved ${path.basename(p)}`);
    return id;
  }

  progress(L, f) {
    if (!L.xfer || !(f.total > 0))
      return;
    const p = Math.min(1, f.received / f.total);
    const now = Date.now();
    if (p - L.lastP >= 0.01 || now - L.lastT >= 1000) {
      L.lastP = p;
      L.lastT = now;
      this.helper.send({ op: 'xfer-progress', xfer: L.xfer, p });
    }
  }

  // A free name in ~/Downloads: "name (1).ext" if taken.
  pathFor(filename) {
    // Electron falls back to the home folder when ~/Downloads is missing.
    let dir = app.getPath('downloads');
    if (path.resolve(dir) === path.resolve(app.getPath('home')))
      dir = path.join(app.getPath('home'), 'Downloads');
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (e) { /* reported when saving */ }
    const name = path.basename(filename || 'download').replace(/^\.+/, '_') || 'download';
    const ext = path.extname(name);
    // (a download under way or stopped halfway holds its name, whether its
    // file is there yet or not)
    const held = new Set([...this.live.values()].map((L) => L.item.getSavePath()));
    for (const d of [...this.memory.values(), ...this.store.downloads()])
      if (d.state === 'progressing' || d.state === 'interrupted')
        held.add(d.path);
    let p = path.join(dir, name);
    for (let i = 1; (held.has(p) || fs.existsSync(p) || fs.existsSync(p + '.crdownload')) && i < 1000; i++)
      p = path.join(dir, `${path.basename(name, ext)} (${i})${ext}`);
    return p;
  }

  // ---- records

  get(id) {
    return id < 0 ? this.memory.get(id) || null : this.store.download(id);
  }

  update(id, f, quiet) {
    if (id < 0) {
      const r = this.memory.get(id);
      if (r)
        Object.assign(r, f);
    } else {
      this.store.updateDownload(id, f);
    }
    if (!quiet)
      this.changed();
    else
      this.soon();
  }

  soon() {
    if (this.timer)
      return;
    this.timer = setTimeout(() => { this.timer = null; this.changed(); }, 500);
  }

  list() {
    const rows = [...this.memory.values(), ...this.store.downloads()];
    return rows.sort((a, b) => b.started - a.started).map((d) => {
      const L = this.live.get(d.id);
      return {
        id: d.id, name: path.basename(d.path), url: d.url, state: d.state,
        received: L ? L.item.getReceivedBytes() : d.received, total: L ? L.item.getTotalBytes() : d.total,
        paused: !!(L && L.item.isPaused()),
        canResume: d.state === 'interrupted',
        exists: fs.existsSync(d.path),
      };
    });
  }

  // ---- actions (the Downloads panel, and Transfers' buttons)

  cancel(id) {
    const L = this.live.get(id);
    if (L)
      L.item.cancel();
    else if (this.get(id) && this.get(id).state === 'interrupted')
      this.update(id, { state: 'cancelled' });
  }

  resume(id) {
    const L = this.live.get(id);
    if (L) {
      if (L.item.canResume()) {
        L.item.resume();
        if (L.xfer)
          this.helper.send({ op: 'xfer-start', xfer: L.xfer });
      } else {
        this.toast('This download can\'t be resumed');
      }
      return;
    }
    const d = this.get(id);
    if (!d || d.state !== 'interrupted')
      return;
    // The partial file: at the save path, or still with Chromium's suffix.
    let have = 0;
    try {
      if (!fs.existsSync(d.path) && fs.existsSync(d.path + '.crdownload'))
        fs.renameSync(d.path + '.crdownload', d.path);
      have = fs.statSync(d.path).size;
    } catch (e) { /* start from 0 */ }
    let chain = [];
    try {
      chain = JSON.parse(d.chain || '[]');
    } catch (e) { /* the url alone */ }
    if (!chain.length)
      chain = [d.url];
    log(`download ${id} resuming from ${Math.round(have / 1024)} kB`);
    this.resuming.set(d.path, id);
    const s = id < 0 ? session.fromPartition('myoni-private') : session.defaultSession;
    s.createInterruptedDownload({
      path: d.path, urlChain: chain, mimeType: d.mime || undefined, offset: have,
      length: d.total || 0, lastModified: d.modified || undefined, eTag: d.etag || undefined,
      startTime: Math.floor(d.started / 1000),
    });
    // Electron starts it interrupted; resume once will-download has run.
    setTimeout(() => {
      const L2 = this.live.get(id);
      if (L2 && L2.item.getState() === 'interrupted')
        L2.item.resume();
    }, 300);
  }

  remove(id) {
    if (this.live.has(id))
      return;
    if (id < 0)
      this.memory.delete(id);
    else
      this.store.removeDownload(id);
    this.changed();
  }

  // ---- from sfoshelper

  xferEvent(ev) {
    if (ev.ev === 'xfer-id') {
      const id = ev.dl | 0;
      const x = ev.xfer | 0;
      if (x <= 0) {
        log(`download ${id}: Sailfish Transfers did not take it`);
        return;
      }
      if (id > 0)
        this.store.updateDownload(id, { xfer: x });
      else if (this.memory.get(id))
        this.memory.get(id).xfer = x;
      const L = this.live.get(id);
      if (L) {
        L.xfer = x;
        this.progress(L, { received: L.item.getReceivedBytes(), total: L.item.getTotalBytes() });
      } else {
        // Finished before Transfers answered.
        const d = this.get(id);
        const st = d && d.state === 'completed' ? X_FINISHED : d && d.state === 'cancelled' ? X_CANCELED : X_INTERRUPTED;
        this.helper.send({ op: 'xfer-done', xfer: x, status: st, reason: d ? d.state : '' });
      }
      return;
    }
    const x = ev.xfer | 0;
    const id = this.byXfer(x);
    if (id === null) {
      log(`Transfers asked about transfer ${x}, not one of this run's or stored`);
      return;
    }
    if (ev.ev === 'xfer-cancel')
      this.cancel(id);
    else if (ev.ev === 'xfer-restart')
      this.resume(id);
  }

  byXfer(x) {
    for (const [id, L] of this.live)
      if (L.xfer === x)
        return id;
    for (const [id, d] of this.memory)
      if (d.xfer === x)
        return id;
    const d = this.store.downloads().find((r) => r.xfer === x);
    return d ? d.id : null;
  }
}

module.exports = { Downloads };
