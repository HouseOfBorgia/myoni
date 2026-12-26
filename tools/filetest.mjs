// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// filetest.mjs -- on the PC: broken and crafted files from outside. A site
// icon that says it is huge, PDFs with random damage in Myoni's viewer, and
// filter lists of garbage, or with arguments made to run script. Myoni's main process must keep its size and stay.
// (CSV files: tools/vaultfuzz.mjs; download names: tools/hostile.mjs.)
//
//   node tools/filetest.mjs <electron> <app dir> <out dir>
//
// One line per check. Development only.
import http from 'node:http';
import zlib from 'node:zlib';
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const PORT = 9551;
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? (detail ? ': ' + detail : '') : ': ' + detail}`); };
let seed = 99;
const rnd = (m) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * m); };

// a filter list's arguments reach its scriptlet as they are written, and
// run nothing themselves (main/scriptlet.js; the library's own wrapper)
{
  const require = createRequire(join(appDir, 'main', 'x.js'));
  const { CosmeticFilter, Resources } = require('@ghostery/adblocker');
  try { require('./scriptlet.js'); } catch (e) { /* the checks below fail */ }
  const res = Resources.parse(JSON.stringify({ scriptlets: [{ name: 't.js', aliases: [], body: 'function t(a) { globalThis.GOT = a; }', dependencies: [] }], redirects: [] }), { checksum: '1' });
  const wrong = [];
  for (const arg of ['plain', '^a\\.b(c)?$', 'a`b', '`,globalThis.PWN=1,`', '`,PWN=1,`', "$'", '$`x', '$$ $&', '${PWN=1}']) {
    const quote = arg.includes("'") ? '"' : "'";
    const f = CosmeticFilter.parse(`example.com##+js(t, ${quote}${arg}${quote})`);
    delete globalThis.GOT;
    delete globalThis.PWN;
    let why = '';
    try { new Function(f.getScript((name) => res.getScriptlet(name)))(); } catch (e) { why = e.name; }
    if (why || globalThis.PWN !== undefined || globalThis.GOT !== arg)
      wrong.push(`${arg} -> ${why || JSON.stringify(globalThis.GOT)}${globalThis.PWN ? ', ran' : ''}`);
  }
  check('a list\'s scriptlet arguments are text, never script', !wrong.length, wrong.join('; '));
}

// a grey PNG of w x h: a few hundred kB however large it says it is
const crcT = Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (t, d) => { const b = Buffer.concat([Buffer.alloc(4), Buffer.from(t), d, Buffer.alloc(4)]); b.writeUInt32BE(d.length, 0); b.writeUInt32BE(crc(b.subarray(4, -4)), b.length - 4); return b; };
function png(w, h) {
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 0;
  const idat = zlib.deflateSync(Buffer.alloc((w + 1) * h), { level: 9 });
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}
const BOMB = png(15000, 15000);
function pdf() {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R>>', '<</Length 24>>stream\n10 10 100 100 re f\nendstream'];
  let body = '%PDF-1.4\n', xref = [];
  objs.forEach((o, i) => { xref.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const at = body.length;
  return Buffer.from(body + `xref\n0 5\n0000000000 65535 f \n${xref.map((x) => String(x).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size 5/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`, 'latin1');
}
function damaged(i) {
  const b = Buffer.from(pdf());
  const how = i % 4;
  if (how === 0) return b.subarray(0, 5 + rnd(b.length - 5));
  if (how === 1) { for (let k = 0; k < 1 + rnd(30); k++) b[5 + rnd(b.length - 5)] = rnd(256); return b; }
  if (how === 2) return Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(Array.from({ length: rnd(5000) }, () => rnd(256)))]);
  return Buffer.from(b.toString('latin1').replace(/\d+/g, (d) => (rnd(6) ? d : ['0', '-1', '999999999', '4 0 R', '['.repeat(2000)][rnd(5)])), 'latin1');
}

