// adblock-worker.js -- builds the ad blocker's filter engine from the current
// lists, off the main thread (main/privacy.js), or on the PC at build time
// (tools/adblock-engine.mjs runs this with plain Node and an "out" argument).
// Writes the serialized engine to `out` and reports the filter count.
'use strict';

const fs = require('fs');
const { FiltersEngine, fullLists } = require('@ghostery/adblocker');

// The "full" preset less its two cookie-banner lists: those hid pop-ups
// without answering them, which left some pages locked (no scrolling, a
// consent wall), and autoconsent (main/consent.js) can't answer a pop-up it
// can't see. LIST_SET names this choice in the cached engine's file name.
const LISTS = fullLists.filter((u) => !/\/(easylist-cookie|annoyances-cookies)\.txt$/.test(u));
const LIST_SET = 2;

async function build(out) {
  const t0 = Date.now();
  const engine = await FiltersEngine.fromLists(fetch, LISTS, { loadCosmeticFilters: true, loadNetworkFilters: true });
  const buf = engine.serialize();
  fs.writeFileSync(out + '.tmp', buf);
  fs.renameSync(out + '.tmp', out);
  const filters = engine.getFilters();
  return { ok: true, ms: Date.now() - t0, filters: filters.networkFilters.length + filters.cosmeticFilters.length, bytes: buf.length };
}

let wt = null;
try {
  wt = require('worker_threads');
} catch (e) { /* plain script */ }

module.exports = { LIST_SET, LISTS };

if (wt && !wt.isMainThread) {
  build(wt.workerData.out).then((r) => wt.parentPort.postMessage(r),
    (e) => wt.parentPort.postMessage({ ok: false, error: String(e && e.message || e) }));
} else if (require.main === module) {
  build(process.argv[2]).then((r) => console.log(JSON.stringify(r)),
    (e) => { console.error(e); process.exit(1); });
}
