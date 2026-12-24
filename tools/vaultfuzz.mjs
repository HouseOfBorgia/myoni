// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// vaultfuzz.mjs -- the password vault (main/vault.js) when things go wrong:
// every file operation of every change failing in turn, a full disk, the
// process killed in the middle, a damaged file, random CSV.
//
//   node tools/vaultfuzz.mjs [seed]
//
// Its parts run side by side, about a minute. Development only.
import { createRequire } from 'node:module';
import { fork, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const fs = require('fs');   // (the object vault.js uses: its functions are swapped here)
const self = fileURLToPath(import.meta.url);
const { Vault, VaultError, readCsv, writeCsv } = require(join(dirname(self), '..', 'app', 'main', 'vault.js'));
const [arg = String(Date.now() % 1e6), part, dirArg] = process.argv.slice(2);
let bad = 0, n = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
let s = Number(arg) >>> 0;
const rnd = (k) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor(s / 4294967296 * k); };
const M = 'the first master', M2 = 'the second master';
const opens = async (f, m) => { try { const v = new Vault(f); await v.unlock(m); return v; } catch (e) { return e.code || String(e); } };
const login = (i) => ({ origin: `https://s${i}.example`, username: `u${i}`, password: `p${i}` });
const temp = () => fs.mkdtempSync(join(tmpdir(), 'vaultfuzz-'));

