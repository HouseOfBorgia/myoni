// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// fptest.mjs -- on the PC: the fingerprint noise (preload/page.src.js) against
// the ways around it a page's own script has: a readout drawn back, a part
// read alone, the built-in functions swapped, a canvas said to be 0 wide, a
// huge one, an OffscreenCanvas, a blank frame's functions.
//
//   node tools/fptest.mjs <electron> <app dir> <out dir>
//
// One line per check. Development only.
import http from 'node:http';
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const PORT = 9661;
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
// (the page's script runs before anything else can: what it takes is what a site gets)
const PAGE = `<!doctype html><title>fp</title><body><script>
  // a canvas of one known colour: what a readout ought to be without noise
  const fill = (w, h, off) => { const c = off ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = c.getContext('2d'); g.fillStyle = 'rgb(100,100,100)'; g.fillRect(0, 0, w, h); return c; };
  const changed = (d) => { let k = 0; for (let i = 0; i < d.length; i += 4) if (d[i] !== 100 || d[i + 1] !== 100 || d[i + 2] !== 100) k++; return k; };
  const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  const bytes = async (url) => { const i = new Image(); i.src = url; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return i; };
  async function all() {
    const r = {}, W = 200, H = 100, c = fill(W, H), g = c.getContext('2d');
    const a = g.getImageData(0, 0, W, H).data;
    r.noise = changed(a);
    r.twice = same(a, g.getImageData(0, 0, W, H).data);
    // drawn back and read again (a flipped bit would flip back)
    const c2 = fill(W, H), g2 = c2.getContext('2d');
    g2.putImageData(g2.getImageData(0, 0, W, H), 0, 0);
    r.back = same(a, g2.getImageData(0, 0, W, H).data);
    // a part alone, also with a negative size: as in the whole
    const cut = [], p = g.getImageData(50, 20, 40, 30).data, neg = g.getImageData(90, 50, -40, -30).data;
    for (let y = 20; y < 50; y++) for (let x = 50; x < 90; x++) for (let k = 0; k < 4; k++) cut.push(a[(y * W + x) * 4 + k]);
    r.part = same([...p], cut); r.neg = same([...neg], cut);
    // the bits left clear stay clear
    const e = document.createElement('canvas').getContext('2d').getImageData(0, 0, 100, 100).data;
    r.clear = e.every((x) => x === 0);
    // WebGL: the same places as an export of it
    const gc = document.createElement('canvas'); gc.width = W; gc.height = H;
    const gl = gc.getContext('webgl', { preserveDrawingBuffer: true });
    if (gl) {
      gl.clearColor(100 / 255, 100 / 255, 100 / 255, 1); gl.clear(gl.COLOR_BUFFER_BIT);
      const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const up = []; for (let y = H - 1; y >= 0; y--) up.push(...px.subarray(y * W * 4, (y + 1) * W * 4));
      r.gl = changed(px); r.glSame = same(up, [...a]);
    }
    // exports: noised, also when the page swaps what the noise might call
    const plain = await fetch(fill(W, H).toDataURL()).then((x) => x.arrayBuffer());
    const wrong = document.createElement('canvas'); wrong.width = W; wrong.height = H;
    const stolen = [];
    const keep = [Function.prototype.call, Function.prototype.apply, Document.prototype.createElement, Math.imul, WeakSet.prototype.has];
    Function.prototype.call = function (...x) { stolen.push(this); return Reflect.apply(keep[0], this, x); };
    Function.prototype.apply = function (...x) { stolen.push(this); return Reflect.apply(keep[1], this, x); };
    document.createElement = () => { stolen.push('createElement'); return wrong; };
    Math.imul = () => 0;
    const c3 = fill.length && (() => { const k = keep[2]; const q = Reflect.apply(k, document, ['canvas']); q.width = W; q.height = H; const z = q.getContext('2d'); z.fillStyle = 'rgb(100,100,100)'; z.fillRect(0, 0, W, H); return q; })();
    const d3 = c3.getContext('2d').getImageData(0, 0, W, H).data;
    Object.defineProperty(c3, 'width', { value: 0 });
    const url = c3.toDataURL();
    Function.prototype.call = keep[0]; Function.prototype.apply = keep[1]; delete document.createElement; Math.imul = keep[3];
    r.stolen = stolen.length; r.swapped = same(d3, a);
    const exp = await fetch(url).then((x) => x.arrayBuffer());
    r.exported = same([...new Uint8Array(exp)], [...new Uint8Array(plain)]);
    const back = await createImageBitmap(new Blob([exp]));
    const c4 = new OffscreenCanvas(W, H), g4 = c4.getContext('2d'); g4.drawImage(back, 0, 0);
    r.expNoise = same(g4.getImageData(0, 0, W, H).data, a);
    // (that readout is noised itself, but noise on noise is the same; what a
    //  clean export would weigh:)
    // OffscreenCanvas, read and exported
    const o = fill(W, H, true);
    r.off = same(o.getContext('2d').getImageData(0, 0, W, H).data, a);
    const ob = await createImageBitmap(await o.convertToBlob()), t = new Worker(URL.createObjectURL(new Blob(['onmessage = (e) => { const c = new OffscreenCanvas(e.data.width, e.data.height), g = c.getContext("2d"); g.drawImage(e.data, 0, 0); postMessage(g.getImageData(0, 0, c.width, c.height).data); }'])));
    const raw = (bmp) => new Promise((ok) => { t.onmessage = (e) => ok(e.data); t.postMessage(bmp, [bmp]); });
    r.offExport = changed(await raw(ob));          // (read in a worker: no noise of its own there)
    r.canvasExport = changed(await raw(await createImageBitmap(new Blob([exp]))));
    // a huge one, past the size that used to go through untouched
    const big = fill(4200, 4100), bb = await new Promise((ok) => big.toBlob(ok));
    r.big = changed(await raw(await createImageBitmap(bb, 0, 0, 300, 300)));
    // a blank frame's own functions, taken as it is made
    const f = document.createElement('iframe'); document.body.append(f);
    const real = f.contentWindow.CanvasRenderingContext2D.prototype.getImageData;
    r.frame = changed(Reflect.apply(real, fill(W, H).getContext('2d'), [0, 0, W, H]).data);
    r.plugins = [navigator.plugins.length, f.contentWindow.navigator.plugins.length, f.contentDocument.defaultView.navigator.plugins.length].join();
    const f2 = f.contentDocument.createElement('iframe'); f.contentDocument.body.append(f2);
    r.nested = changed(Reflect.apply(f2.contentWindow.CanvasRenderingContext2D.prototype.getImageData, fill(W, H).getContext('2d'), [0, 0, W, H]).data);
    return r;
  }
  window.res = all().catch((e) => ({ error: String(e && e.stack) }));
</script>`;
const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(PAGE); });
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;
const run = launch(electron, appDir, out, 'about:blank', { SFE_APP_DIR: appDir }, PORT);
try {
  const barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  // (until the setting says so: Myoni may still be starting)
  let on = false;
  for (let i = 0; i < 50 && on !== true; i++) {
    await evalIn(barC, `api.send('do', { a: 'set', key: 'fpNoise', value: true }); true`);
    await sleep(200);
    on = await evalIn(barC, `api.invoke('get', { what: 'settings' }).then((s) => !!(s && s.fpNoise))`);
  }
  await evalIn(barC, `setMode('bar'); api.send('nav', { a: 'go', url: '${url}' }); true`);
  let c = null;
  for (let i = 0; i < 80 && !c; i++) {
    await sleep(100);
    const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.url === url);
    if (t) { c = connect(t.webSocketDebuggerUrl); await c.ready; }
  }
  const r = await evalIn(c, 'window.res');
  const s = JSON.stringify(r), px = 200 * 100;
  check('a readout has noise, a few pixels in a hundred, the same each time', r && r.noise > px / 100 && r.noise < px / 15 && r.twice, s);
  check('drawn back and read again: the same noise, not the picture', r.back, s);
  check('a part read alone says what the whole does', r.part && r.neg, s);
  check('a clear canvas reads clear', r.clear, s);
  check('WebGL\'s readout matches too', r.gl === undefined || (r.gl > 0 && r.glSame), s);
  check('swapped built-ins get nothing and change nothing', r.stolen === 0 && r.swapped, s);
  check('exports have it, with a false width too', r.exported && r.canvasExport > 0 && r.expNoise, s);
  check('... an OffscreenCanvas\'s', r.off && r.offExport > 0, s);
  check('... and a huge canvas\'s', r.big > 0, s);
  check('a blank frame\'s functions have it, and one in that', r.frame > 0 && r.nested > 0, s);
  check('... and it says of the plugins what the page says', r.plugins === '0,0,0', r.plugins);
} catch (e) {
  check('the test itself', false, e.stack + '\n' + run.log().slice(-1500));
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
