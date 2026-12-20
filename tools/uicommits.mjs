// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// uicommits.mjs -- development probe: how often the browser's own (ui)
// compositor commits while a page scrolls by touch, and what runs on the
// browser's main thread around those commits. PC, headless, as m1test.
//   node tools/uicommits.mjs <x64 electron> <app dir> <out dir> [variant...]
// variants: nofloat (setting floatBar off), noblur, idle (no scrolling),
// nofling (each drag stops still before the lift: no fling)
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out, ...variants] = process.argv.slice(2);
const has = (v) => variants.includes(v);

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' });
  let body = '<title>Long</title><body style="margin:0;font:18px sans-serif">';
  for (let i = 0; i < 400; i++)
    body += `<p style="margin:0;padding:10px;background:hsl(${i * 7 % 360} 40% 85%)">Line ${i} of a long page</p>`;
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/long`;

const run = launch(electron, appDir, out, url, {}, 9345);
let ok = false;
try {
  const list = await targets(run.port);
  const barT = list.find((t) => t.url.endsWith('ui/bar.html'));
  const pageT = list.find((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page');
  const barC = connect(barT.webSocketDebuggerUrl), pageC = connect(pageT.webSocketDebuggerUrl);
  await Promise.all([barC.ready, pageC.ready]);
  const ver = await (await fetch(`http://127.0.0.1:${run.port}/json/version`)).json();
  const br = connect(ver.webSocketDebuggerUrl);
  await br.ready;
  for (let i = 0; i < 50 && (await evalIn(pageC, 'document.title')) !== 'Long'; i++)
    await sleep(200);
  if (has('nofloat'))
    await evalIn(barC, `api.send('do', { a: 'set', key: 'floatBar', value: false }); true`);
  if (has('noblur'))
    await evalIn(barC, `api.send('do', { a: 'set', key: 'barBlur', value: false }); true`);
  await sleep(1500);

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
    traceConfig: { includedCategories: ['cc', 'viz', 'ui', 'views', 'toplevel', 'electron', 'ipc', 'mojom',
      'disabled-by-default-cc.debug.scheduler', 'disabled-by-default-cc.debug'] },
    transferMode: 'ReportEvents',
  });
  const t0 = Date.now();
  if (has('idle')) {
    await sleep(5000);
  } else {
    // drags down the page (finger up), 16 ms a step, each ending in a fling
    for (let k = 0; k < 6; k++) {
      const x = 200;
      let y = 700;
      await pageC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let s = 0; s < 25; s++) {
        y -= 18;
        await pageC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
        await sleep(16);
      }
      if (has('nofling')) {
        for (let s = 0; s < 12; s++) {
          await pageC.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] });
          await sleep(16);
        }
      }
      await pageC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await sleep(400);
    }
  }
  const secs = (Date.now() - t0) / 1000;
  await br.send('Tracing.end');
  await finished;
  writeFileSync(join(out, 'trace.json'), JSON.stringify(events));

  const names = {};
  for (const e of events)
    if (e.ph === 'M' && e.name === 'thread_name')
      names[`${e.pid}:${e.tid}`] = e.args.name;
  const pids = {};
  for (const e of events)
    if (e.ph === 'M' && e.name === 'process_name')
      pids[e.pid] = e.args.name;
  const main = events.filter((e) => names[`${e.pid}:${e.tid}`] === 'CrBrowserMain' && /Browser/i.test(pids[e.pid] || 'Browser'));
  const count = (re) => main.filter((e) => re.test(e.name)).length;
  const commits = count(/^SingleThreadProxy::DoCommit$/);
  const comps = count(/^SingleThreadProxy::DoComposite$/);
  const bmf = count(/BeginMainFrame/);
  console.log(`variants: ${variants.join(' ') || '(none)'}; ${secs.toFixed(1)} s`);
  const flingTicks = count(/FlingController|FlingScheduler|ProgressFling/i);
  console.log(`fling events on browser main: ${flingTicks}`);
  console.log(`browser ui compositor: ${commits} commits (${(commits / secs).toFixed(1)}/s), ${comps} composites, ${bmf} begin-main-frame events`);
  // what ran on browser main just before each commit (the 3 ms before it)
  const commitsAt = main.filter((e) => e.name === 'SingleThreadProxy::DoCommit').map((e) => e.ts);
  const before = {};
  for (const e of main) {
    if (e.ph !== 'X' && e.ph !== 'B')
      continue;
    if (commitsAt.some((t) => e.ts < t && t - e.ts < 3000)) {
      const k = e.name + (e.args && e.args.src_func ? ` (${e.args.src_func})` : '');
      before[k] = (before[k] || 0) + 1;
    }
  }
  console.log('browser main, within 3 ms before a commit:');
  for (const [k, v] of Object.entries(before).sort((a, b) => b[1] - a[1]).slice(0, 40))
    console.log(`  ${v}\t${k}`);
  ok = true;
} catch (e) {
  console.log(`error: ${e.stack}`);
} finally {
  run.child.kill();
  server.close();
  if (!ok)
    console.log(run.log().slice(-3000));
}
