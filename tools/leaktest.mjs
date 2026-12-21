// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// leaktest.mjs -- does Myoni give back what it takes? Rounds of browsing on
// the PC against a local server: new tabs, a heavy page (a cross-site iframe,
// a worker, timers, a canvas), a popup, the reader view, translation and Show
// original, the camera (runtime/native/camera's test patterns), a private tab; then
// every tab but the first closed. After each round, with garbage collected,
// it records Myoni's processes (how many, PSS, file descriptors, threads),
// the main process's JS heap, the toolbar's heap, DOM nodes and listeners,
// and the DevTools targets (a closed tab whose webContents lives on is still
// one of them).
//
//   node tools/leaktest.mjs <electron> <app dir> <out dir> [rounds, default 20]
//   MYONI_TR_ASSETS=<models-mirror out>/assets   translation in each round
//   MYONI_LEAK_SNAP=1   main process heap snapshots after the warm-up and at
//                       the end: the constructors that grew
//
// Writes <out>/rounds.csv; prints the first measured round, the last, and the
// growth per round fitted over the measured rounds. Development only (an
// unfused Electron: --inspect for the main process).
import http from 'node:http';
import { readFileSync, readdirSync, readlinkSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sleep, launch, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out, roundsArg] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/leaktest.mjs <electron> <app dir> <out dir> [rounds]');
  process.exit(2);
}
const ROUNDS = Number(roundsArg) || 20;
const WARM = Math.min(3, ROUNDS - 1);   // rounds before the baseline: caches, models, first-use costs
const trAssets = process.env.MYONI_TR_ASSETS || '';
const SNAP = process.env.MYONI_LEAK_SNAP === '1';
// steps to leave out, to find which one leaks: popup,reader,tr,cam,priv
const SKIP = new Set((process.env.MYONI_LEAK_SKIP || '').split(',').filter(Boolean));
mkdirSync(out, { recursive: true });

// ---- pages
const words = 'the river runs past the old mill and the town square where the market opens each morning with bread fish and flowers'.split(' ');
const para = (n, k) => Array.from({ length: n }, (_, i) => words[(i * 7 + k) % words.length]).join(' ') + '.';
const FI = ['Kaupungin kirjasto avataan uudelleen ensi viikolla remontin jälkeen.',
  'Uudessa kirjastossa on enemmän tilaa lapsille ja nuorille.',
  'Kaupunginvaltuusto päätti hankkeesta viime vuonna.',
  'Asukkaat ovat odottaneet avajaisia pitkään.',
  'Kirjaston aukioloajat pidentyvät myös viikonloppuisin.',
  'Lisäksi talossa on kahvila ja näyttelytila paikallisille taiteilijoille.'];
