// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// translate.js -- page translation on the phone, as Firefox does it: Mozilla's
// Bergamot engine (vendor/bergamot, WebAssembly) and Mozilla's language
// models, nothing sent anywhere. The page side (shared/trdom.js in the page
// preload) sends its text a few paragraphs at a time, what is on the screen
// first; this module gets the models and runs the engine.
//
// Models: Mozilla's (MPL-2.0), from Myoni's own copy: Mozilla's model server
// answers browsers that say "Chrome/" with HTTP 406, so the models are taken
// from Mozilla's public repository by tools/models-mirror.mjs, gzipped onto a
// release of Myoni's, and listed with their SHA-256 in models.json here. Each
// is downloaded the first time it is needed, unpacked, checked and kept in
// <userData>/translations. Of each pair the "tiny" model: on the Jolla Phone
// it translates Finnish to English at 182 words a second a thread, 2.4 times
// as fast as Firefox's newer 2.0 (PLAN.md). Between two languages neither of
// which is English: through English, two models (the engine does both steps).
//
// The engine: main/translate-host.js in a helper process (utilityProcess),
// started on the first request and ended after a quiet minute (it takes some
// 250-290 MB a thread while it is up).
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { session, utilityProcess } = require('electron');
const { log } = require('./util');

const IDLE_MS = 60000;
const RUN_TIMEOUT = 120000;   // a few paragraphs; the first one loads a model too
const MAX_TEXTS = 64;
const MAX_TEXT = 20000;
const HOST = path.join(__dirname, 'translate-host.js');

let MANIFEST = { pairs: {}, release: '' };
try {
  MANIFEST = require('./models.json');
} catch (e) {
  log(`translate: no list of models (${e.message})`);
}
// tools/m1test.mjs: the models from its own server
const RELEASE = process.env.MYONI_TR_RELEASE || MANIFEST.release;

// A page's lang attribute as a model language: "fi-FI" -> "fi", Chinese by
// script, Norwegian as Bokmål, old codes as new.
function normLang(lang) {
  const s = String(lang || '').trim().replace(/_/g, '-').toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(s))
    return '';
  const [base, ...rest] = s.split('-');
  if (base === 'zh')
    return rest.some((x) => x === 'hant' || x === 'tw' || x === 'hk' || x === 'mo') ? 'zh-Hant' : 'zh-Hans';
  return { no: 'nb', iw: 'he', in: 'id', fil: 'tl', ji: 'yi' }[base] || base;
}

const names = (() => {
  try {
    const d = new Intl.DisplayNames(['en'], { type: 'language' });
    return (code) => d.of(code) || code;
  } catch (e) {
    return (code) => code;
  }
})();
function langName(code) {
  return names(code);
}

const pairOf = (from, to) => MANIFEST.pairs[`${from}>${to}`] || null;

class Engine {
  constructor() {
    this.proc = null;
    this.pending = new Map();   // id -> { resolve, reject, timer }
    this.seq = 0;
    this.idleTimer = null;
  }

  start() {
    const p = utilityProcess.fork(HOST, [], { serviceName: 'Myoni translations', stdio: 'pipe' });
    this.proc = p;
    const relay = (s) => s && s.on('data', (d) => log(`translate host: ${String(d).trim().slice(0, 300)}`));
    relay(p.stdout);
    relay(p.stderr);
    p.on('message', (m) => {
      if (!m || typeof m !== 'object')
        return;
      if (m.log) {
        log(`translate: ${String(m.log).slice(0, 300)}`);
        return;
      }
      const q = this.pending.get(m.id);
      if (!q)
        return;
      this.pending.delete(m.id);
      clearTimeout(q.timer);
      if (m.error)
        q.reject(new Error(m.error));
      else
        q.resolve(m);
      this.idle();
    });
    p.on('exit', (code) => {
      if (this.proc === p)
        this.proc = null;
      log(`translate: engine ended (${code})`);
      for (const [id, q] of this.pending) {
        clearTimeout(q.timer);
        q.reject(new Error('the translation engine stopped'));
        this.pending.delete(id);
      }
    });
    log('translate: engine started');
  }

