// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// perf.js -- the performance log (Settings, Performance; off by default),
// for measuring on the phone before anything is changed for speed (PLAN.md,
// 0.4.0 step 8). While it is on, every 2 s that something ran:
//   [perf] t=.. cpu: Myoni's processes, the CPU each took (% of one core),
//     pages by their site, and in the busy ones their busiest threads
//     (main, comp = the compositor thread, which scrolls, tiles = raster
//     workers, viz, gpu, io, pool = Chromium's thread pool).
//   [perf] t=.. sys: the cores' load (each cluster's cores), their clocks
//     (mean / highest over the 2 s, MHz), how late the browser's main thread
//     ran a 100 ms timer (lag: what a busy main thread does to taps,
//     scrolling's hand-over and every request hook), and the time the
//     request hooks took on it (main/privacy.js: request = the ad blocker's
//     check, send = headers out, headers = headers in; n / ms / max).
// Pages add their own lines ([raf] frames, [loaf] long frames, [nav] load
// timing, [media], [drag], [fling]: preload/page.js, as MYONI_STATS=1).
// trace() records 20 s of Chromium's own trace (Perfetto/chrome://tracing
// JSON, gzipped) beside the log.
// Measurement only: nothing here changes how Myoni runs. Files read:
// /proc (Myoni's processes and threads, /proc/stat) and the cpufreq files
// in /sys; what can't be read is said once.
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { app, contentTracing } = require('electron');
const { log } = require('./util');

const WINDOW_MS = 2000;
const TICK_MS = 10;          // /proc's clock ticks: 100 a second (Linux, arm64)
const CPU = '/sys/devices/system/cpu';
const SHORT = {              // Chromium's thread names, shorter
  VizCompositorTh: 'viz', CrGpuMain: 'gpu', Chrome_IOThread: 'io', Chrome_ChildIOT: 'io',
  Compositor: 'comp', CompositorTileW: 'tiles', ThreadPoolForeg: 'pool', ThreadPoolBackg: 'poolbg',
  ThreadPoolSingl: 'pool1', ThreadPoolServi: 'poolsvc', CrRendererMain: 'main', VideoFrameCompo: 'videocomp',
  AudioOutputDevi: 'audio', MediaSupervisor: 'media', 'Media': 'media',
};

const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch (e) {
    return null;
  }
};
// utime + stime of a /proc stat line (the name in parentheses may hold spaces)
function ticksOf(stat) {
  const i = stat.lastIndexOf(')');
  const f = stat.slice(i + 2).split(' ');
  return (Number(f[11]) || 0) + (Number(f[12]) || 0);
}
const nameOf = (stat) => stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));

class Perf {
  // opts.labels(): Map pid -> what it is ('yle.fi', 'bar', 'pdf'), for pages
  constructor(opts) {
    this.opts = opts;
    this.on = false;
    this.hooks = new Map();
    this.timer = null;
    this.lagTimer = null;
    this.tracing = false;
    this.told = new Set();
  }

  set(on) {
    on = !!on;
    if (on === this.on)
      return;
    this.on = on;
    if (on)
      this.start();
    else
      this.stop();
    log(`performance log ${on ? 'on' : 'off'}`);
  }

  // A request hook's time on the main thread (main/privacy.js).
  hook(name, ms) {
    let h = this.hooks.get(name);
    if (!h)
      this.hooks.set(name, h = { n: 0, ms: 0, max: 0 });
    h.n++;
    h.ms += ms;
    if (ms > h.max)
      h.max = ms;
  }
  // fn(d, cb) timed while the log is on (its synchronous part: the ad
  // blocker answers within it)
  wrap(name, fn) {
    return (...a) => {
      if (!this.on)
        return fn(...a);
      const t0 = performance.now();
      try {
        return fn(...a);
      } finally {
        this.hook(name, performance.now() - t0);
      }
    };
  }

  once(key, msg) {
    if (!this.told.has(key)) {
      this.told.add(key);
      log(msg);
    }
  }

