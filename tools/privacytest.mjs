// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// privacytest.mjs -- on the PC: what Myoni leaves on disk and in its log of a
// visit. Marker words in addresses, titles, cookies, storage, typed text and
// downloads, on made-up hosts; then every file Myoni wrote is searched for
// them: after private tabs, after "Clear history" and "Clear cookies and site
// data", and after a kill with a private tab open.
//
//   node tools/privacytest.mjs <electron> <app dir> <out dir>
//
// One line per check, with the files that hold what shouldn't. Development only.
import http from 'node:http';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { sleep, launch, targets, connect, evalIn, tap } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
// Chromium's logging as on the phone: the flags of the runtime's start and of
// Myoni's (--log-level), read from the scripts themselves
const script = (f) => readFileSync(join(appDir, '..', f), 'utf8');
const LOGGING = [/--enable-logging=\w+/.exec(script('runtime/sfe-run.sh'))[0], ...(script('tools/myoni-app.sh').match(/set -- (--log-level=\d)/) || []).slice(1),
  '--disable-background-networking'];
const PORT = 9511;
let n = 0, bad = 0, P = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWkFEgAAAABJRU5ErkJggg==', 'base64');

// A visit of kind k ('plain', 'priv', 'killed'): every place a word can come from.
const words = (k) => ({ host: `${k}hostmark.test`, path: `${k}pathmark`, title: `${k}titlemark`, body: `${k}bodymark`, typed: `${k}typedmark`,
  cookie: `${k}cookiemark`, store: `${k}storemark`, query: `${k}querymark`, file: `${k}filemark`, search: `${k}searchmark` });
const server = http.createServer((q, r) => {
  const u = new URL(q.url, 'http://x');
  const k = (/^\/(\w+?)pathmark/.exec(u.pathname) || [])[1];
  if (u.pathname.endsWith('.png')) { r.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'max-age=3600' }); return r.end(PNG); }
  if (u.pathname.endsWith('.bin')) { r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' }); return r.end('x'.repeat(100)); }
  if (!k) { r.writeHead(200, { 'content-type': 'text/html' }); return r.end('<!doctype html><title>s</title>'); }
  const w = words(k);
  r.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'max-age=3600', 'set-cookie': `c=${w.cookie}; Max-Age=3600` });
  r.end(`<!doctype html><title>${w.title}</title><meta name=viewport content="width=device-width"><link rel=icon href="/${w.path}.png"><body>
<input id=f style="position:absolute;left:20px;top:20px;width:300px;height:44px"><p style="margin-top:100px">${w.body}</p>
<a id=dl href="/${w.file}.bin" style="position:absolute;left:20px;top:200px;width:300px;height:44px;background:#ccc">get</a>
<script>localStorage.setItem('k','${w.store}');indexedDB.open('${w.store}');caches&&caches.open('${w.store}').then((c)=>c.add(location.href));
console.log(location.href, '${w.body}');console.warn(location.href);console.error(location.href);setTimeout(()=>{throw new Error(location.href)});Promise.reject(location.href)</script>
<img src="http://${w.host}:1/${w.path}.gif"><iframe src="file:///${w.path}"></iframe>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
P = server.address().port;
const url = (k) => { const w = words(k); return `http://${w.host}:${P}/${w.path}?q=${w.query}`; };

mkdirSync(join(out, 'Downloads'), { recursive: true });
let run, barC, logs = '';
const bar = (js) => evalIn(barC, js);
const wait = async (fn, ms = 6000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
const list = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json());
async function start() {
  run = launch(electron, appDir, out, 'about:blank', { SFE_APP_DIR: appDir, MYONI_LOG_SITES: '0' }, PORT, [],
    [`--host-resolver-rules=MAP *hostmark.test 127.0.0.1`, ...LOGGING]);
  barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await sleep(800);
}
async function stop(signal) {
  if (signal) run.child.kill(signal);
  else await bar(`setTimeout(() => api.send('menu', { a: 'quit' }), 100); true`);
  await wait(() => run.child.exitCode !== null || run.child.signalCode !== null, 8000);
  logs += run.log();
  await sleep(500);
}
async function visit(k) {
  const w = words(k);
  await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${url(k)}' }); true`);
  let c;
  const up = await wait(async () => {
    const t = (await list()).find((x) => x.type === 'page' && x.url === url(k));
    if (!t) return false;
    c = connect(t.webSocketDebuggerUrl);
    await c.ready;
    return evalIn(c, 'document.readyState === "complete"');
  });
  if (!up) throw new Error(`the page of ${k} did not load`);
  await sleep(500);
  await evalIn(c, 'f.focus(); true');
  await c.send('Input.insertText', { text: w.typed });
  await tap(c, 100, 220);   // the download
  await sleep(1500);
  c.close();
}
// which files hold a word
function files(word) {
  const need = [Buffer.from(word), Buffer.from(word, 'utf16le')];
  const hits = [];
  const walk = (d) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (p === join(out, 'Downloads')) continue;   // (the file the user asked for)
      if (f.isDirectory()) walk(p);
      else if (f.isFile()) { const b = readFileSync(p); if (need.some((x) => b.includes(x)) || need.some((x) => Buffer.from(f.name).includes(x))) hits.push(relative(out, p)); }
    }
  };
  walk(out);
  return hits;
}
function nowhere(k, what, also = []) {
  const found = {};
  for (const [name, word] of Object.entries(words(k))) {
    if (also.includes(name)) continue;
    for (const f of files(word)) (found[f] = found[f] || []).push(name);
  }
  check(what, !Object.keys(found).length, Object.entries(found).map(([f, l]) => `\n       ${f}  (${l.join(' ')})`).join(''));
}
const logNames = (k) => Object.entries(words(k)).filter(([, w]) => logs.includes(w)).map(([name]) => name);

