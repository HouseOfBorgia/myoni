// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// index.js -- Myoni's main process.
//
// One frameless window: the shown tab's page fills it and the bar
// (ui/bar.html, its own sandboxed view) floats over its bottom edge, folding
// away while the page scrolls down ("the floating bar" below); docked pages,
// and all with the setting off, end above a full-width bar along the bottom
// edge, as in Atlantic. The bar view grows to the whole window for the
// address editor, the menu, the tab grid and its panels (bookmarks, history,
// downloads, settings, permission questions). Test settings come from
// MYONI_* variables (util.js), which tools/myoni.sh sets; the user's settings
// live in the store (main/store.js).
//
//   store.js      history, bookmarks, permissions, downloads, settings (SQLite)
//   privacy.js    ad blocking, third-party cookies, client hints
//   perms.js      what pages may use (asked in the bar)
//   downloads.js  downloads, Sailfish Transfers, resuming
//   tabs.js       tabs and session restore
//   lipstick.js   what the cover shows, its play/pause button, which links
//                 go to other apps
// and from the runtime (electron-sailfish, runtime/js): Helper (sfoshelper,
// the Sailfish keyboard), Theme (the ambience), Cover (lipstick).
//   geo.js        location for pages (Qt Positioning via sfoshelper)
//   notify.js     web notifications in lipstick
//   files.js      the file picker for uploads; consent.js cookie pop-ups
//   choices.js    dropdowns (a page's <select>): Myoni's list in the bar
//
// (M0 had an iOS-style bar floating over the page; content ending under it,
// app-like pages and the folding cost more than they gave, so it went.)
'use strict';

const { app, BaseWindow, View, WebContentsView, Menu, ipcMain, protocol, session, clipboard, screen, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const { log, plain, logSites, uptime, cfg, fixup, displayHost, frameOrigin, topOrigin, WEB, dropLauncherLock } = require('./util');
require('./guard');   // (before the modules that listen)
const identity = require('./identity');
const { Corners } = require('./corners');
const crypto = require('crypto');
let tldts = null;
try { tldts = require('tldts-experimental'); } catch (e) { /* sites by host name then */ }
const FP_SECRET = crypto.randomBytes(16);   // the noise seeds' secret, new each start
for (const p of dropLauncherLock())
  log(`App Grid launcher's lock let go: ${p}`);
const { TabManager } = require('./tabs');
const { seedDefaultZoom } = require('./zoomprefs');
const { Helper, Theme, setLog } = require('electron-sailfish');   // the runtime's JS (runtime/js)
setLog(log);   // the runtime's lines in Myoni's log
const { Store, ZOOMS } = require('./store');
const { Privacy } = require('./privacy');
const { Perms, refuseAll } = require('./perms');
const { Downloads } = require('./downloads');

const { Consent } = require('./consent');
const { Files } = require('./files');
const { Choices } = require('./choices');
const { Lipstick } = require('./lipstick');
const { Geo } = require('./geo');
const { Notify } = require('./notify');
const { Reader, READER_SCHEME } = require('./reader');
const { Pdf, PDF_SCHEME } = require('./pdf');
const { Perf } = require('./perf');
const { WebApps, keyOf } = require('./webapps');
const { Dial } = require('./dial');
const { Passwords, LOCK_CHOICES } = require('./passwords');
const { Translations, normLang, langName } = require('./translate');

// Search engines the settings offer (%s = the words).
const SEARCH = [
  ['Ecosia', 'https://www.ecosia.org/search?q=%s'],
  ['DuckDuckGo', 'https://duckduckgo.com/?q=%s'],
  ['Qwant', 'https://www.qwant.com/?q=%s'],
  ['Startpage', 'https://www.startpage.com/do/search?q=%s'],
  ['Brave Search', 'https://search.brave.com/search?q=%s'],
  ['Google', 'https://www.google.com/search?q=%s'],
  ['Bing', 'https://www.bing.com/search?q=%s'],
];

const REPO = 'https://github.com/HouseOfBorgia/myoni';
app.setName('myoni');
// No spell checker (no view uses one): a session with it on fetches a
// dictionary from Google at its start (tools/nettest.mjs).
app.on('session-created', (s) => {
  s.setSpellCheckerEnabled(false);
  s.setSpellCheckerLanguages([]);
  refuseAll(s);   // (setupSession gives the pages' their own)
});
// A web app from the App Grid (myoni-app.sh, main/webapps.js): its own
// profile, its page only, one copy running.
if (cfg.app) {
  app.setPath('userData', path.join(app.getPath('appData'), 'myoni-apps', keyOf(cfg.app)));
  cfg.url = cfg.app;
}
// One copy per profile: the App Grid icon tapped while it runs raises it.
if (!app.requestSingleInstanceLock()) {
  process.stderr.write(`[myoni] ${cfg.app ? 'this web app' : 'Myoni'} runs already: raising it\n`);
  app.exit(0);
}
// Myoni's own folder: app/ (this), myoni-app.sh, icons/ (the harbour-myoni
// set). The Electron runtime is elsewhere (/usr/lib64/harbour-myoni,
// runtime/loader starts this), or beside them in the ~/myoni test bundle.
const HOME = path.resolve(__dirname, '..', '..');
const ICON = path.join(HOME, 'icons', '172x172', 'harbour-myoni.png');
// Installed from the harbour-myoni package (M3, root's /usr/share/harbour-myoni)
// rather than unpacked in ~/myoni: the package brings its App Grid entry.
const PACKAGED = HOME === '/usr/share/harbour-myoni';
// The file "debug" in Myoni's profile (touch ~/.config/myoni/debug, then
// start Myoni): the log names sites, and Settings has the performance log
// (main/perf.js). For looking into a problem; not something to leave on.
const DEBUG_FILE = fs.existsSync(path.join(app.getPath('appData'), 'myoni', 'debug'));
const DEBUG = process.env.MYONI_DEBUG === '1' || DEBUG_FILE;
// Without that file the installed Myoni takes none of Chromium's debugging
// switches: a DevTools port gives any program on the phone every page, its
// cookies and what is typed in it. (--inspect: the binary's fuses.)
// MYONI_PACKAGED=1: the same for a test on a PC.
if (!DEBUG_FILE && (PACKAGED || process.env.MYONI_PACKAGED === '1'))
  for (const s of ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-debugging-socket-name',
                   'remote-allow-origins', 'wait-for-debugger', 'wait-for-debugger-children', 'js-flags'])
    if (app.commandLine.hasSwitch(s)) {
      app.commandLine.removeSwitch(s);
      log(`--${s} refused: no debug file`);
    }
logSites(DEBUG || (!PACKAGED && process.env.MYONI_LOG_SITES !== '0'));
// Logs that name sites (0.4.x's all did, private tabs' too) don't outlive
// the debugging: emptied at the first start without it.
if (process.env.SFE_LOG) {
  const named = !fs.existsSync(process.env.SFE_LOG + '.plain2');
  try {
    if (DEBUG) {
      fs.rmSync(process.env.SFE_LOG + '.plain2', { force: true });
    } else if (named) {
      fs.rmSync(process.env.SFE_LOG + '.old', { force: true });
      fs.truncateSync(process.env.SFE_LOG, 0);
      fs.writeFileSync(process.env.SFE_LOG + '.plain2', '');
      log('the log emptied: it named sites');
    }
  } catch (e) {
    log(`the old log not emptied: ${e.code}`);
  }
}
// Chromium's bounce-tracking database, a list of sites visited that nothing
// in Myoni reads: its journal keeps names after "Clear cookies and site data"
// (tools/privacytest.mjs). Gone at each start, before Chromium opens it.
for (const f of ['DIPS', 'DIPS-wal', 'DIPS-shm'])
  fs.rmSync(path.join(app.getPath('userData'), f), { force: true });
const store = new Store(app.getPath('userData'));
const dial = new Dial(store, () => uiSend('icons'));   // the address editor's speed dial (main/dial.js)
// Black/white OLED fix: this panel lights pixels slowly from fully off, so
// white text moving on pure black dims and turns purple until it stops (phone
// video 2026-12-16; Sailfish Browser too). The EGL shim (runtime/native/eglshim)
// raises every colour channel to at least LIFT_LEVEL/255 before each swap,
// reading the level from this file on its first swap and every 2 s after (so
// the setting applies at once). 10 (#0a0a0a) looked best on the phone of the
// levels tried (3, 6, 10).
const LIFT_LEVEL = 10;
const LIFT_FILE = path.join(app.getPath('userData'), 'black-lift');
process.env.EGLSHIM_LIFT_FILE = LIFT_FILE;
function writeLift() {
  const fs = require('fs');
  try {
    fs.writeFileSync(LIFT_FILE + '.new', String(store.settings.oledFix ? LIFT_LEVEL : 0));
    fs.renameSync(LIFT_FILE + '.new', LIFT_FILE);
  } catch (e) {
    log(`black lift: ${e.message}`);
  }
}
writeLift();
// One frame ahead: the EGL shim can let two of Myoni's frames wait for
// lipstick instead of one, so a slow frame has a moment more (about a frame
// more latency). Off: the phone A/B (2026-12-21) found it better off, and it
// didn't cure the microstutters; the Settings switch is gone. For experiments,
// MYONI_FRAME_AHEAD=1 (a terminal start). The file is written either way, so
// a "2" left by the old switch is overwritten.
const AHEAD_FILE = path.join(app.getPath('userData'), 'frame-ahead');
process.env.EGLSHIM_AHEAD_FILE = AHEAD_FILE;
function writeAhead() {
  const fs = require('fs');
  try {
    fs.writeFileSync(AHEAD_FILE + '.new', process.env.MYONI_FRAME_AHEAD === '1' ? '2' : '1');
    fs.renameSync(AHEAD_FILE + '.new', AHEAD_FILE);
  } catch (e) {
    log(`frame ahead: ${e.message}`);
  }
}
writeAhead();
const theme = new Theme(cfg.zoom);
// The theme's icons Myoni's UI uses (icon-m-*, icon-s-*), sent to the bar at once.
const UI_ICONS = [
  'icon-m-back', 'icon-m-forward', 'icon-m-refresh', 'icon-m-reset', 'icon-m-tabs', 'icon-m-browser-permissions',
  'icon-m-menu', 'icon-m-favorite', 'icon-m-favorite-selected', 'icon-m-search-on-page',
  'icon-m-link', 'icon-m-history', 'icon-m-downloads', 'icon-m-computer', 'icon-m-phone',
  'icon-m-tab-new', 'icon-m-incognito-new', 'icon-m-tab-close', 'icon-m-setting',
  'icon-m-dismiss', 'icon-m-close', 'icon-m-add', 'icon-m-up', 'icon-m-down',
  'icon-m-clear', 'icon-m-input-clear', 'icon-m-delete', 'icon-m-incognito',
  'icon-m-incognito-selected', 'icon-m-browser-location', 'icon-m-browser-camera',
  'icon-m-browser-microphone', 'icon-m-browser-notifications', 'icon-m-browser-permissions',
  'icon-m-website', 'icon-m-cancel', 'icon-m-search', 'icon-m-rotate',
  'icon-l-play', 'icon-l-pause', 'icon-m-answer', 'icon-m-share', 'icon-m-input-remove', 'icon-close-app', 'icon-m-keys',
  'icon-s-outline-secure', 'icon-s-warning', 'icon-s-filled-warning',
];
seedDefaultZoom(app.getPath('userData'), cfg.zoom * store.settings.zoom / 100, log);

// The bar's height in CSS px: Atlantic's toolbar, 108 Silica units (the bar
// sets its own CSS from the same theme).
function barCss() {
  return Math.max(40, Math.min(90, Math.round(92 * theme.unit())));
}
// The bar's view (see "the floating bar" below): the bar and paddingMedium
// under it, floating or docked (its buttons stay put); folded, a 46 unit
// strip and the same margin.
function floatCss() {
  return barCss() + Math.round(12 * theme.unit());
}
function stripCss() {
  return Math.round((46 + 12) * theme.unit());
}
// Above the bar while "Copied to clipboard" shows: Silica's Notice at the
// bottom (paddingLarge from the edge) raised by itemSizeMedium, as Sailfish
// Browser places it; itemSizeExtraSmall high (bar.css .notice).
const NOTICE_MS = 3000;
function noticeCss() {
  return Math.max(0, Math.round((24 + 100 + 70 + 12) * theme.unit()) - floatCss());
}
// Selected text that is a phone number: its digits (with a leading +).
function phoneOf(text) {
  const s = String(text).trim();
  if (s.length > 40 || !/^\+?[\d\s().\/-]+$/.test(s))
    return null;
  const digits = s.replace(/\D/g, '');
  return digits.length >= 5 && digits.length <= 15 ? (s.startsWith('+') ? '+' : '') + digits : null;
}
if (!process.env.MYONI_SEARCH)
  cfg.search = store.settings.search;
// Third-party cookies off: Chromium's own blocking too (cookies set from
// scripts in other sites' frames), besides privacy.js's header stripping.
// Takes effect at the next start.
if (!store.settings.thirdPartyCookies)
  app.commandLine.appendSwitch('test-third-party-cookie-phaseout');
// Phone scrollbars: Android's overlay ones, which take no width and show only
// while scrolling. (The OverlayScrollbar feature does nothing on Linux any
// more: pages had a 15 px desktop scrollbar.)
// (Added to any blink-settings given on the command line: a second switch
// would replace them.)
{
  const given = app.commandLine.getSwitchValue('blink-settings');
  // "Darken all pages": Chromium's auto dark mode, which leaves pages that
  // have a dark look of their own alone. Read at start (renderers get it on
  // the command line), so a change applies at the next start.
  const dark = store.settings.darkenAll ? 'forceDarkModeEnabled=true' : '';
  // A touch screen, as phones report it: pointer coarse, no hover (ui::
  // PointerType coarse = 2, HoverType none = 1). Lipstick's seat has a mouse
  // pointer too, so Chromium said "fine pointer, can hover", and sites
  // turned on their desktop hover behaviour (previews playing as if a
  // pointer rested on them). MYONI_MOUSE=1 leaves Chromium's own report.
  const touch = cfg.mouse ? '' : 'primaryPointerType=2,availablePointerTypes=2,primaryHoverType=1,availableHoverTypes=1';
  // <a ping>: a request to a tracker on every click; Chrome sends them, Brave
  // and Firefox don't
  app.commandLine.appendSwitch('blink-settings',
    [given, 'forceAndroidOverlayScrollbar=true', 'hyperlinkAuditingEnabled=false', touch, dark].filter(Boolean).join(','));
}
// Even scrolling under the finger. Lipstick sends ~80 touches/s to a 90 Hz
// screen, so with Chromium's defaults about 1 frame in 10 got no new touch
// and stood still: slow drags rippled. WaitForLateScrollEvents mode
// UseScrollPredictorForEmptyQueue hands scroll steps over at frame starts
// and predicts a step for a frame that got no touch. Flings go the same way,
// and without ResampleScrollEventsForFling a fling step that missed its
// frame left a stall and then a double (19% / 30% of fling frames). Phone,
// 2026-12-12 (myoni.sh std/eq/ed/eqr): drag jitter 41% -> 17%, fling jitter
// 16% -> 9%, Chromium-late frames 2.1/s -> 0.6/s. A command line that names
// either feature (myoni.sh arms) or MYONI_SCROLL=chromium leaves Chromium's
// own. (Merged into any enable-features given: a second switch would
// replace them.)
{
  const en = app.commandLine.getSwitchValue('enable-features');
  const dis = app.commandLine.getSwitchValue('disable-features');
  const add = [];
  if (process.env.MYONI_SCROLL !== 'chromium' && !/WaitForLateScrollEvents|ResampleScrollEventsForFling/.test(`${en},${dis}`))
    add.push('WaitForLateScrollEvents:mode/UseScrollPredictorForEmptyQueue', 'ResampleScrollEventsForFling');
  // The network process in a sandbox of its own (off by default on Linux): it
  // reads all that sites send. MYONI_NET_SANDBOX=0 for comparing by hand.
  if (process.env.MYONI_NET_SANDBOX !== '0')
    add.push('NetworkServiceSandbox', 'NetworkServiceSyscallFilter');
  if (add.length)
    app.commandLine.appendSwitch('enable-features', [en, ...add].filter(Boolean).join(','));
  // Not for pages (2026-12-27): what Myoni always refuses or hasn't got the
  // devices or models for, and advertising's. WebGPU because the GPU code
  // runs in this process. (tools/surfacetest.mjs)
  app.commandLine.appendSwitch('disable-features', [dis, 'WebGPUService', 'BrowsingTopics', 'InterestGroupStorage',
    'PrivateAggregationApi', 'ConversionMeasurement', 'FencedFrames'].filter(Boolean).join(','));
  app.commandLine.appendSwitch('disable-blink-features', [app.commandLine.getSwitchValue('disable-blink-features'),
    'WebUSB', 'WebHID', 'Serial', 'WebXR', 'EyeDropperAPI', 'AdInterestGroupAPI', 'Fledge', 'TopicsAPI', 'AttributionReporting', 'FencedFrames',
    // a page's own floating window and the list of the computer's fonts:
    // neither is here, and no phone browser has them
    'DocumentPictureInPictureAPI', 'FontAccess',
    'AIPromptAPI', 'AISummarizationAPI', 'TranslationAPI', 'LanguageDetectionAPI'].filter(Boolean).join(','));
}
app.enableSandbox();  // every renderer, whatever its webPreferences say
// requests no tab's DevTools agent sees (service workers, downloads): the
// identity's user agent too, Android's for 'auto' (main/identity.js)
app.userAgentFallback = identity.UA[store.settings.identity] || identity.UA.android;
// Chromium's popup and dialog toolkits would be GTK here, which is a stand-in.
Menu.setApplicationMenu(null);

