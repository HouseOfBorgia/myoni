// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// adblock-worker.js -- the ad blocker's lists and filter engines, off the
// main thread (main/privacy.js), or on the PC at build time (tools/build.sh
// runs this with plain Node and a directory).
//
// One engine per list, so each can be turned on and off by itself
// (Settings, Filter lists). The lists turned on are merged into one engine
// (an exception in one list applies to the others' filters, as in a single
// engine); merging takes a moment, so it is done here once and kept.
//
//   build:  { task: 'build', dir, res, ids, texts }   these lists, as fetched
//   merge:  { task: 'merge', from: [files], out }
'use strict';

const fs = require('fs');
const path = require('path');
const { CosmeticFilter, FiltersEngine } = require('@ghostery/adblocker');

// Every list Myoni knows, each fetched from its own project (until 0.4.x
// from Ghostery's copies on GitHub, which were four months old in December
// 2026 and lacked uBlock's filters of 2025 and 2026). `url` is where it
// comes from and `home` its project's page: Settings shows both. Not here:
// the cookie-banner lists, which hid pop-ups without answering them, so some
// pages stayed locked; main/consent.js answers those.
const UBO = 'https://ublockorigin.github.io/uAssets/filters/';
const UBO_HOME = 'https://github.com/uBlockOrigin/uAssets';
const LISTS = [
  { id: 'easylist', kind: 'ads', name: 'EasyList', sub: 'Ads, in most of the world',
    url: 'https://easylist.to/easylist/easylist.txt', home: 'https://easylist.to/' },
  { id: 'ubo-filters', kind: 'ads', name: 'uBlock filters', sub: 'Ads that EasyList misses, YouTube\'s among them',
    url: UBO + 'filters.min.txt', home: UBO_HOME },
  { id: 'ubo-fixes', kind: 'ads', name: 'uBlock quick fixes', sub: 'Short-lived fixes for sites that change often',
    url: UBO + 'quick-fixes.min.txt', home: UBO_HOME },
  { id: 'ubo-unbreak', kind: 'ads', name: 'uBlock unbreak', sub: 'Exceptions for sites the other lists break; best left on',
    url: UBO + 'unbreak.min.txt', home: UBO_HOME },
  { id: 'peter-lowe', kind: 'ads', name: 'Peter Lowe\'s list', sub: 'Ad and tracking servers',
    url: 'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=1&mimetype=plaintext', home: 'https://pgl.yoyo.org/adservers/' },
  { id: 'easyprivacy', kind: 'privacy', name: 'EasyPrivacy', sub: 'Trackers and page counters',
    url: 'https://easylist.to/easylist/easyprivacy.txt', home: 'https://easylist.to/' },
  { id: 'ubo-privacy', kind: 'privacy', name: 'uBlock privacy', sub: 'Trackers that EasyPrivacy misses',
    url: UBO + 'privacy.min.txt', home: UBO_HOME },
  { id: 'ubo-badware', kind: 'privacy', name: 'uBlock badware risks', sub: 'Sites known for scams and malware',
    url: UBO + 'badware.min.txt', home: UBO_HOME },
  { id: 'ubo-abuse', kind: 'privacy', name: 'uBlock resource abuse', sub: 'Coin miners and the like',
    url: UBO + 'resource-abuse.txt', home: UBO_HOME },
  { id: 'ubo-annoyances', kind: 'annoyances', name: 'uBlock annoyances', sub: 'Newsletter pop-ups, chat boxes, social widgets',
    url: UBO + 'annoyances-others.txt', home: UBO_HOME },
  // Phones get sites' "open the app" sheets that desktop lists miss (Reddit's,
  // which blocks the feed after 30 s): the two lists Brave adds on mobile.
  { id: 'adguard-app', kind: 'annoyances', name: 'AdGuard mobile app banners', sub: '"Open in the app" banners',
    url: 'https://filters.adtidy.org/extension/ublock/filters/20.txt', home: 'https://github.com/AdguardTeam/AdGuardFilters' },
  { id: 'fanboy-notify', kind: 'annoyances', name: 'Fanboy\'s mobile notifications', sub: 'More app and notification prompts',
    url: 'https://secure.fanboy.co.nz/fanboy-mobile-notifications.txt', home: 'https://easylist.to/' },
];
const IDS = LISTS.map((l) => l.id);
// the scripts and stand-in files the filters name, in the form this version
// of Ghostery's engine reads: fetched at build time, shipped beside the lists
// Filters left out of the lists as fetched, each for what it broke (exact
// lines; the rest of the list stays):
const DROP = new Set([
  // Fanboy's Mobile Notifications: every touchmove listener on Reddit gone,
  // so its picture carousels didn't swipe (their arrows still worked).
  // AdGuard's Mobile App Banners keeps the one that matters: touchmove
  // listeners that call preventDefault() (the "open the app" sheet's scroll
  // lock), which the carousel's doesn't.
  'reddit.com##+js(prevent-addEventListener, touchmove)',
]);
// Myoni's own filters, added to a list (with its engine's scriptlets), each
// for what the lists leave broken:
const ADD = {
  'adguard-app': [
    // Reddit's blocking "use the app" sheet (configured-xpromo-modal, after
    // some 30 s of feed): the lists hide it, but while it is open Reddit
    // marks its container data-blocks-background-playback and holds every
    // feed video (taps on play did nothing). The mark goes as soon as it
    // comes (seen on the phone through DevTools, 2026-12-15).
    'reddit.com##+js(remove-attr, data-blocks-background-playback, [data-blocks-background-playback], stay)',
  ],
};
// What uBlock's "!#if" lines ask about: Chromium on a phone, no filtering of
// a page's HTML before it is parsed. Anything not here is false (the other
// browsers, uBlock Origin Lite, AdGuard's apps).
const TRUE = new Set(['ext_ublock', 'env_chromium', 'env_mobile', 'cap_user_stylesheet', 'true']);
// "a", "!a", "a && !b", "(a || b)": true, false, or null (not understood)
function condition(text) {
  const toks = String(text).match(/&&|\|\||[!()]|\w+|\S/g) || [];
  let i = 0;
  const atom = () => {
    const x = toks[i++];
    if (x === '!')
      return !atom();
    if (x === '(') {
      const v = or();
      if (toks[i++] !== ')')
        throw new Error('bracket');
      return v;
    }
    if (!/^\w+$/.test(x || ''))
      throw new Error('name');
    return TRUE.has(x);
  };
  const and = () => { let v = atom(); while (toks[i] === '&&') { i++; const w = atom(); v = v && w; } return v; };
  const or = () => { let v = and(); while (toks[i] === '||') { i++; const w = and(); v = v || w; } return v; };
  try {
    const v = or();
    return i === toks.length ? v : null;
  } catch (e) {
    return null;
  }
}

