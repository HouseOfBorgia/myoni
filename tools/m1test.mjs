// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// m1test.mjs -- M1 features on the PC, against a small local web server:
// pinch zoom, find in page, bookmark, history suggestions, swipe back, a permission
// question, an interrupted download resumed, ad blocking, settings.
//
//   node tools/m1test.mjs <electron> <app dir> <out dir>
//
// Prints one line per check ("ok" / "FAIL") and saves screenshots like
// hosttest.mjs (tools/composite.py merges them). Development only.
import http from 'node:http';
import { writeFileSync, readFileSync, existsSync, statSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { sleep, launch, targets, connect, evalIn, stepper, tap, pinch, shot } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const SIZE = 4 * 1024 * 1024, CUT = 1536 * 1024;
const body = Buffer.alloc(SIZE);
for (let i = 0; i < SIZE; i++)
  body[i] = i % 251;

// a 12 s test video for fullscreen (ffmpeg; that check is skipped without it)
let webm = null;
try {
  mkdirSync(out, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=15:duration=12',
    '-c:v', 'libvpx', '-b:v', '200k', join(out, 'v.webm')]);
  webm = readFileSync(join(out, 'v.webm'));
} catch (e) { /* no ffmpeg */ }

const hits = { ranges: [] };
let fileRequests = 0;
let resumeAllowed = false;  // until the test presses Resume, every try breaks
let resume2Allowed = false;
const trAssets = process.env.MYONI_TR_ASSETS || '';   // translation models (tools/models-mirror.mjs <out>/assets)
let trHits = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const html = (s) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(s); };
  if (u.pathname === '/v.webm' && webm) {   // ranges: Chromium seeks only in what a server can send from anywhere
    const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (r) {
      const a = +r[1], b = r[2] ? Math.min(+r[2], webm.length - 1) : webm.length - 1;
      res.writeHead(206, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-length': b - a + 1, 'content-range': `bytes ${a}-${b}/${webm.length}` });
      return res.end(webm.subarray(a, b + 1));
    }
    res.writeHead(200, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-length': webm.length });
    return res.end(webm);
  }
  if (u.pathname === '/pingme') {   // <a ping> (hyperlink auditing is off)
    hits.pings = (hits.pings || 0) + 1;
    res.writeHead(204);
    return res.end();
  }
  // the identity in a cross-site frame and a service worker
  const fpInfo = `(async (n) => [n.userAgent, n.platform, n.languages.join(), n.userAgentData.platform, n.userAgentData.mobile].join('|'))`;
  if (u.pathname === '/fpsw.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' });
    return res.end(`self.onmessage = async (e) => e.source.postMessage(await ${fpInfo}(navigator));`);
  }
  if (u.pathname === '/fpframe')
    return html(`<script>${fpInfo}(navigator).then((v) => parent.postMessage(v, '*'))</script>`);
  if (u.pathname === '/fpx')
    return html(`<title>FPX</title><script>window.fpx = (async () => {
      const page = await ${fpInfo}(navigator);
      const reg = await navigator.serviceWorker.register('/fpsw.js'); await navigator.serviceWorker.ready;
      const sw = await new Promise((r) => { navigator.serviceWorker.onmessage = (e) => r(e.data); (reg.active || reg.waiting || reg.installing).postMessage(1); });
      const f = document.createElement('iframe'); f.src = 'http://localhost:' + location.port + '/fpframe'; document.body.append(f);
      const frame = await new Promise((r) => { window.onmessage = (e) => r(e.data); });
      return JSON.stringify({ page, sw, frame });
    })();</script>`);
  // a video that can't play (Myoni's log names the error: main/identity.js)
  if (u.pathname === '/badvideo.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4' });
    return res.end(Buffer.from('AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=', 'base64'));
  }
  // a video whose bytes never come (a play that gets stuck), closed after 15 s
  if (u.pathname === '/stall.mp4') {
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '1000000' });
    setTimeout(() => res.destroy(), 15000);
    return;
  }
  if (u.pathname === '/stall')
    return html('<title>STALL</title><video id=v src="/stall.mp4" muted style="width:300px;height:200px;background:#333"></video>' +
      '<script>setTimeout(() => v.play().catch(() => {}), 300)</script>');
  if (u.pathname === '/badvideo')
    return html('<title>BADV</title><video src="/badvideo.mp4" autoplay muted></video>');
  if (u.pathname === '/fp')
    return html('<title>FP</title><body><a id=pa href="#x" ping="/pingme" style="display:block;height:40px">ping</a>' +
      '<canvas id=cv width=120 height=40></canvas></body>');
  // a page with its own icon (the speed dial's site icons, main/dial.js)
  if (u.pathname === '/icon.png') {
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAGUlEQVR4nGO4YGDwnxLMMGrAqAGjBgwXAwB4ES8fk3SOcwAAAABJRU5ErkJggg==', 'base64'));
  }
  if (u.pathname === '/iconpage')
    return html('<title>Icon page</title><link rel="icon" href="/icon.png"><body style="font:18px sans-serif">an icon</body>');
  if (u.pathname === '/text')
    return html('<title>Text</title><body style="margin:0;font:18px sans-serif;padding:12px">' +
      '<p id=a>First paragraph with several words in it, long enough to wrap over more than one line on a phone screen here.</p>' +
      '<p id=b>Call 0401234567 now.</p><p><a id=l href="/b">A link to hold</a></p>' +
      '<p><img id=i alt="A test picture" width=160 height=60 style="background:#08f" ' +
      'src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="></p></body>');
  if (u.pathname === '/video')
    return html('<title>Video</title><body style="margin:0"><div id=pl style="position:relative;height:240px;background:#000">' +
      '<video id=v src="/v.webm" muted loop autoplay playsinline style="width:100%;height:100%"></video>' +
      '<div id=ctl style="position:absolute;left:0;right:0;bottom:0;height:40px;background:red">site controls</div></div></body>');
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
  // the floating bar: a long page, and one with a bar fixed along the bottom
  if (u.pathname === '/long')
    return html('<title>Long</title><body style="margin:0;font:18px sans-serif"><div style="height:3000px">long</div>' +
      '<div id="last" style="height:40px">the end</div></body>');
  // laid out out of flow (as outland.no): the body 0 high, everything placed absolutely
  if (u.pathname === '/abs')
    return html('<title>Absolute</title><body style="margin:0;font:18px sans-serif"><div style="position:absolute;left:0;top:0;width:100%">' +
      '<div style="height:3000px">tall</div><a id="lastlink" href="/b" style="display:block;height:30px">the last link</a></div></body>');
  if (u.pathname === '/fixedbottom')
    return html('<title>Fixed bottom</title><body style="margin:0;font:18px sans-serif"><div style="height:2000px">tall</div>' +
      '<nav style="position:fixed;bottom:0;left:0;right:0;height:50px;background:#ccc">nav</nav></body>');
  // Discourse's post counter: a narrow button at the right in a sticky strip along the
  // bottom that ignores taps
  if (u.pathname === '/counter')
    return html('<!doctype html><title>Counter</title><body style="margin:0;font:18px sans-serif"><div style="height:2000px">tall</div>' +
      '<div style="position:sticky;bottom:0;display:flex;justify-content:flex-end;pointer-events:none;padding:0 8px">' +
      '<button style="pointer-events:auto;width:90px;height:40px">3 / 120</button></div><div style="height:300px">more</div></body>');
  // a chat bubble fixed at the bottom right; it opens into a tall panel. Another at the
  // bottom left inside an open shadow root, its host 0 high (as outland.no's chat widget)
  if (u.pathname === '/bubble')
    return html('<!doctype html><title>Bubble</title><body style="margin:0;font:18px sans-serif"><div style="height:2000px">tall</div>' +
      '<div id="bub" style="position:fixed;right:16px;bottom:16px;width:56px;height:56px;border-radius:28px;background:#36c"></div>' +
      '<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = ' +
      '\'<div id="sb" style="position:fixed;left:16px;bottom:16px;width:56px;height:56px;border-radius:28px;background:#c63"></div>\';</script></body>');
  // a section header sticky at the top, passing the bottom edge in the page's flow: not a control there
  if (u.pathname === '/stickyhead')
    return html('<!doctype html><title>Sticky head</title><body style="margin:0;font:18px sans-serif"><div style="height:calc(100vh - 30px)">top</div>' +
      '<h2 style="position:sticky;top:0;margin:0;height:40px;background:#ddd">section</h2><div style="height:2000px">tall</div></body>');
  // an app-like page: the document won't scroll, an element inside does
  if (u.pathname === '/shell')
    return html('<title>Shell</title><body style="margin:0;height:100vh;overflow:hidden;font:18px sans-serif">' +
      '<div style="height:100%;overflow:auto"><div style="height:3000px">inside</div></div></body>');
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
  // the translation models' release (MYONI_TR_ASSETS: tools/models-mirror.mjs's assets)
  if (u.pathname.startsWith('/models/') && trAssets) {
    const f = join(trAssets, u.pathname.slice(8).replace(/[^\w.-]/g, ''));
    if (!existsSync(f)) {
      res.writeHead(404);
      return res.end();
    }
    trHits++;
    res.writeHead(200, { 'content-type': 'application/gzip' });
    return res.end(readFileSync(f));
  }
  // a page in Finnish (translation: main/translate.js, shared/trdom.js)
  if (u.pathname === '/en')
    return html('<html lang="en-GB"><meta charset="utf-8"><title>English page</title><body><p>Already in English.</p></body></html>');
  if (u.pathname === '/fi')
    return html('<html lang="fi-FI"><meta charset="utf-8"><title>Uutisia t\u00e4n\u00e4\u00e4n</title><body style="font:18px sans-serif">' +
      '<h1 id=h>Uutiset t\u00e4n\u00e4\u00e4n</h1>' +
      '<p id=p1>Helsingiss\u00e4 satoi eilen lunta ensimm\u00e4ist\u00e4 kertaa t\u00e4n\u00e4 talvena.</p>' +
      '<p id=p2>Lue lis\u00e4\u00e4 <a id=l href="/a">t\u00e4st\u00e4 linkist\u00e4</a> ja palaa sitten takaisin.</p>' +
      '<p id=p3>Kirjoita komento <code id=c>ls -la</code> p\u00e4\u00e4tteeseen ja paina enteri\u00e4.</p>' +
      '<ul><li id=li>Ensimm\u00e4inen kohta listassa</li></ul><p id=keep translate=no>Ei k\u00e4\u00e4nnet\u00e4</p><div id=later></div>' +
      '<script>window.t1=document.getElementById("p1").firstChild;document.getElementById("l").onclick=()=>{window.clicked=1;return false};' +
      'setTimeout(()=>{const d=document.createElement("p");d.id="p4";d.textContent="T\u00e4m\u00e4 kappale lis\u00e4ttiin my\u00f6hemmin.";' +
      'document.getElementById("later").append(d)},2500)</script></body></html>');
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
// the phone's cameras as test patterns (runtime/native/camera, built for the PC here)
let camLib = '';
try {
  camLib = join(out, 'libsfecam.so');
  execFileSync('gcc', ['-shared', '-fPIC', '-O2', '-fvisibility=hidden', '-o', camLib,
    join(appDir, '..', 'runtime', 'native', 'camera', 'camera.c'), '-ldl', '-lpthread']);
} catch (e) {
  console.log(`no camera library: ${e.message}`);
  camLib = '';
}
const run = launch(electron, appDir, out, `${base}/a`,
  { MYONI_VERBOSE: '1', MYONI_WEBAPPS: '1', MYONI_FAKE_LOC: '60.17,24.94,15', MYONI_TEST_OPEN: '1', MYONI_TEST_LOCAL: '1', XDG_RUNTIME_DIR: runDir,
    ...(trAssets ? { MYONI_TR_RELEASE: `${base}/models/` } : {}),
    ...(camLib ? { LD_PRELOAD: camLib, SFE_CAM: 'pattern' } : {}) }, 9334,
  ['myoni-entry:/myoni-browser'],   // as myoni-app.sh starts Myoni
  // a made-up name for this server, for the https-first check
  ['--host-resolver-rules=MAP up.myoni-test.net 127.0.0.1']);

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