let win = null;
let corners = null;  // the window's rounded corners (main/corners.js)
let bar = null;      // the bar's WebContentsView
let barBox = null;   // ... in this frame: what shows of it and takes taps (placeBox)
let tabs = null;
// sfoshelper and the keyboard bridge; word prediction read at each field's focus
// A private tab's fields (the page's and the address bar's): no suggestions and
// none of the field's text, so the keyboard learns nothing from them.
let privateField = false;
const kbd = new Helper({ kbd: cfg.kbd, predict: () => !privateField && !!store.settings.kbdPredict });
const forKbd = (d, priv) => {
  privateField = !!priv;
  return priv && d.on ? Object.assign({}, d, { text: undefined }) : d;
};
const tabOf = (wc) => (tabs ? tabs.byWebContents(wc) : null);
const translations = new Translations(path.join(app.getPath('userData'), 'translations'));
// the performance log (Settings, Performance; main/perf.js): page processes
// named by their sites
const perf = new Perf({ labels: perfLabels });
function perfLabels() {
  const m = new Map();
  const add = (pid, what) => {
    if (!pid)
      return;
    const l = m.get(pid) || [];
    if (!l.includes(what) && l.length < 3)
      l.push(what);
    m.set(pid, l);
  };
  const pidOf = (wc) => {
    try {
      return wc && !wc.isDestroyed() ? wc.getOSProcessId() : 0;
    } catch (e) {
      return 0;
    }
  };
  for (const t of tabs ? tabs.tabs : []) {
    if (t.wc.isDestroyed())
      continue;
    const main = pidOf(t.wc);
    add(main, displayHost(t.url || '') || 'page');
    try {
      for (const f of t.wc.mainFrame.framesInSubtree)
        if (f.osProcessId && f.osProcessId !== main)
          add(f.osProcessId, `frame:${displayHost(f.url || '') || '?'}`);
    } catch (e) { /* frames went */ }
  }
  if (bar)
    add(pidOf(bar.webContents), 'bar');
  if (reader.view)
    add(pidOf(reader.view.webContents), 'reader');
  if (pdf.view)
    add(pidOf(pdf.view.webContents), 'pdf');
  return new Map([...m].map(([pid, l]) => [pid, l.join('+').replace(/[\s=]+/g, '_')]));
}
const perfOn = () => DEBUG && !!store.settings.perfLog;
const statsOn = () => cfg.stats || perfOn();
// What the site at url is told Myoni is (main/identity.js): the choice for it
// (the page menu), else the setting. A private tab's choices stay in memory
// and go with the last private tab.
const privSees = new Map();   // site -> 'auto', 'android', 'linux'
function seesChoice(url, priv) {
  const site = identity.siteOf(url);
  return site ? (priv && privSees.get(site)) || store.siteIdentity(site) || 'auto' : 'auto';
}
// The page zoom, per cent: the site's own (the page menu; a private tab's
// goes with the last private tab), else the setting. Kept per registered
// domain, as "Seen as".
const privZooms = new Map();
function siteZoom(url, priv) {
  const site = identity.siteOf(url);
  return site ? (priv && privZooms.get(site)) || store.siteZoom(site) : 0;
}
const pageZoom = (url, priv) => siteZoom(url, priv) || store.settings.zoom;
const identityOf = (url, priv) => identity.kindOf(url, store.settings.identity, seesChoice(url, priv));
const privacy = new Privacy({ store, tabOf, perf, identityOf, onPdf: (t, url) => pdf.caught(t, url) });
const consent = new Consent({ on: () => !!store.settings.cookiePopups });
const files = new Files({
  ask: (q) => uiSend('files', q),
  gone: (id) => uiSend('files-gone', id),
  toast: (t) => toast(t),
});
const choices = new Choices({
  ask: (q) => uiSend('choose', q),
  gone: (id) => uiSend('choose-gone', id),
});
// Passwords (main/passwords.js): the vault, form filling, saving. Not in web
// apps: their profiles are their own, and two copies would write one file.
const passwords = new Passwords({
  file: path.join(app.getPath('userData'), 'passwords.vault'),
  settings: () => (cfg.app ? { passwords: false, passwordsLock: '5' } : store.settings),
  active: () => (tabs && !L.fullscreen ? tabs.active : null),
  tabOf: (wc) => tabOf(wc),
  // (allowPrivateDomains: two users of github.io aren't one site)
  site: (host) => (tldts && tldts.getDomain(host, { allowPrivateDomains: true })) || '',
  files,
  bar: () => bar.webContents,
  ui: (m) => uiSend('pw', m),
  ask: (t, q) => askSave(t, q),
  toast: (s) => toast(s),
  changed: (what) => {
    if (what === 'cfg')
      sendPageCfg();
    pushState();
  },
});
const perms = new Perms({
  store, tabOf, active: () => (tabs ? tabs.active : null),
  ask: (q) => uiSend('prompt', q),
  cancel: (id) => uiSend('prompt-gone', id),
  changed: (l) => {
    geo.recheck();
    for (const t of l)
      if (!t.wc.isDestroyed()) {
        log(`tab ${t.id} loads again: its camera or microphone was taken back`);
        t.leaveOK = Date.now();   // (no "leave page?" of its own keeps it)
        t.wc.reload();
      }
  },
});
// Downloads a page starts by itself (no tap in its tab in the last 5 s): the
// first of each page goes through, the rest are refused, with a toast once
// (Chrome asks about "multiple files"; a page filled Downloads silently).
function downloadAllowed(wc) {
  const t = wc && tabOf(wc);
  if (!t || Date.now() - (t.lastInput || 0) < 5000)
    return true;
  t.autoDownloads = (t.autoDownloads || 0) + 1;
  if (t.autoDownloads === 1)
    return true;
  log(`download refused: no tap (${t.autoDownloads - 1} on this page)`);
  if (t.autoDownloads === 2)
    toast(`${displayHost(wc.getURL()) || 'This page'} tried to download more files without a tap`);
  return false;
}
const downloads = new Downloads({ store, helper: kbd, toast: (t) => toast(t), changed: () => uiSend('downloads'), allow: downloadAllowed });
const geo = new Geo({ helper: kbd, perms, tabOf });
let lipstick = null;  // with the tabs (createWindow)
const notify = new Notify({
  helper: kbd, perms, tabOf, icon: ICON,
  focus: (t) => { if (tabs && tabs.tabs.includes(t)) tabs.activate(t); },
  raise: () => { if (lipstick) lipstick.raise(); },
});
// links from other apps that came before the window (D-Bus starts Myoni
// for its name, then calls; sfoshelper's "open")
const linksEarly = [];
kbd.onOther = (ev) => {
  if (ev.ev === 'open') {
    const a = `myoni-open:${String(ev.url || '')}`;
    if (!ev.url) {
      log('raised over D-Bus');
      if (lipstick)
        lipstick.raise();
    } else if (!tabs) {
      if (linksEarly.length < 4)
        linksEarly.push(a);
    } else if (openLink([a]) && lipstick) {
      lipstick.raise();
    }
  } else if (ev.ev === 'screen-locked')
    passwords.screenLocked();
  else if (ev.ev === 'loc' || ev.ev === 'loc-error')
    geo.event(ev);
  else if (!notify.event(ev) && lipstick)   // (notify: a notification's tap, or lipstick refused it)
    lipstick.event(ev);
};

// Myoni's PDF viewer (main/pdf.js): its scheme before the app is ready
protocol.registerSchemesAsPrivileged([PDF_SCHEME, READER_SCHEME]);   // (one call: a second replaces the first's)
const pdf = new Pdf({
  zoom: cfg.zoom,
  look: () => ({ dark: nativeTheme.shouldUseDarkColors, hl: theme.colors.highlightColor }),
  changed: (what, t, wc) => {
    if (what === 'closed' && wc)
      kbd.forget(wc, 'pdf closed');   // (its form field had the keyboard)
    if (what === 'show') {
      if (tabs && t === tabs.active)
        showPdf(t);
      return;
    }
    if (what === 'info' && t && t.pdf) {
      t.title = pdf.title(t);   // the tab's title: the document's (main/tabs.js keeps it)
      if (tabs)
        tabs.emit('changed');
    }
    pushState();
    layout();
  },
  link: (t, url) => { if (!t.wc.isDestroyed()) t.loadFrom(url, t.pdf ? t.pdf.url : ''); },
  shown: (t) => !!tabs && tabs.active === t,
  password: (t, wrong, cb) => askPdfPassword(t, wrong, cb),
  save: (t, name, buf) => downloads.saveBytes(name, buf, { priv: t.priv, url: t.pdf ? t.pdf.url : '', mime: 'application/pdf' }),
  found: (t, r) => { if (tabs && t === tabs.active) uiSend('found', { active: r.active | 0, matches: r.matches | 0 }); },
});
function showPdf(t) {
  if (!win || !bar || !t || !t.pdf || t.wc.isDestroyed())
    return;
  reader.close();
  pdf.show(t, win, t.view.getBounds(), [barBox]);
  layout();   // (the corners back over it)
}
const reader = new Reader({
  get zoom() { return cfg.zoom * store.settings.zoom / 100; },
  look: () => ({ dark: nativeTheme.shouldUseDarkColors, hl: theme.colors.highlightColor }),
  changed: () => { pushState(); layout(); },   // the reader view docks the bar
  open: (url, from) => { if (tabs) tabs.create({ url, priv: !!(reader.tab && reader.tab.priv), from }); },
  session: (s, article) => privacy.attachReader(s, article),
  shown: (t) => !!tabs && tabs.active === t,
});
const webApps = new WebApps({
  render: (spec) => renderCover(spec),
  launcher: path.join(HOME, 'myoni-app.sh'),
});

// Myoni in the background (lipstick hid its window: main/lipstick.js): the
// shown page, the reader and the bar hidden, so Chromium throttles them.
// The cover's snapshot is taken first.
let inBackground = false;
function setBackground(on) {
  if (on === inBackground || !win || !tabs || !tabs.active)
    return;
  inBackground = on;
  log(on ? 'pages hidden (Myoni in the background)' : 'pages shown');
  const views = () => [tabs.active.view, bar, reader.view, pdf.view].filter(Boolean);
  if (on) {
    uiSend('pw', { hide: true });   // (a password shown in a panel)
    const t = tabs.active;
    lipstick.shot(t, 480).then((img) => {
      if (img)
        t.coverShot = img;
      if (inBackground)
        for (const v of views())
          v.setVisible(false);
    });
  } else {
    for (const v of views())
      v.setVisible(true);
  }
}

// The cover's picture, drawn by the bar's page (ui/cover.js): spec in, a PNG
// data URL out (null if the bar doesn't answer).
const coverDraws = new Map();
let coverSeq = 0;
function renderCover(spec) {
  return new Promise((resolve) => {
    const id = ++coverSeq;
    coverDraws.set(id, resolve);
    setTimeout(() => { if (coverDraws.delete(id)) resolve(null); }, 5000);
    uiSend('cover', Object.assign({ id }, spec));
  });
}
const L = {
  full: false,       // the bar covers the window (editor, menu, tab grid)
  barFocus: false,   // the bar has the keyboard focus (a field or a panel)
  barFocusAt: 0,     // since when
  ctx: null,         // the link menu's link and image (page:context), until a choice
  fullscreen: false, // a page is in HTML fullscreen (video)
  placed: '',        // the bar's place last sent to it (placeBar)
  turn: 0,           // the fullscreen video's picture turned by (0 or 90)
  turnShown: false,  // the turn button (turned: Myoni's video controls) shown
  turnTimer: null,
  vframe: null,      // turned: the frame with the video (page:vstate)
  vpaused: true,     // turned: its video paused (the controls stay up then)
  sel: null,         // text selected and copied in the page: { frame, text, phone }
  noticeUntil: 0,    // "Copied to clipboard" up until then (the bar's view taller)
  fold: false,       // the floating bar folded to its strip (the page scrolling down)
  stripCss: 0,       // the strip's width (CSS px, from the bar: bar.js foldGeom)
  foldAt: 0,         // when the bar last folded (its animation: bar.css, 0.25 s)
  stripT: null,
  atEnd: false,      // the page at its very end: the bar static (full width) in the room there
  foldView: false,   // ... and the bar's view down to the strip (once the page stopped)
  floatSent: '',     // the last 'float' state sent to the bar
};