// uBlock's resources mark the scriptlets that can do most in a page (set
// cookies, write HTML, change what the page sends) as needing trust: uBlock
// Origin runs them for its own lists only. Ghostery's engine keeps the mark
// and doesn't look at it, so other lists' filters that name one are left out.
const TRUSTED = new Set(LISTS.filter((l) => l.id.startsWith('ubo-')).map((l) => l.id));
const bare = (name) => name.replace(/^['"`]|['"`]$/g, '').replace(/\.js$/, '');
function needsTrust(resources) {
  const names = new Set();
  for (const s of JSON.parse(resources).scriptlets || [])
    if (s.requiresTrust)
      for (const n of [s.name, ...(s.aliases || [])])
        names.add(bare(n));
  return names;
}
function usesAny(line, names) {
  if (!line.includes('+js('))
    return false;
  const f = CosmeticFilter.parse(line);
  const s = f && f.isScriptInject() && !f.isUnhide() ? f.parseScript() : null;
  return !!s && names.has(bare(s.name));
}

// A list's lines as they apply here: "!#if" blocks decided, DROP and ADD done.
// (trusted: the names of the scriptlets that need trust, needsTrust below)
// A rule that styles a page's elements rather than hides them (:style()) can
// load a picture, and so tell a server that the user is there, or what the
// page holds (audit, 2026-12-26). Only uBlock Origin's own lists may; an
// escape could spell url( in any way.
const REACHES = /:style\(.*(url|image|image-set|src|cross-fade)\s*\(|:style\(.*\\/i;

function prepare(id, text, trusted = new Set()) {
  const out = [];
  const ifs = [];   // { on: this branch applies, up: the blocks around it do }
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const top = ifs[ifs.length - 1];
    const live = !top || (top.on && top.up);
    if (l.startsWith('!#if')) {
      const v = condition(l.slice(4));
      ifs.push({ on: v === true, up: live, known: v !== null });
    } else if (l === '!#else') {
      if (top)
        top.on = top.known && !top.on;
    } else if (l === '!#endif') {
      ifs.pop();
    } else if (live && !DROP.has(l) && !(trusted.size && !TRUSTED.has(id) && usesAny(l, trusted)) &&
               !(!TRUSTED.has(id) && REACHES.test(l))) {
      out.push(l);
    }
  }
  return out.concat(ADD[id] || []).join('\n');
}

// A Wi-Fi sign-in page or a site's "not found" isn't a list.
function looksLikeList(text) {
  const head = text.slice(0, 2000);
  return /^\uFEFF?\s*(!|\[)/.test(head) && !/<(!doctype|html|head|body)\b/i.test(head);
}

const TIMEOUT_MS = 60000;
const MAX_BYTES = 20 * 1024 * 1024;
// (fetch: Node's at build time; in Myoni Chromium's, main/privacy.js)
async function get(url, fetchWith = fetch) {
  for (let left = 2; ; left--) {
    try {
      const r = await fetchWith(url, { signal: AbortSignal.timeout(TIMEOUT_MS), credentials: 'omit' });
      if (!r.ok)
        throw new Error(`answered ${r.status}`);
      const parts = [];
      let n = 0;
      for await (const c of r.body) {
        if ((n += c.length) > MAX_BYTES)
          throw new Error('too big');
        parts.push(c);
      }
      return Buffer.concat(parts).toString('utf8');
    } catch (e) {
      if (!left)
        throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
// names this choice of lists in the cached engines' directory
const LIST_SET = 8;

const listFile = (dir, id) => path.join(dir, `list-${id}.bin`);
// (the ids' places in LISTS, as bits: short, and in no order)
const comboFile = (dir, ids) =>
  path.join(dir, `lists-${ids.reduce((n, id) => n + 2 ** IDS.indexOf(id), 0).toString(16)}.bin`);

function write(out, buf) {
  fs.writeFileSync(out + '.tmp', buf);
  fs.renameSync(out + '.tmp', out);
}

// Each list by itself: one that can't be fetched keeps its old engine.
// (texts: the lists already fetched, id -> text)
async function build(dir, resFile, ids = IDS, texts = null) {
  const t0 = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  const res = fs.readFileSync(resFile, 'utf8');
  const trusted = needsTrust(res);
  const r = { ok: true, ms: 0, filters: 0, bytes: 0, done: [], failed: [] };
  for (const l of LISTS.filter((x) => ids.includes(x.id))) {
    try {
      if (texts && typeof texts[l.id] !== 'string')
        throw new Error('not fetched');
      const text = texts ? texts[l.id] : await get(l.url);
      if (!looksLikeList(text))
        throw new Error('not a filter list');
      const e = FiltersEngine.parse(prepare(l.id, text, trusted), { loadCosmeticFilters: true, loadNetworkFilters: true });
      const f = e.getFilters();
      const n = f.networkFilters.length + f.cosmeticFilters.length;
      if (n < 5)
        throw new Error(`only ${n} filters`);
      e.updateResources(res, String(res.length));
      const buf = e.serialize();
      write(listFile(dir, l.id), buf);
      r.filters += n;
      r.bytes += buf.length;
      r.done.push(l.id);
    } catch (e) {
      r.failed.push(`${l.id} (${(e && e.message) || e})`);
    }
  }
  r.ms = Date.now() - t0;
  return r;
}

function merge(from, out) {
  const t0 = Date.now();
  const es = from.map((f) => FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(f))));
  const buf = FiltersEngine.merge(es).serialize();
  write(out, buf);
  // the other choices' (each some 7 MB) aren't needed any more
  const dir = path.dirname(out);
  for (const f of fs.readdirSync(dir))
    if (/^lists-[0-9a-f]+\.bin$/.test(f) && f !== path.basename(out))
      fs.rmSync(path.join(dir, f), { force: true });
  return { ok: true, ms: Date.now() - t0, bytes: buf.length };
}

// At build time: the resources too, and every list must be there.
async function ship(dir) {
  fs.mkdirSync(dir, { recursive: true });
  // (they run inside pages: only the file tools/deps.json pins)
  const pin = require('../../tools/deps.json')['adblock-resources'];
  const res = await get(pin.url.replace('{commit}', pin.commit));
  const sha = require('crypto').createHash('sha256').update(res).digest('hex');
  if (sha !== pin.sha256)
    throw new Error(`resources.json: sha256 ${sha}, tools/deps.json says ${pin.sha256}`);
  write(path.join(dir, 'resources.json'), res);
  const r = await build(dir, path.join(dir, 'resources.json'));
  if (r.failed.length)
    throw new Error(`lists not fetched: ${r.failed.join(', ')}`);
  return r;
}

let wt = null;
try {
  wt = require('worker_threads');
} catch (e) { /* plain script */ }

module.exports = { LIST_SET, LISTS, IDS, DROP, ADD, listFile, comboFile, condition, prepare, needsTrust, looksLikeList, get };

if (wt && !wt.isMainThread) {
  const d = wt.workerData || {};
  Promise.resolve().then(() => (d.task === 'merge' ? merge(d.from, d.out) : build(d.dir, d.res, d.ids, d.texts)))
    .then((r) => wt.parentPort.postMessage(r),
      (e) => wt.parentPort.postMessage({ ok: false, error: String((e && e.message) || e) }));
} else if (require.main === module) {
  ship(process.argv[2]).then((r) => console.log(JSON.stringify(r)),
    (e) => { console.error(e); process.exit(1); });
}
