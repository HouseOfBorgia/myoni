// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// store.js -- Myoni's own data, in one SQLite file (<userData>/myoni.db,
// node:sqlite): history, bookmarks, per-site permissions, downloads and
// settings. Private tabs write nothing here.
'use strict';

const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const { log } = require('./util');

const SCHEMA = `
create table if not exists history (
  url text primary key, title text not null default '',
  visits integer not null default 1, last integer not null);
create index if not exists history_last on history(last);
create table if not exists bookmarks (
  url text primary key, title text not null default '', added integer not null);
create table if not exists perms (
  origin text not null, perm text not null, allow integer not null,
  primary key (origin, perm));
create table if not exists sites (site text primary key, identity text not null);
create table if not exists zooms (site text primary key, zoom integer not null);
create table if not exists downloads (
  id integer primary key autoincrement, url text not null, path text not null,
  mime text not null default '', total integer not null default 0,
  received integer not null default 0, state text not null,
  started integer not null, etag text not null default '',
  modified text not null default '', chain text not null default '[]',
  xfer integer not null default 0);
create table if not exists settings (key text primary key, value text not null);
create table if not exists icons (
  origin text primary key, data text not null, updated integer not null);
create table if not exists dial (
  url text primary key, kind text not null, title text not null default '', pos integer not null);
`;

// Defaults; the settings page changes them.
const DEFAULTS = {
  adblock: true,          // Ghostery's blocker (the menu's switch, settings)
  adblockOff: '',         // ... the lists turned off, by id: 'a,b' (main/adblock-worker.js LISTS; privacy.js setList)
  botChecks: true,        // ... lets the services that tell people from bots through (main/privacy.js BOT_CHECKS)
  cookiePopups: false,    // cookie pop-ups answered "reject" (main/consent.js)
  thirdPartyCookies: true,
  swipeNav: true,         // swipe from the middle of the page: back / forward
  floatBar: true,         // the bar floats over the page and folds while scrolling down (index.js)
  kbdPredict: true,       // the keyboard's word prediction in text fields and the address bar (runtime/js/helper.js, index.js bar:kbd; never in passwords)
  turnButton: true,       // fullscreen video: the button that turns the picture sideways (index.js)
  oledFix: true,          // black lifted to 10/255: this panel lights fully black pixels slowly (eglshim, index.js)
  translateTo: '',        // translations into: a language code; '' the system's (main/translate.js, index.js trTarget)
  tabsSide: 'left',       // the bar's tabs button: 'left' (first) or 'right' (before the menu)
  zoom: 100,              // every page's zoom, per cent (ZOOMS; a site's own: siteZoom, the page menu)
  pageColors: 'ambience', // pages' prefers-color-scheme: 'ambience', 'light' or 'dark'
  darkenAll: false,       // Chromium's auto dark mode for pages with no dark look (next start)
  passwords: true,        // logins filled and saved, once there is a vault (main/passwords.js)
  passwordsLock: '5',     // ... locked after so many minutes unused: '1', '5', '15', '60'
  search: 'https://www.ecosia.org/search?q=%s',
  identity: 'auto',       // what sites are told Myoni is: 'auto', 'android' or 'linux' (main/identity.js)
  fpNoise: false,         // canvas, WebGL and audio readouts noised per site (preload/page.js)
  httpsUpgrade: true,     // http addresses tried over https first (main/index.js)
  dns: 'off',             // encrypted DNS: 'off', 'quad9', 'mullvad', 'cloudflare'
  // Performance (0.4.0 steps 8-16: each change off until a phone A/B wins)
  perfLog: false,         // the performance log: [perf] lines, pages' frame timing (main/perf.js); only with the debug file (index.js)
  autoplay: 'auto',       // videos start: 'auto' (as the page wants) or 'tap' (after a tap; preload/page.js)
  earlyConnect: true,     // a connection to the site under a finger on a suggestion or dial tile (index.js preconnect; on since the phone A/B 2026-12-21)
  askNotifications: true, // sites may ask to show notifications (main/perms.js); off: refused, but for the ones allowed
  sleepTabs: 'low',       // background tabs' pages closed: 'off', 'low' (when memory runs low), or after '5', '30', '120' minutes (index.js)
};

// The zooms offered, per cent, as Chrome's
const ZOOMS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

// The defaults that changed in 0.5.4 (operator 2026-12-31), as they were: a
// profile from before keeps them where nothing else was chosen, so that an
// update changes no one's search engine or cookies. "Reset settings" gives
// the new ones.
const BEFORE_054 = { cookiePopups: true, thirdPartyCookies: false, tabsSide: 'right', search: 'https://duckduckgo.com/?q=%s' };

// Up to 0.4.x the ad blocker had three switches: what each held, by the
// lists' ids of now.
const OLD_KINDS = {
  adblockAds: 'easylist,ubo-filters,ubo-fixes,ubo-unbreak,peter-lowe,ubo-badware,ubo-abuse',
  adblockTrackers: 'easyprivacy,ubo-privacy',
  adblockAnnoyances: 'ubo-annoyances,adguard-app,fanboy-notify',
};

const HISTORY_MAX = 20000;
const now = () => Date.now();