  start() {
    this.hooks.clear();
    this.procs = new Map();      // pid -> { ticks, threads: Map tid -> ticks }
    this.stat = this.cores();
    this.last = performance.now();
    this.lag = { max: 0, sum: 0, n: 0, over50: 0 };
    this.clk = new Map();        // policy -> { sum, n, max }
    this.policies = this.findPolicies();
    let expect = performance.now() + 100, k = 0;
    this.lagTimer = setInterval(() => {
      const now = performance.now();
      const late = Math.max(0, now - expect);
      expect = now + 100;
      const l = this.lag;
      l.n++;
      l.sum += late;
      if (late > l.max)
        l.max = late;
      if (late > 50)
        l.over50++;
      if (++k % 2 === 0)
        this.clocks();
    }, 100);
    this.timer = setInterval(() => this.sample(), WINDOW_MS);
    for (const p of this.policies)
      log(`[perf] cpus ${p.cpus.join(',')}: up to ${p.max ? Math.round(p.max / 1000) : '?'} MHz, capacity ${p.cap || '?'}, governor ${p.gov || '?'}`);
    if (!this.policies.length)
      this.once('nopolicy', '[perf] CPU clocks: no cpufreq files readable here');
  }

  stop() {
    clearInterval(this.timer);
    clearInterval(this.lagTimer);
    this.timer = this.lagTimer = null;
  }

  // ---- the system

  findPolicies() {
    let names = [];
    try {
      names = fs.readdirSync(`${CPU}/cpufreq`).filter((n) => /^policy\d+$/.test(n));
    } catch (e) { /* none */ }
    return names.map((n) => {
      const d = `${CPU}/cpufreq/${n}`;
      const cpus = String(read(`${d}/related_cpus`) || read(`${d}/affected_cpus`) || '').trim().split(/\s+/).filter(Boolean).map(Number);
      return {
        name: n.replace('policy', 'p'), file: `${d}/scaling_cur_freq`, cpus,
        max: Number(read(`${d}/cpuinfo_max_freq`)) || 0,
        gov: String(read(`${d}/scaling_governor`) || '').trim(),
        cap: cpus.length ? String(read(`${CPU}/cpu${cpus[0]}/cpu_capacity`) || '').trim() : '',
      };
    }).sort((a, b) => (a.cpus[0] || 0) - (b.cpus[0] || 0));
  }

  clocks() {
    for (const p of this.policies) {
      const v = Number(read(p.file));
      if (!v)
        continue;
      let c = this.clk.get(p.name);
      if (!c)
        this.clk.set(p.name, c = { sum: 0, n: 0, max: 0 });
      c.sum += v;
      c.n++;
      if (v > c.max)
        c.max = v;
    }
  }

  // /proc/stat: per core, busy and all ticks
  cores() {
    const s = read('/proc/stat');
    const m = new Map();
    if (!s) {
      this.once('nostat', '[perf] /proc/stat not readable: no core loads');
      return m;
    }
    for (const line of s.split('\n')) {
      const x = /^cpu(\d+) (.*)$/.exec(line);
      if (!x)
        continue;
      const f = x[2].trim().split(/\s+/).map(Number);
      const all = f.slice(0, 8).reduce((a, b) => a + b, 0);
      const idle = (f[3] || 0) + (f[4] || 0);
      m.set(Number(x[1]), { all, busy: all - idle });
    }
    return m;
  }

  // ---- Myoni's processes

