// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// kbdtest.mjs -- on the PC: what the phone's keyboard is told of a field
// (runtime/js/kbdfield.js), read from the keyboard trace (main/kbdtrace.js):
// never a password, also once the page shows it as text. And the package's
// log (main/util.js plain): no word of the sites visited, an older log that
// has them emptied. And that a page can't take the keyboard from the toolbar,
// seen with a stand-in sfoshelper that types when told.
//
//   node tools/kbdtest.mjs <electron> <app dir> <out dir>
//
// One line per check. Development only.
import http from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, renameSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { sleep, launch, targets, connect, evalIn, tap } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const PORT = 9481;
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
const css = 'position:absolute;left:20px;width:300px;height:44px;font-size:18px;top:20px';
const PAGES = {
  '/toggle': `<input id=f type=password style="${css}">`,
  '/shown': `<input id=f type=text name=user_password style="${css}">`,
  '/swap': `<input id=f type=text autocomplete="section-a current-password" style="${css}">`,
  '/code': `<input id=f type=text inputmode=numeric autocomplete=one-time-code style="${css}">`,
  '/plain': `<input id=f type=text name=comment style="${css}">`,
  '/likely': `<input id=f type=text name=opinion style="${css}">`,
  // keeps asking for the keyboard, keeps what it is given
  '/grab': `<input id=f style="${css}"><script>window.got=[];f.oninput=()=>got.push(f.value);setInterval(()=>{window.focus();f.blur();f.focus();f.value=Math.random()+' ';f.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}))},100)</script>`,
};
const server = http.createServer((q, r) => {
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end(`<!doctype html><title>x</title><meta name=viewport content="width=device-width"><body>${PAGES[q.url] || ''}`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
// ---- a page that asks for the keyboard while the user types in the toolbar
async function grabbed() {
  const dir = join(out, 'grab'), copy = join(dir, 'electron'), SAY = join(dir, 'say'), PORT2 = PORT + 1;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  try { execFileSync('cp', ['-al', dirname(electron), copy], { stdio: 'ignore' }); } catch (e) { rmSync(copy, { recursive: true, force: true }); execFileSync('cp', ['-a', dirname(electron), copy]); }
  rmSync(join(copy, 'sfoshelper'), { force: true });
  writeFileSync(join(copy, 'sfoshelper'), `#!/bin/sh\n(while :; do [ -e "$MYONI_TEST_SAY" ] && { cat "$MYONI_TEST_SAY"; rm "$MYONI_TEST_SAY"; }; sleep 0.05; done) &\ncat >/dev/null\nkill $! 2>/dev/null\n`, { mode: 0o755 });
  const r2 = launch(join(copy, basename(electron)), appDir, dir, `${base}/grab`, { SFE_APP_DIR: appDir, MYONI_KBD: '1', MYONI_TEST_SAY: SAY }, PORT2);
  let b, p;
  const say = async (text) => { writeFileSync(SAY + '.t', JSON.stringify({ ev: 'commit', text }) + '\n'); renameSync(SAY + '.t', SAY); await sleep(600); };
  const touch = async (c, sel) => {
    const [x, y] = await evalIn(c, `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.x + 30, r.y + r.height / 2]; })()`);
    await tap(c, x, y);
    await sleep(700);
  };
  const got = async () => (await evalIn(p, 'got.join()'));
  try {
    b = connect((await targets(PORT2)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
    await b.ready;
    await wait(async () => {
      const t = (await (await fetch(`http://127.0.0.1:${PORT2}/json/list`)).json()).find((x) => x.url === base + '/grab' && x.title === 'x');
      if (!t) return false;
      p = connect(t.webSocketDebuggerUrl);
      await p.ready;
      return true;
    }, 20000);
    await sleep(1500);
    await touch(p, '#f');
    await say('InPage');
    check('the page\'s own field gets the typing', /InPage/.test(await got()), await got());
    await evalIn(b, 'openEditor(); true');
    await sleep(700);
    await touch(b, '#addr');
    await evalIn(b, `$('addr').value = ''; true`);
    await say('ForAddress');
    check('the address field keeps the keyboard from a page that asks', !/ForAddress/.test(await got()) && /ForAddress/.test(await evalIn(b, `$('addr').value`)), await got());
    await evalIn(b, `setMode('bar'); true`);
    await sleep(900);
    await say('Early');
    check('... a page gets it back by no event of its own', !/Early/.test(await got()), await got());
    await touch(p, '#f');
    await say('Back');
    check('... but with a touch in its field', /Back/.test(await got()), await got());
    await evalIn(b, `setMode('find'); $('findtext').focus(); true`);
    await sleep(500);
    await touch(b, '#findtext');
    await say('Sought');
    check('find in page keeps it too', !/Sought/.test(await got()), await got());
    await touch(p, '#f');
    await say('Touched');
    check('... until a touch on the page', /Touched/.test(await got()), await got());
    // an ordinary page: refused while the toolbar had the keyboard, it
    // still gets it on the next touch
    await evalIn(b, `setMode('bar'); api.send('nav', { a: 'go', url: '${base}/plain' }); true`);
    await wait(async () => {
      const t = (await (await fetch(`http://127.0.0.1:${PORT2}/json/list`)).json()).find((x) => x.url === base + '/plain');
      if (!t) return false;
      p.close();
      p = connect(t.webSocketDebuggerUrl);
      await p.ready;
      return evalIn(p, 'document.readyState === "complete"');
    }, 20000);
    await sleep(700);
    await touch(p, '#f');
    await evalIn(b, 'openEditor(); true');
    await sleep(700);
    await touch(b, '#addr');
    await evalIn(b, `setMode('bar'); true`);
    await sleep(900);
    await touch(p, '#f');
    await say('Again');
    check('an ordinary field has the keyboard again after the toolbar', /Again/.test(await evalIn(p, 'f.value')), await evalIn(p, 'f.value'));
  } finally {
    try { r2.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  }
}

mkdirSync(join(out, 'config', 'myoni'), { recursive: true });
mkdirSync(join(out, 'logs'), { recursive: true });
writeFileSync(join(out, 'config', 'myoni', 'kbd-trace'), '');
const LOG = join(out, 'logs', 'myoni.log');
writeFileSync(LOG, 'load end url=https://visited.example/\n');
writeFileSync(LOG + '.old', 'load end url=https://visited.example/\n');
const run = launch(electron, appDir, out, `${base}/toggle`, { SFE_APP_DIR: appDir, SFE_LOG: LOG, MYONI_LOG_SITES: '0', MYONI_KBD: '1' }, PORT);
const trace = () => { try { return readFileSync(join(out, 'logs', 'kbd-trace.log'), 'utf8'); } catch (e) { return ''; } };
const wait = async (fn, ms = 6000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
let barC, pageC;
try {
  barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  const page = (js) => evalIn(pageC, js);
  // opens a page, taps its field and types: the trace's lines for it
  async function typed(path, text, then) {
    await evalIn(barC, `setMode('bar'); api.send('nav', { a: 'go', url: '${base}${path}' }); true`);
    const up = await wait(async () => {
      const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.type === 'page' && x.url === base + path);
      if (!t) return false;
      if (pageC) pageC.close();
      pageC = connect(t.webSocketDebuggerUrl);
      await pageC.ready;
      return page('document.readyState === "complete"');
    }, 20000);
    if (!up) throw new Error(`${path} did not load`);
    await sleep(500);
    const from = trace().length;
    await tap(pageC, 100, 40);
    await wait(() => /"op":"focus"/.test(trace().slice(from)), 3000);
    await pageC.send('Input.insertText', { text });
    await sleep(300);
    if (then) {
      await page(then);
      await tap(pageC, 100, 40);
      await sleep(300);
      await pageC.send('Input.insertText', { text: 'More' });
      await sleep(300);
    }
    return trace().slice(from);
  }
  // (the start page first: a navigation before it would be overtaken by it)
  if (!await wait(async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).some((x) => x.type === 'page' && x.url === base + '/toggle' && x.title === 'x'), 20000))
    throw new Error('the start page did not load');
  const plainT = await typed('/plain', 'HelloThere');
  check('an ordinary field: its text for the suggestions', /"kind":"text"[^\n]*HelloThere/.test(plainT), plainT);
  const tog = await typed('/toggle', 'SecretOne', `f.type = 'text'; f.blur(); true`);
  check('a password: told as one', /"kind":"password"/.test(tog), tog);
  check('... shown as text by the page: still one, its text kept', !/SecretOne|"kind":"text"/.test(tog) && await page('f.value.length === 13 && f.value.includes("More")'), tog);
  const shown = await typed('/shown', 'SecretTwo');
  check('shown before it was touched: known by its name', /"kind":"password"/.test(shown) && !/SecretTwo/.test(shown), shown);
  const swap = await typed('/swap', 'SecretThree');
  check('another field put in its place: known by its autocomplete', /"kind":"password"/.test(swap) && !/SecretThree/.test(swap), swap);
  const code = await typed('/code', '493817');
  check('a one-time code: the number pad stays, the code isn\'t told', /"kind":"text","im":"numeric"/.test(code) && !/493817/.test(code), code);
  const likely = await typed('/likely', 'Anything');
  check('names that only look alike: ordinary', /"kind":"text"[^\n]*Anything/.test(likely), likely);
  // a private tab: the address field and the page's, no suggestions, no text
  const before = trace().length;
  await evalIn(barC, `setMode('bar'); api.send('tab', { a: 'newPrivate' }); true`);
  await wait(() => /"op":"focus"/.test(trace().slice(before)), 3000);
  await sleep(500);
  const bar = trace().slice(before);
  check('a private tab\'s address field: no suggestions, no text', /"op":"focus"/.test(bar) && !/"pred":1|"text":/.test(bar), bar);
  const priv = await typed('/plain', 'PrivateWords');
  check('... nor its pages\' fields', /"kind":"text"[^\n]*"pred":0/.test(priv) && !/"pred":1|"op":"focus"[^\n]*"text":/.test(priv), priv);
  const log = run.log().split('\n').filter((l) => l.startsWith('[myoni]')).join('\n');
  check('the log names no site', /load end/.test(log) && !/127\.0\.0\.1|localhost|\/toggle|\/plain/.test(log), (log.match(/.*(127\.0\.0\.1|localhost|\/toggle|\/plain).*/) || [''])[0]);
  check('an older log that did: emptied', !readFileSync(LOG, 'utf8').includes('visited') && !existsSync(LOG + '.old'));
  await grabbed();
} catch (e) {
  check('the test itself', false, e.stack);
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
