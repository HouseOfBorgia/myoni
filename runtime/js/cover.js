// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// cover.js -- an app in lipstick, the Sailfish home screen, through
// libsfecover.so (runtime/native/preload/cover.c, preloaded into the app's
// browser process by sfe-run.sh) and sfoshelper (runtime/native/sfoshelper/
// sfos.cpp):
//   - the cover: the app's tile in the app switcher, a picture the app
//     draws (opts.draw), drawn again when the tile comes into view, when
//     lipstick asks for another size and when the app says it changed
//     (changed()). Only while the tile shows: each picture is a commit
//     lipstick handles (System Monitor flagged lipstick redrawing "without
//     cause" while autoplaying previews started and paused, each a cover
//     picture);
//   - cover buttons (setActions): lipstick calls the helper, which says so
//     (event() with {ev:'cover', n}), and opts.onAction(n) follows;
//   - links for other apps (open()): lipstick opens the app for the scheme,
//     as for Qt.openUrlExternally;
//   - raise(): the app's window up (a tapped notification);
//   - opts.onBackground(hidden): lipstick hid or showed the app's window
//     (switcher, another app); opts.onClose(): the switcher's close button.
// The library and this module share $XDG_RUNTIME_DIR/sfe-cover-<pid>/
// (cover.c lists the files). Without the library (a PC), links go to
// shell.openExternal and there is no cover.
//   new Cover({ helper, draw, onAction, onBackground, onClose, testOpen })
//     helper    the Helper (helper.js): its cover service and buttons
//     draw      async ({ w, h, fresh }) -> a PNG data URL (or null): the
//               picture at lipstick's size; fresh: the tile just came into
//               view (a new snapshot is worth taking)
//     testOpen  links only logged, never opened (the PC tests)
'use strict';

const fs = require('fs');
const path = require('path');
const { nativeImage, shell } = require('electron');
const { log } = require('./log');

const DRAW_TIMEOUT_MS = 4000;
const NAMES = /^(ready|size|visible|app-visible|close|actions|cover\.bin|raise|open-\d+)(\.tmp)?$/;

// BGRA as nativeImage has it (premultiplied) to straight alpha: lipstick
// multiplies a cover's colours by their alpha itself, so premultiplied ones
// came out twice as clear: thin, dark-edged letters, a dark band in the fading
// picture (phone screenshot 2026-12-29, measured along the fade).
function straight(px) {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a !== 0 && a !== 255)
      for (let c = i; c < i + 3; c++)
        px[c] = Math.min(255, Math.round((px[c] * 255) / a));
  }
  return px;
}

class Cover {
  constructor(opts = {}) {
    this.helper = opts.helper || null;
    this.drawFn = opts.draw || (async () => null);
    this.onAction = opts.onAction || (() => {});
    this.onBackground = opts.onBackground || (() => {});
    this.onClose = opts.onClose || (() => {});
    this.testOpen = !!opts.testOpen;
    const rt = process.env.XDG_RUNTIME_DIR || '/tmp';
    this.dir = path.join(rt, `sfe-cover-${process.pid}`);
    this.ready = false;
    this.visible = false;
    this.appVisible = null;
    this.size = null;            // [w, h] lipstick asked for
    this.service = '';           // the helper's cover service
    this.icons = [];             // the buttons' icons (setActions)
    this.actions = null;         // the "actions" file as last written
    this.drawTimer = null;
    this.drawing = false;
    this.again = false;
    this.fresh = false;
    this.draws = 0;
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
      this.watcher = fs.watch(this.dir, (ev, name) => this.fileChanged(String(name || '')));
      this.watcher.on('error', () => {});
    } catch (e) {
      log(`cover: no ${this.dir} (${e.message})`);
      return;
    }
    for (const n of ['ready', 'size', 'visible', 'app-visible'])
      this.fileChanged(n);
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
      if (NAMES.test(n))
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

  fileChanged(name) {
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
      log('lipstick closes the app');
      this.onClose();
    } else if (name === 'app-visible') {
      // QWindow visibility: 0 hidden, 3 minimized = in the background
      const v = parseInt(this.read('app-visible') || '', 10);
      if (Number.isFinite(v)) {
        const shown = v !== 0 && v !== 3;
        if (shown !== this.appVisible) {
          this.appVisible = shown;
          log(`window ${shown ? 'shown' : 'in the background'} (lipstick: ${v})`);
          this.onBackground(!shown);
        }
      }
    } else if (name === 'visible') {
      const v = this.read('visible') === '1';
      if (v !== this.visible) {
        this.visible = v;
        if (v)
          this.schedule(0, true);
        if (this.onVisible)
          this.onVisible(v);
      }
    }
  }

  // The helper's events: its cover service, a button pressed.
  event(ev) {
    if (ev.ev === 'cover-service') {
      this.service = String(ev.service || '');
      this.pushActions(true);
    } else if (ev.ev === 'cover') {
      this.onAction(ev.n | 0);
    }
  }

  // The buttons under the cover: theme icon addresses, e.g.
  // image://theme/icon-cover-play; [] for none.
  setActions(icons) {
    this.icons = Array.isArray(icons) ? icons.map(String) : [];
    this.pushActions();
  }

  pushActions(force) {
    if (!this.ready)
      return;
    // per button "<service>\ntrigger\n<index>\n<icon>\n", then the last index
    const a = this.service && this.icons.length
      ? this.icons.map((icon, i) => `${this.service}\ntrigger\n${i}\n${icon}\n`).join('') + (this.icons.length - 1)
      : '';
    if (a !== this.actions || force) {
      this.actions = a;
      this.write('actions', a + '\n');
    }
  }

  // Something the cover shows changed: drawn again if it shows (coming into
  // view draws it anyway).
  changed(ms) {
    if (this.visible)
      this.schedule(ms);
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
      const [w, h] = this.size || [330, 528];
      const fresh = this.fresh;
      this.fresh = false;
      const png = await Promise.race([
        Promise.resolve(this.drawFn({ w, h, fresh })),
        new Promise((r) => setTimeout(() => r(null), DRAW_TIMEOUT_MS)),
      ]);
      if (typeof png === 'string' && png.startsWith('data:image/png')) {
        const img = nativeImage.createFromDataURL(png);
        const { width: iw, height: ih } = img.getSize();
        const px = straight(img.toBitmap());
        if (iw > 0 && ih > 0 && px.length === iw * ih * 4) {
          const head = Buffer.alloc(12);
          head.write('MYCV', 0, 'latin1');
          head.writeInt32LE(iw, 4);
          head.writeInt32LE(ih, 8);
          this.write('cover.bin', Buffer.concat([head, px]));
          this.draws += 1;
          log(`cover: picture ${this.draws} (${iw}x${ih})${this.visible ? '' : ' while not shown'}`);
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

  // ---- links for other apps
  // Hands the address to lipstick (the app for its scheme). ASCII only:
  // anything else is percent-encoded. Which schemes may go is the app's
  // call, here and in SFE_OPEN_SCHEMES (sfe-run.sh): the cover library sends
  // only those.
  open(url) {
    let u = String(url || '').slice(0, 8000);
    u = u.replace(/[^\x21-\x7e]/g, (c) => encodeURIComponent(c));
    const scheme = u.split(':')[0].toLowerCase();
    if (this.testOpen) {  // the PC tests: nothing opened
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

module.exports = { Cover };
