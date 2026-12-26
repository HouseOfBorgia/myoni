// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// spooftest.mjs -- on the PC: what would mislead the user. A link that never
// loads leaving its address over the old page, a look-alike host cut so that
// the real site is hidden, a second tap answering the next question.
//
//   node tools/spooftest.mjs <electron> <app dir> <out dir>
//
// One line per check. Development only.
import http from 'node:http';
import { join } from 'node:path';
import { sleep, launch, targets, connect, evalIn, tap, shot } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
const PORT = 9561;
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
const END = 'example-attacker.test', HOST = `accounts.google.com.signin.verify.session-check.secure-login-update.${END}`;
const server = http.createServer((q, r) => {
  if (q.url === '/gone') { r.writeHead(204); return r.end(); }
  r.writeHead(200, { 'content-type': 'text/html' });
  r.end('<!doctype html><title>A page of mine</title><meta name=viewport content="width=device-width"><body>' +
    '<a id=l style="display:block;height:80px;font-size:30px" href="http://paypal.com-' + 'account-security-'.repeat(12) + `@${HOST}/x">a link</a>`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://${HOST}:${server.address().port}`;
const run = launch(electron, appDir, out, `${base}/page`, { SFE_APP_DIR: appDir }, PORT, [], ['--host-resolver-rules=MAP *.test 127.0.0.1']);
const wait = async (fn, ms = 8000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
let barC, pageC;
const bar = (js) => evalIn(barC, js), page = (js) => evalIn(pageC, js);
// is the end of the host, the site it is, in sight in an element of sel?
const seen = (sel) => bar(`(() => {
  for (const el of document.querySelectorAll(${JSON.stringify(sel)})) {
    const w = document.createTreeWalker(el, 4);
    for (let n; (n = w.nextNode());) {
      const i = n.data.indexOf(${JSON.stringify(END)});
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i + ${END.length - 1}); r.setEnd(n, i + ${END.length});
      const a = r.getBoundingClientRect(), b = el.getBoundingClientRect();
      return a.width > 0 && a.right <= Math.min(b.right, innerWidth) + 1 && a.left >= b.left - 1 ? 'seen' : 'cut off';
    }
  }
  return 'not there';
})()`);
const shows = async (name, sel, pic) => {
  await sleep(700);
  const s = await seen(sel);
  await shot(barC, join(out, pic + '.png'), true);
  check(name, s === 'seen', s);
};
const tapOn = async (c, sel) => {
  const [x, y] = await evalIn(c, `(() => { const r = document.querySelector('${sel}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await tap(c, x, y);
};
try {
  barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await wait(async () => {
    const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.url === base + '/page');
    if (!t) return false;
    pageC = connect(t.webSocketDebuggerUrl);
    await pageC.ready;
    return page('document.readyState === "complete"');
  }, 20000);
  await sleep(1500);
  await shows('the address field shows the end of a long host', '#host', 'address');

  // ---- an address that answers with nothing: the page and its address stay
  const other = `http://other.test:${server.address().port}/gone`;
  await bar(`api.send('nav', { a: 'go', url: '${other}' }); true`);
  await sleep(1500);
  const host = await bar(`$('host').textContent`);
  check('a link that never loads leaves the page its own address', host === HOST && await page('location.href') === base + '/page', host);

  await bar(`openEditor(); true`);
  await sleep(500);
  await bar(`$('addr').value = 'attacker'; $('addr').dispatchEvent(new Event('input')); true`);
  await shows('... a suggestion', '.suggest .sub, .suggest .sub *', 'suggest');
  await bar(`setMode('bar'); openPanel('history'); true`);
  await shows('... a history row', '.rowsub, .rowsub *', 'history');
  await bar(`$('tabsbtn').click(); true`);
  await shows('... a tab\'s cover', '.csite, .csite *', 'grid');
  await bar(`setMode('bar'); true`);
  await sleep(900);

  // ---- a question that takes another's place under the finger
  page(`setTimeout(() => { alert('one'); window.said = confirm('two'); }, 0); true`);
  await wait(() => bar(`mode === 'prompt'`));
  await sleep(700);
  await shot(barC, join(out, 'dialog.png'), true);
  check('a dialog\'s title has all of a long host on screen', await bar(`$('prompttitle').scrollWidth <= $('prompttitle').clientWidth`), 'it runs off the edge');
  await tapOn(barC, '#promptyes');
  await sleep(300);
  await tapOn(barC, '#promptyes');
  await sleep(700);
  const still = await bar(`mode === 'prompt' && $('prompttext').textContent.includes('two')`);
  check('a second tap does not answer the next question', !!still, 'the second question is gone');
  await tapOn(barC, '#promptyes');
  await sleep(900);
  check('... which takes a tap of its own', await bar(`mode !== 'prompt'`) && await page('window.said') === true, String(await page('window.said')));

  await bar(`api.send('nav', { a: 'go', url: '${base}/page' }); true`);
  await wait(async () => {
    const t = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((x) => x.url === base + '/page');
    if (!t) return false;
    pageC.close();
    pageC = connect(t.webSocketDebuggerUrl);
    await pageC.ready;
    return page('document.readyState === "complete"');
  });
  await sleep(1000);

  // ---- the link menu: a name before the host that reads as another site
  const [x, y] = await page(`(() => { const r = l.getBoundingClientRect(); return [r.x + 30, r.y + r.height / 2]; })()`);
  await pageC.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(1200);
  await pageC.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(() => bar(`mode === 'context'`), 4000);
  const shown = await bar(`$('ctxsub').textContent`);
  check('the link menu leaves out a user name before the host', shown.startsWith(`http://${HOST}`), shown.slice(0, 120));
} catch (e) {
  check('the test itself', false, e.stack);
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
