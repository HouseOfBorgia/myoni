// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// shimmer.mjs -- does text change sharpness as it scrolls? (the "shimmer":
// brightness rippling through text while scrolling). Starts Myoni on the PC
// at the phone's zoom, puts a text page at scroll offsets a tenth of a CSS
// pixel apart, screenshots each through the compositor (what the screen
// gets) and prints the text's sharpness (mean squared gradient) per offset.
// Text drawn at whole device pixels keeps one sharpness; text drawn between
// pixels (resampled) softens and sharpens with the offset's fraction.
// Development only.
//   node tools/shimmer.mjs <electron> <app dir> <out dir> [mode]
//   mode: js (window.scrollTo, default) | touch (finger drags)
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { launch, targets, connect, evalIn, sleep } from './cdp.mjs';

const [electron, appDir, out, mode = 'js'] = process.argv.slice(2);
const ZOOM = process.env.SHIMMER_ZOOM || '2.5';
const WIN = process.env.SHIMMER_WINDOW || '1032x2186';

const text = 'The quick brown fox jumps over the lazy dog. Sphinx of black quartz, judge my vow. ';
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end('<title>Shimmer</title><body style="margin:0;padding:8px;font:16px sans-serif;background:#fff;color:#111">' +
    Array.from({ length: 200 }, (_, i) => `<p>${i} ${text}${text}</p>`).join('') + '</body>');
});
await new Promise((r) => server.listen(0, r));
const P = server.address().port;

const URL0 = process.env.SHIMMER_URL || `http://localhost:${P}/`;
const run = launch(electron, appDir, out, URL0,
  Object.assign({ MYONI_ZOOM: ZOOM, MYONI_WINDOW: WIN }, process.env.SHIMMER_ENV ? JSON.parse(process.env.SHIMMER_ENV) : {}), 9341);