// ---- the floating bar (M4.5; the setting floatBar). The page fills the
// window and the bar floats over its bottom edge; scrolling down folds it to
// a strip with the site, scrolling up, the page's end or a tap on the strip
// bring it back. A user stylesheet (preload/page.js) gives the page the
// bar's height of room at its end, so its last lines scroll clear of it;
// at the very end the bar is static there, full width, in that room.
// Pages that can't do that are docked: they end above the bar (as with the
// setting off): pages that won't scroll (overflow hidden: app-like pages
// that scroll inside an element of their own) and pages with something
// fixed along the bottom edge (bottom navigation, banners). The page looks after load
// (page:fold look); the answer is kept per site for the next visit, so a
// page comes up the right way. Docked for a while too: a page's text field
// with the keyboard up, find in page, the reader view.
// The first floating bar (M0) folded by resizing its view, a frame at a
// time: missed frames on the phone. This one folds within its view (an
// opacity cross-fade, the GPU's work only) and shrinks the view once,
// after the page stopped (page:fold idle).
const dockHosts = new Map();   // site -> docked (this run)
function floatSetting() {
  return !!store.settings.floatBar;
}
// The page's part: stylesheet and reports on (floating) or not (docked).
function floatCfg(t) {
  return { enabled: floatSetting(), on: floatSetting() && !t.dock, band: Math.round(floatCss() * cfg.zoom) };
}
function sendFloatCfg(t) {
  if (t && !t.wc.isDestroyed())
    t.wc.send('page:float', floatCfg(t));
}
// The bar floats over this tab's page now (not docked for any reason).
function floatingNow(t) {
  return floatSetting() && !L.fullscreen && !!t && !t.dock && !reader.isOpen(t) && !pdf.isOpen(t) &&
    !(L.barFocus && !L.full) && !pageKeyboard(t);
}
function pageKeyboard(t) {
  return !!(kbd.shown && kbd.target && kbd.target.wc === t.wc);
}
function setFold(want, fromPage) {
  want = !!want;
  if (want && (!floatingNow(tabs.active) || L.full || L.sel))
    want = false;
  if (want === L.fold)
    return;
  L.fold = want;
  if (want) {
    L.foldAt = Date.now();
    L.stripT = setTimeout(foldViewSoon, FOLD_MS);
  }
  if (!want && L.foldView) {
    L.foldView = false;   // the view grows back first, the bar fades in within it
    layout();
  }
  sendFloat();
  // Unfolded by something else (a tap on the strip, a mode, a copy): the
  // page reports only changes, and it is still "going down"; it starts
  // over, so the next scroll down folds the bar again.
  if (!fromPage && tabs.active)
    sendFloatCfg(tabs.active);
}
// The folded bar's view down to the strip (its hit area: taps beside it go
// to the page, a moving page stops) as soon as the fold's animation is over
// (not clipped), the page scrolling or not: only the bar's own small view
// changes size, the page keeps drawing in its own layer. (It used to wait
// for the page to stop: 300 ms after a fling's last, slow pixels, when the
// page had looked still for a second.) The page's "stopped" still does it
// if the timer was missed.
const FOLD_MS = 280;
function foldViewSoon() {
  clearTimeout(L.stripT);
  if (!L.fold || L.foldView)
    return;
  const wait = L.foldAt + FOLD_MS - Date.now();
  if (wait > 0) {
    L.stripT = setTimeout(foldViewSoon, wait);
    return;
  }
  L.foldView = true;
  layout();
}
// The page's layout (preload/page.js look): docked when it won't scroll
// or has something fixed along the bottom edge. Back to floating
// in the page's first seconds, before a touch (no jumps while reading), and
// when what docked it was opened or closed by a tap and has gone (a sheet, a
// banner). One a tap opened isn't how the site is: not kept for the next visit.
function pageLook(t, d) {
  const dock = !d.scrolls || (d.fixed | 0) > 0;
  const host = displayHost(t.url);
  const keep = host && !(dock && d.opened);
  if (dock === !!t.dock) {
    if (keep)
      dockHosts.set(host, dock);
    return;
  }
  if (!dock && !d.early && !d.gone)
    return;
  t.dock = dock;
  if (keep)
    dockHosts.set(host, dock);
  log(`page layout tab=${t.id} ${host}: scrolls=${d.scrolls ? 1 : 0} fixed at bottom=${d.fixed | 0} lifted=${d.lifted | 0} ` +
      `(${String(d.why || '').slice(0, 20)}) -> ${dock ? 'docked' : 'floating'}`);
  sendFloatCfg(t);
  if (t === tabs.active)
    layout();
}
function sendFloat() {
  const on = !!tabs && floatingNow(tabs.active);
  if (!on)
    L.fold = L.foldView = L.atEnd = false;
  const k = `${on ? 1 : 0}${L.fold ? 1 : 0}${L.atEnd ? 1 : 0}`;
  if (k !== L.floatSent) {
    L.floatSent = k;
    uiSend('float', { on, fold: L.fold, end: L.atEnd });
  }
}

// Haptics, where Silica has them and nowhere else: moving onto an item of a
// pull-down menu and its fully open point, text selected by a hold, a cover
// closed. Through Sailfish's feedback service (runtime: sfoshelper "buzz"),
// which goes by the user's own vibration settings.
const BUZZ = new Set(['pulldown_highlight', 'pulldown_lock', 'feedback_press_weak', 'close_app']);
let buzzed = 0;
function buzz(event) {
  if (!BUZZ.has(event) || Date.now() - buzzed < 25)
    return;
  buzzed = Date.now();
  if (cfg.verbose)
    log(`buzz ${event}`);
  kbd.send({ op: 'buzz', event });
}

// "Copied to clipboard" (bar.css .notice): the bar's view taller for it.
function showNotice() {
  L.noticeUntil = Date.now() + NOTICE_MS + 300;
  setTimeout(layout, NOTICE_MS + 350);
  uiSend('notice');
  layout();
}

// The selection's toolbar goes (Clear, an action, the selection gone, the
// page or the tab changed); clearPage: the page's selection too.
function endSel(clearPage) {
  if (!L.sel)
    return;
  if (clearPage) {
    try { L.sel.frame.send('page:sel-clear'); } catch (e) { /* frame gone */ }
  }
  L.sel = null;
  L.noticeUntil = 0;
  uiSend('selection', null);
  layout();
}

// ---- the button that turns a fullscreen video's picture (preload/page.js
// does the turning). In fullscreen the bar's view shrinks to the button, a
// disc at the top left, for 3 s after entering and after each touch: a page
// can't show it itself (Chromium makes all outside the fullscreen element
// inert). The angle goes to every frame: the one with a fullscreen video
// turns it. Turned, the bar's view covers the page instead: Myoni's own
// video controls, turned with the picture (preload/page.js hides the
// site's), shown for 3 s after each tap and while paused.
const TURN_CSS = 52, TURN_MARGIN = 16;
function sendTurn(t) {
  if (!t || t.wc.isDestroyed())
    return;
  for (const f of t.wc.mainFrame.framesInSubtree) {
    try {
      f.send('page:turn', L.turn);
    } catch (e) { /* frame gone */ }
  }
}
function showTurn() {
  if (!L.fullscreen || (!L.turn && !store.settings.turnButton))
    return;   // the button turned off in the settings (a turned picture keeps its controls)
  clearTimeout(L.turnTimer);
  if (!L.turnShown) {
    L.turnShown = true;
    layout();
  }
  uiSend('turn', { angle: L.turn, shown: true });
  L.turnTimer = setTimeout(() => {
    if (L.turn && L.vpaused)
      return;   // paused: the controls stay
    hideTurn();
  }, 3000);
}
function hideTurn() {
  clearTimeout(L.turnTimer);
  uiSend('turn', { angle: L.turn, shown: false });   // fades out
  L.turnTimer = setTimeout(() => {
    L.turnShown = false;
    layout();
  }, 300);
}
function endTurn() {
  clearTimeout(L.turnTimer);
  L.turn = 0;
  L.turnShown = false;
  L.vframe = null;
  L.vpaused = true;
  uiSend('turn', null);
}

// A new ambience: new colours and glass for the bar.
theme.on('changed', () => {
  applyPageColors();  // the ambience may have turned light or dark
  uiSend('theme', themeForUi());
  reader.restyle();
  L.placed = '';
  layout();
});

// ------------------------------------------------------------------ layout

function layout() {
  if (!win || !tabs || !tabs.active)
    return;
  const { width: W, height: H } = win.getContentBounds();
  // Window and screen size, whenever the window size changes: the window
  // ought to cover the whole screen, notch area included.
  const sizeNow = `${W}x${H}`;
  if (sizeNow !== L.sizeLogged) {
    L.sizeLogged = sizeNow;
    if (bar && !bar.webContents.isDestroyed())
      uiSend('theme', themeForUi());   // the notch: in the window or not
    const d = screen.getPrimaryDisplay();
    log(`window ${sizeNow} at ${JSON.stringify(win.getBounds())}; screen ${d.bounds.width}x${d.bounds.height} ` +
        `work area ${JSON.stringify(d.workArea)} scale ${d.scaleFactor}`);
  }
  const barH = Math.min(H, Math.round(floatCss() * cfg.zoom));   // the bar's band, docked or floating
  const floating = floatingNow(tabs.active);
  const pageH = L.fullscreen || floating ? H : Math.max(1, H - barH);
  tabs.active.view.setBounds({ x: 0, y: 0, width: W, height: pageH });
  reader.setBounds({ x: 0, y: 0, width: W, height: pageH });
  pdf.setBounds({ x: 0, y: 0, width: W, height: pageH });
  sendFloat();
  if (corners)
    corners.place(W, H, L.fullscreen ? 0 : Math.round(16 * theme.unit() * cfg.zoom));
  if (L.fullscreen) {
    if (L.turn) {
      placeBox({ x: 0, y: 0, width: W, height: H });
      bar.setVisible(true);
    } else if (L.turnShown) {
      const z = cfg.zoom, s = Math.round(TURN_CSS * z), m = Math.round(TURN_MARGIN * z);
      placeBox({ x: m, y: m, width: s, height: s });
      bar.setVisible(true);
    } else {
      bar.setVisible(false);
    }
    return;
  }
  bar.setVisible(true);
  const notice = !L.full && Date.now() < L.noticeUntil ? Math.round(noticeCss() * cfg.zoom) : 0;
  const top = L.full ? 0 : Math.max(0, H - barH - notice);
  const all = { x: 0, y: top, width: W, height: H - top };
  // folded, just the strip shows and takes taps (as wide as the bar says it
  // is: the page beside it takes its own)
  const strip = floating && L.foldView && !L.sel && !L.full && !notice;
  if (strip) {
    const h = Math.min(H, Math.round(stripCss() * cfg.zoom));
    const w = L.stripCss > 0 ? Math.min(W, Math.round(L.stripCss * cfg.zoom)) : W;
    placeBox({ x: Math.round((W - w) / 2), y: H - h, width: w, height: h }, all);
  } else {
    placeBox(all);
  }
  placeBar(H, top);
}

// The bar's view at `all`, seen and tapped only within `box`. The view keeps
// its size and place as the bar folds: resized (up to 0.5.4), its last
// picture showed at the new place until it had drawn a new one, so the strip
// was gone for a few frames at the end of the fold and beside its place at
// the start of the unfold (operator 2026-12-31).
function placeBox(box, all = box) {
  barBox.setBounds(box);
  bar.setBounds({ x: all.x - box.x, y: all.y - box.y, width: all.width, height: all.height });
  const k = `${box.x},${box.y} ${box.width}x${box.height}`;
  if (cfg.verbose && k !== L.boxLogged)
    log(`bar box ${k}`);
  L.boxLogged = k;
}

// Where the bar's view is on the screen, in its CSS px: its glass samples
// the wallpaper there. The window's own place isn't known on Wayland; it
// ends at the screen's bottom edge, give or take the rounded corners.
function placeBar(H, top, left = 0) {
  const b = screen.getPrimaryDisplay().bounds;
  const { width: W } = win.getContentBounds();
  // (a screen smaller than the window: a PC test run's 1x1 headless screen)
  const d = { width: Math.max(b.width, W), height: Math.max(b.height, H) };
  const z = cfg.zoom;
  // vw: the window's width (the bar's row keeps it when the view is narrower)
  const p = { top: Math.round((d.height - H + top) / z), left: Math.round(left / z), vw: Math.round(W / z),
              w: Math.round(d.width / z), h: Math.round(d.height / z) };
  const k = JSON.stringify(p);
  if (k !== L.placed) {
    L.placed = k;
    uiSend('place', p);
  }
}

function themeForUi() {
  const t = Object.assign(theme.forUi(UI_ICONS), { barH: barCss() });
  // lipstick keeps an xdg window (Myoni's) below the notch and off the
  // rounded corners (XdgWindowWrapper.qml: 2186 of 2272 px): nothing of
  // Myoni's is under the notch then, so its headers need no room for it
  if (t.cutoutTop > 0 && win && !win.isDestroyed()) {
    const H = win.getContentBounds().height;
    const S = screen.getPrimaryDisplay().bounds.height;
    if (H > 0 && S - H >= t.cutoutTop)
      t.cutoutTop = 0;
  }
  return t;
}
// Encrypted DNS (the setting dns): Chromium's own resolver asks the
// provider over https, in secure mode (no plain DNS when it fails: the
// point of choosing it). Off: the phone's DNS, as before.
const DOH = {
  off: '',
  quad9: 'https://dns.quad9.net/dns-query',
  mullvad: 'https://dns.mullvad.net/dns-query',
  cloudflare: 'https://cloudflare-dns.com/dns-query',
};
function applyDns() {
  const url = DOH[store.settings.dns] || '';
  try {
    if (url)
      app.configureHostResolver({ enableBuiltInResolver: true, secureDnsMode: 'secure', secureDnsServers: [url] });
    else
      app.configureHostResolver({ enableBuiltInResolver: false, secureDnsMode: 'off' });
    log(`DNS: ${url ? `encrypted (${store.settings.dns})` : 'the phone\'s'}`);
  } catch (e) {
    log(`DNS: ${e.message}`);
  }
}

function pageCfg() {
  // ratio: the theme's pixel ratio (device px per Silica unit; on a PC the
  // bar's 0.5 CSS px per unit at the page zoom)
  return { stats: statsOn(), pw: passwords.on(), autoplay: store.settings.autoplay, hl: theme.colors.highlightColor, hlbg: theme.colors.highlightBackgroundColor,
    ratio: theme.ratioKnown ? theme.ratio : 0.5 * cfg.zoom };
}

// The pages' settings again, to every frame of every tab (a setting changed).
function sendPageCfg() {
  const c = pageCfg();
  for (const t of tabs ? tabs.tabs : []) {
    if (t.wc.isDestroyed())
      continue;
    try {
      for (const f of t.wc.mainFrame.framesInSubtree)
        f.send('page:cfg', c);
    } catch (e) { /* frames went */ }
  }
}

// Back/forward state and the swipe setting, for the page's swipe gesture.
function pageNav(t) {
  if (!t || t.wc.isDestroyed())
    return;
  const h = t.wc.navigationHistory;
  t.wc.send('page:nav', { back: canBack(t), fwd: h.canGoForward(), swipe: store.settings.swipeNav });
}

// Back: the tab's history, else from a tab a link opened to the opener.
function canBack(t) {
  return !!t && !t.wc.isDestroyed() && (reader.isOpen(t) || t.wc.navigationHistory.canGoBack() || !!tabs.openerOf(t));
}
function goBack(t) {
  if (reader.isOpen(t))
    return reader.close();  // Back from the reader view: the page
  const h = t.wc.navigationHistory;
  if (h.canGoBack())
    t.nav(() => h.goBack());
  else if (tabs.openerOf(t))
    tabs.closeAsking(t, tabs.openerOf(t));
}

// The Back button held: the tab's pages, the oldest first, and the tab whose
// link opened it (Back from its first page).
function tabHistory(t) {
  const h = t && t.history();
  if (!h)
    return null;
  const o = tabs.openerOf(t);
  return { id: t.id, index: h.index, opener: o ? { title: o.title, url: o.url } : null,
           entries: h.entries.map((e) => ({ title: String(e.title || '').slice(0, 200), url: e.url })) };
}
function goTo(t, d) {
  if (d.id !== t.id)
    return;
  if (d.opener) {
    if (tabs.openerOf(t))
      tabs.closeAsking(t, tabs.openerOf(t));
    return;
  }
  const h = t.wc.navigationHistory, i = d.index | 0;
  const e = h.getEntryAtIndex(i);
  if (!e || e.url !== d.url)   // (the list changed since)
    return;
  if (i !== h.getActiveIndex())
    t.nav(() => h.goToIndex(i));
  else if (reader.isOpen(t))
    reader.close();
}

// ------------------------------------------------------------------ bar state

