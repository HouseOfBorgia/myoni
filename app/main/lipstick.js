// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// lipstick.js -- Myoni in lipstick, the Sailfish home screen, on the
// runtime's Cover (electron-sailfish's cover.js: the cover file protocol,
// buttons, links for other apps, raise, background):
//   - what Myoni's cover shows: the shown page (a snapshot, title, site),
//     the tab a tap on the cover goes back to; what plays in another tab
//     under it ("now playing": title, artist or site); the playing tab's
//     artwork and title when it is the shown one (operator 2026-12-21: the
//     cover showed the playing tab, not the one being read). Drawn by the
//     bar (ui/cover.js);
//   - the cover button: play/pause while a tab has media; lipstick calls the
//     helper, which says so, and Myoni sends PlayPause to its own MPRIS
//     player (Chromium's, the one the lock screen uses);
//   - which links go to other apps (OUTSIDE: mailto:, tel:, sms:, geo:, ...).
// index.js hides the pages while lipstick has Myoni's window in the
// background, so Chromium throttles them (no frames, slow timers, no video
// decoding for what nobody sees; sound plays on).
'use strict';

const { Cover } = require('electron-sailfish');
const { log, displayHost } = require('./util');
const { fetchSafe } = require('./safefetch');
const { sizeOf } = require('./imgsize');

const ART_MAX = 4 * 1024 * 1024;
const ART_SIDE = 3200;   // px: podcasts' pictures go up to 3000
const TEXT_MAX = 300;    // of a title: more than the cover shows
// Schemes handed to other apps. Others stay refused (javascript:, file:,
// chrome:, intent:, ... and anything unknown).
const OUTSIDE = /^(mailto|tel|sms|smsto|mms|geo|maps|sip|callto|xmpp|matrix|magnet|webcal|market|spotify|tg|whatsapp|signal|sgnl|zoommtg|msteams):/i;

// A page's artwork for the bar to draw, or null: one that reads as a PNG,
// JPEG or WebP and isn't huge once decoded.
function picture(b) {
  const said = sizeOf(b);
  if (!said || said.width > ART_SIDE || said.height > ART_SIDE)
    return null;
  return `data:${said.type};base64,${b.toString('base64')}`;
}

class Lipstick {
  // opts: helper (send(obj)), tabs, render(spec) -> Promise<dataURL png>,
  // background(hidden), close()
  constructor(opts) {
    this.helper = opts.helper;
    this.tabs = opts.tabs;
    this.render = opts.render;
    this.mediaTab = null;
    this.playing = false;
    this.statusTimer = null;
    this.cover = new Cover({
      helper: opts.helper,
      draw: (a) => this.drawCover(a),
      onAction: (n) => this.action(n),
      onBackground: opts.background || (() => {}),
      onClose: opts.close || (() => {}),
      testOpen: process.env.MYONI_TEST_OPEN === '1',
    });
    this.cover.onVisible = (v) => { if (v) this.askStatus(0); };
  }

  get appVisible() { return this.cover.appVisible; }
  start() { this.cover.start(); }
  stop() { this.cover.stop(); }
  raise() { this.cover.raise(); }
  schedule(ms, fresh) { this.cover.schedule(ms, fresh); }

  // ---- helper events
  event(ev) {
    if (ev.ev === 'mpris-status') {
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
    } else {
      this.cover.event(ev);
    }
  }

  // the cover's button (the only one: play/pause)
  action(n) {
    if (n === 0 && this.mediaTab) {
      this.helper.send({ op: 'mpris', cmd: 'PlayPause' });
      // shown at once; the player's own state confirms it
      this.playing = !this.playing;
      this.pushActions();
      this.cover.schedule(300);
      this.askStatus(600);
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

  coverChanged(ms) {
    this.cover.changed(ms);
  }

  pushActions() {
    this.cover.setActions(this.mediaTab ? [`image://theme/icon-cover-${this.playing ? 'pause' : 'play'}`] : []);
  }

  // ---- the picture: the bar draws it from spec()
  async drawCover({ w, h, fresh }) {
    if (fresh)
      this.fresh = true;
    return this.render(await this.spec(w, h));
  }

  // (the texts are the page's, or a file's name: cut here, not sent whole)
  async spec(w, h) {
    const s = await this.said(w, h);
    const cut = (o) => { for (const k of ['title', 'sub']) o[k] = String(o[k] || '').slice(0, TEXT_MAX); };
    cut(s);
    if (s.now)
      cut(s.now);
    return s;
  }

  async said(w, h) {
    const s = { w, h, buttons: !!(this.cover.service && this.mediaTab) };
    const m = this.mediaTab && !this.mediaTab.wc.isDestroyed() ? this.mediaTab : null;
    const t = this.tabs.active;
    const md = m && !m.priv ? await this.metadata(m) : null;
    if (m && !m.priv && (m === t || !t || t.url === 'about:blank')) {
      s.kind = 'media';
      s.playing = this.playing;
      s.title = (md && md.title) || m.title || displayHost(m.url) || 'Myoni';
      s.sub = (md && md.artist) || displayHost(m.url) || '';
      s.img = md && md.art ? await this.artwork(m, md.art) : null;
      if (!s.img)
        s.img = m.thumb || null;
      return s;
    }
    if (m) {
      // another tab plays: a line for it (nothing of a private tab's)
      s.now = m.priv ? { title: 'Private tab', sub: '' }
        : { title: (md && md.title) || m.title || displayHost(m.url) || '', sub: (md && md.artist) || displayHost(m.url) || '' };
      s.now.playing = this.playing;
    }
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
    if (src.startsWith('data:image/')) {
      const m = src.length < ART_MAX && /^data:image\/[a-z+.-]+;base64,(.*)$/is.exec(src);
      return m ? picture(Buffer.from(m[1], 'base64')) : null;
    }
    if (this.artCache && this.artCache.src === src)
      return this.artCache.data;
    try {
      // public addresses only, at most ART_MAX read (main/safefetch.js)
      const r = await fetchSafe(t.wc.session, src, { max: ART_MAX, timeout: 3000 });
      if (!r || !/^image\//.test(r.type))
        return null;
      const data = picture(r.buf);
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

  open(url) {
    return this.cover.open(url);
  }
}

module.exports = { Lipstick };
