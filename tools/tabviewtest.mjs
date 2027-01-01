// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// tabviewtest.mjs -- 0.5.4 on the PC, against local pages: a cover closed in
// the tab view (the others glide into its place), recently closed tabs, the
// Back button's list of pages and its hiding, "Sites may ask to send
// notifications", the reader view's own address, and the installed Myoni's
// refusal of Chromium's debugging switches.
//
//   node tools/tabviewtest.mjs <electron> <app dir> <out dir>
//
// One line per check ("ok" / "FAIL"), pictures of the bar in <out dir>.
import http from 'node:http';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { sleep, launch, targets, connect, evalIn, tap, shot } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/tabviewtest.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
const PORT = Number(process.env.TABVIEWTEST_PORT) || 9691;
let good = 0, all = 0;
const check = (name, ok, detail = '') => {
  all++;
  good += ok ? 1 : 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};
const waitFor = async (fn, ms = 5000) => {
  for (const t0 = Date.now(); ;) {
    let v;
    try { v = await fn(); } catch (e) { v = null; }
    if (v || Date.now() - t0 > ms)
      return v;
    await sleep(60);
  }
};

const words = 'The quick brown fox jumps over the lazy dog, again and again, so there is text enough. ';
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  res.setHeader('content-type', 'text/html; charset=utf-8');
  const n = u.pathname.slice(1);
  if (n === 'article')
    return res.end(`<title>Article</title><article><h1>Headline</h1>${`<p>${words.repeat(5)}</p>`.repeat(8)}<p><img src="/pic.svg"></p></article>`);
  if (n === 'pic.svg') {
    res.setHeader('content-type', 'image/svg+xml');
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="red"/></svg>');
  }
  if (n === 'link')
    return res.end('<title>Opener</title><body style="margin:0"><a target=_blank href="/opened" style="display:block;width:300px;height:140px;background:#ccc">x</a>');
  const hue = (parseInt(n.replace(/\D/g, ''), 10) || 0) * 47 % 360;
  res.end(`<!doctype html><title>Page ${n}</title><meta name=viewport content="width=device-width">
    <body style="margin:0;background:hsl(${hue} 60% 70%);font:28px sans-serif"><h1>Page ${n}</h1><div style="height:3000px"></div>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const run = launch(electron, appDir, out, `${base}/p1`, { SFE_APP_DIR: appDir, MYONI_VERBOSE: '1' }, PORT);
const list = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
let code = 1;
try {
  const barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  const bar = (x) => evalIn(barC, x);
  const pic = (name) => shot(barC, join(out, `${name}.png`), false);
  const page = async (path) => {
    const t = await waitFor(async () => (await list()).find((x) => x.type === 'page' && x.url === base + path));
    const c = connect(t.webSocketDebuggerUrl);
    await c.ready;
    return c;
  };
  const go = async (path) => {
    await bar(`api.send('nav', { a: 'go', url: '${base}${path}' }); true`);
    await waitFor(() => bar(`st.active.url === '${base}${path}' && !st.active.loading`));
    await sleep(250);
  };
  const newTab = async (path) => {
    const n = await bar('st.tabs');
    await bar(`api.send('tab', { a: 'new' }); true`);
    await waitFor(() => bar(`st.tabs === ${n + 1}`));
    await sleep(150);
    await bar(`setMode('bar', true); true`);
    await go(path);
  };
  const openGrid = async (n) => {
    await bar('openGrid(); true');
    await waitFor(() => bar(`$('cardsin').querySelectorAll('.tile').length === ${n}`));
    await sleep(500);
  };
  const names = () => bar(`[...$('cardsin').querySelectorAll('.tile .ctitle')].map((e) => e.textContent.replace('Page ', '')).join()`);
  await waitFor(() => bar(`st && st.active.url === '${base}/p1' && !st.active.loading`));
  await sleep(500);

  // ---- the Back button: there only when there is a page to go back to
  await bar(`setMode('bar', true); true`);
  await sleep(300);
  const backLook = () => bar(`(() => { const s = getComputedStyle($('back')); return s.visibility + ' ' + Math.round($('back').getBoundingClientRect().width) + ' name at ' + Math.round($('sitein').getBoundingClientRect().left); })()`);
  const b0 = await backLook();
  await pic('back-hidden');
  await go('/p2');
  await go('/p3');
  await sleep(300);
  const b1 = await backLook();
  await pic('back-shown');
  check('no Back button on a tab\'s first page, one on the next', /^hidden/.test(b0) && /^visible/.test(b1), `${b0}; ${b1}`);

  // ---- Back held: the tab's pages
  const backAt = JSON.parse(await bar(`JSON.stringify((() => { const b = $('back').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })())`));
  const hold = async () => {
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: backAt[0], y: backAt[1] }] });
    await sleep(950);
    await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(() => bar(`mode === 'menu'`), 1500);
    await sleep(450);   // (let go, it stays open)
    return bar(`mode !== 'menu' ? 'closed again' : [...$('menulist').querySelectorAll('button')].map((b) => b.querySelector('.mlabel').textContent + (b.classList.contains('lit') ? '*' : '')).join()`);
  };
  const rows = await hold();
  await pic('back-held');
  check('Back held lists the tab\'s pages, the shown one marked, and goes nowhere', rows === 'Page p3*,Page p2,Page p1' && await bar(`st.active.url === '${base}/p3'`), rows);
  await bar(`$('menulist').querySelectorAll('button')[2].click(); true`);
  await sleep(300);
  check('... a tap on one goes to it', await waitFor(() => bar(`st.active.url === '${base}/p1' && st.active.canFwd && !st.active.canBack`), 3000), await bar('st.active.url'));
  await go('/p1b');
  await bar(`nav('back'); true`);
  await waitFor(() => bar(`st.active.url === '${base}/p1'`));

  // a link's tab: its opener is the last row
  await newTab('/link');
  let c = await page('/link');
  await tap(c, 100, 60);
  await waitFor(() => bar(`st.active.url === '${base}/opened'`));
  await sleep(400);
  const rows2 = await hold();
  check('... from a tab a link opened, the tab it came from too', rows2 === 'Page opened*,Opener', rows2);
  const nTabs = await bar('st.tabs');
  await bar(`[...$('menulist').querySelectorAll('button')].pop().click(); true`);
  check('... which closes this one', await waitFor(() => bar(`st.active.url === '${base}/link' && st.tabs === ${nTabs - 1}`), 3000));
  c.close();

  // ---- a cover closed: six tabs, three across
  for (const n of [3, 4, 5, 6])
    await newTab(`/p${n}`);
  await bar(`setMode('bar', true); true`);
  await openGrid(6);   // p1, link, p3 .. p6
  const order = await names();
  const middle = await bar(`(() => {
    const tiles = [...$('tiles').querySelectorAll('.tile')];
    window.keep = tiles.slice();
    const at = (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
    window.rec = [];
    const t0 = performance.now(), mark = tiles.findIndex((t) => t.classList.contains('active'));
    const tick = () => {
      const t = performance.now() - t0;
      window.rec.push({ t, at: tiles.map((e) => e.isConnected ? at(e) : null), op: +getComputedStyle(tiles[1]).opacity,
                        active: [...$('tiles').querySelectorAll('.tile.active')].map((e) => tiles.indexOf(e)).join(), w: tiles[5].getBoundingClientRect().width });
      if (t < 1100) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    tiles[1].querySelector('.cx').click();
    return mark;
  })()`);
  await sleep(330);
  await pic('closing');
  await waitFor(() => bar('window.rec[window.rec.length - 1].t >= 1100'), 4000);
  const rec = JSON.parse(await bar('JSON.stringify(window.rec)'));
  // the farthest any other cover went between two pictures, against its whole way
  let step = 0, way = 0, gap = 0;
  for (const i of [2, 3, 4, 5]) {
    const p = rec.map((r) => r.at[i]);
    for (let k = 1; k < p.length; k++) {
      const d = p[k] && p[k - 1] ? Math.hypot(p[k][0] - p[k - 1][0], p[k][1] - p[k - 1][1]) : 1e9;
      if (d > step) { step = d; gap = rec[k].t - rec[k - 1].t; }
    }
    way = Math.max(way, Math.hypot(p[p.length - 1][0] - p[0][0], p[p.length - 1][1] - p[0][1]));
  }
  const moving = rec.filter((r, k) => k && r.at[2] && rec[k - 1].at[2] && Math.hypot(r.at[2][0] - rec[k - 1].at[2][0], r.at[2][1] - rec[k - 1].at[2][1]) > 0.3);
  const faded = rec.some((r) => r.op > 0.05 && r.op < 0.95);
  check('a closed cover fades out and the others glide into its place', faded && way > 100 && step < 0.5 * way && moving.length >= 5,
    `farthest way ${Math.round(way)} px, longest step ${Math.round(step)} px in ${Math.round(gap)} ms, ${moving.length} pictures of it`);
  check('... the same covers, none drawn anew; the current tab marked all along',
    await bar(`window.keep.filter((e, i) => i !== 1).every((e) => e.isConnected)`) && rec.every((r) => r.active === String(middle)), `marked ${[...new Set(rec.map((r) => r.active))].join(' / ')}`);
  check('... in the same order', order === 'p1,Opener,p3,p4,p5,p6' && await names() === 'p1,p3,p4,p5,p6', await names());
  await pic('closed');

  // the current one closed, then two at once
  await bar(`$('tiles').querySelector('.tile.active .cx').click(); true`);
  const next = await waitFor(() => bar(`(() => { const a = $('tiles').querySelectorAll('.tile.active:not(.closing)'); return a.length === 1 && a[0].querySelector('.ctitle').textContent; })()`), 1500);
  await sleep(700);
  check('the current tab closed: the next one is marked', next === 'Page p5' && await bar(`+$('tiles').querySelector('.tile.active').dataset.id === st.active.id`), String(next));
  await bar(`(() => { const t = $('tiles').querySelectorAll('.tile'); t[0].querySelector('.cx').click(); setTimeout(() => t[1].querySelector('.cx').click(), 120); })(); true`);
  await sleep(1200);
  const left = await bar(`(() => { const t = [...$('tiles').querySelectorAll('.tile')]; const r = t.map((e) => e.getBoundingClientRect()); return t.length + ' ' + (r[0].y === r[1].y && r[0].width === r[1].width) + ' ' + t.every((e) => !e.getAnimations().length && getComputedStyle(e).opacity === '1'); })()`);
  check('two closed one after the other: the rest in place', left === '2 true true' && await names() === 'p4,p5' && await bar('st.tabs') === 2, `${left}, ${await names()}, ${await bar('st.tabs')} tabs`);

  // ---- recently closed tabs: the pull-down menu, no close mode first
  const u = await bar('unitPx()');
  const pull = async (d) => {
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 700 - 300 }] });
    for (let y = 412; y < 412 + d * u; y += 10) {
      await barC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y }] });
      await sleep(12);
    }
    await barC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 412 + d * u }] });
    const lit = await bar(`(document.querySelector('.pitem.hi') || {}).id || ''`);
    return lit;
  };
  const letGo = () => barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const far = await pull(200);
  await pic('pull-far');
  await barC.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await sleep(400);
  // haptics as Silica's: onto each item, then at the fully open point
  const felt = (from) => (run.log().slice(from).match(/buzz \w+/g) || []).map((x) => x.slice(5)).join();
  let at = run.log().length;
  await pull(290);
  await barC.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await sleep(400);
  const pulled = felt(at);
  check('haptics: a pulled menu\'s items, its end, a closed cover', pulled === 'pulldown_highlight,pulldown_highlight,pulldown_lock' && /buzz close_app/.test(run.log()), pulled);
  const near = await pull(130);
  await pic('pull-near');
  await letGo();
  const listed = await waitFor(() => bar(`panelKind === 'closed' && [...$('panelbody').querySelectorAll('.rowtitle')].map((e) => e.textContent.replace('Page ', '')).join()`), 2000);
  await sleep(300);
  await pic('closed-tabs');
  check('the pull-down menu: Recently closed tabs, and Close all behind it', near === 'closedtabs' && far === 'closeall', `${near}, ${far}`);
  check('... lists them, the last closed first', listed === 'p3,p1,p6,Opener,opened', String(listed));
  // p1 had p1b after it: brought back first, with its Forward
  await bar(`$('panelbody').querySelectorAll('.rowtext')[1].click(); true`);
  await waitFor(() => bar(`st.active.url === '${base}/p1' && !st.active.loading`));
  await sleep(500);
  const p1 = await bar(`[st.active.canFwd, st.active.canBack, st.closed, st.tabs].join()`);
  await openGrid(3);
  check('one tapped comes back where it was, with its pages', p1 === 'true,false,4,3' && await names() === 'p1,p4,p5', `${p1}, ${await names()}`);
  await bar(`setMode('bar', true); true`);
  await bar(`api.send('tab', { a: 'newPrivate' }); true`);
  await sleep(300);
  await bar(`setMode('bar', true); true`);
  await go('/p9');
  await bar(`api.send('tab', { a: 'close' }); true`);
  await waitFor(() => bar('st.privTabs === 0'));
  await sleep(200);
  check('a private tab isn\'t kept', await bar('st.closed') === 4, `${await bar('st.closed')} kept`);
  await bar(`api.send('do', { a: 'clear', what: 'history' }); true`);
  check('Clear history forgets them', await waitFor(() => bar('st.closed === 0'), 3000));

  // ---- Close all
  await openGrid(3);
  await bar('closeAllTiles(); true');
  await sleep(1500);
  const after = await bar(`[$('tiles').querySelectorAll('.tile').length, $('tiles').querySelectorAll('.closing').length, st.tabs].join()`);
  check('Close all leaves one new tab', after === '1,0,1', after);
  await bar(`setMode('bar', true); true`);

  // ---- notifications: may sites ask?
  await go('/p7');
  c = await page('/p7');
  const ask = `Promise.race([Notification.requestPermission(), new Promise((r) => setTimeout(() => r('asked'), 1500))])`;
  await bar(`api.send('do', { a: 'set', key: 'askNotifications', value: false }); true`);
  await sleep(300);
  const off = await evalIn(c, ask);
  const noPrompt = await bar(`mode !== 'prompt'`);
  await bar(`api.send('do', { a: 'set', key: 'askNotifications', value: true }); true`);
  await sleep(300);
  const on = await evalIn(c, ask);
  check('"Sites may ask to send notifications" off: refused without a question; on: asked', off === 'denied' && noPrompt && on === 'asked' && await bar(`mode === 'prompt'`), `off ${off}, on ${on}`);
  await go('/p8');
  c.close();
  await bar(`setMode('bar', true); true`);

  // ---- the reader view's own address
  await go('/article');
  await bar(`api.send('menu', { a: 'reader' }); true`);
  const rt = await waitFor(async () => (await list()).find((t) => t.url.startsWith('myoni-reader:')));
  let r = 'no reader view';
  if (rt) {
    c = connect(rt.webSocketDebuggerUrl);
    await c.ready;
    await waitFor(() => evalIn(c, `!!document.querySelector('#body img') && (document.querySelector('#body img').scrollIntoView(), document.querySelector('#body img').naturalWidth > 0)`), 3000);
    r = await evalIn(c, `(async () => {
      const i = document.querySelector('#body img');
      const get = (u) => fetch(u).then(() => 'got', () => 'refused');
      return [location.href, document.title, i && i.naturalWidth, getComputedStyle(document.body).maxWidth !== '' && document.styleSheets.length,
              await get('file:///etc/hostname'), await get('/../main/index.js')].join(' ');
    })()`);
    c.close();
  }
  check('the reader view is at an address of its own, with the pictures, and reads no files', r === 'myoni-reader://view/reader.html Article 40 1 refused refused', r);
  barC.close();
  code = 0;
} catch (e) {
  console.log(`FAIL the test stopped: ${e.stack}`);
  all++;
}
if (process.env.TABVIEWTEST_LOG)
  console.log(run.log());
run.child.kill('SIGKILL');

// ---- the installed Myoni and Chromium's debugging switches
for (const debug of [false, true]) {
  const dir = join(out, debug ? 'with-debug' : 'no-debug');
  mkdirSync(join(dir, 'config', 'myoni'), { recursive: true });
  if (debug)
    writeFileSync(join(dir, 'config', 'myoni', 'debug'), '');
  const port = PORT + (debug ? 2 : 1);
  const r = launch(electron, appDir, dir, `${base}/p1`, { SFE_APP_DIR: appDir, MYONI_PACKAGED: '1' }, port);
  await waitFor(() => r.log().includes('bar ready'), 15000);
  await sleep(500);
  const open = await fetch(`http://127.0.0.1:${port}/json/version`).then(() => true, () => false);
  const up = r.log().includes('bar ready');
  check(debug ? '... and has it with the debug file' : 'the installed Myoni opens no DevTools port', up && open === debug, `started ${up}, port ${open ? 'open' : 'closed'}`);
  r.child.kill('SIGKILL');
}
console.log(`${good}/${all} checks passed`);
process.exit(code || (good === all ? 0 : 1));
