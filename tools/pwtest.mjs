// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// pwtest.mjs -- passwords in Myoni on the PC (main/passwords.js,
// shared/logins.js, ui/passwords.js): set up, saving after a login, filling,
// locking, and pages that try to get what they shouldn't. The vault alone:
// tools/vaulttest.mjs.
//
//   node tools/pwtest.mjs <electron> <app dir> <out dir> [1|2]
//
// Its two halves run side by side, each in its own profile.
//
// One line per check. Development only.
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, statSync, rmSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { sleep, launch, targets, connect, evalIn, tap, shot } from './cdp.mjs';

const [electron, appDir, outAll, part] = process.argv.slice(2);
if (!part) {
  const ends = await Promise.all(['1', '2'].map((k) => new Promise((r) => {
    let s = '';
    const c = spawn(process.execPath, [process.argv[1], electron, appDir, outAll, k]);
    c.stdout.on('data', (d) => { s += d; });
    c.stderr.on('data', (d) => { s += d; });
    c.on('exit', (code) => { process.stdout.write(s); r(code); });
  })));
  process.exit(ends.some(Boolean) ? 1 : 0);
}
const out = join(outAll, `part${part}`), PORT = part === '1' ? 9471 : 9472;
mkdirSync(join(out, 'Downloads'), { recursive: true });
let n = 0, bad = 0;
const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
const PW = 'MaRkEr-pa55word', MASTER = 'MaStErMaRkEr four words';

