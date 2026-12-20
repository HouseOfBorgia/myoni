#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// perfsum.mjs -- a phone log with the performance log on (main/perf.js),
// summed up per site and setup (ad blocker, videos): the CPU each part took
// (% of one core, mean over the 2 s windows that had work), the browser's
// main-thread lag, the request hooks' time, the clocks, the frames
// ([raf]), the page loads ([nav]).
//   node tools/perfsum.mjs myoni.log [--since <run start text>]
// Runs in the log are "[run]" lines; only the last run unless --all.
import fs from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: node tools/perfsum.mjs myoni.log [--all]');
  process.exit(2);
}
let lines = fs.readFileSync(file, 'utf8').split('\n');
if (!args.includes('--all')) {
  const i = lines.map((l) => l.startsWith('[run] ')).lastIndexOf(true);
  if (i > 0)
    lines = lines.slice(i);
}

const state = { adblock: '?', autoplay: 'auto' };
const segs = new Map();   // key -> stats
let site = '?', curKey = '';
const navs = [];
const seg = () => {
  const k = `${site} | adblock ${state.adblock} | videos ${state.autoplay}`;
  if (!segs.has(k))
    segs.set(k, { n: 0, total: 0, parts: new Map(), threads: new Map(), lagMax: [], lagMean: [], over50: 0,
      hooks: new Map(), clk: new Map(), busy: [], raf: { n: 0, fps: 0, l17: 0, l33: 0, loaf: 0 } });
  curKey = k;
  return segs.get(k);
};
const add = (m, k, v) => m.set(k, (m.get(k) || 0) + v);
const KIND = (name) => (['browser', 'gpu', 'net', 'audio', 'camera', 'storage', 'bar', 'pdf', 'reader'].includes(name) ? name
  : name.startsWith('frame:') ? 'frames' : name.startsWith('util:') ? 'other' : /^[a-z]+$/.test(name) && name !== 'page' ? 'other' : 'page');

for (const line of lines) {
  let m;
  if ((m = /setting (adblock|autoplay) changed to (\w+)/.exec(line)))
    state[m[1]] = m[2];
  if ((m = /\[nav\] (\S+) .* adblock=([01])/.exec(line))) {
    state.adblock = m[2] === '1' ? 'on' : 'off';
    navs.push(line.slice(line.indexOf('[nav]')));
  }
  if ((m = /\[perf\] t=[\d.]+ cpu total=(\d+) (.*)$/.exec(line))) {
    const parts = [...m[2].matchAll(/(\S+?)=(\d+)(?:\(([^)]*)\))?(?= |$)/g)];
    // the site: the busiest page process
    const pages = parts.filter((p) => KIND(p[1]) === 'page').sort((a, b) => b[2] - a[2]);
    if (pages.length)
      site = pages[0][1].split('+')[0];
    const s = seg();
    s.n++;
    s.total += Number(m[1]);
    for (const p of parts) {
      const kind = KIND(p[1]);
      add(s.parts, kind, Number(p[2]));
      if (p[3] && (kind === 'browser' || kind === 'page'))
        for (const th of p[3].split(',')) {
          const x = /^(\S+) (\d+)$/.exec(th);
          if (x)
            add(s.threads, `${kind}.${x[1]}`, Number(x[2]));
        }
    }
    continue;
  }
  if ((m = /\[perf\] t=[\d.]+ sys busy=(\S+)(?: clk=(.*?))? lag=max (\d+) mean ([\d.]+) over50 (\d+)(?: hooks=(.*))?$/.exec(line))) {
    const s = segs.get(curKey) || seg();
    s.busy.push(m[1]);
    s.lagMax.push(Number(m[3]));
    s.lagMean.push(Number(m[4]));
    s.over50 += Number(m[5]);
    for (const c of (m[2] || '').split(' ').filter(Boolean)) {
      const x = /^(p\d+):(\d+)\/(\d+)$/.exec(c);
      if (x) {
        const v = s.clk.get(x[1]) || { sum: 0, n: 0, max: 0 };
        v.sum += Number(x[2]);
        v.n++;
        v.max = Math.max(v.max, Number(x[3]));
        s.clk.set(x[1], v);
      }
    }
    for (const h of (m[6] || '').split(' ').filter(Boolean)) {
      const x = /^(\w+):(\d+)\/([\d.]+)\/([\d.]+)$/.exec(h);
      if (x) {
        const v = s.hooks.get(x[1]) || { n: 0, ms: 0, max: 0 };
        v.n += Number(x[2]);
        v.ms += Number(x[3]);
        v.max = Math.max(v.max, Number(x[4]));
        s.hooks.set(x[1], v);
      }
    }
    continue;
  }
  if ((m = /\[raf\] frames=\d+ fps=([\d.]+) late12=\d+ late17=(\d+) late33=(\d+) loaf=\d+ loaf_ms=(\d+)/.exec(line))) {
    const s = segs.get(curKey) || seg();
    s.raf.n++;
    s.raf.fps += Number(m[1]);
    s.raf.l17 += Number(m[2]);
    s.raf.l33 += Number(m[3]);
    s.raf.loaf += Number(m[4]);
  }
}

const r = (x) => Math.round(x);
for (const [k, s] of segs) {
  if (!s.n)
    continue;
  console.log(`== ${k}: ${s.n} busy windows (${s.n * 2} s)`);
  console.log(`   CPU % of a core, mean: total ${r(s.total / s.n)}; ` +
    [...s.parts].sort((a, b) => b[1] - a[1]).map(([p, v]) => `${p} ${r(v / s.n)}`).join(', '));
  const th = [...s.threads].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([p, v]) => `${p} ${r(v / s.n)}`).join(', ');
  if (th)
    console.log(`   threads: ${th}`);
  if (s.lagMax.length) {
    const sorted = [...s.lagMax].sort((a, b) => a - b);
    console.log(`   browser main thread lag: mean ${(s.lagMean.reduce((a, b) => a + b, 0) / s.lagMean.length).toFixed(1)} ms, ` +
      `worst window median ${sorted[sorted.length >> 1]} ms, max ${sorted[sorted.length - 1]} ms, ${s.over50} timers over 50 ms`);
  }
  if (s.hooks.size)
    console.log(`   request hooks: ${[...s.hooks].map(([n, v]) => `${n} ${v.n} calls ${v.ms.toFixed(0)} ms (${(v.ms / (s.n * 2)).toFixed(1)} ms/s, max ${v.max.toFixed(1)})`).join('; ')}`);
  if (s.clk.size)
    console.log(`   clocks MHz (mean / highest): ${[...s.clk].map(([p, v]) => `${p} ${r(v.sum / v.n)}/${v.max}`).join(', ')}`);
  if (s.busy.length) {
    const cols = s.busy.map((b) => b.split('|').map((g) => g.split(',').map(Number)));
    const mean = cols[0].map((g, gi) => g.map((_, ci) => r(cols.reduce((a, c) => a + ((c[gi] || [])[ci] || 0), 0) / cols.length)));
    console.log(`   core load % (by cluster): ${mean.map((g) => g.join(',')).join(' | ')}`);
  }
  if (s.raf.n)
    console.log(`   frames: ${(s.raf.fps / s.raf.n).toFixed(1)} fps, late >17 ms ${s.raf.l17}, >33 ms ${s.raf.l33}, long frames ${s.raf.loaf} ms in all`);
}
if (navs.length) {
  console.log('== page loads ([nav], ms from the start of the navigation)');
  for (const n of navs)
    console.log('   ' + n.slice(6));
}
