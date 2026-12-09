// m1test.mjs -- M1 features on the PC, against a small local web server:
// find in page, bookmark, history suggestions, swipe back, a permission
// question, an interrupted download resumed, ad blocking, settings.
//
//   node tools/m1test.mjs <electron> <app dir> <out dir>
//
// Prints one line per check ("ok" / "FAIL") and saves screenshots like
// hosttest.mjs (tools/composite.py merges them). Development only.
import http from 'node:http';
import { writeFileSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn, stepper } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const SIZE = 4 * 1024 * 1024, CUT = 1536 * 1024;
const body = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++)
  body[i] = i % 251;

const hits = { ranges: [] };
let fileRequests = 0;
let resumeAllowed = false;  // until the test presses Resume, every try breaks
let resume2Allowed = false;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const html = (s) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(s); };
  if (u.pathname === '/a')
    return html('<title>Alpha needle page</title><body style="font:18px sans-serif;margin:0;padding:12px">' +
      '<p>needle one</p><p>a needle two</p><p>needle three</p><p><a href="/b">to Beta</a></p>' +
      '<div style="height:1200px"></div>' +
      '<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script></body>');
  if (u.pathname === '/b')
    return html('<title>Beta page</title><body style="font:18px sans-serif;padding:12px;height:1400px">Beta</body>');
  if (u.pathname === '/geo')
    return html('<title>Where</title><body style="font:18px sans-serif;padding:12px"><p id=r>asking</p><script>' +
      'navigator.geolocation.getCurrentPosition(()=>r.textContent="got",e=>r.textContent="error "+e.code)</script></body>');
  if (u.pathname === '/file' || u.pathname === '/file2') {
    fileRequests++;
    const second = u.pathname === '/file2';
    const range = /bytes=(\d+)-/.exec(req.headers.range || '');
    const head = { 'content-type': 'application/octet-stream', 'etag': '"v1"', 'accept-ranges': 'bytes',
                   'last-modified': 'Tue, 01 Dec 2026 10:00:00 GMT',
                   'content-disposition': `attachment; filename="${second ? 'test2.bin' : 'test.bin'}"` };
    if (range) {
      const from = +range[1];
      hits.ranges.push(from);
      if (!resumeAllowed || (second && !resume2Allowed)) {     // Chromium's own retries fail too
        res.socket.destroy();
        return;
      }
      res.writeHead(206, Object.assign(head, { 'content-length': SIZE - from,
        'content-range': `bytes ${from}-${SIZE - 1}/${SIZE}` }));
      return res.end(body.subarray(from));
    }
    res.writeHead(200, Object.assign(head, { 'content-length': SIZE }));
    if (fileRequests === 1 || second) {   // the first time the connection breaks
      res.write(body.subarray(0, CUT));
      setTimeout(() => res.socket.destroy(), 300);
      return;
    }
    return res.end(body);
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const P = server.address().port;
const base = `http://127.0.0.1:${P}`;

const run = launch(electron, appDir, out, `${base}/a`, {}, 9334);
const step = stepper(out);
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};

async function waitFor(fn, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v || Date.now() - t0 > ms)
      return v;
    await sleep(150);
  }
}