try {
  const l = await targets(run.port);
  const pageT = l.find((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page');
  const c = connect(pageT.webSocketDebuggerUrl);
  await c.ready;
  for (let i = 0; i < 80 && (await evalIn(c, 'document.readyState')) !== 'complete'; i++)
    await sleep(100);
  await sleep(1500);
  const info = await evalIn(c, 'JSON.stringify({url: location.href, dpr: devicePixelRatio, iw: innerWidth, ih: innerHeight, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight, scale: visualViewport.scale})');
  console.log('page', info);
  const frames = async () => evalIn(c, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))');
  const rows = [];
  if (mode === 'drag') {
    // A steady finger drag whose touch reports don't line up with frames
    // (the phone: ~120 Hz touch, 90 Hz panel; here 80 Hz touch against the
    // headless 60 Hz frames, the same 4:3), each report with its exact
    // time. The page notes scrollY on every frame; even steps mean Chromium
    // resamples the drag to frame times, 1-1-2 patterns mean it doesn't.
    const HZ = Number(process.env.SHIMMER_TOUCH_HZ || 80), V = Number(process.env.SHIMMER_SPEED || 1);  // css px per report
    await evalIn(c, 'window.scrollTo(0, 3000)');
    await frames();
    // SHIMMER_BUSY=<ms>: keep the page's main thread busy in <ms> tasks
    // (like a script-heavy site on the phone's slower cores)
    // SHIMMER_BLOCK=1: a non-passive touchstart listener on a wrapper round
    // the whole page (window, document and body would be made passive)
    // (the page's main thread then decides whether a touch may scroll)
    if (process.env.SHIMMER_BLOCK)
      await evalIn(c, `(() => { const w = document.createElement('div'); w.append(...document.body.childNodes); document.body.append(w); w.addEventListener('touchstart', () => {}, { passive: false }); return document.elementFromPoint(200, 700).tagName; })()`).then((t) => console.log('element under the finger:', t));
    await frames();
    if (process.env.SHIMMER_BUSY)
      await evalIn(c, `(() => { const b = ${Number(process.env.SHIMMER_BUSY)}; setInterval(() => { const t = performance.now(); while (performance.now() - t < b) {} }, b + 5); return 1; })()`);
    await evalIn(c, `window.__f = []; (function f(t) { window.__f.push([t, scrollY]); if (window.__f.length < 600) requestAnimationFrame(f); })(performance.now()); 1`);
    // input-path trace: which input stages ran (SHIMMER_TRACE=1)
    const names = {};
    let traceDone = () => {};
    const traceEnd = new Promise((r) => { traceDone = r; });
    if (process.env.SHIMMER_TRACE) {
      c.onEvent = (m, p) => {
        if (m === 'Tracing.dataCollected')
          for (const e of p.value) {
            // SHIMMER_TRACE=4: a timeline of the drag's start (touch-down to
            // the first scroll steps), printed after the trace ends
            if (process.env.SHIMMER_TRACE === '4' && /HandleTouchStart|HandleTouchMove|HitTest|Allowed TouchAction|OnSetTouchAction|OnSetCompositorAllowedTouchAction|HandleGestureScrollBegin|HandleGestureScrollUpdate$|Handle On Impl|Ignore Scroll|ContinueScrollBegin|MainThreadEventQueue::HandleEvent|BeginMainFrame$|ProxyImpl::ScheduledActionDraw|DrawFrame|^GestureScroll|TouchEventQueue|FilterGestureEvent|RenderWidgetHostImpl::ForwardGestureEvent|RenderWidgetHostImpl::ForwardTouchEvent|InputRouterImpl::SendGestureEvent|InputRouterImpl::SendTouchEvent/.test(e.name) && e.ts)
              (names.tl = names.tl || []).push([e.ts, e.name, e.ph, e.dur ? (e.dur / 1000).toFixed(1) : '', e.args && Object.keys(e.args).length ? JSON.stringify(e.args).slice(0, 160) : '']);
            if (/Predict|Resampl|DeliverInput|Synthetic|InputHandlerProxy|GestureScroll|Dispatch.*Input|MainThread|HitTest|HaveHandler|NonBlocking|DidNotHandle|DropEvent|TouchAction|Handle On Impl|Ignore Scroll/i.test(e.name) || (e.args && e.args.data && e.args.data.step)) {
              names[e.name] = (names[e.name] || 0) + 1;
              if (process.env.SHIMMER_TRACE === '3' && /ScrollBegin|HitTest|HaveHandler|NonBlocking|DidNotHandle|DropEvent|Adding TouchAction|HandleEvent/.test(e.name) && e.args && Object.keys(e.args).length)
                console.log('trace', e.name, e.ph, e.dur || '', JSON.stringify(e.args).slice(0, 300));
              if (process.env.SHIMMER_TRACE === '2' && /HandleGestureScrollUpdate$/.test(e.name) && e.args)
                (names.dy = names.dy || []).push(+(+e.args.dy).toFixed(2));
              if (/ResampleScrollEvents|HandleGestureScrollUpdate$/.test(e.name) && e.args && Object.keys(e.args).length && (names[e.name] % 20 === 5))
                console.log('trace args', e.name, e.ph, JSON.stringify(e.args).slice(0, 600));
            }
          }
        if (m === 'Tracing.tracingComplete')
          traceDone();
      };
      await c.send('Tracing.start', { categories: 'input,benchmark,latencyInfo,cc,disabled-by-default-input', transferMode: 'ReportEvents' });
    }
    const x = 200, y0 = 700, N = Math.round(HZ * 2.5);
    const t0 = performance.now() + 20, wall0 = Date.now() / 1000 + 0.02;
    const at = (i) => t0 + i * 1000 / HZ;
    while (performance.now() < at(0)) { /* spin */ }
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }], timestamp: wall0 });
    for (let i = 1; i <= N; i++) {
      while (performance.now() < at(i) - 2)
        await sleep(1);
      while (performance.now() < at(i)) { /* spin */ }
      c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - V * i }], ...(process.env.SHIMMER_NOTS ? {} : { timestamp: wall0 + i / HZ }) });
    }
    await sleep(30);
    // SHIMMER_LIFT=1: lift the finger (a fling follows; the page logs [fling])
    if (process.env.SHIMMER_LIFT) {
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], ...(process.env.SHIMMER_NOTS ? {} : { timestamp: wall0 + N / HZ + 0.005 }) });
      await sleep(4000);
    } else {
      await c.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await sleep(300);
    }
    if (process.env.SHIMMER_TRACE) {
      await c.send('Tracing.end');
      await Promise.race([traceEnd, sleep(5000)]);
      c.onEvent = null;
      const tl = names.tl;
      delete names.tl;
      console.log('input trace:', JSON.stringify(names));
      if (tl) {
        tl.sort((a, b) => a[0] - b[0]);
        const t0 = (tl.find((x) => /HandleTouchStart/.test(x[1])) || tl[0])[0];
        let gsu = 0;
        for (const [ts, n, ph, dur, args] of tl) {
          const ms = (ts - t0) / 1000;
          if (ms < -5 || ms > 400 || (/ScrollUpdate/.test(n) && ++gsu > 12) || (/HandleTouchMove|ForwardTouchEvent|SendTouchEvent|HandleEvent/.test(n) && ms > 150))
            continue;
          console.log(`tl ${ms.toFixed(1).padStart(7)} ms ${n} ${ph} ${dur} ${args}`);
        }
      }
    }
    const f = await evalIn(c, 'JSON.stringify(window.__f)');
    const fr = JSON.parse(f);
    const steps = [];
    for (let i = 1; i < fr.length; i++)
      steps.push((fr[i][1] - fr[i - 1][1]) * Number(ZOOM));
    // the steady middle: from the 15th moving frame to 15 before the last
    const moving = steps.map((d, i) => [d, i]).filter(([d]) => d !== 0);
    const a = moving.length ? moving[0][1] + 15 : 0, b = moving.length ? moving[moving.length - 1][1] - 15 : 0;
    const mid = steps.slice(a, b);
    const mean = mid.reduce((s, d) => s + d, 0) / Math.max(mid.length, 1);
    const sd = Math.sqrt(mid.reduce((s, d) => s + (d - mean) ** 2, 0) / Math.max(mid.length, 1));
    const stall = mid.filter((d) => Math.abs(d) < 0.5).length, dbl = mid.filter((d) => Math.abs(d) > 1.5 * Math.abs(mean)).length;
    console.log(`drag ${HZ} Hz touch, ${V} css px/report: ${mid.length} frames, step mean ${mean.toFixed(2)} device px, sd ${sd.toFixed(2)} (${(sd / Math.abs(mean) * 100).toFixed(0)}%), stalls ${stall}, doubles ${dbl}`);
    console.log('steps:', mid.slice(0, 40).map((d) => d.toFixed(1)).join(' '));
  }
  if (mode === 'fling') {
    // the compositor's own frames while a flung page moves (screencast:
    // every frame it draws), each measured; y = the frame's scroll offset
    let n = 0;
    const painted = {};
    let traceDone = null;
    const traceEnd = new Promise((r) => { traceDone = r; });
    c.onEvent = (m, p) => {
      if (m === 'Tracing.dataCollected') {
        for (const e of p.value)
          if (e.ph === 'X' || e.ph === 'B') {
            const k = e.name;
            if (/^(Paint|PaintImage|RasterTask|Layerize|UpdateLayer|PrePaint|Layout|UpdateLayoutTree|ScrollLayer|HitTest|MainThreadScrollingReason|ThreadProxy::BeginMainFrame|ProxyMain::BeginMainFrame|LayerTreeHost::DoUpdateLayers|LocalFrameView::RunPrePaintLifecyclePhase|LocalFrameView::RunPaintLifecyclePhase)$/.test(k))
              painted[k] = (painted[k] || 0) + 1;
          }
        return;
      }
      if (m === 'Tracing.tracingComplete') {
        traceDone();
        return;
      }
      if (m !== 'Page.screencastFrame')
        return;
      c.send('Page.screencastFrameAck', { sessionId: p.sessionId });
      const f = join(out, `f${String(n).padStart(3, '0')}.png`);
      writeFileSync(f, Buffer.from(p.data, 'base64'));
      rows.push({ k: n++, y: p.metadata.scrollOffsetY, f });
    };
    if (process.env.SHIMMER_CSS)
      await evalIn(c, `(() => { const s = document.createElement('style'); s.textContent = ${JSON.stringify(process.env.SHIMMER_CSS)}; document.documentElement.append(s); return 1; })()`);
    await evalIn(c, 'window.scrollTo(0, 100)');
    await frames();
    await c.send('Tracing.start', { categories: 'devtools.timeline,cc,blink,benchmark', transferMode: 'ReportEvents' });
    await c.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    await sleep(300);
    const x = 200, y0 = 700;
    await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
    for (let s = 1; s <= 8; s++) {
      await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - 37.3 * s }] });
      await sleep(11);
    }
    await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(2500);
    await c.send('Page.stopScreencast');
    await c.send('Tracing.end');
    await Promise.race([traceEnd, sleep(5000)]);
    c.onEvent = null;
    console.log('main-thread work during the fling (trace events):', JSON.stringify(painted));
  }
  for (let k = 0; k <= 20 && mode !== 'fling' && mode !== 'drag'; k++) {
    if (mode === 'js') {
      await evalIn(c, `window.scrollTo(0, ${(400 + k * 0.1).toFixed(2)})`);
    } else {
      // a slow finger drag of k tenths of a device pixel more each time
      await evalIn(c, 'window.scrollTo(0, 400)');
      await frames();
      const x = 200, y0 = 600, dy = 40 + k * 0.1;
      await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: y0 }] });
      for (let s = 1; s <= 10; s++)
        await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y0 - dy * s / 10 }] });
      await sleep(300);
      await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await frames();
    await sleep(150);
    const y = await evalIn(c, 'scrollY');
    const r = await c.send('Page.captureScreenshot', { format: 'png' });
    const f = join(out, `s${String(k).padStart(2, '0')}.png`);
    writeFileSync(f, Buffer.from(r.result.data, 'base64'));
    rows.push({ k, y, f });
  }
  const sharp = JSON.parse(execFileSync('python3', ['-I', '-c', `
import sys, json
from PIL import Image
out = []
for f in sys.argv[1:]:
    im = Image.open(f).convert('L')
    w, h = im.size
    box = im.crop((w // 8, h // 4, w * 7 // 8, h * 3 // 4))
    px = box.load(); bw, bh = box.size
    e = 0; n = 0; s1 = 0; s2 = 0
    for yy in range(bh - 1):
        for xx in range(0, bw - 1, 2):
            a = px[xx, yy]
            e += (a - px[xx + 1, yy]) ** 2 + (a - px[xx, yy + 1]) ** 2
            n += 1; s1 += a; s2 += a * a
    var = max(s2 / n - (s1 / n) ** 2, 1e-9)
    out.append([w, h, e / n / var])
print(json.dumps(out))
`, ...rows.map((r) => r.f)]).toString());
  for (const [i, r] of rows.entries())
    console.log(`k=${String(r.k).padStart(2)} scrollY=${r.y.toFixed(3)} frac=${((r.y * Number(ZOOM)) % 1).toFixed(2)} shot=${sharp[i][0]}x${sharp[i][1]} grad/var=${sharp[i][2].toFixed(3)}`);
  const v = sharp.map((s) => s[2]);
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  console.log(`frames ${v.length}; grad/var min ${Math.min(...v).toFixed(3)} max ${Math.max(...v).toFixed(3)} spread ${((Math.max(...v) - Math.min(...v)) / mean * 100).toFixed(1)}%`);
} finally {
  for (const l of run.log().split('\n'))
    if (/^\[(drag|fling|touch)\] /.test(l))
      console.log(l);
  run.child.kill('SIGTERM');
  server.close();
}