let statePending = false;
function pushState() {
  if (statePending)
    return;
  statePending = true;
  setImmediate(() => {
    statePending = false;
    if (!bar || bar.webContents.isDestroyed() || !tabs.active)
      return;
    const t = tabs.active;
    const wc = t.wc;
    const h = wc.isDestroyed() ? null : wc.navigationHistory;
    bar.webContents.send('ui:state', {
      tabs: tabs.tabs.filter((x) => !x.priv).length,
      privTabs: tabs.tabs.filter((x) => x.priv).length,
      closed: tabs.closed.length,
      active: {
        id: t.id,
        url: t.pending || t.url,
        host: displayHost(t.pending || t.url),
        title: t.pdf ? pdf.title(t) : t.title,
        secure: /^https:/i.test(t.url),
        loading: t.loading,
        crashed: t.crashed,
        canBack: !!h && canBack(t),
        canFwd: !!(h && h.canGoForward()),
        priv: t.priv,
        pinned: t.pinned,
        pw: t.pdf || reader.isOpen(t) ? '' : passwords.kind(t),   // a login form is there: the key
        desktop: t.desktop,
        sees: seesChoice(t.url, t.priv),   // the menu's "Seen as", and what it comes to
        seesNow: t.identity === 'linux' ? 'linux' : t.identity === 'android' ? 'android' : '',
        zoom: pageZoom(t.url, t.priv), zoomOwn: !!siteZoom(t.url, t.priv),   // the menu's "Page zoom"
        reader: reader.isOpen(t),
        pdf: !!t.pdf,
        pdfContents: !!(t.pdf && t.pdf.contents && pdf.isOpen(t)),
        pdfFilled: !!(t.pdf && t.pdf.values && t.pdf.values.size),
        tr: trView(t),
        theme: t.theme,
        under: t.under && !t.pdf && !reader.isOpen(t) ? t.under : '',
        bookmarked: !t.priv && /^https?:/i.test(t.url) && store.bookmarked(t.url),
        blocked: privacy.on() ? privacy.blockedOn(t.wc) : -1,
        // "Videos start here" in the page menu, with "After a tap" (privacy.js autoplayHere)
        autoplayHere: store.settings.autoplay === 'tap' && !t.priv && /^https?:/i.test(t.url)
          ? store.perm(new URL(t.url).origin, 'autoplay') === true : null,
      },
      fullscreen: L.fullscreen,
      app: !!cfg.app,
      webApps: cfg.webApps,
      tabsLeft: store.settings.tabsSide === 'left',
      adblock: !!store.settings.adblock,   // the menu's switch
      adblockReady: privacy.ready(),
    });
  });
}

function uiSend(ch, ...a) {
  if (bar && !bar.webContents.isDestroyed())
    bar.webContents.send('ui:' + ch, ...a);
}

function toast(text) {
  uiSend('toast', text);
}

// ------------------------------------------------------------------ sessions

function setupSession(s, opts = {}) {
  // service workers' identity (preload/sw.js; tabs: main/identity.js)
  try {
    s.registerPreloadScript({ type: 'service-worker', id: 'myoni-sw', filePath: path.join(__dirname, '..', 'preload', 'sw.js') });
  } catch (e) {
    log(`service worker preload: ${e.message}`);
  }
  // ... which asks here what its site is told (no tab, so by its scope)
  const heard = new WeakSet();
  s.serviceWorkers.on('running-status-changed', (d) => {
    const w = d.runningStatus === 'starting' ? s.serviceWorkers.getWorkerFromVersionID(d.versionId) : null;
    if (!w || heard.has(w))
      return;
    heard.add(w);
    w.ipc.on('sw:sees', (e) => {
      const kind = identityOf(w.scope, !!opts.priv);
      e.returnValue = { kind, ua: identity.UA[kind] };
    });
  });
  privacy.attach(s, opts);
  consent.attach();
  perms.attach(s, opts);
  downloads.attach(s, opts);
}

// Pages' prefers-color-scheme: the ambience's (Silica colour scheme: light
// text on dark = dark pages), or fixed. Sites with a dark look switch at once.
function applyPageColors() {
  const want = store.settings.pageColors;
  const src = want === 'light' || want === 'dark' ? want : theme.light ? 'light' : 'dark';
  if (nativeTheme.themeSource !== src) {
    nativeTheme.themeSource = src;
    reader.restyle();
    log(`page colours: ${src}${want === 'ambience' ? ' (ambience)' : ''}${store.settings.darkenAll ? ', all pages darkened' : ''}`);
  }
}

function settingsView() {
  const st = store.settings;
  return {
    adblock: st.adblock, adblockReady: privacy.ready(), thirdPartyCookies: st.thirdPartyCookies,
    lists: privacy.listsView(),
    cookiePopups: st.cookiePopups, botChecks: st.botChecks,
    identity: st.identity, fpNoise: st.fpNoise, httpsUpgrade: st.httpsUpgrade, dns: st.dns,
    about: { version: app.getVersion(), chrome: process.versions.chrome, electron: process.versions.electron, repo: REPO },
    debug: DEBUG, perfLog: st.perfLog, autoplay: st.autoplay, sleepTabs: st.sleepTabs, earlyConnect: st.earlyConnect, tracing: perf.tracing,
    askNotifications: st.askNotifications,
    zoom: st.zoom,
    swipeNav: st.swipeNav, kbdPredict: st.kbdPredict, floatBar: st.floatBar, turnButton: st.turnButton, oledFix: st.oledFix, tabsSide: st.tabsSide, search: st.search, pageColors: st.pageColors, darkenAll: st.darkenAll,
    ambienceLight: theme.light,
    translateTo: st.translateTo, translateAuto: langName(trTarget()),
    languages: translations.languages(), trUsage: translations.usage(),
    searchName: (SEARCH.find((x) => x[1] === st.search) || ['Custom'])[0],
    engines: SEARCH.map(([name, url]) => ({ name, url })),
  };
}

// ------------------------------------------------------------------ translation

// Pages translated on the phone (main/translate.js, shared/trdom.js in the
// page preload). Per tab, t.tr: the page's declared language and what is
// going on: { lang, from, to, state: 'off' | 'on' | 'error', done, total,
// dl (downloading: per cent) }; t.trKeep: the language the user translated
// from in this tab, so the next pages in it in that language are translated
// as they open (until Show original). No offer of its own: the menu's row
// lights up (operator 2026-12-16).
// Into: the setting, else the system's language if there are models for it, else English
function trTarget() {
  const set = store.settings.translateTo;
  if (set)
    return set;
  const sys = normLang(app.getLocale());
  return sys && translations.canTranslate('en', sys) ? sys : 'en';
}
// The menu's row: on (translated: Show original), can (enabled), lit (the
// page says it is in another language there are models for: the row in the
// highlight colour, as the offer to translate), note.
function trView(t) {
  const s = t.tr;
  const to = trTarget();
  if (!s || s.state === 'off') {
    const lang = s && s.lang;
    if (!lang)   // the page doesn't say: a list to choose from
      return { on: false, can: true, lit: false, note: '' };
    const can = lang !== to && translations.canTranslate(lang, to);
    return { on: false, can, lit: can, note: can ? `From ${langName(lang)}` : '' };
  }
  if (s.state === 'error')
    return { on: false, can: true, lit: false, note: 'Failed' };
  if (s.dl !== null && s.dl !== undefined)
    return { on: true, can: true, lit: false, note: `Downloading ${s.dl}%` };
  if (s.total && s.done < s.total)
    return { on: true, can: true, lit: false, note: `${Math.floor(100 * s.done / s.total)}%` };
  return { on: true, can: true, lit: false, note: `${langName(s.from)} \u2192 ${langName(s.to)}` };
}

function trStart(t, from) {
  const to = trTarget();
  if (!translations.canTranslate(from, to)) {
    toast(`No language model from ${langName(from)} to ${langName(to)}`);
    return;
  }
  t.tr = Object.assign(t.tr || { lang: '' }, { from, to, state: 'on', done: 0, total: 0, dl: null, failed: false });
  t.trKeep = from;
  log(`translate: ${displayHost(t.url)} ${from}->${to}`);
  let last = 0;
  translations.prepare(from, to, ({ got, total }) => {
    const pct = Math.floor(100 * got / total);
    if (t.tr && t.tr.state === 'on' && pct !== t.tr.dl && Date.now() - last > 300) {
      last = Date.now();
      t.tr.dl = pct;
      if (t === tabs.active)
        pushState();
    }
  }).then(() => {
    if (t.tr && t.tr.dl !== null) {
      t.tr.dl = null;
      pushState();
    }
  }, (err) => trFailed(t, err));
  if (!t.wc.isDestroyed())
    t.wc.send('tr:start', { from, to });
  pushState();
}

function trStop(t) {
  t.trKeep = '';
  if (t.tr)
    t.tr.state = 'off';
  if (!t.wc.isDestroyed())
    t.wc.send('tr:stop');
  pushState();
}

function trFailed(t, err) {
  log(`translate: failed (${err && err.message})`);
  if (!t.tr || t.tr.state !== 'on' || t.tr.failed)
    return;
  t.tr.failed = true;
  t.tr.state = 'error';
  if (!t.wc.isDestroyed())
    t.wc.send('tr:stop');
  if (t === tabs.active)
    toast(`Translation failed: ${err && err.message || 'unknown error'}`);
  pushState();
}

// The menu's Translate page: from the page's language, or one chosen from a
// list when the page doesn't say (or says it is in the language translated into).
function trMenu(t) {
  if (t.tr && t.tr.state === 'on')
    return trStop(t);
  const to = trTarget();
  const lang = t.tr && t.tr.lang;
  if (lang && lang !== to && translations.canTranslate(lang, to))
    return trStart(t, lang);
  const list = translations.languages().filter((x) => x.code !== to && translations.canTranslate(x.code, to));
  choices.request({ sender: t.wc, own: true }, { title: 'Translate from', selected: -1,
                                      options: list.map((x) => ({ label: x.name })) }).then((i) => {
    if (i >= 0 && tabs.tabs.includes(t))
      trStart(t, list[i].code);
  });
}

// ------------------------------------------------------------------ IPC

// http(s) addresses only (the link menu's actions)
const isWeb = (u) => typeof u === 'string' && /^https?:\/\//i.test(u);

function fromBar(e) {
  return bar && e.sender === bar.webContents;
}

function activePage(e) {
  return tabs && tabs.active && e.sender === tabs.active.wc ? tabs.active : null;
}
// The shown tab when the message comes from its PDF viewer (main/pdf.js):
// selected text and form fields there.
function activePdf(e) {
  const t = tabs && tabs.active;
  return t && pdf.isOpen(t) && pdf.view && e.sender === pdf.view.webContents ? t : null;
}

// A frame of the tab's own site: its top frame, or a frame with the top
// page's origin (what the Web Share standard allows without allow="web-share").
function ownSiteFrame(e) {
  const f = e.senderFrame;
  if (!f || f === e.sender.mainFrame)
    return !!f;
  const o = frameOrigin(f);
  return !!o && o === topOrigin(e.sender);
}

// ---- alert(), confirm() and prompt() (preload/page.js): the toolbar's
// dialog. Electron draws its own with GTK, which Myoni hasn't got: one
// alert() took Myoni down (SIGTRAP, PC and phone alike), so the tabs have
// disableDialogs (main/tabs.js) and the preload sends these instead, a sync
// message the page waits on as on the real thing. The shown tab's dialogs
// one at a time; another tab's wait until it's shown; navigating or closing
// answers Cancel. A page that keeps asking (a 5th in 10 s) gets the quiet
// answers (nothing, false, null) until it loads again; from its 2nd dialog
// the user can stop them too, as Chromium offers.
const dialogs = [];   // { id, tab, e, type, host, message, def, stop, shown }
let nextDialog = 1;
const DIALOG_QUIET = { ok: false, text: null };
function showDialogs() {
  const t = tabs && tabs.active;
  for (const q of dialogs)
    if (q.shown && q.tab !== t) {
      q.shown = false;
      uiSend('prompt-gone', q.id);
    }
  const q = dialogs.find((x) => x.tab === t);
  if (q && !q.shown) {
    q.shown = true;
    uiSend('prompt', { id: q.id, kind: 'dialog', type: q.type, host: q.host, message: q.message, def: q.def, stop: q.stop,
                       yes: q.yes || '', no: q.no || '', stopText: q.stopText || '' });
  }
}
function settleDialog(id, ok, text, stop) {
  const i = dialogs.findIndex((x) => x.id === id);
  if (i < 0)
    return;
  const q = dialogs.splice(i, 1)[0];
  if (stop && q.tab.dialogs && !q.stopText) {
    q.tab.dialogs.blocked = true;
    log(`dialogs from tab ${q.tab.id} stopped by the user`);
  }
  if (q.done) {
    q.done(!!ok, text, !!stop);
  } else {
    try {
      q.e.returnValue = ok ? { ok: true, text: q.type === 'prompt' ? String(text === undefined || text === null ? '' : text).slice(0, 100000) : null }
        : DIALOG_QUIET;
    } catch (err) { /* the page is gone */ }
  }
  if (q.shown)
    uiSend('prompt-gone', q.id);
  showDialogs();
}
// A PDF with a password (main/pdf.js, the viewer's PDF.js asks): Myoni's
// dialog with a password field (the bar's keyboard); cb(text), or cb(null)
// for Cancel.
function askPdfPassword(t, wrong, cb) {
  let host = '';
  try { host = displayHost(t.pdf ? t.pdf.url : t.wc.getURL()); } catch (err) { /* none */ }
  dialogs.push({ id: `d${nextDialog++}`, tab: t, type: 'password', host, yes: 'Open', no: 'Cancel', stop: false, shown: false,
                 message: wrong ? 'That password was wrong. This PDF needs its password to open.' : 'This PDF has a password. Enter it to open the document.',
                 done: (ok, text) => cb(ok && typeof text === 'string' ? text.slice(0, 1000) : null) });
  log(`pdf: password asked${wrong ? ' again (wrong)' : ''}`);
  showDialogs();
}
// A login typed in a page: save it? (main/passwords.js). It stays through
// the page's own steps on after signing in (dropDialogs).
function askSave(t, o) {
  if (dialogs.some((x) => x.tab === t && x.type === 'save'))
    return;
  dialogs.push({ id: `d${nextDialog++}`, tab: t, type: 'save', host: displayHost(`https://${o.host}/`), yes: o.yes, no: 'Not now', stop: true, stopText: 'Never for this site', shown: false,
                 message: o.message, done: (ok, text, never) => o.done(ok, never) });
  showDialogs();
}
// A page's "leave page?" stopped Myoni's step (main/tabs.js): Stay or Leave;
// Leave takes the step again, the page's handler let through this time.
function askLeave(t, redo) {
  if (dialogs.some((x) => x.tab === t && x.type === 'leave'))
    return;
  let host = '';
  try { host = displayHost(t.wc.getURL()); } catch (err) { /* none */ }
  dialogs.push({ id: `d${nextDialog++}`, tab: t, type: 'leave', host, yes: 'Leave', no: 'Stay', stop: false, shown: false,
                 message: 'This page asks you to confirm that you want to leave. What you entered may not be saved.',
                 done: (ok) => {
                   if (!ok || t.wc.isDestroyed())
                     return;
                   t.leaveOK = Date.now();
                   redo();
                 } });
  log(`leave page? asked for ${host || 'a page'}`);
  showDialogs();
}
// The page menu's "Seen as": what this tab's site is told Myoni is, from now
// on ('auto': as the setting says). Pages of the site load again, the shown
// one now, others when next shown.
function setSees(t, choice) {
  const site = identity.siteOf(t.url);
  if (!site || !identity.CHOICES.includes(choice))
    return;
  if (t.priv)
    privSees.set(site, choice);
  else
    store.setSiteIdentity(site, choice === 'auto' ? null : choice);
  log(`${site} is told ${choice}`);
  for (const x of tabs.tabs) {
    if (x.wc.isDestroyed() || x.priv !== t.priv || identity.siteOf(x.url) !== site)
      continue;
    if (x === t)
      x.desktop = false;
    x.applyIdentity();
    if (x === t)
      x.wc.reload();
    else if (!x.pending && !x.restore)
      x.reloadWhenShown = true;
  }
  pushState();
}
// A setting has a new value: what it changes, at once.
function settingChanged(key) {
  const value = store.settings[key];
  // (switches and choices with their new value: the performance log's
  // runs are told apart by them; not the search address)
  const shown = typeof value === 'boolean' || (typeof value === 'string' && /^[a-z][a-z0-9]{0,11}$/.test(value)) ? ` to ${value}` : '';
  log(`setting ${key} changed${shown}`);
  if (key === 'search')
    cfg.search = value;
  if (key === 'swipeNav')
    for (const x of tabs.tabs) pageNav(x);
  if (key === 'floatBar') {
    for (const x of tabs.tabs) sendFloatCfg(x);
    setFold(false);
    layout();
  }
  if (key === 'turnButton' && !value && L.fullscreen && !L.turn && L.turnShown)
    hideTurn();
  if (key === 'oledFix')
    writeLift();
  if (key === 'thirdPartyCookies')
    toast('Fully applied after a restart');
  if (key === 'pageColors')
    applyPageColors();
  if (key === 'darkenAll')
    toast('Applied after a restart');
  // A page's fingerprint answers are set as it starts (preload
  // page:fp): the shown tab reloads now, the other loaded tabs when
  // next shown (all at once would load every tab together).
  if (key === 'identity' || key === 'fpNoise') {
    if (key === 'identity')
      app.userAgentFallback = identity.UA[value] || identity.UA.android;
    for (const x of tabs.tabs) {
      if (x.wc.isDestroyed())
        continue;
      if (key === 'identity')
        x.applyIdentity();
      if (x === tabs.active)
        x.wc.reload();
      else if (!x.pending && !x.restore)   // (lazy and sleeping tabs load anew anyway)
        x.reloadWhenShown = true;
    }
  }
  if (key === 'dns')
    applyDns();
  if (key === 'perfLog')
    perf.set(perfOn());
  if (key === 'perfLog' && perfOn())
    logCacheSize();
  if (key === 'passwords' && !value)
    passwords.lock('turned off');
  if (key === 'perfLog' || key === 'autoplay' || key === 'passwords')
    sendPageCfg();   // pages loaded from now on (and frames: at their next load)
  if (key === 'adblock' || key === 'cookiePopups')
    for (const x of tabs.tabs) if (!x.wc.isDestroyed() && x === tabs.active) x.wc.reload();
  if (key === 'adblockOff')
    privacy.load();
  if (key === 'zoom')
    zoomPages();
  pushState();
}