const PARTS = {
  // Every file operation of a save failing, one at a time
  async faults() {
    const CALLS = ['rmSync', 'openSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'linkSync', 'renameSync'];
    const OPS = {
      add: (v) => v.add(login(9)),
      edit: (v) => v.edit({ id: v.d.logins[0].id, password: 'edited' }),
      remove: (v) => v.remove(v.d.logins[0].id),
      never: (v) => v.never('https://never.example'),
      import: (v) => { v.plan('url,username,password\nhttps://i.example,a,b\n'); v.apply(); },
      change: (v) => v.change(M, M2),
    };
    for (const [op, run] of Object.entries(OPS)) {
      const wrong = [];
      let tried = 0;
      for (const call of CALLS)
        for (let nth = 1; nth < 6; nth++) {
          const f = join(temp(), 'v');
          const v = new Vault(f);
          await v.create(M);
          v.add(login(1));
          v.add(login(2));
          const real = fs[call];
          let k = 0, hit = false, err = '';
          fs[call] = (...a) => {
            if (++k === nth) {
              hit = true;
              if (call === 'closeSync') real(...a);
              throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
            }
            return real(...a);
          };
          try { await run(v); } catch (e) { err = e.code || String(e); } finally { fs[call] = real; }
          if (!hit)
            break;
          tried++;
          const at = `${call} ${nth}`;
          // the master password that must open it now: the new one only if it said so
          const now = op === 'change' && !err ? M2 : M;
          const a = await opens(f, now);
          if (!(a instanceof Vault)) { wrong.push(`${at}: ${a}`); continue; }
          if (JSON.stringify(a.d.logins.map((l) => [l.username, l.password])) !== JSON.stringify(v.d.logins.map((l) => [l.username, l.password])))
            wrong.push(`${at}: the file and what is shown differ`);
          // ... and after the next save that works
          v.add(login(3));
          const b = await opens(f, now);
          if (!(b instanceof Vault) || !b.d.logins.some((l) => l.username === 'u3')) wrong.push(`${at}, then a save: ${b.code || b}`);
        }
      check(`${op}: ${tried} failures, each leaves a vault its master password opens`, tried >= 5 && !wrong.length, wrong.join('; '));
    }
  },

  // A really full disk (a small tmpfs in a user namespace)
  async full() {
    const r = spawnSync('unshare', ['-rm', 'sh', '-c', 'mount -t tmpfs -o size=64k none "$1" && exec "$2" "$3" 1 fullin "$1"', 'sh', temp(), process.execPath, self], { encoding: 'utf8' });
    if (/unshare|mount/.test(r.stderr) && !r.stdout)
      return console.log('skip a full disk: no user namespaces here');
    process.stdout.write(r.stdout + r.stderr.slice(0, 500));
    if (r.status) { bad++; }
  },
  async fullin() {
    const f = join(dirArg, 'v'), v = new Vault(f);
    await v.create(M);
    let err = '', kept = 0;
    for (let i = 0; i < 400 && !err; i++)
      try { v.add(Object.assign(login(i), { password: 'x'.repeat(200) })); kept++; } catch (e) { err = e.code; }
    const a = await opens(f, M);
    check('a full disk: said so, and nothing saved before is lost', err === 'ENOSPC' && a instanceof Vault && a.d.logins.length === kept, `${err} ${kept} ${a.d ? a.d.logins.length : a}`);
    let c = '';
    try { await v.change(M, M2); } catch (e) { c = e.code; }
    check('... the master password not half changed', (await opens(f, c ? M : M2)) instanceof Vault, c);
  },

  // Killed at any moment: what was said to be saved is there
  async kill() {
    const wrong = [];
    let saves = 0;
    const one = async () => {
      const f = join(temp(), 'v');
      const c = fork(self, [arg, 'saver', f], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
      let said = 0;
      c.on('message', (m) => { said = m; if (m === 1) setTimeout(() => c.kill('SIGKILL'), rnd(120)); });
      await new Promise((r) => c.on('exit', r));
      saves += said;
      const v = await opens(f, M);
      if (!(v instanceof Vault) || v.d.logins.length < said) wrong.push(`${said} said, ${v.d ? v.d.logins.length : v}`);
    };
    for (let i = 0; i < 10; i++)
      await Promise.all([one(), one(), one(), one()]);
    check(`killed 40 times while saving (${saves} saves): opens, with all that was saved`, !wrong.length && saves > 80, wrong.join('; '));
  },
  async saver() {
    const v = new Vault(dirArg);
    await v.create(M);
    for (let i = 1; ; i++) {
      v.add(login(i));
      await new Promise((r) => process.send(i, r));
    }
  },

  // A damaged or changed file: refused, never opened with something else in it
  async damage() {
    const dir = temp(), f = join(dir, 'v');
    const v = new Vault(f);
    await v.create(M);
    v.add(login(1));
    fs.rmSync(f + '.bak');
    const good = fs.readFileSync(f), want = JSON.stringify(v.d);
    const codes = {}, wrong = [];
    const one = async (i) => {
      let b = Buffer.from(good);
      const how = rnd(4);
      if (how === 0) b[rnd(b.length)] ^= 1 << rnd(8);
      else if (how === 1) b = b.subarray(0, rnd(b.length));
      else if (how === 2) { const a = rnd(b.length); b.copy(b, rnd(b.length), a, a + 1 + rnd(64)); }
      else {   // another value in one of its parts
        const j = JSON.parse(good), k = ['kdf', 'wrap', 'data'][rnd(3)], q = Object.keys(j[k])[rnd(Object.keys(j[k]).length)];
        j[k][q] = [null, 0, -1, 1, 1e9, 2 ** 40, '', 'x', [], {}, true, crypto.randomBytes(16).toString('base64')][rnd(12)];
        b = Buffer.from(JSON.stringify(j));
      }
      const g = join(dir, `d${i}`);
      fs.writeFileSync(g, b);
      const r = await opens(g, M);
      if (r instanceof Vault) {   // (base64's spare bits, a copy onto itself)
        if (JSON.stringify(r.d) !== want) wrong.push(`${i}: opened with something else`);
        codes.same = (codes.same || 0) + 1;
      } else {
        codes[r] = (codes[r] || 0) + 1;
        if (!['damaged', 'wrong', 'newer'].includes(r)) wrong.push(`${i}: ${r}`);
      }
      fs.rmSync(g);
    };
    for (let i = 0; i < 400; i += 4)
      await Promise.all([one(i), one(i + 1), one(i + 2), one(i + 3)]);
    check(`400 damaged files refused (${JSON.stringify(codes)})`, !wrong.length, wrong.slice(0, 5).join('; '));
  },

  async csv() {
    const bits = ['"', '""', ',', '\n', '\r', '\r\n', '\ufeff', '\0', 'url', 'username', 'password', 'guid', '__proto__', 'constructor', 'https://a.example', 'javascript:1', 'http://[', '\u{1f600}', '\ud800', ' ', '=1+1', 'x'];
    const junk = (k) => Array.from({ length: rnd(k) }, () => bits[rnd(bits.length)]).join('');
    const wrong = [];
    for (let i = 0; i < 60000; i++) {
      const text = (rnd(2) ? 'url,username,password,guid,__proto__\n' : '') + junk(40);
      try {
        for (const l of readCsv(text).list)
          if (!/^https?:\/\//.test(l.origin) || !l.password) wrong.push(JSON.stringify(text));
      } catch (e) {
        if (!(e instanceof VaultError)) wrong.push(`${e} ${JSON.stringify(text)}`);
      }
    }
    check('60000 random files: read or refused, never anything else', !wrong.length && ({}).url === undefined, wrong.slice(0, 2).join(' '));
    const lost = [];
    for (let i = 0; i < 20000; i++) {
      const l = { origin: 'https://a.example', username: junk(6), password: junk(6) + 'x', realm: '', action: '', created: 1, used: 1, changed: 1 };
      const [b] = readCsv(writeCsv([l, l])).list;
      if (!b || b.username !== l.username || b.password !== l.password) lost.push(JSON.stringify(l));
    }
    check('20000 awkward names and passwords: the same after export and import', !lost.length, lost[0]);
    const t0 = Date.now();
    readCsv('url,username,password\n' + '"https://a.example","u","p"\n'.repeat(250000));
    check('a file of 7 MB read in under 5 s', Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
  },
};

if (part) {
  await PARTS[part]();
  process.exit(bad ? 1 : 0);
}
console.log(`seed ${arg}`);
const ends = await Promise.all(['faults', 'full', 'kill', 'damage', 'csv'].map((p) => new Promise((r) => {
  const c = fork(self, [arg, p], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let o = '';
  c.stdout.on('data', (d) => { o += d; });
  c.stderr.on('data', (d) => { o += d; });
  c.on('exit', (code) => { process.stdout.write(o); r(code); });
})));
console.log(ends.some(Boolean) ? 'FAILED' : 'all passed');
process.exit(ends.some(Boolean) ? 1 : 0);
