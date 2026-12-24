// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// vault.js -- the password vault: its file, its rules and Firefox's CSV.
// Node only (no Electron): runs in the vault's own process
// (main/vault-host.js), tested by tools/vaulttest.mjs.
//
// The file (<profile>/passwords.vault, mode 600), JSON:
//   { v: 1, kdf: { name, N, r, p, salt }, wrap: { iv, tag, ct }, data: { iv, tag, ct } }
// data: the logins, AES-256-GCM under a random vault key; wrap: that key,
// AES-256-GCM under a key made from the master password (scrypt). The parts
// before each are its additional data, so none can be swapped or changed. The
// logins are padded to 4 KiB steps: the size tells roughly how many, nothing
// else in the file says anything. Node's crypto, nothing of our own.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KDF = { name: 'scrypt', N: 131072, r: 8, p: 1 };   // 128 MB, a good half second on the phone
const PAD = 4096;
const MASTER_MIN = 10;
const MAX_LOGINS = 20000;
const GEN = { lower: 'abcdefghijkmnopqrstuvwxyz', upper: 'ABCDEFGHJKLMNPQRSTUVWXYZ', digit: '23456789', sign: '-_.!*#%+=?' };

class VaultError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

// ---- crypto

function seal(key, text, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(text), c.final()]);
  return { iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), ct: ct.toString('base64') };
}
function unseal(key, box, aad) {
  const iv = Buffer.from(String(box.iv), 'base64'), tag = Buffer.from(String(box.tag), 'base64');
  if (iv.length !== 12 || tag.length !== 16)
    throw new VaultError('damaged');
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(Buffer.from(String(box.ct), 'base64')), d.final()]);
}
function masterKey(master, kdf) {
  const { N, r, p } = kdf;
  // (a changed file can't ask for less than we'd make, or for all the memory)
  if (kdf.name !== 'scrypt' || !Number.isInteger(N) || N < KDF.N || N > 1 << 18 || (N & (N - 1)) || r !== 8 || !Number.isInteger(p) || p < 1 || p > 4)
    throw new VaultError('damaged');
  const salt = Buffer.from(String(kdf.salt), 'base64');
  if (salt.length < 16)
    throw new VaultError('damaged');
  return new Promise((ok, no) => crypto.scrypt(Buffer.from(String(master).normalize('NFKC')), salt, 32, { N, r, p, maxmem: 160 * N * r + 1048576 },
    (e, k) => (e ? no(e) : ok(k))));
}
const kdfAad = (f) => 'myoni-vault 1 key ' + JSON.stringify([f.kdf.name, f.kdf.N, f.kdf.r, f.kdf.p, f.kdf.salt]);
const dataAad = (f) => 'myoni-vault 1 data ' + JSON.stringify([kdfAad(f), f.wrap.iv, f.wrap.tag, f.wrap.ct]);

// ---- sites

// A login's site as its origin; '' if it isn't a web address.
function originOf(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : '';
  } catch (e) {
    return '';
  }
}
const bare = (host) => host.replace(/^www\./, '');
// Pages passwords may go to: https, or this phone itself (as browsers count
// a secure origin).
function fillable(origin) {
  const o = originOf(origin);
  if (!o || o !== origin)
    return false;
  const u = new URL(o);
  return u.protocol === 'https:' || u.hostname === '127.0.0.1' || u.hostname === 'localhost';
}
// Does a login saved for `saved` belong to the page `page`: the same host
// (www. aside) and port; one saved on http may go to the same host's https,
// never the other way.
function sameSite(saved, page) {
  if (!originOf(saved) || !fillable(page))
    return false;
  const a = new URL(saved), b = new URL(page);
  return bare(a.hostname) === bare(b.hostname) && a.port === b.port &&
    (a.protocol === b.protocol || (a.protocol === 'http:' && b.protocol === 'https:'));
}

// ---- CSV (RFC 4180; Firefox's, and Chrome's columns)

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false, any = false;
  const s = text.replace(/^\ufeff/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c !== '"')
        cell += c;
      else if (s[i + 1] === '"') {
        cell += '"';
        i++;
      } else
        q = false;
    } else if (c === '"' && cell === '') {
      q = any = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
      any = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n')
        i++;
      if (any || cell) {
        row.push(cell);
        rows.push(row);
      }
      row = [];
      cell = '';
      any = false;
    } else {
      cell += c;
      any = true;
    }
  }
  if (q)
    throw new VaultError('csv', 'a quote that never ends');
  if (any || cell) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