let P = 0;
const html = (res, s) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(s); };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (p === '/idle')
    return html(res, '<title>Idle</title><body><p>Between rounds.</p>');
  if (p === '/heavy')
    return html(res, `<!doctype html><title>Heavy</title><meta name="viewport" content="width=device-width">
<style>.c{display:inline-block;width:40px;height:40px;margin:2px;font:10px sans-serif}</style>
<body><h1>Heavy page</h1><input id="f" placeholder="type"><div id="g"></div>
<iframe src="http://localhost:${P}/frame" width="300" height="150"></iframe>
<canvas id="cv" width="300" height="150"></canvas>
<script>
const g = document.getElementById('g');
for (let i = 0; i < 1500; i++) { const d = document.createElement('div'); d.className = 'c'; d.style.background = 'hsl(' + (i % 360) + ' 60% 50%)'; d.textContent = i; g.append(d); }
for (let i = 0; i < 6; i++) { const im = new Image(); im.src = '/img.svg?' + i + '-' + Math.random(); document.body.append(im); }
const w = new Worker(URL.createObjectURL(new Blob(['let a = []; setInterval(() => { a.push(new Array(1000).fill(1)); if (a.length > 50) a = []; postMessage(a.length); }, 50);'])));
w.onmessage = () => {};
setInterval(() => localStorage.setItem('k', String(Math.random())), 200);
const cx = document.getElementById('cv').getContext('2d'); let t = 0;
(function f() { cx.fillStyle = 'hsl(' + (t++ % 360) + ' 70% 50%)'; cx.fillRect(t % 300, 0, 10, 150); requestAnimationFrame(f); })();
fetch('/data?' + Math.random()).then((r) => r.text());
scrollTo(0, 600);
</script>`);
  if (p === '/frame')
    return html(res, '<title>Frame</title><body><p>Another site in a frame.</p><input id="q"><script>setInterval(() => { document.body.dataset.t = Date.now(); }, 100);</script>');
  if (p === '/img.svg') {
    res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
    return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="hsl(${Math.floor(Math.random() * 360)} 60% 50%)"/></svg>`);
  }
  if (p === '/data') {
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    return res.end('x'.repeat(200000));
  }
  if (p === '/article')
    return html(res, `<!doctype html><html lang="en"><title>Leak test article</title><body><nav><a href="/idle">Home</a> <a href="/idle">News</a></nav>
<article><h1>Leak test headline</h1>${Array.from({ length: 12 }, (_, i) => `<p>${para(60, i)}</p>`).join('')}</article>
<footer>footer links</footer></html>`);
  if (p === '/fi')
    return html(res, `<!doctype html><html lang="fi"><meta charset="utf-8"><title>Uutiset tänään</title><body>
<h1>Kirjasto avataan</h1>${Array.from({ length: 8 }, (_, i) => `<p>${FI.slice(i % 3).join(' ')}</p>`).join('')}</html>`);
  if (p === '/cam')
    return html(res, '<title>Camera</title><body><video id="v" muted playsinline width="160"></video>');
  if (p.startsWith('/models/') && trAssets) {
    const f = join(trAssets, p.slice(8).replace(/[^\w.-]/g, ''));
    if (existsSync(f)) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(readFileSync(f));
    }
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
P = server.address().port;
const base = `http://127.0.0.1:${P}`;

// ---- the camera's test patterns, built for the PC (as tools/m1test.mjs)
let camLib = '';
try {
  camLib = join(out, 'libsfecam.so');
  execFileSync('gcc', ['-shared', '-fPIC', '-O2', '-fvisibility=hidden', '-o', camLib,
    join(appDir, '..', 'runtime', 'native', 'camera', 'camera.c'), '-ldl', '-lpthread']);
} catch (e) {
  console.log(`no camera library: ${e.message}`);
  camLib = '';
}
const runDir = join(out, 'run');
mkdirSync(runDir, { recursive: true });
const INSPECT = 9349;
const run = launch(electron, appDir, out, `${base}/idle`,
  { MYONI_TEST_OPEN: '1', XDG_RUNTIME_DIR: runDir,
    ...(trAssets ? { MYONI_TR_RELEASE: `${base}/models/`, MYONI_TR_WORKERS: '2' } : {}),
    ...(camLib ? { LD_PRELOAD: camLib, SFE_CAM: 'pattern' } : {}) }, 9344, [],
  [`--inspect=${INSPECT}`]);

const list = async (port) => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json());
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

// ---- Myoni's processes: every descendant of the main one
function tree(root) {
  const kids = new Map();
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d))
      continue;
    try {
      const st = readFileSync(`/proc/${d}/stat`, 'latin1');
      const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]);
      if (!kids.has(ppid))
        kids.set(ppid, []);
      kids.get(ppid).push(Number(d));
    } catch (e) { /* gone */ }
  }
  const all = [];
  const q = [root];
  while (q.length) {
    const p = q.shift();
    all.push(p);
    for (const k of kids.get(p) || [])
      q.push(k);
  }
  return all;
}
function fdKinds(pid) {
  const k = {};
  try {
    for (const fd of readdirSync(`/proc/${pid}/fd`)) {
      let t = '?';
      try { t = readlinkSync(`/proc/${pid}/fd/${fd}`); } catch (e) { /* closed */ }
      t = t.replace(/:\[\d+\]$/, '').replace(/ \(deleted\)$/, ' (deleted)').replace(/^(\/[^/]+\/[^/]+).*/, '$1/...');
      k[t] = (k[t] || 0) + 1;
    }
  } catch (e) { /* not readable */ }
  return k;
}
function proc(pid) {
  try {
    // Chromium's children rewrite theirs, spaces between the arguments
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'latin1').split(/[\0 ]/);
    const type = (cmd.find((a) => a.startsWith('--type=')) || '--type=browser').slice(7);
    const sub = (cmd.find((a) => a.startsWith('--utility-sub-type=')) || '').slice(19);
    const status = readFileSync(`/proc/${pid}/status`, 'latin1');
    const threads = Number((/Threads:\s+(\d+)/.exec(status) || [0, 0])[1]);
    let pss = -1, fds = -1;
    try { pss = Number(/Pss:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'latin1'))[1]); } catch (e) { /* not readable */ }
    try { fds = readdirSync(`/proc/${pid}/fd`).length; } catch (e) { /* not readable */ }
    return { pid, type: sub ? sub.replace(/\.mojom\.\w+$/, '').replace(/^.*\./, '') : type, threads, pss, fds };
  } catch (e) {
    return null;
  }
}