  sample() {
    const now = performance.now(), secs = (now - this.last) / 1000;
    this.last = now;
    let metrics = [];
    try {
      metrics = app.getAppMetrics();
    } catch (e) { /* none */ }
    const labels = this.opts.labels();
    const seen = new Set();
    const parts = [];
    let total = 0;
    for (const m of metrics) {
      const pid = m.pid;
      seen.add(pid);
      const st = read(`/proc/${pid}/stat`);
      if (!st)
        continue;
      const ticks = ticksOf(st);
      const was = this.procs.get(pid) || { ticks, threads: new Map() };
      const pct = ((ticks - was.ticks) * TICK_MS) / (secs * 10);
      total += pct;
      const entry = { ticks, threads: was.threads };
      this.procs.set(pid, entry);
      // the busiest threads of a process that worked
      let top = '';
      const threads = new Map();
      if (pct >= 4 || m.type === 'Browser' || m.type === 'Tab') {
        let tids = [];
        try {
          tids = fs.readdirSync(`/proc/${pid}/task`);
        } catch (e) { /* gone */ }
        const by = new Map();
        for (const tid of tids) {
          const ts = read(`/proc/${pid}/task/${tid}/stat`);
          if (!ts)
            continue;
          const tt = ticksOf(ts);
          threads.set(tid, tt);
          const before = was.threads.get(tid);
          if (before === undefined)
            continue;
          const raw = String(tid) === String(pid) ? 'main' : nameOf(ts);
          const name = SHORT[raw] || raw.replace(/[\s,=()]+/g, '_');
          by.set(name, (by.get(name) || 0) + ((tt - before) * TICK_MS) / (secs * 10));
        }
        top = [...by].filter(([, v]) => v >= 1.5).sort((a, b) => b[1] - a[1]).slice(0, 4)
          .map(([n, v]) => `${n} ${Math.round(v)}`).join(',');
        entry.threads = threads;
      }
      if (pct < 1)
        continue;
      let what;
      if (m.type === 'Browser')
        what = 'browser';
      else if (m.type === 'Tab')
        what = labels.get(pid) || 'page';
      else if (m.type === 'Utility')
        what = /network/i.test(m.serviceName || '') ? 'net' : /audio/i.test(m.serviceName || '') ? 'audio'
          : /video_capture|capture/i.test(m.serviceName || '') ? 'camera' : /storage/i.test(m.serviceName || '') ? 'storage'
            : `util:${String(m.name || m.serviceName || '?').replace(/[\s=(),]+/g, '_').slice(0, 24)}`;
      else
        what = String(m.type || '?').toLowerCase();
      parts.push({ pct, s: `${what}=${Math.round(pct)}${top ? `(${top})` : ''}` });
    }
    for (const pid of [...this.procs.keys()])
      if (!seen.has(pid))
        this.procs.delete(pid);
    // the system
    const cores = this.cores();
    const busy = [];
    for (const p of this.policies.length ? this.policies : [{ cpus: [...cores.keys()] }]) {
      const l = p.cpus.map((c) => {
        const a = cores.get(c), b = this.stat.get(c);
        return a && b && a.all > b.all ? Math.round(((a.busy - b.busy) * 100) / (a.all - b.all)) : 0;
      });
      busy.push(l.join(','));
    }
    this.stat = cores;
    const clk = [...this.clk].map(([n, c]) => `${n}:${Math.round(c.sum / c.n / 1000)}/${Math.round(c.max / 1000)}`).join(' ');
    this.clk.clear();
    const l = this.lag;
    const lag = `max ${Math.round(l.max)} mean ${l.n ? (l.sum / l.n).toFixed(1) : 0} over50 ${l.over50}`;
    this.lag = { max: 0, sum: 0, n: 0, over50: 0 };
    const hooks = [...this.hooks].map(([n, h]) => `${n}:${h.n}/${h.ms.toFixed(1)}/${h.max.toFixed(1)}`).join(' ');
    this.hooks.clear();
    // nothing ran: no lines (the log stays small while the phone idles)
    if (total < 2 && l.max < 50 && !hooks)
      return;
    const t = (process.uptime()).toFixed(1);
    parts.sort((a, b) => b.pct - a.pct);
    log(`[perf] t=${t} cpu total=${Math.round(total)} ${parts.map((p) => p.s).join(' ')}`);
    log(`[perf] t=${t} sys busy=${busy.join('|')}${clk ? ` clk=${clk}` : ''} lag=${lag}${hooks ? ` hooks=${hooks}` : ''}`);
  }

  // ---- a trace: 20 s of Chromium's own events, beside the log

  traceDir() {
    try {
      const out = fs.readlinkSync('/proc/self/fd/1');
      if (/\.log$/.test(out) && fs.existsSync(path.dirname(out)))
        return path.dirname(out);
    } catch (e) { /* not a file */ }
    return app.getPath('userData');
  }

  async trace(done) {
    if (this.tracing)
      return;
    this.tracing = true;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const raw = path.join(this.traceDir(), `trace-${stamp}.json`);
    try {
      await contentTracing.startRecording({
        included_categories: ['toplevel', 'toplevel.flow', 'benchmark', 'input', 'cc', 'viz', 'gpu', 'blink',
          'v8', 'loading', 'net', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame'],
        recording_mode: 'record-continuously',
        trace_buffer_size_in_kb: 65536,
      });
      log(`[perf] trace started (20 s): ${raw}.gz`);
      await new Promise((r) => setTimeout(r, 20000));
      const file = await contentTracing.stopRecording(raw);
      await new Promise((res, rej) => fs.createReadStream(file).pipe(zlib.createGzip())
        .pipe(fs.createWriteStream(`${file}.gz`)).on('finish', res).on('error', rej));
      fs.unlinkSync(file);
      const size = fs.statSync(`${file}.gz`).size;
      log(`[perf] trace saved: ${file}.gz (${(size / 1e6).toFixed(1)} MB)`);
      if (done)
        done(`${file}.gz`, null);
    } catch (e) {
      log(`[perf] trace failed: ${e.message}`);
      if (done)
        done(null, e);
    } finally {
      this.tracing = false;
    }
  }
}

module.exports = { Perf };
