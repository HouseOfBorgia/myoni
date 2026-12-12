// webapps.js -- "Add to App Grid": a site as an app of its own. Each gets a
// launcher entry, ~/.local/share/applications/myoni-app-<key>.desktop (what
// lipstick shows in the App Grid), and an icon in ~/.local/share/myoni/apps/.
// The entry runs myoni-app.sh <address>: Myoni with that page only (no tabs
// button, no address editing), its own profile (~/.config/myoni-apps/<key>:
// its own logins and cookies), its own window and cover. Only files of the
// user's, nothing phone-wide; removing the entry file removes the app.
// The icon: the site's largest icon (web manifest, apple-touch-icon, link
// rel=icon), drawn by the bar (ui/cover.js) on a rounded square; the site's
// first letter if it has none.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { log, displayHost } = require('./util');

const ICON_PX = 256;
const ICON_MAX = 2 * 1024 * 1024;

function keyOf(url) {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 12);
}

// A desktop-entry Exec argument: quoted, with the characters the spec
// reserves escaped, and % doubled.
function execArg(s) {
  return '"' + String(s).replace(/[\\"`$]/g, (c) => '\\' + c).replace(/%/g, '%%') + '"';
}

// Desktop-entry strings stay on one line.
function oneLine(s) {
  return String(s).replace(/[\r\n\t]+/g, ' ').replace(/\\/g, '\\\\').trim();
}

class WebApps {
  // opts: render(spec) -> Promise<png data URL> (the bar draws), launcher
  // (path of myoni-app.sh), home (for tests)
  constructor(opts) {
    this.render = opts.render;
    this.launcher = opts.launcher;
    const home = opts.home || os.homedir();
    this.appsDir = path.join(home, '.local', 'share', 'applications');
    this.iconDir = path.join(home, '.local', 'share', 'myoni', 'apps');
  }

  // Myoni's own App Grid entry (myoni.desktop: myoni-app.sh with no address,
  // the harbour-myoni icon from the bundle), written when missing or out of
  // date. Only when running from the phone bundle (myoni-app.sh beside the
  // binary). The M3 package brings its own harbour-myoni.desktop instead.
  ensureLauncher(icon) {
    if (!fs.existsSync(this.launcher) || !fs.existsSync(icon))
      return;
    const entry = [
      '[Desktop Entry]',
      'Type=Application',
      'Name=Myoni',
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
    const file = path.join(this.appsDir, 'myoni.desktop');
    this.updateApps();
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

  // Web-app entries from before the marker word: Exec gets it, and the
  // X-Nemo-Single-Instance=no of M2.4 goes (lipstick raises the running copy
  // itself once it can match the window).
  updateApps() {
    let names = [];
    try {
      names = fs.readdirSync(this.appsDir).filter((n) => /^myoni-app-[0-9a-f]{12}\.desktop$/.test(n));
    } catch (e) {
      return;
    }
    for (const n of names) {
      const f = path.join(this.appsDir, n);
      const mark = n.slice(0, -'.desktop'.length);
      try {
        const s = fs.readFileSync(f, 'utf8');
        const t = s.replace(/^X-Nemo-Single-Instance=no\n/m, '')
          .replace(/^(Exec=.*?)( myoni-app-[0-9a-f]{12})?$/m, `$1 ${mark}`);
        if (t === s)
          continue;
        fs.writeFileSync(f + '.tmp', t);
        fs.renameSync(f + '.tmp', f);
        log(`web app entry updated: ${n}`);
      } catch (e) { /* left as it is */ }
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
      const r = await Promise.race([
        t.wc.session.fetch(url, { credentials: 'omit' }),
        new Promise((res, rej) => setTimeout(() => rej(new Error('timeout')), 5000)),
      ]);
      if (!r.ok)
        return null;
      const type = String(r.headers.get('content-type') || '').split(';')[0].trim();
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length > ICON_MAX)
        return null;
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
      img = i.src.startsWith('data:') ? i.src : await this.fetchData(t, i.src, false);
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
    const entry = [
      '[Desktop Entry]',
      'Type=Application',
      `Name=${name}`,
      `Comment=${oneLine(host)} in Myoni`,
      `Icon=${iconPath}`,
      `Exec=/bin/sh ${execArg(this.launcher)} ${execArg(url)} myoni-app-${key}`,
      'X-Nemo-Application-Type=no-invoker',
      `X-Myoni-WebApp=${oneLine(url)}`,
      '',
      '[X-Sailjail]',
      'Sandboxing=Disabled',
      '',
    ].join('\n');
    const file = path.join(this.appsDir, `myoni-app-${key}.desktop`);
    fs.writeFileSync(file + '.tmp', entry);
    fs.renameSync(file + '.tmp', file);
    log(`web app added: ${host} (${key})`);
    return { name, file };
  }
}

module.exports = { WebApps, keyOf };
