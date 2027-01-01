// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// sitetest.mjs -- on the PC: what each site is told Myoni is (main/identity.js)
// with the setting on Automatic: Android, Linux for the known site and for
// one chosen in the page menu, in the page's first script, its requests, a
// frame, a worker and a service worker, also through a redirect; the offer
// to try Linux where a site refuses; the client hints a site asks for. Then
// the parts of the bar that came with it: the page menu's height, the tab
// view's buttons and site icons, the speed dial. All pages are from this
// machine (names mapped to it), nothing real is visited.
//
//   node tools/sitetest.mjs <electron> <app dir> <out dir>
//
// One line per check. Needs openssl (a certificate). Development only.
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn, shot } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const PORT = 9651;
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
const wait = async (fn, ms = 8000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(80); } };
mkdirSync(out, { recursive: true });
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=myoni-test',
  '-keyout', join(out, 'key.pem'), '-out', join(out, 'cert.pem')], { stdio: 'ignore' });

// a 16 x 16 ICO, 32 bits, all of one blue
function icoFile() {
  const px = Buffer.alloc(16 * 16 * 4);
  for (let i = 0; i < px.length; i += 4) px.set([255, 80, 0, 255], i);
  const dib = Buffer.alloc(40);
  dib.writeUInt32LE(40, 0); dib.writeInt32LE(16, 4); dib.writeInt32LE(32, 8); dib.writeUInt16LE(1, 12); dib.writeUInt16LE(32, 14);
  const data = Buffer.concat([dib, px, Buffer.alloc(16 * 4)]);
  const h = Buffer.alloc(22);
  h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4); h[6] = 16; h[7] = 16; h.writeUInt16LE(1, 10); h.writeUInt16LE(32, 12);
  h.writeUInt32LE(data.length, 14); h.writeUInt32LE(22, 18);
  return Buffer.concat([h, data]);
}
const seen = [];   // { host, path, ua, h }
let port = 0;
const server = https.createServer({ key: readFileSync(join(out, 'key.pem')), cert: readFileSync(join(out, 'cert.pem')) }, (q, r) => {
  const host = String(q.headers.host).split(':')[0], path = q.url.split('?')[0], ua = q.headers['user-agent'] || '';
  seen.push({ host, path, ua, h: q.headers, order: q.rawHeaders.filter((x, i) => i % 2 === 0).join().toLowerCase() });
  const html = (s, code = 200, more = {}) => { r.writeHead(code, Object.assign({ 'content-type': 'text/html' }, more)); r.end('<!doctype html><meta name=viewport content="width=device-width">' + s); };
  if (path === '/favicon.ico') { r.writeHead(200, { 'content-type': 'image/x-icon' }); return r.end(icoFile()); }
  if (path === '/to-wa') { r.writeHead(302, { location: `https://web.whatsapp.com:${port}/p` }); return r.end(); }
  if (path === '/sub.js') { r.writeHead(200, { 'content-type': 'text/javascript' }); return r.end('window.sub = 1;'); }
  if (path === '/sw.js') {
    r.writeHead(200, { 'content-type': 'text/javascript' });
    return r.end('self.oninstall = () => skipWaiting(); self.onactivate = (e) => e.waitUntil(clients.claim()); self.onmessage = async (e) => { await fetch("/from-sw"); e.source.postMessage([navigator.userAgent, navigator.appVersion, navigator.userAgentData.platform].join("|")); };');
  }
  if ((host === 'deny.test' && !/X11/.test(ua)) || host === 'never.test')
    return html('<title>refused</title>no', 403);
  if (host === 'checking.test' && !/X11/.test(ua))
    return html('<title>Just a moment</title>checking', 403, { 'cf-mitigated': 'challenge' });
  const more = host === 'hints.test' ? { 'accept-ch': 'Sec-CH-UA-Model, sec-ch-ua-platform-version,Sec-CH-UA-Full-Version, Downlink, x-nonsense' } : {};
  html(`<title>P</title><script>window.first = navigator.userAgent + '|' + navigator.userAgentData.platform;</script><script src="/sub.js"></script>
    <body>${host} ${path === '/frames' ? `<iframe src="https://web.whatsapp.com:${port}/in-frame"></iframe>` : ''}${path === '/thirds' ? `<img src="https://hints.test:${port}/third.png">` : ''}`, 200, more);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
port = server.address().port;
const at = (host, path = '/p') => `https://${host}:${port}${path}`;
const kindOf = (s) => (/Android/.test(s) ? 'android' : /X11/.test(s) ? 'linux' : '?');

const run = launch(electron, appDir, out, at('plain.test'), { SFE_APP_DIR: appDir, MYONI_TEST_LOCAL: '1' }, PORT, [],
  ['--host-resolver-rules=MAP *.test 127.0.0.1, MAP web.whatsapp.com 127.0.0.1, MAP js.datadome.co 127.0.0.1, MAP fpnpmcdn.net 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--ignore-certificate-errors']);
let barC, pageC = null;
const bar = (js) => evalIn(barC, js), page = (js) => evalIn(pageC, js);
// the shown page once it is at url (its target can change with the site)
async function arrive(url) {
  return wait(async () => {
    const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.type === 'page' && x.url === url);
    if (!t) return false;
    if (pageC) pageC.close();
    pageC = connect(t.webSocketDebuggerUrl);
    await pageC.ready;
    return page('document.readyState === "complete"');
  }, 12000);
}
async function go(url, end = url) {
  seen.length = 0;
  await bar(`setMode('bar'); api.send('nav', { a: 'go', url: ${JSON.stringify(url)} }); true`);
  const ok = await arrive(end);
  await sleep(250);
  return ok;
}
// all of a page's voices: what it says in each, as one word if they agree
async function voices(host, path) {
  const reqs = seen.filter((x) => x.host === host && (x.path === path || x.path === '/sub.js'));
  const s = [...reqs.map((x) => `${x.path} ${kindOf(x.ua)}/${String(x.h['sec-ch-ua-platform']).replace(/"/g, '').toLowerCase()}`),
             `first ${kindOf(await page('window.first || ""'))}/${String(await page('(window.first || "").split("|")[1]')).toLowerCase()}`,
             `worker ${kindOf(await page(`new Promise((r) => { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.userAgent + navigator.userAgentData.platform)']))); w.onmessage = (e) => r(e.data); setTimeout(() => r('silent'), 4000); })`))}/`];
  const all = new Set(s.map((x) => x.split(' ')[1].split('/')[0]).concat(s.map((x) => x.split('/').pop()).filter(Boolean)));
  return reqs.length >= 2 && all.size === 1 ? [...all][0] : s.join(', ');
}
const sees = (v) => bar(`api.send('do', { a: 'sees', value: '${v}' }); true`);
const menuSees = async () => {
  await bar(`setMode('menu'); buildMenu(); true`);
  const r = await bar(`[...document.querySelectorAll('.mpick')].map((b) => b.dataset.value + (b.classList.contains('on') ? '*' : '') + (b.classList.contains('now') ? '~' : '')).join(' ')`);
  await bar(`setMode('bar', true); true`);
  return r;
};
const sw = () => page(`(async () => { await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready;
  const a = await new Promise((r) => { const f = async () => { const g = await navigator.serviceWorker.getRegistration(); if (g.active && g.active.state === 'activated') r(g.active); else setTimeout(f, 50); }; f(); });
  return new Promise((r) => { navigator.serviceWorker.onmessage = (e) => r(e.data); a.postMessage(1); setTimeout(() => r('silent'), 5000); }); })()`);

try {
  barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await arrive(at('plain.test'));
  await sleep(300);
  let v = await voices('plain.test', '/p');
  check('Automatic: a site sees Android in the first request, script and worker', v === 'android', v);
  await go(at('web.whatsapp.com'));
  v = await voices('web.whatsapp.com', '/p');
  check('... the site known to refuse phones sees Linux', v === 'linux', v);
  check('... and the menu marks Linux under Auto', await menuSees() === 'auto* android linux~', await menuSees());
  await go(at('plain.test', '/2'));
  v = await voices('plain.test', '/2');
  check('... the next site Android again', v === 'android', v);
  await go(at('plain.test', '/to-wa'), at('web.whatsapp.com'));
  v = await voices('web.whatsapp.com', '/p');
  const from = seen.find((x) => x.path === '/to-wa');
  check('a redirect: each site told its own', v === 'linux' && from && kindOf(from.ua) === 'android', `${v}, the first ${from && from.ua}`);
  let right = 0;
  const bads = [];
  for (let i = 0; i < 8; i++)
    for (const h of ['web.whatsapp.com', 'plain.test']) {
      await go(at(h, `/turn${i}`));
      const w = await voices(h, `/turn${i}`);
      if (w === (h === 'plain.test' ? 'android' : 'linux')) right++; else bads.push(w);
    }
  check('to and fro 16 times: right each time', right === 16, bads.join(' ; '));
  const steps = await bar(`st.active.canBack`);
  await bar(`api.send('nav', { a: 'back' }); true`);
  await arrive(at('web.whatsapp.com', '/turn7'));
  v = kindOf(await page('window.first || ""'));
  check('Back to a site told something else', steps && v === 'linux', v);

  await go(at('plain.test', '/frames'));
  const fr = await wait(() => seen.find((x) => x.path === '/in-frame'));
  check('a frame is told what its page is', fr && kindOf(fr.ua) === 'android', fr && fr.ua);

  // ---- the page menu's "Seen as"
  await go(at('sub.plain.test', '/3'));
  seen.length = 0;
  await sees('linux');
  await wait(async () => /X11/.test(await page('window.first || ""')));
  await sleep(300);
  v = await voices('sub.plain.test', '/3');
  check('Seen as Linux: the page loads again as that', v === 'linux', v);
  check('... the menu shows it', await menuSees() === 'auto android linux*', await menuSees());
  await go(at('plain.test', '/4'));
  v = await voices('plain.test', '/4');
  check('... kept for the whole site, on its next page', v === 'linux', v);
  const s1 = await sw();
  const f1 = seen.find((x) => x.path === '/from-sw');
  check('... and its service worker', /^Mozilla\S* \(X11.*\|5\.0 \(X11.*\|Linux$/.test(s1) && f1 && kindOf(f1.ua) === 'linux', `${s1}; its request ${f1 && f1.ua}`);
  await go(at('other.test'));
  const s2 = await sw();
  const f2 = seen.find((x) => x.path === '/from-sw');
  check('another site\'s service worker sees Android', /Android.*\|Android$/.test(s2) && f2 && kindOf(f2.ua) === 'android', `${s2}; its request ${f2 && f2.ua}`);

  // ---- private: the choice stays out of the database
  await bar(`api.send('tab', { a: 'newPrivate' }); true`);
  await sleep(900);
  await go(at('secret.test'));
  await sees('linux');
  await wait(async () => /X11/.test(await page('window.first || ""')));
  await go(at('secret.test', '/5'));
  v = await voices('secret.test', '/5');
  const dbFile = ['myoni.db', 'store.db', 'profile.db'].map((f) => join(out, 'config', 'myoni', f)).find(existsSync) ||
    execFileSync('find', [join(out, 'config'), '-name', '*.db'], { encoding: 'utf8' }).split('\n').find(Boolean);
  const kept = () => { const d = new DatabaseSync(dbFile, { readOnly: true }); const l = d.prepare('select site, identity from sites order by site').all().map((x) => `${x.site}=${x.identity}`).join(); d.close(); return l; };
  check('a private tab\'s choice works and is written nowhere', v === 'linux' && kept() === 'plain.test=linux', `${v}; kept: ${kept()}`);
  const pIcon = await wait(() => bar(`api.invoke('tabs').then((l) => (l.find((t) => t.priv) || {}).icon || '')`), 1500);
  check('... nor is anything asked of the site for its icon from outside the tab', !pIcon || pIcon.startsWith('data:image/'), pIcon);
  await bar(`api.send('tab', { a: 'close' }); true`);
  await sleep(700);

  // ---- a site that refuses
  const asked = () => bar(`mode === 'prompt' ? $('prompttext').textContent + '|' + $('promptyes').textContent : ''`);
  await go(at('deny.test'));
  const offer = await wait(asked, 4000);
  check('refused as Android: Linux offered', /refused Myoni.*\|Try Linux$/.test(offer || ''), String(offer));
  await shot(barC, join(out, 'offer.png'), true);
  await sleep(600);
  await bar(`answer(true); true`);
  await wait(async () => /X11/.test(await page('window.first || ""')));
  check('... taken: the site opens, and stays so', kindOf(await page('window.first || ""')) === 'linux' && kept() === 'deny.test=linux,plain.test=linux', kept());
  await go(at('never.test'));
  await wait(asked, 4000);
  await sleep(600);
  await bar(`answer(true); true`);
  await sleep(2500);
  check('refused both ways: back to Automatic', kept() === 'deny.test=linux,plain.test=linux' && await menuSees() === 'auto* android~ linux', `${kept()}; ${await menuSees()}`);
  await go(at('never.test', '/again'));
  await sleep(1200);
  check('... and not asked again', !await asked(), await asked());
  await go(at('checking.test'));
  await sleep(1500);
  const early = await asked();
  const late = await wait(asked, 9000);
  check('a check that doesn\'t end: offered, but only after a while', !early && /still checking.*\|Try Linux$/.test(late || ''), `at once "${early}", later "${late}"`);
  await bar(`answer(false); true`);
  await sleep(400);

  // ---- client hints asked for with Accept-CH
  const hi = (x) => Object.keys((x || { h: {} }).h).filter((k) => /^sec-ch-ua-(?!mobile$|platform$)/.test(k)).sort().join();
  await go(at('hints.test'));
  const h1 = seen.find((x) => x.path === '/p'), h1b = seen.find((x) => x.path === '/sub.js');
  await go(at('hints.test', '/6'));
  const h2 = seen.find((x) => x.path === '/6');
  const want = 'sec-ch-ua-full-version,sec-ch-ua-model,sec-ch-ua-platform-version';
  check('client hints asked for are sent, from the next request on', hi(h1) === '' && hi(h1b) === want && hi(h2) === want && /^"\d+\./.test(h2.h['sec-ch-ua-full-version']) && h2.h['sec-ch-ua-model'] === '""',
    `first "${hi(h1)}", then "${hi(h1b)}", next page "${hi(h2)}" ${h2 && JSON.stringify(h2.h)}`);
  await go(at('third.test', '/thirds'));
  const h3 = await wait(() => seen.find((x) => x.path === '/third.png'));
  check('... not on another site\'s page', h3 && hi(h3) === '', hi(h3));

  // ---- the menu, the tab view, the speed dial
  await go(`https://127.0.0.1:${port}/iconpage`);
  await bar(`openGrid(); true`);
  const ic = await wait(() => bar(`(() => { const i = document.querySelector('.tile.active .csite .cicon'); return !!i && i.complete && i.naturalWidth === 16; })()`), 5000);
  check('the tab view shows a site\'s icon (an ICO)', ic === true, String(await bar(`document.querySelector('.tile.active .ctext').outerHTML.slice(0, 300)`)));
  const xs = await bar(`['griddone', 'gridnew', 'gridpriv'].map((i) => Math.round($(i).getBoundingClientRect().left)).join()`);
  check('the tab view\'s buttons: back left, private right', xs.split(',').map(Number).every((x, i, l) => !i || x > l[i - 1]), xs);
  await sleep(400);
  await shot(barC, join(out, 'grid.png'), true);
  await bar(`setMode('bar', true); setMode('menu'); buildMenu(); true`);
  await sleep(500);
  const m = await bar(`(() => { const l = $('menulist'), r = $('menu').getBoundingClientRect(), k = document.querySelector('.mrow');
    return { rows: l.children.length, scrolls: l.scrollHeight > l.clientHeight + 1, top: Math.round(r.top), row: k.scrollWidth <= k.clientWidth && k.lastChild.getBoundingClientRect().right <= r.right }; })()`);
  await shot(barC, join(out, 'menu.png'), true);
  check('the page menu fits without scrolling', m && !m.scrolls && m.top >= 0 && m.row, JSON.stringify(m));
  await bar(`setMode('bar', true); true`);
  // tiles: 3 pinned, more others than fit in three rows
  for (let i = 0; i < 3; i++) await bar(`api.send('do', { a: 'dial', op: 'pin', url: '${at(`pin${i}.test`)}', title: 'Pinned ${i}' }); true`);
  {
    const d = new DatabaseSync(dbFile);
    d.exec('pragma busy_timeout = 3000');
    const cols = d.prepare('pragma table_info(history)').all().map((c) => c.name);
    for (let i = 0; i < 24; i++) {
      const row = { url: at(`site${i}.test`), title: `Site ${i}`, visits: 30 - i, count: 30 - i, last: Date.now(), at: Date.now(), time: Date.now(), updated: Date.now(), last_visit: Date.now() };
      const use = cols.filter((c) => c in row);
      d.prepare(`insert or replace into history (${use.join()}) values (${use.map(() => '?').join()})`).run(...use.map((c) => row[c]));
    }
    d.close();
  }
  await bar(`openEditor(); true`);
  await wait(() => bar(`!$('dial').hidden && $('dialpins').children.length === 3`));
  await sleep(500);
  const dl = await bar(`(() => { const R = (e) => e.getBoundingClientRect(), d = R($('dial')), p = R($('dialpins')), e = R(document.querySelector('.editrow')), t = [...$('dialtiles').children].map(R);
    return { n: t.length, dialTop: Math.round(d.top), gap: Math.round(e.top - p.bottom), line: getComputedStyle($('dialpins')).borderTopWidth, lastAbove: Math.round(p.top - t[t.length - 1].bottom), rows: new Set(t.map((x) => Math.round(x.top))).size }; })()`);
  await shot(barC, join(out, 'dial.png'), true);
  check('the speed dial: from the window\'s top, 20 tiles, the pinned ones under a line next to the field',
    dl && dl.n === 17 && dl.dialTop === 0 && dl.gap >= 0 && dl.gap <= 2 && dl.line === '1px' && dl.lastAbove >= 0 && dl.lastAbove < 40 && dl.rows === 5, JSON.stringify(dl));

  // ---- what bot checks compare: the order of the headers, whose functions
  // answer, and their own scripts through the ad blocker (the setting)
  await go(at('order.test'));
  const od = seen.find((x) => x.host === 'order.test' && x.path === '/p');
  check('a page\'s request has its headers in Chrome\'s order', od && od.order.replace(/^host,connection,(cache-control,)?/, '') ===
    'sec-ch-ua,sec-ch-ua-mobile,sec-ch-ua-platform,upgrade-insecure-requests,user-agent,accept,sec-fetch-site,sec-fetch-mode,sec-fetch-user,sec-fetch-dest,accept-encoding,accept-language', od && od.order);
  const src = await page(`(() => { const d = (o, k, g = 'get') => Object.getOwnPropertyDescriptor(o, k)[g]; const f = {
    sw: d(Screen.prototype, 'width'), sh: d(Screen.prototype, 'availHeight'), ow: d(window, 'outerWidth'), pl: d(Navigator.prototype, 'plugins'), pv: d(Navigator.prototype, 'pdfViewerEnabled'),
    gp: WebGLRenderingContext.prototype.getParameter, or: d(window, 'orientation'), oc: d(window, 'onorientationchange'), os: d(window, 'onorientationchange', 'set'), cw: d(HTMLIFrameElement.prototype, 'contentWindow') };
    const bad = Object.keys(f).filter((k) => !/^function [^{]*\\{ \\[native code\\] \\}$/.test(Function.prototype.toString.call(f[k])));
    let threw = 0; try { f.sw.call({}); } catch (e) { threw = e instanceof TypeError ? 1 : 2; }
    onorientationchange = () => 7; const kept = onorientationchange(); onorientationchange = null;
    // traps and a Proxy of the page's own get nothing
    let got = 0; const P = window.Proxy; Object.prototype.get = Object.prototype.getPrototypeOf = function () { got++; }; window.Proxy = function (t) { got++; return new P(t, {}); };
    const fr = document.createElement('iframe'); document.body.append(fr); const n = fr.contentWindow.navigator.plugins.length; void f.pl.name;
    delete Object.prototype.get; delete Object.prototype.getPrototypeOf; window.Proxy = P;
    return JSON.stringify({ bad, threw, kept, got, n, name: f.sw.name, angle: window.orientation, w: screen.width }); })()`);
  check('the values Myoni gives come through the browser\'s own functions', /^\{"bad":\[\],"threw":1,"kept":7,"got":0,"n":0,"name":"get width","angle":0,/.test(src), src);
  const loads = (u) => page(`new Promise((r) => { const e = document.createElement('script'); e.onload = () => r('came'); e.onerror = () => r('blocked'); e.src = '${u}?' + Math.random(); document.head.append(e); })`);
  const dd = `https://js.datadome.co:${port}/sub.js`, fpjs = `https://fpnpmcdn.net:${port}/sub.js`;
  await wait(() => bar('st.adblockReady'));
  const wasOn = [await loads(dd), await loads(fpjs)].join();
  await bar(`api.send('do', { a: 'set', key: 'botChecks', value: false }); true`);
  await sleep(300);
  const wasOff = [await loads(dd), await loads(fpjs)].join();
  await bar(`api.send('do', { a: 'set', key: 'botChecks', value: true }); true`);
  check('bot checks pass the ad blocker, a fingerprinting service doesn\'t; with the setting off neither', wasOn === 'came,blocked' && wasOff === 'blocked,blocked', `${wasOn}; off ${wasOff}`);
} catch (e) {
  check('the test itself', false, e.stack + '\n' + run.log().slice(-1500));
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
