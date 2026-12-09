// adblock-worker.js -- builds the ad blocker's filter engine from the current
// lists, off the main thread (main/privacy.js), or on the PC at build time
// (tools/adblock-engine.mjs runs this with plain Node and an "out" argument).
// Writes the serialized engine to `out` and reports the filter count.
'use strict';

const fs = require('fs');
const { FiltersEngine, fullLists } = require('@ghostery/adblocker');

async function build(out) {
  const t0 = Date.now();
  const engine = await FiltersEngine.fromLists(fetch, fullLists, { loadCosmeticFilters: true, loadNetworkFilters: true });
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

if (wt && !wt.isMainThread) {
  build(wt.workerData.out).then((r) => wt.parentPort.postMessage(r),
    (e) => wt.parentPort.postMessage({ ok: false, error: String(e && e.message || e) }));
} else if (require.main === module) {
  build(process.argv[2]).then((r) => console.log(JSON.stringify(r)),
    (e) => { console.error(e); process.exit(1); });
}
