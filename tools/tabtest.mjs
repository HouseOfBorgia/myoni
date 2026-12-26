// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// tabtest.mjs -- tabs a page opens (main/tabs.js) on the PC: one for a tap,
// none without, and what the opened site is told: a link from another site
// isn't the user's own typing (SameSite=Strict cookies, Sec-Fetch-Site).
// Two sites: localhost (A) and 127.0.0.1 (B).
//
//   node tools/tabtest.mjs <electron> <app dir> <out dir>
//
// One line per check ("ok" / "FAIL").
import http from 'node:http';
import { sleep, launch, targets, connect, evalIn, tap } from './cdp.mjs';

const [electron, appDir, out] = process.argv.slice(2);
if (!electron || !appDir || !out) {
  console.log('usage: node tools/tabtest.mjs <electron> <app dir> <out dir>');
  process.exit(2);
}
const PORT = Number(process.env.TABTEST_PORT) || 9591;
let good = 0, all = 0;
const check = (name, ok, detail = '') => {
  all++;
  good += ok ? 1 : 0;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`);
};

const seen = {};   // path -> what the request said
const link = (url, rel) => `<body style="margin:0"><a target=_blank ${rel ? `rel="${rel}"` : ''} href="${url}" style="display:block;width:300px;height:140px;background:#ccc">x</a>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), q = u.searchParams;
  const h = req.headers;
  if (u.pathname.startsWith('/to-'))
    seen[u.pathname] = { strict: /strict=1/.test(h.cookie || ''), lax: /lax=1/.test(h.cookie || ''), site: h['sec-fetch-site'] };
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  if (u.pathname === '/set')
    res.setHeader('set-cookie', ['strict=1; SameSite=Strict', 'lax=1; SameSite=Lax']);
  const body = {
    '/link': () => link(q.get('to'), q.get('rel')),
    '/frame': () => `<body style="margin:0"><iframe style="border:0;width:320px;height:200px" src="${q.get('src')}"></iframe>`,
    '/loop': () => `<body style="margin:0"><script>let n=0;setInterval(()=>window.open('/to-loop'+(++n)),400)</script>`,
  }[u.pathname];
  res.end(`<!doctype html><title>${u.pathname}</title><meta name=viewport content="width=device-width">${body ? body() : ''}`);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const A = `http://localhost:${server.address().port}`, B = `http://127.0.0.1:${server.address().port}`;
const linkOn = (site, to, rel = '') => `${site}/link?${new URLSearchParams({ to, rel })}`;

const run = launch(electron, appDir, out, `${B}/set`, { SFE_APP_DIR: appDir }, PORT);
const waitFor = async (fn, ms = 5000) => {
  for (const t0 = Date.now(); ;) {
    let v;
    try { v = await fn(); } catch (e) { v = null; }
    if (v || Date.now() - t0 > ms)
      return v;
    await sleep(80);
  }
};
const barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
await barC.ready;
const bar = (x) => evalIn(barC, x);
const list = async () => (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const tabs = () => bar('st.tabs');
// shows an address in the shown tab, and gives its page
const go = async (url) => {
  await bar(`api.send('nav', ${JSON.stringify({ a: 'go', url })}); true`);
  const t = await waitFor(async () => (await list()).find((x) => x.type === 'page' && x.url === url), 8000);
  if (!t)
    throw new Error(`${url} didn't open`);
  const c = connect(t.webSocketDebuggerUrl);
  await c.ready;
  await sleep(500);
  return c;
};
// a tap on the shown page's link: the new tab's address, then back to one tab
const follow = async (url, path) => {
  const n0 = await tabs();
  const c = await go(url);
  await sleep(700);   // (one tab a second at most)
  await tap(c, 100, 60);
  await waitFor(() => seen[path], 3000);
  await waitFor(() => bar(`st.active.url.endsWith('${path}') && !st.active.loading`), 3000);
  const r = { n: (await tabs()) - n0, url: await bar('st.active.url'), title: await bar('st.active.title') };
  c.close();
  return r;
};
const back = async () => {
  const n = await tabs();
  await bar(`api.send('nav', { a: 'back' }); true`);
  return waitFor(async () => (await tabs()) === n - 1, 3000);
};

let code = 1;
try {
  await waitFor(async () => (await list()).some((t) => t.url === `${B}/set`), 10000);
  await sleep(1200);

  // ---- what the opened site is told
  let r = await follow(linkOn(A, `${B}/to-other`), '/to-other');
  const s = seen['/to-other'] || {};
  check('a link to another site opens in a new tab', r.n === 1 && r.url === `${B}/to-other` && r.title === '/to-other', JSON.stringify(r));
  check('... which isn\'t told that the user typed it', s.strict === false && s.lax === true && s.site === 'cross-site', JSON.stringify(s));
  check('... and Back closes it: no blank page behind it', await back());
  for (const rel of ['', 'noopener noreferrer']) {
    const path = `/to-own${rel ? '2' : ''}`;
    r = await follow(linkOn(B, B + path, rel), path);
    check(`a site's link to itself${rel ? ' (noreferrer)' : ''} keeps the user signed in`, r.n === 1 && !!seen[path] && seen[path].strict, JSON.stringify(seen[path] || r));
    await back();
  }
  r = await follow(`${B}/frame?${new URLSearchParams({ src: linkOn(A, `${B}/to-framed`) })}`, '/to-framed');
  check('a tap in a frame of another site opens its link', r.n === 1, JSON.stringify(r));
  check('... which is told it is from another site, though the page is its own', !!seen['/to-framed'] && !seen['/to-framed'].strict, JSON.stringify(seen['/to-framed'] || {}));
  await back();

  // ---- how many
  let n0 = await tabs();
  let c = await go(`${B}/loop`);
  await sleep(3000);
  check('a page opens no tab without a tap', (await tabs()) === n0, `${(await tabs()) - n0} opened`);
  n0 = await tabs();
  await bar(`st.active.url.endsWith('/loop')`) && await tap(c, 100, 60);
  await sleep(4000);
  check('... and one for a tap, however often it asks', (await tabs()) === n0 + 1, `${(await tabs()) - n0} opened`);
  c.close();

  await sleep(1000);
  c = await go(`${B}/link?${new URLSearchParams({ to: 'data:text/html,<title>fake</title>Sign in' })}`);
  n0 = await tabs();
  await tap(c, 100, 60);
  await sleep(1200);
  check('a page opens no data: page', (await tabs()) === n0, `${(await tabs()) - n0} opened`);
  c.close();
  code = good === all ? 0 : 1;
} catch (e) {
  console.log(`FAIL the test stopped: ${e.stack}`);
  all++;
}
console.log(`${good}/${all} checks passed`);
if (process.env.TABTEST_LOG)
  console.log(run.log());
run.child.kill('SIGKILL');
process.exit(code);
