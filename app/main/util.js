// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// util.js -- logging, settings from the environment, address fixup.
'use strict';

const T0 = Date.now();

// "[myoni] t=<s> ..." on stderr: tools/myoni.sh greps these for its report.
// The package's log stays on the phone between runs, so it says nothing of
// where the user has been: sites are left out (plain), unless the user made
// the file "debug" in Myoni's profile (main/index.js).
let sites = false;
// Without the debug file at most so many lines in 10 s: much of what is
// logged, a page can make happen (tools/hostile.mjs), and the log must not
// fill the phone.
const MOST = 300;
let since = 0, count = 0;
function log(s) {
  if (!sites) {
    const now = Date.now();
    if (now - since > 10000) {
      if (count > MOST)
        process.stderr.write(`[myoni] t=${uptime()} ${count - MOST} lines left out\n`);
      since = now;
      count = 0;
    }
    if (++count > MOST)
      return;
  }
  // (one line, of a line's length: some of it can be a page's words)
  s = String(s).slice(0, 2000).replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ');
  process.stderr.write(`[myoni] t=${uptime()} ${sites ? s : plain(s)}\n`);
}
function logSites(on) {
  sites = !!on;
}

// A line without addresses and host names. The parts of Myoni that name
// files or versions lose some of those too; that is the cheaper mistake.
function plain(s) {
  return String(s)
    .replace(/\b(?:https?|wss?|ftp|blob|data|file|view-source):\S+/gi, '<address>')
    .replace(/(?<![\w.-])(?:[\p{L}\p{N}_](?:[\p{L}\p{N}_-]*[\p{L}\p{N}_])?\.)+(?:\p{L}{2,}|xn--[a-z0-9-]+)\.?(?::\d+)?(?:\/[^\s)]*)?/gu,
             (m) => (/^[\w-]+\.(js|json|bin|log|so|gz|db|desktop|conf)$/.test(m) ? m : '<site>'))
    .replace(/(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?![\w.])/g, '<site>')
    .replace(/\[[0-9a-f:.]*:[0-9a-f:.]*\](?::\d+)?/gi, '<site>')
    .replace(/\blocalhost(?::\d+)?\b/gi, '<site>');
}

// Seconds since start, as in the log lines.
function uptime() {
  return ((Date.now() - T0) / 1000).toFixed(2);
}

function env(k, d) {
  const v = process.env[k];
  return v === undefined || v === '' ? d : v;
}

function envb(k, d) {
  const v = env(k, null);
  return v === null ? d : v === '1' || v === 'true';
}

// Settings for this run. tools/myoni.sh sets them from its arms.
const cfg = {
  url: env('MYONI_URL', ''),                       // open only this (no session restore)
  app: env('MYONI_APP', ''),                       // a web app's address (myoni-app.sh)
  // web apps from the App Grid: parked (PLAN.md, 2026-12-24); development only,
  // the package's sandbox can't write App Grid entries (harbour-myoni.profile)
  webApps: envb('MYONI_WEBAPPS', false),
  zoom: Math.min(5, Math.max(0.25, parseFloat(env('MYONI_ZOOM', '2.5')) || 2.5)),
  stats: envb('MYONI_STATS', false),               // page frame timing ([raf] lines)
  kbd: envb('MYONI_KBD', true),
  kbdPredict: envb('MYONI_KBD_PREDICT', false),
  verbose: envb('MYONI_VERBOSE', false),
  window: env('MYONI_WINDOW', ''),                 // WxH, for runs on a PC
  search: env('MYONI_SEARCH', 'https://www.ecosia.org/search?q=%s'),
  mouse: envb('MYONI_MOUSE', false),               // let real mouse events reach pages
};

// Pages see a phone. The Android token gets the mobile layouts Chromium's
// own phone builds get; the Chrome version is Electron's own.
const WEB = /^(https?|about|data|blob|view-source):/i;

// What the user typed in the address field -> a URL to load.
//   "yle.fi" -> https://yle.fi/; "http://x" stays; anything else is a search.
function fixup(input) {
  const s = String(input || '').trim();
  if (!s)
    return null;
  if (WEB.test(s))
    return s;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s))  // some other scheme: not ours to open
    return null;
  if (!/\s/.test(s) &&
      (/^[^\s/?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(s) ||
       /^localhost(:\d+)?([/?#].*)?$/i.test(s) ||
       /^\d{1,3}(\.\d{1,3}){3}(:\d+)?([/?#].*)?$/.test(s)))
    return 'https://' + s;
  return cfg.search.replace('%s', encodeURIComponent(s));
}

// The site a frame speaks for: its origin, '' for none. Not its address: a
// sandboxed frame has the site's address and none of its rights.
function frameOrigin(frame) {
  try {
    return /^https?:\/\//.test(frame.origin) ? frame.origin : '';
  } catch (e) {   // the frame went
    return '';
  }
}
// The shown page's site (getURL() can be an address still being loaded).
const topOrigin = (wc) => (wc && !wc.isDestroyed() ? frameOrigin(wc.mainFrame) : '');

// The short form the bar shows: host without "www.".
function displayHost(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'about:' || !u.host)
      return '';
    return u.hostname.replace(/^www\./, '');
  } catch (e) {
    return '';
  }
}

// The App Grid's launcher (invoker --single-instance, mapplauncherd) takes a
// lock named after the entry's program, <runtime>/single-instance-locks/
// <program>/instance.lock, and the launched process inherits it. Every Myoni
// entry runs /bin/sh, so Myoni and each web app would hold the same lock: an
// icon tapped while another of them runs would only ask lipstick to raise
// "/bin/sh" (nothing) and never start. Lipstick raises a running copy itself
// (the entries' marker words), and each profile's own one-copy lock covers
// a second start, so the inherited lock is let go at once (before any child
// process could inherit it). Returns the paths let go.
function dropLauncherLock() {
  const fs = require('fs');
  const out = [];
  let fds = [];
  try {
    fds = fs.readdirSync('/proc/self/fd');
  } catch (e) {
    return out;
  }
  for (const n of fds) {
    const fd = parseInt(n, 10);
    if (!(fd > 2))
      continue;
    let target = '';
    try {
      target = fs.readlinkSync(`/proc/self/fd/${n}`);
    } catch (e) {
      continue;
    }
    if (!target.includes('/single-instance-locks/'))
      continue;
    try {
      fs.closeSync(fd);
      out.push(target);
    } catch (e) { /* gone already */ }
  }
  return out;
}

module.exports = { frameOrigin, topOrigin, plain, logSites, log, uptime, env, envb, cfg, fixup, displayHost, WEB, dropLauncherLock };
