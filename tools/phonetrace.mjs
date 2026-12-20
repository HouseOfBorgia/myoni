// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// phonetrace.mjs -- development probe: a trace of a running Myoni (the
// phone's, through an SSH tunnel to MYONI_DEBUG_PORT; or a PC one) while
// someone scrolls, and a summary: GPU and raster setup, frames drawn and
// dropped, raster work (where and how long), checkerboarded or low-res
// tiles, long tasks on the pages' main threads. Writes the trace to the out
// directory for a closer look.
//   node tools/phonetrace.mjs <seconds> <out dir> [port, default 9222]
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from './cdp.mjs';

const secs = Number(process.argv[2] || 10);
const out = process.argv[3] || '.';
const port = Number(process.argv[4] || 9222);
mkdirSync(out, { recursive: true });

const ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const br = connect(ver.webSocketDebuggerUrl);
await br.ready;

const info = await br.send('SystemInfo.getInfo');
if (info.result) {
  const g = info.result.gpu || {};
  const dev = (g.devices || [])[0] || {};
  console.log(`browser ${ver.Browser}`);
  console.log(`gpu: ${dev.vendorString || ''} ${dev.deviceString || ''} driver ${dev.driverVersion || ''}`);
  console.log(`features: ${Object.entries(g.featureStatus || {}).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  const ws = (g.driverBugWorkarounds || []).join(' ');
  if (ws)
    console.log(`workarounds: ${ws.slice(0, 600)}`);
}
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const pages = list.filter((t) => t.type === 'page' && !t.url.endsWith('ui/bar.html'));
console.log(`pages: ${pages.map((t) => t.url.slice(0, 80)).join(' | ')}`);

const events = [];
let done;
const finished = new Promise((r) => { done = r; });
br.onEvent = (m, p) => {
  if (m === 'Tracing.dataCollected')
    events.push(...p.value);
  else if (m === 'Tracing.tracingComplete')
    done();
};
await br.send('Tracing.start', {
  traceConfig: {
    includedCategories: ['cc', 'viz', 'gpu', 'toplevel', 'blink', 'v8', 'loading', 'input', 'benchmark',
      'disabled-by-default-cc.debug.scheduler', 'disabled-by-default-devtools.timeline'],
  },
  transferMode: 'ReportEvents',
});
console.log(`tracing ${secs} s: scroll now`);
await new Promise((r) => setTimeout(r, secs * 1000));
await br.send('Tracing.end');
await finished;
br.close();
writeFileSync(join(out, 'trace.json'), JSON.stringify(events));
console.log(`${events.length} events, trace.json in ${out}`);

// ---- summary
const thread = {}, proc = {};
for (const e of events) {
  if (e.ph === 'M' && e.name === 'thread_name')
    thread[`${e.pid}:${e.tid}`] = e.args.name;
  if (e.ph === 'M' && e.name === 'process_name')
    proc[e.pid] = e.args.name;
}
const th = (e) => thread[`${e.pid}:${e.tid}`] || `tid ${e.tid}`;
const X = events.filter((e) => e.ph === 'X' && e.dur >= 0);
const ms = (us) => (us / 1000).toFixed(1);

// frames: the display compositor's swaps and the gaps between them
const swaps = X.filter((e) => e.name === 'Display::DrawAndSwap').map((e) => e.ts).sort((a, b) => a - b);
if (swaps.length > 1) {
  const gaps = swaps.slice(1).map((t, i) => (t - swaps[i]) / 1000);
  const sorted = [...gaps].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  const late = gaps.filter((g) => g > med * 1.5 && g < 200).length;
  const span = (swaps[swaps.length - 1] - swaps[0]) / 1e6;
  console.log(`display: ${swaps.length} swaps in ${span.toFixed(1)} s (${(swaps.length / span).toFixed(1)}/s), median gap ${med.toFixed(1)} ms, ` +
    `${late} gaps > 1.5x (missed frames while busy), longest ${Math.max(...gaps.filter((g) => g < 200)).toFixed(1)} ms`);
}
// frame reporter states (dropped / presented / partial)
const states = {};
for (const e of events)
  if (e.name === 'PipelineReporter' && e.args && e.args.chrome_frame_reporter)
    states[e.args.chrome_frame_reporter.state] = (states[e.args.chrome_frame_reporter.state] || 0) + 1;
if (Object.keys(states).length)
  console.log(`frame reporter: ${JSON.stringify(states)}`);

// raster: by thread
const raster = {};
for (const e of X)
  if (/^(RasterTask|TileTaskManager::RunTask|RasterBufferProvider|GpuRasterBufferProvider|OneCopyRasterBufferProvider|ImageDecodeTask|PaintImage)/.test(e.name) || e.name === 'RasterTask') {
    const k = `${e.name} @ ${th(e)}`;
    raster[k] = raster[k] || { n: 0, us: 0, max: 0 };
    raster[k].n++;
    raster[k].us += e.dur;
    raster[k].max = Math.max(raster[k].max, e.dur);
  }
console.log('raster and decode:');
for (const [k, v] of Object.entries(raster).sort((a, b) => b[1].us - a[1].us).slice(0, 12))
  console.log(`  ${k}: ${v.n}, ${ms(v.us)} ms in all, longest ${ms(v.max)} ms`);

// tiles drawn before they were ready: checkerboard / low-res, from the
// compositor's draws (args differ between versions: count what's there)
const draw = {};
for (const e of events) {
  if (!/PrepareToDraw|AppendQuads|CalculateRenderPasses|DrawFrame|Checkerboard|LowRes/i.test(e.name))
    continue;
  draw[e.name] = (draw[e.name] || 0) + 1;
  for (const [k, v] of Object.entries(e.args || {})) {
    if (/checker|low_res|incomplete|missing|approximat/i.test(k) && typeof v === 'number' && v > 0)
      draw[`${e.name}.${k} > 0`] = (draw[`${e.name}.${k} > 0`] || 0) + 1;
    if (v && typeof v === 'object')
      for (const [k2, v2] of Object.entries(v))
        if (/checker|low_res|incomplete|missing|approximat/i.test(k2) && typeof v2 === 'number' && v2 > 0)
          draw[`${e.name}.${k}.${k2} > 0`] = (draw[`${e.name}.${k}.${k2} > 0`] || 0) + 1;
  }
}
console.log(`compositor draw events: ${JSON.stringify(draw)}`);

// long tasks on renderer main threads (> 30 ms): what and how long
const long = X.filter((e) => th(e) === 'CrRendererMain' && e.dur > 30000 && /RunTask|ThreadControllerImpl|ParseHTML|v8\.|FunctionCall|EvaluateScript|Layout|UpdateLayoutTree|Paint|Commit/.test(e.name));
const lt = {};
for (const e of long) {
  const k = `${e.name}${e.args && e.args.src_func ? ` (${e.args.src_func})` : ''}`;
  lt[k] = lt[k] || { n: 0, us: 0, max: 0 };
  lt[k].n++;
  lt[k].us += e.dur;
  lt[k].max = Math.max(lt[k].max, e.dur);
}
console.log('renderer main tasks > 30 ms:');
for (const [k, v] of Object.entries(lt).sort((a, b) => b[1].us - a[1].us).slice(0, 12))
  console.log(`  ${k}: ${v.n}, ${ms(v.us)} ms, longest ${ms(v.max)} ms`);

// scrolls: on the compositor (fast path) or waiting for the main thread
const scroll = {};
for (const e of events)
  if (/^(InputHandlerProxy::HandleGestureScroll|InputHandlerProxy::HandleInputEvent|LatencyInfo.Flow|ScrollBegin|Scroll(Update|Begin)|EventLatency)/.test(e.name) && e.args)
    for (const [k, v] of Object.entries(e.args))
      if (/disposition|reason|main_thread|thread/i.test(k) && typeof v !== 'object')
        scroll[`${e.name} ${k}=${v}`] = (scroll[`${e.name} ${k}=${v}`] || 0) + 1;
console.log(`scroll handling: ${JSON.stringify(scroll)}`);

// busiest threads overall (top-level tasks only, roughly)
const busy = {};
for (const e of X)
  if (/^ThreadControllerImpl::RunTask$|^ThreadPool_RunTask$|^TaskGraphRunner::RunTask|^RunTask$/.test(e.name)) {
    const k = `${(proc[e.pid] || e.pid)}/${th(e)}`;
    busy[k] = (busy[k] || 0) + e.dur;
  }
console.log('busiest threads (task time):');
for (const [k, v] of Object.entries(busy).sort((a, b) => b[1] - a[1]).slice(0, 10))
  console.log(`  ${k}: ${ms(v)} ms`);
