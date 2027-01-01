// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// settingstest.mjs -- the second round of 0.5.4 on the PC, against local
// pages: the defaults of a new profile and an old one, Reset settings, the
// page zoom (every site's and one site's), Back on a tab opened from the
// speed dial, the settings page over the wallpaper, and the floating toolbar
// on a forum like Discourse (its loading screen, its post counter).
//
//   node tools/settingstest.mjs <electron> <app dir> <out dir> [settings|toolbar]
// (one half only: the two can run side by side)
import http from 'node:http';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sleep, launch, targets, connect, evalIn, shot, tap } from './cdp.mjs';

const [electron, appDir, out, part] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/settingstest.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
const PORT = Number(process.env.SETTINGSTEST_PORT) || 9711;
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

// a forum as Discourse has it: a loading screen that stops the page's
// scrolling until 900 ms after the load; a list; a topic opened without a
// load, its counter (sticky at the bottom right) 700 ms later
const forum = `<!doctype html><title>Forum</title><meta name=viewport content="width=device-width">
  <style>body{margin:0;font:20px sans-serif}#c{position:sticky;bottom:0;margin-left:auto;width:90px;height:32px;background:#08c}</style>
  <section id=splash style="position:absolute;top:0;left:0;width:100%;height:100dvh;background:#eee;z-index:9"><style>html{overflow-y:hidden !important}</style></section>
  <div id=main><a id=topic href="#">topic</a>${'<p>line</p>'.repeat(120)}</div>
  <script>addEventListener('load', () => setTimeout(() => splash.remove(), 900));
  topic.onclick = (e) => { e.preventDefault(); history.pushState({}, '', '/t/1'); main.innerHTML = ''; setTimeout(() => {
    main.innerHTML = '<h1>Topic</h1>' + '<p>post</p>'.repeat(200) + '<div id=c>1 / 200</div>'; }, 700); };</script>`;
// a page with a counter that opens a wide sheet along the bottom edge, gone
// again without a tap (a scrubber let go); and one with a bottom navigation
// that hides as the page scrolls down
const sheet = `<!doctype html><title>Sheet</title><meta name=viewport content="width=device-width">
  <style>body{margin:0;font:20px sans-serif;background:rgb(200, 220, 240)}#s{position:fixed;left:0;right:0;bottom:0;overflow:hidden;max-height:0;background:#08c;transition:max-height .5s}#s.show{max-height:300px}#s div{height:250px}</style>
  <button id=open style="position:fixed;top:20px;left:20px;width:200px;height:60px">open</button><div id=s><div></div></div>${'<p>line</p>'.repeat(200)}
  <script>document.getElementById('open').onclick = () => s.classList.add('show');</script>`;
const hidingNav = `<!doctype html><title>Nav</title><meta name=viewport content="width=device-width">
  <style>body{margin:0;font:20px sans-serif}#n{position:fixed;left:0;right:0;bottom:0;height:56px;background:#08c;transition:transform .2s}#n.off{transform:translateY(100%)}</style>
  <div id=n></div>${'<p>line</p>'.repeat(300)}<script>let y = 0; onscroll = () => { n.classList.toggle('off', scrollY > y); y = scrollY; };</script>`;
