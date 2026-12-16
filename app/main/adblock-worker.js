// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// adblock-worker.js -- the ad blocker's filter engines, off the main thread
// (main/privacy.js), or on the PC at build time (tools/build.sh runs this
// with plain Node and a directory).
//
// One engine per kind of list, as Ghostery's own settings have them: ads
// (with the lists of fixes and unbreaks), trackers, annoyances. The kinds
// turned on are merged into one engine (an exception in one list applies to
// the others' filters, as in a single engine); merging takes a moment (some
// 150 ms on the PC), so it is done here once and the result kept.
//
//   build:  { task: 'build', dir }            every kind from today's lists
//   merge:  { task: 'merge', from: [files], out }
'use strict';

const fs = require('fs');
const path = require('path');
const { FiltersEngine, fullLists } = require('@ghostery/adblocker');

// Ghostery's "full" preset by kind, less its two cookie-banner lists: those
// hid pop-ups without answering them, which left some pages locked (no
// scrolling, a consent wall), and autoconsent (main/consent.js) can't answer
// a pop-up it can't see.
const file = (u) => u.split('/').pop();
const COOKIE = /^(easylist-cookie|annoyances-cookies)\.txt$/;
const TRACKERS = /^(easyprivacy|privacy)\.txt$/;
const ANNOYANCES = /^annoyances-others\.txt$/;
const KINDS = ['ads', 'trackers', 'annoyances'];
// Phones get sites' "open the app" sheets that desktop lists miss (Reddit's,
// which blocks the feed after 30 s): the two lists Brave adds on mobile.
const MOBILE_BANNERS = [
  'https://filters.adtidy.org/extension/ublock/filters/20.txt', // AdGuard Mobile App Banners (GPL-3.0)
  'https://secure.fanboy.co.nz/fanboy-mobile-notifications.txt', // Fanboy's Mobile Notifications (CC BY 3.0)
];
const LISTS = {
  ads: fullLists.filter((u) => !COOKIE.test(file(u)) && !TRACKERS.test(file(u)) && !ANNOYANCES.test(file(u))),
  trackers: fullLists.filter((u) => TRACKERS.test(file(u))),
  annoyances: fullLists.filter((u) => ANNOYANCES.test(file(u))).concat(MOBILE_BANNERS),
};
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
  [MOBILE_BANNERS[0]]: [
    // Reddit's blocking "use the app" sheet (configured-xpromo-modal, after
    // some 30 s of feed): the lists hide it, but while it is open Reddit
    // marks its container data-blocks-background-playback and holds every
    // feed video (taps on play did nothing). The mark goes as soon as it
    // comes (seen on the phone through DevTools, 2026-12-15).
    'reddit.com##+js(remove-attr, data-blocks-background-playback, [data-blocks-background-playback], stay)',
  ],
};
async function fetchLists(url, ...rest) {
  const r = await fetch(url, ...rest);
  if (!r.ok)
    return r;
  const text = (await r.text()).split('\n').filter((l) => !DROP.has(l.trim())).concat(ADD[url] || []).join('\n');
  return new Response(text, { status: r.status, headers: r.headers });
}
// names this choice of lists in the cached engines' directory
const LIST_SET = 6;

const kindFile = (dir, k) => path.join(dir, `adblock-${k}.bin`);
const comboFile = (dir, kinds) => path.join(dir, `adblock-${kinds.join('+')}.bin`);

function write(out, buf) {
  fs.writeFileSync(out + '.tmp', buf);
  fs.renameSync(out + '.tmp', out);
}

async function build(dir) {
  const t0 = Date.now();
  fs.mkdirSync(dir, { recursive: true });
  // all lists first, then the files: a failed fetch leaves the old ones whole
  const bufs = {};
  let filters = 0;
  for (const k of KINDS) {
    const e = await FiltersEngine.fromLists(fetchLists, LISTS[k], { loadCosmeticFilters: true, loadNetworkFilters: true });
    const f = e.getFilters();
    filters += f.networkFilters.length + f.cosmeticFilters.length;
    bufs[k] = e.serialize();
  }
  for (const k of KINDS)
    write(kindFile(dir, k), bufs[k]);
  return { ok: true, ms: Date.now() - t0, filters, bytes: KINDS.reduce((n, k) => n + bufs[k].length, 0) };
}

function merge(from, out) {
  const t0 = Date.now();
  const es = from.map((f) => FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(f))));
  const buf = FiltersEngine.merge(es).serialize();
  write(out, buf);
  return { ok: true, ms: Date.now() - t0, bytes: buf.length };
}

let wt = null;
try {
  wt = require('worker_threads');
} catch (e) { /* plain script */ }

module.exports = { LIST_SET, KINDS, LISTS, DROP, ADD, kindFile, comboFile };

if (wt && !wt.isMainThread) {
  const d = wt.workerData || {};
  Promise.resolve().then(() => (d.task === 'merge' ? merge(d.from, d.out) : build(d.dir)))
    .then((r) => wt.parentPort.postMessage(r),
      (e) => wt.parentPort.postMessage({ ok: false, error: String((e && e.message) || e) }));
} else if (require.main === module) {
  build(process.argv[2]).then((r) => console.log(JSON.stringify(r)),
    (e) => { console.error(e); process.exit(1); });
}