const COLS = { url: 'url', login_uri: 'url', username: 'username', login_username: 'username', password: 'password', login_password: 'password',
               httprealm: 'realm', formactionorigin: 'action', guid: 'guid', timecreated: 'created', timelastused: 'used', timepasswordchanged: 'changed' };
const time = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 && n < 1e14 ? Math.round(n) : 0; };

function readCsv(text) {
  const rows = parseCsv(text);
  const at = {};
  (rows.shift() || []).forEach((h, i) => {
    const name = h.trim().toLowerCase();
    const k = Object.hasOwn(COLS, name) && COLS[name];
    if (k && !(k in at))
      at[k] = i;
  });
  if (!('url' in at) || !('username' in at) || !('password' in at))
    throw new VaultError('csv', 'no url, username and password columns');
  const list = [];
  let skipped = 0;
  for (const r of rows.slice(0, MAX_LOGINS)) {
    const v = (k) => (k in at ? r[at[k]] || '' : '');
    const origin = originOf(v('url'));
    if (!origin || !v('password')) {
      skipped++;
      continue;
    }
    list.push({ origin, username: v('username').slice(0, 1000), password: v('password').slice(0, 5000), realm: v('realm').slice(0, 1000),
                action: v('action').slice(0, 1000), guid: v('guid').slice(0, 100), created: time(v('created')), used: time(v('used')), changed: time(v('changed')) });
  }
  return { list, skipped: skipped + Math.max(0, rows.length - MAX_LOGINS), full: 'guid' in at };
}

// For Firefox's import. No guid: with one it takes the row as it is, an
// older password over a newer one too; without, it matches site, form
// address and user name, and the newer password wins (PLAN.md).
function writeCsv(logins) {
  const c = (v) => `"${String(v).replace(/"/g, '""')}"`;
  const out = [['url', 'username', 'password', 'httpRealm', 'formActionOrigin', 'guid', 'timeCreated', 'timeLastUsed', 'timePasswordChanged'].map(c).join(',')];
  for (const l of logins)
    out.push([c(l.origin), c(l.username), c(l.password), l.realm ? c(l.realm) : '', l.realm ? '' : c(l.action), '', c(l.created), c(l.used || l.created), c(l.changed)].join(','));
  return out.join('\r\n');
}

// ---- a new password: 20 characters, each kind at least once

