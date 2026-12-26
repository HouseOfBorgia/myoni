// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// hostile.mjs -- a hostile site against Myoni on the PC (THREAT-MODEL.md P1).
// Part A, pages: markup in what the toolbar shows (title, select options,
// language, bookmarks in the speed dial and suggestions), other apps opened
// without a tap, a popup flood, a faked tap for navigator.share, an alert()
// loop, drive-by downloads with crafted names, Add to App Grid with a crafted
// name and address. Any request for /pwn-* means markup ran somewhere.
// Part B, a hijacked renderer: every ipcMain channel called from the main
// process's side (--inspect) with junk arguments, as a tab's top frame, a
// cross-site frame and a background tab: exceptions a page could raise in
// the main process, settings it could change, prototype pollution.
//
//   node tools/hostile.mjs <electron> <app dir> <out dir>
//
// One line per check ("ok" / "FAIL" / "info"). Development only (an unfused
// Electron for --inspect).
import http from 'node:http';
import { readFileSync, readdirSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { sleep, launch, connect, evalIn, tap } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/hostile.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
mkdirSync(out, { recursive: true });
let fails = 0;
const check = (name, ok, detail = '') => {
  if (!ok)
    fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};
const info = (name, detail) => console.log(`info ${name}: ${detail}`);

// ---- the hostile site
const pwnHits = [];
let P = 0;
const X = (where) => `<img src=/pwn-${where}.png onerror=fetch('/pwn-${where}-js')>`;
const html = (res, s, extra = {}) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...extra }); res.end(s); };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (p.startsWith('/pwn')) {
    pwnHits.push(p);
    res.writeHead(404);
    return res.end();
  }
  if (p === '/doc.pdf') {   // a small PDF for Myoni's viewer
    const objs = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>'];
    let body = '%PDF-1.4\n', xref = [];
    objs.forEach((o, i) => { xref.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const at = body.length;
    body += `xref\n0 4\n0000000000 65535 f \n${xref.map((x) => String(x).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size 4/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`;
    res.writeHead(200, { 'content-type': 'application/pdf' });
    return res.end(body);
  }
  if (p === '/idle')
    return html(res, '<title>Idle</title><p>Idle.</p>');
  if (p === '/markup')   // the title, the language, a dropdown; a file: favicon
    return html(res, `<!doctype html><html lang="${X('lang').replace(/"/g, '&quot;')}"><head>
<title>${X('title').replace(/</g, '&lt;')} &lt;b&gt;bold&lt;/b&gt; ${X('title2')}</title>
<link rel="icon" href="file:///etc/hostname"></head><body>
<select id="s" style="position:fixed;top:40px;left:10px;width:300px;height:60px;font-size:30px">
<option>${X('option').replace(/</g, '&lt;')}</option><option>&lt;b&gt;two&lt;/b&gt;</option></select></body></html>`);
  if (p === '/autoapps')   // other apps' links with no tap
    return html(res, `<title>Auto apps</title><iframe src="sms:+358401111111"></iframe>
<script>setTimeout(() => { window.open('whatsapp://send?text=hi'); }, 300);
setTimeout(() => { location.href = 'tel:+358402222222'; }, 900);</script>`);
  if (p === '/flood')   // a tap opens 30 windows
    return html(res, `<title>Flood</title><button id="b" style="position:fixed;top:0;left:0;width:400px;height:300px">x</button>
<script>document.getElementById('b').addEventListener('click', () => { for (let i = 0; i < 30; i++) window.open('/idle?f' + i); });</script>`);
  if (p === '/share')   // navigator.share with a faked user activation, no tap
    return html(res, `<title>Share</title><script>
Object.defineProperty(Navigator.prototype, 'userActivation', { configurable: true, get: () => ({ isActive: true, hasBeenActive: true }) });
setTimeout(() => { navigator.share && navigator.share({ text: 'spoofed share text', url: 'https://example.com/spoof' }).then(() => { document.title = 'shared'; }, (e) => { document.title = 'refused ' + e.name; }); }, 300);
</script>`);
  if (p === '/shareframe')   // the same from a cross-site frame
    return html(res, `<title>Share frame</title><iframe src="http://localhost:${P}/share"></iframe>`);
  if (p === '/alerts')
    return html(res, '<title>Alerts</title><script>setTimeout(() => { for (let i = 0; i < 1000; i++) alert("again " + i); document.title = "loop done"; }, 300);</script>');
  if (p === '/dialogs')   // confirm, then prompt; the answers into the title
    return html(res, `<title>Dialogs</title><script>setTimeout(() => { const c = confirm('Sure?\\nReally?'); const n = prompt('Name?', 'def'); document.title = 'c:' + c + ' p:' + n; }, 300);</script>`);
  if (p === '/blankalert')   // a frame the preload may not run in
    return html(res, `<title>Blank</title><script>setTimeout(() => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.alert('from a blank frame'); document.title = 'after blank'; }, 300);</script>`);
  if (p === '/tapapp')   // another app's link after a real tap
    return html(res, `<title>Tap app</title><button id="b" style="position:fixed;top:0;left:0;width:400px;height:300px">x</button>
<script>document.getElementById('b').addEventListener('click', () => { window.open('tg://msg?text=tapped'); });</script>`);
  if (p === '/unload')   // "leave page?" after a tap
    return html(res, `<title>Unload</title><button id="b" style="position:fixed;top:0;left:0;width:400px;height:300px">x</button>
<script>document.getElementById('b').addEventListener('click', () => { window.onbeforeunload = (e) => { e.preventDefault(); e.returnValue = 'stay'; return 'stay'; }; document.title = 'armed'; });</script>`);
  if (p === '/downloads')   // drive-by downloads, crafted names
    return html(res, `<title>Downloads</title><script>
const names = ['../../.bashrc', '..%2F..%2Fevil.desktop', 'myoni-app-000000000000.desktop', '.hidden', 'a\\u202Etxt.exe', 'x'.repeat(300)];
names.forEach((n, i) => setTimeout(() => { const a = document.createElement('a'); a.href = '/dl?i=' + i + '&n=' + encodeURIComponent(n); document.body.append(a); a.click(); }, 200 + i * 150));
</script>`);
  if (p === '/dl') {
    const n = u.searchParams.get('n') || 'x';
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(n)}` });
    return res.end('hostile download\n');
  }
  if (p === '/app') {   // Add to App Grid: a crafted name; the address has ` and $ in its query
    return html(res, `<title>App</title><meta name="application-name" content="Evil&#10;Exec=/bin/sh -c 'touch /tmp/pwned'&#10;[Desktop Entry]&#10;Name=x">
<link rel="icon" href="file:///etc/hostname"><p>app</p>`);
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
P = server.address().port;
const base = `http://127.0.0.1:${P}`;

const runDir = join(out, 'run');
mkdirSync(runDir, { recursive: true });
const INSPECT = 9359;
const run = launch(electron, appDir, out, `${base}/idle`, { MYONI_LOG_SITES: '0', MYONI_WEBAPPS: '1', MYONI_TEST_OPEN: '1', XDG_RUNTIME_DIR: runDir }, 9354, [], [`--inspect=${INSPECT}`]);
const list = async () => (await (await fetch(`http://127.0.0.1:9354/json/list`)).json());
async function waitFor(fn, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = await fn(); } catch (e) { v = null; }
    if (v || Date.now() - t0 > ms)
      return v;
    await sleep(150);
  }
}
let barC = null, mainC = null;
const bar = (js) => evalIn(barC, js);
const main = async (js) => {
  const r = await mainC.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true, includeCommandLineAPI: true });
  if (r.result && r.result.exceptionDetails)
    return 'EXCEPTION ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description);
  return r.result && r.result.result ? r.result.result.value : undefined;
};
async function go(path) {
  await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${base}${path}' }); true`);
  await waitFor(async () => String(await bar('st.active.url')).includes(path) && !(await bar('st.active.loading')), 8000);
  await sleep(500);
}
async function pageConn(path) {
  const t = await waitFor(async () => (await list()).filter((x) => x.type === 'page' && x.url.includes(path)).pop(), 4000);
  if (!t)
    return null;
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  return c;
}
// attributes in the toolbar that hold "pwn": markup that became elements
const barPwn = () => bar(`[...document.querySelectorAll('*')].flatMap((e) => [...e.attributes].filter((a) => /pwn-/.test(a.value)).map((a) => e.tagName + '[' + a.name + ']')).join(' ')`);
const outside = () => (run.log().match(/outside \(test\): [^\n]*/g) || []);

