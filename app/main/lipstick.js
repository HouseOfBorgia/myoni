// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// lipstick.js -- Myoni in lipstick, the Sailfish home screen, through
// libsfecover.so (runtime/native/preload/cover.c, preloaded into this
// process by the runtime's sfe-run.sh) and sfoshelper (runtime/native/sfoshelper/sfos.cpp):
//   - the cover: Myoni's tile in the app switcher. A picture the bar draws
//     (ui/cover.js): what plays (title, artist, artwork) or the shown page
//     (a snapshot, title, site), redrawn when the tile shows;
//   - the cover button: play/pause while a tab has media; lipstick calls the
//     helper, which sends PlayPause to Myoni's own MPRIS player (Chromium's,
//     the one the lock screen uses);
//   - links for other apps (mailto:, tel:, sms:, geo:, ...): lipstick opens
//     the app for the scheme, as for Qt.openUrlExternally;
//   - raise(): Myoni's window up (a tapped notification);
//   - background(on): lipstick hid or showed Myoni's window (switcher,
//     another app): index.js hides the pages meanwhile, so Chromium
//     throttles them (no frames, slow timers, no video decoding for what
//     nobody sees; sound plays on).
// The library and this module share $XDG_RUNTIME_DIR/sfe-cover-<pid>/
// (cover.c lists the files). Without the library (the PC), links go to
// shell.openExternal and there is no cover.
'use strict';

const fs = require('fs');
const path = require('path');
const { nativeImage, shell } = require('electron');
const { log, displayHost } = require('./util');
const { fetchSafe } = require('./safefetch');

const DRAW_TIMEOUT_MS = 4000;
const ART_MAX = 4 * 1024 * 1024;
// Schemes handed to other apps. Others stay refused (javascript:, file:,
// chrome:, intent:, ... and anything unknown).
const OUTSIDE = /^(mailto|tel|sms|smsto|mms|geo|maps|sip|callto|xmpp|matrix|magnet|webcal|market|spotify|tg|whatsapp|signal|sgnl|zoommtg|msteams):/i;

class Lipstick {
  // opts: helper (kbd: send(obj)), tabs, render(spec) -> Promise<dataURL png>
  constructor(opts) {
    this.helper = opts.helper;
    this.tabs = opts.tabs;
    this.render = opts.render;
    this.background = opts.background || (() => {});
    this.close = opts.close || (() => {});
    this.appVisible = null;
    const rt = process.env.XDG_RUNTIME_DIR || '/tmp';
    this.dir = path.join(rt, `sfe-cover-${process.pid}`);
    this.ready = false;
    this.visible = false;
    this.size = null;            // [w, h] lipstick asked for
    this.service = '';           // the helper's cover service
    this.mediaTab = null;
    this.playing = false;
    this.statusTimer = null;
    this.actions = null;
    this.drawTimer = null;
    this.drawing = false;
    this.again = false;
    this.opens = 0;
  }

