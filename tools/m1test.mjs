// m1test.mjs -- M1 features on the PC, against a small local web server:
// pinch zoom, find in page, bookmark, history suggestions, swipe back, a permission
// question, an interrupted download resumed, ad blocking, settings.
//
//   node tools/m1test.mjs <electron> <app dir> <out dir>
//
// Prints one line per check ("ok" / "FAIL") and saves screenshots like
// hosttest.mjs (tools/composite.py merges them). Development only.
import http from 'node:http';
import { writeFileSync, readFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { sleep, launch, targets, connect, evalIn, stepper, tap, pinch } from './cdp.mjs';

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
      '<p><a id="c" href="/c">to Carousel</a></p>' +
      '<div style="height:1200px"></div>' +
      '<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script></body>');
  // A file input for images; the page notes what it got.
  if (u.pathname === '/upload')
    return html('<title>Upload</title><body style="margin:0"><input id="f" type="file" accept="image/*" ' +
      'style="position:absolute;left:20px;top:20px;width:200px;height:60px"><script>' +
      'f.addEventListener("change",async()=>{const x=f.files[0];window.got=x?x.name+" "+x.size+" "+x.type+" "+' +
      '(await x.arrayBuffer()).byteLength:"none"});f.addEventListener("cancel",()=>{window.cancelled=true})</script></body>');
  // Dropdowns: a plain select (groups, an option turned off, a hidden one), a
  // list-style one (size 4, Chromium's own), a button calling showPicker();
  // the page notes the events it gets.
  if (u.pathname === '/select')
    return html('<title>Select</title><body style="margin:0;font:18px sans-serif"><label for="s">Fruit</label>' +
      '<select id="s" style="position:absolute;left:20px;top:40px;width:220px;height:50px">' +
      '<option value="a">Apple</option><optgroup label="Yellow"><option value="b">Banana</option>' +
      '<option value="l" disabled>Lemon</option></optgroup><option value="h" hidden>Hidden</option>' +
      '<option value="c">Cherry</option></select>' +
      '<select id="m" size="4" style="position:absolute;left:20px;top:120px;width:220px;height:120px">' +
      '<option>One</option><option>Two</option></select>' +
      '<button id="b" style="position:absolute;left:20px;top:280px;width:220px;height:50px" ' +
      'onclick="s.showPicker()">pick</button><script>window.ev=[];' +
      's.addEventListener("input",()=>ev.push("input:"+s.value));s.addEventListener("change",()=>ev.push("change:"+s.value));' +
      'for(const k of ["pointerdown","mousedown","click","change"])m.addEventListener(k,()=>ev.push("m-"+k+":"+m.selectedIndex))</script></body>');
  // A fixed background, the site's rule !important (Myoni makes it scroll)
  if (u.pathname === '/fixedbg')
    return html('<title>Fixed bg</title><body style="background: linear-gradient(#fff, #69c) fixed !important;' +
      'margin:0"><div id="d" style="height:3000px;background:url(data:image/gif;base64,R0lGODlhAQABAAAAACw=) fixed"></div></body>');
  // A OneTrust cookie banner (its markup; the reject button records the answer).
  if (u.pathname === '/consent')
    return html('<title>Consent</title><body><p>shop</p><div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" ' +
      'style="position:fixed;bottom:0;left:0;right:0;height:200px;background:#eee">We use cookies ' +
      '<button id="onetrust-accept-btn-handler" onclick="window.answer=\'accept\';this.parentNode.style.display=\'none\'">Accept</button>' +
      '<button id="onetrust-reject-all-handler" onclick="window.answer=\'reject\';this.parentNode.style.display=\'none\'">Reject all</button>' +
      '</div></div></body>');
  // Two carousels with passive listeners, no touch-action, no preventDefault:
  // #c1 follows the finger, #c2 slides only when the finger lifts.
  if (u.pathname === '/c')
    return html('<title>Carousel</title><body style="margin:0;font:18px sans-serif">' +
      '<div style="overflow:hidden;height:150px"><div id="c1" style="height:150px;background:#c84">follows</div></div>' +
      '<div style="overflow:hidden;height:150px"><div id="c2" style="height:150px;background:#48c;transition:transform .3s">slides</div></div>' +
      '<div style="height:1400px">plain</div><script>' +
      'let x0=0;c1.addEventListener("touchstart",e=>{x0=e.touches[0].clientX},{passive:true});' +
      'c1.addEventListener("touchmove",e=>{c1.style.transform="translateX("+(e.touches[0].clientX-x0)+"px)"},{passive:true});' +
      'let y0=0;c2.addEventListener("touchstart",e=>{y0=e.touches[0].clientX},{passive:true});' +
      'c2.addEventListener("touchend",e=>{if(e.changedTouches[0].clientX-y0>50)c2.style.transform="translateX(100%)"},{passive:true});' +
      '</script></body>');
  // Content a script adds 0.8 s after the load event (too late for
  // Chromium's own scroll restore on Back), a link pinned to the top.
  if (u.pathname === '/late')
    return html('<title>Late</title><body style="margin:0;font:18px sans-serif">' +
      '<a id="l" href="/b" style="position:fixed;top:0;left:0;padding:20px;background:#ff0">to Beta</a><div id="box"></div><script>' +
      'addEventListener("load",()=>setTimeout(()=>{for(let i=0;i<80;i++){const d=document.createElement("div");' +
      'd.style.height="100px";d.textContent="row "+i;box.append(d)}},800))</script></body>');
  // A feed that loads 20 more rows (2000 px) when the bottom comes near, as Reddit's does.
  if (u.pathname === '/feed')
    return html('<title>Feed</title><body style="margin:0;font:18px sans-serif">' +
      '<a id="l" href="/b" style="position:fixed;top:0;left:0;padding:20px;background:#ff0">to Beta</a><div id="box"></div><script>' +
      'let n=0,busy=false;function more(){busy=true;setTimeout(()=>{for(let i=0;i<20;i++){const d=document.createElement("div");' +
      'd.style.height="100px";d.textContent="post "+(n++);box.append(d)}busy=false},200)}' +
      'addEventListener("load",more);addEventListener("scroll",()=>{if(!busy&&scrollY+innerHeight>document.documentElement.scrollHeight-300)more()})' +
      '</script></body>');
  // Like YouTube's watch page: a container that stops and prevents every
  // touchmove, while nothing slides.
  if (u.pathname === '/stop')
    return html('<title>Stop</title><body style="margin:0;font:18px sans-serif"><div id="w" style="height:1600px">below the player</div><script>' +
      'w.addEventListener("touchmove",e=>{e.stopPropagation();e.preventDefault()},{passive:false})</script></body>');
  if (u.pathname === '/b')
    return html('<title>Beta page</title><body style="font:18px sans-serif;padding:12px;height:1400px">Beta ' +
      '<a id="s" href="/stop" style="display:inline-block;padding:10px">to Stop</a> ' +
      '<a id="nt" href="/n" target="_blank" style="display:inline-block;padding:10px">in a new tab</a></body>');
  if (u.pathname === '/n')
    return html('<title>New tab page</title><body style="font:18px sans-serif;padding:12px;height:1400px">opened by a link</body>');
  // location allowed (a fixed position, MYONI_FAKE_LOC), a watch too
  if (u.pathname === '/geo2')
    return html('<title>Where2</title><body><p id=r>asking</p><script>' +
      'navigator.geolocation.getCurrentPosition(p=>{r.textContent=[p.coords.latitude,p.coords.longitude,p.coords.accuracy,' +
      'p instanceof GeolocationPosition,JSON.parse(JSON.stringify(p)).coords.latitude].join(" ")},e=>r.textContent="error "+e.code);' +
      'navigator.geolocation.watchPosition(p=>{window.watched=(window.watched||0)+1})</script></body>');
  if (u.pathname === '/note')
    return html('<title>Note</title><body><script>window.events=[];Notification.requestPermission().then(p=>{window.perm=p;' +
      'if(p==="granted"){const n=new Notification("Hello",{body:"from the test",tag:"t"});n.onshow=()=>events.push("show");' +
      'n.addEventListener("error",()=>events.push("error"));window.isN=n instanceof Notification}})</script></body>');
  if (u.pathname === '/mail')
    return html('<title>Mail</title><body style="margin:0"><a id=m href="mailto:someone@example.org?subject=hi" ' +
      'style="display:block;padding:30px;background:#ddd">mail</a></body>');
  if (u.pathname === '/icon.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml' });
    return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="192" height="192"><rect width="192" height="192" fill="#2a7"/></svg>');
  }
  if (u.pathname === '/article') {
    const para = (i) => `<p>Paragraph ${i} of the reader test. ` + 'The quick brown fox jumps over the lazy dog, again and again, so there is text enough. '.repeat(4) + '</p>';
    return html('<title>Reader test article</title><link rel="icon" href="/icon.svg" sizes="192x192"><body>' +
      '<nav><a href="/a">Home</a> <a href="/b">Other</a></nav><article><h1>Reader test headline</h1>' +
      '<p class="byline">By Test Writer</p>' + [1, 2, 3, 4, 5, 6, 7, 8].map(para).join('') +
      '<p><img src="/icon.svg" onerror="window.bad=1" alt="pic"> <a href="/b" onclick="window.bad=1">a link to Beta</a></p>' +
      '<script>window.inArticle=1</script></article><footer>footer links</footer></body>');
  }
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

