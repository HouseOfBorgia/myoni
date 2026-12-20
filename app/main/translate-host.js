// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// translate-host.js -- the translation engine's helper process (Electron's
// utilityProcess, started by main/translate.js): Bergamot (vendor/bergamot,
// WebAssembly) in worker threads, at a lower CPU priority than the browser,
// so scrolling and the page's own work come first. Out of the browser
// process: the engine takes some 250-290 MB a thread while it works, and all
// of it goes when main/translate.js ends this process after a quiet minute.
//
// Messages from main/translate.js:
//   { op: 'translate', id, from, to, texts: [html], models: [{ from, to, files }] }
//     -> { id, out: [html] } or { id, error }
// models: the model files (absolute paths) of each step, one or two (through
// English); texts: Bergamot's HTML (the page's markup, preload/page.js).
//
// A thread keeps every model it has loaded, and its memory runs out at some
// (nine models on the PC: "Failed to allocate memory", the thread dead): past
// MAX_MODELS the threads are ended (once the work in hand is done) and new
// ones load what is asked. An engine that aborts takes this process with it;
// main/translate.js starts another for the next request.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const WORKERS = Math.max(1, Math.min(4, Number(process.env.MYONI_TR_WORKERS) || 2));
const MAX_MODELS = 3;

try {
  os.setPriority(10);   // this thread: the worker threads started from it inherit it
} catch (e) { /* not allowed: as it is */ }

const registry = [];    // [{ from, to, files: { part: { name: path } } }], read by the backing
let engine = null;      // Promise<BatchTranslator>
const loaded = new Set();   // "fi>en": the models the engine's threads have (or will have)
let active = 0;         // requests at work
let waiters = [];       // for active to reach 0

function start() {
  engine = import(pathToFileURL(path.join(__dirname, '..', 'vendor', 'bergamot', 'translator.mjs')).href)
    .then(({ TranslatorBacking, BatchTranslator }) => {
      class Local extends TranslatorBacking {
        async loadModelRegistery() { return registry; }   // the same array: later models show up
        async fetch(name) {
          const b = await fs.promises.readFile(name);
          return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        }
      }
      return new BatchTranslator({ workers: WORKERS, batchSize: 4,
        onerror: (e) => fatal(e && e.message ? e.message : String(e)) },
      new Local({ downloadTimeout: 0 }));
    });
  return engine;
}

function fatal(why) {
  process.parentPort.postMessage({ log: `engine failed, ending (${String(why).slice(0, 200)})` });
  setTimeout(() => process.exit(1), 50);
}

// Room for these models (new threads if need be); counts the request in.
async function claim(keys) {
  for (;;) {
    const fresh = keys.filter((k) => !loaded.has(k));
    if (!fresh.length || !engine || loaded.size + fresh.length <= MAX_MODELS)
      break;
    if (active) {
      await new Promise((r) => waiters.push(r));
      continue;
    }
    const old = engine;
    engine = null;
    loaded.clear();
    old.then((tr) => tr.delete(), () => {});
    break;
  }
  for (const k of keys)
    loaded.add(k);
  active++;
}

function release() {
  active--;
  if (!active)
    waiters.splice(0).forEach((r) => r());
}

process.parentPort.on('message', async (e) => {
  const m = e.data;
  if (!m || m.op !== 'translate')
    return;
  for (const md of m.models) {
    if (!registry.some((x) => x.from === md.from && x.to === md.to))
      registry.push({ from: md.from, to: md.to, files: md.files });
  }
  await claim(m.models.map((x) => `${x.from}>${x.to}`));
  try {
    const tr = await (engine || start());
    const t0 = Date.now();
    const out = await Promise.all(m.texts.map((text) =>
      tr.translate({ from: m.from, to: m.to, text: String(text), html: true }).then((r) => r.target.text)));
    process.parentPort.postMessage({ id: m.id, out, ms: Date.now() - t0 });
  } catch (err) {
    const msg = String(err && err.message || err);
    process.parentPort.postMessage({ id: m.id, error: msg });
    if (/Abort|allocate memory|loadTranslationModel/i.test(msg))   // a thread gone
      fatal(msg);
  } finally {
    release();
  }
});