// The page menu's "Page zoom": a step (-1, 1) from what the page has, or
// back to the setting (0); every tab of the site.
function stepZoom(t, step) {
  const site = identity.siteOf(t.url);
  if (!site || reader.isOpen(t))
    return;
  const now = pageZoom(t.url, t.priv);
  const next = step > 0 ? ZOOMS.find((z) => z > now) : step < 0 ? ZOOMS.filter((z) => z < now).pop() : store.settings.zoom;
  if (!next)
    return;
  const own = next === store.settings.zoom ? 0 : next;
  if (!t.priv)
    store.setSiteZoom(site, own);
  else if (own || store.siteZoom(site))
    privZooms.set(site, next);
  else
    privZooms.delete(site);
  zoomPages();
  pushState();
}
function zoomPages() {
  for (const x of tabs.tabs)
    if (!x.wc.isDestroyed())
      x.ensureZoom();
}
// A site that refuses Myoni as Android (403, or Cloudflare's check still
// there after a while): offered as Linux, once a site and session, only where
// the user hasn't chosen. Refused as Linux too: back as it was.
const seesOffered = new Set();
const CHECK_MS = 8000;
function refusal(t) {
  const url = t.url, site = identity.siteOf(url);
  const trying = t.seesTrial === site && site;
  t.seesTrial = '';
  clearTimeout(t.seesTimer);
  if (!site || t.pdf || (t.status !== 403 && !t.challenged))
    return;
  if (trying && t.status === 403 && !t.challenged) {
    if (t.priv)
      privSees.set(site, 'auto');
    else
      store.setSiteIdentity(site, null);
    t.applyIdentity();
    toast('Refused as Linux too: back to Automatic');
    pushState();
    return;
  }
  const key = (t.priv ? 'p ' : 'n ') + site;
  const offer = () => {
    if (t.wc.isDestroyed() || t.url !== url || t.identity !== 'android' || seesOffered.has(key) ||
        seesChoice(url, t.priv) !== 'auto' || store.settings.identity !== 'auto' || t !== tabs.active)
      return;
    seesOffered.add(key);
    log(`${site} refused (${t.challenged ? 'a check' : t.status}): Linux offered`);
    dialogs.push({ id: `d${nextDialog++}`, tab: t, type: 'sees', host: displayHost(url), yes: 'Try Linux', no: 'Not now', stop: false, shown: false,
                   message: `This site ${t.challenged ? 'is still checking' : 'refused'} Myoni, which it sees as Chromium on Android. It may let it in as Chromium on Linux. You can change this later under Seen as in the page menu.`,
                   done: (ok) => {
                     if (!ok || t.wc.isDestroyed() || identity.siteOf(t.url) !== site)
                       return;
                     setSees(t, 'linux');
                     t.seesTrial = site;
                   } });
    showDialogs();
  };
  if (t.challenged)
    t.seesTimer = setTimeout(() => { if (t.challenged) offer(); }, CHECK_MS);
  else
    offer();
}
// Tab sleeping (Settings, Performance, "Sleep background tabs"; step 12):
// a tab out of sight for the set time has its page closed, so its renderer's
// memory goes; shown again it comes back from its history, scrolled where it
// was (Tab.sleep / wake). 'low' (the default, operator 2026-12-21, as
// Android's browsers do: memory decides, not a clock): only while the
// phone's memory runs low (MemAvailable under SLEEP_LOW_PC of MemTotal,
// read every 10 s), one tab a check, the one out of sight longest; the
// timed choices sleep on low memory too. Never: the shown tab, pinned tabs, tabs playing
// sound or video, pages the user typed in (their text might not come back),
// pages still loading, a PDF or a translated page, pages with a dialog or a
// permission question waiting, notifications out, a position watch, or a
// tab that opened another still open (a sign-in popup posts back to it).
// MYONI_SLEEP_AFTER_S: with the setting on, seconds instead of its minutes
// (tests); MYONI_SLEEP_LOW_PC: the low-memory line in percent (tests: 100,
// always low).
const SLEEP_CHOICES = ['off', 'low', '5', '30', '120'];
const SLEEP_TEST_S = Number(process.env.MYONI_SLEEP_AFTER_S) || 0;
const SLEEP_LOW_PC = Number(process.env.MYONI_SLEEP_LOW_PC) || 12;
const SLEEP_LOW_MIN_MS = SLEEP_TEST_S ? SLEEP_TEST_S * 1000 : 60000;   // out of sight at least this long
function sleepAfterMs() {
  const m = Number(store.settings.sleepTabs);
  if (!(m > 0))
    return 0;
  return SLEEP_TEST_S ? SLEEP_TEST_S * 1000 : m * 60000;
}
// The phone's memory: { avail, total } in MB, or null (no /proc/meminfo)
function memNow() {
  try {
    const m = fs.readFileSync('/proc/meminfo', 'latin1');
    const total = /^MemTotal:\s+(\d+)/m.exec(m);
    const avail = /^MemAvailable:\s+(\d+)/m.exec(m);
    return total && avail ? { avail: Math.round(avail[1] / 1024), total: Math.round(total[1] / 1024) } : null;
  } catch (e) {
    return null;
  }
}
function maySleep(t, before) {
  if (t === tabs.active || t.pinned || t.restore || t.pending || t.loading || t.crashed || t.typed || t.playing)
    return false;
  if (!t.hiddenAt || t.hiddenAt > before || t.pdf || (t.tr && t.tr.state === 'on') || t.url === 'about:blank')
    return false;
  const wc = t.wc;
  if (wc.isDestroyed() || wc.isCurrentlyAudible())
    return false;
  if (dialogs.some((q) => q.tab === t) || perms.hasPending(t) || geo.hasWc(wc) || notify.hasWc(wc))
    return false;
  return !tabs.tabs.some((x) => x.opener === t && !x.wc.isDestroyed());
}
let memLowSince = 0;   // when memory went under the line (0: it isn't)
function sleepTick() {
  if (!tabs || store.settings.sleepTabs === 'off')
    return;
  const now = Date.now();
  const after = sleepAfterMs();
  let due = after ? tabs.tabs.filter((t) => maySleep(t, now - after)) : [];
  const mem = memNow();
  const low = !!mem && mem.avail * 100 < mem.total * SLEEP_LOW_PC;
  if (low !== !!memLowSince) {
    memLowSince = low ? now : 0;
    log(`memory ${low ? 'low' : 'fine again'}: ${mem.avail} MB of ${mem.total} available`);
  }
  if (low && !due.length) {
    const old = tabs.tabs.filter((t) => maySleep(t, now - SLEEP_LOW_MIN_MS)).sort((a, b) => a.hiddenAt - b.hiddenAt)[0];
    if (old)
      due = [old];
  }
  for (const t of due) {
    const wc = t.wc;
    let mb = 0;
    try {
      const pid = wc.getOSProcessId();
      const m = app.getAppMetrics().find((x) => x.pid === pid);
      mb = m && m.memory ? Math.round(m.memory.workingSetSize / 1024) : 0;
    } catch (e) { /* */ }
    // what closing a tab ends for its page (tabs.on('closing'))
    files.tabGone(wc);
    choices.tabGone(wc);
    kbd.forget(wc, 'tab asleep');
    if (t.sleep())
      log(`tab ${t.id} asleep after ${Math.round((now - t.hiddenAt) / 1000)} s out of sight` +
          `${low ? ` (memory low: ${mem.avail} MB of ${mem.total} available)` : ''}` +
          `${mb ? ` (its page's process had ${mb} MB, maybe shared)` : ''}`);
  }
  if (due.length)
    pushState();
}

// The HTTP cache on disk (Chromium's own size limit), for the performance
// log: is it used
function logCacheSize() {
  session.defaultSession.getCacheSize().then((b) => log(`[perf] http cache ${Math.round(b / 1048576)} MB on disk`)).catch(() => {});
}

// Connect early (Settings, Performance; step 15): a finger on a suggestion
// or a speed dial tile, 100-300 ms before the tap ends, starts the
// connection to its site (DNS, TCP, TLS), as Chrome's address bar does; the
// first key typed in the field, to the search engine. Once per site in 10 s;
// a private tab's in its own session.
const warmed = new Map();   // origin -> when (this run)
function preconnect(t, url) {
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    return;
  }
  if (!/^https?:$/.test(u.protocol))
    return;
  const now = Date.now();
  if (now - (warmed.get(u.origin) || 0) < 10000)
    return;
  warmed.set(u.origin, now);
  const ses = t && t.priv ? tabs.privateSession() : session.defaultSession;
  try {
    ses.preconnect({ url: u.origin, numSockets: 1 });
  } catch (e) {
    return;
  }
  if (perfOn())
    log(`[perf] connect early ${u.origin}`);
}

function dropDialogs(t, moved) {
  for (const q of dialogs.filter((x) => x.tab === t && !(moved && x.type === 'save')))
    settleDialog(q.id, false);
}

function setupIpc() {
  // ---- from web pages (preload/page.js)
  ipcMain.handle('page:cfg', () => pageCfg());
  // The page preload's fingerprinting answers (preload/page.js), at
  // document start in every frame: presenting as Android (not "Desktop
  // site", not a site told Linux), and the noise setting with this site's
  // seed: the top page's site and a secret of this session (private tabs
  // their own), so one site's readouts don't match another's or the next
  // session's.
  ipcMain.on('page:fp', (e) => {
    const t = tabOf(e.sender);
    const android = (t ? t.identity : identityOf(e.sender.getURL(), false)) === 'android';
    let seed = 0;
    if (store.settings.fpNoise) {
      let host = '';
      try { host = new URL(e.sender.getURL()).hostname; } catch (err) { /* none */ }
      const site = (tldts && host && tldts.getDomain(host)) || host;
      seed = crypto.createHash('sha256').update(FP_SECRET).update(t && t.priv ? 'p' : 'n').update(site).digest().readUInt32LE(0);
    }
    e.returnValue = { android, noise: !!store.settings.fpNoise, seed };
  });
  // A file input was tapped: Myoni's picker (main/files.js); the files' bytes,
  // or null.
  // the shown tab's pickers only (another tab's would take the user's
  // answer meant for the one shown); any of its frames (an iframe's file field)
  ipcMain.handle('page:files', (e, o) => (activePage(e) ? files.request(e, o) : null));
  // A dropdown was tapped: Myoni's list (main/choices.js); the chosen index, or -1.
  ipcMain.handle('page:choose', (e, o) => (activePage(e) ? choices.request(e, o) : -1));
  // A theme icon's coverage, for the page's own controls (the rotate button).
  ipcMain.on('page:icon', (e, name) => {
    e.returnValue = typeof name === 'string' ? theme.alpha(name) : null;
  });
  // A colour theme image (the text selection handles), PNG base64, or null.
  // the selection and caret for frames a page writes (preload/written.js,
  // preload/page.js "frames the page writes"), read once
  let writtenJs = null;
  ipcMain.handle('page:written', (e) => {
    if (!tabs || !tabs.byWebContents(e.sender))
      return '';
    if (writtenJs === null) {
      try {
        writtenJs = fs.readFileSync(path.join(__dirname, '..', 'preload', 'written.js'), 'utf8');
      } catch (err) {
        writtenJs = '';
        log(`written frames: ${err.message}`);
      }
    }
    return writtenJs;
  });
  ipcMain.on('page:image', (e, name) => {
    e.returnValue = typeof name === 'string' && /^icon-m-textselection-(start|end)$/.test(name) ? theme.image(name) : null;
  });
  // ---- the floating bar (above, "the floating bar"): the page's part, at
  // its start (sync: its stylesheet goes in before the first paint), and
  // its reports: scrolling (dir, top, end), stopped (idle), its layout (look).
  ipcMain.on('page:float', (e) => {
    const t = tabs && tabs.byWebContents(e.sender);
    e.returnValue = t && e.senderFrame === e.sender.mainFrame ? floatCfg(t) : { enabled: false, on: false, band: 0 };
  });
  // the page's colour above the docked bar (ui/bar.css .barbg)
  ipcMain.on('page:under', (e, c) => {
    const t = tabs.byWebContents(e.sender);
    if (!t || e.senderFrame !== e.sender.mainFrame || !/^rgb\(\d{1,3}, \d{1,3}, \d{1,3}\)$/.test(String(c)) || t.under === c)
      return;
    t.under = String(c);
    if (t === tabs.active)
      pushState();
  });
  ipcMain.on('page:fold', (e, d) => {
    const t = activePage(e);
    if (!t || !d || typeof d !== 'object' || e.senderFrame !== e.sender.mainFrame || !floatSetting())
      return;
    if (d.look && typeof d.look === 'object') {
      pageLook(t, d.look);
      return;
    }
    if (d.idle) {
      foldViewSoon();
      return;
    }
    L.atEnd = !!d.end && !d.top;
    setFold(d.dir === 'down' && !d.top && !d.end, true);
    sendFloat();
  });
  const crossProcess = (wc, frame) => {
    try {
      return !!frame && frame !== wc.mainFrame && frame.processId !== wc.mainFrame.processId;
    } catch (err) {
      return false;
    }
  };
  // The frame that asked has Chromium's focus, or holds the focused frame
  // in its own process: a frame the page wrote (no address, so no preload)
  // is looked after by its parent's (shared/kbdfield.js).
  const hasFocus = (wc, frame) => {
    try {
      for (let f = wc.focusedFrame, i = 0; f && i < 16; f = f.parent, i++) {
        if (f === frame)
          return true;
        if (f.processId !== frame.processId)
          return false;
      }
    } catch (err) { /* frame gone */ }
    return false;
  };
  ipcMain.on('page:kbd', (e, d) => {
    // (the page, or the PDF viewer over it: its form fields)
    const t = activePage(e) || activePdf(e);
    if (!t || !d || typeof d !== 'object')
      return;
    const wc = e.sender;
    if (Array.isArray(d.vp)) {
      if (wc !== t.wc)
        return;
      if (e.senderFrame === e.sender.mainFrame) {
        log(`page viewport now ${d.vp[0] | 0}x${d.vp[1] | 0} CSS px${kbd.shown ? ' (keyboard up)' : ''}`);
        // The keyboard took room: a field in a frame is brought into sight
        // by its frame (the page's own fields by the page): the frame's
        // window isn't resized, so it wouldn't know (Stripe's checkout,
        // 2026-12-20: the field stayed under the keyboard).
        const k = kbd.target;
        if (kbd.shown && k && k.wc === t.wc && k.reveal)
          setTimeout(() => { if (kbd.target === k) k.reveal(); }, 60);
        // The page zoom is per site in Chromium: a page that comes up at
        // the wrong zoom (as wide as the screen in pixels) gets it again.
        const W = win.getContentBounds().width;
        if ((d.vp[0] | 0) > W / t.zoom() * 1.3) {
          log(`zoom lost on tab ${t.id}, setting it again`);
          t.ensureZoom();
        }
      }
      return;
    }
    const frame = e.senderFrame;
    // The toolbar has the keyboard: a page doesn't get it by asking. Its
    // focus() keeps its frame "focused" in Chromium, and it took what was
    // typed into the address and master password fields (audit,
    // 2026-12-26). Finding in the page, the page is in sight: a touch on it
    // since then may take the keyboard.
    const barHas = () => L.barFocus && (L.full || !(t.lastTouch > L.barFocusAt));
    if (d.on && barHas())
      return;
    const take = () => kbd.focus({
      wc,
      apply: (...a) => { try { frame.send('kbd:apply', ...a); } catch (err) { /* frame gone */ } },
      closed: () => { try { frame.send('kbd:closed'); } catch (err) { /* frame gone */ } },
      // a cross-site frame (its own process): keys through its preload
      key: crossProcess(wc, frame)
        ? (name) => { try { frame.send('kbd:key', name); } catch (err) { /* frame gone */ } }
        : null,
      reveal: frame && frame !== wc.mainFrame
        ? () => { try { frame.send('kbd:reveal'); } catch (err) { /* frame gone */ } }
        : null,
    }, forKbd(d, t.priv), wc !== t.wc ? 'the PDF' : crossProcess(wc, frame) ? 'a frame of another site' : frame && frame !== wc.mainFrame ? 'a frame' : 'the page');
    // The typing goes to the frame that has focus in Chromium, nothing else
    // (a cross-origin iframe that asks while the user types in the page
    // would get the text otherwise). Its focus can reach Electron a moment
    // after the field's message: asked again then.
    if (!d.on || !frame || hasFocus(wc, frame))
      return take();
    setTimeout(() => {
      if (wc.isDestroyed() || tabs.active !== t || barHas())
        return;
      if (hasFocus(wc, frame))
        take();
      else
        log('keyboard: a frame without focus asked for it (ignored)');
    }, 120);
  });
  // ---- text selected in a page (preload/page.js): copied; the bar shows
  // "Copied to clipboard" and the selection's toolbar
  ipcMain.on('page:copy', (e, d) => {
    // (also from the PDF viewer over the shown tab: its text layer)
    const t = activePage(e) || activePdf(e);
    if (!t || !d || typeof d.text !== 'string' || !d.text)
      return;
    clipboard.writeText(d.text);
    setFold(false);
    const again = !!L.sel;
    L.sel = { frame: e.senderFrame, text: d.text, phone: phoneOf(d.text) };
    log(`selection copied (${d.text.length} characters${L.sel.phone ? ', a phone number' : ''})`);
    uiSend('selection', { phone: !!L.sel.phone });
    if (!again)
      showNotice();
  });
  // ---- a finger held on a link or an image (preload/page.js): the bar
  // shows Sailfish's link menu; its choice comes back as 'ctx' (below)
  ipcMain.on('page:context', (e, d) => {
    const t = activePage(e);
    if (!t || !d || L.fullscreen)
      return;
    const url = (v, n) => (typeof v === 'string' && /^[a-z][a-z0-9+.-]*:/i.test(v) && v.length <= n ? v : '');
    const link = url(d.link, 100000);
    // a picture: a web address, or a data: picture (never a data: page)
    const image = /^(https?:|data:image\/)/i.test(d.image || '') ? url(d.image, 2000000) : '';
    if (!link && !image)
      return;
    const scheme = link ? link.split(':')[0].toLowerCase() : '';
    L.ctx = { t, link, image, text: String(d.text || '').slice(0, 300), alt: String(d.alt || '').slice(0, 300) };
    if (L.sel)
      endSel(true);
    setFold(false);
    log(`link menu: ${link ? scheme + ' link' : ''}${link && image ? ' with ' : ''}${image ? 'an image' : ''}`);
    uiSend('context', {
      // without a user name before the host: it read as the site
      link: link.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/?#]*@/i, '$1').slice(0, 2000), text: L.ctx.text, scheme,
      // a data: picture is no address to show
      image: image.startsWith('data:') ? 'data:' : image.slice(0, 2000), alt: L.ctx.alt,
      web: /^https?$/.test(scheme) || scheme === 'file',
      outside: !!link && tabs.outsideTest && tabs.outsideTest(link),
    });
  });
  // A page's alert(), confirm() or prompt() (see showDialogs above).
  ipcMain.on('page:dialog', (e, d) => {
    const t = tabOf(e.sender);
    if (!t || !d || typeof d !== 'object' || !['alert', 'confirm', 'prompt'].includes(d.type)) {
      e.returnValue = DIALOG_QUIET;
      return;
    }
    // A sandboxed frame speaks for no site: its dialog would carry the name
    // of the one that shows it.
    const from = e.senderFrame;
    if (!from || (from !== e.sender.mainFrame && !frameOrigin(from))) {
      log('dialog from a sandboxed frame: not shown');
      e.returnValue = DIALOG_QUIET;
      return;
    }
    const ds = t.dialogs || (t.dialogs = { times: [], blocked: false, count: 0 });
    if (ds.blocked) {   // (a page can ask thousands of times a second)
      e.returnValue = DIALOG_QUIET;
      return;
    }
    const now = Date.now();
    ds.times = ds.times.filter((x) => now - x < 10000);
    ds.times.push(now);
    if (ds.times.length > 4) {
      ds.blocked = true;
      log(`dialogs from tab ${t.id} stopped: a 5th in 10 s`);
    }
    if (ds.blocked || dialogs.filter((x) => x.tab === t).length >= 3) {
      e.returnValue = DIALOG_QUIET;
      return;
    }
    ds.count += 1;
    let host = '';
    try { host = displayHost(frameOrigin(from) || from.url); } catch (err) { /* none */ }
    dialogs.push({ id: `d${nextDialog++}`, tab: t, e, type: d.type, host, message: String(d.message || '').slice(0, 5000),
                   def: String(d.def || '').slice(0, 5000), stop: ds.count > 1, shown: false });
    log(`dialog (${d.type}) from ${host || 'a page'}`);
    showDialogs();
  });
  // A page's navigator.share (preload/page.js): Sailfish's share sheet. The
  // shown tab's top frame or frames of its own site, one a second at most.
  ipcMain.handle('page:share', (e, d) => {
    const t = activePage(e);
    if (!t || !d || typeof d !== 'object' || L.fullscreen || !ownSiteFrame(e))
      return { ok: false, err: 'NotAllowedError' };
    const now = Date.now();
    if (now - (L.sharedAt || 0) < 1000)
      return { ok: false, err: 'NotAllowedError' };
    // a tap in this tab in the last 5 s, one sheet each: the preload asks
    // for one too, but only this can't be got around from the page's process
    const tap = Math.max(t.lastInput || 0, t.frameInput || 0);
    if (now - tap >= 5000 || tap <= (t.sharedFor || 0))
      return { ok: false, err: 'NotAllowedError' };
    t.sharedFor = L.sharedAt = now;
    const url = typeof d.url === 'string' && /^https?:\/\//i.test(d.url) ? d.url.slice(0, 100000) : '';
    const title = String(d.title || '').slice(0, 1000), text = String(d.text || '').slice(0, 100000);
    if (url)
      kbd.send({ op: 'share', url, title: title || text.slice(0, 1000) });
    else if (text || title)
      kbd.send({ op: 'share', text: [title, text].filter(Boolean).join('\n') });
    else
      return { ok: false, err: 'NotAllowedError' };
    log(`page shared by the site (${url ? 'a link' : 'text'})`);
    return { ok: true };
  });
  // translation (shared/trdom.js): a new page's declared language; the text,
  // a few paragraphs at a time; how far it has got
  ipcMain.on('tr:lang', (e, lang) => {
    const t = tabOf(e.sender);
    if (!t || e.senderFrame !== e.sender.mainFrame)
      return;
    t.tr = { lang: normLang(String(lang || '').slice(0, 40)), state: 'off', done: 0, total: 0, dl: null };
    if (t.trKeep && t.tr.lang === t.trKeep)
      trStart(t, t.trKeep);
    if (t === tabs.active)
      pushState();
  });
  ipcMain.handle('tr:run', async (e, texts) => {
    const t = tabOf(e.sender);
    if (!t || e.senderFrame !== e.sender.mainFrame || !t.tr || t.tr.state !== 'on')
      return null;
    const { from, to } = t.tr;
    // (trdom.js has three out at a time; many more waiting isn't it)
    if ((t.trRuns || 0) >= 8)
      return null;
    t.trRuns = (t.trRuns || 0) + 1;
    try {
      return await translations.translate(from, to, Array.isArray(texts) ? texts : []);
    } catch (err) {
      trFailed(t, err);
      throw err;
    } finally {
      t.trRuns--;
    }
  });
  ipcMain.on('tr:progress', (e, r) => {
    const t = tabOf(e.sender);
    if (!t || e.senderFrame !== e.sender.mainFrame || !t.tr || t.tr.state !== 'on' || !r || typeof r !== 'object')
      return;
    if (r.error) {
      trFailed(t, new Error(String(r.error).slice(0, 200)));
      return;
    }
    t.tr.done = r.done | 0;
    t.tr.total = r.total | 0;
    if (t === tabs.active)
      pushState();
  });
  ipcMain.on('page:buzz', (e) => {
    if (activePage(e) && !L.fullscreen)
      buzz('feedback_press_weak');
  });
  ipcMain.on('page:sel-gone', (e) => {
    if (L.sel && L.sel.frame === e.senderFrame)
      endSel(false);
  });
  ipcMain.on('page:vstate', (e, d) => {
    if (!L.fullscreen || !L.turn || !d || !tabs.active || tabs.byWebContents(e.sender) !== tabs.active)
      return;
    L.vframe = e.senderFrame;
    const was = L.vpaused;
    L.vpaused = !!d.paused;
    uiSend('vstate', { paused: L.vpaused, t: +d.t || 0, d: +d.d });
    if (was !== L.vpaused)
      showTurn();   // paused: up and staying; playing again: up, then away
  });
  ipcMain.on('page:fs-touch', (e) => {
    if (L.fullscreen && tabs.active && tabs.byWebContents(e.sender) === tabs.active)
      showTurn();
  });
  ipcMain.on('page:swipe', (e, d) => {
    const t = activePage(e);
    if (!t || !d || e.senderFrame !== e.sender.mainFrame || !store.settings.swipeNav)
      return;
    const h = t.wc.navigationHistory;
    if (d.go === 'back')
      goBack(t);
    else if (d.go === 'fwd' && h.canGoForward())
      t.nav(() => h.goForward());
  });
  // a tap on a page's video player (preload/page.js), logged for normal tabs
  ipcMain.on('page:tap-log', (e, d) => {
    const t = tabOf(e.sender);
    if (!t || t.priv || !d || typeof d !== 'object')
      return;
    const s = (v, n) => String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, n);
    log(`tap on player tab=${t.id} ${s(d.player, 30)}: under=${s(d.under, 120)} click=${s(d.click, 40)} ` +
      `before: ${s(d.before, 12)}; 1.5 s: ${s(d.soon, 60)}; 6 s: ${s(d.later, 60)}`);
  });
  const handlesLog = [];
  // the user typed in a page (preload/page.js): that tab doesn't sleep
  ipcMain.on('page:typed', (e) => {
    const t = tabOf(e.sender);
    if (t)
      t.typed = true;
  });
  ipcMain.on('page:tapped', (e) => {
    const t = tabOf(e.sender);
    if (t && e.senderFrame && e.senderFrame !== e.sender.mainFrame)
      t.frameInput = Date.now();
  });
  // ---- login forms (preload shared/logins.js)
  ipcMain.on('pw:form', (e, d) => passwords.form(e, d));
  ipcMain.on('pw:typed', (e, d) => passwords.submitted(e, d));
  ipcMain.on('pw:gone', (e) => passwords.gone(e));
  ipcMain.on('page:raf', (e, line) => {
    // frames' handle sizes: always, at most 10 lines a minute
    if (typeof line === 'string' && line.startsWith('[handles] frame: ') && activePage(e)) {
      const now = Date.now();
      while (handlesLog.length && now - handlesLog[0] > 60000)
        handlesLog.shift();
      if (handlesLog.length >= 10)
        return;
      handlesLog.push(now);
      process.stderr.write((DEBUG ? line : plain(line)).slice(0, 200).replace(/[^\x20-\x7e]/g, '?') + '\n');
      return;
    }
    if (statsOn() && activePage(e) && typeof line === 'string' && /^\[(raf|media|scroll|swipe|loaf|drag|fling|nav)\] /.test(line))
      // (media lines with the time, @<s> as the log's t=, to set beside
      // fullscreen and turning)
      process.stderr.write((line.startsWith('[media] ') ? `[media] @${uptime()} ${line.slice(8)}`
        : line.startsWith('[nav] ') ? `${line} blocked=${privacy.blocked.get(e.sender.id) || 0} adblock=${privacy.on() ? 1 : 0}`
          : line).slice(0, 400) + '\n');
  });
  // Scroll offsets per history entry (page.src.js): Back reloads the page
  // (Electron has no back-forward cache), and content a script adds after
  // loading comes too late for Chromium's own restore. Keyed by the entry's
  // index and URL, checked against the page's committed URL.
  const entryKey = (t, url) => (t.wc.getURL() === url ? `${t.wc.navigationHistory.getActiveIndex()} ${url}` : null);
  ipcMain.on('page:scroll', (e, d) => {
    const t = tabOf(e.sender);
    if (!t || e.senderFrame !== e.sender.mainFrame || !d || typeof d.url !== 'string')
      return;
    const k = entryKey(t, d.url);
    if (!k)
      return;
    t.scrolls.delete(k);  // newest last: the oldest go first past 200
    t.scrolls.set(k, Math.max(0, Math.round(+d.y || 0)));
    if (t.scrolls.size > 200)
      t.scrolls.delete(t.scrolls.keys().next().value);
  });
  ipcMain.handle('page:scroll-get', (e, url) => {
    const t = tabOf(e.sender);
    if (!t || e.senderFrame !== e.sender.mainFrame || typeof url !== 'string')
      return 0;
    const k = entryKey(t, url);
    return (k && t.scrolls.get(k)) || 0;
  });
  // ---- from the bar (preload/bar.js)
  ipcMain.on('bar:nav', (e, d) => {
    const t = tabs.active;
    if (!fromBar(e) || !t || !d)
      return;
    const h = t.wc.navigationHistory;
    switch (d.a) {
      case 'back': goBack(t); break;
      case 'forward': if (h.canGoForward()) t.nav(() => h.goForward()); break;
      case 'goto': goTo(t, d); break;
      case 'reload': t.crashed ? t.load(t.url) : t.nav(() => t.wc.reload()); break;
      case 'stop': t.wc.stop(); break;
      case 'go': {
        // (Chromium's page about the graphics, for a report: typed by hand,
        // only while debugging; no other chrome: page, and none from a page)
        const url = d.search ? cfg.search.replace('%s', encodeURIComponent(String(d.url || '')))
          : DEBUG && /^\s*chrome:\/\/gpu\/?\s*$/i.test(d.url) ? 'chrome://gpu' : fixup(d.url);
        if (url)
          t.load(url);
        break;
      }
    }
  });
  ipcMain.on('bar:tab', (e, d) => {
    if (!fromBar(e) || !d)
      return;
    switch (d.a) {
      case 'new': tabs.create({ priv: false }); openEditor(); break;
      case 'newPrivate': tabs.create({ priv: true }); openEditor(); break;
      // the page menu's Close tab (the shown tab): its "leave page?" first;
      // the tab view's close buttons: at once
      case 'close': if (d.id) tabs.close(tabs.byId(d.id)); else tabs.closeAsking(tabs.active); break;
      case 'activate': tabs.activate(tabs.byId(d.id)); break;
      case 'reopen': tabs.reopen(d.id | 0); break;   // a recently closed one
      case 'pin': {           // the page menu's Pin tab / Unpin tab
        const t = d.id ? tabs.byId(d.id) : tabs.active;
        if (t) {
          tabs.pin(t, !!d.on);
          toast(t.pinned ? 'Tab pinned' : 'Tab unpinned');
          pushState();
        }
        break;
      }
      case 'step': {  // swipe along the bar: the next or previous tab of the same kind
        const cur = tabs.active;
        const same = tabs.tabs.filter((x) => x.priv === cur.priv);
        const i = same.indexOf(cur) + (d.dir > 0 ? 1 : -1);
        if (i >= 0 && i < same.length)
          tabs.activate(same[i]);
        break;
      }
    }
  });
  ipcMain.handle('bar:tabs', async (e) => {
    if (!fromBar(e))
      return [];
    if (tabs.active)
      await tabs.active.snapshot();
    return tabs.tabs.map((t) => Object.assign(t.info(), { icon: dial ? dial.icon(t) : '' }));
  });
  ipcMain.on('bar:size', (e, d) => {
    if (!fromBar(e) || !d)
      return;
    const full = !!d.full;
    // The bar takes keyboard focus while it covers the window or has a
    // field of its own (find in page); the page gets it back afterwards.
    const focus = full || !!d.focus;
    if (full === L.full && focus === L.barFocus)
      return;
    L.full = full;
    L.barFocus = focus;
    setFold(false);
    if (focus) {
      L.barFocusAt = Date.now();
      bar.webContents.focus();
    } else {
      // The bar's fields are gone: its keyboard goes now, not when the
      // field's blur report arrives (after Enter on a new tab it didn't).
      if (kbd.target && kbd.target.wc === bar.webContents) {
        bar.webContents.send('ui:kbd-closed');
        kbd.forget(bar.webContents, 'bar closed');
        // The page's frames drop what they last told the keyboard: a
        // field that had it gets it again on a touch (it stayed silent).
        const t = tabs.active;
        if (t)
          for (const wc of [t.wc, pdf.isOpen(t) && pdf.view && pdf.view.webContents])
            if (wc)
              for (const f of wc.mainFrame.framesInSubtree)
                try { f.send('kbd:closed'); } catch (err) { /* frame gone */ }
      }
      if (tabs.active)
        tabs.active.wc.focus();
    }
    layout();
  });
  ipcMain.handle('bar:get', (e, d) => {
    if (!fromBar(e) || !d)
      return null;
    switch (d.what) {
      case 'suggest': return store.suggest(String(d.text || '').slice(0, 200), 6);
      case 'dial': return dial ? dial.list() : [];
      case 'icons': return tabs.tabs.map((t) => ({ id: t.id, icon: dial ? dial.icon(t) : '' }));   // the tab view's
      case 'closed': return tabs.closedList();
      case 'tabhistory': return tabHistory(tabs.active);
      case 'bookmarks': return store.bookmarks();
      case 'history': return store.history(200, Math.max(0, d.offset | 0));
      case 'downloads': return downloads.list();
      case 'settings': return settingsView();
      case 'perms': return perms.list();
      case 'dir': return files.list(d.path ? String(d.path) : '', !!d.all);
      case 'theme': L.placed = ''; setImmediate(layout); return themeForUi();
    }
    return null;
  });
  // the password panels (ui/passwords.js)
  ipcMain.handle('bar:pw', (e, d) => (fromBar(e) && !cfg.app && d ? passwords.request(d) : null));
  ipcMain.on('bar:do', (e, d) => {
    const t = tabs.active;
    if (!fromBar(e) || !d || !t)
      return;
    switch (d.a) {
      case 'dial':            // the speed dial's menu: pin, unpin, hide
        if (dial)
          dial.mark(d.op, d.url, d.title);
        break;
      case 'preconnect': {    // a finger on a suggestion or a dial tile (preconnect above)
        if (!store.settings.earlyConnect)
          break;
        const url = d.search ? cfg.search.replace('%s', 'x') : d.go ? fixup(String(d.go)) : String(d.url || '');
        if (url)
          preconnect(t, url);
        break;
      }
      case 'open': {          // an address from a list: in this tab
        const url = String(d.url || '');
        if (WEB.test(url))
          t.load(url);
        break;
      }
      case 'bookmark':        // the shown page on or off
        if (!t.priv && /^https?:/i.test(t.url)) {
          const on = !store.bookmarked(t.url);
          store.bookmark(t.url, t.title, on);
          toast(on ? 'Bookmarked' : 'Bookmark removed');
          pushState();
        }
        break;
      case 'unfold':
        setFold(false);
        break;
      case 'strip': {         // the folded strip's width (bar.js foldGeom)
        const w = Math.max(0, Math.min(2000, Number(d.w) || 0));
        if (Math.abs(w - L.stripCss) >= 1) {
          L.stripCss = w;
          if (L.foldView)
            layout();
        }
        break;
      }
      case 'unbookmark':
        store.bookmark(String(d.url || ''), '', false);
        pushState();
        break;
      case 'copyurl':         // a hold on the address: copied when let go
      case 'copytext': {      // the address editor's selection
        const text = d.a === 'copyurl' ? t.url : String(d.text || '').slice(0, 100000);
        if (text) {
          clipboard.writeText(text);
          log(`${d.a === 'copyurl' ? 'address' : 'address text'} copied (${text.length} characters)`);
          showNotice();
        }
        break;
      }
      case 'forget':
        store.forget(String(d.url || ''));
        tabs.forgetClosed(String(d.url || ''));
        break;
      case 'sharepage':       // the menu's Share: the page's address
        if (/^https?:/i.test(t.url)) {
          kbd.send({ op: 'share', url: t.url, title: t.title || '' });
          log('page shared');
        }
        break;
      case 'ctx': {           // the link menu's choice (page:context)
        const c = L.ctx;
        L.ctx = null;
        if (!c || !tabs.tabs.includes(c.t))
          break;
        const copy = (s) => { clipboard.writeText(s); showNotice(); };
        switch (d.op) {
          case 'outside': tabs.emitOutside(c.t, c.link); break;
          // a page's link opens, shares and saves only as a web address
          // (javascript:, file:, data: and the like stay where they were)
          case 'newtab': if (isWeb(c.link)) tabs.create({ url: c.link, priv: c.t.priv, opener: c.t, from: c.t.url }); break;
          case 'share': if (isWeb(c.link)) kbd.send({ op: 'share', url: c.link, title: c.text }); break;
          case 'copy': if (c.link) copy(c.link); break;
          case 'copytext': if (c.text) copy(c.text); break;
          case 'savelink': if (isWeb(c.link)) { c.t.lastInput = Date.now(); c.t.wc.downloadURL(c.link); } break;
          case 'openimg': if (c.image) tabs.create({ url: c.image, priv: c.t.priv, opener: c.t, from: c.t.url }); break;
          case 'saveimg': if (c.image) { c.t.lastInput = Date.now(); c.t.wc.downloadURL(c.image); } break;
          case 'shareimg': if (/^https?:/i.test(c.image)) kbd.send({ op: 'share', url: c.image, title: c.alt || c.t.title || '' }); break;
          case 'copyimg': if (c.image && !c.image.startsWith('data:')) copy(c.image); break;
          case 'lens':        // Google Lens, by the picture's address (sent to Google only on this choice)
            if (/^https?:/i.test(c.image))
              tabs.create({ url: `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(c.image)}`, priv: c.t.priv, opener: c.t });
            break;
          default: break;
        }
        log(`link menu: ${String(d.op || 'closed').slice(0, 20)}`);
        break;
      }
      case 'dl':
        if (d.op === 'cancel') downloads.cancel(d.id | 0);
        else if (d.op === 'resume') downloads.resume(d.id | 0);
        else if (d.op === 'remove') downloads.remove(d.id | 0);
        break;
      case 'files':           // the picker's answer (paths; none = cancelled)
        files.settle(d.id | 0, Array.isArray(d.paths) ? d.paths.map(String) : []);
        break;
      case 'choose':          // a dropdown's answer (index; -1 = closed)
        choices.settle(d.id | 0, Number.isInteger(d.index) ? d.index : -1);
        break;
      case 'perm':            // answer to a prompt
        perms.settle(d.id | 0, !!d.allow, d.remember !== false);
        break;
      case 'dialog':          // answer to a page's alert / confirm / prompt
        settleDialog(String(d.id), !!d.ok, typeof d.text === 'string' ? d.text : '', !!d.stop);
        break;
      case 'sees':            // the page menu's "Seen as"
        setSees(t, d.value);
        break;
      case 'permReset':
        perms.reset(String(d.origin || ''), String(d.perm || ''));
        break;
      case 'autoplayHere': {  // the page menu's "Videos start here" (privacy.js autoplayHere)
        if (t.priv || !/^https?:/i.test(t.url))
          break;
        const origin = new URL(t.url).origin;
        store.setPerm(origin, 'autoplay', d.on ? true : null);
        log(`videos start on their own: ${d.on ? 'allowed' : 'as the setting'} on ${displayHost(origin)}`);
        toast(d.on ? 'Videos here start on their own from the next load' : 'Videos here wait for a tap from the next load');
        pushState();
        break;
      }
      case 'set': {
        const key = String(d.key || '');
        if (key === 'adblockOff')
          break;   // ('list', below)
        if (key === 'tabsSide' && d.value !== 'left' && d.value !== 'right')
          break;
        if (key === 'identity' && !identity.CHOICES.includes(d.value))
          break;
        if (key === 'dns' && !Object.hasOwn(DOH, String(d.value)))
          break;
        if (key === 'zoom' && !ZOOMS.includes(d.value))
          break;
        if (key === 'pageColors' && !['ambience', 'light', 'dark'].includes(d.value))
          break;
        if (key === 'autoplay' && d.value !== 'auto' && d.value !== 'tap')
          break;
        if (key === 'passwordsLock' && !LOCK_CHOICES.includes(d.value))
          break;
        if (key === 'sleepTabs' && !SLEEP_CHOICES.includes(d.value))
          break;
        if (key === 'translateTo' && d.value !== '' && !translations.languages().some((x) => x.code === d.value))
          break;
        if (store.set(key, d.value))
          settingChanged(key);
        break;
      }
      case 'resetSettings': { // Settings, at the bottom
        const keys = store.resetSettings();
        log(`settings reset: ${keys.join(', ') || 'nothing had changed'}`);
        for (const key of keys)
          settingChanged(key);
        // (one word for the two that need it, not a toast each)
        toast(keys.some((k) => k === 'thirdPartyCookies' || k === 'darkenAll') ? 'Settings reset; restart Myoni for all of them' : 'Settings reset');
        break;
      }
      case 'zoom':            // the page menu's "Page zoom"
        stepZoom(t, Math.sign(d.step | 0));
        break;
      case 'list':            // Settings, Filter lists: one list on or off
        // (the shown page isn't loaded again for each: the lists apply to
        // pages opened from now on)
        if (privacy.setList(String(d.id || ''), !!d.on))
          log(`filter list ${d.id} ${d.on ? 'on' : 'off'}`);
        break;
      case 'about': {         // Settings: a project's own page, in a new tab
        const url = [REPO, ...privacy.listsView().map((l) => l.home)].find((u) => u === d.url);
        if (url)
          tabs.create({ url });
        break;
      }
      case 'trace':           // Settings, Performance: 20 s of Chromium's trace beside the log
        if (DEBUG && !perf.tracing) {
          toast('Recording a trace for 20 seconds');
          perf.trace((file) => toast(file ? 'Trace saved beside the log' : 'The trace failed (see the log)'));
        }
        break;
      case 'trClear':         // Settings: the downloaded language models
        // the tabs translating stop first (their next text would download
        // the models again)
        for (const x of tabs.tabs)
          if (x.tr && x.tr.state === 'on')
            trStop(x);
        translations.clear();
        toast('Language models deleted');
        break;
      case 'clear':
        if (d.what === 'history') {
          store.clearHistory();
          pdf.clearHistory();
          tabs.forgetClosed();
          toast('History cleared');
        } else if (d.what === 'data') {
          const s = session.defaultSession;
          // (clearData: everything Chromium keeps, also what clearStorageData
            // leaves, such as the sites it watched for bounce tracking)
            Promise.all([s.clearData(), s.clearStorageData(), s.clearCache(), s.clearAuthCache()])
            .then(() => toast('Cookies and site data cleared'), () => toast('Clearing failed'));
          reader.clear();
          perms.clearSession();
          privacy.forgetHints(s);
          log('cookies and site data cleared');
        }
        break;
      case 'find': {          // find in page: text, next/previous; stop
        if (d.stop) {
          t.wc.stopFindInPage('clearSelection');
        } else if (d.text && !t.pdf) {   // (a PDF: the blocked page under it)
          t.wc.findInPage(String(d.text).slice(0, 200), { forward: d.back !== true, findNext: !d.next });
        }
        // a PDF in Myoni's viewer: its own find, in the document's text
        if (t.pdf && pdf.isOpen(t))
          pdf.find(d.stop ? { stop: true } : { text: String(d.text || '').slice(0, 200), back: d.back === true, next: !!d.next });
        break;
      }
      case 'buzz':
        buzz(d.event);
        break;
      case 'turn':            // the fullscreen video's picture: a quarter clockwise, the next tap back
        if (L.fullscreen) {
          L.turn = L.turn ? 0 : 90;
          log(`video turned to ${L.turn} degrees`);
          if (!L.turn) {
            L.vframe = null;
            L.vpaused = true;
          }
          sendTurn(t);
          showTurn();
          layout();
        }
        break;
      case 'sel': {           // the selection's toolbar
        const s = L.sel;
        if (!s)
          break;
        if (d.op === 'call' && s.phone)
          tabs.emitOutside(t, `tel:${s.phone}`);
        else if (d.op === 'share')
          kbd.send({ op: 'share', text: s.text });
        else if (d.op === 'search')
          tabs.create({ url: cfg.search.replace('%s', encodeURIComponent(s.text.trim().slice(0, 500))), priv: t.priv, opener: t });
        log(`selection: ${d.op}`);
        endSel(true);
        break;
      }
      case 'vshow':           // turned: a tap on the picture
        if (L.fullscreen)
          showTurn();
        break;
      case 'vhide':
        if (L.fullscreen && L.turn)
          hideTurn();
        break;
      case 'vctl':            // turned: play/pause, seek, leave fullscreen
        if (L.fullscreen && L.turn && L.vframe && ['toggle', 'seek', 'exit'].includes(d.op)) {
          try {
            L.vframe.send('page:vctl', { op: d.op, t: +d.t || 0 });
          } catch (e) { /* frame gone */ }
          if (d.op !== 'exit')
            showTurn();
        }
        break;
    }
  });
  ipcMain.on('bar:cover', (e, d) => {
    if (!fromBar(e) || !d)
      return;
    const done = coverDraws.get(d.id | 0);
    if (done) {
      coverDraws.delete(d.id | 0);
      done(typeof d.png === 'string' && d.png.length < 8e6 ? d.png : null);
    }
  });
  ipcMain.on('bar:menu', (e, d) => {
    const t = tabs.active;
    if (!fromBar(e) || !t || !d)
      return;
    // a PDF (main/pdf.js): not for the blocked page under its view
    if (t.pdf && ['desktop', 'translate', 'reader'].includes(d.a))
      return;
    switch (d.a) {
      case 'copy':
        clipboard.writeText(t.url);
        toast('Link copied');
        break;
      case 'desktop':
        t.setDesktop(!t.desktop);
        pushState();
        break;
      case 'quit':
        app.quit();
        break;
      case 'translate':
        if (/^https?:/.test(t.url))
          trMenu(t);
        break;
      case 'reader':
        if (reader.isOpen(t)) {
          reader.close();
        } else {
          reader.open(t, win, t.view.getBounds(), [barBox]).then((ok) => {
            if (!ok)
              toast('No article found on this page');
            layout();
          });
        }
        break;
      case 'savepdf':
        pdf.download(t);
        break;
      case 'pdfcontents':     // the PDF's outline, in the viewer
        pdf.contents(t);
        break;
      case 'webapp':
        if (!cfg.webApps || t.priv || !/^https?:/.test(t.url))
          break;
        webApps.add(t).then((r) => toast(`${r.name} added to the App Grid`), (err) => {
          log(`web app not added: ${err.message}`);
          toast('Could not add to the App Grid');
        });
        break;
    }
  });
  ipcMain.on('reader:link', (e, url) => reader.link(e, url));
  for (const ch of ['info', 'page', 'link', 'error', 'download', 'password', 'found', 'field', 'saved'])
    ipcMain.on(`pdf:${ch}`, (e, d) => pdf.message(e, ch, d));
  ipcMain.on('bar:kbd', (e, d) => {
    if (!fromBar(e) || !d || typeof d !== 'object' || Array.isArray(d.vp))
      return;
    const wc = bar.webContents;
    // The address field (inputmode url) is mostly typed searches: with word
    // prediction on, it asks for a text keyboard, so prediction can work
    // (a url field never gets it); autocapitalize="off" keeps the first
    // letter small. Off: the keyboard's address layout, as before.
    const priv = !!(tabs.active && tabs.active.priv);
    if (d.on && d.im === 'url' && store.settings.kbdPredict && !priv)
      d = Object.assign({}, d, { im: '' });
    kbd.focus({
      wc,
      apply: (...a) => wc.send('ui:kbd-apply', ...a),
      closed: () => wc.send('ui:kbd-closed'),
    }, forKbd(d, priv), 'the address field');
  });
}

