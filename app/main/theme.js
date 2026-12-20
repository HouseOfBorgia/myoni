// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// theme.js -- Sailfish's look for Myoni's own UI, read the way Silica reads
// it: the ambience colours (dconf /desktop/jolla/theme/color/<name>, e.g.
// color/highlight for Theme.highlightColor; the colours an ambience leaves
// out are derived from the highlight as Silica does), the text size
// (font/sizeCategory), the theme pixel ratio
// (/desktop/sailfish/silica/theme_pixel_ratio) and the theme's monochrome
// icons (/usr/share/themes/sailfish-default/silica/z<ratio>/icons-monochrome:
// white glyphs that Myoni tints, as Silica does). Nothing is copied into
// Myoni: on a PC without them the bar draws its own icons. Both dconf groups
// are logged at start, so a phone run shows the real values.
//   MYONI_THEME_ICONS=<dir>  another icon directory (PC tests: the SDK
//                            sysroot's z1.0)
//   MYONI_THEME_RATIO=<r>    the pixel ratio where dconf has none
//   MYONI_THEME_WALLPAPER=<image>  the wallpaper where dconf has none
// The glass behind the bar and its panels is the wallpaper apps show
// (/desktop/jolla/background/portrait/app_picture_filename), shrunk to a
// few dozen pixels: drawn stretched, it is the blurred wallpaper Atlantic
// and Silica's own chrome sample from.
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { EventEmitter } = require('events');
const { nativeImage } = require('electron');
const { log, env } = require('./util');

const SILICA = '/usr/share/themes/sailfish-default/silica';

// Silica's dark scheme with a blue ambience, where dconf has nothing.
const DEFAULT_COLORS = {
  primaryColor: '#ffffff',
  secondaryColor: 'rgba(255, 255, 255, 0.6)',
  highlightColor: '#6fcfff',
  secondaryHighlightColor: 'rgba(111, 207, 255, 0.6)',
  highlightBackgroundColor: '#2f9be0',
  highlightDimmerColor: '#0b2a40',
  overlayBackgroundColor: '#000000',
  // Theme.backgroundGlowColor (dconf color/backgroundGlow): the glow behind a
  // lit GlassItem (TextSwitch, the page stack's back indicator), what shows
  // its white light on a light ambience. Without one: none on a dark
  // ambience, the highlight dimmer on a light one (as Silica's Slider and
  // ProgressBar glow there)
  backgroundGlowColor: 'transparent',
};

// The icons Myoni's UI uses (icon-m-*, icon-s-*), sent to the bar at once.
// GlassItem's measured core and grain per Silica unit from the centre (glass())
const GLASS_FITS = {"on": [[1, 0.986, 0.963, 0.912, 0.857, 0.793, 0.719, 0.636, 0.558, 0.479, 0.415, 0.35, 0.295, 0.249, 0.217, 0.184, 0.166, 0.143, 0.124, 0.111, 0.092, 0.078, 0.065, 0.06, 0.051, 0.041, 0.032, 0.028, 0.023, 0.018, 0.014, 0.014, 0.014], [6.667, 6.667, 6.667, 6.667, 6.667, 0.791, 0.699, 0.699, 0.699, 0.699, 0.683, 0.545, 0.545, 0.514, 0.514, 0.499, 0.392, 0.392, 0.361, 0.284, 0.284, 0.246, 0.223, 0.176, 0.153, 0.13, 0.13, 0.092, 0.084, 0.084, 0.058, 0.054, 0.038]], "off": [[0.304, 0.3, 0.28, 0.251, 0.217, 0.179, 0.145, 0.111, 0.082, 0.058, 0.043, 0.029, 0.019, 0.014, 0.014, 0.01, 0.01, 0.005, 0.005, 0.005, 0.005, 0.005, 0.005], [0.415, 0.415, 0.415, 0.415, 0.415, 0.415, 0.415, 0.415, 0.367, 0.367, 0.286, 0.19, 0.174, 0.109, 0.077, 0.046, 0.029, 0.029, 0.029, 0.013, 0.006, 0.001, 0.001]], "back": [[1, 0.991, 0.982, 0.959, 0.905, 0.869, 0.819, 0.76, 0.697, 0.643, 0.579, 0.516, 0.462, 0.412, 0.357, 0.308, 0.271, 0.235, 0.204, 0.176, 0.149, 0.136, 0.118, 0.104, 0.095, 0.081, 0.072, 0.063, 0.054, 0.045, 0.041, 0.032, 0.032], [6.667, 6.667, 6.667, 6.667, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051, 0.051]]};
const UI_ICONS = [
  'icon-m-back', 'icon-m-forward', 'icon-m-refresh', 'icon-m-reset', 'icon-m-tabs', 'icon-m-browser-permissions',
  'icon-m-menu', 'icon-m-favorite', 'icon-m-favorite-selected', 'icon-m-search-on-page',
  'icon-m-link', 'icon-m-history', 'icon-m-downloads', 'icon-m-computer', 'icon-m-phone',
  'icon-m-tab-new', 'icon-m-incognito-new', 'icon-m-tab-close', 'icon-m-setting',
  'icon-m-dismiss', 'icon-m-close', 'icon-m-add', 'icon-m-up', 'icon-m-down',
  'icon-m-clear', 'icon-m-input-clear', 'icon-m-delete', 'icon-m-incognito',
  'icon-m-incognito-selected', 'icon-m-browser-location', 'icon-m-browser-camera',
  'icon-m-browser-microphone', 'icon-m-browser-notifications', 'icon-m-browser-permissions',
  'icon-m-website', 'icon-m-cancel', 'icon-m-search', 'icon-m-rotate', 'icon-m-pin',
  'icon-l-play', 'icon-l-pause', 'icon-m-answer', 'icon-m-share', 'icon-m-input-remove', 'icon-close-app',
  'icon-s-outline-secure', 'icon-s-warning', 'icon-s-filled-warning',
];