function generate(len = 20) {
  const kinds = Object.values(GEN), all = kinds.join('');
  const pick = (s) => s[crypto.randomInt(s.length)];
  const out = kinds.map(pick);
  while (out.length < len)
    out.push(pick(all));
  for (let i = out.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out.join('');
}

// ---- the vault

class Vault {
  constructor(file) {
    this.file = file;
    this.key = null;
    this.head = null;   // { kdf, wrap }
    this.d = null;      // { logins, never }
    this.pending = null;
  }

  static checkMaster(m) {
    if (typeof m !== 'string' || [...m].length < MASTER_MIN || m.length > 1000)
      throw new VaultError('short', `at least ${MASTER_MIN} characters`);
  }

  async create(master) {
    Vault.checkMaster(master);
    if (fs.existsSync(this.file))
      throw new VaultError('exists');
    this.d = { logins: [], never: [] };
    try {
      await this.rekey(master);
      this.save();
    } catch (e) {
      this.key = this.head = this.d = null;
      throw e;
    }
  }

  async rekey(master) {
    const kdf = Object.assign({}, KDF, { salt: crypto.randomBytes(16).toString('base64') });
    const mk = await masterKey(master, kdf);
    const key = crypto.randomBytes(32);
    const wrap = seal(mk, key, kdfAad({ kdf }));
    mk.fill(0);
    this.key = key;
    this.head = { kdf, wrap };
  }

  static read(file) {
    const st = fs.statSync(file);
    if (st.size > 64 * 1024 * 1024)
      throw new VaultError('damaged');
    const f = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (f.v !== 1 || !f.kdf || !f.wrap || !f.data)
      throw new VaultError(f.v > 1 ? 'newer' : 'damaged');
    return f;
  }

  static async open1(file, master) {
    let f;
    try {
      f = Vault.read(file);
    } catch (e) {
      throw e instanceof VaultError ? e : new VaultError('damaged', e.message);
    }
    const mk = await masterKey(master, f.kdf);
    let key;
    try {
      key = unseal(mk, f.wrap, kdfAad(f));
    } catch (e) {
      throw new VaultError('wrong');
    } finally {
      mk.fill(0);
    }
    let d;
    try {
      d = JSON.parse(unseal(key, f.data, dataAad(f)).toString('utf8'));
    } catch (e) {
      throw new VaultError('damaged');
    }
    if (!Array.isArray(d.logins) || !Array.isArray(d.never))
      throw new VaultError('damaged');
    return { key, head: { kdf: f.kdf, wrap: f.wrap }, d };
  }

  // The copy before the last write, if the file itself is damaged: { fromBackup }
  async unlock(master) {
    let got, fromBackup = false;
    try {
      got = await Vault.open1(this.file, master);
    } catch (e) {
      if (e.code !== 'damaged' || !fs.existsSync(this.file + '.bak'))
        throw e;
      got = await Vault.open1(this.file + '.bak', master);
      fromBackup = true;
    }
    Object.assign(this, got);
    return { fromBackup };
  }

  async verify(master) {
    await Vault.open1(this.file, master);
  }

  async change(old, master) {
    Vault.checkMaster(master);
    await this.verify(old);
    const was = { key: this.key, head: this.head };
    try {
      await this.rekey(master);
      this.save(false);   // (no copy: the old master password would open it)
    } catch (e) {
      Object.assign(this, was);   // not changed: the next save mustn't change it either
      throw e;
    }
  }

  // Whole and on the disk before it takes the old one's place, which stays as .bak.
  save(copy = true) {
    let text = JSON.stringify(this.d);
    text += ' '.repeat(PAD - (Buffer.byteLength(text) % PAD));
    const f = Object.assign({ v: 1 }, this.head);
    f.data = seal(this.key, text, dataAad(f));
    const tmp = this.file + '.tmp', bak = this.file + '.bak';
    fs.rmSync(tmp, { force: true });
    const fd = fs.openSync(tmp, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(f));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.existsSync(this.file)) {
      fs.rmSync(bak, { force: true });
      if (copy)
        fs.linkSync(this.file, bak);
    }
    fs.renameSync(tmp, this.file);
    try {
      const dir = fs.openSync(path.dirname(this.file), 'r');
      fs.fsyncSync(dir);
      fs.closeSync(dir);
    } catch (e) { /* not every file system */ }
  }

  // A change that isn't on the disk isn't in memory either.
  change1(fn) {
    const was = JSON.stringify(this.d);
    try {
      const r = fn();
      this.save();
      return r;
    } catch (e) {
      this.d = JSON.parse(was);
      throw e;
    }
  }

  byId(id) {
    const l = this.d.logins.find((x) => x.id === id);
    if (!l)
      throw new VaultError('gone');
    return l;
  }

  // Without passwords: what lists may show.
  list() {
    const host = (l) => new URL(l.origin).host;
    return this.d.logins.map((l) => ({ id: l.id, host: host(l), username: l.username, http: l.origin.startsWith('http:') }))
      .sort((a, b) => bare(a.host).localeCompare(bare(b.host)) || a.username.localeCompare(b.username));
  }
  item(id) {
    const l = this.byId(id);
    return { id, origin: l.origin, host: new URL(l.origin).host, username: l.username, changed: l.changed, realm: l.realm, also: l.also || [] };
  }

  fits(l, page) {
    return !l.realm && (sameSite(l.origin, page) || (fillable(page) && (l.also || []).includes(page)));
  }

  // The logins for a page; near: those of its other hosts (site: its
  // registrable domain), offered only after a question.
  match(page, site) {
    const brief = (l) => ({ id: l.id, username: l.username, host: new URL(l.origin).host });
    const mine = this.d.logins.filter((l) => this.fits(l, page));
    mine.sort((a, b) => (b.used || 0) - (a.used || 0));
    const near = !site || !fillable(page) ? [] : this.d.logins.filter((l) => {
      const h = new URL(l.origin).hostname;
      return !l.realm && !mine.includes(l) && (h === site || h.endsWith('.' + site));
    });
    return { mine: mine.map(brief), near: near.map(brief) };
  }

  // One login for one page. link: the user said this one belongs here too
  // ('once': from a private tab, nothing of it kept).
  take(id, page, link, site) {
    const l = this.byId(id);
    const near = link && !this.fits(l, page) && this.match(page, site).near.some((x) => x.id === id);
    if (near && link === 'once')
      return { username: l.username, password: l.password };
    if (near)
      this.change1(() => { const x = this.byId(id); (x.also = x.also || []).push(page); });
    const k = this.byId(id);
    if (!this.fits(k, page))
      throw new VaultError('site');
    k.used = Date.now();   // (kept with the next change)
    return { username: k.username, password: k.password };
  }

  // What a login typed in a page is to the vault: new, a changed password,
  // the same, or never asked about.
  judge({ origin, username, password }) {
    if (!fillable(origin))
      return { what: 'no' };
    if (this.d.never.includes(origin))
      return { what: 'never' };
    const mine = this.d.logins.filter((l) => this.fits(l, origin));
    if (mine.some((l) => l.password === password && (!username || l.username === username)))
      return { what: 'same' };
    const one = username ? mine.find((l) => l.username === username) : mine.length === 1 ? mine[0] : null;
    return one ? { what: 'changed', id: one.id, username: one.username } : { what: 'new' };
  }
  keep(q) {
    const j = this.judge(q);
    if (j.what === 'changed')
      this.edit({ id: j.id, password: q.password });
    else if (j.what === 'new')
      this.add({ origin: q.origin, username: q.username, password: q.password });
    return j.what;
  }
  never(origin) {
    if (originOf(origin) && !this.d.never.includes(origin))
      this.change1(() => this.d.never.push(origin));
  }

  add({ origin, username, password }) {
    // (typed as "example.com" too)
    const o = originOf(/^[a-z]+:\/\//i.test(origin) ? origin : `https://${String(origin).trim()}`);
    if (!o || !new URL(o).hostname)
      throw new VaultError('address');
    if (!password)
      throw new VaultError('empty');
    if (this.d.logins.length >= MAX_LOGINS)
      throw new VaultError('full');
    const t = Date.now();
    const l = { id: crypto.randomUUID(), origin: o, username: String(username || '').slice(0, 1000), password: String(password).slice(0, 5000),
                realm: '', action: '', guid: '', created: t, used: t, changed: t };
    this.change1(() => this.d.logins.push(l));
    return l.id;
  }
  edit({ id, username, password }) {
    this.change1(() => {
      const l = this.byId(id);
      if (typeof username === 'string')
        l.username = username.slice(0, 1000);
      if (typeof password === 'string' && password && password !== l.password) {
        l.password = password.slice(0, 5000);
        l.changed = Date.now();
      }
    });
  }
  remove(id) {
    this.byId(id);
    this.change1(() => { this.d.logins = this.d.logins.filter((l) => l.id !== id); });
  }

  // ---- CSV in: first what it would do, then (apply) doing it

  plan(text) {
    const { list, skipped, full } = readCsv(text);
    const used = new Set();
    const p = { add: [], change: [], same: 0, older: 0, skipped, missing: [] };
    const seen = new Set();
    for (const n of list) {
      const k = JSON.stringify([n.origin, n.username, n.realm]);
      const l = this.d.logins.find((x) => n.guid && x.guid === n.guid) ||
        this.d.logins.find((x) => x.origin === n.origin && x.username === n.username && x.realm === n.realm);
      if (l) {
        if (used.has(l.id)) {
          p.same++;   // (Firefox has one per form address)
          continue;
        }
        used.add(l.id);
        const moved = l.username !== n.username || l.origin !== n.origin;
        if (l.password === n.password && !moved)
          p.same++;
        else if (n.changed && n.changed <= l.changed)
          p.older++;
        else
          p.change.push({ id: l.id, n });
      } else if (seen.has(k)) {
        p.same++;
      } else {
        seen.add(k);
        p.add.push(n);
      }
    }
    if (full)
      p.missing = this.d.logins.filter((l) => l.guid && !used.has(l.id)).map((l) => ({ host: new URL(l.origin).host, username: l.username }));
    this.pending = p;
    const brief = (n) => ({ host: new URL(n.origin).host, username: n.username });
    return { add: p.add.length, change: p.change.map((c) => brief(c.n)).slice(0, 200), changeN: p.change.length, same: p.same, older: p.older, skipped: p.skipped,
             missing: p.missing.slice(0, 200), missingN: p.missing.length };
  }
  apply() {
    const p = this.pending;
    this.pending = null;
    if (!p)
      throw new VaultError('gone');
    if (this.d.logins.length + p.add.length > MAX_LOGINS)
      throw new VaultError('full');
    this.change1(() => {
      const t = Date.now();
      for (const n of p.add)
        this.d.logins.push(Object.assign({ id: crypto.randomUUID() }, n, { created: n.created || t, used: n.used || 0, changed: n.changed || t }));
      for (const { id, n } of p.change)
        Object.assign(this.byId(id), { origin: n.origin, username: n.username, password: n.password, action: n.action, guid: n.guid, changed: n.changed || t });
    });
    return { added: p.add.length, changed: p.change.length };
  }
  exportTo(file) {
    fs.writeFileSync(file, writeCsv(this.d.logins), { flag: 'wx', mode: 0o600 });
    return this.d.logins.length;
  }
}

module.exports = { Vault, VaultError, MASTER_MIN, generate, readCsv, writeCsv, sameSite, fillable, originOf };