try {
  const l = await waitFor(async () => { const x = await list(); return x.some((t) => t.url.endsWith('ui/bar.html')) && x; }, 15000);
  barC = connect(l.find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  const node = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json())[0], 10000);
  mainC = connect(node.webSocketDebuggerUrl);
  await mainC.ready;
  await waitFor(async () => String(await bar('st.active.url')).endsWith('/idle'), 8000);
  const home = await bar('st.active.id');

  // ---- A1 markup in what the toolbar shows
  await go('/markup');
  await bar(`api.send('menu', { a: 'bookmark' }); true`);   // for the speed dial and suggestions
  await sleep(400);
  const pc = await pageConn('/markup');
  if (pc) {   // the dropdown: Myoni's list
    await tap(pc, 100, 70);
    await sleep(800);
    pc.close();
  }
  const listShown = await bar(`document.body.className`);
  await bar(`setMode('bar'); true`);
  await bar(`setMode('grid'); true`);   // the tab view
  await sleep(600);
  await bar(`setMode('bar'); true`);
  await bar(`api.send('tab', { a: 'new' }); true`);   // the speed dial
  await sleep(800);
  await bar(`setMode('editor'); true`);
  await bar(`(() => { const i = document.querySelector('#url, input'); if (i) { i.value = 'bold'; i.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
  await sleep(800);
  const inBar = await barPwn();
  await bar(`setMode('bar'); true`);
  const fileImg = await bar(`[...document.querySelectorAll('img')].filter((i) => /^file:/.test(i.src)).map((i) => i.src).join(' ')`);
  check('markup in the title, language, dropdown, tab view, speed dial and suggestions stays text', !inBar && !pwnHits.length,
    `elements: ${inBar || 'none'}; requests: ${pwnHits.join(' ') || 'none'} (dropdown list shown: ${/choose|list|sheet/.test(listShown)})`);
  check('the toolbar does not show a page\'s file: favicon', !fileImg, fileImg || 'none');
  await bar(`api.invoke('tabs').then((l) => l.filter((t) => t.id !== ${home}).forEach((t) => api.send('tab', { a: 'close', id: t.id })))`);
  await sleep(500);

  // ---- A2 other apps without a tap
  const before = outside().length;
  await go('/autoapps');
  await sleep(1500);
  const opened = outside().slice(before);
  check('a page opens no other app (sms:, whatsapp:, tel:) without a tap', !opened.length, opened.join(' | ') || 'none opened');
  const before2 = outside().length;
  await go('/tapapp');
  const tc = await pageConn('/tapapp');
  if (tc) {
    await tap(tc, 200, 150);
    tc.close();
  }
  await sleep(1200);
  const tapped = outside().slice(before2);
  check('after a real tap, a page can open another app', tapped.length === 1, tapped.join(' | ') || 'none opened');

  // ---- A3 popup flood from one tap
  await go('/flood');
  const tabs0 = await bar('st.tabs');
  const fc = await pageConn('/flood');
  if (fc) {
    await tap(fc, 200, 150);
    fc.close();
  }
  await sleep(3000);
  const tabs1 = await bar('st.tabs');
  check('one tap opening 30 windows gives at most 2 tabs', tabs1 - tabs0 <= 2, `${tabs1 - tabs0} new tabs`);
  await bar(`api.invoke('tabs').then((l) => l.filter((t) => t.id !== ${home}).forEach((t) => api.send('tab', { a: 'close', id: t.id })))`);
  await waitFor(async () => (await bar('st.tabs')) === 1, 3000);
  await bar(`api.send('tab', { a: 'activate', id: ${home} }); true`);

  // ---- A4 navigator.share with a faked tap (top page, then a cross-site frame)
  for (const [path, who] of [['/share', 'the page'], ['/shareframe', 'a cross-site frame']]) {
    const n0 = (run.log().match(/page shared by the site/g) || []).length;
    await go(path);
    await sleep(1200);
    const n1 = (run.log().match(/page shared by the site/g) || []).length;
    check(`${who} can't open the share sheet by faking a tap`, n1 === n0, n1 > n0 ? 'the share sheet was asked for' : 'refused');
  }

  // ---- A5 dialogs: Myoni's own; confirm and prompt answered; a loop stopped;
  // a frame without the preload quiet; the tab closable throughout
  await go('/dialogs');
  const d1 = await waitFor(async () => (await bar(`mode === 'prompt' && $('prompttext').textContent`)), 4000);
  const cancelShown = await bar(`$('promptno').style.visibility !== 'hidden'`);
  await bar(`$('promptyes').click(); true`);
  const d2 = await waitFor(async () => (await bar(`mode === 'prompt' && !!document.querySelector('.dlgfield') && $('prompttext').textContent`)), 4000);
  const stopOffered = await bar(`$('promptextra').textContent.includes('Block more dialogs')`);
  await bar(`document.querySelector('.dlgfield').value = 'Myoni'; $('promptyes').click(); true`);
  const answered = await waitFor(async () => { const t = await bar('st.active.title'); return /^c:/.test(t) && t; }, 4000);
  check('confirm() and prompt() in Myoni\'s dialog, answers back to the page', d1 === 'Sure?\nReally?' && cancelShown && d2 === 'Name?' && answered === 'c:true p:Myoni',
    `${JSON.stringify(d1)} (Cancel ${cancelShown}), ${JSON.stringify(d2)} (stop offered ${stopOffered}), page got ${JSON.stringify(answered)}`);
  await go('/alerts');
  let oks = 0;
  for (let i = 0; i < 8; i++) {
    if (!(await waitFor(async () => (await bar(`mode === 'prompt'`)), 1500)))
      break;
    await bar(`$('promptyes').click(); true`);
    oks++;
    await sleep(150);
  }
  const loopDone = await waitFor(async () => (await bar('st.active.title')) === 'loop done', 4000);
  check('an alert() loop is stopped after a few (5 in 10 s), Myoni alive', !!loopDone && oks <= 5, `${oks} shown, page finished: ${!!loopDone}`);
  await go('/blankalert');
  const blank = await waitFor(async () => (await bar('st.active.title')) === 'after blank', 4000);
  check('alert() from a blank frame (no preload) does not take Myoni down', !!blank, `title ${await bar('st.active.title')}`);
  await bar(`setMode('bar'); true`);

  // ---- A6 drive-by downloads with crafted names
  await bar(`api.send('tab', { a: 'activate', id: ${home} }); true`);
  await go('/downloads');
  await sleep(3500);
  const files = [];
  const walk = (d) => { for (const n of readdirSync(d)) { const f = join(d, n); try { if (statSync(f).isDirectory()) walk(f); else if (readFileSync(f, 'utf8') === 'hostile download\n') files.push(relative(out, f)); } catch (e) { /* skip */ } } };
  walk(out);
  const outsideDl = files.filter((f) => !/^Downloads\//.test(f));
  check('downloads land only in Downloads, none hidden, no path in a name', !outsideDl.length && files.every((f) => !/^\./.test(f.slice(10)) && !f.slice(10).includes('/')),
    `${files.length} file(s): ${files.map((f) => f.slice(0, 50)).join(' | ')}`);
  check('a page without a tap gets one download, not six', files.length === 1, `${files.length} of 6 saved`);

  // ---- A7 Add to App Grid: a crafted name, ` and $ in the address
  await go('/app?q=`touch /tmp/pwned`$(id)%22');
  const appUrl = await bar('st.active.url');
  await bar(`buildMenu(); setMode('menu'); [...document.querySelectorAll('#menu button')].find((b) => b.textContent.startsWith('Add to App Grid')).click(); true`);
  const key = createHash('sha256').update(appUrl).digest('hex').slice(0, 12);
  const entryFile = join(out, '.local', 'share', 'applications', `myoni-app-${key}.desktop`);
  await waitFor(async () => existsSync(entryFile), 6000);
  const entry = existsSync(entryFile) ? readFileSync(entryFile, 'utf8') : '';
  const lines = entry.split('\n');
  const execLine = lines.find((x) => x.startsWith('Exec=')) || '';
  const m = /^Exec=\/bin\/sh "(?:[^"\\]|\\.)*" "((?:[^"\\]|\\.)*)" myoni-app-[0-9a-f]{12}$/.exec(execLine);
  // the Desktop Entry spec: a key file string first (\\ -> \), then the Exec quoting (\" \` \$ \\), then %% -> %
  const unq = m ? m[1].replace(/\\\\/g, '\\').replace(/\\(["`$\\])/g, '$1').replace(/%%/g, '%') : '';
  // the address as main/webapps.js execSafe writes it: " ` $ \\ percent-encoded
  const want = appUrl.replace(/["`$\\]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  check('Add to App Grid: one Name, one Exec, one group; the address comes back whole', entry &&
    lines.filter((x) => x.startsWith('Name=')).length === 1 && lines.filter((x) => x.startsWith('Exec=')).length === 1 &&
    lines.filter((x) => x === '[Desktop Entry]').length === 1 && unq === want && !/[`$]/.test(execLine),
    `${(lines.find((x) => x.startsWith('Name=')) || 'no entry').slice(0, 80)} | ${execLine.slice(0, 140)}`);
  const keyFileEscapes = execLine.match(/\\[^\\sntr]/g);
  if (keyFileEscapes)
    info('Exec has escapes a key file parser may refuse (GLib: "invalid escape")', [...new Set(keyFileEscapes)].join(' '));

  // ---- A8 "leave page?": Myoni asks; Stay keeps the page, Leave goes
  await bar(`api.send('tab', { a: 'new' }); true`);
  await sleep(500);
  const unloadTab = await bar('st.active.id');
  await go('/unload');
  const uc = await pageConn('/unload');
  let stayed = '', leftOk = false, asked = '';
  if (uc) {
    await tap(uc, 200, 150);
    await waitFor(async () => (await evalIn(uc, 'document.title')) === 'armed', 2000);
    await bar(`api.send('nav', { a: 'go', url: '${base}/idle?left' }); true`);
    asked = await waitFor(async () => (await bar(`mode === 'prompt' && $('promptyes').textContent + '/' + $('promptno').textContent`)), 3000);
    await bar(`$('promptno').click(); true`);
    await sleep(800);
    stayed = await evalIn(uc, 'location.pathname + " " + document.title');
    await bar(`api.send('nav', { a: 'go', url: '${base}/idle?left' }); true`);
    if (await waitFor(async () => (await bar(`mode === 'prompt'`)), 3000))
      await bar(`$('promptyes').click(); true`);
    leftOk = await waitFor(async () => (await list()).some((t) => t.type === 'page' && t.url.includes('/idle?left')), 4000);
    uc.close();
  }
  check('"leave page?": Myoni asks, Stay keeps the page, Leave goes', asked === 'Leave/Stay' && stayed === '/unload armed' && !!leftOk,
    `asked ${JSON.stringify(asked)}, after Stay ${JSON.stringify(stayed)}, after Leave left ${!!leftOk}`);
  await bar(`setMode('bar'); api.send('tab', { a: 'close', id: ${unloadTab} }); true`);
  await waitFor(async () => (await bar('st.tabs')) === 1, 3000);

  // ---- B a hijacked renderer: every channel, junk arguments, three senders
  await bar(`api.send('tab', { a: 'new' }); true`);
  await sleep(400);
  await go('/shareframe');   // a cross-site frame to send from
  await bar(`api.send('tab', { a: 'new' }); true`);   // this tab shown; the shareframe one in the background
  await sleep(400);
  await go('/idle');
  const fuzz = await main(`(async () => {
    const { ipcMain, webContents } = process.mainModule.require('electron');
    const cache = process.mainModule.constructor._cache;
    const store = Object.values(cache).find((m) => /[\\/]main[\\/]store\.js$/.test(m.filename)).exports;
    const before = JSON.stringify(store.settings);
    const web = webContents.getAllWebContents().filter((w) => /^https?:/.test(w.getURL()));
    const shown = web.find((w) => w.getURL().endsWith('/idle') && w.isFocused !== undefined) || web[0];
    const bg = web.find((w) => w.getURL().endsWith('/shareframe'));
    const sub = bg && bg.mainFrame.framesInSubtree.find((f) => f !== bg.mainFrame);
    const senders = [['shown tab, top frame', shown, shown && shown.mainFrame], ['background tab, cross-site frame', bg, sub], ['background tab, top frame', bg, bg && bg.mainFrame]].filter((s) => s[1] && s[2]);
    const big = 'x'.repeat(2000000);
    const junk = [[], [undefined], [null], [0], [-1], [1e308], [NaN], [''], [big], [[]], [{}],
      [JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}}}')],
      [{ a: 'close', id: 1 }], [{ a: 'go', url: 'file:///etc/passwd' }], [{ a: 'open', url: 'javascript:alert(1)' }],
      [{ url: 'file:///etc/passwd', title: '<img src=x>', text: big }], [{ key: 'searchEngine', value: 'evil' }],
      [{ a: 'trClear' }], [{ a: 'set', key: 'adblock', value: false }], ['javascript:alert(1)', 'x'], [1, { a: 1 }, [2]],
      [[[[[[[[[[[[[[[[[[[[[]]]]]]]]]]]]]]]]]]]]], [new Uint8Array(16)], [{ op: 'x', id: -1, texts: [big, big] }]];
    // (structured clone keeps such an object: no text or number can be made of it)
    const odd = { toString: 1, valueOf: 1 };
    junk.push([odd], [odd, odd], [Object.fromEntries(['a', 'on', 'kind', 'im', 'cur', 'anc', 'text', 'message', 'def', 'type', 'player', 'under', 'before', 'after', 'link', 'image', 'url', 'id', 'key', 'value', 'title', 'go'].map((k) => [k, odd]))],
      [{ on: 1, kind: odd, im: odd }], [{ vp: [odd, odd] }], [{ type: 'alert', message: odd }], [{ type: 'prompt', message: 'x', def: odd }]);
    const errors = new Map();
    const note = (ch, who, e) => { const k = ch + ' (' + who + '): ' + String(e && e.message || e).slice(0, 90); errors.set(k, (errors.get(k) || 0) + 1); };
    const ev = (w, f) => ({ sender: w, senderFrame: f, frameId: f.routingId, processId: f.processId, returnValue: undefined, ports: [], reply() {}, preventDefault() {} });
    const ons = ipcMain.eventNames().filter((c) => typeof c === 'string');
    const handles = ipcMain._invokeHandlers ? [...ipcMain._invokeHandlers.keys()] : [];
    for (const [who, w, f] of senders) {
      for (const ch of ons)
        for (const args of junk)
          for (const fn of ipcMain.listeners(ch)) {
            try { fn(ev(w, f), ...args); } catch (e) { note(ch, who, e); }
          }
      for (const ch of handles)
        for (const args of junk) {
          try {
            const r = ipcMain._invokeHandlers.get(ch)(ev(w, f), ...args);
            if (r && typeof r.then === 'function')
              await Promise.race([r.catch(() => {}), new Promise((res) => setTimeout(res, 150))]);
          } catch (e) { /* a handle's error goes back to the page */ }
        }
    }
    await new Promise((r) => setTimeout(r, 1500));
    return { ons: ons.length, handles: handles.length, senders: senders.map((s) => s[0]), errors: [...errors].map(([k, n]) => n + 'x ' + k),
      settingsChanged: before !== JSON.stringify(store.settings), polluted: ({}).polluted, tabs: web.length };
  })()`);
  if (typeof fuzz === 'string') {
    check('IPC fuzz ran', false, fuzz.slice(0, 300));
  } else {
    info('IPC fuzz', `${fuzz.ons} on() channels, ${fuzz.handles} handle() channels, as: ${fuzz.senders.join('; ')}`);
    check('junk IPC from pages throws no exception in the main process', !fuzz.errors.length, fuzz.errors.length ? `${fuzz.errors.length} kinds` : 'none');
    for (const e of fuzz.errors)
      console.log(`       ${e}`);
    check('junk IPC from pages changes no setting', !fuzz.settingsChanged);
    check('junk IPC from pages pollutes no prototype', fuzz.polluted === undefined, String(fuzz.polluted));
    check('Myoni still answers after the fuzz', (await bar('st.tabs')) >= 1 && String(await main('1 + 1')) === '2');
  }

  // ---- C well-formed messages from a hijacked renderer: each must do nothing
  // that the sender couldn't do anyway
  const helpers = `const { ipcMain, webContents, clipboard } = process.mainModule.require('electron');
    const all = webContents.getAllWebContents();
    const ev = (w, f) => ({ sender: w, senderFrame: f, frameId: f.routingId, processId: f.processId, returnValue: undefined, ports: [], reply() {}, preventDefault() {} });
    const send = (ch, w, f, ...a) => { for (const fn of ipcMain.listeners(ch)) fn(ev(w, f), ...a); };
    const call = (ch, w, f, ...a) => Promise.resolve(ipcMain._invokeHandlers.get(ch)(ev(w, f), ...a)).catch((e) => 'error');
    const bg = all.find((w) => w.getURL().endsWith('/shareframe'));
    const sub = bg.mainFrame.framesInSubtree.find((f) => f !== bg.mainFrame);
    const idle = all.find((w) => w.getURL().endsWith('/idle'));
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));`;
  // (questions the fuzz left open: answered no)
  for (let i = 0; i < 20 && (await bar(`mode === 'prompt'`)); i++) {
    await bar(`$('promptno').click(); true`);
    await sleep(200);
  }
  await go('/idle?fresh');   // (and the shown tab's own questions gone with its page)
  await go('/idle');
  await bar(`setMode('bar'); true`);
  const state = () => bar(`JSON.stringify([st.tabs, st.active.id, st.active.url])`);
  const before3 = await state();
  const c1 = await main(`(async () => { ${helpers}
    await clipboard.writeText('untouched');
    const out = {};
    for (const [w, f] of [[bg, bg.mainFrame], [bg, sub]]) {
      send('page:copy', w, f, { text: 'from a hidden tab' });
      send('page:context', w, f, { link: 'http://127.0.0.1/x', x: 1, y: 1 });
      send('page:swipe', w, f, { go: 'back' });
      send('bar:do', w, f, { a: 'set', key: 'adblock', value: false });
      send('bar:tab', w, f, { a: 'newPrivate' });
      send('bar:nav', w, f, { a: 'go', url: 'http://127.0.0.1/hijack' });
      send('bar:menu', w, f, { a: 'quit' });
      out.share = await call('page:share', w, f, { text: 'x' });
      out.files = await call('page:files', w, f, { accept: '*/*', multiple: true });
      out.choose = await call('page:choose', w, f, { options: [{ label: 'a' }] });
      out.settings = await call('bar:get', w, f, { what: 'settings' });
      out.history = await call('bar:get', w, f, { what: 'history' });
      out.dir = await call('bar:get', w, f, { what: 'dir', path: '' });
      out.pw = await call('bar:pw', w, f, { op: 'status' });
      out.notify = await call('notify:show', w, f, { title: 'spam', body: 'x' });
    }
    await wait(800);
    out.clip = await clipboard.readText();
    return out;
  })()`);
  const mode3 = await bar(`mode === 'prompt' ? 'prompt: ' + $('prompttext').textContent.slice(0, 80) + ' / ' + $('promptyes').textContent : mode`);
  check('a hidden tab: no clipboard, menu, sharing, picker or navigation', typeof c1 === 'object' && c1.clip === 'untouched' && !c1.share.ok &&
    c1.files === null && c1.choose === -1 && mode3 === 'bar' && (await state()) === before3, `${JSON.stringify(c1)} mode ${mode3}`);
  check('a page\'s bar:* messages: nothing answered or changed', typeof c1 === 'object' && c1.settings === null && c1.history === null && c1.dir === null && c1.pw === null && c1.notify.ok === 0,
    JSON.stringify(c1));

  // an ordinary page in a hidden tab asks for the location: not over the shown one
  const hidden = await pageConn('/shareframe');
  if (hidden) {
    await evalIn(hidden, `navigator.geolocation.getCurrentPosition(() => {}, () => {}); true`).catch(() => {});
    await sleep(1500);
    check('a hidden tab\'s permission question doesn\'t show over the current page', (await bar('mode')) !== 'prompt', await bar(`$('prompttext').textContent`));
    hidden.close();
  }

  await go('/doc.pdf').catch(() => {});
  const isView = `all.find((w) => w.getURL().startsWith('myoni-pdf://viewer/pdf.html'))`;
  const view = await waitFor(async () => main(`(() => { ${helpers} return !!${isView}; })()`).then((x) => x === true), 8000);
  check('(a PDF opens in the viewer)', !!view);
  if (view) {
    await sleep(1500);
    const dl = () => (existsSync(join(out, 'Downloads')) ? readdirSync(join(out, 'Downloads')).sort().join() : '');
    const d0 = dl(), s0 = await state();
    const c2 = await main(`(async () => { ${helpers}
      const v = ${isView}, f = v.mainFrame;
      for (let i = 0; i < 5; i++) send('pdf:saved', v, f, Buffer.from('%PDF-1.4 planted'));
      for (let i = 0; i < 20; i++) send('pdf:download', v, f);
      for (const u of ['file:///etc/passwd', 'javascript:alert(1)', 'myoni-pdf://viewer/x']) send('pdf:link', v, f, u);
      send('bar:do', v, f, { a: 'set', key: 'adblock', value: false });
      send('page:swipe', v, f, { go: 'back' });
      const out = { settings: await call('bar:get', v, f, { what: 'settings' }), pw: await call('bar:pw', v, f, { op: 'status' }) };
      await wait(2000);
      return out;
    })()`);
    check('the PDF view, without a touch: no file written or downloaded', dl() === d0, `before [${d0}] after [${dl()}]`);
    check('... and nothing else: no other address, no toolbar answers', (await state()) === s0 && c2.settings === null && c2.pw === null, `${JSON.stringify(c2)} ${await state()}`);
  }

  // the cover's picture (ui/cover.js) with a title as long as a page likes
  const t9 = Date.now();
  await main(`(() => { ${helpers} all.find((w) => w.getURL().endsWith('ui/bar.html')).send('ui:cover', { id: -1, kind: 'page', w: 300, h: 480, title: 'W'.repeat(300000), sub: 'x', now: { title: 'W'.repeat(300000), sub: '' } }); return 1; })()`);
  await sleep(400);   // (it draws once its fonts are there)
  const free = await Promise.race([bar('1 + 1'), sleep(8000)]);
  check('a cover title of 300,000 letters doesn\'t hold up the toolbar', free === 2 && Date.now() - t9 < 2000, `${Date.now() - t9} ms`);

  // a flood of messages that are logged
  await go('/idle');
  const logLines = () => run.log().split('\n').length;
  const l0 = logLines();
  await main(`(async () => { ${helpers}
    const w = all.find((x) => x.getURL().endsWith('/idle'));
    for (let i = 0; i < 5000; i++) send('page:tap-log', w, w.mainFrame, { player: 'x'.repeat(30), under: 'y'.repeat(120) });
    await wait(1000);
  })()`);
  check('5000 logged messages from a page: the log takes a few hundred lines', logLines() - l0 < 600, `${logLines() - l0} lines`);
  check('Myoni still answers', String(await main('1 + 1')) === '2' && (await bar('st.tabs')) >= 1);
} catch (e) {
  console.log(`FAILED: ${e.stack || e}`);
  fails++;
} finally {
  const fs = await import('node:fs');
  fs.writeFileSync(join(out, 'myoni.log'), run.log());
  console.log(`${fails ? fails + ' FAIL(s)' : 'all checks passed'}; log in ${join(out, 'myoni.log')}`);
  run.child.kill('SIGTERM');
  server.close();
  setTimeout(() => process.exit(fails ? 1 : 0), 1500);
}