// ---- filter lists of garbage, through the worker's own steps
{
  const require = createRequire(join(appDir, 'main', 'x.js'));
  const w = require('./adblock-worker.js');
  const { FiltersEngine } = require('@ghostery/adblocker');
  const bits = ['!', '[', '##', '#@#', '#?#', '##+js(', ')', '||', '^', '$', ',', 'domain=', '!#if ', '!#endif', '!#else', '&&', '||', '(', '*', '/', '\\', 'redirect=', 'removeparam=', 'csp=', '"', "'", '\u0000', '\ud800', 'a.com', ' ', 'x'.repeat(5000), ':has(', ':style(', '^^', '@@', 'important'];
  let crashed = '', rounds = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 15000 && !crashed) {
    const text = '! x\n' + Array.from({ length: 2000 }, () => Array.from({ length: 1 + rnd(8) }, () => bits[rnd(bits.length)]).join('')).join('\n');
    try {
      const p = w.prepare('easylist', text);
      const e = FiltersEngine.parse(p, { loadCosmeticFilters: true, loadNetworkFilters: true });
      const d = FiltersEngine.deserialize(e.serialize());
      d.getCosmeticsFilters({ url: 'https://a.com/x', hostname: 'a.com', domain: 'a.com', getBaseRules: true, getInjectionRules: true, getExtendedRules: true, getRulesFromHostname: true, getRulesFromDOM: false });
      rounds++;
    } catch (e) {
      crashed = String(e.stack || e).slice(0, 300);
    }
  }
  check('garbage filter lists: parsed, stored and asked without an error', !crashed, crashed || `${rounds} lists of 2000 lines`);
}

// ---- in Myoni
let pdfN = 0;
const server = http.createServer((q, r) => {
  if (q.url.startsWith('/icon.png')) { r.writeHead(200, { 'content-type': 'image/png' }); return r.end(BOMB); }
  if (q.url === '/data') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end(`<!doctype html><title>data icon</title><link rel=icon href="data:image/png;base64,${BOMB.toString('base64')}">`); }
  if (q.url.startsWith('/d.pdf')) { r.writeHead(200, { 'content-type': 'application/pdf' }); return r.end(damaged(pdfN++)); }
  if (q.url === '/start') { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<!doctype html><title>start</title><link rel=icon href="data:,">'); }
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end('<!doctype html><title>bomb icon</title><link rel=icon href="/icon.png">');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
mkdirSync(out, { recursive: true });
const run = launch(electron, appDir, out, `${base}/start`, { MYONI_TEST_LOCAL: '1' }, PORT);
const peak = () => Number((/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${run.child.pid}/status`, 'utf8')) || [])[1]) / 1024;
let barC;
const bar = (js) => evalIn(barC, js);
const go = async (u) => { await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${u}' }); true`); };
try {
  barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await sleep(1500);
  const p0 = peak();
  console.log(`     the icon: ${Math.round(BOMB.length / 1024)} kB, ${15000}x${15000}`);
  await go(`${base}/bomb`);
  await sleep(5000);
  await go(`${base}/data`);
  await sleep(5000);
  check('a huge-picture site icon doesn\'t grow the main process', peak() - p0 < 150, `peak ${Math.round(p0)} -> ${Math.round(peak())} MB`);
  const t0 = Date.now();
  let opened = 0;
  while (Date.now() - t0 < 45000) {
    await go(`${base}/d.pdf?${opened++}`);
    await sleep(350);
  }
  await sleep(2000);
  await go(`${base}/end`);
  await sleep(1500);
  check('damaged PDFs: Myoni stays and answers', run.child.exitCode === null && (await bar('st.active.title')) === 'bomb icon', `${opened} opened`);
  check('... with no error in the main process', !/Uncaught Exception|UnhandledPromiseRejection|A JavaScript error occurred in the main/i.test(run.log()), (run.log().match(/.*(Uncaught Exception|UnhandledPromise).*/i) || [''])[0]);
} catch (e) {
  check('the test itself', false, e.stack);
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
