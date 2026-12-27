// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// tracetest.mjs -- on the PC: what a private tab, a page or a cleared history
// leaves behind: in the log, in Sailfish's Transfers and Events view; and the
// reader view, whose session is kept apart: which requests it makes, over
// which page it opens, what its links tell.
//
//   node tools/tracetest.mjs <electron> <app dir> <out dir>
//
// One line per check ("ok" / "FAIL").
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn, tap } from './cdp.mjs';
import { standIn } from './standin.mjs';

const [electron, appDir, outAll, part] = process.argv.slice(2);
if (!electron || !appDir || !outAll) {
  console.log('usage: node tools/tracetest.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
// three parts side by side, each with a Myoni of its own
const PARTS = ['1', '2', '3'];
if (!part) {
  const ends = await Promise.all(PARTS.map((k) => new Promise((r) => {
    let s = '';
    const c = spawn(process.execPath, [process.argv[1], electron, appDir, outAll, k]);
    c.stdout.on('data', (d) => { s += d; });
    c.stderr.on('data', (d) => { s += d; });
    c.on('exit', (code) => { process.stdout.write(s); r(code); });
  })));
  process.exit(ends.some(Boolean) ? 1 : 0);
}
const out = join(outAll, `part${part}`);
const PORT = (Number(process.env.TRACETEST_PORT) || 9611) + Number(part);
let good = 0, all = 0;
const check = (name, ok, detail = '') => { all++; good += ok ? 1 : 0; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWkFEgAAAABJRU5ErkJggg==', 'base64');
function pdfOf(pages) {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count ${pages}/Kids[${Array.from({ length: pages }, (x, i) => `${i + 3} 0 R`).join(' ')}]>>`,
    ...Array.from({ length: pages }, () => '<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 600]>>')];
  let body = '%PDF-1.4\n';
  const at = objs.map((o, i) => { const n = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return n; });
  const x = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(body, 'latin1');
}
const seen = {};   // path -> its requests: { cookie, site }
let P = 0;
const words = 'The quick brown fox jumps over the lazy dog, again and again, so there is text enough. '.repeat(4);
const article = (more) => `<article><h1>A story</h1>${more}${Array.from({ length: 6 }, (x, i) => `<p>Paragraph ${i}. ${words}</p>`).join('')}</article>`;
const server = http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  (seen[p] = seen[p] || []).push({ cookie: q.headers.cookie || '', site: q.headers['sec-fetch-site'] });
  if (p.endsWith('.png')) {
    r.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600', 'set-cookie': 'track=1; Max-Age=3600; SameSite=None; Secure' });
    return r.end(PNG);
  }
  if (p.endsWith('.pdf')) { r.writeHead(200, { 'content-type': 'application/pdf' }); return r.end(pdfOf(5)); }
  if (p.endsWith('.bin')) { r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' }); return r.end('x'.repeat(100)); }
  const B = `http://127.0.0.1:${P}`;
  const body = {
    '/scheme': () => '<script>setTimeout(()=>{location.href="odd-scheme:secretword?q=1"},300);setTimeout(()=>window.open("odd-scheme:secretword2"),600)</script>',
    '/video': () => '<body style="margin:0"><video aria-label="labelword" style="display:block;width:380px;height:300px;background:#ccc" muted></video>',
    '/notes': () => '<script>window.note=(n)=>{for(let i=0;i<n;i++)new Notification("note "+i,{body:"b"})}</script>',
    '/story': () => article(`<img src="/one.png"><img src="/two.png?${n('/two.png')}"><img src="/ad/img/x.png"><img src="http://inside.localhost:${P}/inside.png">`),
    '/links': () => article(`<p><a href="${B}/target">A link in the story to a page of another site, with words enough</a></p>`),
  }[p];
  const go = () => {
    r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...(p === '/set' ? { 'set-cookie': 'strict=1; SameSite=Strict' } : {}) });
    r.end(`<!doctype html><title>${p}</title><meta name=viewport content="width=device-width">${body ? body() : '<body>'}`);
  };
  if (p === '/slow') setTimeout(go, 1500); else go();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
P = server.address().port;
const A = `http://localhost:${P}`, B = `http://127.0.0.1:${P}`;

mkdirSync(join(out, 'Downloads'), { recursive: true });
const helper = standIn(electron, out);
let run, barC, logs = '';
const bar = (x) => evalIn(barC, x);
const wait = async (fn, ms = 5000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(80); } };
const list = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
async function start() {
  run = launch(helper.exe, appDir, out, `${B}/set`, Object.assign({ SFE_APP_DIR: appDir, MYONI_LOG_SITES: '0', MYONI_TEST_LOCAL: '1' }, helper.env), PORT);
  barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await wait(async () => (await list()).some((t) => t.url === `${B}/set`), 10000);
  await sleep(900);
}
async function quit() {
  await bar(`setTimeout(() => api.send('menu', { a: 'quit' }), 100); true`);
  await wait(() => run.child.exitCode !== null || run.child.signalCode !== null, 8000);
  logs += run.log();
}
const open = async (url, match = (t) => t.url === url) => {
  await bar(`setMode('bar'); api.send('nav', ${JSON.stringify({ a: 'go', url })}); true`);
  // (its target can go as the page gets a new process: then again)
  const c = await wait(async () => {
    const t = (await list()).find((x) => x.type === 'page' && match(x));
    const x = t && connect(t.webSocketDebuggerUrl);
    return x && (await x.ready, await evalIn(x, 'document.readyState') === 'complete') && x;
  }, 8000);
  if (!c)
    throw new Error(`${url} didn't open`);
  await sleep(500);
  return c;
};
const tab = async (a) => { await bar(`api.send('tab', { a: '${a}' }); true`); await sleep(700); await bar(`setMode('bar'); true`); };
const reader = async () => {
  await bar(`api.send('menu', { a: 'reader' }); true`);
  const t = await wait(async () => (await list()).find((x) => x.url.endsWith('ui/reader.html')), 4000);
  if (!t)
    return null;
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  await wait(() => evalIn(c, `document.querySelectorAll('#body p').length > 3`));
  return c;
};
const n = (p) => (seen[p] || []).length;

const heard = (op) => helper.heard().filter((o) => o.op === op);
const allow = async (c) => {
  await evalIn(c, `window.p = Notification.requestPermission(); true`);
  await wait(() => bar(`mode === 'prompt'`));
  await sleep(600);
  await bar(`$('promptyes').click(); true`);
  await sleep(500);
};

async function part1() {
  // ---- the log
  let c = await open(`${B}/scheme`);
  await sleep(1200);
  check('an address no app here opens: only its scheme in the log', /refused[^\n]*odd-scheme:/.test(run.log()) && !run.log().includes('secretword'),
    (run.log().match(/[^\n]*secretword[^\n]*/) || [''])[0]);
  c.close();
  c = await open(`${B}/video`);
  await tap(c, 100, 100);
  const said = await wait(() => /tap on player/.test(run.log()), 8000);
  check('a tap on a video: logged without the page\'s labels', said && !run.log().includes('labelword'), (run.log().match(/tap on player[^\n]*/) || ['not logged'])[0]);
  c.close();

  // ---- notifications: allowed here, for this run
  c = await open(`${B}/notes`);
  await allow(c);
  await evalIn(c, 'note(20); true');
  await wait(() => heard('notify').length >= 20);
  await sleep(300);
  const notes = heard('notify').map((o) => o.id), closed = heard('notify-close').map((o) => o.id);
  check('a site\'s 20 notifications: the newest 15 stay, the others are taken away', notes.length === 20 && closed.join() === notes.slice(0, 5).join(), `${notes.length} shown, ${closed.length} closed`);
  c.close();

  // ---- downloads in Sailfish's Transfers
  const get = async (f) => {
    const x = await open(`${B}/get`);
    await tap(x, 200, 300);
    await evalIn(x, `location.href = '/${f}.bin'; true`);
    await sleep(900);
    x.close();
  };
  await get('normal');
  await tab('newPrivate');
  await get('private');
  const xfer = heard('xfer-new').map((o) => o.name).join();
  check('a private tab\'s download isn\'t in Sailfish\'s Transfers', xfer === 'normal.bin' && n('/private.bin') === 1, `told of ${xfer}`);

}

async function part2() {
  // ---- where a PDF was read to
  const pdfAt = async () => {
    await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${B}/book.pdf' }); true`);
    const t = await wait(async () => (await list()).find((x) => /pdf/.test(x.url) && x.url.includes('viewer')), 6000);
    const x = connect(t.webSocketDebuggerUrl);
    await x.ready;
    await wait(() => evalIn(x, 'document.documentElement.scrollHeight > innerHeight * 2'), 5000);
    await sleep(500);
    return x;
  };
  await tab('newPrivate');
  let c = await pdfAt();
  await evalIn(c, 'scrollTo(0, 1e6); true');
  await sleep(1200);
  const down = await evalIn(c, 'scrollY');
  c.close();

  // ---- the reader view in a private tab, then in a normal one
  await open(`${A}/story`).then((x) => x.close());
  const one0 = n('/one.png'), ad0 = n('/ad/img/x.png'), in0 = n('/inside.png');
  c = await reader();
  await sleep(1500);
  const priv1 = n('/one.png') - one0;
  check('the reader view: pictures an ad list blocks aren\'t asked for', !!c && n('/ad/img/x.png') === ad0 && priv1 === 1, `${n('/ad/img/x.png') - ad0} blocked ones, ${priv1} others`);
  check('... nor any from the phone itself or the local network', n('/inside.png') === in0, `${n('/inside.png') - in0} asked for`);
  if (c) c.close();
  await tab('close');
  await wait(() => bar('!st.active.priv'));
  c = await pdfAt();
  check('a private tab\'s place in a PDF isn\'t remembered for others', down > 500 && (await evalIn(c, 'scrollY')) < 300, `left at ${down}, now at ${await evalIn(c, 'scrollY')}`);
  c.close();
  await open(`${A}/story`).then((x) => x.close());
  const one1 = n('/one.png'), two1 = n('/two.png');
  c = await reader();
  await sleep(1500);
  check('... its pictures aren\'t in the cache of a private tab\'s article', n('/one.png') === one1 + 1, `${n('/one.png') - one1} asked for`);
  const cookies = [...seen['/two.png'].slice(two1), ...seen['/one.png'].slice(one1)].filter((x) => x.cookie).length;
  if (c) c.close();
  await bar(`api.send('menu', { a: 'reader' }); true`);   // closes it
  await sleep(500);
  const at = n('/two.png');
  c = await reader();
  await sleep(1200);
  check('... and are asked for without cookies', cookies === 0 && seen['/two.png'].slice(at).every((x) => !x.cookie), JSON.stringify(seen['/two.png'].slice(two1)));
  if (c) c.close();

  // ---- its links, and the page it is over
  await open(`${A}/links`).then((x) => x.close());
  c = await reader();
  if (c)
    await evalIn(c, `document.querySelector('#body a').click(); true`).catch(() => {});
  await wait(() => n('/target') > 0);
  const to = (seen['/target'] || [{}])[0];
  check('a link in the reader view isn\'t the user\'s own typing to its site', to.site === 'cross-site' && !/strict/.test(to.cookie), JSON.stringify(to));
  await open(`${A}/links`).then((x) => x.close());
  await bar(`api.send('menu', { a: 'reader' }); api.send('nav', { a: 'go', url: '${B}/slow' }); true`);
  await wait(() => bar(`st.active.url.endsWith('/slow') && !st.active.loading`), 6000);
  await sleep(800);
  check('an article still being read as the page is left doesn\'t open over the next', !(await list()).some((t) => t.url.endsWith('ui/reader.html')));

}

async function part3() {
  // ---- quitting with a private tab's notification out
  await tab('newPrivate');
  const c = await open(`${B}/notes`);
  await allow(c);
  const before = heard('notify').length;
  await evalIn(c, 'note(1); true');
  await wait(() => heard('notify').length > before);
  const mine = heard('notify').slice(before).map((o) => o.id);
  c.close();
  await quit();
  await sleep(300);
  check('quitting takes a private tab\'s notification away', mine.length === 1 && heard('notify-close').some((o) => o.id === mine[0]), `${mine.length} shown`);
}

let code = 1;
try {
  await start();
  await ({ 1: part1, 2: part2, 3: part3 })[part]();
  code = good === all ? 0 : 1;
} catch (e) {
  console.log(`FAIL the test stopped: ${e.stack}`);
  all++;
}
console.log(`${good}/${all} checks passed`);
if (process.env.TRACETEST_LOG)
  console.log(logs + run.log());
run.child.kill('SIGKILL');
process.exit(code);