// Silica's font sizes at pixel ratio 1 (Theme.fontSizeExtraSmall .. ExtraLarge).
const FONT_BASE = { tiny: 20, xs: 24, s: 28, m: 32, l: 40, xl: 50 };
// Text size (Settings > Display), font/sizeCategory: Silica's multipliers
// (libsailfishsilica: Theme reads font/sizeCategory, font/sizeMultiplier
// and font/sizeThreshold).
const SIZE_CATEGORY = { normal: 1, large: 1.12, huge: 1.25, gigantic: 1.45 };

// "#aarrggbb" (Qt's form) or "#rrggbb" to [r, g, b, a]; null if neither.
function parseColor(s) {
  let m = /^#([0-9a-f]{2})?([0-9a-f]{6})$/i.exec(String(s || ''));
  if (!m)
    return null;
  const n = parseInt(m[2], 16);
  return [n >> 16, (n >> 8) & 255, n & 255, m[1] ? parseInt(m[1], 16) / 255 : 1];
}

// QColor::hueF of an RGB colour (0..1; -1 for greys, as Qt).
function hueF([r, g, b]) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  if (d === 0)
    return -1;
  let h = mx === r ? (g - b) / d : mx === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  h /= 6;
  return h < 0 ? h + 1 : h;
}

// QColor::setHsvF(h, s, v) to "#rrggbb" (h -1: grey).
function hsvHex(h, sat, v) {
  let r = v, g = v, b = v;
  if (h >= 0 && sat > 0) {
    const i = Math.floor(h * 6) % 6, f = h * 6 - Math.floor(h * 6);
    const p = v * (1 - sat), q = v * (1 - f * sat), t = v * (1 - (1 - f) * sat);
    [r, g, b] = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i];
  }
  return '#' + [r, g, b].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}

// Theme.highlightBackgroundFromColor / highlightDimmerFromColor
// (libsailfishsilica): the highlight's hue at full saturation; value 0.9 and
// 0.2 on dark ambiences, 1.0 and (saturation 0.6) 0.9 on light ones.
function derived(highlight, light) {
  const c = parseColor(highlight);
  if (!c)
    return {};
  const h = hueF(c);
  return light ? { highlightBackgroundColor: hsvHex(h, 1, 1), highlightDimmerColor: hsvHex(h, 0.6, 0.9) }
               : { highlightBackgroundColor: hsvHex(h, 1, 0.9), highlightDimmerColor: hsvHex(h, 1, 0.2) };
}

// "#aarrggbb" (Qt's form) or "#rrggbb" to CSS.
function cssColor(s) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{6})$/i.exec(s);
  if (!m)
    return /^#[0-9a-f]{6}$/i.test(s) ? s : null;
  const a = parseInt(m[1], 16) / 255;
  const n = parseInt(m[2], 16);
  return a >= 0.999 ? `#${m[2]}` : `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a.toFixed(3)})`;
}