const css = 'position:absolute;left:20px;width:300px;height:44px;font-size:18px;';
const form = (act = '/in', x = '') => `<form action="${act}" method="post">${x}<input id=u name=user style="${css}top:20px"><input id=p type=password name=pass style="${css}top:80px"><button id=b style="${css}top:140px">Sign in</button></form>`;
let inOK = true, P = 0;
const posts = [];
const server = http.createServer((q, r) => {
  const p = new URL(q.url, 'http://x').pathname;
  let body = '';
  q.on('data', (d) => { body += d; });
  q.on('end', () => {
    const h = (s, code = 200, more = {}) => { r.writeHead(code, { 'content-type': 'text/html; charset=utf-8', ...more }); r.end(`<!doctype html><title>${p}</title><body>${s}`); };
    if (p === '/in') { posts.push(body); return h('', 303, { location: inOK ? '/home' : '/login?failed' }); }
    if (p === '/login') return h(form());
    if (p === '/home') return h('<p>Welcome</p>');
    if (p === '/spa') return h(`<div id=box><input id=u autocomplete=username style="${css}top:20px"><input id=p type=password style="${css}top:80px"><div role=button id=b style="${css}top:140px;background:#ccc">Go</div></div><script>window.seen=[];for(const i of document.querySelectorAll('input'))i.addEventListener('input',()=>seen.push(i.id));b.onclick=()=>setTimeout(()=>box.remove(),300)</script>`);
    if (p === '/new') return h(`<form action=/in method=post><input id=u name=user style="${css}top:20px"><input id=p type=password name=pass style="${css}top:80px"><input id=p2 type=password style="${css}top:140px"><button id=b style="${css}top:200px">Join</button></form>`);
    if (p === '/step') return h(`<form action=/step2><input id=u name=x autocomplete="username webauthn" style="${css}top:20px"><button id=b style="${css}top:140px">Next</button></form>`);
    if (p === '/step2') return h(`<form action=/in method=post><input id=p type=password name=pass style="${css}top:80px"><button id=b style="${css}top:140px">Sign in</button></form>`);
    if (p === '/hidden') return h(`<form><input id=u name=user><input id=p type=password style="opacity:0"><input id=q type=password style="position:absolute;left:-900px"><input type=password style="width:1px;height:1px;border:0;padding:0"></form>`);
    if (p === '/other') return h(`<iframe src="http://localhost:${P}/login" width=400 height=300></iframe>`);
    if (p === '/own') return h(`<iframe src="/login" width=400 height=300></iframe>`);
    if (p === '/sand') return h(`<iframe sandbox="allow-scripts allow-forms" src="/login" width=400 height=300></iframe>`);
    if (p === '/fake') return h(form('/in') + `<script>setInterval(()=>{b.click();document.querySelector('form').dispatchEvent(new Event('submit',{bubbles:true}));p.value='fake'+Math.random()},200)</script>`);
    if (p === '/plain') return h(form('http://plain.example/in'));
    if (p === '/plain2') return h(form('/in').replace('<button', '<button formaction="http://plain.example/in"'));
    if (p === '/plain3') return h(form('/in', '<input type=image alt=x formaction="http://plain.example/in">'));
    if (p === '/named') return h(form('/in', '<input type=hidden name=elements><input type=hidden name=getAttribute><input type=hidden name=action><input type=hidden name=isConnected>'));
    // Reddit's way: each field in a component of its own, no form, the button in another
    if (p === '/parts') return h(`<x-f data-n=u data-a="username webauthn" data-t=text data-y=20></x-f><x-f data-n=p data-a=current-password data-t=password data-y=80></x-f><x-f data-n=o data-a=one-time-code data-t=tel data-y=-900></x-f><button id=b style="${css}top:140px">Log in</button><script>customElements.define('x-f',class extends HTMLElement{connectedCallback(){const d=this.dataset;this.attachShadow({mode:'open'}).innerHTML='<input autocomplete="'+d.a+'" type='+d.t+' style="position:absolute;left:20px;width:300px;height:44px;top:'+d.y+'px">';window[d.n]=this.shadowRoot.firstChild}});b.onclick=()=>setTimeout(()=>{location='/home'},200)</script>`);
    // Netflix's: the name first, unmarked; the password's field there, unseen
    if (p === '/early') return h(`<form action=/step2><input id=u name=userLoginId autocomplete=email style="${css}top:20px"><input type=password name=password style="opacity:0;position:absolute;top:300px"><button id=b style="${css}top:140px">Continue</button></form>`);
    if (p === '/letter') return h(`<form action=/x><input id=u name=email autocomplete=email style="${css}top:20px"><button id=b style="${css}top:140px">Subscribe</button></form>`);
    if (p === '/tamper') return h(`<script>window.got=[];const d=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value');Object.defineProperty(HTMLInputElement.prototype,'value',{get(){return d.get.call(this)},set(v){got.push('set '+v);d.set.call(this,v)}});Document.prototype.querySelectorAll=function(){got.push('qsa');return []};Element.prototype.checkVisibility=()=>{got.push('cv');return true}</script>` + form());
    h('');
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
P = server.address().port;
const base = `http://127.0.0.1:${P}`;
// A copy of Electron (links) with a stand-in sfoshelper beside it, which says
// the screen locked once the test makes a file; and a runtime folder of the
// test's own, where lipstick's word of the window is written.
const rt = join(out, 'rt'), copy = join(out, 'electron'), LOCKED = join(out, 'screen-locked');
rmSync(rt, { recursive: true, force: true });
rmSync(copy, { recursive: true, force: true });
rmSync(LOCKED, { force: true });
mkdirSync(rt, { mode: 0o700 });
try { execFileSync('cp', ['-al', dirname(electron), copy], { stdio: 'ignore' }); } catch (e) { rmSync(copy, { recursive: true, force: true }); execFileSync('cp', ['-a', dirname(electron), copy]); }
rmSync(join(copy, 'sfoshelper'), { force: true });
writeFileSync(join(copy, 'sfoshelper'), `#!/bin/sh\n(while [ ! -e "$MYONI_TEST_LOCKED" ]; do sleep 0.1; done; echo '{"ev":"screen-locked"}') &\ncat >/dev/null\nkill $! 2>/dev/null\n`, { mode: 0o755 });
const run = launch(join(copy, basename(electron)), appDir, out, `${base}/login`, { SFE_APP_DIR: appDir, XDG_RUNTIME_DIR: rt, MYONI_TEST_LOCKED: LOCKED }, PORT);
const lipstick = (v) => writeFileSync(join(rt, `sfe-cover-${run.child.pid}`, 'app-visible'), v);
let barC, pageC, made = '';
const list = async () => (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json());
const wait = async (fn, ms = 6000) => { for (const t0 = Date.now(); ;) { let v; try { v = await fn(); } catch (e) { v = null; } if (v || Date.now() - t0 > ms) return v; await sleep(100); } };
const bar = (js) => evalIn(barC, js);
const page = (js) => evalIn(pageC, js);
async function use(path) {   // the shown page's DevTools, once it is up
  await wait(async () => {
    const t = (await list()).find((x) => x.type === 'page' && x.url.startsWith(base + path));
    if (!t) return false;
    if (pageC) pageC.close();
    pageC = connect(t.webSocketDebuggerUrl);
    await pageC.ready;
    return page('document.readyState === "complete"');
  });
}
async function go(path) {
  await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${base}${path}' }); true`);
  await use(path);
  await sleep(700);
}
const title = () => bar(`mode === 'panel' ? $('paneltitle').textContent : mode`);
const text = () => bar(`$('panelbody').innerText`);
const row = async (t) => (await wait(() => bar(`(() => { const r = [...document.querySelectorAll('#panelbody .row')].find((x) => x.querySelector('.rowtitle').textContent === ${JSON.stringify(t)}); if (!r) return false; r.querySelector('.rowtext').click(); return true; })()`)));
const type = (...v) => bar(`(() => { const f = [...document.querySelectorAll('#panelbody .dlgfield')]; ${JSON.stringify(v)}.forEach((x, i) => { f[i].value = x; }); return f.length; })()`);
const at = (t) => wait(async () => (await title()) === t);
const key = (want = true) => wait(async () => (await bar(`getComputedStyle($('pwbtn')).display !== 'none'`)) === want, 5000);
const tapKey = async () => { await key(); await bar(`$('pwbtn').click(); true`); };
const asked = (ms) => wait(() => bar(`mode === 'prompt' ? $('prompttext').textContent : ''`), ms);
async function sign(user, pass, extra = []) {
  for (const [id, v] of [['u', user], ['p', pass], ...extra]) {
    if (v === null) continue;
    await page(`(() => { const f = document.getElementById('${id}') || window['${id}']; f.value = ''; f.focus(); return true; })()`);
    await pageC.send('Input.insertText', { text: v });
  }
  const [x, y] = await page(`(() => { const r = b.getBoundingClientRect(); return [r.x + 50, r.y + 20]; })()`);
  await tap(pageC, x, y);
}
const unlock = async (then) => { await at('Unlock passwords'); await type(MASTER); await row('Unlock'); return at(then); };

try {
  const l = await targets(PORT);
  barC = connect(l.find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  await barC.ready;
  await use('/login');
  await sleep(1000);
  check('nothing at all before it is set up', await key(false) && !existsSync(join(out, 'config')) || !(await bar('st.active.pw')));

  await bar(`openPanel('settings'); true`);
  await row('Set up passwords');
  await at('Passwords');
  await type('short', 'short');
  await row('Create');
  check('a short master password is refused', !!(await wait(async () => /at least 10/.test(await bar(`[...document.querySelectorAll('#panelbody .bad')].map((x) => x.textContent).join()`)))));
  await type(MASTER, MASTER);
  await row('Create');
  check('set up: the list opens', !!(await wait(async () => /No logins yet/.test(await text()))));
  await shot(barC, join(out, 'list.png'), true);
  await bar(`setMode('bar'); true`);
  check('the key shows on a login form, already open pages too', !!(await key()));

  if (part === '1') {
  // saving
  await sign('mari', PW);
  await use('/home');
  const q1 = await asked();
  check('after a login: asked to save it', /Save this login \(mari\)/.test(q1 || ''), String(q1));
  check('the question has no password in it', !(await bar('document.body.innerHTML')).includes(PW));
  await shot(barC, join(out, 'ask.png'), true);
  await bar(`answer(true); true`);
  await go('/login');
  inOK = false;
  await sign('mari', 'typo');
  check('a login that failed: not asked', !(await asked(4000)));
  inOK = true;
  await go('/login');
  await sign('mari', PW);
  check('the same login again: not asked', !(await asked(4000)));

  // filling
  await go('/login');
  await sleep(500);
  check('nothing filled by itself', await page('u.value + p.value') === '');
  await tapKey();
  await at('Fill a login');
  await wait(async () => /mari/.test(await text()));
  await shot(barC, join(out, 'pick.png'), true);
  check('the picker shows no password', !(await bar('document.body.innerHTML')).includes(PW));
  await row('mari');
  check('picked: filled, not sent', !!(await wait(async () => await page('u.value + "|" + p.value') === `mari|${PW}`)) && posts.length === 3, `${await page('u.value')} ${posts.length}`);

  // a changed password
  await sign('mari', PW + '2');
  await use('/home');
  const q2 = await asked();
  check('a changed password: asked to change it', /Change the saved password of mari/.test(q2 || ''), String(q2));
  await bar(`answer(true); true`);
  await go('/spa');
  await tapKey();
  await row('mari');
  check('a page of scripts: filled, its scripts hear it', !!(await wait(async () => await page('p.value + seen') === `${PW}2u,p`)), await page('p.value + seen'));
  await sign('eero', 'eero-secret');
  const q3 = await asked();
  check('signed in without a new page: asked', /\(eero\)/.test(q3 || ''), String(q3));
  await bar(`answer(false); true`);

  // sign-up, two steps
  await go('/new');
  await tapKey();
  await row('New password');
  made = await wait(() => page('p.value'));
  check('sign-up: a new password in both fields', (made || '').length === 20 && made === await page('p2.value'), String(made));
  await sign('uusi', null);
  await use('/home');
  await asked();
  await bar(`answer(true); true`);
  await go('/step');
  await sign('kaksi', null);
  await use('/step2');
  await sleep(700);
  await sign(null, 'two-step-secret').catch(() => {});
  const q4 = await asked();
  check('a two-step login: the name from its first page', /\(kaksi\)/.test(q4 || ''), String(q4));
  await bar(`answer(false); true`);
  // a name given on one site, a password on another, both without a domain
  // of their own (localhost, an address)
  await go('/step');
  await sign('toinen', null);
  await use('/step2');
  await bar(`setMode('bar'); api.send('nav', { a: 'go', url: 'http://localhost:${P}/step2' }); true`);
  await wait(async () => {
    const t = (await list()).find((x) => x.type === 'page' && x.url === `http://localhost:${P}/step2`);
    if (!t) return false;
    pageC.close();
    pageC = connect(t.webSocketDebuggerUrl);
    await pageC.ready;
    return page('document.readyState === "complete"');
  });
  await sleep(700);
  await sign(null, 'another-secret').catch(() => {});
  const q5 = await asked();
  check('... but never from another site', !!q5 && !/toinen/.test(q5), String(q5));
  await bar(`answer(false); true`);

  } else {
  await bar(`api.invoke('pw', { op: 'add', origin: '${base}', username: 'mari', password: '${PW}' })`);
  // pages that shouldn't get anything
  await go('/hidden');
  await tapKey();
  await row('mari');
  check('hidden, moved away and tiny password fields: never filled, only the name', !!(await wait(async () => await page('u.value') === 'mari')) &&
    await page(`[...document.querySelectorAll('[type=password]')].map((x) => x.value).join('')`) === '');
  await go('/other');
  check('another site\'s frame: no key', !!(await key(false)));
  await go('/sand');
  check('a sandboxed frame: no key', !!(await key(false)));
  await go('/own');
  check('the site\'s own frame: the key', !!(await key()));
  await go('/plain');
  check('a form that sends to plain http: no key', !!(await key(false)));
  await go('/plain2');
  check('... nor a button that does', !!(await key(false)));
  await go('/plain3');
  check('... nor a picture that is one', !!(await key(false)));
  await go('/named');
  await tapKey();
  await row('mari');
  check('fields named like a form\'s own properties: filled all the same', !!(await wait(async () => await page('p.value') === PW)));
  await sign('nimi', 'named-secret');
  await use('/home');
  const qn = await asked();
  check('... and asked to save', /\(nimi\)/.test(qn || ''), String(qn));
  await bar(`answer(true); true`);
  await sleep(500);
  // fields in components of their own (Reddit), a first page that doesn't say (Netflix)
  await go('/parts');
  check('each field in a component of its own: the key, before any tap', !!(await key()));
  await tapKey();
  await row('mari');
  check('... filled, and only the two', !!(await wait(async () => await page('u.value + "|" + p.value + "|" + o.value') === `mari|${PW}|`)), await page('u.value + "|" + p.value + "|" + o.value'));
  await go('/parts');
  await sign('osa', 'parts-secret');
  await use('/home');
  const qo = await asked();
  check('... and asked to save, with its name', /\(osa\)/.test(qo || ''), String(qo));
  await bar(`answer(true); true`);
  await sleep(500);
  await go('/early');
  await tapKey();
  await row('mari');
  check('the name first, the password\'s field unseen: only the name filled', !!(await wait(async () => await page('u.value') === 'mari')) && await page(`document.querySelector('[type=password]').value`) === '');
  await go('/letter');
  check('a newsletter\'s email field: no key', !!(await key(false)));
  await go('/tamper');
  await tapKey();
  await row('mari');
  await wait(async () => (await page('p.value')).length > 0);
  check('a page that changed its built-ins: they see nothing of ours', await page('JSON.stringify(got)') === '[]', await page('JSON.stringify(got)'));
  await go('/fake');
  check('made-up taps and submits: not asked', !(await asked(3000)));

  // the page changes between the picker and the pick
  await go('/login');
  await tapKey();
  await at('Fill a login');
  await wait(async () => /mari/.test(await text()));
  const id = await bar(`api.invoke('pw', { op: 'list' }).then((r) => r.r[0].id)`);
  await page(`location.href = 'http://localhost:${P}/login'; true`);
  await sleep(1500);
  const moved = await bar(`api.invoke('pw', { op: 'fill', id: '${id}' }).then((r) => r.error)`);
  check('the page left for another site: refused, the picker gone', moved === 'moved' && await title() === 'bar', `${moved} ${await title()}`);
  const other = await bar(`api.invoke('pw', { op: 'pick' }).then((r) => r.r)`);
  check('... and the other site gets none offered', other && other.mine.length === 0 && other.near.length === 0, JSON.stringify(other));
  check('... nor given one asked for by its number', await bar(`api.invoke('pw', { op: 'fill', id: '${id}', link: true }).then((r) => r.error)`) === 'site');

  // CSV out, locked, unlocked
  await bar(`pwOpen('export', null, true); true`);
  await at('Export passwords');
  await type('not the master');
  await row('Write the file');
  check('export: not without the master password', !!(await wait(async () => /Wrong/.test(await text()))) && !readdirSync(join(out, 'Downloads')).length);
  await type(MASTER);
  await row('Write the file');
  const csv = await wait(() => readdirSync(join(out, 'Downloads')).find((f) => f.endsWith('.csv')));
  check('export: written, the owner\'s only', !!csv && (statSync(join(out, 'Downloads', csv)).mode & 0o777) === 0o600 && readFileSync(join(out, 'Downloads', csv), 'utf8').includes(PW));
  writeFileSync(join(out, 'Downloads', 'firefox.csv'), `url,username,password\n${base},mari,from-firefox\nhttps://uusi.example,liisa,x1\n`);
  await sleep(300);
  await row('Delete the file from the phone');
  check('export: deleted when asked', !!(await wait(() => !existsSync(join(out, 'Downloads', csv)))));
  await at('Passwords');
  await row('Import a CSV file');
  await at('Choose a file');
  await row('firefox.csv');
  await at('Import passwords');
  await wait(async () => /new login/.test(await text()));
  await shot(barC, join(out, 'import.png'), true);
  check('import: first what it will do', /1 new login\n1 with a newer password/.test(await text()), await text());
  await row('Import');
  check('import: done', !!(await wait(async () => /1 added, 1 changed/.test(await text()))), await text());
  await row('Delete the file from the phone');
  await wait(() => !existsSync(join(out, 'Downloads', 'firefox.csv')));
  await at('Passwords');
  await row('uusi.example');
  await at('Login');
  await row('Show the password');
  check('a login\'s password shown when asked', !!(await wait(async () => /x1/.test(await text()))));
  lipstick('0');
  check('Myoni in the background: the shown password goes', !!(await wait(async () => !/x1/.test(await bar(`$('panelbody').textContent`)), 4000)));
  lipstick('1');
  await sleep(500);
  await row('Show the password');
  await wait(async () => /x1/.test(await text()));
  writeFileSync(LOCKED, '');
  check('the screen locks: the passwords too', !!(await wait(async () => await title() === 'Unlock passwords', 4000)) &&
    await bar(`api.invoke('pw', { op: 'list' }).then((r) => r.error)`) === 'locked' && !/x1/.test(await bar(`$('panelbody').textContent`)), await title());
  await type(MASTER);
  await row('Unlock');
  await bar(`panelBack(); true`);
  await at('Passwords');
  await row('Lock now');
  await at('bar');
  await sleep(400);
  check('left: nothing of it stays in the toolbar\'s page', !/x1|liisa/.test(await bar(`$('panelbody').textContent`)));
  check('locked: nothing answered', await bar(`api.invoke('pw', { op: 'list' }).then((r) => r.error)`) === 'locked');
  await go('/login');
  await tapKey();
  check('locked: the master password first, then the picker', await unlock('Fill a login'));
  await row('mari');
  check('... and filled with the imported password', !!(await wait(async () => await page('p.value') === 'from-firefox')));
  await bar(`api.invoke('pw', { op: 'lock' })`);
  await sign('locked', 'typed-while-locked');
  await use('/home');
  await asked();
  await bar(`answer(true); true`);
  await at('Unlock passwords');
  await type('wrong wrong wrong');
  await row('Unlock');
  check('a wrong master password says so', !!(await wait(async () => /Wrong/.test(await text()))));
  await type(MASTER);
  await row('Unlock');
  await at('bar');
  check('saved after unlocking', (await bar(`api.invoke('pw', { op: 'list' }).then((r) => JSON.stringify(r.r))`)).includes('"locked"'));
  await bar(`api.invoke('pw', { op: 'lock' })`);
  const tries = await bar(`(async () => { const o = []; for (let i = 0; i < 5; i++) o.push((await api.invoke('pw', { op: 'unlock', master: 'guess guess ' + i })).error); return o.join(); })()`);
  check('wrong tries have to wait', tries === 'wrong,wrong,wrong,wait,wait', tries);

  // web apps are parked: not in the menu, nothing written, the message does nothing
  await bar(`api.send('menu', { a: 'webapp' }); true`);
  await sleep(1500);
  const menu = await bar(`buildMenu(); $('menu').textContent`);
  const apps = join(out, '.local', 'share', 'applications');
  check('no Add to App Grid', /Find in page/.test(menu) && !/App Grid/.test(menu) && !(existsSync(apps) && readdirSync(apps).some((f) => /^myoni-(app|url)/.test(f))), menu.slice(0, 200));

  // a private tab
  await bar(`api.send('tab', { a: 'newPrivate' }); true`);
  await sleep(800);
  await go('/login');
  await sign('priv', 'private-secret');
  check('a private tab: never asked', !(await asked(4000)));

  }
  // not written anywhere
  await bar(`setTimeout(() => api.send('menu', { a: 'quit' }), 100); true`);
  await wait(() => run.child.exitCode !== null || run.child.signalCode !== null, 6000);
  const hits = [];
  const secrets = [PW, MASTER, 'from-firefox', 'typed-while-locked', 'eero-secret', 'private-secret', 'two-step-secret', 'parts-secret', 'named-secret', made || PW].flatMap((s) => [Buffer.from(s), Buffer.from(s, 'utf16le')]);
  const walk = (d) => { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else if (f.isFile()) { const b = readFileSync(p); if (secrets.some((s) => b.includes(s))) hits.push(p); } } };
  walk(out);
  check('no password in the profile, the caches or any file', hits.length === 0, hits.join(' '));
  check('... nor in the log', !secrets.some((s) => run.log().includes(s.toString())) && !/mari|eero|uusi/.test(run.log().replace(/load end.*/g, '')));
} catch (e) {
  check('the test itself', false, e.stack);
} finally {
  try { run.child.kill('SIGKILL'); } catch (e) { /* gone */ }
  server.close();
  writeFileSync(join(out, 'myoni.log.txt'), run.log().split(PW).join('***'));
  console.log(`${n - bad}/${n} checks passed`);
  process.exit(bad ? 1 : 0);
}