let mainC = null;
async function mainHeap() {
  await mainC.send('HeapProfiler.collectGarbage');
  await mainC.send('HeapProfiler.collectGarbage');
  const r = await mainC.send('Runtime.getHeapUsage');
  return r.result ? r.result.usedSize : -1;
}
async function snapshot(file) {
  let chunks = [];
  mainC.onEvent = (m, p) => { if (m === 'HeapProfiler.addHeapSnapshotChunk') chunks.push(p.chunk); };
  await mainC.send('HeapProfiler.collectGarbage');
  await mainC.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  mainC.onEvent = null;
  const s = JSON.parse(chunks.join(''));
  chunks = null;
  const f = s.snapshot.meta.node_fields;
  const types = s.snapshot.meta.node_types[0];
  const nf = f.length, iType = f.indexOf('type'), iName = f.indexOf('name'), iSize = f.indexOf('self_size');
  const counts = new Map();
  for (let i = 0; i < s.nodes.length; i += nf) {
    const t = types[s.nodes[i + iType]];
    if (t !== 'object' && t !== 'closure' && t !== 'native')
      continue;
    const name = `${t === 'object' ? '' : t + ':'}${s.strings[s.nodes[i + iName]]}`;
    const c = counts.get(name) || [0, 0];
    c[0] += 1;
    c[1] += s.nodes[i + iSize];
    counts.set(name, c);
  }
  writeFileSync(file, JSON.stringify([...counts]));
  return counts;
}

let barC = null;
const bar = (js) => evalIn(barC, js);
async function barMetrics() {
  await barC.send('HeapProfiler.collectGarbage');
  const r = await barC.send('Performance.getMetrics');
  const m = Object.fromEntries((r.result ? r.result.metrics : []).map((x) => [x.name, x.value]));
  return { heap: m.JSHeapUsedSize || -1, nodes: m.Nodes || -1, listeners: m.JSEventListeners || -1, docs: m.Documents || -1 };
}

// ---- actions
const activeId = () => bar('st.active.id');
async function go(path) {
  await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${base}${path}' }); true`);
  await waitFor(async () => String(await bar('st.active.url')).endsWith(path) && !(await bar('st.active.loading')), 8000);
}
async function newTab(path, priv) {
  const before = await activeId();
  await bar(`api.send('tab', { a: '${priv ? 'newPrivate' : 'new'}' }); true`);
  await waitFor(async () => (await activeId()) !== before, 3000);
  const id = await activeId();
  await go(path);
  return id;
}
async function pageConn(path) {
  const t = await waitFor(async () => (await list(run.port)).filter((x) => x.type === 'page' && x.url.endsWith(path)).pop(), 4000);
  if (!t)
    return null;
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  return c;
}
const menuStarts = (label) => bar(`buildMenu(); setMode('menu');
  (() => { const b = [...document.querySelectorAll('#menu button')].find((x) => x.textContent.startsWith(${JSON.stringify(label)}));
    if (!b || b.disabled) { setMode('bar'); return false; } b.click(); return true; })()`);
const notes = new Set();
const note = (s) => { if (!notes.has(s)) { notes.add(s); console.log(`  note: ${s}`); } };

