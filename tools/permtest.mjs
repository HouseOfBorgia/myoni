// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// permtest.mjs -- who gets a site's permissions (main/perms.js, geo.js,
// notify.js) on the PC: a sandboxed frame isn't the site whose address it
// has, a page inside another site's asks for itself there, and what is taken
// back in Settings ends at once. Two sites: localhost (A) and 127.0.0.1 (B).
//
//   node tools/permtest.mjs <electron> <app dir> <out dir>
//
// One line per check ("ok" / "FAIL").
import http from 'node:http';
import { sleep, launch, targets, connect, evalIn, tap } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/permtest.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
const PORT = Number(process.env.PERMTEST_PORT) || 9581;
let good = 0, all = 0;
const check = (name, ok, detail = '') => {
  all++;
  good += ok ? 1 : 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};

// ---- the two sites. A page tells its results to the top page (window.got).
const say = (x) => `top.postMessage(${x},'*')`;
const use = (what) => `navigator.mediaDevices.getUserMedia({${what}:true}).then(s=>{window.cam=s;${say("'camera ok'")}},e=>${say("'camera '+e.name")})`;
const PAGES = {
  '/blank': () => '',
  '/video': () => `<script>${use('video')}</script>`,
  '/audio': () => `<script>${use('audio')}</script>`,
  '/geo': () => `<script>navigator.geolocation.getCurrentPosition(()=>${say("'geo ok'")},e=>${say("'geo error '+e.code")},{maximumAge:600000})</script>`,
  '/watch': (q) => `<script>window.n=0;navigator.geolocation.watchPosition(()=>{window.n++},()=>{window.n=-1},{enableHighAccuracy:${q.has('high')}})</script>`,
  '/ask-note': () => `<script>Notification.requestPermission().then(p=>${say("'note '+p")})</script>`,
  '/note': () => `<script>const n=new Notification('x',{body:'y'});n.onshow=()=>${say("'note show'")};n.onerror=()=>${say("'note error'")}</script>`,
  '/confirm': () => `<script>${say("'confirm '+confirm('Sign in again?')")}</script>`,
  '/share': () => `<body style="margin:0"><button style="width:300px;height:140px" onclick="navigator.share({text:'hello'}).then(()=>${say("'share ok'")},e=>${say("'share '+e.name")})">x</button>`,
  '/read': () => `<article><h1>Long article</h1>${Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i}. ${'The quick brown fox jumps over the lazy dog, again and again. '.repeat(6)}</p>`).join('')}</article>`,
};
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams;
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  const head = '<!doctype html><title>perm</title><meta name=viewport content="width=device-width"><script>window.got=[];addEventListener("message",e=>got.push(e.data))</script>';
  if (u.pathname === '/frame')   // ?src=...&box=<sandbox flags>&allow=...
    return res.end(`${head}<body style="margin:0"><iframe style="border:0;width:320px;height:200px" ${q.has('box') ? `sandbox="${q.get('box')}"` : ''} allow="${q.get('allow') || ''}" src="${q.get('src')}"></iframe>`);
  res.end(head + (PAGES[u.pathname] ? PAGES[u.pathname](q) : ''));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const A = `http://localhost:${server.address().port}`, B = `http://127.0.0.1:${server.address().port}`;
const frame = (src, o) => `${A}/frame?${new URLSearchParams({ src, ...o })}`;

const run = launch(electron, appDir, out, `${A}/blank`, { SFE_APP_DIR: appDir, MYONI_FAKE_LOC: '60.17,24.94,15' }, PORT, [],
  ['--use-fake-device-for-media-stream']);