// `dconf dump` output: {"key": value, "sub/key": value}, values as text with
// GVariant's quotes taken off strings.
function dump(dir) {
  let out = '';
  try {
    out = execFileSync('dconf', ['dump', dir], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    return null;
  }
  const o = {};
  let sect = '';
  for (const line of out.split('\n')) {
    const s = /^\[(.*)\]$/.exec(line);
    if (s) {
      sect = s[1] === '/' ? '' : `${s[1]}/`;
      continue;
    }
    const i = line.indexOf('=');
    if (i > 0) {
      let v = line.slice(i + 1).trim();
      if (/^'.*'$/.test(v))
        v = v.slice(1, -1);
      o[sect + line.slice(0, i)] = v;
    }
  }
  return o;
}

class Theme extends EventEmitter {
  constructor(zoom) {
    super();
    this.zoom = zoom;
    this.icons = new Map();   // name -> data URL
    this.load(true);
    this.watch();
  }

  load(first) {
    const t = dump('/desktop/jolla/theme/') || {};
    const s = dump('/desktop/sailfish/silica/') || {};
    const b = dump('/desktop/jolla/background/') || {};
    if (first) {
      const show = (o) => Object.entries(o).map(([k, v]) => `${k}=${String(v).slice(0, 48)}`).join(' ');
      log(`theme: /desktop/jolla/theme: ${show(t) || '(nothing)'}`);
      log(`theme: /desktop/sailfish/silica: ${show(s) || '(nothing)'}`);
      log(`theme: /desktop/jolla/background: ${show(b) || '(nothing)'}`);
    }
    this.wallFile = env('MYONI_THEME_WALLPAPER', '') || b['portrait/app_picture_filename'] ||
                    b['portrait/home_picture_filename'] || '';
    this.wall = undefined;
    // color_scheme: 0 light on dark, 1 dark on light (Silica's ColorScheme)
    this.light = t.color_scheme === '1' || t.colorScheme === '1';
    // color/highlight is Theme.highlightColor (older: highlightColor)
    const given = (k) => t[`color/${k.replace(/Color$/, '')}`] || t[k];
    const hl = given('highlightColor');
    const fill = hl ? derived(hl, this.light) : {};
    const colors = {};
    for (const [k, d] of Object.entries(DEFAULT_COLORS))
      colors[k] = cssColor(given(k)) || fill[k] || d;
    if (this.light && !cssColor(given('backgroundGlowColor')))
      colors.backgroundGlowColor = colors.highlightDimmerColor;
    this.colors = colors;
    // Text size: the category's multiplier, or font/sizeMultiplier when set;
    // font/sizeThreshold caps every size (device px).
    const mult = parseFloat(t['font/sizeMultiplier']);
    this.fontMult = mult > 0 ? mult : (SIZE_CATEGORY[t['font/sizeCategory']] || 1);
    this.fontCap = parseInt(t['font/sizeThreshold'], 10) || 0;
    const r = parseFloat(s.theme_pixel_ratio || env('MYONI_THEME_RATIO', ''));
    this.ratioKnown = r > 0.5 && r < 5;
    this.ratio = this.ratioKnown ? r : 1.25;
    // Screen.topCutout (device px): the camera notch's height, from the
    // cutouts [[x, y, w, h], ...] that touch the top edge. Silica's headers
    // keep their text below it.
    this.cutoutTop = 0;
    try {
      for (const c of JSON.parse(String(s.cutouts || '[]')))
        if (Array.isArray(c) && c.length >= 4 && Number(c[1]) <= 0)
          this.cutoutTop = Math.max(this.cutoutTop, Number(c[1]) + Number(c[3]));
    } catch (e) { /* none */ }
    this.iconDir = this.findIcons(s.theme_icon_subdir);
    this.icons.clear();
    if (first) {
      log(`theme: ratio ${this.ratio}${this.ratioKnown ? '' : ' (assumed)'}, ` +
          `unit ${this.unit().toFixed(3)} css px, icons ${this.iconDir || '(none: drawn ones)'}`);
      const f = this.fonts();
      log(`theme: colours ${Object.entries(colors).map(([k, v]) => `${k.replace(/Color$/, '')} ${v}`).join(', ')}; ` +
          `text x${this.fontMult}${this.fontCap ? ` max ${this.fontCap}` : ''}: ` +
          Object.entries(f).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' ') + ' css px');
    }
  }

  // dconf tells when the ambience changes; reread then (once per burst).
  watch() {
    let p;
    try {
      p = spawn('dconf', ['watch', '/desktop/jolla/'], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch (e) {
      return;
    }
    p.on('error', () => {});
    let t = null;
    p.stdout.on('data', () => {
      clearTimeout(t);
      t = setTimeout(() => {
        this.load(false);
        log('theme: ambience changed');
        this.emit('changed');
      }, 400);
    });
    this.watcher = p;
  }

  stop() {
    if (this.watcher)
      this.watcher.kill();
  }

  findIcons(subdir) {
    const own = env('MYONI_THEME_ICONS', '');
    if (own)
      return fs.existsSync(own) ? own : null;
    const at = (z) => path.join(SILICA, z, 'icons-monochrome');
    if (subdir && fs.existsSync(at(subdir)))
      return at(subdir);
    let dirs = [];
    try {
      dirs = fs.readdirSync(SILICA).filter((d) => /^z[0-9.]+$/.test(d) && fs.existsSync(at(d)));
    } catch (e) {
      return null;
    }
    if (!dirs.length)
      return null;
    // the closest to the ratio, larger first (scaled down stays sharp)
    dirs.sort((a, b) => Math.abs(parseFloat(a.slice(1)) - this.ratio) - Math.abs(parseFloat(b.slice(1)) - this.ratio) ||
                        parseFloat(b.slice(1)) - parseFloat(a.slice(1)));
    return at(dirs[0]);
  }

  icon(name) {
    if (!this.iconDir || !/^icon-[a-z0-9-]+$/.test(name))
      return null;
    if (!this.icons.has(name)) {
      let url = null;
      try {
        url = 'data:image/png;base64,' + fs.readFileSync(path.join(this.iconDir, `${name}.png`)).toString('base64');
      } catch (e) { /* not in this theme */ }
      this.icons.set(name, url);
    }
    return this.icons.get(name);
  }

  // An icon's coverage for a page (drawn on a canvas there: a page's
  // Content-Security-Policy may refuse data: images). {w, h, a} or null.
  alpha(name) {
    if (!this.iconDir || !/^icon-[a-z0-9-]+$/.test(name))
      return null;
    const img = nativeImage.createFromPath(path.join(this.iconDir, `${name}.png`));
    if (img.isEmpty())
      return null;
    const { width: w, height: h } = img.getSize();
    const bgra = img.toBitmap();
    const a = Buffer.alloc(w * h);
    for (let i = 0; i < w * h; i++)
      a[i] = bgra[i * 4 + 3];
    return { w, h, a: a.toString('base64') };
  }

  // A colour image of the theme (icons/, beside icons-monochrome: e.g. the
  // text selection handles), its PNG as base64, for a page to decode; null
  // without it.
  image(name) {
    if (!this.iconDir || !/^icon-[a-z0-9-]+$/.test(name))
      return null;
    try {
      return fs.readFileSync(path.join(path.dirname(this.iconDir), 'icons', `${name}.png`)).toString('base64');
    } catch (e) {
      return null;
    }
  }

  // The wallpaper, shrunk (see the top), as a data URL; null without one.
  wallpaper() {
    if (this.wall === undefined) {
      this.wall = null;
      const f = this.wallFile.replace(/^file:\/\//, '');
      if (f) {
        const img = nativeImage.createFromPath(f);
        if (!img.isEmpty()) {
          const { width: w, height: h } = img.getSize();
          this.wall = img.resize({ width: 48, height: Math.max(1, Math.round(48 * h / w)), quality: 'best' }).toDataURL();
          log(`theme: wallpaper ${f} (${w}x${h})`);
        } else {
          log(`theme: wallpaper ${f} not readable`);
        }
      }
    }
    return this.wall;
  }

  // The fine grain Silica lays over its glass (graphic-shader-texture).
  texture() {
    if (this.tex === undefined) {
      this.tex = null;
      const dirs = [this.iconDir && path.join(this.iconDir, '..', 'icons'), path.join(SILICA, 'icons')];
      for (const d of dirs.filter(Boolean)) {
        try {
          const b = fs.readFileSync(path.join(d, 'graphic-shader-texture.png'));
          this.tex = 'data:image/png;base64,' + b.toString('base64');
          this.texW = b.length > 24 ? b.readUInt32BE(16) : 16;   // PNG width: drawn one texel per screen pixel
          break;
        } catch (e) { /* next */ }
      }
    }
    return this.tex;
  }

  // Silica's GlassItem lights, as masks for the bar (bar.css .gi): a
  // TextSwitch on and off, the page stack's back indicator. Made here from
  // the phone's own grain texture (Jolla's theme, not shipped with Myoni):
  // a smooth core plus the lit grain, alpha = min(1, core(d) + grain(d) *
  // texel), d in Silica units from the centre; 96 px = 64 units at ratio
  // 1.5. The core and grain curves were measured on the phone (Jolla Phone
  // 2026, Settings > Location, 2026-12-13: per ring of 1 unit around each
  // light's centre, core = the 25th percentile, grain from the texture's
  // levels less the background's own; 6.667 = saturated). Without the
  // texture (a PC), the core alone.
  glass() {
    if (this.lights !== undefined)
      return this.lights;
    this.lights = null;
    let tex = null, tw = 16, th = 16;
    const dirs = [this.iconDir && path.join(this.iconDir, '..', 'icons'), path.join(SILICA, 'icons')];
    for (const d of dirs.filter(Boolean)) {
      const img = nativeImage.createFromPath(path.join(d, 'graphic-shader-texture.png'));
      if (!img.isEmpty()) {
        ({ width: tw, height: th } = img.getSize());
        tex = img.toBitmap();
        break;
      }
    }
    const texel = (x, y) => (tex ? tex[(((y % th) + th) % th * tw + (((x % tw) + tw) % tw)) * 4 + 3] / 255 : 0);
    const at = (arr, u) => {
      const n = arr.length - 1;
      if (u >= n)
        return arr[n] * Math.max(0, 1 - (u - n) / 2);
      const i = Math.floor(u), f = u - i;
      return arr[i] * (1 - f) + arr[i + 1] * f;
    };
    const R = 48;
    const out = {};
    for (const [name, [core, grain]] of Object.entries(GLASS_FITS)) {
      const px = Buffer.alloc(4 * 2 * R * 2 * R);
      for (let y = 0; y < 2 * R; y++) {
        for (let x = 0; x < 2 * R; x++) {
          const d = Math.hypot(x + 0.5 - R, y + 0.5 - R) / 1.5;
          const a = Math.round(255 * Math.min(1, at(core, d) + at(grain, d) * texel(x - R, y - R)));
          px.fill(a, (y * 2 * R + x) * 4, (y * 2 * R + x) * 4 + 4);   // white, premultiplied
        }
      }
      out[name] = nativeImage.createFromBitmap(px, { width: 2 * R, height: 2 * R }).toDataURL();
    }
    this.lights = out;
    return out;
  }

  // CSS px per Silica unit (Silica's sizes are given at pixel ratio 1).
  // Without a known ratio: half a CSS px, the scale Myoni's UI had.
  unit() {
    return this.ratioKnown ? this.ratio / this.zoom : 0.5;
  }

  // Font sizes in CSS px, as Silica computes them: the base size at the
  // pixel ratio, times the multiplier, which for each size above medium is
  // brought 30% closer to 1 again; then capped by the threshold.
  fonts() {
    const out = {};
    let m = this.fontMult;
    for (const [k, base] of Object.entries(FONT_BASE)) {
      if (k === 'l' || k === 'xl')
        m = m > 1 ? 1 + (m - 1) * 0.7 : m;
      if (!this.ratioKnown) {
        out[k] = base * m * this.unit();
        continue;
      }
      let px = Math.round(Math.round(base * this.ratio) * m);
      if (this.fontCap > 0)
        px = Math.min(px, this.fontCap);
      out[k] = px / this.zoom;
    }
    return out;
  }

  // What the bar needs: colours, sizes, the icons and the glass.
  forUi() {
    const icons = {};
    for (const n of UI_ICONS) {
      const u = this.icon(n);
      if (u)
        icons[n] = u;
    }
    return { colors: this.colors, light: this.light, unit: this.unit(), dev: 1 / this.zoom, icons, fonts: this.fonts(),
             wallpaper: this.wallpaper(), texture: this.texture(), textureSize: this.texW || 16, glass: this.glass(),
             cutoutTop: this.cutoutTop || 0 };
  }
}

module.exports = { Theme };