function openEditor() {
  if (bar && !bar.webContents.isDestroyed())
    bar.webContents.send('ui:open', 'editor');
}

// ------------------------------------------------------------------ startup

function createWindow() {
  const opts = { frame: false, show: true, backgroundColor: '#000000' };
  const m = /^(\d+)x(\d+)$/.exec(cfg.window);
  if (m) {
    opts.width = +m[1];
    opts.height = +m[2];
  }
  win = new BaseWindow(opts);
  corners = new Corners(win);
  // On a PC run the size option alone isn't always taken (Chromium's
  // headless display keeps 1x1); on the phone lipstick sizes the window.
  if (m)
    win.setBounds({ x: 0, y: 0, width: opts.width, height: opts.height });
  log('window created');

  bar = new WebContentsView({
    webPreferences: {
      partition: 'myoni-ui',   // not the pages' session
      preload: path.join(__dirname, '..', 'preload', 'bar.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      disableDialogs: true,   // Electron's are GTK's (main/tabs.js)
      spellcheck: false,
      zoomFactor: cfg.zoom,
    },
  });
  bar.setBackgroundColor('#00000000');  // see-through around the menu
  barBox = new View();
  barBox.addChildView(bar);
  const bwc = bar.webContents;
  bwc.on('will-navigate', (e) => e.preventDefault());
  bwc.setWindowOpenHandler(() => ({ action: 'deny' }));
  bwc.on('render-process-gone', (e, d) => log(`bar process gone: reason=${d.reason}`));
  bwc.on('console-message', (e) => {
    if (typeof e.message === 'string' && (cfg.verbose || e.level === 'error'))
      process.stderr.write(`[bar] ${e.message.slice(0, 300)}\n`);
  });
  bwc.on('did-finish-load', () => {
    log('bar ready');
    pushState();
    L.floatSent = '';   // a 'float' sent before the bar listened went nowhere
    sendFloat();
    if (tabs.active && tabs.active.url === 'about:blank' && !tabs.active.pending)
      openEditor();
  });
  bwc.loadFile(path.join(__dirname, '..', 'ui', 'bar.html'));

  tabs = new TabManager(app.getPath('userData'));
  lipstick = new Lipstick({ helper: kbd, tabs, render: renderCover, background: setBackground,
                            close: () => app.quit() });
  tabs.outsideTest = (url) => lipstick.outside(url);
  tabs.identityOf = identityOf;
  tabs.pageZoom = pageZoom;
  tabs.httpsFailed = (t, url, code) => privacy.upgradeFailed(t.wc.id, url, code);
  // what a tab shows, for its pictures: Myoni's PDF view when it has one
  tabs.shown = (t) => (pdf.isOpen(t) && pdf.view && !pdf.view.webContents.isDestroyed() ? pdf.view.webContents : null);
  tabs.httpsDone = (t) => privacy.upgradeDone(t.wc.id);
  lipstick.start();
  tabs.on('outside', (t, url) => {
    if (t !== tabs.active)
      return;  // only the shown page may open other apps
    if (lipstick.open(url))
      toast('Opening in another app');
  });
  tabs.on('media', (t, playing) => lipstick.media(t, playing));
  // Losing focus = lipstick made another window active (the switcher,
  // another app). A fresh cover picture; and if lipstick sends no window
  // visibility (app-visible) of its own, the pages hide after 1 s of it.
  // Focus back shows them at once.
  let blurTimer = null;
  win.on('blur', () => {
    log('window lost focus');
    lipstick.schedule(300, true);
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (lipstick.appVisible === null && !win.isFocused())
        setBackground(true);
    }, 1000);
  });
  win.on('focus', () => {
    log('window has focus');
    clearTimeout(blurTimer);
    setBackground(false);
  });
  tabs.on('session', (s) => setupSession(s, { priv: true }));
  tabs.on('private-ended', () => {
    perms.clearPrivate();
    reader.clear(true);
    privSees.clear();
    privZooms.clear();
    for (const k of [...seesOffered])
      if (k.startsWith('p '))
        seesOffered.delete(k);
    privacy.forgetHints(tabs.privateSession());
  });
  tabs.on('changed', () => pushState());
  tabs.on('activated', (t, old) => {
    reader.close();
    pdf.close();
    endSel(true);
    if (old) {
      kbd.forget(old.wc, 'tab switch');
      if (!old.wc.isDestroyed())
        win.contentView.removeChildView(old.view);
    }
    L.fullscreen = false;
    L.fold = L.foldView = L.atEnd = false;
    t.view.setVisible(true);
    win.contentView.addChildView(t.view);
    win.contentView.addChildView(barBox);  // back on top
    layout();
    t.wc.focus();
    if (t.reloadWhenShown) {
      // an identity or fingerprint setting changed while it was hidden
      t.reloadWhenShown = false;
      t.wc.reload();
    }
    if (t.pdf)
      showPdf(t);   // the tab's page is its PDF (main/pdf.js)
    perms.tabShown(t);
    showDialogs();
    lipstick.pageChanged();
  });
  tabs.on('closing', (t) => {
    pdf.forget(t);
    reader.left(t);
    files.tabGone(t.wc);
    choices.tabGone(t.wc);
    geo.dropWc(t.wc);
    notify.dropWc(t.wc);
    lipstick.tabGone(t);
    lipstick.pageChanged();
    kbd.forget(t.wc, 'tab closed');
    perms.dropTab(t, 'tab closed');
    perms.left(t);
    dropDialogs(t);
    passwords.closed(t);
    win.contentView.removeChildView(t.view);
  });
  tabs.on('ask-leave', (t, redo) => askLeave(t, redo));
  tabs.on('opener-gone', (t) => {
    pageNav(t);
    pushState();
  });
  tabs.on('committed', (t) => { perms.left(t); t.popupSaid = false; });
  // (once a page: it may be one the user waits for, such as a sign-in)
  tabs.on('popup-refused', (t) => {
    if (t !== tabs.active || t.popupSaid)
      return;
    t.popupSaid = true;
    toast(`${displayHost(t.wc.getURL()) || 'This page'} tried to open a tab without a tap`);
  });
  tabs.on('navigating', (t, url) => {
    // the site's last layout (pageLook), else floating; the bar unfolds
    const dock = dockHosts.get(displayHost(url || '')) || false;
    if (dock !== !!t.dock) {
      t.dock = dock;
      if (t === tabs.active)
        layout();
    }
    if (t === tabs.active) {
      L.atEnd = false;
      setFold(false);
      sendFloat();
    }
    reader.left(t);
    pdf.forget(t);   // (a PDF again: main/pdf.js caught() shows it)
    if (t === tabs.active)
      endSel(false);
    t.tr = null;   // the next page says its language (tr:lang); t.trKeep stays
    files.tabGone(t.wc);
    choices.tabGone(t.wc);
    geo.dropWc(t.wc);
    lipstick.tabGone(t);
    kbd.forget(t.wc, 'navigation');
    perms.dropTab(t, 'page left');
    dropDialogs(t, true);
    t.dialogs = null;   // a new page: its own dialog count
  });
  tabs.on('dom-ready', (t) => {
    t.wc.send('page:cfg', pageCfg());
    pageNav(t);
    passwords.loaded(t);
  });
  tabs.on('committed', (t) => passwords.left(t));   // (a new page, not a step that came to nothing)
  tabs.on('visited', (t) => {
    pageNav(t);
    refusal(t);
    if (!t.priv)
      store.visit(t.url, t.title);
  });
  tabs.on('favicons', (t, urls) => {
    if (dial && t.priv)
      dial.privateFavicons(t, urls);
    else if (dial)
      dial.favicons(t.url, urls);
  });
  tabs.on('titled', (t) => {
    if (t === tabs.active)
      lipstick.pageChanged();
    if (!t.priv)
      store.title(t.url, t.title);
  });
  tabs.on('found', (t, r) => {
    if (t === tabs.active)
      uiSend('found', { active: r.activeMatchOrdinal | 0, matches: r.matches | 0 });
  });
  tabs.on('fullscreen', (t, on) => {
    if (t !== tabs.active)
      return;
    L.fullscreen = on;
    if (on)
      reader.close();
    log(`fullscreen ${on ? 'on' : 'off'}`);
    endTurn();
    layout();
    pushState();
    if (on)
      showTurn();
  });

  win.on('resize', layout);
  win.on('closed', () => {
    win = null;
    app.quit();
  });

  if (cfg.url) {
    tabs.create({ url: fixup(cfg.url) || 'about:blank' });
  } else if (!tabs.restore()) {
    tabs.create({});
  }
  openLink(process.argv);
  for (const a of linksEarly.splice(0))
    openLink([a]);
}

