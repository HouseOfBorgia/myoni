// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// surfacetest.mjs -- what stands between a web page and the phone, looked at
// in the running Myoni: page processes and the network process in Chromium's
// sandboxes, another site's frame in a process of its own, no Node in pages,
// and the features Myoni turns off (main/index.js) really gone:
//   node tools/surfacetest.mjs <x64 electron> <app dir> <out dir>
// The finished package: tools/pkgcheck.py.
import http from 'node:http';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { launch, targets, connect, sleep, evalIn } from './cdp.mjs';

const [electron, app, out] = process.argv.slice(2);
if (!out) {
  console.log('usage: node tools/surfacetest.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
const PORT = 9641, WEB = 9741;
let n = 0, bad = 0;
const check = (what, ok, more = '') => { n++; bad += !ok; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${more}`}`); };

// Every process under pid: its Chromium type and how it is confined
function processes(pid) {
  const all = [], seen = new Set();
  const ns = (p, k) => { try { return readlinkSync(`/proc/${p}/ns/${k}`); } catch (e) { return '?'; } };
  const walk = (p) => {
    if (seen.has(p))
      return;
    seen.add(p);
    try {
      const cmd = readFileSync(`/proc/${p}/cmdline`, 'latin1').replace(/\0/g, ' ');
      const st = readFileSync(`/proc/${p}/status`, 'utf8');
      const val = (k) => (new RegExp(`^${k}:\\s*(\\S+)`, 'm').exec(st) || [])[1];
      const own = (k) => { const x = ns(p, k); return x !== '?' && x !== ns('self', k); };
      all.push({ pid: p, cmd, type: (/--type=(\S+)/.exec(cmd) || [])[1] || 'main', sub: (/--utility-sub-type=(\S+)/.exec(cmd) || [])[1] || '',
                 seccomp: val('Seccomp') === '2', nnp: val('NoNewPrivs') === '1', user: own('user'), net: own('net'), pids: own('pid') });
      for (const t of readdirSync(`/proc/${p}/task`))
        readFileSync(`/proc/${p}/task/${t}/children`, 'utf8').split(' ').filter(Boolean).forEach(walk);
    } catch (e) { /* gone meanwhile */ }
  };
  walk(String(pid));
  return all;
}

// a page of one site with a frame of another
const srv = http.createServer((q, r) => {
  r.setHeader('content-type', 'text/html');
  r.end(q.url === '/frame' ? '<title>F</title>frame' : `<title>S</title><iframe src="http://localhost:${WEB}/frame"></iframe>`);
}).listen(WEB);
const run = launch(electron, app, out, `http://127.0.0.1:${WEB}/`, {}, PORT);
try {
  let list = [];
  for (let i = 0; i < 40 && !list.some((t) => t.type === 'iframe'); i++) {
    list = await targets(PORT);
    await sleep(200);
  }
  check('another site\'s frame has a process of its own', list.some((t) => t.type === 'iframe' && t.url.includes('localhost')), JSON.stringify(list.map((t) => `${t.type} ${t.url}`)));
  const ps = processes(run.child.pid);
  const pages = ps.filter((p) => p.type === 'renderer');
  const show = (l) => JSON.stringify(l.map((p) => ({ ...p, cmd: undefined })));
  check('page processes run', pages.length >= 3, show(ps));
  check('each in Chromium\'s sandbox: a syscall filter, no new privileges, no network, users and processes of its own',
    pages.length > 0 && pages.every((p) => p.seccomp && p.nnp && p.user && p.net && p.pids), show(pages));
  const net = ps.filter((p) => p.sub.startsWith('network.'));
  check('the network process is sandboxed', net.length === 1 && net[0].seccomp && net[0].nnp, show(net));
  const OFF = /--(no-sandbox|disable-seccomp-filter-sandbox|disable-namespace-sandbox|no-zygote-sandbox|disable-web-security|disable-site-isolation-trials|single-process|ignore-certificate-errors|allow-running-insecure-content)\b/;
  // (Chromium starts one of its two zygotes, for its own helpers, with --no-zygote-sandbox)
  const off = ps.map((p) => (OFF.exec(p.cmd) || [])[0]).filter((x, i) => x && !(x === '--no-zygote-sandbox' && ps[i].type === 'zygote'));
  check('no switch that turns protection off', !off.length, off.join());

  const t = list.find((x) => x.type === 'page' && x.url.startsWith('http://127'));
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  const said = JSON.parse(await evalIn(c, `(async () => {
    const node = ['process', 'require', 'module', 'Buffer', 'global', 'electron', 'ipcRenderer'].filter((k) => k in window);
    const there = ['usb', 'hid', 'serial', 'bluetooth', 'xr', 'joinAdInterestGroup', 'runAdAuction'].filter((k) => k in navigator)
      .concat(['EyeDropper', 'LanguageModel', 'Translator', 'Summarizer', 'LanguageDetector', 'HTMLFencedFrameElement'].filter((k) => k in window), 'browsingTopics' in document ? ['browsingTopics'] : []);
    const gpu = navigator.gpu ? await Promise.race([navigator.gpu.requestAdapter().then((a) => (a ? 'given' : 'none'), () => 'none'), new Promise((r) => setTimeout(() => r('no answer'), 5000))]) : 'none';
    const asked = {};
    for (const [k, f] of [['midi', () => navigator.requestMIDIAccess()], ['screen', () => navigator.mediaDevices.getDisplayMedia()], ['fonts', () => queryLocalFonts().then((l) => { if (!l.length) throw 0; })],
                          ['clipboard', () => navigator.clipboard.readText()]])
      asked[k] = await Promise.race([Promise.resolve().then(f).then(() => 'given', () => 'refused'), new Promise((r) => setTimeout(() => r('no answer'), 3000))]);
    return JSON.stringify({ node, there, gpu, asked });
  })()`));
  check('no Node or Electron in pages', !said.node.length, said.node.join());
  check('no USB, HID, serial, Bluetooth, XR, advertising or model features in pages', !said.there.length, said.there.join());
  check('no WebGPU', said.gpu === 'none', said.gpu);
  check('MIDI, the screen, the phone\'s fonts and reading the clipboard: refused without asking', Object.values(said.asked).every((v) => v === 'refused'), JSON.stringify(said.asked));
  // Chromium's own pages: none from a page, none typed (chrome://gpu only
  // with the debug file, for a report: main/index.js 'go')
  const barT = (await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html'));
  const bar = connect(barT.webSocketDebuggerUrl);
  await bar.ready;
  for (const u of ['chrome://gpu', 'chrome://settings', 'file:///etc/passwd'])
    await evalIn(bar, `api.send('nav', { a: 'go', url: '${u}' }); true`);
  await sleep(1500);
  const own = (await targets(PORT)).filter((t) => /^(chrome|file):/.test(t.url) && !/\/ui\/[a-z]+\.html/.test(t.url)).map((t) => t.url);
  check('Chromium\'s own pages and files don\'t open from the address field', !own.length, own.join());
} catch (e) {
  check('the test ran', false, `${e.message}\n${run.log().slice(-2000)}`);
}
run.child.kill('SIGKILL');
srv.close();
console.log(`${n - bad}/${n} checks passed`);
process.exit(bad ? 1 : 0);