// a fixed position for location; the cover's files under out/run
const runDir = join(out, 'run');
mkdirSync(runDir, { recursive: true });
const run = launch(electron, appDir, out, `${base}/a`,
  { MYONI_FAKE_LOC: '60.17,24.94,15', MYONI_TEST_OPEN: '1', XDG_RUNTIME_DIR: runDir }, 9334,
  ['myoni-entry:/myoni-browser']);   // as myoni-app.sh starts Myoni

// Lipstick's window-to-icon match (JollaSystemInfo.matchingPidForCommand,
// from lipstick's code): the entry's Exec split on whitespace, invoker /
// sailjail / sailfish-qml and words starting with '-' or of <= 2 characters
// skipped; each other word scores its length when it equals one of the
// process's /proc/<pid>/cmdline arguments, whole or after its last '/'.
function lipstickScore(exec, pid) {
  let args = [];
  try {
    args = readFileSync(`/proc/${pid}/cmdline`, 'latin1').split('\0').filter(Boolean);
  } catch (e) {
    return -1;
  }
  return exec.split(/\s+/).filter((w) => w.length > 2 && !w.startsWith('-') &&
    !/^(\/usr\/bin\/)?(invoker|sailjail|sailfish-qml)$/.test(w))
    .reduce((n, w) => n + (args.some((a) => a === w || a.slice(a.lastIndexOf('/') + 1) === w) ? w.length : 0), 0);
}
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

  // ---- lipstick can tie Myoni's window to its App Grid icon (Chromium
  // joins its command line into one argument: the marker goes last, after a '/')
  const myoniExec = '/bin/sh "/home/defaultuser/myoni/myoni-app.sh" myoni-browser';
  const appExec = '/bin/sh "/home/defaultuser/myoni/myoni-app.sh" "https://a.example/" myoni-app-0123456789ab';
  const sMain = lipstickScore(myoniExec, run.child.pid), sOther = lipstickScore(appExec, run.child.pid);
  check('lipstick matches Myoni\'s window to its icon (only)', sMain > 0 && sOther === 0,
    `score ${sMain} / web app's ${sOther}; ${readFileSync(`/proc/${run.child.pid}/cmdline`, 'latin1').slice(-60)}`);

  // ---- pinch zoom on a tab's first page (Electron starts tabs at 1-1;
  // the first page once lost a preload-only fix), then back to 1x so the
  // taps below land where they aim
  await pinch(pageC, 200, 400, 80, 200);
  await sleep(300);
  const zoomed = await evalIn(pageC, 'visualViewport.scale');
  check('pinch out zooms the page', zoomed > 1.4, `scale ${zoomed}`);
  await pinch(pageC, 200, 400, 240, 40);
  await sleep(300);
  const unzoomed = await evalIn(pageC, 'visualViewport.scale');
  check('pinch in goes back to 1x (no smaller)', Math.abs(unzoomed - 1) < 0.01, `scale ${unzoomed}`);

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
  await tap(pageC, r[0], r[1]);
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
  // swipes on carousels stay the site's; beside them, Back
  const c = await evalIn(pageC, `(() => { const e = document.getElementById('c'); e.scrollIntoView({ block: 'center' });
    const b = e.getBoundingClientRect();
    return [b.left + 10, b.top + b.height / 2]; })()`);
  await tap(pageC, c[0], c[1]);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Carousel');
  await sleep(600);
  const swipeAt = async (y) => {
    await touch('touchStart', 120, y);
    for (let x = 130; x <= 320; x += 10) {
      await touch('touchMove', x, y + 1);
      await sleep(16);
    }
    await touch('touchEnd');
    await sleep(700);
    return evalIn(pageC, 'document.title');
  };
  check('swipe on a carousel that follows the finger stays', (await swipeAt(75)) === 'Carousel');
  check('swipe on a carousel that slides on release stays', (await swipeAt(225)) === 'Carousel');
  check('swipe beside the carousels goes back', (await swipeAt(500)) === 'Alpha needle page');

  // ---- Back to a page whose content comes after loading: same place again
  await evalIn(pageC, `location.href = '/late'`);
  await waitFor(async () => (await evalIn(pageC, 'document.querySelectorAll("#box div").length')) === 80);
  await evalIn(pageC, 'scrollTo(0, 3000)');
  await sleep(500);
  await tap(pageC, 40, 30);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Beta page');
  await sleep(300);
  await bar(`nav('back')`);
  const ys = [];
  await waitFor(async () => {
    const v = await evalIn(pageC, 'document.title === "Late" ? Math.round(scrollY) : -1');
    if (ys[ys.length - 1] !== v)
      ys.push(v);
    return v === 3000;
  }, 4000);
  check('Back restores the scroll position on a late page', ys[ys.length - 1] === 3000, ys.join(' -> '));

  // ---- Back to a feed that only grows as you scroll: 6000 px down needs 3 more loads
  await evalIn(pageC, `location.href = '/feed'`);
  await waitFor(async () => (await evalIn(pageC, 'document.querySelectorAll("#box div").length')) >= 20);
  for (let i = 0; i < 6 && (await evalIn(pageC, 'document.documentElement.scrollHeight')) < 7500; i++) {
    await evalIn(pageC, 'scrollTo(0, document.documentElement.scrollHeight)');
    await sleep(500);
  }
  await evalIn(pageC, 'scrollTo(0, 6000)');
  await sleep(500);
  await tap(pageC, 40, 30);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Beta page');
  await sleep(300);
  await bar(`nav('back')`);
  const fy = [];
  await waitFor(async () => {
    const v = await evalIn(pageC, 'document.title === "Feed" ? Math.round(scrollY) : -1');
    if (fy[fy.length - 1] !== v)
      fy.push(v);
    return v === 6000;
  }, 6000);
  check('Back restores the position in a growing feed', fy[fy.length - 1] === 6000, fy.join(' -> '));

  // ---- a swipe on a page that stops and prevents its touchmoves (YouTube): back
  // (real taps: Back skips entries left by script without a user gesture)
  await tap(pageC, 40, 30);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Beta page');
  await sleep(500);
  const sl = await evalIn(pageC, `(() => { const b = document.getElementById('s').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  await tap(pageC, sl[0], sl[1]);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Stop');
  await sleep(800);
  check('swipe back where the page prevents its moves', (await swipeAt(400)) === 'Beta page');

  // ---- a tab a link opened: Back (a swipe) there closes it, back to the opener
  const nl = await evalIn(pageC, `(() => { const b = document.getElementById('nt').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
  const tabsBefore = await bar('st.tabs');
  await tap(pageC, nl[0], nl[1]);
  const opened = await waitFor(async () => (await bar('st.active.title')) === 'New tab page' && (await bar('st.active.canBack')) === true);
  check('a link with target=_blank opens a tab that can go back', !!opened && (await bar('st.tabs')) === tabsBefore + 1,
        `${await bar('st.tabs')} tabs, canBack ${await bar('st.active.canBack')}`);
  const nT = (await targets(run.port)).find((t) => t.url.endsWith('/n'));
  const nC = connect(nT.webSocketDebuggerUrl);
  await nC.ready;
  await sleep(600);
  const nTouch = (type, x, y) => nC.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  await nTouch('touchStart', 120, 400);
  for (let x = 130; x <= 320; x += 10) {
    await nTouch('touchMove', x, 401);
    await sleep(16);
  }
  await nTouch('touchEnd').catch(() => {});
  const returned = await waitFor(async () => (await bar('st.active.title')) === 'Beta page' && (await bar('st.tabs')) === tabsBefore);
  check('swipe back in that tab closes it and returns to the opener', !!returned,
        `${await bar('st.tabs')} tabs, showing ${await bar('st.active.title')}; ${(run.log().match(/tab \d+ closed, back to tab \d+/) || ['no close'])[0]}`);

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
  // page colours: the PC has no ambience (dconf), which counts as dark
  const darkQ = `matchMedia('(prefers-color-scheme: dark)').matches`;
  check('page colours follow the ambience (dark on the PC)', (await evalIn(pageC, darkQ)) === true);
  await bar(`api.send('do', { a: 'set', key: 'pageColors', value: 'light' }); true`);
  check('page colours set to light reach the page', await waitFor(async () => (await evalIn(pageC, darkQ)) === false, 3000));
  await bar(`api.send('do', { a: 'set', key: 'pageColors', value: 'ambience' }); true`);
  await waitFor(async () => (await evalIn(pageC, darkQ)) === true, 3000);
  check('settings offer page colours', /Page colours[^]*Darken all pages/.test(settingsText));
  await bar(`setMode('bar')`);

  // ---- cookie pop-ups answered "reject" (main/consent.js)
  check('settings offer rejecting cookie pop-ups', /Reject cookie pop-ups/.test(settingsText));
  await evalIn(pageC, `location.href = '/consent'`);
  const answer = await waitFor(async () => evalIn(pageC, 'window.answer || null'), 8000);
  check('cookie pop-up rejected', answer === 'reject', String(answer));

  // ---- file uploads (main/files.js): the picker in the bar, only image files
  // offered for accept=image/*, the file reaches the page; Back cancels
  for (const [d, n, bytes] of [['Pictures', 'photo.png', 1234], ['Documents', 'notes.pdf', 50], ['Downloads', 'readme.txt', 10]]) {
    mkdirSync(join(out, d), { recursive: true });
    writeFileSync(join(out, d, n), Buffer.alloc(bytes, 7));
  }
  await evalIn(pageC, `location.href = '/upload'`);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Upload');
  await tap(pageC, 60, 40);
  const pickText = await waitFor(async () => {
    const t = await bar(`mode === 'panel' && panelKind === 'files' && $('panelbody').textContent`);
    return t && /photo\.png/.test(t) && t;
  }, 5000);
  check('a file input opens the picker', !!pickText, String(pickText).slice(0, 120));
  check('the picker offers only what the site accepts', !!pickText && !/readme\.txt|notes\.pdf/.test(pickText) && /Places[^]*Pictures/.test(pickText));
  await bar(`[...document.querySelectorAll('#panelbody .row')].find((r) => /photo\.png/.test(r.textContent)).querySelector('.rowtext').click(); true`);
  const got = await waitFor(async () => evalIn(pageC, 'window.got || null'), 5000);
  check('the picked file reaches the page', got === 'photo.png 1234 image/png 1234', String(got));
  await tap(pageC, 60, 40);
  await waitFor(async () => bar(`mode === 'panel' && panelKind === 'files'`), 5000);
  await bar(`$('paneldone').click(); true`);
  check('Back in the picker cancels', await waitFor(async () => evalIn(pageC, 'window.cancelled === true'), 3000));

  // ---- dropdowns (main/choices.js): a tap shows Myoni's list in the bar
  // (Chromium's desktop pop-up takes no touches on the phone); the choice
  // reaches the page with input and change; Back chooses nothing
  await evalIn(pageC, `location.href = '/select'`);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Select');
  await tap(pageC, 120, 65);
  const listText = await waitFor(async () => bar(`mode === 'panel' && panelKind === 'choose' &&
    [$('paneltitle').textContent, ...[...document.querySelectorAll('#panelbody > *')].map((r) => r.className + ':' + r.textContent)].join('|')`), 5000);
  check('a dropdown tap opens Myoni\'s list', !!listText && /^Fruit\|/.test(listText) &&
    /row opt chosen:Apple\|section:Yellow\|row opt:Banana\|row opt off:Lemon\|row opt:Cherry$/.test(listText), String(listText));
  check('Chromium\'s pop-up stays shut', await evalIn(pageC, `(() => { try { return !s.matches(':open'); } catch (e) { return 'no :open'; } })()`) === true);
  await bar(`[...document.querySelectorAll('#panelbody .row')].find((r) => r.textContent === 'Banana').querySelector('.rowtext').click(); true`);
  const chosen = await waitFor(async () => evalIn(pageC, `s.value === 'b' && ev.join(' ')`), 3000);
  check('the chosen option reaches the page', chosen === 'input:b change:b' && await bar(`mode === 'bar'`), String(chosen));
  await tap(pageC, 120, 65);
  await waitFor(async () => bar(`mode === 'panel' && panelKind === 'choose'`), 5000);
  await bar(`$('paneldone').click(); true`);
  await sleep(300);
  check('Back in the list chooses nothing', await evalIn(pageC, `s.value === 'b' && ev.length === 2`) === true);
  await tap(pageC, 120, 305);
  const viaPicker = await waitFor(async () => bar(`mode === 'panel' && panelKind === 'choose' && $('paneltitle').textContent`), 5000);
  check('showPicker() opens the list too', viaPicker === 'Fruit', String(viaPicker));
  await bar(`[...document.querySelectorAll('#panelbody .row')].find((r) => r.textContent === 'Cherry').querySelector('.rowtext').click(); true`);
  check('… and its choice reaches the page', await waitFor(async () => evalIn(pageC, `s.value === 'c'`), 3000) === true);
  await tap(pageC, 120, 140);
  await sleep(500);
  const listStyle = `${await bar(`mode + ' ' + panelKind`)} | ${await evalIn(pageC, `ev.join(' ')`)}`;
  check('list-style selects stay Chromium\'s', /^bar  \|.* m-change:1$/.test(listStyle), listStyle);

  // ---- fixed backgrounds scroll with the page (repainted every scroll frame
  // otherwise; see page.src.js), the site's !important included
  await evalIn(pageC, `location.href = '/fixedbg'`);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Fixed bg');
  const att = await evalIn(pageC, `[document.body, document.getElementById('d')].map((e) => getComputedStyle(e).backgroundAttachment).join(' ')`);
  check('fixed backgrounds scroll with the page', att === 'scroll scroll', String(att));

  // ---- pages see a touch screen: coarse pointer, no hover
  const media = await evalIn(pageC, `['(pointer: coarse)', '(hover: none)', '(any-pointer: fine)', '(any-hover: hover)']
    .map((q) => matchMedia(q).matches).join(' ')`);
  check('pages see a touch screen (coarse pointer, no hover)', media === 'true true false false', String(media));

  // ---- location allowed (main/geo.js): the position reaches the page as
  // Chromium's own objects, a watch gets it too. Another origin than /geo's.
  const lbase = `http://localhost:${P}`;
  await evalIn(pageC, `location.href = '${lbase}/geo2'`);
  await waitFor(async () => bar(`mode === 'prompt'`), 5000);
  await bar(`$('promptyes').click()`);
  const where = await waitFor(async () => { const t = await evalIn(pageC, `document.getElementById('r') && document.getElementById('r').textContent`); return t && t !== 'asking' && t; }, 5000);
  check('location reaches the page', where === '60.17 24.94 15 true 60.17', String(where));
  check('a location watch gets positions', await waitFor(async () => evalIn(pageC, 'window.watched >= 1'), 3000));

  // ---- notifications (main/notify.js): asked, then shown (to lipstick on the phone)
  await evalIn(pageC, `location.href = '${lbase}/note'`);
  await waitFor(async () => bar(`mode === 'prompt'`), 5000);
  await bar(`$('promptyes').click()`);
  const shown = await waitFor(async () => evalIn(pageC, `window.events && window.events.join(',')`), 4000);
  check('a notification is shown', shown === 'show' && (await evalIn(pageC, 'window.isN === true')) &&
    /notification from localhost/.test(run.log()), String(shown));

  // ---- a mailto: link goes to another app (lipstick on the phone), the page stays
  await evalIn(pageC, `location.href = '${base}/mail'`);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Mail');
  await tap(pageC, 60, 30);
  check('a mailto: link is handed to another app', await waitFor(async () => /outside \(test\): mailto:someone@example\.org/.test(run.log()), 3000) &&
    (await evalIn(pageC, 'document.title')) === 'Mail');

  // ---- reader view (main/reader.js): the article alone, nothing of the page's that runs
  await evalIn(pageC, `location.href = '${lbase}/article'`);
  await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Reader test article');
  await sleep(300);
  await menuItem('Reader view');
  const readerT = await waitFor(async () => (await targets(run.port)).find((t) => t.url.endsWith('ui/reader.html')), 5000);
  let readerOk = false, readerText = '';
  if (readerT) {
    const rc = connect(readerT.webSocketDebuggerUrl);
    await rc.ready;
    readerText = await waitFor(async () => evalIn(rc, `document.getElementById('title').textContent && [document.getElementById('title').textContent,
      document.querySelectorAll('#body p').length, document.scripts.length, document.querySelectorAll('[onerror],[onclick]').length,
      !!document.querySelector('#body a[href$="/b"]'), document.getElementById('body').textContent.includes('footer links')].join('|')`), 4000);
    readerOk = /^Reader test (headline|article)\|(9|10)\|1\|0\|true\|false$/.test(String(readerText));
    await step('reader', rc, barC);
    rc.close();
  }
  check('reader view shows the article only', readerOk, String(readerText));
  check('the bar knows the reader view is open', await bar('st.active.reader === true'));
  await bar(`nav('back'); true`);
  check('Back closes the reader view', await waitFor(async () => (await bar('st.active.reader === false')) &&
    !(await targets(run.port)).some((t) => t.url.endsWith('ui/reader.html')), 3000) &&
    (await evalIn(pageC, 'document.title')) === 'Reader test article');

  // ---- Add to App Grid (main/webapps.js): an entry and a 256 px icon
  await menuItem('Add to App Grid');
  const appUrl = `${lbase}/article`;
  const appKey = createHash('sha256').update(appUrl).digest('hex').slice(0, 12);
  const entryFile = join(out, '.local', 'share', 'applications', `myoni-app-${appKey}.desktop`);
  await waitFor(async () => existsSync(entryFile), 6000);
  const entry = existsSync(entryFile) ? readFileSync(entryFile, 'utf8') : '';
  const iconFile = (/^Icon=(.*)$/m.exec(entry) || [])[1] || '';
  const png = iconFile && existsSync(iconFile) ? readFileSync(iconFile) : Buffer.alloc(0);
  const pngSize = png.length > 24 ? `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}` : 'none';
  check('Add to App Grid writes a launcher entry', /^Name=Reader test article$/m.test(entry) &&
    entry.includes(`myoni-app.sh" "${appUrl}" myoni-app-${appKey}\n`) && !/Single-Instance/.test(entry) && /X-Nemo-Application-Type=no-invoker/.test(entry), entry.split('\n').slice(0, 6).join(' / '));
  check('the web app gets the site\'s icon, 256 px', pngSize === '256x256' && png.length > 500, `${pngSize}, ${png.length} bytes`);

  // ---- the cover (main/lipstick.js): as libmyonicover.so would, say the
  // bridge is ready and the size lipstick asks for; a picture comes
  const coverDir = join(runDir, `myoni-cover-${run.child.pid}`);
  writeFileSync(join(coverDir, 'size'), '200 320\n');
  writeFileSync(join(coverDir, 'ready'), '1\n');
  writeFileSync(join(coverDir, 'visible'), '1\n');
  const coverBin = join(coverDir, 'cover.bin');
  await waitFor(async () => existsSync(coverBin), 6000);
  const cb = existsSync(coverBin) ? readFileSync(coverBin) : Buffer.alloc(0);
  writeFileSync(join(out, 'cover.bin'), cb);  // a copy to look at (the folder goes at quit)
  check('the cover picture is drawn at lipstick\'s size', cb.length === 12 + 200 * 320 * 4 && cb.toString('latin1', 0, 4) === 'MYCV' &&
    cb.readInt32LE(4) === 200 && cb.readInt32LE(8) === 320, `${cb.length} bytes`);
  // some text drawn (not all clear)
  let lit = 0;
  for (let i = 12 + 3; i < cb.length; i += 4)
    if (cb[i] > 0)
      lit++;
  check('the cover shows the page', lit > 1000, `${lit} pixels drawn`);
  check('no cover button without media', existsSync(join(coverDir, 'actions')) && readFileSync(join(coverDir, 'actions'), 'utf8') === '\n');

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

  const run2 = launch(electron, appDir, out, `${base}/b`, { XDG_RUNTIME_DIR: runDir }, 9336);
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

    // ---- one copy per profile: a second start (the App Grid icon again)
    // hands over and ends; the first runs on
    const run3 = launch(electron, appDir, out, `${base}/a`, { XDG_RUNTIME_DIR: runDir }, 9337);
    const ended = await waitFor(async () => run3.child.exitCode !== null || run3.child.signalCode !== null, 8000);
    check('a second copy hands over to the running one and ends', ended && /Myoni runs already/.test(run3.log()) &&
      run2.child.exitCode === null, `exit ${run3.child.exitCode}`);
    try { run3.child.kill('SIGKILL'); } catch (e) { /* gone */ }

    // ---- lipstick's close (the switcher's close button, via the cover
    // library's "close" file): Myoni quits, saved
    const dir2 = join(runDir, `myoni-cover-${run2.child.pid}`);
    writeFileSync(join(dir2, 'close'), '1\n');
    await waitFor(async () => run2.child.exitCode !== null || run2.child.signalCode !== null, 6000);
    check('lipstick\'s close quits Myoni (saved)', /lipstick closes Myoni/.test(run2.log()) && /exit now \(saved\)/.test(run2.log()));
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
