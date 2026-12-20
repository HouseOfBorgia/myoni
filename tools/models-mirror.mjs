#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// models-mirror.mjs -- Myoni's copy of Mozilla's translation models (MPL-2.0),
// for main/translate.js.
//
// Mozilla's model server (Remote Settings, the files Firefox downloads)
// answers browsers that say "Chrome/" with HTTP 406, Myoni included, so
// Myoni gets the models from a release of its own. Mozilla published the
// models under MPL-2.0 in github.com/mozilla/firefox-translations-models
// (archived 2025-12; the model files themselves are gone from its Git LFS,
// only metadata.json and pointers are left). This tool, run once on a PC
// under its own name:
//   - reads that repository's metadata.json for each pair (the model's SHA-256),
//   - finds the model server's record with that very model (so each file
//     copied is one Mozilla published under MPL-2.0) and the lexicon and
//     vocabularies of the same release,
//   - downloads them, checks each against the server's SHA-256, gzips it;
// and writes
//   <out>/assets/<from>-<to>-<arch>-<file>.gz   to upload to Myoni's model release
//   <out>/models.json                            app/main/models.json: what Myoni
//                                                downloads, the SHA-256 it expects
// Of each pair the "tiny" model (fast on the phone: Finnish to English 182
// words a second a thread); with no tiny one, "base-memory", then "base".
//
//   node tools/models-mirror.mjs <out> <release download URL ending in />
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const REPO = 'mozilla/firefox-translations-models';
const RECORDS = 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records';
const CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';
const ARCHS = ['tiny', 'base-memory', 'base'];
const UA = 'myoni-models-mirror (+https://github.com/HouseOfBorgia/myoni)';

const [out, release] = process.argv.slice(2);
if (!out || !release || !release.endsWith('/')) {
  console.error('usage: models-mirror.mjs <out> <release download URL ending in />');
  process.exit(2);
}
mkdirSync(join(out, 'assets'), { recursive: true });

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
async function get(url, kind = 'buffer') {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA } });
      if (!r.ok)
        throw new Error(`HTTP ${r.status}`);
      return kind === 'json' ? await r.json() : Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i >= 3)
        throw new Error(`${url}: ${e.message}`);
      await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
    }
  }
}
async function pool(items, n, fn) {
  const q = items.slice();
  const res = [];
  await Promise.all(Array.from({ length: n }, async () => {
    while (q.length) {
      const x = q.shift();
      res.push(await fn(x));
    }
  }));
  return res;
}

// Mozilla's published models: "arch/pair" -> the model's SHA-256
const commit = (await get(`https://api.github.com/repos/${REPO}/commits/main`, 'json')).sha;
const tree = (await get(`https://api.github.com/repos/${REPO}/git/trees/${commit}?recursive=1`, 'json')).tree;
const metas = tree.filter((e) => /^models\/[^/]+\/[^/]+\/metadata\.json$/.test(e.path)).map((e) => e.path.split('/').slice(1, 3));
const published = new Map();
await pool(metas, 8, async ([arch, pair]) => {
  const m = await get(`https://raw.githubusercontent.com/${REPO}/${commit}/models/${arch}/${pair}/metadata.json`, 'json');
  if (m && m.hash)
    published.set(m.hash, { arch, pair });
});
console.log(`${REPO} at ${commit}: ${published.size} models`);

// the model server's records with those models
const recs = (await get(RECORDS, 'json')).data;
const chosen = new Map();   // "from>to" -> { arch, recs: [record] }
for (const r of recs) {
  if (r.fileType !== 'model' || !published.has(r.attachment.hash))
    continue;
  const { arch } = published.get(r.attachment.hash);
  const key = `${r.fromLang}>${r.toLang}`;
  const have = chosen.get(key);
  if (have && ARCHS.indexOf(have.arch) <= ARCHS.indexOf(arch))
    continue;
  // the files of the same release: same pair, version and filter
  const same = recs.filter((x) => x.fromLang === r.fromLang && x.toLang === r.toLang && x.version === r.version &&
                                  (x.filter_expression || '') === (r.filter_expression || ''));
  chosen.set(key, { arch, version: r.version, recs: same });
}
const missing = [...published.values()].filter(({ arch, pair }) => ![...chosen.values()].some((c) => c.arch === arch &&
  c.recs.some((x) => x.fileType === 'model' && published.get(x.attachment.hash).pair === pair)));
console.log(`${chosen.size} pairs on the model server; published but not there: ${missing.map((x) => x.arch + '/' + x.pair).join(' ') || 'none'}`);

const manifest = {
  _: 'Translation models Myoni downloads (main/translate.js): Mozilla\'s, published under MPL-2.0 in ' +
     `github.com/${REPO}, copied by tools/models-mirror.mjs. Each file gzipped on the release; size and sha256 of the file unpacked.`,
  source: `https://github.com/${REPO}/tree/${commit}/models`,
  license: 'MPL-2.0',
  release,
  pairs: {},
};
let bytes = 0;
await pool([...chosen.entries()], 4, async ([key, c]) => {
  const [from, to] = key.split('>');
  const entry = { arch: c.arch, version: c.version, files: {} };
  for (const r of c.recs) {
    const a = r.attachment;
    const name = a.filename;
    const asset = `${from}-${to}-${c.arch}-${name}.gz`;
    const dest = join(out, 'assets', asset);
    let gz = existsSync(dest) ? readFileSync(dest) : null;
    if (!gz || sha256(gunzipSync(gz)) !== a.hash) {
      const data = await get(CDN + String(a.location).replace(/^\/+/, ''));
      if (data.length !== a.size || sha256(data) !== a.hash)
        throw new Error(`${key} ${name}: not the file the server names`);
      gz = gzipSync(data, { level: 9 });
      writeFileSync(dest, gz);
    }
    entry.files[r.fileType] = { asset, name, gzSize: gz.length, gzSha256: sha256(gz), size: a.size, sha256: a.hash };
    bytes += gz.length;
  }
  const f = entry.files;
  if (!f.model || !f.lex || !(f.vocab || (f.srcvocab && f.trgvocab)))
    throw new Error(`${key}: files missing (${Object.keys(f).join(' ')})`);
  manifest.pairs[key] = entry;
  console.log(`${key} ${c.arch} ${c.version}: ${Object.keys(f).join(' ')}`);
});
manifest.pairs = Object.fromEntries(Object.entries(manifest.pairs).sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(join(out, 'models.json'), JSON.stringify(manifest, null, 1) + '\n');
console.log(`${Object.keys(manifest.pairs).length} pairs, ${(bytes / 1048576).toFixed(0)} MB gzipped -> ${join(out, 'models.json')}`);