  start() {
    try {
      try { fs.mkdirSync(this.dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      // a real folder of this user's that nobody else reads or writes (the
      // preload checks the same); a link or anything else: no cover
      const st = fs.lstatSync(this.dir);
      if (!st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077))
        throw new Error('not a private folder of ours');
      this.watcher = fs.watch(this.dir, (ev, name) => this.changed(String(name || '')));
      this.watcher.on('error', () => {});
    } catch (e) {
      log(`cover: no ${this.dir} (${e.message})`);
      return;
    }
    for (const n of ['ready', 'size', 'visible', 'app-visible'])
      this.changed(n);
  }

  // Removes our files and the folder (only the names we know).
  stop() {
    this.stopped = true;  // no more writes: the folder goes
    clearTimeout(this.drawTimer);
    if (this.watcher)
      this.watcher.close();
    let names = [];
    try {
      names = fs.readdirSync(this.dir);
    } catch (e) {
      return;
    }
    for (const n of names)
      if (/^(ready|size|visible|app-visible|close|actions|cover\.bin|raise|open-\d+)(\.tmp)?$/.test(n))
        try { fs.unlinkSync(path.join(this.dir, n)); } catch (e) { /* gone */ }
    try { fs.rmdirSync(this.dir); } catch (e) { /* not empty or gone */ }
  }

  // small state files only, never through a link
  read(name) {
    let fd = -1;
    try {
      fd = fs.openSync(path.join(this.dir, name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 4096)
        return null;
      const b = Buffer.alloc(st.size);
      const n = fs.readSync(fd, b, 0, st.size, 0);
      return b.subarray(0, n).toString('utf8').trim();
    } catch (e) {
      return null;
    } finally {
      if (fd >= 0)
        fs.closeSync(fd);
    }
  }

  write(name, data) {
    if (this.stopped)
      return false;
    const p = path.join(this.dir, name);
    try {
      // a fresh file, never through a link left in its place
      try { fs.unlinkSync(p + '.tmp'); } catch (e) { /* none */ }
      const fd = fs.openSync(p + '.tmp', fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
      fs.renameSync(p + '.tmp', p);
      return true;
    } catch (e) {
      log(`cover: cannot write ${name}: ${e.message}`);
      return false;
    }
  }

  changed(name) {
    if (name === 'ready' && !this.ready && this.read('ready') === '1') {
      this.ready = true;
      log('cover: lipstick bridge ready');
      this.pushActions(true);
      this.schedule(0);
    } else if (name === 'size') {
      const m = /^(\d+) (\d+)$/.exec(this.read('size') || '');
      if (m) {
        const s = [+m[1], +m[2]];
        if (!this.size || s[0] !== this.size[0] || s[1] !== this.size[1]) {
          this.size = s;
          log(`cover: ${s[0]}x${s[1]}`);
          this.schedule(0);
        }
      }
    } else if (name === 'close' && this.read('close') === '1') {
      log('lipstick closes Myoni');
      this.close();
    } else if (name === 'app-visible') {
      // QWindow visibility: 0 hidden, 3 minimized = in the background
      const v = parseInt(this.read('app-visible') || '', 10);
      if (Number.isFinite(v)) {
        const shown = v !== 0 && v !== 3;
        if (shown !== this.appVisible) {
          this.appVisible = shown;
          log(`window ${shown ? 'shown' : 'in the background'} (lipstick: ${v})`);
          this.background(!shown);
        }
      }
    } else if (name === 'visible') {
      const v = this.read('visible') === '1';
      if (v !== this.visible) {
        this.visible = v;
        if (v) {
          this.schedule(0, true);
          this.askStatus(0);
        }
      }
    }
  }

  // ---- helper events
  event(ev) {
    if (ev.ev === 'cover-service') {
      this.service = String(ev.service || '');
      this.pushActions(true);
    } else if (ev.ev === 'cover') {
      if ((ev.n | 0) === 0 && this.mediaTab) {
        this.helper.send({ op: 'mpris', cmd: 'PlayPause' });
        // shown at once; the player's own state confirms it
        this.playing = !this.playing;
        this.pushActions();
        this.schedule(300);
        this.askStatus(600);
      }
    } else if (ev.ev === 'mpris-status') {
      // the player's state as the lock screen shows it: a tab's media
      // events don't say which player they're about (yle.fi: a second
      // player's pause left the button at play while the video played on)
      const st = String(ev.status || '');
      if (this.mediaTab && (st === 'Playing' || st === 'Paused')) {
        const playing = st === 'Playing';
        if (playing !== this.playing) {
          log(`cover: player says ${st}`);
          this.playing = playing;
          this.pushActions();
          this.coverChanged(100);
        }
      }
    }
  }

  // Ask the helper for the player's PlaybackStatus (answer: 'mpris-status').
  askStatus(ms) {
    if (!this.mediaTab || !this.helper)
      return;
    clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => this.helper.send({ op: 'mpris-status' }), ms);
  }

  // ---- media in tabs
  media(t, playing) {
    if (!playing && t !== this.mediaTab)
      return;
    this.mediaTab = t;
    this.playing = playing;
    this.pushActions();
    this.coverChanged(400);
    this.askStatus(400);   // Chromium's media session follows the page's events
  }

  tabGone(t) {
    if (t === this.mediaTab) {
      this.mediaTab = null;
      this.playing = false;
      this.pushActions();
      this.coverChanged(200);
    }
  }

  // The page changed (title, tab): the cover follows if it shows.
  pageChanged() {
    this.coverChanged(500);
  }

  // Something the cover shows changed. Drawn only while lipstick shows the
  // cover: each picture is a commit lipstick handles (System Monitor flagged
  // lipstick redrawing "without cause" while autoplaying previews on
  // Reddit/yle.fi started and paused, each a cover picture). Coming into
  // view draws it fresh anyway ('visible' below).
  coverChanged(ms) {
    if (this.visible)
      this.schedule(ms);
  }

  pushActions(force) {
    if (!this.ready)
      return;
    const a = this.service && this.mediaTab
      ? `${this.service}\ntrigger\n0\nimage://theme/icon-cover-${this.playing ? 'pause' : 'play'}\n0`
      : '';
    if (a !== this.actions || force) {
      this.actions = a;
      this.write('actions', a + '\n');
    }
  }

  // ---- the picture
  schedule(ms, fresh) {
    if (!this.ready)
      return;
    if (fresh)
      this.fresh = true;
    clearTimeout(this.drawTimer);
    this.drawTimer = setTimeout(() => this.draw(), ms);
  }

  async draw() {
    if (this.drawing) {
      this.again = true;
      return;
    }
    this.drawing = true;
    try {
      const spec = await this.spec();
      const png = await Promise.race([
        this.render(spec),
        new Promise((r) => setTimeout(() => r(null), DRAW_TIMEOUT_MS)),
      ]);
      if (typeof png === 'string' && png.startsWith('data:image/png')) {
        const img = nativeImage.createFromDataURL(png);
        const { width: w, height: h } = img.getSize();
        const px = img.toBitmap();  // BGRA, premultiplied: wl_shm ARGB8888
        if (w > 0 && h > 0 && px.length === w * h * 4) {
          const head = Buffer.alloc(12);
          head.write('MYCV', 0, 'latin1');
          head.writeInt32LE(w, 4);
          head.writeInt32LE(h, 8);
          this.write('cover.bin', Buffer.concat([head, px]));
          this.draws = (this.draws | 0) + 1;
          log(`cover: picture ${this.draws} (${w}x${h})${this.visible ? '' : ' while not shown'}`);
        }
      }
    } catch (e) {
      log(`cover: drawing failed: ${e.message}`);
    }
    this.drawing = false;
    if (this.again) {
      this.again = false;
      this.schedule(100);
    }
  }

  async spec() {
    const [w, h] = this.size || [330, 528];
    const s = { w, h, buttons: !!(this.service && this.mediaTab) };
    const m = this.mediaTab;
    if (m && !m.wc.isDestroyed() && !m.priv) {
      const md = await this.metadata(m);
      s.kind = 'media';
      s.playing = this.playing;
      s.title = (md && md.title) || m.title || displayHost(m.url) || 'Myoni';
      s.sub = (md && md.artist) || displayHost(m.url) || '';
      s.img = md && md.art ? await this.artwork(m, md.art) : null;
      if (!s.img)
        s.img = m.thumb || null;
      return s;
    }
    const t = this.tabs.active;
    s.kind = 'page';
    if (!t || t.url === 'about:blank') {
      s.title = 'Myoni';
      s.sub = '';
      return s;
    }
    s.count = this.tabs.tabs.length;
    s.priv = !!t.priv;
    if (t.priv) {  // nothing of a private tab on the home screen
      s.title = 'Private tab';
      s.sub = '';
      return s;
    }
    s.title = t.title || displayHost(t.url) || '';
    s.sub = displayHost(t.url) || '';
    if (this.fresh || !t.coverShot) {
      this.fresh = false;
      // (a hidden page may give nothing: the last picture stays)
      t.coverShot = (await this.shot(t, w)) || t.coverShot;
    }
    s.img = t.coverShot || t.thumb || null;
    return s;
  }

  shot(t, w) {
    if (t.wc.isDestroyed())
      return Promise.resolve(null);
    // (what shows: Myoni's PDF view over the tab, main/pdf.js)
    const src = (t.mgr && t.mgr.shown && t.mgr.shown(t)) || t.wc;
    const p = src.capturePage().then((img) => {
      if (img.isEmpty())
        return null;
      return 'data:image/jpeg;base64,' + img.resize({ width: Math.min(w, 480), quality: 'good' }).toJPEG(80).toString('base64');
    }).catch(() => null);
    return Promise.race([p, new Promise((r) => setTimeout(() => r(null), 1500))]);
  }

  // navigator.mediaSession's metadata, from the page's world.
  metadata(t) {
    const code = `(() => { const m = navigator.mediaSession && navigator.mediaSession.metadata;
      if (!m) return null;
      const art = Array.from(m.artwork || []).map((a) => ({ src: String(a.src || ''), sizes: String(a.sizes || '') }));
      return { title: String(m.title || ''), artist: String(m.artist || ''), art }; })()`;
    const p = t.wc.executeJavaScript(code, false).then((r) => {
      if (!r || typeof r !== 'object')
        return null;
      // the largest picture up to 512 px, else the first
      let best = null;
      let bestSize = -1;
      for (const a of Array.isArray(r.art) ? r.art : []) {
        const n = parseInt(String(a.sizes).split(/[x\s]/i)[0], 10) || 0;
        if (/^https?:|^data:image\//.test(a.src) && n <= 512 && n > bestSize) {
          best = a.src;
          bestSize = n;
        }
      }
      return { title: String(r.title || '').slice(0, 200), artist: String(r.artist || '').slice(0, 200), art: best };
    }).catch(() => null);
    return Promise.race([p, new Promise((r) => setTimeout(() => r(null), 1000))]);
  }

  async artwork(t, src) {
    if (src.startsWith('data:image/'))
      return src.length < ART_MAX ? src : null;
    if (this.artCache && this.artCache.src === src)
      return this.artCache.data;
    try {
      // public addresses only, at most ART_MAX read (main/safefetch.js)
      const r = await fetchSafe(t.wc.session, src, { max: ART_MAX, timeout: 3000 });
      if (!r || !/^image\//.test(r.type))
        return null;
      const type = r.type, b = r.buf;
      const data = `data:${type};base64,${b.toString('base64')}`;
      this.artCache = { src, data };
      return data;
    } catch (e) {
      return null;
    }
  }

  // ---- links for other apps
  outside(url) {
    return OUTSIDE.test(String(url || ''));
  }

  // Hands the address to lipstick (the app for its scheme). ASCII only:
  // anything else is percent-encoded.
  open(url) {
    let u = String(url || '').slice(0, 8000);
    u = u.replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
    const scheme = u.split(':')[0].toLowerCase();
    if (process.env.MYONI_TEST_OPEN === '1') {  // the PC tests: nothing opened
      log(`outside (test): ${u.slice(0, 80)}`);
      return true;
    }
    if (this.ready) {
      this.opens += 1;
      if (this.write(`open-${Date.now()}${this.opens}`, u + '\n')) {
        log(`opened in another app: ${scheme}:`);
        return true;
      }
      return false;
    }
    shell.openExternal(u).then(() => log(`opened outside: ${scheme}:`),
                               (e) => log(`could not open ${scheme}: (${e.message})`));
    return true;
  }

  raise() {
    if (this.ready)
      this.write('raise', '1\n');
  }
}

module.exports = { Lipstick };