async function round(home) {
  // a heavy page, and a popup from it
  await newTab('/heavy');
  await sleep(800);
  const hc = await pageConn('/heavy');
  if (hc && !SKIP.has('popup')) {
    const tabsBefore = await bar('st.tabs');
    await hc.send('Runtime.evaluate', { expression: `window.open('/idle?popup=${Math.random()}'); true`, userGesture: true });
    if (await waitFor(async () => (await bar('st.tabs')) === tabsBefore + 1, 3000)) {
      await sleep(400);
      await bar(`api.send('tab', { a: 'close' }); true`);
      await waitFor(async () => (await bar('st.tabs')) === tabsBefore, 3000);
    } else {
      note('the popup did not open');
    }
    hc.close();
  }
  // the reader view
  await newTab('/article');
  await sleep(300);
  if (!SKIP.has('reader') && await menuStarts('Reader view')) {
    if (await waitFor(async () => (await list(run.port)).some((t) => t.url.endsWith('ui/reader.html')), 5000)) {
      await sleep(400);
      await bar(`nav('back'); true`);
      await waitFor(async () => !(await bar('st.active.reader')), 3000);
    } else {
      note('the reader view did not open');
    }
  }
  // translation and Show original
  if (trAssets && !SKIP.has('tr')) {
    await newTab('/fi');
    await waitFor(async () => (await bar('st.active.tr && st.active.tr.lit')), 3000);
    if (await menuStarts('Translate page')) {
      const done = await waitFor(async () => /→/.test(String(await bar('st.active.tr && st.active.tr.note'))), 30000);
      if (!done)
        note(`translation did not finish: ${await bar('st.active.tr && st.active.tr.note')}`);
      await menuStarts('Show original');
      await sleep(300);
    }
  }
  // the camera: on, a second of frames, off
  if (camLib && !SKIP.has('cam')) {
    await newTab('/cam');
    const cc = await pageConn('/cam');
    if (cc) {
      await cc.send('Runtime.evaluate', { userGesture: true, expression: `navigator.mediaDevices.getUserMedia({ video: true }).then(
        (s) => { window.cam = s; const v = document.getElementById('v'); v.srcObject = s; v.play(); }, (e) => { window.camErr = e.name; }); true` });
      if (await waitFor(async () => bar(`mode === 'prompt'`), 1500))
        await bar(`$('promptyes').click(); true`);
      const got = await waitFor(async () => evalIn(cc, `window.cam ? 'on' : window.camErr || ''`), 6000);
      if (got !== 'on')
        note(`camera: ${got || 'no answer'}`);
      await sleep(1000);
      await evalIn(cc, `window.cam && window.cam.getTracks().forEach((t) => t.stop()); window.cam = null; true`);
      cc.close();
    }
  }
  // a private tab
  if (!SKIP.has('priv')) {
    await newTab('/heavy', true);
    await sleep(800);
  }
  // every tab but the first closed, the first between rounds
  const ids = await bar(`api.invoke('tabs').then((l) => l.map((t) => t.id))`);
  for (const id of ids || [])
    if (id !== home)
      await bar(`api.send('tab', { a: 'close', id: ${id} }); true`);
  await waitFor(async () => (await bar('st.tabs')) === 1, 5000);
  await bar(`setMode('bar'); api.send('tab', { a: 'activate', id: ${home} }); true`);
  await go(`/idle?r=${Math.random()}`);
  await sleep(2500);   // closed renderers exit
}

async function measure(r) {
  const procs = tree(run.child.pid).map(proc).filter(Boolean);
  const browser = procs.find((p) => p.pid === run.child.pid);
  const sum = (k, f = () => true) => procs.filter(f).reduce((a, p) => a + (p[k] > 0 ? p[k] : 0), 0);
  const heap = await mainHeap();
  const b = await barMetrics();
  const targets = (await list(run.port)).length;
  const types = {};
  for (const p of procs)
    types[p.type] = (types[p.type] || 0) + 1;
  return {
    round: r,
    procs: procs.length,
    renderers: types.renderer || 0,
    pssMB: +(sum('pss') / 1024).toFixed(1),
    mainPssMB: +(browser.pss / 1024).toFixed(1),
    mainFds: browser.fds,
    fdsReadable: sum('fds'),
    threads: sum('threads'),
    mainThreads: browser.threads,
    mainHeapMB: +(heap / 1048576).toFixed(2),
    barHeapMB: +(b.heap / 1048576).toFixed(2),
    barNodes: b.nodes,
    barListeners: b.listeners,
    targets,
    tabs: await bar('st.tabs'),
    types: Object.entries(types).map(([k, v]) => `${k}:${v}`).join(' '),
    fdsBy: procs.filter((p) => p.fds >= 0).map((p) => `${p.type}:${p.fds}`).join(' '),
    fdKinds: Object.fromEntries(procs.filter((p) => p.fds >= 0).map((p) => [`${p.type} ${p.pid}`, fdKinds(p.pid)])),
  };
}

function slope(rows, k) {
  const n = rows.length;
  if (n < 2)
    return 0;
  const mx = rows.reduce((a, r) => a + r.round, 0) / n;
  const my = rows.reduce((a, r) => a + r[k], 0) / n;
  let num = 0, den = 0;
  for (const r of rows) {
    num += (r.round - mx) * (r[k] - my);
    den += (r.round - mx) ** 2;
  }
  return den ? num / den : 0;
}