class Store {
  constructor(userData) {
    this.file = path.join(userData, 'myoni.db');
    const old = fs.existsSync(this.file);
    this.db = new DatabaseSync(this.file);
    // (secure_delete: what is deleted is overwritten, not left in the file)
    this.db.exec('pragma journal_mode = wal; pragma synchronous = normal; pragma secure_delete = on;');
    this.db.exec(SCHEMA);
    this.q = {};
    this.settings = Object.assign({}, DEFAULTS);
    if (!this.db.prepare("select 1 from settings where key = 'defaultsOf'").get()) {
      if (old)
        for (const [k, v] of Object.entries(BEFORE_054))
          this.db.prepare('insert or ignore into settings (key, value) values (?, ?)').run(k, JSON.stringify(v));
      this.db.prepare("insert into settings (key, value) values ('defaultsOf', '\"0.5.4\"')").run();
    }
    for (const r of this.db.prepare('select key, value from settings').all()) {
      if (r.key in DEFAULTS) {
        try {
          this.settings[r.key] = JSON.parse(r.value);
        } catch (e) { /* keep the default */ }
      }
    }
    const off = [];
    for (const [key, ids] of Object.entries(OLD_KINDS)) {
      const r = this.db.prepare('select value from settings where key = ?').get(key);
      if (r && r.value === 'false')
        off.push(ids);
    }
    if (off.length)
      this.set('adblockOff', off.join(','));
    for (const key of Object.keys(OLD_KINDS))
      this.db.prepare('delete from settings where key = ?').run(key);
    this.trim();
  }

  st(sql) {
    return this.q[sql] || (this.q[sql] = this.db.prepare(sql));
  }

  close() {
    try {
      this.db.close();
    } catch (e) { /* closed */ }
  }

  // ---- settings

  set(key, value) {
    if (!(key in DEFAULTS) || typeof value !== typeof DEFAULTS[key])
      return false;
    this.settings[key] = value;
    this.st('insert or replace into settings (key, value) values (?, ?)').run(key, JSON.stringify(value));
    return true;
  }

  // Settings, "Reset settings": every setting as it comes; the keys that
  // changed. Not what the user keeps here (sites' permissions, identities and
  // zooms, bookmarks, history).
  resetSettings() {
    const changed = Object.keys(DEFAULTS).filter((k) => this.settings[k] !== DEFAULTS[k]);
    this.db.exec("delete from settings where key != 'defaultsOf'");
    this.settings = Object.assign({}, DEFAULTS);
    return changed;
  }

  // ---- history

  visit(url, title) {
    if (!/^https?:/i.test(url))
      return;
    this.st(`insert into history (url, title, visits, last) values (?, ?, 1, ?)
             on conflict(url) do update set visits = visits + 1, last = excluded.last,
             title = case when excluded.title != '' then excluded.title else title end`)
      .run(url, title || '', now());
  }

  title(url, title) {
    if (title)
      this.st('update history set title = ? where url = ?').run(title, url);
  }

  history(limit = 200, offset = 0) {
    return this.st('select url, title, last from history order by last desc limit ? offset ?')
      .all(limit, offset);
  }

  forget(url) {
    this.st('delete from history where url = ?').run(url);
  }

  // "Clear history": also what else says where the user has been: the
  // download list (the files stay; one still running or waiting to resume
  // stays too), sites' icons (kept for bookmarks and pinned tiles) and the
  // addresses taken off the speed dial. Then the database rewritten, so
  // that nothing of it is left in the file or its journal.
  clearHistory() {
    this.db.exec(`delete from history;
      delete from downloads where state not in ('progressing', 'interrupted');
      delete from dial where kind = 'hide';`);
    const keep = new Set();
    for (const r of [...this.bookmarks(), ...this.dialMarks()]) {
      try { keep.add(new URL(r.url).origin); } catch (e) { /* no origin */ }
    }
    for (const r of this.db.prepare('select origin from icons').all())
      if (!keep.has(r.origin))
        this.st('delete from icons where origin = ?').run(r.origin);
    this.db.exec('vacuum; pragma wal_checkpoint(truncate);');
  }

  trim() {
    const n = this.st('select count(*) n from history').get().n;
    if (n > HISTORY_MAX) {
      this.st(`delete from history where url in
               (select url from history order by last asc limit ?)`).run(n - HISTORY_MAX);
      log(`history trimmed by ${n - HISTORY_MAX}`);
    }
  }

  // ---- bookmarks

  bookmarked(url) {
    return !!this.st('select 1 from bookmarks where url = ?').get(url);
  }

  bookmark(url, title, on) {
    if (on)
      this.st('insert or replace into bookmarks (url, title, added) values (?, ?, ?)').run(url, title || '', now());
    else
      this.st('delete from bookmarks where url = ?').run(url);
  }

  bookmarks() {
    return this.st('select url, title, added from bookmarks order by added desc').all();
  }

  // ---- site icons (main/dial.js): a PNG data address per origin
  icon(origin) {
    const r = this.st('select data, updated from icons where origin = ?').get(origin);
    return r || null;
  }

