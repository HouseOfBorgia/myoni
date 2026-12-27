// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// faketap.mjs -- on the PC: what a page gets without a finished tap of the
// user's, or more than once for one: other apps opened, the share sheet,
// downloads, the keyboard, the user's clipboard. Scrolling is no tap, and
// neither are events the page makes itself.
//
//   node tools/faketap.mjs <electron> <app dir> <out dir>
//
// One line per check ("ok" / "FAIL").
import http from 'node:http';
import { mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn, tap } from './cdp.mjs';
import { standIn } from './standin.mjs';

const [electron, appDir, out] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/faketap.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
const PORT = Number(process.env.FAKETAP_PORT) || 9601;
let good = 0, all = 0;
const check = (name, ok, detail = '') => { all++; good += ok ? 1 : 0; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); };

const css = 'position:absolute;left:20px;top:20px;width:300px;height:44px';
const PAGES = {
  '/call': '<body style="height:5000px;margin:0"><script>let n=0;window.go=()=>setInterval(()=>{location.href="tel:"+(++n)},1200)</script>',
  '/share': `<body style="margin:0"><button id=b style="${css}">Share</button><script>window.r=[];const s=(t)=>navigator.share({text:t}).then(()=>r.push('ok'),(e)=>r.push(e.name));b.onclick=()=>{s('one');setTimeout(()=>s('two'),1500);setTimeout(()=>s('three'),3000)}</script>`,
  '/again': '<body><script>setTimeout(()=>{location.href="/again.bin"},200);setTimeout(()=>location.reload(),1100)</script>',
  '/keyboard': `<body><input id=f style="${css}"><script>setInterval(()=>{f.focus();for(const t of ['pointerdown','pointerup'])f.dispatchEvent(new PointerEvent(t,{bubbles:true,composed:true}))},200)</script>`,
  '/hold': `<body style="margin:0"><p id=a style="margin:0;font-size:30px">Words the user never selected</p><script>
    window.hold=()=>{const t=new Touch({identifier:1,target:a,clientX:60,clientY:20});a.dispatchEvent(new TouchEvent('touchstart',{bubbles:true,composed:true,cancelable:true,touches:[t],targetTouches:[t],changedTouches:[t]}));
    setTimeout(()=>a.dispatchEvent(new TouchEvent('touchend',{bubbles:true,composed:true,cancelable:true,touches:[],targetTouches:[],changedTouches:[t]})),900)}</script>`,
  '/shown': `<body><input id=f type=password name=x value="shownmark" style="${css}">`,
  '/twice': `<body style="margin:0"><button id=b style="${css}">Two</button><script>b.onclick=()=>{for(const d of ['a','b']){const l=document.createElement('a');l.href='/'+d+'/same.bin';l.download='';document.body.append(l);l.click()}}</script>`,
};
const server = http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  if (p.endsWith('.bin')) {
    r.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${p.split('/').pop()}"`, 'content-length': 2000 });
    r.write(p[1].repeat(1000));
    return setTimeout(() => r.end(p[1].repeat(1000)), p === '/again.bin' ? 0 : 1500);
  }
  r.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  r.end(`<!doctype html><title>${p}</title><meta name=viewport content="width=device-width">${PAGES[p] || ''}`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const DL = join(out, 'Downloads');
mkdirSync(DL, { recursive: true });
const helper = standIn(electron, out);
const run = launch(helper.exe, appDir, out, `${base}/start`, Object.assign({ SFE_APP_DIR: appDir, MYONI_TEST_OPEN: '1' }, helper.env), PORT);
const wait = async (fn, ms = 5000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(80); } };
let code = 1;
try {
  const barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  const bar = (x) => evalIn(barC, x);
  const list = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  const go = async (path) => {
    await bar(`api.send('nav', ${JSON.stringify({ a: 'go', url: base + path })}); true`);
    const t = await wait(async () => (await list()).find((x) => x.type === 'page' && x.url === base + path), 8000);
    const c = connect(t.webSocketDebuggerUrl);
    await c.ready;
    await sleep(600);
    return c;
  };
  const touch = (c, type, x, y) => c.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const scroll = async (c) => {
    await touch(c, 'touchStart', 100, 500);
    for (let i = 1; i <= 12; i++) { await touch(c, 'touchMove', 100, 500 - i * 15); await sleep(16); }
    await touch(c, 'touchEnd');
  };
  const calls = () => (run.log().match(/outside \(test\): tel:/g) || []).length;
  await wait(async () => (await list()).some((t) => t.url === `${base}/start`), 10000);
  await sleep(1000);

  // ---- another app
  let c = await go('/call');
  await scroll(c);
  await evalIn(c, 'go(); true');
  await sleep(3000);
  check('scrolling a page lets it open no other app', calls() === 0 && (await evalIn(c, 'scrollY')) > 0, `${calls()} opened, scrolled ${await evalIn(c, 'scrollY')}`);
  await tap(c, 100, 200);
  await sleep(4200);
  check('... a tap does, once', calls() === 1, `${calls()} opened`);
  c.close();

  // ---- the share sheet
  c = await go('/share');
  await tap(c, 100, 40);
  await sleep(3800);
  const sheets = helper.heard().filter((o) => o.op === 'share');
  check('the share sheet: once for a tap', sheets.length === 1 && sheets[0].text === 'one', `${sheets.length} asked for, the page told ${await evalIn(c, 'r.join()')}`);
  c.close();

  // ---- the keyboard
  c = await go('/keyboard');
  const fields = () => helper.heard().filter((o) => o.op === 'focus');
  await sleep(1200);
  const n0 = fields().length;
  await tap(c, 100, 40);
  await wait(() => fields().length > n0);
  check('a page\'s own events open no keyboard, a tap in the field does', n0 === 0 && fields().length > 0, `${n0} times by itself, ${fields().length} after a tap`);
  c.close();

  // ---- a password shown before its field was ever used
  c = await go('/shown');
  await evalIn(c, `f.type = 'text'; true`);
  const n1 = fields().length;
  await tap(c, 100, 40);
  await wait(() => fields().length > n1);
  await sleep(300);
  const f1 = fields().slice(n1);
  check('a password shown before its field had the focus isn\'t sent to the keyboard',
    f1.length > 0 && f1.every((o) => o.kind === 'password') && !JSON.stringify(helper.heard()).includes('shownmark'), JSON.stringify(f1.slice(0, 2)));
  c.close();

  // ---- the clipboard
  c = await go('/hold');
  await evalIn(c, 'hold(); true');
  await sleep(1500);
  const copied = /selection copied/.test(run.log());
  check('a page copies nothing by pretending a finger is held on it', !copied);
  c.close();

  // ---- downloads
  c = await go('/twice');
  await tap(c, 100, 40);
  await wait(() => readdirSync(DL).length >= 2, 4000);
  await sleep(1800);
  const same = readdirSync(DL).filter((f) => f.startsWith('same')).sort();
  check('two downloads of one name at once get a file each', same.join() === 'same (1).bin,same.bin', same.join());
  c.close();
  await sleep(5000 - 3000);   // (the tap is over)
  c = await go('/again');
  await sleep(6500);
  const got = readdirSync(DL).filter((f) => f.startsWith('again'));
  check('a page that loads itself again and again downloads one file', got.length === 1, `${got.length} files`);
  c.close();
  code = good === all ? 0 : 1;
} catch (e) {
  console.log(`FAIL the test stopped: ${e.stack}`);
  all++;
}
console.log(`${good}/${all} checks passed`);
if (process.env.FAKETAP_LOG)
  console.log(run.log());
run.child.kill('SIGKILL');
process.exit(code);
