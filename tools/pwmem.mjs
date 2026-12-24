// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// pwmem.mjs -- what is left of passwords in Myoni's memory after locking
// (main/passwords.js): every process's memory read and searched for the
// master password and two logins, one shown in the toolbar and one not.
//
//   node tools/pwmem.mjs <electron> <app dir> <out dir>
//
// Without Chromium's sandbox, so that the toolbar's process can be read too.
// A report, not a pass or fail, but for the vault's own process and the
// login never shown. Development only.
import { mkdirSync, openSync, readSync, closeSync, readFileSync, readdirSync } from 'node:fs';
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const rot = (s) => s.replace(/[a-z]/g, (c) => String.fromCharCode((c.charCodeAt(0) - 84) % 26 + 97));
const MASTER = rot('znfgre zrzbel znexre bar'), SHOWN = rot('fubja-zrzbel-znexre-gjb'), HIDDEN = rot('uvqqra-zrzbel-znexre-guerr');
const marks = { master: MASTER, shown: SHOWN, hidden: HIDDEN };

function tree(pid) {
  const kids = {};
  for (const p of readdirSync('/proc').filter((x) => /^\d+$/.test(x)))
    try { const st = readFileSync(`/proc/${p}/stat`, 'utf8'); (kids[st.slice(st.lastIndexOf(')') + 4).split(' ')[0]] ||= []).push(Number(p)); } catch (e) { /* gone */ }
  const all = [], go = (p) => { all.push(p); (kids[p] || []).forEach(go); };
  go(pid);
  return all;
}
function search(pid) {
  const n = Object.fromEntries(Object.keys(marks).map((k) => [k, 0]));
  let fd, read = 0;
  try { fd = openSync(`/proc/${pid}/mem`, 'r'); } catch (e) { return { err: e.code }; }
  for (const l of readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n')) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) rw/.exec(l);
    if (!m)
      continue;
    const end = parseInt(m[2], 16), step = 16 << 20;
    for (let a = parseInt(m[1], 16); a < end; a += step - 200) {
      const b = Buffer.allocUnsafe(Math.min(step, end - a));
      let k;
      try { k = readSync(fd, b, 0, b.length, a); } catch (e) { break; }
      read += k;
      for (const [name, v] of Object.entries(marks))
        for (const x of [Buffer.from(v), Buffer.from(v, 'utf16le')])
          for (let i = b.indexOf(x); i >= 0 && i < k; i = b.indexOf(x, i + 1)) n[name]++;
      b.fill(0);
    }
  }
  closeSync(fd);
  return { n, mb: Math.round(read / 1048576) };
}
const kind = (pid) => { try { const c = readFileSync(`/proc/${pid}/cmdline`, 'latin1'); return (/--type=([a-z-]+)/.exec(c) || [0, 'main'])[1] + (/utility-sub-type=([\w.]+)/.exec(c) || ['', ''])[1].replace(/.*\./, ' '); } catch (e) { return 'gone'; } };
function report(when) {
  console.log(`--- ${when}`);
  const sum = { master: 0, shown: 0, hidden: 0 };
  for (const pid of tree(run.child.pid)) {
    const r = search(pid);
    if (r.err) { console.log(`     ${kind(pid)}: not readable (${r.err})`); continue; }
    if (Object.values(r.n).some(Boolean)) console.log(`     ${kind(pid)} (${r.mb} MB): ${JSON.stringify(r.n)}`);
    for (const k of Object.keys(sum)) sum[k] += r.n[k];
  }
  console.log(`     all: ${JSON.stringify(sum)}`);
  return sum;
}

const run = launch(electron, appDir, out, 'about:blank', { SFE_APP_DIR: appDir }, 9475, [], ['--no-sandbox']);
let bad = 0;
try {
  const c = connect((await targets(9475)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await c.ready;
  const bar = (js) => evalIn(c, js);
  const rotJs = `((s) => s.replace(/[a-z]/g, (c) => String.fromCharCode((c.charCodeAt(0) - 84) % 26 + 97)))`;
  await sleep(1500);
  await bar(`pwOpen('setup', null, true); true`);
  await sleep(700);
  await bar(`(() => { const f = [...document.querySelectorAll('#panelbody .dlgfield')]; for (const x of f) x.value = ${rotJs}('${rot(MASTER)}'); [...document.querySelectorAll('#panelbody .row')].find((r) => /^Create/.test(r.textContent)).querySelector('.rowtext').click(); return true; })()`);
  await sleep(2500);
  for (const [u, p] of [['one', SHOWN], ['two', HIDDEN]])
    await bar(`pwAsk('add', { origin: 'https://${u}.example', username: '${u}', password: ${rotJs}('${rot(p)}') }).then(() => true)`);
  await bar(`pwAsk('lock').then(() => { setMode('bar'); return true; })`);
  await sleep(1000);
  await bar(`location.reload(); true`);   // a toolbar and process that only unlock and show, below
  await sleep(2500);
  await bar(`pwOpen('unlock', {}, true); true`);
  await sleep(700);
  await bar(`(() => { document.querySelector('#panelbody .dlgfield').value = ${rotJs}('${rot(MASTER)}'); [...document.querySelectorAll('#panelbody .row')].find((r) => /^Unlock/.test(r.textContent)).querySelector('.rowtext').click(); return true; })()`);
  await sleep(2000);
  await bar(`pwAsk('list').then((l) => { pwOpen('item', l[0].id); return true; })`);
  await sleep(600);
  await bar(`[...document.querySelectorAll('#panelbody .row')].find((r) => /^Show/.test(r.textContent)).querySelector('.rowtext').click(); true`);
  await sleep(600);
  report('unlocked, one shown');
  await bar(`pwAsk('lock').then(() => { setMode('bar'); return true; })`);
  await sleep(1500);
  report('just locked');
  await sleep(12000);
  const s = report('12 s after locking');
  if (tree(run.child.pid).some((p) => /passwords|node\.mojom/i.test(readFileSync(`/proc/${p}/cmdline`, 'latin1')) && /NodeService/.test(readFileSync(`/proc/${p}/cmdline`, 'latin1')))) { bad = 1; console.log('FAIL the vault\'s process is still there'); }
  else console.log('ok   the vault\'s process is gone');
  console.log(`RESULT ${JSON.stringify(s)}`);
} catch (e) {
  bad = 1;
  console.log('FAIL', e.stack);
} finally {
  run.child.kill('SIGKILL');
}
process.exit(bad);