try {
  const l = await targets(run.port);
  const barT = l.find((t) => t.url.endsWith('ui/bar.html'));
  const pageT = l.find((t) => t !== barT && t.type === 'page');
  const barC = connect(barT.webSocketDebuggerUrl);
  const pageC = connect(pageT.webSocketDebuggerUrl);
  await barC.ready;
  await pageC.ready;
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Alpha needle page');
  await sleep(500);
  const bar = (js) => evalIn(barC, js);
  const menuItem = (label) => bar(`buildMenu(); setMode('menu');
    [...document.querySelectorAll('#menu button')].find((b) => b.textContent === ${JSON.stringify(label)}).click(); true`);

  // ---- ad blocking (the real ad host: blocked before any network use)
  const blocked = await bar('st.active.blocked');
  check('ad script blocked', blocked >= 1, `${blocked} request(s) blocked on the page`);

  // ---- find in page
  await menuItem('Find in page');
  await sleep(200);
  await barC.send('Input.insertText', { text: 'needle' });
  const count = await waitFor(async () => { const c = await bar(`$('findcount').textContent`); return /\/3$/.test(c) && c; });
  check('find in page counts 3', !!count, String(count));
  await step('find', pageC, barC);
  await bar(`setMode('bar')`);

  // ---- bookmark
  await menuItem('Bookmark');
  await sleep(300);
  check('page bookmarked', await bar('st.active.bookmarked === true'));

  // ---- navigate, then swipe back from the middle of the page
  // A real tap: entries added without a user gesture are skipped by Back.
  const r = await evalIn(pageC, `(() => { const b = document.querySelector('a').getBoundingClientRect();
    return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  for (const type of ['mousePressed', 'mouseReleased'])
    await pageC.send('Input.dispatchMouseEvent', { type, x: r[0], y: r[1], button: 'left', clickCount: 1 });
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Beta page');
  await sleep(600);
  const touch = (type, x, y) => pageC.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await touch('touchStart', 200, 400);
  for (let x = 210; x <= 340; x += 10) {
    await touch('touchMove', x, 402);
    await sleep(16);
  }
  await step('swipe-arrow', pageC, barC);
  await touch('touchEnd');
  const back = await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Alpha needle page');
  check('swipe right goes back', !!back);
  // a vertical drag must not navigate
  await touch('touchStart', 200, 600);
  for (let y = 590; y >= 300; y -= 20)
    await touch('touchMove', 205, y);
  await touch('touchEnd');
  await sleep(600);
  check('vertical drag does not navigate', (await evalIn(pageC, 'document.title')) === 'Alpha needle page');

  // ---- history and bookmark suggestions in the address editor
  await bar(`$('site').click()`);
  await sleep(300);
  await barC.send('Input.insertText', { text: 'beta' });
  const sug = await waitFor(async () => bar(`[...document.querySelectorAll('#suggest li')].map((li) => li.textContent).join(' | ')`)
    .then((t) => /Beta page/.test(t) && t));
  check('history suggestion', !!sug, String(sug).slice(0, 120));
  await step('editor-suggest', pageC, barC);
  await bar(`$('cancel').click()`);

  // ---- panels
  await menuItem('Bookmarks');
  await sleep(400);
  check('bookmarks panel lists the page', /Alpha needle page/.test(await bar(`$('panelbody').textContent`)));
  await step('bookmarks', pageC, barC);
  await menuItem('History');
  await sleep(400);
  const hist = await bar(`$('panelbody').textContent`);
  check('history panel', /Alpha needle page/.test(hist) && /Beta page/.test(hist));
  await step('history', pageC, barC);
  await bar(`setMode('bar')`);

  // ---- a permission question
  await evalIn(pageC, `location.href = '/geo'`);
  const asked = await waitFor(async () => bar(`mode === 'prompt' && $('prompttext').textContent`));
  check('location prompt shown', !!asked, String(asked));
  await step('prompt', pageC, barC);
  await bar(`$('promptno').click()`);
  const res = await waitFor(async () => { const t = await evalIn(pageC, `document.getElementById('r').textContent`); return t !== 'asking' && t; });
  check('blocked answer reaches the page', res === 'error 1', String(res));
  await evalIn(pageC, 'location.reload()');
  await sleep(1200);
  check('answer remembered (no second prompt)', (await bar('mode')) !== 'prompt' &&
    (await evalIn(pageC, `document.getElementById('r').textContent`)) === 'error 1');

  // ---- a download that breaks, then resumes
  await evalIn(pageC, `location.href = '/file'`);
  const stopped = await waitFor(async () => bar(`api.invoke('get', {what: 'downloads'}).then((l) => l[0] && l[0].state)`)
    .then((s) => s === 'interrupted' && s), 8000);
  check('download interrupted', !!stopped);
  await menuItem('Downloads');
  await sleep(400);
  await step('download-stopped', pageC, barC);
  resumeAllowed = true;
  await bar(`[...document.querySelectorAll('#panelbody button')].find((b) => b.textContent === 'Resume').click()`);
  const done = await waitFor(async () => bar(`api.invoke('get', {what: 'downloads'}).then((l) => l[0] && l[0].state)`)
    .then((s) => s === 'completed' && s), 8000);
  const f = join(out, 'Downloads', 'test.bin');
  const okFile = existsSync(f) && statSync(f).size === SIZE && Buffer.compare(readFileSync(f), body) === 0;
  check('download resumed and complete', !!done && okFile,
    `ranges requested from ${JSON.stringify(hits.ranges)}, file ${existsSync(f) ? statSync(f).size : 'missing'} bytes`);
  await sleep(300);
  await step('download-done', pageC, barC);

  // ---- settings
  await bar(`setMode('bar')`);
  await menuItem('Settings');
  await sleep(500);
  const settingsText = await bar(`$('panelbody').textContent`);
  check('settings list the location answer', /127\.0\.0\.1[^]*Location: blocked/.test(settingsText));
  await step('settings', pageC, barC);
  await bar(`setMode('bar')`);

  // ---- a second download breaks; Myoni quits; after a restart it resumes
  await evalIn(pageC, `location.href = '/file2'`);
  await waitFor(async () => bar(`api.invoke('get', {what: 'downloads'}).then((l) => l[0] && l[0].name === 'test2.bin' && l[0].state)`)
    .then((s) => s === 'interrupted' && s), 8000);

  // ---- quit from the menu: saved and gone
  await menuItem('Quit');
  await waitFor(async () => run.child.exitCode !== null || run.child.signalCode !== null, 5000);
  check('quit', /exit now \(saved\)/.test(run.log()));
  barC.close();
  pageC.close();

  const run2 = launch(electron, appDir, out, `${base}/b`, {}, 9336);
  try {
    const l2 = await targets(run2.port);
    const barT2 = l2.find((t) => t.url.endsWith('ui/bar.html'));
    const barC2 = connect(barT2.webSocketDebuggerUrl);
    await barC2.ready;
    await sleep(800);
    const bar2 = (js) => evalIn(barC2, js);
    const listed = await bar2(`api.invoke('get', {what: 'downloads'}).then((l) => l.map((d) => d.name + ':' + d.state).join(','))`);
    check('downloads kept across a restart', /test2\.bin:interrupted/.test(listed) && /test\.bin:completed/.test(listed), listed);
    resume2Allowed = true;
    await bar2(`openPanel('downloads')`);
    await sleep(400);
    await bar2(`[...document.querySelectorAll('#panelbody button')].find((b) => b.textContent === 'Resume').click()`);
    const done2 = await waitFor(async () => bar2(`api.invoke('get', {what: 'downloads'}).then((l) => l[0] && l[0].state)`)
      .then((s) => s === 'completed' && s), 8000);
    const f2 = join(out, 'Downloads', 'test2.bin');
    const ok2 = existsSync(f2) && statSync(f2).size === SIZE && Buffer.compare(readFileSync(f2), body) === 0;
    check('resumed after a restart and complete', !!done2 && ok2,
      `ranges ${JSON.stringify(hits.ranges.slice(-3))}, file ${existsSync(f2) ? statSync(f2).size : 'missing'} bytes`);
    barC2.close();
  } finally {
    writeFileSync(join(out, 'myoni2.log'), run2.log());
    try { run2.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  }
} catch (e) {
  console.log('error: ' + (e && e.stack || e));
  results.push(false);
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  writeFileSync(join(out, 'myoni.log'), run.log());
  console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
}