const waitFor = async (fn, ms = 5000) => {
  for (const t0 = Date.now(); ;) {
    let v;
    try { v = await fn(); } catch (e) { v = null; }
    if (v || Date.now() - t0 > ms)
      return v;
    await sleep(80);
  }
};
const barT = (await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html'));
const barC = connect(barT.webSocketDebuggerUrl);
await barC.ready;
const bar = (x) => evalIn(barC, x);
const list = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
let page = null;
// opens an address (in the shown tab, or a new one) and connects to its page
const go = async (url, how = 'go') => {
  if (page && how === 'go')
    page.close();
  const before = new Set((await list()).filter((t) => t.url === url).map((t) => t.id));
  if (how === 'new') {
    await bar(`api.send('tab', { a: 'new' }); true`);
    await sleep(600);
  }
  await bar(`api.send('nav', ${JSON.stringify({ a: 'go', url })}); true`);
  const t = await waitFor(async () => (await list()).find((x) => x.type === 'page' && x.url === url && (how === 'go' || !before.has(x.id))), 8000);
  if (!t)
    throw new Error(`${url} didn't open`);
  page = connect(t.webSocketDebuggerUrl);
  await page.ready;
  return page;
};
const asked = (ms = 3000) => waitFor(() => bar(`mode === 'prompt' && $('prompttext').textContent`), ms);
const answer = async (yes) => { await sleep(600); await bar(`$('${yes ? 'promptyes' : 'promptno'}').click(); true`); await waitFor(() => bar(`mode !== 'prompt'`)); };
const got = (n = 1, ms = 4000) => waitFor(async () => { const l = await evalIn(page, 'window.got'); return l && l.length >= n && l.join(','); }, ms);
const forget = (origin, perm) => bar(`api.send('do', { a: 'permReset', origin: ${JSON.stringify(origin)}, perm: '${perm}' }); true`);

let code = 1;
try {
  await waitFor(async () => (await list()).some((t) => t.url === `${A}/blank`), 10000);
  await sleep(1500);

  // ---- ordinary use: A is allowed the location and notifications
  await go(`${A}/geo`);
  let q = await asked();
  await answer(true);
  check('a page asks for the location and gets it', /^Allow localhost to use your location\?$/.test(q) && (await got()) === 'geo ok', String(q));
  await go(`${A}/ask-note`);
  await asked();
  await answer(true);
  await go(`${A}/note`);
  check('a page allowed to shows a notification', (await got()) === 'note show');
  await go(frame(`${A}/geo`, {}));
  check('a frame of the same site gets the location, not asked again', (await got()) === 'geo ok');

  // ---- a sandboxed frame has A's address, not its rights
  const box = { box: 'allow-scripts allow-modals', allow: 'geolocation; camera; web-share' };
  await go(frame(`${A}/geo`, box));
  let r = await got();
  check('a sandboxed frame doesn\'t get the site\'s location', r === 'geo error 1', String(r));
  await go(frame(`${A}/note`, box));
  r = await got();
  check('a sandboxed frame shows no notification as the site', r === 'note error', String(r));
  await go(frame(`${A}/confirm`, box));
  r = await got(1, 2500);
  check('a sandboxed frame\'s confirm() isn\'t shown with the site\'s name', r === 'confirm false' && (await bar('mode')) !== 'prompt', `${r}, toolbar: ${await bar('mode')}`);
  if ((await bar('mode')) === 'prompt')
    await answer(false);
  await go(frame(`${A}/share`, {}));
  await sleep(500);
  await tap(page, 100, 60);
  r = await got();
  check('a frame of the same site may share', r === 'share ok', String(r));
  await sleep(1100);
  await go(frame(`${A}/share`, box));
  await sleep(500);
  await tap(page, 100, 60);
  r = await got();
  check('a sandboxed frame may not', r === 'share NotAllowedError', String(r));

  // ---- B, allowed the camera as a page, inside A
  await go(`${B}/video`);
  await asked();
  await answer(true);
  check('B gets the camera as a page', (await got()) === 'camera ok');
  await go(frame(`${B}/video`, { allow: 'camera' }));
  q = await asked(2500);
  check('B inside A asks again, naming both', q === 'Allow 127.0.0.1 to use your camera on localhost?', String(q));
  if (q)
    await answer(false);
  r = await got();
  check('... and a no holds there', r === 'camera NotAllowedError', String(r));
  await go(`${B}/video`);
  check('... while B keeps its own yes', (await got()) === 'camera ok');
  await go(frame(`${B}/audio`, { allow: 'microphone' }));
  q = await asked();
  await answer(true);
  check('B inside A can be allowed', (await got()) === 'camera ok', String(q));
  await go(`${B}/audio`);
  q = await asked();
  check('... which doesn\'t count for B as a page', !!q, String(q));
  await answer(false);
  await go(frame(`${B}/note`, {}));
  r = await got();
  check('a frame of another site shows no notification', r === 'note error', String(r));

  // ---- taken back
  await go(`${B}/video`);
  await got();
  await evalIn(page, 'window.mark = 1');
  await forget(A, 'notifications');
  await sleep(1200);
  check('another site\'s answer taken back: the camera page stays', (await evalIn(page, 'window.mark')) === 1);
  await forget(B, 'camera');
  check('the camera taken back: its page lost it', await waitFor(async () => (await evalIn(page, 'window.mark')) === undefined, 4000));
  check('... and asks again', !!(await asked()));
  await answer(false);

  const watcher = await go(`${A}/watch`);
  await waitFor(async () => (await evalIn(watcher, 'window.n')) > 0);
  await sleep(500);   // (the last position, then the first new one)
  const n0 = await evalIn(watcher, 'window.n');
  await forget(A, 'location');
  await sleep(300);
  // B's watch (GPS: positioning starts anew) brings the next position
  await go(`${B}/watch?high`, 'new');
  await asked();
  await answer(true);
  const nB = await waitFor(async () => (await evalIn(page, 'window.n')) > 0);
  await sleep(500);
  const n1 = await evalIn(watcher, 'window.n');
  check('the location taken back: the page watching it gets no more', n0 > 0 && nB === true && n1 === n0, `${n0} before, ${n1} after`);

  // ---- the reader view asks for nothing, and would get nothing
  await go(`${A}/read`);
  await sleep(700);
  await bar(`api.send('menu', { a: 'reader' }); true`);
  const rt = await waitFor(async () => (await list()).find((t) => t.url.endsWith('reader.html')), 5000);
  if (rt) {
    const rc = connect(rt.webSocketDebuggerUrl);
    await rc.ready;
    r = await evalIn(rc, `navigator.mediaDevices ? navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'camera ok', (e) => e.name) : 'none'`);
  } else {
    r = 'no reader view';
  }
  check('the reader view gets no camera', r === 'none' || r === 'NotAllowedError', String(r));
  code = good === all ? 0 : 1;
} catch (e) {
  console.log(`FAIL the test stopped: ${e.stack}`);
  all++;
}
console.log(`${good}/${all} checks passed`);
if (process.env.PERMTEST_LOG)
  console.log(run.log());
run.child.kill('SIGKILL');
process.exit(code);