const server = http.createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (req.url === '/forum')
    return res.end(forum);
  if (req.url === '/sheet')
    return res.end(sheet);
  if (req.url === '/nav')
    return res.end(hidingNav);
  if (req.url === '/banner')   // a cookie banner there from the start, answered without a tap after 7 s (past the looks after the load)
    return res.end(`<!doctype html><title>Banner</title><meta name=viewport content="width=device-width"><body style="margin:0"><div id=ck style="position:fixed;left:0;right:0;bottom:0;height:200px;background:#08c"></div>${'<p>line</p>'.repeat(200)}<script>setTimeout(() => { ck.style.display = 'none'; }, 7000);</script>`);
  if (req.url === '/late')   // one that isn't ready for a resize until 250 ms after going fullscreen (YouTube's on the phone)
    return res.end(`<!doctype html><title>Late</title><meta name=viewport content="width=device-width"><body style="margin:0"><div id=box style="position:relative;height:200px;background:#000"><video id=pic style="position:absolute;top:0;left:0;width:100%;height:200px;background:#08c"></video></div><div style="height:3000px"></div>
      <script>let at = 0; window.took = 0; document.onfullscreenchange = () => { at = performance.now(); if (!document.fullscreenElement) pic.style.top = 0; };
      onresize = () => { if (document.fullscreenElement && performance.now() - at > 250 && !took) { took = Math.round(performance.now() - at); pic.style.top = (innerHeight - 200) / 2 + 'px'; } };</script>`);
  if (req.url === '/player')   // a player that centres its picture only as the window is resized
    return res.end(`<!doctype html><title>Player</title><meta name=viewport content="width=device-width"><body style="margin:0"><div id=box style="position:relative;height:200px;background:#000"><div id=pic style="position:absolute;top:0;width:100%;height:200px;background:#08c"></div></div><div style="height:3000px"></div>
      <script>onresize = () => { pic.style.top = (document.fullscreenElement ? (innerHeight - 200) / 2 : 0) + 'px'; };</script>`);
  if (req.url === '/shell')
    return res.end(`<title>Shell</title><body style="margin:0;overflow:hidden"><div style="height:100vh;overflow:auto">${'<p>line</p>'.repeat(200)}</div>`);
  res.end(`<!doctype html><title>Page ${req.url.slice(1)}</title><meta name=viewport content="width=device-width"><body style="margin:0;font:20px sans-serif"><p>text</p><div style="height:3000px"></div>`);
});
await new Promise((r) => server.listen(0, '0.0.0.0', r));
const at = `:${server.address().port}`;
const A = `http://127.0.0.1${at}`, B = `http://localhost${at}`;   // two sites

let run = null;
const start = async (dir, url, env = {}, port = PORT) => {
  run = launch(electron, appDir, dir, url, { SFE_APP_DIR: appDir, ...env }, port);
  const l = await targets(port);
  const barC = connect(l.find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  const bar = (x) => evalIn(barC, x);
  await waitFor(() => bar(`st && st.active.url === '${url}' && !st.active.loading`));
  await sleep(400);
  const page = async (u) => {
    const t = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((x) => x.type === 'page' && x.url === u));
    const c = connect(t.webSocketDebuggerUrl);
    await c.ready;
    return Object.assign((x) => evalIn(c, x), { tap: (x, y) => tap(c, x, y), tapped: (expression) => c.send('Runtime.evaluate', { expression, userGesture: true, awaitPromise: true }) });
  };
  const go = async (u) => {
    await bar(`api.send('nav', { a: 'go', url: '${u}' }); true`);
    await waitFor(() => bar(`st.active.url === '${u}' && !st.active.loading`));
    await sleep(250);
  };
  return { bar, barC, page, go, settings: async () => JSON.parse(await bar(`api.invoke('get', { what: 'settings' }).then((s) => JSON.stringify(s))`)) };
};
const stop = async () => {
  const c = run.child;
  c.kill('SIGTERM');
  await Promise.race([new Promise((r) => c.once('exit', r)), sleep(4000)]);
  c.kill('SIGKILL');
};
const pick = (s) => [s.searchName, s.adblock, s.cookiePopups, s.thirdPartyCookies, s.httpsUpgrade, s.dns, s.identity, s.fpNoise,
  s.pageColors, s.darkenAll, s.oledFix, s.floatBar, s.tabsSide, s.swipeNav, s.kbdPredict, s.autoplay, s.turnButton, s.earlyConnect, s.sleepTabs, s.askNotifications, s.zoom].join();
const WANT = 'Ecosia,true,false,true,true,off,auto,false,ambience,false,true,true,left,true,true,auto,true,true,low,true,100';