let code = 0;
try {
  const l = await waitFor(async () => { const x = await list(run.port); return x.some((t) => t.url.endsWith('ui/bar.html')) && x; }, 15000);
  barC = connect(l.find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await barC.send('Performance.enable');
  const node = await waitFor(async () => (await (await fetch(`http://127.0.0.1:${INSPECT}/json/list`)).json())[0], 10000);
  mainC = connect(node.webSocketDebuggerUrl);
  await mainC.ready;
  await mainC.send('HeapProfiler.enable');
  await waitFor(async () => String(await bar('st.active.url')).endsWith('/idle'), 8000);
  const home = await activeId();
  console.log(`leak test: ${ROUNDS} rounds (baseline after ${WARM}); translation ${trAssets ? 'on' : 'off'}, camera ${camLib ? 'on' : 'off'}`);
  const rows = [];
  let snapA = null;
  for (let r = 1; r <= ROUNDS; r++) {
    const t0 = Date.now();
    await round(home);
    const m = await measure(r);
    rows.push(m);
    console.log(`round ${String(r).padStart(2)} ${((Date.now() - t0) / 1000).toFixed(0)}s: ${m.procs} procs (${m.types}), PSS ${m.pssMB} MB (main ${m.mainPssMB}),` +
      ` fds ${m.fdsBy}, threads ${m.threads}, main heap ${m.mainHeapMB} MB, bar heap ${m.barHeapMB} MB nodes ${m.barNodes} listeners ${m.barListeners}, targets ${m.targets}`);
    if (SNAP && r === WARM)
      snapA = await snapshot(join(out, 'snap-first.json'));
  }
  const keys = Object.keys(rows[0]).filter((k) => !['round', 'types', 'fdsBy', 'fdKinds'].includes(k));
  writeFileSync(join(out, 'rounds.csv'), [['round', ...keys, 'types', 'fdsBy'].join(','), ...rows.map((r) => [r.round, ...keys.map((k) => r[k]), r.types, r.fdsBy].join(','))].join('\n') + '\n');
  const measured = rows.filter((r) => r.round >= WARM);
  const first = measured[0], last = measured[measured.length - 1];
  console.log(`\n${'metric'.padEnd(14)} ${'round ' + first.round} ${('round ' + last.round).padStart(9)}  per round (fit)`);
  for (const k of keys)
    console.log(`${k.padEnd(14)} ${String(first[k]).padStart(7)} ${String(last[k]).padStart(9)}  ${slope(measured, k) >= 0 ? '+' : ''}${slope(measured, k).toFixed(3)}`);
  // the descriptors a process gained, by what they point to
  for (const [who, kinds] of Object.entries(last.fdKinds)) {
    const was = first.fdKinds[who] || {};
    const grew = Object.entries(kinds).map(([k, n]) => [k, n - (was[k] || 0)]).filter((x) => x[1] > 0);
    if (grew.length)
      console.log(`fds gained by ${who}: ${grew.map(([k, n]) => `${n} x ${k}`).join(', ')}`);
  }
  if (SNAP && snapA) {
    const snapB = await snapshot(join(out, 'snap-last.json'));
    const grew = [...snapB].map(([k, [c, s]]) => [k, c - ((snapA.get(k) || [0])[0]), s - ((snapA.get(k) || [0, 0])[1])])
      .filter((x) => x[1] >= ROUNDS - WARM).sort((a, b2) => b2[2] - a[2]).slice(0, 25);
    console.log(`\nmain process heap: constructors that grew by a round's worth or more (round ${WARM} -> ${ROUNDS}):`);
    for (const [k, c, s] of grew)
      console.log(`  ${String(c).padStart(7)} objects ${String((s / 1024).toFixed(0)).padStart(7)} KB  ${k.slice(0, 90)}`);
  }
  // the translation helper idles out (main/translate.js: 60 s)
  if (trAssets) {
    const helper = () => tree(run.child.pid).map(proc).filter((p) => p && p.type === 'node').length;
    const had = helper();
    await sleep(66000);
    console.log(`translation helper processes: ${had} after the rounds, ${helper()} after 66 s idle`);
  }
} catch (e) {
  console.log(`FAILED: ${e.stack || e}`);
  code = 1;
} finally {
  writeFileSync(join(out, 'myoni.log'), run.log());
  run.child.kill('SIGTERM');
  server.close();
  setTimeout(() => process.exit(code), 1500);
}
