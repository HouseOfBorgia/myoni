// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// webapps.js -- "Add to App Grid": a site as an app of its own. Each gets a
// launcher entry, ~/.local/share/applications/myoni-app-<key>.desktop (what
// lipstick shows in the App Grid), and an icon in ~/.local/share/myoni/apps/.
// The entry runs myoni-app.sh <address>: Myoni with that page only (no tabs
// button, no address editing), its own profile (~/.config/myoni-apps/<key>:
// its own logins and cookies), its own window and cover. Only files of the
// user's, nothing phone-wide; removing the entry file removes the app.
// The entries are Type=Link (URL=https://myoni-app.invalid/<key>): the App
// Grid's "uninstall" (org.sailfishos.installationhandler) deletes a Link's
// file itself, and looks any other type up as a package, which ours aren't
// ("Failed to uninstall": the icon stayed). Lipstick opens a Link with
// QDesktopServices::openUrl (LauncherItem::launchWithArguments), which goes
// anywhere only for http, https and mailto (lipstick's own URL handlers);
// its OpenFileAgent then looks for an app whose MimeType has
// x-url-handler/<the URL's host> (hidden ones too) and launches it with the
// URL: myoni-url.desktop, myoni-app.sh again. (M4.3's x-myoni-app:<key>
// went nowhere.) The entry keeps its Exec line too: lipstick ties a window
// to its icon by the Exec line's words.
// The icon: the site's largest icon (web manifest, apple-touch-icon, link
// rel=icon), drawn by the bar (ui/cover.js) on a rounded square; the site's
// first letter if it has none.
// PARKED 2026-12-24 (PLAN.md): only with MYONI_WEBAPPS=1, outside the package.
// The package's sandbox may no longer write App Grid entries.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { log, displayHost } = require('./util');
const { fetchSafe } = require('./safefetch');

const ICON_PX = 256;
const SCHEME = 'x-myoni-app';             // M4.3's, still understood
const APP_HOST = 'myoni-app.invalid';      // .invalid: never a real site
const HANDLER = 'myoni-url.desktop';
const OLD_HANDLER = 'myoni-open.desktop';  // M4.3's (x-myoni-app:)
const ICON_MAX = 2 * 1024 * 1024;
// the harbour-myoni package's App Grid entry ("Myoni")
const PACKAGE_ENTRY = '/usr/share/applications/harbour-myoni.desktop';

function keyOf(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 12);
}