  run(msg) {
    clearTimeout(this.idleTimer);
    if (!this.proc)
      this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // stuck (a worker gone): a new engine for the next request
        this.pending.delete(id);
        reject(new Error('the translation took too long'));
        this.stop();
      }, RUN_TIMEOUT);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.postMessage(Object.assign({ id }, msg));
    });
  }

  idle() {
    clearTimeout(this.idleTimer);
    if (!this.pending.size)
      this.idleTimer = setTimeout(() => this.stop(), IDLE_MS);
  }

  stop() {
    clearTimeout(this.idleTimer);
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch (e) { /* gone */ }
    }
  }
}

class Translations {
  // dir: where the models are kept
  constructor(dir) {
    this.dir = dir;
    this.ready = new Map();    // "fi>en" -> Promise<[model]>
    this.engine = new Engine();
    this.gen = 0;              // one more at each Delete
    this.aborts = new Set();   // downloads in flight
  }

  fetch(url, signal) {
    // a session of its own: no cookies, nothing of the user's browsing
    return session.fromPartition('myoni-translations').fetch(url, { cache: 'no-store', signal });
  }

  // Languages there are models to (from English): [{ code, name }], by name
  languages() {
    const s = new Set(['en']);
    for (const k of Object.keys(MANIFEST.pairs)) {
      const [f, t] = k.split('>');
      if (f === 'en')
        s.add(t);
    }
    return [...s].map((code) => ({ code, name: langName(code) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  // From one language to another: are there models (both steps)?
  canTranslate(from, to) {
    return !!(from && to && from !== to && this.steps(from, to));
  }

  steps(from, to) {
    if (pairOf(from, to))
      return [[from, to]];
    if (from === 'en' || to === 'en' || !pairOf(from, 'en') || !pairOf('en', to))
      return null;
    return [[from, 'en'], ['en', to]];
  }

  // Models on the phone for from -> to, downloaded if need be. progress({ got,
  // total }) while downloading. Resolves with the engine's model list.
  prepare(from, to, progress) {
    const key = `${from}>${to}`;
    if (!this.ready.has(key)) {
      const p = this.download(from, to, progress);
      this.ready.set(key, p);
      // failed: tried again next time (unless a newer one took its place)
      p.catch(() => { if (this.ready.get(key) === p) this.ready.delete(key); });
    }
    return this.ready.get(key);
  }

  async download(from, to, progress) {
    const steps = this.steps(from, to);
    if (!steps)
      throw new Error(`no language model from ${langName(from)} to ${langName(to)}`);
    const jobs = [];
    const models = steps.map(([f, t]) => {
      const p = pairOf(f, t);
      const dir = path.join(this.dir, 'models', `${f}-${t}-${p.arch}-${p.files.model.sha256.slice(0, 8)}`);
      const out = { from: f, to: t, files: {} };
      for (const [part, file] of Object.entries(p.files)) {
        const dest = path.join(dir, path.basename(file.name));
        out.files[part] = { name: dest };
        let have = -1;
        try {
          have = fs.statSync(dest).size;
        } catch (e) { /* not yet */ }
        if (have !== file.size)
          jobs.push({ file, dest });
      }
      return out;
    });
    if (jobs.length) {
      const gen = this.gen;
      const total = jobs.reduce((n, j) => n + j.file.gzSize, 0);
      let got = 0;
      log(`translate: downloading ${from}->${to} (${jobs.length} files, ${(total / 1048576).toFixed(1)} MB)`);
      for (const j of jobs) {
        await this.fetchFile(j.file, j.dest, (n) => {
          got += n;
          if (progress)
            progress({ got, total });
        }, gen);
      }
      log(`translate: ${from}->${to} downloaded`);
    }
    return models;
  }

  // One model file: gunzipped to a new <dest>.<random>.part (two downloads
  // of one never write to the same file), its size and SHA-256 checked,
  // then in place.
  // Deleted meanwhile (gen no longer this.gen): stopped, nothing written.
  async fetchFile(file, dest, more, gen = this.gen) {
    const gone = () => gen !== this.gen;
    if (gone())
      throw new Error('the language models were deleted');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const ac = new AbortController();
    this.aborts.add(ac);
    const part = `${dest}.${crypto.randomBytes(6).toString('hex')}.part`;
    // (what a run that was killed left behind)
    try {
      for (const f of fs.readdirSync(path.dirname(dest)))
        if (f.endsWith('.part') && Date.now() - fs.statSync(path.join(path.dirname(dest), f)).mtimeMs > 3600e3)
          fs.rmSync(path.join(path.dirname(dest), f), { force: true });
    } catch (e) { /* gone meanwhile */ }
    const h = crypto.createHash('sha256');
    let n = 0, zn = 0;
    // the download past its pinned (gzipped) size and a little: stopped
    const zmax = Number.isFinite(file.gzSize) ? file.gzSize + 65536 : Infinity;
    try {
      const r = await this.fetch(RELEASE + file.asset, ac.signal);
      if (!r.ok || !r.body)
        throw new Error(`HTTP ${r.status}`);
      await pipeline(
        Readable.fromWeb(r.body),
        new Transform({ transform(c, enc, cb) {
          zn += c.length;
          if (zn > zmax)
            return cb(new Error('larger than its pinned size'));
          more(c.length);
          cb(null, c);
        } }),
        zlib.createGunzip(),
        // past the pinned size: stopped there (a gzip bomb from the host
        // fills no disk)
        new Transform({ transform(c, enc, cb) {
          n += c.length;
          if (n > file.size)
            return cb(new Error('larger than its pinned size'));
          h.update(c);
          cb(null, c);
        } }),
        fs.createWriteStream(part, { flags: 'wx' }), { signal: ac.signal });
    } catch (e) {
      fs.rmSync(part, { force: true });
      throw new Error(gone() ? 'the language models were deleted' : `a language model could not be downloaded (${e.message})`);
    } finally {
      this.aborts.delete(ac);
    }
    if (gone()) {
      fs.rmSync(part, { force: true });
      throw new Error('the language models were deleted');
    }
    if (n !== file.size || h.digest('hex') !== file.sha256) {
      fs.rmSync(part, { force: true });
      throw new Error('a downloaded language model was damaged');
    }
    fs.renameSync(part, dest);
  }

  // texts: Bergamot HTML (shared/trdom.js) -> translated, in order
  async translate(from, to, texts) {
    if (!Array.isArray(texts) || !texts.length || texts.length > MAX_TEXTS)
      return [];
    const t = texts.map((x) => String(x).slice(0, MAX_TEXT));
    const models = await this.prepare(from, to);
    const r = await this.engine.run({ op: 'translate', from, to, texts: t, models });
    return Array.isArray(r.out) ? r.out.map(String) : [];
  }

  // What the downloaded models take: { bytes, pairs }
  usage() {
    let bytes = 0, pairs = 0;
    const root = path.join(this.dir, 'models');
    let dirs = [];
    try {
      dirs = fs.readdirSync(root);
    } catch (e) { /* none */ }
    for (const d of dirs) {
      let files = [];
      try {
        files = fs.readdirSync(path.join(root, d));
      } catch (e) { continue; }
      pairs++;
      for (const f of files) {
        try {
          bytes += fs.statSync(path.join(root, d, f)).size;
        } catch (e) { /* gone */ }
      }
    }
    return { bytes, pairs };
  }

  // Settings' "Delete": the models go (downloaded again when needed).
  clear() {
    // downloads in flight stop and write nothing (fetchFile)
    this.gen += 1;
    for (const ac of this.aborts)
      ac.abort();
    this.aborts.clear();
    this.engine.stop();
    this.ready.clear();
    fs.rmSync(path.join(this.dir, 'models'), { recursive: true, force: true });
    log('translate: language models deleted');
  }

  stop() {
    this.engine.stop();
  }
}

module.exports = { Translations, normLang, langName };