try {
  await start();
  await bar(`api.send('do', { a: 'set', key: 'httpsUpgrade', value: false }); api.send('do', { a: 'set', key: 'search', value: 'http://searchhostmark.test:${P}/s?q=%s' }); true`);
  await visit('plain');
  await bar(`api.send('tab', { a: 'newPrivate' }); true`);
  await sleep(800);
  await visit('priv');
  await bar(`api.send('nav', { a: 'go', url: '${words('priv').search} words' }); true`);
  await sleep(1500);
  await bar(`api.send('tab', { a: 'close' }); true`);
  await sleep(1500);
  await stop();
  check('(the marks reach the disk: a normal visit is kept)', files(words('plain').path).length > 0, 'none');
  check('(the private visit happened: its download is there)', readdirSync(join(out, 'Downloads')).includes('privfilemark.bin'), readdirSync(join(out, 'Downloads')).join());
  nowhere('priv', 'a private tab: nothing of it on disk');
  check('the log: nothing of any visit', !logNames('plain').length && !logNames('priv').length, `plain: ${logNames('plain')}; priv: ${logNames('priv')}`);

  await start();
  await bar(`api.send('do', { a: 'clear', what: 'history' }); api.send('do', { a: 'clear', what: 'data' }); true`);
  await sleep(2500);
  await bar(`api.send('nav', { a: 'go', url: 'about:blank' }); true`);
  await sleep(500);
  await stop();
  await start();   // (Chromium's bounce-tracking journal goes at a start)
  await stop();
  nowhere('plain', 'after "Clear history" and "Clear cookies and site data": nothing of the visit');

  await start();
  await bar(`api.send('tab', { a: 'newPrivate' }); true`);
  await sleep(800);
  await visit('killed');
  await stop('SIGKILL');
  nowhere('killed', 'killed with a private tab open: nothing of it on disk');
} catch (e) {
  check('the test itself', false, e.stack);
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