// A desktop-entry Exec argument: quoted, with the characters the spec
// reserves escaped, and % doubled.
function execArg(s) {
  return '"' + String(s).replace(/[\\"`$]/g, (c) => '\\' + c).replace(/%/g, '%%') + '"';
}

// The address for Exec with " ` $ \ percent-encoded (the same address to a
// server): the spec escapes them twice over (key-file string, then Exec
// quoting), which parsers read differently (GLib refuses a lone \$).
function execSafe(url) {
  return String(url).replace(/["`$\\]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// Desktop-entry strings stay on one line.
function oneLine(s) {
  return String(s).replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g, ' ').replace(/\\/g, '\\\\').trim();
}

// mimeapps.list text s without the line "<mime>=<id>;" (M4.3 wrote one;
// nothing else in the file changes).
function withoutDefault(s, mime, id) {
  const line = `${mime}=${id};`;
  return s.split('\n').filter((l) => l.trim() !== line).join('\n');
}

// A web app's App Grid entry (see the top). Name and host as they go in
// the file (oneLine'd); the address is a URL Chromium gave (one line, no
// backslashes), so the same in X-Myoni-WebApp and, quoted, in Exec.
function appEntry({ name, host, icon, url: raw, key, launcher }) {
  // and should one ever hold a control character or a space: encoded, so
  // the entry's lines stay its own
  const url = String(raw).replace(/[\x00-\x20\x7f]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase());
  return [
    '[Desktop Entry]',
    'Type=Link',
    `Name=${name}`,
    `Comment=${host} in Myoni`,
    `Icon=${icon}`,
    `URL=https://${APP_HOST}/${key}`,
    `Exec=/bin/sh ${execArg(launcher)} ${execArg(execSafe(url))} myoni-app-${key}`,
    'X-Nemo-Application-Type=no-invoker',
    `X-Myoni-WebApp=${url}`,
    '',
    '[X-Sailjail]',
    'Sandboxing=Disabled',
    '',
  ].join('\n');
}

function writeAtomic(file, text) {
  fs.writeFileSync(file + '.tmp', text);
  fs.renameSync(file + '.tmp', file);
}

class WebApps {
  // opts: render(spec) -> Promise<png data URL> (the bar draws), launcher
  // (path of myoni-app.sh), home (for tests)
  constructor(opts) {
    this.render = opts.render;
    this.launcher = opts.launcher;
    this.packageEntry = opts.packageEntry || PACKAGE_ENTRY;
    const home = opts.home || os.homedir();
    this.appsDir = path.join(home, '.local', 'share', 'applications');
    this.iconDir = path.join(home, '.local', 'share', 'myoni', 'apps');
  }

  // Myoni's own App Grid entry. From the phone bundle (~/myoni, myoni-app.sh
  // beside the binary): myoni.desktop (myoni-app.sh with no address, the
  // harbour-myoni icon from the bundle), written when missing or out of
  // date; named "Myoni dev" while the harbour-myoni package is installed too
  // (its own entry is "Myoni"). From the package (packaged): no entry of its
  // own; a myoni.desktop whose bundle is gone goes. Either way the web apps'
  // entries and their opener are pointed at the running copy's launcher.
  ensureLauncher(icon, packaged, apps = true) {
    this.myoniIcon = icon;
    if (!fs.existsSync(this.launcher) || !fs.existsSync(icon))
      return;
    const file = path.join(this.appsDir, 'myoni.desktop');
    if (apps) {
      this.updateApps();
      this.ensureLinkHandler(icon, packaged);
    }
    if (packaged) {
      this.dropStaleEntry(file);
      return;
    }
    const entry = [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${fs.existsSync(this.packageEntry) ? 'Myoni dev' : 'Myoni'}`,
      'Comment=Web browser',
      `Icon=${icon}`,
      // the bare last word is the marker lipstick matches windows by
      // (myoni-app.sh hands it to the binary as myoni-entry:/<marker>; see there)
      `Exec=/bin/sh ${execArg(this.launcher)} myoni-browser`,
      'X-Nemo-Application-Type=no-invoker',
      '',
      '[X-Sailjail]',
      'Sandboxing=Disabled',
      '',
    ].join('\n');
    try {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === entry)
        return;
      fs.mkdirSync(this.appsDir, { recursive: true });
      fs.writeFileSync(file + '.tmp', entry);
      fs.renameSync(file + '.tmp', file);
      log('Myoni added to the App Grid (myoni.desktop)');
    } catch (e) {
      log(`App Grid entry not written: ${e.message}`);
    }
  }

  // The bundle's myoni.desktop, once its launcher is gone (~/myoni removed):
  // the package's own entry stays the only Myoni.
  dropStaleEntry(file) {
    try {
      const m = /^Exec=\/bin\/sh "((?:[^"\\]|\\.)+)" myoni-browser$/m.exec(fs.readFileSync(file, 'utf8'));
      if (m && !fs.existsSync(m[1].replace(/\\(.)/g, '$1'))) {
        fs.unlinkSync(file);
        log('myoni.desktop removed: its bundle is gone (the package has its own entry)');
      }
    } catch (e) { /* none */ }
  }

  // Web-app entries of earlier Myonis become Link entries (see the top),
  // with the marker word (M2.5) and without X-Nemo-Single-Instance=no (M2.4).
  // Icons whose entry is gone (removed in the App Grid) go too; the app's
  // profile (logins) stays, as a package's data does when it's uninstalled.
  updateApps() {
    let names = [];
    try {
      names = fs.readdirSync(this.appsDir).filter((n) => /^myoni-app-[0-9a-f]{12}\.desktop$/.test(n));
    } catch (e) {
      return;
    }
    const keys = new Set();
    for (const n of names) {
      const f = path.join(this.appsDir, n);
      const key = n.slice('myoni-app-'.length, -'.desktop'.length);
      keys.add(key);
      try {
        const s = fs.readFileSync(f, 'utf8');
        const get = (k) => ((new RegExp(`^${k}=(.*)$`, 'm')).exec(s) || [])[1] || '';
        const url = get('X-Myoni-WebApp');
        if (!url)
          continue;
        const t = appEntry({ name: get('Name'), host: get('Comment').replace(/ in Myoni$/, ''), icon: get('Icon'),
          url, key, launcher: this.launcher });
        if (t === s)
          continue;
        writeAtomic(f, t);
        log(`web app entry updated: ${n}`);
      } catch (e) { /* left as it is */ }
    }
    try {
      for (const n of fs.readdirSync(this.iconDir)) {
        const m = /^([0-9a-f]{12})\.png$/.exec(n);
        if (m && !keys.has(m[1])) {
          fs.unlinkSync(path.join(this.iconDir, n));
          log(`web app removed in the App Grid: ${m[1]} (its icon goes; its profile stays)`);
        }
      }
    } catch (e) { /* no icons */ }
  }

  // The opener of the web apps' Link entries (see the top): hidden, for
  // https://myoni-app.invalid/<key> (and M4.3's x-myoni-app:<key>). A new
  // file name: lipstick keeps the MimeType list of an entry it has read.
  // M4.3's opener and its mimeapps.list line go. The package's runs Myoni in
  // its sandbox: sailjail with the package entry's permissions (the command
  // line matches that entry's ExecDBus, /usr/bin/harbour-myoni %u).
  ensureLinkHandler(icon, packaged) {
    const entry = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Myoni web app',
      'NoDisplay=true',
      `Icon=${icon}`,
      packaged ? `Exec=/usr/bin/sailjail -p harbour-myoni.desktop /usr/bin/harbour-myoni %u`
        : `Exec=/bin/sh ${execArg(this.launcher)} %u`,
      `MimeType=x-url-handler/${APP_HOST};x-scheme-handler/${SCHEME};`,
      'X-Nemo-Application-Type=no-invoker',
      '',
      '[X-Sailjail]',
      'Sandboxing=Disabled',
      '',
    ].join('\n');
    try {
      fs.mkdirSync(this.appsDir, { recursive: true });
      const file = path.join(this.appsDir, HANDLER);
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== entry)
        writeAtomic(file, entry);
      const old = path.join(this.appsDir, OLD_HANDLER);
      if (fs.existsSync(old)) {
        fs.unlinkSync(old);
        log(`web app opener ${OLD_HANDLER} replaced by ${HANDLER}`);
      }
      const list = path.join(this.appsDir, 'mimeapps.list');
      let s = null;
      try { s = fs.readFileSync(list, 'utf8'); } catch (e) { /* none */ }
      const t = s === null ? null : withoutDefault(s, `x-scheme-handler/${SCHEME}`, OLD_HANDLER);
      if (t !== s) {
        writeAtomic(list, t);
        log(`mimeapps.list: M4.3's x-myoni-app line taken out`);
      }
    } catch (e) {
      log(`web app opener not written: ${e.message}`);
    }
  }

  // What the page says about itself: name, colour, icons (from its world).
  async about(t) {
    const code = `(() => {
      const abs = (u) => { try { return new URL(u, location.href).href; } catch (e) { return ''; } };
      const icons = [];
      for (const l of document.querySelectorAll('link[rel~="icon"], link[rel~="apple-touch-icon"], link[rel~="apple-touch-icon-precomposed"]')) {
        const n = parseInt(String(l.getAttribute('sizes') || '').split(/[x\\s]/i)[0], 10) || (/apple/.test(l.rel) ? 180 : 0);
        icons.push({ src: abs(l.getAttribute('href')), size: n });
      }
      const m = document.querySelector('link[rel="manifest"]');
      const meta = (n) => { const e = document.querySelector('meta[name="' + n + '"], meta[property="' + n + '"]'); return e ? String(e.content || '') : ''; };
      return { icons, manifest: m ? abs(m.getAttribute('href')) : '', appName: meta('application-name') || meta('apple-mobile-web-app-title'),
               site: meta('og:site_name'), color: meta('theme-color') };
    })()`;
    try {
      return await t.wc.executeJavaScript(code, false) || {};
    } catch (e) {
      return {};
    }
  }

  async fetchData(t, url, wantJson) {
    try {
      // public addresses only, at most ICON_MAX read (main/safefetch.js)
      const r = await fetchSafe(t.wc.session, url, { max: ICON_MAX, timeout: 5000 });
      if (!r)
        return null;
      const type = r.type;
      const b = r.buf;
      if (wantJson)
        return JSON.parse(b.toString('utf8'));
      const t2 = /^image\//.test(type) ? type : /\.svg(\?|$)/i.test(url) ? 'image/svg+xml' : /\.ico(\?|$)/i.test(url) ? 'image/x-icon' : 'image/png';
      return `data:${t2};base64,${b.toString('base64')}`;
    } catch (e) {
      return null;
    }
  }

  async add(t) {
    const url = t.url;
    let host = displayHost(url);
    const a = await this.about(t);
    let name = a.appName || '';
    const icons = Array.isArray(a.icons) ? a.icons.slice(0, 20) : [];
    let color = a.color || '';
    if (a.manifest && /^https:/.test(a.manifest)) {
      const m = await this.fetchData(t, a.manifest, true);
      if (m && typeof m === 'object') {
        name = name || String(m.short_name || m.name || '');
        color = color || String(m.theme_color || '');
        for (const i of Array.isArray(m.icons) ? m.icons.slice(0, 20) : []) {
          let src = '';
          try { src = new URL(String(i.src || ''), a.manifest).href; } catch (e) { continue; }
          const n = parseInt(String(i.sizes || '').split(/[x\s]/i)[0], 10) || 0;
          // maskable icons are cut to a shape by their makers' systems: plain first
          icons.push({ src, size: /maskable/.test(String(i.purpose || '')) ? n - 1 : n });
        }
      }
    }
    name = oneLine(name || a.site || t.title || host).slice(0, 60) || host;
    // biggest first; favicon.ico as the last try
    icons.sort((x, y) => y.size - x.size);
    try { icons.push({ src: new URL('/favicon.ico', url).href, size: 0 }); } catch (e) { /* none */ }
    let img = null;
    for (const i of icons) {
      if (!/^https?:|^data:image\//.test(i.src))
        continue;
      // a data: icon within ICON_MAX too (base64: 4 characters for 3 bytes)
      img = i.src.startsWith('data:') ? (i.src.length <= ICON_MAX / 3 * 4 + 200 ? i.src : null) : await this.fetchData(t, i.src, false);
      if (img)
        break;
    }
    const png = await this.render({ kind: 'icon', w: ICON_PX, h: ICON_PX, img, letter: (name || host).slice(0, 1), color });
    if (typeof png !== 'string' || !png.startsWith('data:image/png;base64,'))
      throw new Error('the icon could not be drawn');

    const key = keyOf(url);
    fs.mkdirSync(this.iconDir, { recursive: true });
    fs.mkdirSync(this.appsDir, { recursive: true });
    const iconPath = path.join(this.iconDir, `${key}.png`);
    fs.writeFileSync(iconPath, Buffer.from(png.slice(22), 'base64'));
    const entry = appEntry({ name, host: oneLine(host), icon: iconPath, url, key, launcher: this.launcher });
    const file = path.join(this.appsDir, `myoni-app-${key}.desktop`);
    writeAtomic(file, entry);
    this.ensureLinkHandler(this.myoniIcon || iconPath);
    log(`web app added: ${host} (${key})`);
    return { name, file };
  }
}

module.exports = { WebApps, keyOf, withoutDefault, APP_HOST, HANDLER };