let code = 1;
try {
  const newDir = join(out, 'new'), oldDir = join(out, 'old');
  mkdirSync(newDir, { recursive: true });
  mkdirSync(join(out, 'bar'), { recursive: true });
  mkdirSync(join(oldDir, 'config', 'myoni'), { recursive: true });

  let m, s;
  if (part !== 'toolbar') {
  // ---- a new profile
  m = await start(newDir, `${A}/one`);
  s = await m.settings();
  check('a new profile has the defaults', pick(s) === WANT, pick(s));
  check('Ecosia is first, Qwant is offered, no blur setting', s.engines[0].name === 'Ecosia' && s.engines.some((e) => e.name === 'Qwant' && e.url.startsWith('https://www.qwant.com/')) && !('barBlur' in s),
    s.engines.map((e) => e.name).join());
  const look = JSON.parse(await m.bar(`JSON.stringify((() => { const c = getComputedStyle($('barbg')); return [document.body.classList.contains('float'), c.backdropFilter, c.backgroundOrigin]; })())`));
  check('the floating toolbar: blurred, its tint under the whole outline', look[0] && /blur/.test(look[1]) && /^border-box/.test(look[2]), look.join(' '));

  // ---- the page zoom
  let pageA = await m.page(`${A}/one`);
  const w0 = await pageA('innerWidth');
  await m.bar(`openPanel('settings'); true`);
  await sleep(500);
  await shot(m.barC, join(out, 'settings.png'), false);
  const last = await m.bar(`[...$('panelbody').querySelectorAll('.rowtitle')].pop().textContent`);
  const gap = await m.bar(`getComputedStyle($('panelbody').querySelector('.tswitch')).marginBottom`);
  await m.bar(`setMode('bar', true); api.send('do', { a: 'set', key: 'zoom', value: 125 }); true`);
  const wAll = await waitFor(async () => { const w = await pageA('innerWidth'); return w !== w0 && w; });
  check('Settings, Page zoom 125%: the page is a fifth narrower', Math.abs(w0 / wAll - 1.25) < 0.02, `${w0} -> ${wAll}`);
  const steps = `[...$('menulist').querySelectorAll('.mzoom button')]`;
  await m.bar(`buildMenu(); setMode('menu'); true`);
  await sleep(300);
  await shot(m.barC, join(out, 'menu.png'), false);
  const labels = await m.bar(`[...$('menulist').querySelectorAll('.mlabel')].map((e) => e.textContent).join()`);
  check('the menu: Page zoom, no Private tab', /Page zoom/.test(labels) && !/Private/.test(labels), labels);
  await m.bar(`${steps}[2].click(); true`);
  const own = await waitFor(() => m.bar(`mode === 'menu' && ${steps}[1].textContent === '150%' && ${steps}[1].classList.contains('on')`));
  const wOwn = await waitFor(async () => { const w = await pageA('innerWidth'); return w !== wAll && w; });
  check('the menu\'s + : this site at 150%, the menu stays', own && Math.abs(w0 / wOwn - 1.5) < 0.02, `${wAll} -> ${wOwn}`);
  await m.bar(`setMode('bar', true); true`);
  await m.go(`${B}/two`);
  const wB = await (await m.page(`${B}/two`))('innerWidth');
  check('another site keeps the setting\'s zoom', wB === wAll, `${wB}`);
  await stop();
  m = await start(newDir, `${A}/one`);
  pageA = await m.page(`${A}/one`);
  const wAgain = await waitFor(async () => { const w = await pageA('innerWidth'); return w === wOwn && w; }, 3000);
  check('... and after a restart the site has its own again', wAgain === wOwn, `${wAgain}`);
  await m.bar(`buildMenu(); setMode('menu'); ${steps}[1].click(); true`);
  const back = await waitFor(async () => (await pageA('innerWidth')) === wAll, 3000);
  check('a tap on the per cent: the setting\'s again', back);
  await m.bar(`setMode('bar', true); true`);

  // ---- Reset settings
  await m.bar(`for (const [key, value] of [['tabsSide', 'right'], ['cookiePopups', true], ['search', 'https://duckduckgo.com/?q=%s'], ['oledFix', false]]) api.send('do', { a: 'set', key, value }); api.send('do', { a: 'list', id: 'easylist', on: false }); true`);
  await waitFor(async () => (await m.settings()).lists.some((l) => !l.on));
  const before = pick(await m.settings());
  await m.bar(`openPanel('settings'); true`);
  await sleep(400);
  await m.bar(`[...$('panelbody').querySelectorAll('.rowtext')].pop().click(); true`);
  const asks = await m.bar(`$('remorsetop').textContent`);
  await m.bar(`setMode('bar', true); openPanel('history'); true`);   // (leaving the page does it at once, as Silica)
  const reset = await waitFor(async () => pick(await m.settings()) === WANT, 8000);
  s = await m.settings();
  check('Reset settings: last on the page, asks with time to undo, everything as it came', last === 'Reset settings' && /Resetting settings/.test(asks) && before !== WANT && reset && s.lists.every((l) => l.on),
    `${before} -> ${pick(s)}; ${asks}`);
  check('room between the items', parseFloat(gap) > 5, gap);
  await m.bar(`setMode('bar', true); true`);

  // ---- Back on a tab opened from the speed dial
  await m.go(`${B}/two`);
  await m.bar(`api.send('tab', { a: 'new' }); true`);
  const tile = await waitFor(() => m.bar(`mode === 'editor' && $('dial').querySelectorAll('.dtile, button').length > 0`));
  await sleep(400);
  await m.bar(`(() => { const t = [...$('dial').querySelectorAll('*')].find((e) => e.dataset && e.dataset.url) || $('dial').querySelector('.dtile, button'); t.click(); })(); true`);
  await waitFor(() => m.bar(`mode === 'bar' && st.active.host && !st.active.loading`));
  await sleep(500);
  const vis = await m.bar(`getComputedStyle($('back')).visibility + ' ' + st.active.canBack + ' ' + st.active.url`);
  check('a tab opened from the speed dial has no Back to an empty tab', !!tile && /^hidden false http/.test(vis), vis);
  await m.go(`${A}/three`);
  const h = JSON.parse(await m.bar(`api.invoke('get', { what: 'tabhistory' }).then((h) => { tabPages = h; buildMenu(); const o = JSON.stringify([h.entries.length, [...$('menulist').children].flatMap((g) => [...g.querySelectorAll('.mic')]).map((e) => e.innerHTML ? 1 : 0)]); tabPages = null; return o; })`));
  check('Back held: an icon on the first page only', h[0] === 2 && h[1].join() === '1,0', JSON.stringify(h));

  await stop();
  }
  if (part !== 'settings') {
  // ---- the floating toolbar on a forum
  m = await start(join(out, 'bar'), `${A}/one`, {}, PORT + 2);
  const logAt = run.log().length;
  await m.bar(`window.floats = []; new MutationObserver(() => { const f = document.body.classList.contains('float') || document.body.classList.contains('atend'); if (floats[floats.length - 1] !== f) floats.push(f); }).observe(document.body, { attributes: true, attributeFilter: ['class'] }); true`);
  await m.go(`${A}/forum`);
  await sleep(5600);   // (past the page's own looks after its load)
  const wide = await m.bar(`JSON.stringify([document.body.classList.contains('float'), floats])`);
  check('a forum\'s loading screen: the toolbar floats all along', /^\[true,\[(true)?\]\]$/.test(wide) && !/docked/.test(run.log().slice(logAt)), wide);
  const f = await m.page(`${A}/forum`);
  const barH = await m.bar('innerHeight');
  await f(`topic.click(); true`);
  await waitFor(() => f(`!!document.getElementById('c')`));
  await sleep(500);
  const gapUnder = await f(`innerHeight - document.getElementById('c').getBoundingClientRect().bottom`);
  check('a topic opened from the list: its counter above the toolbar before any scrolling', gapUnder >= barH - 1, `${Math.round(gapUnder)} px above the edge, toolbar ${barH}`);

  // ---- what docks the toolbar for a while
  await m.go(`${B}/sheet`);
  const sh = await m.page(`${B}/sheet`);
  const floating = () => m.bar(`document.body.classList.contains('float') || document.body.classList.contains('atend')`);
  await sleep(5600);
  const rounds = [];
  // opened and closed in quick succession, closing slowly, with no scrolling
  // or with some while it is open (a scrubber dragged)
  for (const [n, rest] of [[0, 0], [1, 100], [2, 700], [3, 0], [4, 1300], [5, 300]]) {
    rounds.push(await floating());
    await sh.tap(100, 50);
    rounds.push(!!(await waitFor(async () => !(await floating()), 2500)));
    if (n === 0) {
      await sleep(400);   // (its way there from the strip)
      const bg = JSON.parse(await m.bar(`JSON.stringify((() => { const c = getComputedStyle($('barbg')); return [c.backgroundColor, c.backgroundImage]; })())`));
      check('the docked toolbar: the page\'s colour under the same tint, no wallpaper', bg[0] === 'rgb(0, 136, 204)' && !/url|deg/.test(bg[1]), bg.join(' '));
      await shot(m.barC, join(out, 'docked.png'), false);
    }
    if (n % 2)
      await sh(`scrollTo(0, ${300 + n * 200}); true`);
    await sleep(rest);
    await sh(`s.classList.remove('show'); true`);
    rounds.push(!!(await waitFor(floating, 3000)));
  }
  check('a sheet opened by a tap docks the toolbar, and it floats again once the sheet has gone (6 times)', rounds.every(Boolean), rounds.map(Number).join(''));
  await m.go(`${B}/one`);
  check('... and the site\'s next page floats', await floating());
  await m.go(`${B}/banner`);
  const docked = await waitFor(async () => !(await floating()), 2000);
  const banner = await m.page(`${B}/banner`);
  await banner.tap(200, 300);   // (touched: past the page's first moments)
  check('a cookie banner answered without a tap: docked, then floating', docked && !!(await waitFor(floating, 9500)));
  await m.go(`${A}/nav`);
  const nv = await m.page(`${A}/nav`);
  await sleep(5600);
  await m.bar(`floats.length = 0; true`);
  for (const y of [500, 1000, 700, 1500, 1200]) {
    await nv(`scrollTo(0, ${y}); true`);
    await sleep(3400);
  }
  check('a bottom navigation that hides with scrolling: docked throughout', !(await floating()) && !(await m.bar('floats.includes(true)')), await m.bar('floats.join()'));
  await m.go(`${A}/player`);
  const pl = await m.page(`${A}/player`);
  await pl.tapped(`history.pushState({}, '', '#full'); box.requestFullscreen()`);
  const mid = await waitFor(() => pl(`pic.getBoundingClientRect().top > 100 && pic.getBoundingClientRect().top + ' of ' + innerHeight`), 2000);
  await sleep(800);
  await pl.tapped('document.exitFullscreen()');
  const after = await waitFor(() => m.bar(`document.body.classList.contains('float')`), 2000) && await waitFor(() => pl('pic.getBoundingClientRect().top < 1'), 2000);
  check('fullscreen: a player told of it by a resize centres its picture, and the toolbar floats again after', !!mid && !!after, `${mid}, after ${after}`);
  await m.go(`${A}/late`);
  const lt = await m.page(`${A}/late`);
  await lt.tapped('box.requestFullscreen()');
  const took = await waitFor(() => lt('took'), 2500);
  await lt.tapped('document.exitFullscreen()');
  await sleep(300);
  check('... and one that is ready only a while later, at once then', took > 0 && took < 450, `${took} ms`);
  await m.go(`${A}/shell`);
  check('an app-like page is still docked', !!(await waitFor(() => m.bar(`!document.body.classList.contains('float')`), 3000)));
  await stop();

  }
  if (part !== 'toolbar') {
  // ---- a profile from before 0.5.4
  const db = new DatabaseSync(join(oldDir, 'config', 'myoni', 'myoni.db'));
  db.exec(`create table settings (key text primary key, value text not null); insert into settings values ('search', '"https://www.startpage.com/do/search?q=%s"'), ('barBlur', 'false')`);
  db.close();
  m = await start(oldDir, `${A}/one`, {}, PORT + 1);
  s = await m.settings();
  check('an update keeps an old profile\'s choices and its old defaults', s.searchName === 'Startpage' && s.cookiePopups === true && s.thirdPartyCookies === false && s.tabsSide === 'right', [s.searchName, s.cookiePopups, s.thirdPartyCookies, s.tabsSide].join());
  await stop();
  }
  code = good === all ? 0 : 1;
} catch (e) {
  console.log('FAIL', e && e.stack || e);
} finally {
  writeFileSync(join(out, 'log.txt'), run ? run.log() : '');
  run && run.child.kill('SIGKILL');
}
console.log(`${good}/${all} checks passed`);
process.exit(code);