// A link another app opened with Myoni (the package entry's MimeType
// x-scheme-handler/http(s); myoni-app.sh passes it as myoni-open:<address>):
// a new tab, at start or in the running copy (second-instance). Other apps
// may ask for http(s) addresses only (THREAT-MODEL.md P5); web apps take none.
function openLink(argv) {
  if (cfg.app || !tabs || !Array.isArray(argv))
    return false;
  for (const a of argv) {
    if (!/^myoni-open:/i.test(String(a)))
      continue;
    // (with spaces: Sailfish may hand an address over decoded, %20 as a
    // space, as in Google Maps' place names; URL encodes them again)
    const m = /^myoni-open:\s*(https?:\/\/[^\x00-\x1f\x7f]+?)\s*$/i.exec(String(a));
    let u = null;
    try { u = m && m[1].length <= 8192 ? new URL(m[1]) : null; } catch (e) { /* not an address */ }
    if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) {
      log('a link from another app refused: not an http(s) address');
      continue;
    }
    log(`a link from another app (${u.protocol.slice(0, -1)}): a new tab`);
    tabs.create({ url: u.href, priv: false });
    // the new page shown, not the tab grid it would hide behind
    if (bar && !bar.webContents.isDestroyed())
      bar.webContents.send('ui:open', 'page');
    return true;
  }
  return false;
}

