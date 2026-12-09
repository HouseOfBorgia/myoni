// theme.js -- Sailfish's look for Myoni's own UI, read the way Silica reads
// it: the ambience colours (dconf /desktop/jolla/theme, keys named after
// Silica's Theme properties), the theme pixel ratio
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
};

// The icons Myoni's UI uses (icon-m-*, icon-s-*), sent to the bar at once.
const UI_ICONS = [
  'icon-m-back', 'icon-m-forward', 'icon-m-refresh', 'icon-m-reset', 'icon-m-tabs',
  'icon-m-menu', 'icon-m-favorite', 'icon-m-favorite-selected', 'icon-m-search-on-page',
  'icon-m-link', 'icon-m-history', 'icon-m-downloads', 'icon-m-computer', 'icon-m-phone',
  'icon-m-tab-new', 'icon-m-incognito-new', 'icon-m-tab-close', 'icon-m-setting',
  'icon-m-dismiss', 'icon-m-close', 'icon-m-add', 'icon-m-up', 'icon-m-down',
  'icon-m-clear', 'icon-m-input-clear', 'icon-m-delete', 'icon-m-incognito',
  'icon-m-incognito-selected', 'icon-m-browser-location', 'icon-m-browser-camera',
  'icon-m-browser-microphone', 'icon-m-browser-notifications', 'icon-m-browser-permissions',
  'icon-m-website', 'icon-m-cancel', 'icon-m-search', 'icon-m-rotate-right',
  'icon-s-outline-secure', 'icon-s-warning', 'icon-s-filled-warning',
];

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
    const colors = {};
    for (const [k, d] of Object.entries(DEFAULT_COLORS))
      colors[k] = (t[k] && cssColor(t[k])) || d;
    this.colors = colors;
    // color_scheme: 0 light on dark, 1 dark on light (Silica's ColorScheme)
    this.light = t.color_scheme === '1' || t.colorScheme === '1';
    const r = parseFloat(s.theme_pixel_ratio || env('MYONI_THEME_RATIO', ''));
    this.ratioKnown = r > 0.5 && r < 5;
    this.ratio = this.ratioKnown ? r : 1.25;
    this.iconDir = this.findIcons(s.theme_icon_subdir);
    this.icons.clear();
    if (first)
      log(`theme: ratio ${this.ratio}${this.ratioKnown ? '' : ' (assumed)'}, ` +
          `unit ${this.unit().toFixed(3)} css px, icons ${this.iconDir || '(none: drawn ones)'}`);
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
          this.tex = 'data:image/png;base64,' + fs.readFileSync(path.join(d, 'graphic-shader-texture.png')).toString('base64');
          break;
        } catch (e) { /* next */ }
      }
    }
    return this.tex;
  }

  // CSS px per Silica unit (Silica's sizes are given at pixel ratio 1).
  // Without a known ratio: half a CSS px, the scale Myoni's UI had.
  unit() {
    return this.ratioKnown ? this.ratio / this.zoom : 0.5;
  }

  // What the bar needs: colours, sizes, the icons and the glass.
  forUi() {
    const icons = {};
    for (const n of UI_ICONS) {
      const u = this.icon(n);
      if (u)
        icons[n] = u;
    }
    return { colors: this.colors, light: this.light, unit: this.unit(), dev: 1 / this.zoom, icons,
             wallpaper: this.wallpaper(), texture: this.texture() };
  }
}

module.exports = { Theme };