// A list row's ContextMenu item, as a tap: the row opens its menu (rows with
// no tap action do), then the item.
const rowMenu = (title, item) => `(() => {
  const r = [...document.querySelectorAll('#panelbody .row')].find((x) => x.querySelector('.rowtitle').textContent === ${JSON.stringify(title)});
  r.querySelector('.rowtext').click();
  [...document.querySelectorAll('#panelbody .cmenu button')].find((b) => b.textContent === ${JSON.stringify(item)}).click();
  return true; })()`;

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

  // ---- the menu (M4.9): the labels line up (theme and drawn icons in one
  // slot width), no Quit or Copy link; the footer Reload, Forward, Bookmark,
  // Close tab; the ad blocker's switch flips the setting and keeps the menu;
  // the toolbar has no reload button and is a button's width narrower
  {
    await bar(`buildMenu(); setMode('menu'); true`);
    await sleep(200);
    const lefts = JSON.parse(await bar(`JSON.stringify([...document.querySelectorAll('#menulist .mlabel')].map((l) => Math.round(l.getBoundingClientRect().left)))`));
    const labels = await bar(`[...document.querySelectorAll('#menulist .mlabel')].map((l) => l.textContent).join('|')`);
    const foot = await bar(`[...document.querySelectorAll('#menufoot button')].map((b) => b.getAttribute('aria-label')).join(',')`);
    const ab0 = await bar('st.adblock');
    await bar(`[...document.querySelectorAll('#menulist button')].find((b) => b.querySelector('.mlabel').textContent === 'Ad blocker').click(); true`);
    const flipped = await waitFor(async () => (await bar('st.adblock')) === !ab0 &&
      (await bar(`document.querySelector('#menulist [role=switch] .gi').className`)) === `gi ${ab0 ? 'off' : 'on'}`, 3000);
    const stays = await bar(`mode === 'menu'`);
    await bar(`[...document.querySelectorAll('#menulist button')].find((b) => b.querySelector('.mlabel').textContent === 'Ad blocker').click(); true`);
    const back = await waitFor(async () => (await bar('st.adblock')) === ab0, 3000);
    await step('menu', pageC, barC);
    await bar(`setMode('bar'); true`);
    const noReload = await bar(`!document.getElementById('reload')`);
    const rowW = await bar(`Math.round($('barrow').getBoundingClientRect().width)`);
    const want = await bar(`Math.round(innerWidth - 2 * (24 + 76 / 2) * unitPx())`);
    check('menu: labels line up, no Quit or Copy link, footer Reload Forward Bookmark Close tab, blocker switch; no reload in the toolbar, narrower',
      lefts.length > 6 && lefts.every((x) => x === lefts[0]) && !/Quit|Copy link/.test(labels) && /^Ad blocker\|/.test(labels) &&
      foot === 'Reload,Forward,Bookmarked,Close tab' && flipped && stays && back && noReload && Math.abs(rowW - want) <= 1,
      `label lefts ${[...new Set(lefts)].join('/')}, labels ${labels}, footer ${foot}, switch flipped ${flipped} (menu stays ${stays}) and back ${back}, ` +
      `no reload ${noReload}, row ${rowW} px (want ${want})`);
  }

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
    await new Promise((r) => setTimeout(r, 500));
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
  await bar(rowMenu('test.bin', 'Resume'));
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
  // black lift: the EGL shim reads the level from <userData>/black-lift
  const liftFile = () => {
    for (const d of readdirSync(join(out, 'config'))) {
      const f = join(out, 'config', d, 'black-lift');
      if (existsSync(f)) return f;
    }
    return '';
  };
  const liftNow = () => (liftFile() ? readFileSync(liftFile(), 'utf8') : 'missing');
  const lift0 = liftNow();
  await bar(`api.send('do', { a: 'set', key: 'oledFix', value: false }); true`);
  const liftOff = await waitFor(async () => liftNow() === '0', 2000);
  await bar(`api.send('do', { a: 'set', key: 'oledFix', value: 10 }); true`);   // not a switch's value
  await sleep(300);
  const liftKept = liftNow() === '0';
  await bar(`api.send('do', { a: 'set', key: 'oledFix', value: true }); true`);
  const liftOn = await waitFor(async () => liftNow() === '10', 2000);
  check('OLED fix: black lift 10 written for the EGL shim at start, 0 when off, odd values refused; in the settings',
    lift0 === '10' && liftOff && liftKept && liftOn && /Black\/white OLED fix/.test(settingsText),
    `start ${lift0}, off ${liftOff}, odd refused ${liftKept}, on ${liftOn}`);
  // Silica's swipe back: a short drag right leaves the page open, a long one goes back
  const drag = async (to) => {
    const t = (type, x) => barC.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 400 }] });
    await t('touchStart', 40);
    for (let i = 1; i <= 12; i++) {
      await t('touchMove', 40 + (to - 40) * i / 12);
      await sleep(16);
    }
    await sleep(120);   // slow at the end: no flick
    // mid-drag: the page moved, the back indicator stayed at the edge
    const mid = await bar(`[$('panel').getBoundingClientRect().left, $('paneldone').getBoundingClientRect().left].map(Math.round).join(' ')`);
    await t('touchEnd');
    await sleep(400);
    return mid;
  };
  const midShort = await drag(80);
  const stayed = await bar(`mode === 'panel' && panelKind === 'settings' && !$('panel').style.transform`);
  const midLong = await drag(330);
  check('a drag right goes back from a panel (a short one doesn\'t)', stayed && await waitFor(async () => bar(`mode === 'bar'`), 2000),
    `short: ${stayed}`);
  const [pl, dl] = midLong.split(' ').map(Number);
  check('the back indicator stays at the edge while the page slides', pl > 200 && Math.abs(dl) <= 1, `short ${midShort}, long ${midLong} (page, dot)`);
  await bar(`setMode('bar')`);

  // ---- cookie pop-ups answered "reject" (main/consent.js)
  check('settings offer rejecting cookie pop-ups', /Reject cookie pop-ups/.test(settingsText));
  await bar(`api.send('do', { a: 'set', key: 'cookiePopups', value: true }); true`);   // (off as it comes)
  await sleep(800);
  check('settings offer the ad blocker and its lists', /Ad blocker[^]*Filter lists\s*12 of 12 on/.test(settingsText), settingsText.slice(0, 300));
  check('settings: nothing for debugging without the debug file', !/Performance log|Record a trace|Debugging/.test(settingsText));
  await bar(`openPanel('lists'); true`);
  const abText = await waitFor(async () => { const x = await bar(`$('panelbody').textContent`); return /Fanboy/.test(x) && x; }, 3000);
  check('filter lists: each with its source', (await bar(`document.querySelectorAll('#panelbody .tswitch').length`)) === 12 &&
    /EasyList[^]*easylist\.to[^]*uBlock filters[^]*ublockorigin\.github\.io[^]*Peter Lowe[^]*pgl\.yoyo\.org[^]*AdGuard[^]*filters\.adtidy\.org/.test(abText || ''), String(abText).slice(0, 300));
  // one off, by its switch: the others merged (in a worker) and loaded; on again: all
  const flipList = (name) => bar(`[...document.querySelectorAll('#panelbody .tswitch')].find((x) => x.getAttribute('aria-label') === '${name}').click(); true`);
  await flipList('EasyPrivacy');
  const kindOff = await waitFor(async () => /ad blocker: 11 lists from adblock-\d+\//.test(run.log()), 8000);
  const saved = await bar(`api.invoke('get', { what: 'settings' }).then((s) => s.lists.filter((l) => !l.on).map((l) => l.id).join())`);
  await flipList('EasyPrivacy');
  const kindOn = await waitFor(async () => /11 lists from adblock-\d+\/[^]*ad blocker: 12 lists from adblock-\d+\//.test(run.log()), 8000);
  check('one filter list off and on again, by itself', kindOff && kindOn && saved === 'easyprivacy', `off ${kindOff} on ${kindOn} saved ${saved}`);
  await bar(`api.send('do', { a: 'set', key: 'adblockOff', value: 'easylist' }); api.send('do', { a: 'list', id: '../x', on: false }); true`);
  await sleep(300);
  check('... only through its own switch', (await bar(`api.invoke('get', { what: 'settings' }).then((s) => s.lists.every((l) => l.on))`)) === true);
  await bar(`panelBack(); true`);
  check('filter lists: back to the settings', await waitFor(async () => bar(`panelKind === 'settings'`), 2000));
  await bar(`setMode('bar')`);
  // the shipped engines (build.sh): Reddit keeps its touchmove listeners
  // (Fanboy's blanket rule took them all: carousels didn't swipe), and
  // AdGuard's rule against the app sheet's scroll lock stays
  {
    const req = createRequire(join(appDir, 'package.json'));
    const { FiltersEngine } = req('@ghostery/adblocker');
    const eng = FiltersEngine.merge(readdirSync(join(appDir, 'adblock')).filter((f) => /^list-/.test(f)).map((f) =>
      FiltersEngine.deserialize(new Uint8Array(readFileSync(join(appDir, 'adblock', f))))));
    const sc = eng.getCosmeticsFilters({ url: 'https://www.reddit.com/', hostname: 'www.reddit.com', domain: 'reddit.com',
      getBaseRules: false, getInjectionRules: true, getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false }).scripts;
    const args = sc.map((s) => (s.match(/\(\.\.\.\[`([^`]*)`,`([^`]*)`/) || []).slice(1).join(', '));
    check('Reddit keeps its touchmove listeners; the scroll-lock rule stays; its app sheet holds no videos',
      !args.includes('touchmove, {{2}}') && args.some((a) => a.startsWith('touchmove, \\.preventDefault')) &&
      args.some((a) => a.startsWith('data-blocks-background-playback, ')), args.join(' ; ').slice(0, 400));
  }
  await evalIn(pageC, `location.href = '/consent'`);
  const answer = await waitFor(async () => evalIn(pageC, 'window.answer || null'), 8000);
  check('cookie pop-up rejected', answer === 'reject', String(answer));
  check('looking for cookie pop-ups stops 10 s into a page', /cookie pop-ups: detection for at most 10 s a page/.test(run.log()),
    (run.log().match(/cookie pop-ups: [^\n]*(capped|at most)[^\n]*/) || ['no line'])[0]);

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

  // ---- text selected Sailfish's way (preload/page.js): a hold selects the
  // word, then its line, its paragraph, all; let go, it's copied: the bar
  // says so and shows the selection's toolbar (Call for a phone number)
  {
    await evalIn(pageC, `location.href = '/text'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Text', 6000);
    await sleep(300);
    const ptOf = async (id, from, to) => JSON.parse(await evalIn(pageC, `JSON.stringify((() => {
      const t = document.getElementById('${id}').firstChild, r = document.createRange();
      r.setStart(t, ${from}); r.setEnd(t, ${to}); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })())`));
    const ptOf0 = async (id) => JSON.parse(await evalIn(pageC, `JSON.stringify((() => {
      const b = document.getElementById('${id}').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })())`));
    const selNow = () => evalIn(pageC, 'String(getSelection())');
    const holdAt = async ([x, y], waits) => {
      const seen = [];
      await pageC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (const ms of waits) {
        await sleep(ms);
        seen.push(await selNow());
      }
      await pageC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(400);
      return seen;
    };
    const paraA = await evalIn(pageC, `document.getElementById('a').textContent`);
    const buzzes = () => (run.log().match(/buzz feedback_press_weak/g) || []).length, bz0 = buzzes();
    const st4 = await holdAt(await ptOf('a', 7, 9), [800, 800, 800, 900]);   // in "paragraph"
    const shown = await bar(`['selecting', 'noticeup'].every((c) => document.body.classList.contains(c)) && !document.body.classList.contains('selphone')`);
    const stagesOk = st4[0] === 'paragraph' && st4[1].startsWith('First paragraph') && st4[1].length > 9 && st4[1].length < paraA.length &&
      st4[2].trim() === paraA && /Second|Call 0401234567/.test(st4[3]) && st4[3].length > paraA.length;
    check('a hold selects the word, line, paragraph, then all; let go, copied', stagesOk && shown && /selection copied/.test(run.log()),
      `${JSON.stringify(st4.map((x) => x.slice(0, 40)))}, bar ${shown}`);
    await bar(`$('selclear').click(); true`);
    const cleared = await waitFor(async () => (await selNow()) === '' && !(await bar(`document.body.classList.contains('selecting')`)), 2000);
    check('haptics: one each time the hold selects more', buzzes() - bz0 === 4, String(buzzes() - bz0));
    await holdAt(await ptOf('b', 7, 9), [700]);   // the phone number
    const phone = await bar(`document.body.classList.contains('selphone') && getComputedStyle($('selcall')).display !== 'none'`);
    await bar(`$('selcall').click(); true`);
    const called = await waitFor(async () => /outside \(test\): tel:0401234567/.test(run.log()), 2000);
    check('the toolbar: Clear, Call for a number', cleared && phone && called, `cleared ${cleared}, phone ${phone}, called ${called}`);
    await bar(`$('selclear').click(); true`);
    await sleep(400);

    // a held link: Sailfish's link menu (no selection, the link not opened);
    // Copy link copies it, says so, closes. A held picture: its own items;
    // a tap off the items closes.
    const ctxItems = () => bar(`document.body.classList.contains('ctxopen') ? [...$('ctxmenu').children].map((b) => b.textContent).join('|') : ''`);
    const lnk = await ptOf('l', 2, 6);
    const linkSel = (await holdAt(lnk, [700]))[0];
    const linkMenu = await ctxItems();
    const stayed = (await evalIn(pageC, 'document.title')) === 'Text';
    const linkTitle = await bar(`$('ctxtitle').textContent + ' / ' + $('ctxsub').textContent`);
    await sleep(350);
    await step('link-menu', pageC, barC);
    await bar(`document.body.classList.remove('noticeup'); [...$('ctxmenu').children].find((b) => b.textContent === 'Copy link').click(); true`);
    const copiedLink = await waitFor(async () => /link menu: copy/.test(run.log()) && (await bar(`document.body.classList.contains('noticeup') && !document.body.classList.contains('ctxopen')`)), 2000);
    check('a held link opens the link menu; Copy link copies it', linkSel === '' && stayed && copiedLink &&
      linkMenu === 'Open link in a new tab|Share|Copy link|Copy text|Save link' && /^A link to hold \/ http:\/\/127\.0\.0\.1:\d+\/b$/.test(linkTitle),
      `selection ${JSON.stringify(linkSel)}, menu ${linkMenu}, head ${JSON.stringify(linkTitle)}, stayed ${stayed}, copied ${copiedLink}`);
    await holdAt(await ptOf0('i'), [700]);
    const imgMenu = await ctxItems();
    const imgHead = await bar(`$('ctxtitle').textContent + ' / ' + $('ctxsub').textContent`);
    await bar(`$('ctxgap').click(); true`);
    const imgClosed = await waitFor(async () => /link menu: close/.test(run.log()) && !(await bar(`document.body.classList.contains('ctxopen')`)), 2000);
    check('a held picture: its items (a data: one can\'t be shared); a tap off them closes', imgMenu === 'Open image in a new tab|Save image' &&
      imgHead === ' / A test picture' && imgClosed, `menu ${imgMenu}, head ${JSON.stringify(imgHead)}, closed ${imgClosed}`);

    // the Web Share API (Chromium has none on Linux): Sailfish's share sheet
    // after a tap; without one refused; files declined
    await evalIn(pageC, `window.shareRes = 'none'; const sb = document.createElement('button'); sb.id = 'sb'; sb.textContent = 'Share';
      sb.style.cssText = 'position:fixed;left:10px;bottom:10px;width:120px;height:50px';
      sb.onclick = () => navigator.share({ title: 'Beta page', url: '/b' }).then(() => { shareRes = 'ok'; }, (e) => { shareRes = e.name; });
      document.body.append(sb); true`);
    await sleep(5200);   // the hold's touches count as a tap for 5 s (the user activation's lifespan)
    const noTap = await evalIn(pageC, `navigator.share({ url: '/b' }).then(() => 'ok', (e) => e.name)`);
    const can = await evalIn(pageC, `[navigator.canShare({ url: '/b' }), navigator.canShare({ files: [new File(['x'], 'x.txt')] }), navigator.canShare({ url: 'ftp://x/' })].join(' ')`);
    const [bx, by] = await ptOf0('sb');
    await pageC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: bx, y: by }] });
    await sleep(60);
    await pageC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const shared = await waitFor(async () => (await evalIn(pageC, 'shareRes')) === 'ok' && /page shared by the site \(a link\)/.test(run.log()), 3000);
    check('sites\' Share buttons get navigator.share (Sailfish\'s sheet after a tap)', shared && noTap === 'NotAllowedError' && can === 'true false false',
      `tapped ${shared} (${await evalIn(pageC, 'shareRes')}), no tap ${noTap}, canShare ${can}`);

    // the handles: a hold on "several", let go; the end handle dragged down a
    // line (the page zoomed 2x meanwhile), let go: more selected, copied again
    await holdAt(await ptOf('a', 27, 29), [700]);
    const handles = await evalIn(pageC, `document.querySelectorAll('myoni-selection').length`);
    const sel1 = await selNow();
    const endPt = JSON.parse(await evalIn(pageC, `JSON.stringify((() => { const r = getSelection().getRangeAt(0); const q = [...r.getClientRects()].pop();
      return [q.right + 8, q.top + q.height / 2, q.height]; })())`));
    const copies0 = (run.log().match(/selection copied/g) || []).length;
    await pageC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: endPt[0], y: endPt[1] }] });
    await sleep(200);
    const zoomed = await evalIn(pageC, `document.documentElement.style.transform`);
    for (let k = 1; k <= 6; k++) {
      await pageC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: endPt[0] + k * 6, y: endPt[1] + k * endPt[2] / 4 }] });
      await sleep(40);
    }
    const sel2 = await selNow();
    await pageC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(400);
    const unzoomed = await evalIn(pageC, `document.documentElement.style.transform`);
    const copies1 = (run.log().match(/selection copied/g) || []).length;
    check('Sailfish\'s handles: the end dragged (the page zoomed) selects more, copied again',
      handles === 1 && sel1 === 'several' && /scale\(2\)/.test(zoomed) && sel2.startsWith('several') && sel2.length > 'several words'.length &&
      unzoomed === '' && copies1 === copies0 + 1,
      `handles ${handles}, ${JSON.stringify(sel1)} -> ${JSON.stringify(sel2.slice(0, 50))}, zoom ${JSON.stringify(zoomed)} then ${JSON.stringify(unzoomed)}, copies ${copies0} -> ${copies1}`);
    await step('selection', pageC, barC);
    await bar(`$('selclear').click(); true`);
    await sleep(400);
    const gone = await evalIn(pageC, `document.querySelectorAll('myoni-selection').length`);

    // Chromium's own long-press selection (its tiny handles, its bubble):
    // its selectstart is cancelled while a finger is down
    const [sx, sy] = await ptOf('a', 0, 2);
    await pageC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sx, y: sy }] });
    const during = await evalIn(pageC, `document.getElementById('a').dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))`);
    await pageC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(100);
    const after = await evalIn(pageC, `document.getElementById('a').dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))`);
    check('Chromium\'s own long-press selection is kept out; the handles go with the selection', during === false && after === true && gone === 0,
      `selectstart with a finger down ${during ? 'went through' : 'cancelled'}, after ${after ? 'went through' : 'cancelled'}; handles left ${gone}`);

    // a hold on the address copies it (touch events)
    const [ax, ay] = JSON.parse(await bar(`JSON.stringify((() => { const b = $('site').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })())`));
    await bar(`document.body.classList.remove('noticeup'); true`);
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: ax, y: ay }] });
    await sleep(800);
    await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const urlCopied = await waitFor(async () => await bar(`document.body.classList.contains('noticeup')`), 2000);
    const editorShut = await bar(`!document.body.classList.contains('editing')`);
    check('a hold on the address copies it (and doesn\'t open the editor)', urlCopied && editorShut, `notice ${urlCopied}, editor shut ${editorShut}`);
  }

  // ---- the tab grid as the Home screen's switcher (ui/bar.js gridLayout):
  // two large covers a row up to four, three small ones from the fifth;
  // press and hold for close mode, a cover's close button, the pull-down
  // menu's Close all. On private tabs, so the page's tab stays.
  {
    // the page's tab is behind the grid's: pictures of the bar only
    const barShot = async (name) => { await sleep(450); await shot(barC, join(out, `grid-${name}.bar.png`), true); };
    const home = await bar('st.active.id');
    for (let k = 0; k < 5; k++) {
      await bar(`api.send('tab', { a: 'newPrivate' }); true`);
      await sleep(250);
    }
    await bar(`setMode('bar'); true`);
    await sleep(300);
    await bar(`openGrid(); true`);
    const five = await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 5, 3000);
    const cols5 = await bar(`getComputedStyle($('tiles')).gridTemplateColumns.split(' ').length`);
    const dims = await bar(`(() => { const b = $('tiles').querySelector('.card').getBoundingClientRect(); return (b.height / b.width).toFixed(2); })()`);
    await barShot('covers');
    // the close buttons are there without close mode: the last one closes its tab
    const cxShown = await bar(`getComputedStyle($('tiles').querySelector('.cx')).opacity === '1' && getComputedStyle($('tiles').querySelector('.cx')).pointerEvents !== 'none'`);
    {
      const [qx, qy] = JSON.parse(await bar(`JSON.stringify((() => { const t = [...$('tiles').querySelectorAll('.tile')].pop(); const b = t.querySelector('.cx').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })())`));
      await tap(barC, qx, qy);
    }
    const fourA = await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 4, 3000);
    const noHk = !(await bar(`document.body.classList.contains('housekeeping')`)) && (await bar(`mode === 'grid'`));
    await bar(`api.send('tab', { a: 'newPrivate' }); true`);
    await sleep(300);
    await bar(`openGrid(); true`);
    await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 5, 3000);
    await sleep(300);
    // press and hold the first cover
    const [tx, ty] = JSON.parse(await bar(`JSON.stringify((() => { const b = $('tiles').querySelector('.tile').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 3]; })())`));
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: tx, y: ty }] });
    await sleep(950);
    await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const hk = await waitFor(async () => bar(`document.body.classList.contains('housekeeping')`), 2000);
    const stillGrid = await bar(`mode === 'grid'`);
    await sleep(300);
    await barShot('close-mode');
    // the last cover's close button
    const [cx, cy] = JSON.parse(await bar(`JSON.stringify((() => { const t = [...$('tiles').querySelectorAll('.tile')].pop(); const b = t.querySelector('.cx').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })())`));
    await tap(barC, cx, cy);
    const four = await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 4, 3000);
    const cols4 = await bar(`getComputedStyle($('tiles')).gridTemplateColumns.split(' ').length`);
    const hk2 = await bar(`document.body.classList.contains('housekeeping')`);
    // 13 tabs: more than fit; the edges fade where more covers are
    await bar(`setHousekeeping(false); true`);
    for (let k = 0; k < 9; k++) {
      await bar(`api.send('tab', { a: 'newPrivate' }); true`);
      await sleep(200);
    }
    await bar(`setMode('bar'); true`);
    await sleep(300);
    await bar(`openGrid(); true`);
    const thirteen = await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 13, 3000);
    await sleep(400);
    // (the grid opens at the shown tab, the 13th: from the top)
    await bar(`$('cards').scrollTop = 0; true`);
    await sleep(300);
    const fadeTop = await bar(`[$('cards').classList.contains('fadetop'), $('cards').classList.contains('fadebottom')].join()`);
    await bar(`$('cards').scrollTop = 1e6; true`);
    await sleep(300);
    const fadeEnd = await bar(`[$('cards').classList.contains('fadetop'), $('cards').classList.contains('fadebottom')].join()`);
    await barShot('fades');
    await bar(`$('cards').scrollTop = 0; true`);
    await sleep(300);
    const fades = thirteen && fadeTop === 'false,true' && fadeEnd === 'true,false';
    // close mode again for the pull
    const [hx, hy] = JSON.parse(await bar(`JSON.stringify((() => { const b = $('tiles').querySelector('.tile').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 3]; })())`));
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: hx, y: hy }] });
    await sleep(950);
    await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await waitFor(async () => bar(`document.body.classList.contains('housekeeping')`), 2000);
    // pull the menu down to Close all, let go
    const u = await bar(`unitPx()`);
    const px = 200, py0 = 300;
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: px, y: py0 }] });
    let y = py0;
    for (const to = py0 + 12 + 130 * u; y < to; y = Math.min(to, y + 12)) {
      await barC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: px, y: y + 12 }] });
      await sleep(16);
    }
    const lit = await bar(`$('closeall').classList.contains('hi')`);
    await barShot('close-all');
    await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const none = await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 0, 6000);
    const privLeft = await bar(`tabList.filter((t) => t.priv).length`);
    // back to the page: the back indicator, and the grid dragged right
    await bar(`openGrid(); true`);
    await sleep(300);
    await bar(`$('griddot').click(); true`);
    const dotBack = await waitFor(async () => bar(`mode === 'bar'`), 2000);
    await bar(`openGrid(); true`);
    await sleep(300);
    {
      const sy = await bar(`Math.round(innerHeight / 2)`);
      await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 40, y: sy }] });
      for (let x = 40; x <= 340; x += 20) {
        await barC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: sy + 2 }] });
        await sleep(16);
      }
      await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const swipeBack = await waitFor(async () => bar(`mode === 'bar'`), 2000);
    check('tab grid: 3 small covers a row past 4 tabs, 2 again at 4; close buttons always there; hold for close mode, close one; edges fade past 12; pull to Close all; back dot and swipe right',
      five && cols5 === 3 && dims === '1.60' && cxShown && fourA && noHk && hk && stillGrid && four && cols4 === 2 && hk2 && fades && lit && none && privLeft === 0 && dotBack && swipeBack,
      `5 tiles ${five} in ${cols5} columns (h/w ${dims}), close button shown ${cxShown} closes ${fourA} (no close mode ${noHk}), close mode ${hk} (grid ${stillGrid}), closed one ${four} -> ${cols4} columns (close mode ${hk2}), ` +
      `13 tiles ${thirteen} fades top,bottom ${fadeTop} -> ${fadeEnd}, Close all lit ${lit}, all gone ${none} (${privLeft} private left), back dot ${dotBack}, swipe right ${swipeBack}`);
    await bar(`setMode('bar'); api.send('tab', { a: 'activate', id: ${home} }); true`);
    await waitFor(async () => (await bar('st.active.id')) === home, 3000);
    await sleep(300);
    await bar(`openGrid(); true`);
    await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile .shot').length`)) >= 1, 3000);
    await barShot('page');
    await bar(`setMode('bar'); true`);
    await sleep(300);
  }

  // ---- pinned tabs (main/tabs.js pin, ui/bar.js #pins): the page menu's
  // Pin tab; pinned tabs first in the list, small covers above the rest,
  // kept in session.json, left by Close all
  {
    const home = await bar('st.active.id');
    const label = async () => bar(`menuGroups()[0].map((x) => x.label).find((l) => /pin tab/i.test(l)) || ''`);
    const before = await label();
    await bar(`api.send('tab', { a: 'pin', id: ${home}, on: true }); true`);
    const pinned1 = await waitFor(async () => bar('st.active.pinned === true'), 3000);
    const after = await label();
    const opened = [];
    for (const path of ['/text', '/long']) {
      await bar(`api.send('tab', { a: 'new' }); true`);
      await waitFor(async () => (await bar('st.active.id')) !== home && !opened.includes(await bar('st.active.id')), 3000);
      opened.push(await bar('st.active.id'));
      await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${base}${path}' }); true`);
      await waitFor(async () => (await bar('st.active.url')).endsWith(path), 5000);
    }
    // the first new tab pinned too: it goes after the home tab, before the other
    await bar(`api.send('tab', { a: 'pin', id: ${opened[0]}, on: true }); true`);
    await sleep(300);
    const order = await bar(`api.invoke('tabs').then((l) => JSON.stringify(l.filter((t) => !t.priv).map((t) => [t.id, !!t.pinned])))`);
    const wantOrder = JSON.stringify([[home, true], [opened[0], true], [opened[1], false]]);
    await bar(`openGrid(); true`);
    const laid = await waitFor(async () => (await bar(`$('pins').querySelectorAll('.tile').length`)) === 2 &&
      (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 1, 3000);
    const pinCols = await bar(`getComputedStyle($('pins')).gridTemplateColumns.split(' ').length`);
    const pinDims = await bar(`(() => { const b = $('pins').querySelector('.card').getBoundingClientRect(); return (b.height / b.width).toFixed(2); })()`);
    const marks = await bar(`$('pins').querySelectorAll('.cpin').length`);
    await sleep(450);
    await shot(barC, join(out, 'grid-pinned.bar.png'), true);
    await sleep(1200);   // saved a second after a change
    let saved = '';
    try {
      const j = JSON.parse(readFileSync(join(out, 'config', 'myoni', 'session.json'), 'utf8'));
      saved = j.tabs.map((t) => (t.pinned ? 'P' : '-')).join('');
    } catch (e) {
      saved = `error ${e.message}`;
    }
    // Close all: the unpinned one goes, the pinned ones stay
    await bar(`setHousekeeping(true); closeAllTiles(); true`);
    const allGone = await waitFor(async () => (await bar(`$('tiles').querySelectorAll('.tile').length`)) === 0, 4000);
    await sleep(500);
    const left = await bar(`api.invoke('tabs').then((l) => l.filter((t) => !t.priv).map((t) => t.pinned ? 'P' : '-').join(''))`);
    // back as before: the second pinned tab closed, the home tab unpinned
    await bar(`setMode('bar'); api.send('tab', { a: 'close', id: ${opened[0]} }); true`);
    await sleep(300);
    await bar(`api.send('tab', { a: 'activate', id: ${home} }); true`);
    await waitFor(async () => (await bar('st.active.id')) === home, 3000);
    await bar(`api.send('tab', { a: 'pin', id: ${home}, on: false }); true`);
    const unpinned = await waitFor(async () => (await bar('st.active.pinned')) === false && (await label()) === 'Pin tab', 3000);
    check('pinned tabs: Pin tab in the menu, pinned first, small covers above the rest, saved, kept by Close all, unpinned',
      before === 'Pin tab' && pinned1 && after === 'Unpin tab' && order === wantOrder && laid && pinCols === 3 && pinDims === '1.00' &&
      marks === 2 && saved === 'PP-' && allGone && left === 'PP' && unpinned,
      `menu ${before} -> ${after} (pinned ${pinned1}), order ${order} (want ${wantOrder}), grid 2 pinned + 1 ${laid} in ${pinCols} columns (h/w ${pinDims}, ${marks} pins), ` +
      `saved ${saved}, Close all ${allGone} left ${left}, unpinned ${unpinned}`);
  }

  // ---- the speed dial (main/dial.js, ui/bar.js #dial): in the address
  // editor while nothing is typed; pinned sites, bookmarks, most visited
  // (one a site), with the site's icon; press and hold for its menu
  {
    const prev = await evalIn(pageC, `location.href`);
    const ihost = `http://localhost:${P}`;
    await evalIn(pageC, `location.href = '${ihost}/iconpage'`);
    await waitFor(async () => (await evalIn(pageC, `document.title`)) === 'Icon page', 5000);
    await sleep(1500);   // the icon fetched and kept
    await bar(`openEditor(); true`);
    const shown = await waitFor(async () => bar(`!$('dial').hidden && $('dial').querySelectorAll('.dtile').length > 0`), 3000);
    const urls = JSON.parse(await bar(`JSON.stringify(dialList.map((d) => [d.kind, d.site, !!d.icon]))`));
    const iconTile = urls.find((x) => x[1] === `localhost:${P}`);
    const withIcon = !!iconTile && iconTile[2] && (await bar(`!!$('dial').querySelector('.dtile[data-url^="${ihost}"] .dicon img')`));
    const sites = urls.map((x) => x[1]);
    const oneASite = sites.length === new Set(sites).size;
    const noSuggest = await bar(`$('suggest').children.length === 0`);
    await sleep(300);
    await shot(barC, join(out, 'dial.bar.png'), true);
    // press and hold the localhost tile: its menu, Pin to speed dial
    const [hx, hy] = JSON.parse(await bar(`JSON.stringify((() => { const b = $('dial').querySelector('.dtile[data-url^="${ihost}"]').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 3]; })())`));
    await barC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: hx, y: hy }] });
    await sleep(950);
    await barC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const menu = await waitFor(async () => (await bar(`[...$('dial').querySelectorAll('.cmenu button')].map((b) => b.textContent).join('|')`)) !== '', 2000) &&
      await bar(`[...$('dial').querySelectorAll('.cmenu button')].map((b) => b.textContent).join('|')`);
    await sleep(450);   // past the hold's own lift (bar.js dialTile)
    await bar(`[...$('dial').querySelectorAll('.cmenu button')].find((b) => b.textContent === 'Pin to speed dial').click(); true`);
    const pinnedFirst = await waitFor(async () => bar(`dialList.length > 0 && dialList[0].kind === 'pin' && dialList[0].url.startsWith('${ihost}') && !!$('dial').querySelector('.dtile.dpinned .dpin')`), 3000);
    // another site taken off the dial
    const other = await bar(`(dialList.find((d) => d.kind === 'top') || {}).url || ''`);
    if (other)
      await bar(`dialOp('hide', dialList.find((d) => d.url === ${JSON.stringify(other)})); true`);
    const hidden = !other || await waitFor(async () => bar(`!dialList.some((d) => d.url === ${JSON.stringify(other)})`), 3000);
    // typing: suggestions instead; the field emptied: the dial again
    await bar(`$('addr').value = 'icon'; $('addr').dispatchEvent(new Event('input')); true`);
    const typing = await waitFor(async () => bar(`$('dial').hidden && $('suggest').children.length > 0`), 3000);
    await bar(`$('addr').value = ''; $('addr').dispatchEvent(new Event('input')); true`);
    const back = await bar(`!$('dial').hidden`);
    // a tile opens its site in the tab
    await bar(`$('dial').querySelector('.dtile.dpinned').click(); true`);
    const opened = await waitFor(async () => (await bar(`mode === 'bar'`)) && (await evalIn(pageC, `location.href`)).startsWith(ihost), 3000);
    // as before: unpinned, the other site back
    await bar(`api.send('do', { a: 'dial', op: 'unpin', url: '${ihost}/iconpage' }); true`);
    if (other)
      await bar(`api.send('do', { a: 'dial', op: 'unpin', url: ${JSON.stringify(other)} }); true`);
    await bar(`setMode('bar'); true`);
    await evalIn(pageC, `location.href = ${JSON.stringify(prev)}`);
    await waitFor(async () => (await evalIn(pageC, `location.href`)) === prev, 5000);
    check('speed dial: in the editor before typing, one tile a site, site icon, hold for Pin, pinned first, remove one, typing shows suggestions, a tile opens',
      shown && withIcon && oneASite && noSuggest && menu === 'Pin to speed dial|Remove from speed dial' && pinnedFirst && hidden && typing && back && opened,
      `shown ${shown} (${JSON.stringify(urls)}), icon ${withIcon}, one a site ${oneASite}, no suggestions ${noSuggest}, menu ${menu}, pinned first ${pinnedFirst}, ` +
      `removed ${other || '(none)'} ${hidden}, typing ${typing}, emptied ${back}, opened ${opened}`);
  }

  // ---- the floating bar (main/index.js "the floating bar"): over a page
  // that scrolls, room at its end; scrolling down folds it (and the view
  // shrinks to the strip once the page stops), up unfolds it, the strip's
  // tap too; a page with a bar fixed along the bottom is docked (ends above
  // it); the setting off docks every page
  {
    // (what shows of the bar and takes taps: its frame, main/index.js placeBox)
    const box = () => (run.log().match(/bar box \S+ \d+x\d+/g) || ['']).pop().match(/(\d+)x(\d+)$/) || [0, 0, 0];
    const barH = async () => +box()[2];
    const pageH = () => evalIn(pageC, 'innerHeight');
    const cls = (c) => bar(`document.body.classList.contains('${c}')`);
    await evalIn(pageC, `location.href = '/long'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Long');
    const floating = await waitFor(async () => cls('float'), 3000);
    await sleep(600);
    const hFloat = await pageH(), bFull = await barH();
    const room = await evalIn(pageC, `getComputedStyle(document.documentElement, '::after').height`);
    await step('float', pageC, barC);
    await evalIn(pageC, `scrollBy(0, 400); true`);
    const backAt = await bar(`JSON.stringify((({ x, y, width, height }) => [x, innerHeight - y, width, height])($('back').getBoundingClientRect()))`);
    const fold = await waitFor(async () => cls('folded'), 2000);
    const shrunk = await waitFor(async () => (await barH()) < bFull * 0.75, 2000);
    const bStrip = await barH();
    await sleep(400);
    // the strip: narrow, and the bar's frame (its hit area) no wider than it
    const winW = await evalIn(pageC, 'innerWidth');
    const stripW = Math.round((await bar(`$('barbg').getBoundingClientRect().width`)) / winW * 100);
    const viewW = Math.round(+box()[1] / winW * 100);
    const hostIn = await bar(`(() => { const a = $('host').getBoundingClientRect(), b = $('barbg').getBoundingClientRect();
      return a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1; })()`);
    await step('float-folded', pageC, barC);
    await evalIn(pageC, `scrollBy(0, -120); true`);
    const unfold = await waitFor(async () => !(await cls('folded')) && (await barH()) === bFull, 2000);
    await evalIn(pageC, `scrollBy(0, 400); true`);
    await waitFor(async () => cls('folded'), 2000);
    // folded, a tap on the site's name brings the bar back (not the editor);
    // scrolling on down folds it again
    await bar(`$('site').click(); true`);
    const tapped = await waitFor(async () => !(await cls('folded')), 2000) && (await bar(`mode === 'bar'`));
    await sleep(300);
    await evalIn(pageC, `scrollBy(0, 200); true`);
    const refold = await waitFor(async () => cls('folded'), 2000);
    await evalIn(pageC, `scrollTo(0, document.documentElement.scrollHeight); true`);
    await sleep(500);
    // the very end: static (full width, not floating), in the room under the last line
    const endShown = !(await cls('folded')) && (await cls('atend')) && !(await cls('float')) &&
      (await bar(`Math.round($('barbg').getBoundingClientRect().width) === innerWidth`));
    await evalIn(pageC, `scrollBy(0, -120); true`);
    const upFloat = await waitFor(async () => (await cls('float')) && !(await cls('atend')), 2000);
    const seeThrough = await bar(`getComputedStyle($('barbg')).opacity`);
    await evalIn(pageC, `scrollTo(0, document.documentElement.scrollHeight); true`);
    await waitFor(async () => cls('atend'), 2000);
    const lastAbove = await evalIn(pageC, `document.getElementById('last').getBoundingClientRect().bottom`) <= hFloat - (bFull * 0.9);
    // laid out out of flow: the room still at the end (an element of Myoni's),
    // the last link clear of the static bar
    await evalIn(pageC, `location.href = '/abs'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Absolute');
    await waitFor(async () => (await evalIn(pageC, `!!document.querySelector('myoni-room')`)), 4000);
    await evalIn(pageC, `scrollTo(0, 1e6); true`);
    const absEnd = await waitFor(async () => cls('atend'), 2000);
    const absClear = await evalIn(pageC, `document.getElementById('lastlink').getBoundingClientRect().bottom`) <= hFloat - bFull * 0.9;
    const absFloat = await cls('float') || await cls('atend');
    await evalIn(pageC, `scrollTo(0, 0); true`);
    await sleep(500);
    // docked: something fixed along the bottom edge
    await evalIn(pageC, `location.href = '/fixedbottom'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Fixed bottom');
    const docked = await waitFor(async () => !(await cls('float')) && (await pageH()) < hFloat - 20, 4000);
    const hDock = await pageH();
    const backDocked = await bar(`JSON.stringify((({ x, y, width, height }) => [x, innerHeight - y, width, height])($('back').getBoundingClientRect()))`);
    await step('float-docked', pageC, barC);
    // back to the long page: floating again (its first seconds)
    const toLong = async () => {
      await evalIn(pageC, `location.href = '/long'`);
      await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Long');
      return waitFor(async () => (await cls('float')) && (await pageH()) === hFloat, 4000);
    };
    const again = await toLong();
    // an app-like page (overflow hidden, an inner scroller): docked
    await evalIn(pageC, `location.href = '/shell'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Shell');
    const shell = await waitFor(async () => !(await cls('float')) && (await pageH()) < hFloat - 20, 4000) &&
      /page layout tab=\d+ [^:]*: scrolls=0 fixed at bottom=0 lifted=0 \(\w+\) -> docked/.test(run.log());
    await toLong();
    // a sticky header passing the bottom edge: still floating; Discourse's counter and a
    // chat bubble: floating, lifted above the bar (iOS Safari's way); the bubble opened
    // tall goes back down
    await evalIn(pageC, `location.href = '/stickyhead'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Sticky head');
    await sleep(1800);
    const headFloat = (await cls('float')) && (await pageH()) === hFloat;
    await evalIn(pageC, `location.href = '/counter'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Counter');
    const counterAbove = await waitFor(async () => evalIn(pageC, `document.querySelector('button').getBoundingClientRect().bottom <= innerHeight - ${bFull} + 1`), 4000);
    const counter = (await cls('float')) && (await pageH()) === hFloat;
    await evalIn(pageC, `location.href = '/bubble'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Bubble');
    const bubAt = () => evalIn(pageC, `Math.round(innerHeight - document.getElementById('bub').getBoundingClientRect().bottom)`);
    const bubbleUp = await waitFor(async () => (await bubAt()) >= bFull + 16 - 1, 4000);
    const shadowUp = await evalIn(pageC, `Math.round(innerHeight - document.getElementById('host').shadowRoot.getElementById('sb').getBoundingClientRect().bottom) >= ${bFull} + 16 - 1`);
    const bubble = bubbleUp && shadowUp && (await cls('float')) && (await pageH()) === hFloat;
    await evalIn(pageC, `document.getElementById('bub').style.height = '80vh'; true`);
    const bubbleOpen = await waitFor(async () => (await bubAt()) === 16, 2000);
    await evalIn(pageC, `document.getElementById('bub').style.height = '56px'; true`);
    const bubbleBack = await waitFor(async () => (await bubAt()) >= bFull + 16 - 1, 2000);
    await toLong();
    // the setting off: docked
    await bar(`api.send('do', { a: 'set', key: 'floatBar', value: false }); true`);
    const off = await waitFor(async () => !(await cls('float')) && (await pageH()) < hFloat - 20, 3000);
    const roomOff = await evalIn(pageC, `getComputedStyle(document.documentElement, '::after').height`);
    await bar(`api.send('do', { a: 'set', key: 'floatBar', value: true }); true`);
    const on = await waitFor(async () => (await cls('float')) && (await pageH()) === hFloat, 3000);
    // the tabs button on the left (setting): first in the row
    await bar(`api.send('do', { a: 'set', key: 'tabsSide', value: 'left' }); true`);
    const left = await waitFor(async () => bar(`$('tabsbtn').getBoundingClientRect().x < $('back').getBoundingClientRect().x`), 2000);
    await bar(`api.send('do', { a: 'set', key: 'tabsSide', value: 'right' }); true`);
    const right = await waitFor(async () => bar(`$('tabsbtn').getBoundingClientRect().x > $('site').getBoundingClientRect().x`), 2000);
    // the page behind the floating bar blurred
    const blur = /blur/.test(await bar(`getComputedStyle($('barbg')).backdropFilter`));
    check('floating bar: over the page with room at its end, folds down/unfolds up, strip tap, shown at the end; small controls lifted above it; docked for a fixed bottom bar and with the setting off',
      floating && parseFloat(room) > 0 && fold && shrunk && stripW < 60 && viewW === stripW && hostIn && unfold && tapped && refold && endShown && upFloat && seeThrough === '1' && lastAbove && absEnd && absClear && absFloat && docked && backAt === backDocked &&
      shell && headFloat && counter && counterAbove && bubble && bubbleOpen && bubbleBack && again && off && roomOff === 'auto' && on && left && right && blur,
      `float ${floating} (page ${hFloat} px, room ${room}), folded ${fold}, view ${bFull} -> ${bStrip} px (${shrunk}), strip ${stripW}% wide (view ${viewW}%, site inside ${hostIn}), unfolded ${unfold}, strip tap ${tapped} then folds again ${refold}, ` +
      `at the end static ${endShown} (floating again going up ${upFloat}, opacity ${seeThrough}), last line clear ${lastAbove}, out of flow: static at the end ${absEnd} last link clear ${absClear}, fixed bottom docked ${docked} (page ${hDock} px; back button ${backAt} floating, ${backDocked} docked), ` +
      `app-like page docked ${shell}, sticky header floating ${headFloat}, Discourse-like counter floating ${counter} (above the bar ${counterAbove}), chat bubble floating and lifted ${bubble} (in a shadow root ${shadowUp}; opened: down ${bubbleOpen}, closed: up ${bubbleBack}), floating again ${again}, setting off ${off} (room ${roomOff}), on ${on}, tabs button left ${left} right ${right}, blurred ${blur}`);
    await evalIn(pageC, `scrollTo(0, 0); true`);
  }

  // ---- a fullscreen video turned (preload/page.js, ui/bar.js): the
  // picture turns, the site's controls hide, Myoni's turned controls play,
  // pause, seek (a tap on the slider, in its turned frame) and leave
  if (webm) {
    await evalIn(pageC, `location.href = '/video'`);
    await waitFor(async () => (await evalIn(pageC, `document.title`)) === 'Video' &&
      (await evalIn(pageC, `(document.getElementById('v') || {}).readyState >= 3`)), 8000);
    await pageC.send('Runtime.evaluate', { expression: `document.getElementById('pl').requestFullscreen()`, userGesture: true, awaitPromise: true });
    await waitFor(async () => bar(`document.body.classList.contains('fs')`), 3000);
    await bar(`$('turnbtn').click(); true`);
    const turned = await waitFor(async () => bar(`document.body.classList.contains('turned') && $('vnow').textContent !== ''`), 3000);
    const pageTurned = await evalIn(pageC, `[getComputedStyle(document.getElementById('v')).rotate, getComputedStyle(document.getElementById('ctl')).visibility].join(' ')`);
    const playing0 = await evalIn(pageC, `!document.getElementById('v').paused`);
    await bar(`$('vplay').click(); true`);
    const paused = await waitFor(async () => (await evalIn(pageC, `document.getElementById('v').paused`)) && bar(`turnOn && vstate.paused`), 3000);
    // a touch at the middle of the slider: half way (12 s video). The turned
    // controls are sized by the bar's view, which grows to the window a moment
    // after the turn (slow machines: CI), so wait for the slider to be laid out.
    const pageInner = await evalIn(pageC, `innerHeight`);
    const laid = await waitFor(async () => bar(`innerHeight >= ${pageInner} - 1 && $('vslider').getBoundingClientRect().height > innerHeight / 2`), 3000);
    const sr = JSON.parse(await bar(`JSON.stringify((({ x, y, width: w, height: h }) => [x + w / 2, y + h / 2])($('vslider').getBoundingClientRect()))`));
    await tap(barC, sr[0], sr[1]);
    const seeked = await waitFor(async () => Math.abs((await evalIn(pageC, `document.getElementById('v').currentTime`)) - 6) < 1, 3000);
    const at = await evalIn(pageC, `document.getElementById('v').currentTime.toFixed(1)`);
    await step('video-turned', pageC, barC);
    await bar(`$('turnbtn').click(); true`);   // upright again (one turn only, then back)
    const back = await waitFor(async () => !(await bar(`document.body.classList.contains('turned')`)) &&
      (await evalIn(pageC, `getComputedStyle(document.getElementById('ctl')).visibility`)) === 'visible', 3000);
    await bar(`$('turnbtn').click(); true`);   // 90 again, then leave from Myoni's controls
    await waitFor(async () => bar(`document.body.classList.contains('turned')`), 3000);
    await bar(`$('vexit').click(); true`);
    const left = await waitFor(async () => (await evalIn(pageC, `!document.fullscreenElement`)) && !(await bar(`document.body.classList.contains('fs')`)), 3000);
    // the button turned off in the settings: fullscreen shows no button
    await bar(`api.send('do', { a: 'set', key: 'turnButton', value: false }); true`);
    await pageC.send('Runtime.evaluate', { expression: `document.getElementById('pl').requestFullscreen()`, userGesture: true, awaitPromise: true });
    await waitFor(async () => bar(`document.body.classList.contains('fs')`), 3000);
    await sleep(500);
    const noBtn = !(await bar(`document.body.classList.contains('turnon')`));
    await pageC.send('Runtime.evaluate', { expression: `document.exitFullscreen()`, awaitPromise: true });
    await waitFor(async () => !(await bar(`document.body.classList.contains('fs')`)), 3000);
    await bar(`api.send('do', { a: 'set', key: 'turnButton', value: true }); true`);
    check('a turned video: its controls turn (Myoni\'s), play/pause, seek, back upright, leave; the button can be turned off', turned && pageTurned === '90deg hidden' &&
      playing0 && paused && laid && seeked && back && left && noBtn,
      `turned ${turned}, page ${pageTurned}, playing ${playing0}, paused ${paused}, slider laid out ${laid}, at ${at} s, upright ${back}, left ${left}, no button when off ${noBtn}`);
  } else {
    console.log('skip a turned video (no ffmpeg)');
  }

  // ---- location allowed (main/geo.js): the position reaches the page as
  // Chromium's own objects, a watch gets it too. Another origin than /geo's.
  const lbase = `http://localhost:${P}`;
  await evalIn(pageC, `location.href = '${lbase}/geo2'`);
  await waitFor(async () => bar(`mode === 'prompt'`), 5000);
  await bar(`$('promptyes').click()`);
  const where = await waitFor(async () => { const t = await evalIn(pageC, `document.getElementById('r') && document.getElementById('r').textContent`); return t && t !== 'asking' && t; }, 5000);
  check('location reaches the page', where === '60.17 24.94 15 true 60.17', String(where));
  check('a location watch gets positions', await waitFor(async () => evalIn(pageC, 'window.watched >= 1'), 3000));

  // ---- the cameras (runtime/native/camera, test patterns): asked for the camera, a
  // page wanting the selfie camera gets the front one, upright (the
  // pattern's block in the top left), facingMode in its settings; an exact
  // environment gets the back one
  if (camLib) {
    await evalIn(pageC, `location.href = '${lbase}/b'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Beta page');
    await evalIn(pageC, `navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } }).then((s) => { window.cam = s; return 'ok'; }, (e) => (window.camErr = e.name)); true`);
    const asked = await waitFor(async () => bar(`mode === 'prompt' && $('prompttitle').textContent`), 5000);
    await bar(`$('promptyes').click()`);
    await waitFor(async () => evalIn(pageC, '!!window.cam || !!window.camErr'), 6000);
    const look = `(async () => { const t = window.cam.getVideoTracks()[0]; const v = document.createElement('video'); v.muted = true; v.srcObject = window.cam; await v.play();
      await new Promise((r) => setTimeout(r, 400)); const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
      const g = c.getContext('2d'); g.drawImage(v, 0, 0); const at = (x, y) => g.getImageData(x, y, 1, 1).data[0];
      const up = at(c.width * 0.08, c.height * 0.08) > 200 && at(c.width * 0.92, c.height * 0.92) < 200;
      return [t.label, t.getSettings().facingMode, c.width + 'x' + c.height, up].join(' '); })()`;
    const user = await evalIn(pageC, look);
    await evalIn(pageC, `window.cam.getTracks().forEach((t) => t.stop()); window.cam = null; navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: 'environment' } } }).then((s) => { window.cam = s; }, (e) => (window.camErr = e.name)); true`);
    await waitFor(async () => evalIn(pageC, '!!window.cam || !!window.camErr'), 6000);
    const env = await evalIn(pageC, look);
    await evalIn(pageC, `window.cam.getTracks().forEach((t) => t.stop()); true`);
    check('camera: asked; facingMode user gets the front camera, exact environment the back one, upright, portrait',
      asked === 'Camera' && user === 'Front camera user 480x640 true' && env === 'Back camera environment 480x640 true',
      `asked ${asked}, user: ${user}, environment: ${env}`);
  }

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
  const readerT = await waitFor(async () => (await targets(run.port)).find((t) => t.url.endsWith('reader.html')), 5000);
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
    !(await targets(run.port)).some((t) => t.url.endsWith('reader.html')), 3000) &&
    (await evalIn(pageC, 'document.title')) === 'Reader test article');

  // ---- translation on the phone (main/translate.js, shared/trdom.js): the
  // Finnish-English model downloaded from this server (MYONI_TR_ASSETS, the
  // assets tools/models-mirror.mjs makes for app/main/models.json), unpacked
  // and checked; skipped without them
  const trPair = (JSON.parse(readFileSync(join(appDir, 'main', 'models.json'), 'utf8')).pairs || {})['fi>en'];
  if (trAssets && trPair && Object.values(trPair.files).every((f) => existsSync(join(trAssets, f.asset)))) {
    await evalIn(pageC, `location.href = '${lbase}/fi'`);
    await waitFor(async () => /^Uutisia/.test(await evalIn(pageC, 'document.title')));
    const trRow = `buildMenu(); (() => { const b = [...document.querySelectorAll('#menu button')].find((x) => x.textContent.startsWith('Translate page'));
      return b ? [b.disabled, b.classList.contains('lit'), b.textContent].join(' ') : 'none'; })()`;
    const litRow = await waitFor(async () => { const r = await bar(trRow); return /^false true/.test(r) ? r : ''; }, 3000);
    check('a page in Finnish: Translate page lit in the menu, "From Finnish"; no offer above the toolbar',
      litRow === 'false true Translate pageFrom Finnish' && !(await bar(`!!document.getElementById('offer')`)), String(litRow));
    const tStart = Date.now();
    await bar(`buildMenu(); setMode('menu'); [...document.querySelectorAll('#menu button')].find((b) => b.textContent.startsWith('Translate page')).click(); true`);
    const q = (js) => evalIn(pageC, js);
    const trDone = await waitFor(async () => /snow/i.test(await q(`document.getElementById('p1').textContent`)) &&
      /^(?!Lue)/.test(await q(`document.getElementById('p2').textContent`)), 20000);
    const trMs = Date.now() - tStart;
    const shot1 = await q(`['h', 'p1', 'p2', 'p3', 'li', 'keep'].map((id) => document.getElementById(id).textContent).join(' | ')`);
    const inPlace = await q(`window.t1 === document.getElementById('p1').firstChild && /snow/i.test(window.t1.data)`);
    const linkOk = await q(`(() => { const l = document.getElementById('l'); return !!l && document.getElementById('p2').contains(l) &&
      !/linkist/.test(l.textContent) && (l.click(), window.clicked === 1); })()`);
    const codeOk = await q(`document.getElementById('c').textContent === 'ls -la' && document.getElementById('p3').contains(document.getElementById('c'))`);
    const keepOk = await q(`document.getElementById('keep').textContent === 'Ei k\u00e4\u00e4nnet\u00e4'`);
    check('Translate: the page in English in place (the page\'s text nodes kept), its link working, code and translate=no left alone',
      trDone && inPlace && linkOk && codeOk && keepOk, `${trMs} ms: ${shot1}; in place ${inPlace}, link ${linkOk}, code ${codeOk}, kept ${keepOk}`);
    const later = await waitFor(async () => {
      const t = await q(`(document.getElementById('p4') || {}).textContent || ''`);
      return t && !/kappale/.test(t) ? t : '';
    }, 8000);
    check('text the page adds later is translated too', !!later, String(later));
    const note = await waitFor(async () => bar(`st.active.tr.on && st.active.tr.note === 'Finnish \u2192 English' && st.active.tr.note`), 5000);
    const title = await q('document.title');
    check('the menu: Show original, Finnish -> English; the title translated', !!note && !/^Uutisia/.test(title) &&
      await bar(`buildMenu(); [...document.querySelectorAll('#menu button')].some((b) => b.textContent.startsWith('Show original'))`),
      `${note}; title ${title}`);
    await step('translated', pageC, barC);
    // (the row's note follows its label)
    await bar(`buildMenu(); setMode('menu'); [...document.querySelectorAll('#menu button')].find((b) => b.textContent.startsWith('Show original')).click(); true`);
    const back = await waitFor(async () => (await q(`document.getElementById('p1').textContent`)).startsWith('Helsingiss\u00e4'), 3000);
    const backAll = await q(`[window.t1 === document.getElementById('p1').firstChild, document.getElementById('l').textContent, document.title,
      (document.getElementById('p4') || {}).textContent].join(' | ')`);
    check('Show original: the page as it was (the same nodes)', back && backAll === 'true | t\u00e4st\u00e4 linkist\u00e4 | Uutisia t\u00e4n\u00e4\u00e4n | T\u00e4m\u00e4 kappale lis\u00e4ttiin my\u00f6hemmin.' &&
      await bar(`st.active.tr.on === false`), backAll);
    const sv = await bar(`api.invoke('get', { what: 'settings' }).then((s) => [s.translateAuto, s.trUsage.pairs, s.languages.length > 40].join(' '))`);
    check('settings: translations into the system\'s language, the model downloaded once and counted, the languages listed',
      sv === 'English 1 true' && trHits === Object.keys(trPair.files).length, `${sv}; ${trHits} files fetched`);
    // a page in English: nothing to translate; one that doesn't say: a list to choose from
    await evalIn(pageC, `location.href = '${lbase}/en'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'English page');
    const enRow = await waitFor(async () => { const r = await bar(trRow); return /^true/.test(r) ? r : ''; }, 3000);
    // back to the article, for Add to App Grid below
    await evalIn(pageC, `location.href = '${lbase}/article'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'Reader test article');
    await sleep(300);
    const noLangRow = await bar(trRow);
    check('Translate page off on a page in English, on (not lit) on a page that doesn\'t say its language',
      /^true false/.test(String(enRow)) && /^false false/.test(String(noLangRow)), `${enRow}; ${noLangRow}`);
    await bar(`setMode('bar'); true`);
  } else {
    console.log('translation: skipped (no models: MYONI_TR_ASSETS)');
  }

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
  // a Link (the App Grid's uninstall deletes those): lipstick opens its
  // https://myoni-app.invalid/<key> with the app that claims that host
  const appsDir = join(out, '.local', 'share', 'applications');
  const opener = existsSync(join(appsDir, 'myoni-url.desktop')) ? readFileSync(join(appsDir, 'myoni-url.desktop'), 'utf8') : '';
  check('the web app entry is a removable Link with its opener', /^Type=Link$/m.test(entry) && entry.includes(`\nURL=https://myoni-app.invalid/${appKey}\n`) &&
    /^MimeType=x-url-handler\/myoni-app\.invalid;/m.test(opener) && /^Exec=.*myoni-app\.sh" %u$/m.test(opener) && /^NoDisplay=true$/m.test(opener) &&
    !existsSync(join(appsDir, 'myoni-open.desktop')),
    opener.split('\n').slice(1, 7).join(' / '));
  check('the web app gets the site\'s icon, 256 px', pngSize === '256x256' && png.length > 500, `${pngSize}, ${png.length} bytes`);

  // ---- the cover (main/lipstick.js): as libsfecover.so would, say the
  // bridge is ready and the size lipstick asks for; a picture comes
  const coverDir = join(runDir, `sfe-cover-${run.child.pid}`);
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
  // straight alpha (runtime/js/cover.js: lipstick multiplies): the fading
  // picture's colours stay as bright as the page where it is half clear
  let half = 0, bright = 0;
  for (let i = 12; i + 3 < cb.length; i += 4)
    if (cb[i + 3] > 60 && cb[i + 3] < 200) {
      half++;
      if (Math.max(cb[i], cb[i + 1], cb[i + 2]) > cb[i + 3] + 10)
        bright++;
    }
  check('... its half-clear pixels in straight colours', half > 100 && bright > half / 2, `${bright} of ${half}`);
  check('no cover button without media', existsSync(join(coverDir, 'actions')) && readFileSync(join(coverDir, 'actions'), 'utf8') === '\n');

  // ---- what sites are told Myoni is (main/identity.js): Chromium on
  // Android everywhere (page, worker, headers), no plugins; "Desktop site"
  // and the Linux setting honest Linux; no <a ping>; WebRTC no local
  // addresses; the noise setting the same per site, another per site;
  // https first with a fallback
  {
    const fpLoad = async (u) => {
      await evalIn(pageC, `location.href = '${u}'`);
      return waitFor(async () => (await evalIn(pageC, 'document.title')) === 'FP', 6000);
    };
    const readout = () => evalIn(pageC, `(async () => {
      const w = await new Promise(r => { const k = new Worker(URL.createObjectURL(new Blob(['postMessage([navigator.platform, navigator.languages.join(), navigator.userAgentData.platform, navigator.userAgent])']))); k.onmessage = e => r(e.data); });
      const hi = await navigator.userAgentData.getHighEntropyValues(['architecture', 'formFactors', 'platformVersion']);
      return JSON.stringify({ ua: navigator.userAgent, plat: navigator.userAgentData.platform, mob: navigator.userAgentData.mobile, hi,
        plugins: navigator.plugins.length, pdf: navigator.pdfViewerEnabled, sameWorker: w[0] === navigator.platform && w[1] === navigator.languages.join() && w[2] === navigator.userAgentData.platform && w[3] === navigator.userAgent });
    })()`).then(JSON.parse);
    await fpLoad(`${base}/fp`);
    const a = await readout();
    const androidOk = /\(Linux; Android 10; K\).*Chrome\/\d+\.0\.0\.0 Mobile Safari/.test(a.ua) && a.plat === 'Android' && a.mob && a.hi.architecture === '' &&
      a.hi.formFactors.join() === 'Mobile' && /^\d+\.0\.0$/.test(a.hi.platformVersion) && a.plugins === 0 && a.pdf === false && a.sameWorker;
    await bar(`api.send('menu', { a: 'desktop' }); true`);
    await sleep(300);
    await fpLoad(`${base}/fp`);
    const dsk = await readout();
    await bar(`api.send('menu', { a: 'desktop' }); true`);
    await sleep(300);
    await bar(`api.send('do', { a: 'set', key: 'identity', value: 'linux' }); true`);
    await sleep(300);
    await fpLoad(`${base}/fp`);
    const lin = await readout();
    await bar(`api.send('do', { a: 'set', key: 'identity', value: 'android' }); true`);
    await sleep(300);
    const dskOk = /X11; Linux x86_64.*Safari\/537\.36$/.test(dsk.ua) && !/Mobile/.test(dsk.ua) && dsk.plat === 'Linux' && !dsk.mob && dsk.sameWorker;
    const linOk = /X11; Linux x86_64.*Mobile Safari/.test(lin.ua) && lin.plat === 'Linux' && lin.mob && lin.plugins > 0 && lin.sameWorker;
    check('sites see Chromium on Android, the same in workers; Desktop site and the Linux setting say Linux', androidOk && dskOk && linOk,
      `android ${JSON.stringify(a)}, desktop ${dskOk} (${dsk.plat} ${dsk.mob}), linux ${linOk} (${lin.plat} ${lin.mob} plugins ${lin.plugins})`);
    // a cross-site frame (its own renderer) and a service worker say the same
    await evalIn(pageC, `location.href = '/fpx'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'FPX', 6000);
    const x = JSON.parse(await evalIn(pageC, `Promise.race([window.fpx, new Promise((r) => setTimeout(() => r('{}'), 8000))])`) || '{}');
    check('a cross-site frame and a service worker say what the page says', !!x.page && x.frame === x.page && x.sw === x.page && /Android/.test(x.page),
      `page ${x.page}, frame ${x.frame}, service worker ${x.sw}`);
    // a video that fails is in Myoni's log, with its error
    await evalIn(pageC, `location.href = '/badvideo'`);
    const vlog = await waitFor(async () => (run.log().match(/media error tab-wc=\d+ PipelineStatus::DEMUXER_ERROR[^\n]*/) || [null])[0], 6000);
    check('a video that fails is logged with its error', !!vlog, String(vlog));
    // a tap on a video is logged, with the video 1.5 s and 6 s later (this
    // one's bytes never come: playing, nothing to show)
    await evalIn(pageC, `location.href = '/stall'`);
    await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'STALL', 5000);
    await sleep(800);
    const vr = await evalIn(pageC, `JSON.stringify((() => { const b = v.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })())`);
    const vp = JSON.parse(vr);
    await tap(pageC, vp.x, vp.y);
    const tlog = await waitFor(async () => (run.log().match(/tap on player tab=\d+ video:[^\n]*/) || [null])[0], 9000);
    check('a tap on a video player is logged, and the video 6 s later', !!tlog && /click=video/.test(tlog) && /6 s: playing ready=0/.test(tlog), String(tlog));

    await fpLoad(`${base}/fp`);
    const pings0 = hits.pings || 0;
    await evalIn(pageC, `document.getElementById('pa').click(); true`);
    await sleep(500);
    const cands = await evalIn(pageC, `new Promise(res => { const pc = new RTCPeerConnection(); const c = [];
      pc.onicecandidate = e => { if (e.candidate) c.push(e.candidate.candidate); else res(c.join('|')); };
      pc.createDataChannel('x'); pc.createOffer().then(o => pc.setLocalDescription(o)); setTimeout(() => res(c.join('|')), 3000); })`);
    check('no <a ping> requests; WebRTC shows no local addresses', (hits.pings || 0) === pings0 && !/typ host/.test(cands),
      `pings ${(hits.pings || 0) - pings0}, candidates ${JSON.stringify(cands.slice(0, 200))}`);

    // (rectangles only: Chromium's own text drawing changes once a canvas
    // has been read back, GPU to CPU, so text reads differently each time)
    // (the same address again: the page before it answers until the new one is there)
    const canvasHash = async () => await waitFor(() => evalIn(pageC, `document.readyState === 'complete' && !!document.getElementById('cv')`), 5000) && evalIn(pageC, `(() => { const c = document.getElementById('cv'), x = c.getContext('2d');
      x.clearRect(0, 0, 120, 40); x.fillStyle = '#f60'; x.fillRect(10, 5, 60, 25); x.fillStyle = 'rgba(0, 102, 153, 0.7)'; x.fillRect(40, 15, 70, 20);
      const s = c.toDataURL(); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
      const d = x.getImageData(0, 0, 120, 40).data; let g = 0; for (let i = 0; i < d.length; i++) g = (g * 31 + d[i]) | 0; return h + '/' + g; })()`);
    const plain = await canvasHash();
    await bar(`api.send('do', { a: 'set', key: 'fpNoise', value: true }); true`);
    await sleep(300);
    await fpLoad(`${base}/fp`);
    const n1 = await canvasHash(), n2 = await canvasHash();
    await fpLoad(`http://localhost:${P}/fp`);
    const other = await canvasHash();
    await bar(`api.send('do', { a: 'set', key: 'fpNoise', value: false }); true`);
    await sleep(300);
    await fpLoad(`${base}/fp`);
    const off = await canvasHash();
    check('fingerprint noise: the same twice on a site, another on another site, none when off',
      n1 === n2 && n1 !== plain && other !== n1 && other !== plain && off === plain, `plain ${plain}, noised ${n1} ${n2}, other site ${other}, off ${off}`);

    // https first: this server has no https, so the try fails and the http
    // address loads; the host then stays on http
    await evalIn(pageC, `location.href = 'http://up.myoni-test.net:${P}/fp'`);
    const fellBack = await waitFor(async () => (await evalIn(pageC, 'document.title')) === 'FP' &&
      /https: up\.myoni-test\.net failed over https/.test(run.log()), 8000);
    const proto = await evalIn(pageC, 'location.protocol');
    check('https first: a site without https falls back to http', fellBack && proto === 'http:', `fell back ${fellBack}, ${proto}`);
    // back to this server's own address (the made-up name is this run's only)
    await fpLoad(`${base}/fp`);
  }

  // ---- a second download breaks; Myoni quits; after a restart it resumes
  await evalIn(pageC, `location.href = '/file2'`);
  await waitFor(async () => bar(`api.invoke('get', {what: 'downloads'}).then((l) => l[0] && l[0].name === 'test2.bin' && l[0].state)`)
    .then((s) => s === 'interrupted' && s), 8000);

  // ---- quit (the menu's item is gone, M4.9; Myoni still quits cleanly): saved and gone
  await bar(`setTimeout(() => api.send('menu', { a: 'quit' }), 100); true`);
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
    await bar2(rowMenu('test2.bin', 'Resume'));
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
    const dir2 = join(runDir, `sfe-cover-${run2.child.pid}`);
    writeFileSync(join(dir2, 'close'), '1\n');
    await waitFor(async () => run2.child.exitCode !== null || run2.child.signalCode !== null, 6000);
    check('lipstick\'s close quits Myoni (saved)', /lipstick closes the app/.test(run2.log()) && /exit now \(saved\)/.test(run2.log()));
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
