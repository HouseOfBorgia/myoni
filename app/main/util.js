// util.js -- logging, settings from the environment, address fixup.
'use strict';

const T0 = Date.now();

// "[myoni] t=<s> ..." on stderr: tools/myoni.sh greps these for its report.
function log(s) {
  process.stderr.write(`[myoni] t=${uptime()} ${s}\n`);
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
  zoom: Math.min(5, Math.max(0.25, parseFloat(env('MYONI_ZOOM', '2.5')) || 2.5)),
  stats: envb('MYONI_STATS', false),               // page frame timing ([raf] lines)
  kbd: envb('MYONI_KBD', true),
  kbdPredict: envb('MYONI_KBD_PREDICT', false),
  verbose: envb('MYONI_VERBOSE', false),
  window: env('MYONI_WINDOW', ''),                 // WxH, for runs on a PC
  search: env('MYONI_SEARCH', 'https://duckduckgo.com/?q=%s'),
  mouse: envb('MYONI_MOUSE', false),               // let real mouse events reach pages
};

// Pages see a phone. The Android token gets the mobile layouts Chromium's
// own phone builds get; the Chrome version is Electron's own.
function mobileUA(chrome) {
  return `Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) ` +
         `Chrome/${chrome} Mobile Safari/537.36`;
}

function desktopUA(chrome) {
  return `Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
         `Chrome/${chrome} Safari/537.36`;
}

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

module.exports = { log, uptime, env, envb, cfg, mobileUA, desktopUA, fixup, displayHost, WEB };
