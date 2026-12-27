// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// vaulttest.mjs -- the password vault (app/main/vault.js) without Myoni:
// its file, wrong and damaged files, which sites get what, CSV both ways,
// and with Firefox on the PC its own import and export of our files.
//
//   node tools/vaulttest.mjs [firefox]
//
// One line per check. Development only.
import { mkdtempSync, readFileSync, writeFileSync, statSync, existsSync, copyFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { createRequire } from 'node:module';
const { Vault, generate, readCsv, writeCsv, sameSite, fillable } = createRequire(import.meta.url)('../app/main/vault.js');

let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ': ' + detail : ''}`); };
const code = async (f) => { try { await f(); return 'none'; } catch (e) { return e.code || e.message; } };
const dir = mkdtempSync(join(tmpdir(), 'vaulttest-'));
const file = join(dir, 'passwords.vault');
const M = 'correct horse battery', SECRET = 'mArKeR-päss,"wörd"\n2';

let v = new Vault(file);
check('a short master password is refused', await code(() => v.create('short')) === 'short' && !existsSync(file));
const t0 = Date.now();
await v.create(M);
check('created, readable by its owner only', (statSync(file).mode & 0o777) === 0o600);
console.log(`info key from the master password: ${Date.now() - t0} ms here`);
check('a vault is never created over another', await code(() => new Vault(file).create(M)) === 'exists');
const id = v.add({ origin: 'https://Example.com/login?x=1', username: 'mari', password: SECRET });
v.add({ origin: 'https://login.example.com', username: 'mari', password: 'other' });
const raw = readFileSync(file, 'utf8');
check('site, user name and password not in the file', !/example|mari|mArKeR/i.test(raw) && !/example|mari|mArKeR/i.test(Buffer.from(JSON.parse(raw).data.ct, 'base64').toString('latin1')));
let w = new Vault(file);
check('a wrong master password is refused', await code(() => w.unlock(M + 'x')) === 'wrong' && !w.key);
await w.unlock(M);
check('opened again with everything in it', w.byId(id).password === SECRET && w.list().length === 2);
check('lists carry no passwords', !JSON.stringify([w.list(), w.item(id), w.match('https://example.com', 'example.com')]).includes('mArKeR'));

// each part of the file changed
for (const [what, f] of [['data', (j) => { j.data.ct = 'A' + j.data.ct.slice(1) === j.data.ct ? 'B' + j.data.ct.slice(1) : 'A' + j.data.ct.slice(1); }],
  ['nonce', (j) => { j.data.iv = Buffer.alloc(12).toString('base64'); }],
  ['short tag', (j) => { j.data.tag = Buffer.from(j.data.tag, 'base64').subarray(0, 4).toString('base64'); }],
  ['salt', (j) => { j.kdf.salt = Buffer.alloc(16).toString('base64'); }],
  ['cheap key', (j) => { j.kdf.N = 1024; }], ['huge key', (j) => { j.kdf.N = 2 ** 30; }]]) {
  const p = join(dir, 'changed.vault'), j = JSON.parse(raw);
  f(j);
  writeFileSync(p, JSON.stringify(j));
  check(`a changed file is refused (${what})`, ['damaged', 'wrong'].includes(await code(() => new Vault(p).unlock(M))));
}
{ // the vault damaged, its last copy good
  const p = join(dir, 'cut.vault');
  copyFileSync(file, p + '.bak');
  writeFileSync(p, raw.slice(0, 500));
  const x = new Vault(p);
  check('a cut-off file: the copy before it opens', (await x.unlock(M)).fromBackup && x.list().length === 2);
}
{ // a write that fails changes nothing
  const save = w.save;
  w.save = () => { throw new Error('disk full'); };
  await code(() => w.remove(id));
  w.save = save;
  check('a write that fails leaves the logins as they were', w.list().length === 2);
}
check('the master password changed only with the old one', await code(() => w.change('nope nope nope', 'a new long one')) === 'wrong');
await w.change(M, 'a new long one');
check('... the old one opens nothing any more', await code(() => new Vault(file).unlock(M)) === 'wrong' && !existsSync(file + '.bak'));

// ---- sites
const S = [['https://example.com', 'https://example.com', true], ['https://www.example.com', 'https://example.com', true],
  ['https://example.com', 'http://example.com', false], ['http://example.com', 'https://example.com', true],
  ['https://example.com', 'https://evil-example.com', false], ['https://example.com', 'https://example.com.evil.net', false],
  ['https://example.com', 'https://login.example.com', false], ['https://example.com', 'https://example.com:8443', false],
  ['https://example.com', 'null', false], ['https://example.com', 'https://examp\u04cfe.com', false], ['http://127.0.0.1:80', 'http://127.0.0.1', true]];
for (const [a, b, want] of S)
  check(`${a} -> ${b}: ${want ? 'filled' : 'not filled'}`, sameSite(a, b) === want);
check('no filling on plain http, file: or data:', !fillable('http://example.com') && !fillable('file://') && !fillable('data:') && !fillable('https://example.com/x'));
check('another host of the site is offered apart', w.match('https://shop.example.com', 'example.com').mine.length === 0 && w.match('https://shop.example.com', 'example.com').near.length === 2);
check('... and not given without the user\'s word', await code(() => w.take(id, 'https://shop.example.com', false, 'example.com')) === 'site');
check('... from a private tab: given, not kept', w.take(id, 'https://shop.example.com', 'once', 'example.com').password === SECRET && w.match('https://shop.example.com', 'example.com').mine.length === 0);
check('... nor to another site with it', await code(() => w.take(id, 'https://evil.net', true, 'evil.net')) === 'site');
check('... with it, there and from then on', w.take(id, 'https://shop.example.com', true, 'example.com').password === SECRET && w.take(id, 'https://shop.example.com').username === 'mari');
check('typed logins: same, changed, new', w.judge({ origin: 'https://example.com', username: 'mari', password: SECRET }).what === 'same' &&
  w.judge({ origin: 'https://example.com', username: 'mari', password: 'p2' }).what === 'changed' && w.judge({ origin: 'https://example.com', username: 'x', password: 'p' }).what === 'new');
w.never('https://never.example');
check('"never for this site" kept', w.judge({ origin: 'https://never.example', username: 'x', password: 'p' }).what === 'never');
const g = Array.from({ length: 300 }, () => generate());
check('new passwords: 20 characters, every kind, all different', new Set(g).size === 300 && g.every((p) => p.length === 20 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p) && /[^a-z0-9]/i.test(p)));

// ---- CSV
const back = readCsv(writeCsv(w.d.logins));
check('CSV: quotes, commas and line breaks come back whole', back.list.find((l) => l.origin === 'https://example.com').password === SECRET);
check('CSV: a file without the columns is refused', await code(() => readCsv('a,b\n1,2')) === 'csv' && await code(() => readCsv('url,username,password\n"x')) === 'csv');
const now = Date.now();
const ff = (rows) => 'url,username,password,httpRealm,formActionOrigin,guid,timeCreated,timeLastUsed,timePasswordChanged\r\n' + rows.map((r) => r.map((x) => `"${x}"`).join(',')).join('\r\n');
let p = w.plan(ff([['https://example.com', 'mari', 'older', '', '', '{1}', 1, 1, 1000], ['https://login.example.com', 'mari', 'newer', '', '', '{2}', 1, 1, now + 1000],
  ['https://new.example', 'u', 'p', '', 'https://new.example', '{3}', 1, 1, 5], ['chrome://FirefoxAccounts', 'x', 'y', '', '', '{4}', 1, 1, 1]]));
check('CSV in: what it will do, first', p.add === 1 && p.changeN === 1 && p.older === 1 && p.skipped === 1 && w.list().length === 2, JSON.stringify(p));
w.apply();
const pw = (o) => w.d.logins.find((l) => l.origin === o).password;
check('... the newer password wins, either way', pw('https://example.com') === SECRET && pw('https://login.example.com') === 'newer' && pw('https://new.example') === 'p');
p = w.plan(ff([['https://example.com', 'mari', SECRET.replace(/"/g, '""'), '', '', '{1}', 1, 1, 1000]]));
check('... logins missing from Firefox\'s file listed, none deleted', p.missingN === 2 && w.list().length === 3, JSON.stringify(p));
const csv = join(dir, 'out.csv');
w.exportTo(csv);
check('CSV out: the owner\'s only, never over another file', (statSync(csv).mode & 0o777) === 0o600 && await code(() => w.exportTo(csv)) === 'EEXIST');

// ---- the real Firefox (Marionette, its own import and export)
if (process.argv[2]) {
  const prof = join(dir, 'ff');
  mkdirSync(prof);
  writeFileSync(join(prof, 'user.js'), 'user_pref("marionette.port", 28931);\nuser_pref("browser.shell.checkDefaultBrowser", false);\nuser_pref("datareporting.policy.dataSubmissionEnabled", false);\nuser_pref("app.update.enabled", false);\n');
  const f = spawn(process.argv[2], ['--headless', '--marionette', '--remote-allow-system-access', '--no-remote', '--profile', prof], { stdio: 'ignore', env: Object.assign({}, process.env, { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }) });
  try {
    let s;
    for (let i = 0; i < 100 && !s; i++) {
      s = await new Promise((r) => { const c = net.connect(28931, '127.0.0.1', () => r(c)); c.on('error', () => r(null)); });
      if (!s) await new Promise((r) => setTimeout(r, 300));
    }
    let buf = Buffer.alloc(0), id2 = 0; const wait = new Map();
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const c = buf.indexOf(58), len = +buf.subarray(0, c);
        if (c < 0 || buf.length < c + 1 + len) return;
        const m = JSON.parse(buf.subarray(c + 1, c + 1 + len));
        buf = buf.subarray(c + 1 + len);
        if (Array.isArray(m)) wait.get(m[1])(m);
      }
    });
    const cmd = (name, params) => new Promise((r) => { const t = JSON.stringify([0, ++id2, name, params]); wait.set(id2, r); s.write(`${Buffer.byteLength(t)}:${t}`); });
    const js = async (script, ...args) => { const m = await cmd('WebDriver:ExecuteScript', { script: `const args = arguments; return (async (arguments) => { ${script} })(args).catch((e) => 'ERR ' + e);`, args, newSandbox: true, sandbox: 'system' }); return m[2] ? JSON.stringify(m[2]) : m[3].value; };
    await cmd('WebDriver:NewSession', {});
    await cmd('Marionette:SetContext', { value: 'chrome' });
    for (let i = 0; i < 20 && await js(`await new Promise((r) => setTimeout(r, 1000)); await Services.logins.initializationPromise; return Services.startup.startingUp ? 'no' : 'up'`) !== 'up'; i++);   // (its first window settles)
    const imp = (file2) => js(`const { LoginCSVImport } = ChromeUtils.importESModule('resource://gre/modules/LoginCSVImport.sys.mjs'); return (await LoginCSVImport.importFromCSV(arguments[0])).map((r) => r.result).join();`, file2);
    const all = () => js(`return JSON.stringify((await Services.logins.getAllLogins()).map((l) => [l.origin, l.username, l.password]))`);
    const exp = (file2) => js(`const { LoginExport } = ChromeUtils.importESModule('resource://gre/modules/LoginExport.sys.mjs'); await LoginExport.exportAsCSV(arguments[0]); return 'ok';`, file2);
    let r = await imp(csv);
    const l0 = await all();
    if (!String(l0).startsWith('['))
      throw new Error(`${r} / ${l0}`);
    let l = JSON.parse(l0);
    check('Firefox takes our file whole', r === 'added,added,added' && l.some((x) => x[0] === 'https://example.com' && x[2] === SECRET), `${r} ${JSON.stringify(l)}`);
    check('Firefox: our file again changes nothing', await imp(csv) === 'no_change,no_change,no_change');
    w.edit({ id, password: 'changed in Myoni' });
    w.exportTo(join(dir, 'out2.csv'));
    r = await imp(join(dir, 'out2.csv'));
    l = JSON.parse(await all());
    check('Firefox: a password changed in Myoni is taken, no second login', r.includes('modified') && l.length === 3 && l.some((x) => x[2] === 'changed in Myoni'), `${r} ${l.length}`);
    await js(`const [l] = (await Services.logins.getAllLogins()).filter((x) => x.origin === 'https://example.com'); const n = l.clone(); n.password = 'newer in Firefox'; n.QueryInterface(Ci.nsILoginMetaInfo).timePasswordChanged = Date.now() + 5000; await Services.logins.modifyLoginAsync(l, n); return 'ok';`);
    await imp(join(dir, 'out2.csv'));
    l = JSON.parse(await all());
    check('Firefox: an older password from Myoni doesn\'t replace a newer one', l.some((x) => x[2] === 'newer in Firefox'), JSON.stringify(l));
    await exp(join(dir, 'ff.csv'));
    p = w.plan(readFileSync(join(dir, 'ff.csv'), 'utf8'));
    w.apply();
    check('Firefox\'s own export: its newer password taken here', p.changeN === 1 && p.add === 0 && w.byId(id).password === 'newer in Firefox' && w.list().length === 3, JSON.stringify(p));
    s.destroy();
  } catch (e) {
    check('Firefox', false, String(e));
  } finally {
    f.kill('SIGKILL');
  }
}
// Myoni's part around the vault (main/passwords.js), Electron stood in for:
// the screen lock, and a copied password's 45 seconds by the clock
{
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  let clip = '';
  // as on the phone: Electron answers with promises, and clearing or an empty
  // text leaves the compositor's copy (both were missed here until 2026-12-27)
  const clipboard = { writeText: async (t) => { if (t) clip = t; }, readText: async () => clip, clear: () => {} };
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const load = Module._load;
  Module._load = (r, ...a) => (r === 'electron' ? { app: {}, utilityProcess: {}, clipboard } : load(r, ...a));
  const { Passwords } = require('../app/main/passwords.js');
  Module._load = load;
  const said = [];
  const p = new Passwords({ file: join(dir, 'none'), settings: () => ({ passwords: true, passwordsLock: '60' }), ui: (m) => said.push(m) });
  let killed = 0;
  const unlocked = () => { p.proc = { kill: () => { killed++; } }; p.open = true; p.last = Date.now(); p.call = async () => SECRET; };
  unlocked();
  p.saving = p.typed = { password: SECRET, at: Date.now() };
  p.screenLocked?.();
  check('the screen locks: the vault too, nothing waiting to be saved', p.locked() && killed === 1 && !p.saving && !p.typed && said.some((m) => m.locked));
  unlocked();
  await p.request({ op: 'copy', what: 'password', id: 'x' });
  const now = Date.now;
  Date.now = () => now() + 40000;
  p.tick();
  await settle();
  check('a copied password: still there after 40 s', clip === SECRET);
  // (the phone slept: the timer has not run, the clock has)
  Date.now = () => now() + 46000;
  p.tick();
  await settle();
  check('... gone after 45 s by the clock', clip === ' ', JSON.stringify(clip));
  Date.now = now;
  await p.request({ op: 'copy', what: 'password', id: 'x' });
  clip = 'copied elsewhere since';
  await p.unclip();
  check('... something else copied since is left alone', clip === 'copied elsewhere since');
  await p.request({ op: 'copy', what: 'password', id: 'x' });
  await p.stop();
  check('... gone when Myoni quits', clip === ' ', JSON.stringify(clip));
  clearTimeout(p.clipTimer);
}

console.log(`${n - bad}/${n} checks passed (files in ${dir})`);
process.exit(bad ? 1 : 0);