app.on('web-contents-created', (e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  wc.on('select-bluetooth-device', (ev, list, cb) => { ev.preventDefault(); cb(''); });
});

// Chromium's own shutdown hangs here (in the GPU or EGL teardown; it was
// killed after 8 s every time), so Myoni saves what matters and then ends
// its process at once: session, cookies and site data flushed, the keyboard
// reset by sfoshelper. Child processes end with it.
let quitting = false;
app.on('before-quit', (e) => {
  if (quitting)
    return;
  quitting = true;
  e.preventDefault();
  theme.stop();
  translations.stop();
  const unclipped = passwords.stop();
  if (lipstick)
    lipstick.stop();
  if (tabs)
    tabs.saveNow();
  notify.dropPrivate();   // (before sfoshelper stops, below)
  const s = session.defaultSession;
  s.flushStorageData();
  // The cookie flush never answers if the network process has already been
  // stopped (a SIGTERM to the whole process group does that): give it 1 s.
  const flush = Promise.race([s.cookies.flushStore(), new Promise((r) => setTimeout(r, 1000))]);
  const end = (why) => {
    log(`exit now (${why})`);
    process.kill(process.pid, 'SIGKILL');
  };
  store.close();
  Promise.allSettled([kbd.stop(), flush, unclipped]).then(() => end('saved'));
  setTimeout(() => end('timed out'), 2500);
});

app.on('window-all-closed', () => app.quit());
// A second start of the same profile hands over here: the window asks
// lipstick to come up. (Normally lipstick raises a running copy itself
// before starting anything: the App Grid entries' marker words. M2.5 also
// called lipstick's WindowModel.launchProcess, but lipstick answers that
// only for privileged callers and matches whole command lines: a no-op.)
app.on('second-instance', (e, argv) => {
  log('started again: raising Myoni');
  openLink(argv);
  if (lipstick)
    lipstick.raise();
});
app.on('child-process-gone', (e, d) =>
  log(`child process gone: type=${d.type} reason=${d.reason} exitCode=${d.exitCode}`));

// tools/myoni.sh stops a run with SIGTERM: close as if quit from the menu,
// so the session is saved and the keyboard left clean.
process.on('SIGTERM', () => app.quit());
process.on('SIGINT', () => app.quit());

app.whenReady().then(() => {
  let build = 'source';   // tools/build.sh writes build-id: which build a phone log is from
  try {
    build = require('fs').readFileSync(path.join(__dirname, '..', 'build-id'), 'utf8').trim();
  } catch (e) { /* run from the repo */ }
  log(`browser process: myoni ${app.getVersion()} build ${build}${PACKAGED ? ' (package)' : ''} electron ${process.versions.electron} ` +
      `(Chromium ${process.versions.chrome}) zoom=${cfg.zoom} ` +
      `stats=${cfg.stats ? 1 : 0} keyboard=${cfg.kbd ? 1 : 0}`);
  privacy.load();
  applyPageColors();
  setupSession(session.defaultSession);
  setupIpc();
  if (store.settings.dns !== 'off')
    applyDns();
  geo.attach();
  notify.attach();
  require('./kbdtrace').start(kbd, app.getPath('userData'),
    process.env.SFE_LOG ? path.dirname(process.env.SFE_LOG) : app.getPath('userData'), log);
  kbd.start();
  createWindow();
  if (!cfg.app && !PACKAGED)   // (the package has its own App Grid entry, and may not write there)
    webApps.ensureLauncher(ICON, PACKAGED, cfg.webApps);
  perf.set(perfOn());
  if (perfOn())
    logCacheSize();
  setInterval(sleepTick, SLEEP_TEST_S ? Math.max(1000, SLEEP_TEST_S * 250) : 10000);
  // What Chromium settled on (GPU or CPU raster, GPU compositing): known
  // once the GPU thread has reported. At ready it still says
  // disabled_software for both, even where the GPU draws (phone 2026-12-20:
  // the trace showed DoRasterCHROMIUM and SkiaRenderer). Chromium's drawing
  // switches (no MSAA, CPU raster, low-end mode) were tried on the phone and
  // left out: PLAN.md step 14.
  {
    let said = false;
    const gpuStatus = () => {
      if (said)
        return;
      said = true;
      let f = {};
      try {
        f = app.getGPUFeatureStatus() || {};
      } catch (e) { /* */ }
      log(`gpu status: raster ${f.rasterization || '?'}, compositing ${f.gpu_compositing || '?'}`);
    };
    app.once('gpu-info-update', () => setTimeout(gpuStatus, 500));
    setTimeout(gpuStatus, 10000);
  }
  if (statsOn()) {
    app.getGPUInfo('complete').then((i) => {
      const a = i.auxAttributes || {};
      log(`gpu: ${a.glRenderer || '?'} / ${a.glVersion || '?'}`);
    }).catch(() => {});
  }
});