  setIcon(origin, data) {
    this.st('insert or replace into icons (origin, data, updated) values (?, ?, ?)').run(origin, data, now());
  }

  // ---- the speed dial (main/dial.js): pinned sites (kind 'pin', in order)
  // and most-visited ones taken off it (kind 'hide')
  dialMarks() {
    return this.st('select url, kind, title, pos from dial order by pos').all();
  }

  dialMark(url, kind, title) {
    if (!kind) {
      this.st('delete from dial where url = ?').run(url);
      return;
    }
    const pos = (this.st('select max(pos) p from dial').get().p | 0) + 1;
    this.st('insert or replace into dial (url, kind, title, pos) values (?, ?, ?, ?)').run(url, kind, title || '', pos);
  }

  // the most visited addresses (the dial keeps one a site)
  topVisited(limit = 300) {
    return this.st('select url, title, visits from history order by visits desc, last desc limit ?').all(limit);
  }

  // ---- suggestions for the address editor: bookmarks first, then history
  // by how often and how lately. Words match anywhere in address or title.

  suggest(text, limit = 8) {
    const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 4);
    if (!words.length)
      return [];
    const like = (w) => '%' + w.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
    const cond = words.map(() => `(lower(url) like ? escape '\\' or lower(title) like ? escape '\\')`).join(' and ');
    const args = words.flatMap((w) => [like(w), like(w)]);
    const bm = this.db.prepare(`select url, title, 1 b from bookmarks where ${cond} limit ?`)
      .all(...args, limit);
    const t = now();
    const hi = this.db.prepare(`select url, title, 0 b from history where ${cond}
      order by visits * 1.0 / (1 + (? - last) / 86400000.0) desc limit ?`)
      .all(...args, t, limit * 2);
    const seen = new Set();
    const out = [];
    // A match at the start of the host ranks first.
    const host = (u) => u.replace(/^https?:\/\/(www\.)?/i, '').toLowerCase();
    const starts = (r) => host(r.url).startsWith(words[0]) ? 0 : 1;
    for (const r of [...bm, ...hi].sort((a, b) => starts(a) - starts(b))) {
      if (seen.has(r.url))
        continue;
      seen.add(r.url);
      out.push({ url: r.url, title: r.title, bookmark: !!r.b });
      if (out.length >= limit)
        break;
    }
    return out;
  }

  // ---- per-site permissions: allow 1 / block 0; none = ask

  perm(origin, perm) {
    const r = this.st('select allow from perms where origin = ? and perm = ?').get(origin, perm);
    return r ? !!r.allow : null;
  }

  setPerm(origin, perm, allow) {
    if (allow === null)
      this.st('delete from perms where origin = ? and perm = ?').run(origin, perm);
    else
      this.st('insert or replace into perms (origin, perm, allow) values (?, ?, ?)').run(origin, perm, allow ? 1 : 0);
  }

  perms() {
    return this.st('select origin, perm, allow from perms order by origin, perm').all();
  }

  // ---- what a site is told Myoni is (the page menu; main/identity.js):
  // 'android' or 'linux'; none = as the setting says
  siteIdentity(site) {
    const r = this.st('select identity from sites where site = ?').get(site);
    return r ? r.identity : '';
  }

  setSiteIdentity(site, identity) {
    if (identity)
      this.st('insert or replace into sites (site, identity) values (?, ?)').run(site, identity);
    else
      this.st('delete from sites where site = ?').run(site);
  }

  siteIdentities() {
    return this.st('select site, identity from sites order by site').all();
  }

  // ---- a site's own page zoom, per cent (the page menu); 0 = as the setting
  siteZoom(site) {
    const r = this.st('select zoom from zooms where site = ?').get(site);
    return r && ZOOMS.includes(r.zoom) ? r.zoom : 0;
  }

  setSiteZoom(site, zoom) {
    if (zoom)
      this.st('insert or replace into zooms (site, zoom) values (?, ?)').run(site, zoom);
    else
      this.st('delete from zooms where site = ?').run(site);
  }

  // ---- downloads

  addDownload(d) {
    const r = this.st(`insert into downloads (url, path, mime, total, received, state, started, etag, modified, chain)
                       values (?, ?, ?, ?, 0, 'progressing', ?, ?, ?, ?)`)
      .run(d.url, d.path, d.mime || '', d.total || 0, now(), d.etag || '', d.modified || '', JSON.stringify(d.chain || []));
    return Number(r.lastInsertRowid);
  }

  updateDownload(id, f) {
    const keys = Object.keys(f).filter((k) => ['path', 'total', 'received', 'state', 'etag', 'modified', 'xfer'].includes(k));
    if (!keys.length)
      return;
    this.db.prepare(`update downloads set ${keys.map((k) => k + ' = ?').join(', ')} where id = ?`)
      .run(...keys.map((k) => f[k]), id);
  }

  download(id) {
    return this.st('select * from downloads where id = ?').get(id) || null;
  }

  downloads() {
    return this.st('select * from downloads order by started desc limit 100').all();
  }

  removeDownload(id) {
    this.st('delete from downloads where id = ?').run(id);
  }
}

module.exports = { Store, DEFAULTS, ZOOMS };
