// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// cornertest.mjs -- on the PC: the window's rounded corners (main/corners.js)
// in the frames as they are put together (Chromium's headless screen writes
// them to a file), which no screenshot of a page shows: over the page, over
// the bar and the tab view, after a new tab, over a PDF; none in fullscreen.
// Also the floating bar folding and unfolding: there in every frame.
//
//   node tools/cornertest.mjs <electron> <app dir> <out dir>
//
// One line per check. Pages from this machine only; graphics in the main
// process, as on the phone (a process of its own can't write the file).
// Development only.
import http from 'node:http';
import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const PORT = 9671;
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
const frames = join(out, 'frames');
mkdirSync(frames, { recursive: true });

// a PNG's pixels (8 bits, RGB or RGBA, not interlaced: what Chromium writes)
function pixels(b) {
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20), bpp = b[25] === 6 ? 4 : 3;
  const parts = [];
  for (let i = 8; i < b.length; i += 12 + b.readUInt32BE(i))
    if (b.toString('latin1', i + 4, i + 8) === 'IDAT') parts.push(b.subarray(i + 8, i + 8 + b.readUInt32BE(i)));
  const d = inflateSync(Buffer.concat(parts)), row = w * bpp, o = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < row; x++) {
      const f = d[y * (row + 1)], v = d[y * (row + 1) + 1 + x], l = x >= bpp ? o[y * row + x - bpp] : 0, u = y ? o[(y - 1) * row + x] : 0, c = y && x >= bpp ? o[(y - 1) * row + x - bpp] : 0;
      const p = l + u - c, pa = Math.abs(p - l), pb = Math.abs(p - u), pc = Math.abs(p - c);
      o[y * row + x] = v + [0, l, u, (l + u) >> 1, pa <= pb && pa <= pc ? l : pb <= pc ? u : c][f];
    }
  return { w, h, at: (x, y) => [...o.subarray((y * w + x) * bpp, (y * w + x) * bpp + 3)] };
}
const black = (c) => c.every((v) => v < 8);
// the last frame: which corners are black at their very tip, and what is
// further in on the arc's inside
async function corners() {
  for (let i = 0; i < 10; i++) {
    await sleep(300);
    try {
      const f = readdirSync(frames).map((x) => join(frames, x)).sort((a, b) => statSync(b).size - statSync(a).size)[0];
      const p = pixels(readFileSync(f));
      const tips = [[0, 0], [p.w - 1, 0], [0, p.h - 1], [p.w - 1, p.h - 1]];
      return { tips: tips.map(([x, y]) => (black(p.at(x, y)) ? 'x' : 'o')).join(''), inside: p.at(12, 4), size: `${p.w}x${p.h}` };
    } catch (e) { /* being written */ }
  }
  return { tips: 'no frame' };
}
const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 400]>>endobj\ntrailer<</Root 1 0 R>>';
const server = http.createServer((q, r) => {
  if (q.url === '/a.pdf') { r.writeHead(200, { 'content-type': 'application/pdf' }); return r.end(pdf); }
  r.writeHead(200, { 'content-type': 'text/html' });
  if (q.url === '/long')
    return r.end('<!doctype html><title>l</title><meta name=viewport content="width=device-width"><body style="margin:0;background:#fff"><div style="height:9000px"></div>');
  r.end('<!doctype html><title>c</title><meta name=viewport content="width=device-width"><body style="margin:0;background:#fff"><div id=f style="height:300px;background:#fff">page</div>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const run = launch(electron, appDir, out, `${base}/`, { SFE_APP_DIR: appDir }, PORT, [],
  ['--in-process-gpu', '--disable-gpu', '--ozone-override-screen-size=413,874', `--ozone-dump-file=${frames}`]);
try {
  const barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  const bar = (js) => evalIn(barC, js);
  await sleep(2500);
  let c = await corners();
  check('black at all four corners of the page and the bar, the page inside the arc', c.tips === 'xxxx' && !black(c.inside), JSON.stringify(c));
  await bar(`api.send('tab', { a: 'new' }); true`);
  await sleep(700);
  await bar(`setMode('bar', true); api.send('nav', { a: 'go', url: '${base}/2' }); true`);
  await sleep(2000);
  c = await corners();
  check('... after a new tab too', c.tips === 'xxxx' && !black(c.inside), JSON.stringify(c));
  // every frame of folds and unfolds: the glass where the strip is (its left
  // end, beside the name), never the white page there (the bar's view resized
  // showed its last picture elsewhere for a few frames, up to 0.5.4)
  // (blue: the warning sign that slides past there has none)
  await bar(`api.send('nav', { a: 'go', url: '${base}/long' }); true`);
  await sleep(1500);
  const long = connect((await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.url === `${base}/long`).webSocketDebuggerUrl);
  await long.ready;
  const file = readdirSync(frames).map((x) => join(frames, x)).sort((a, b) => statSync(b).size - statSync(a).size)[0];
  const film = [];
  let filming = true, seen = 0;
  const filmed = (async () => {
    while (filming) {
      try {
        const t = statSync(file).mtimeMs;
        if (t !== seen) {
          const b = readFileSync(file);
          if (b.toString('latin1', b.length - 8, b.length - 4) === 'IEND') { seen = t; film.push(b); }
        }
      } catch (e) { /* being written */ }
      await new Promise((r) => setImmediate(r));
    }
  })();
  let folds = 0;
  for (let i = 0; i < 3; i++) {
    await evalIn(long, `new Promise((d) => { let n = 0; const f = () => { scrollBy(0, 12); ++n < 12 ? requestAnimationFrame(f) : d(1); }; f(); })`);
    await sleep(900);
    folds += await bar('folded') ? 1 : 0;
    await bar(`api.send('do', { a: 'unfold' }); true`);
    await sleep(700);
  }
  filming = false;
  await filmed;
  const strip = JSON.parse(await bar(`(() => { const w = parseFloat(document.body.style.getPropertyValue('--strip-w')); return JSON.stringify([Math.round((innerWidth - w) / 2 + 6), 16]); })()`));
  const gone = film.filter((b) => { const p = pixels(b); return p.at(strip[0], p.h - strip[1])[2] > 200; }).length;
  check('the floating bar folds and unfolds without a frame of it missing or out of place', folds === 3 && film.length > 60 && gone === 0, `${gone} of ${film.length} frames, ${folds} folds`);
  await bar(`api.send('nav', { a: 'go', url: '${base}/a.pdf' }); true`);
  await sleep(3500);
  c = await corners();
  check('... and over a PDF', c.tips === 'xxxx' && !black(c.inside) && await bar('st.active.pdf === true'), JSON.stringify(c));
  await bar(`api.send('nav', { a: 'go', url: '${base}/3' }); true`);
  await sleep(1800);
  const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.url === `${base}/3`);
  const page = connect(t.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.evaluate', { expression: 'f.requestFullscreen().then(() => 1, (e) => String(e))', userGesture: true, awaitPromise: true });
  await sleep(1500);
  c = await corners();
  check('none in fullscreen', c.tips[0] === 'o' && await bar('st.fullscreen') === true, JSON.stringify(c));
} catch (e) {
  check('the test itself', false, e.stack + '\n' + run.log().slice(-1500));
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
