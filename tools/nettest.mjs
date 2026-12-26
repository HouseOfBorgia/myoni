// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// nettest.mjs -- on the PC: every name Myoni looks up and every connection it
// opens, in a network of its own (a user namespace: no real network in it).
// A made-up DNS answers every name with this machine, so idle and browsing
// runs show what Myoni reaches by itself; then the same with encrypted DNS
// on, where no name but the DNS server's may be asked in the clear.
//
//   node tools/nettest.mjs <electron> <app dir> <out dir>
//
// Needs unprivileged user namespaces, ip and tcpdump. About 4 minutes (the
// ad blocker fetches old lists a minute after a start). Development only.
import http from 'node:http';
import net from 'node:net';
import dgram from 'node:dgram';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, chmodSync, cpSync, readdirSync, utimesSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';

const [electron, appDir, out, inner] = process.argv.slice(2);
if (!inner) {
  const c = spawn('unshare', ['-rnm', process.execPath, process.argv[1], electron, resolve(appDir), resolve(out), 'inner'], { stdio: 'inherit' });
  c.on('exit', (code) => process.exit(code ?? 1));
} else {
  await run();
}

// The server name in a TLS ClientHello.
function sni(d) {
  try {
    let i = 5 + 4 + 2 + 32;             // record, handshake, version, random
    i += 1 + d[i];                      // session id
    i += 2 + d.readUInt16BE(i);         // cipher suites
    i += 1 + d[i];                      // compression
    const end = i + 2 + d.readUInt16BE(i);
    for (i += 2; i < end; i += 4 + d.readUInt16BE(i + 2))
      if (d.readUInt16BE(i) === 0)      // server_name: list, type, length, name
        return d.subarray(i + 9, i + 9 + d.readUInt16BE(i + 7)).toString();
    return '(no name)';
  } catch (e) {
    return '(not TLS)';
  }
}

async function run() {
  const sh = (...a) => execFileSync(a[0], a.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
  mkdirSync(out, { recursive: true });
  // the network: loopback and a dummy that leads nowhere, watched
  sh('ip', 'link', 'set', 'lo', 'up');
  sh('ip', 'link', 'add', 'dummy0', 'type', 'dummy');
  sh('ip', 'addr', 'add', '10.9.0.1/24', 'dev', 'dummy0');
  sh('ip', 'link', 'set', 'dummy0', 'up');
  sh('ip', 'route', 'add', 'default', 'via', '10.9.0.2');
  // names only through the made-up DNS (not the system's resolver service)
  sh('mount', '-t', 'tmpfs', 'none', '/run/systemd/resolve');
  writeFileSync('/run/systemd/resolve/stub-resolv.conf', 'nameserver 127.0.0.1\n');
  writeFileSync('/run/systemd/resolve/resolv.conf', 'nameserver 127.0.0.1\n');
  writeFileSync(join(out, 'nsswitch.conf'), 'hosts: files dns\npasswd: files\ngroup: files\n');
  writeFileSync(join(out, 'resolv.conf'), 'nameserver 127.0.0.1\n');
  sh('mount', '--bind', join(out, 'nsswitch.conf'), '/etc/nsswitch.conf');
  try { sh('mount', '--bind', join(out, 'resolv.conf'), '/etc/resolv.conf'); } catch (e) { /* a link into the tmpfs */ }

  let seen = [];   // { kind, what }
  const note = (kind, what) => seen.push({ kind, what });
  const dns = dgram.createSocket('udp4');
  dns.on('message', (m, from) => {
    let i = 12, labels = [];
    while (m[i]) { labels.push(m.subarray(i + 1, i + 1 + m[i]).toString()); i += m[i] + 1; }
    const type = m.readUInt16BE(i + 1), name = labels.join('.').toLowerCase();
    note('dns', name);
    const head = Buffer.from(m.subarray(0, 2)), q = m.subarray(12, i + 5), A = type === 1;
    const reply = Buffer.concat([head, Buffer.from([0x81, 0x80, 0, 1, 0, A ? 1 : 0, 0, 0, 0, 0]), q,
      A ? Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 127, 0, 0, 2]) : Buffer.alloc(0)]);
    dns.send(reply, from.port, from.address);
  });
  await new Promise((r) => dns.bind(53, '127.0.0.1', r));
  const cookies = [];
  const web = http.createServer((q, r) => {
    const host = String(q.headers.host || '').split(':')[0];
    note('http', host);
    cookies.push({ host, path: q.url, cookie: q.headers.cookie || '' });
    r.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `k=${q.url.includes('priv') ? 'fromprivate' : 'fromnormal'}; Max-Age=600` });
    r.end(`<!doctype html><title>t</title><body><img src="http://third.test/i.png"><a href="http://linked.test/">x</a>`);
  });
  await new Promise((r) => web.listen(80, '0.0.0.0', r));
  const tls = net.createServer((s) => {
    s.on('error', () => {});
    s.once('data', (d) => {
      note('tls', sni(d));
      s.destroy();
    });
  });
  await new Promise((r) => tls.listen(443, '0.0.0.0', r));
  const dump = spawn('tcpdump', ['-Z', 'root', '-i', 'dummy0', '-nn', '-l', 'ip or ip6'], { stdio: ['ignore', 'pipe', 'ignore'] });
  dump.stdout.on('data', (d) => {
    for (const line of String(d).split('\n')) {
      const m = / > ([0-9a-f.:]+)[.](\d+): /.exec(line);
      if (m && !/^(ff0|224\.|239\.|fe80)/.test(m[1])) note('packet', `${m[1]}:${m[2]}`);
    }
  });

  let n = 0, bad = 0;
  const check = (name, ok, detail = '') => { n++; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ': ' + detail}`); };
  const names = () => [...new Set(seen.map((x) => `${x.kind} ${x.what}`))].sort();
  const LISTS = /^(easylist\.to|ublockorigin\.github\.io|pgl\.yoyo\.org|filters\.adtidy\.org|secure\.fanboy\.co\.nz)$/;
  const unexpected = (allowed) => names().filter((x) => !allowed.test(x.split(' ')[1]));

  // a copy whose lists are old, so that they are fetched again
  const copy = join(out, 'copy');
  cpSync(appDir, join(copy, 'app'), { recursive: true, verbatimSymlinks: true });
  cpSync(join(appDir, '..', 'runtime'), join(copy, 'runtime'), { recursive: true });
  const old = new Date(Date.now() - 30 * 864e5);
  for (const f of readdirSync(join(copy, 'app', 'adblock'))) utimesSync(join(copy, 'app', 'adblock', f), old, old);
  const wrap = join(out, 'electron.sh');
  writeFileSync(wrap, `#!/bin/sh\nexec unshare --user --map-user=1000 --map-group=1000 "${electron}" "$@"\n`);
  chmodSync(wrap, 0o755);

  const PORT = 9521;
  let app, barC;
  const bar = (js) => evalIn(barC, js);
  const home = join(out, 'home');
  async function start() {
    app = launch(wrap, join(copy, 'app'), home, 'about:blank', { SFE_APP_DIR: join(copy, 'app') }, PORT);
    barC = connect((await targets(PORT)).find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
    await barC.ready;
  }
  async function stop() {
    await bar(`setTimeout(() => api.send('menu', { a: 'quit' }), 100); true`);
    for (let i = 0; i < 80 && app.child.exitCode === null && app.child.signalCode === null; i++) await sleep(100);
    app.child.kill('SIGKILL');
  }
  const go = async (u) => { await bar(`setMode('bar'); api.send('nav', { a: 'go', url: '${u}' }); true`); await sleep(2500); };

  try {
    await start();
    await sleep(95000);
    check('idle: only the filter lists\' own servers', !unexpected(LISTS).length, unexpected(LISTS).join(', '));
    check('... and the lists were asked for (the watching works)', seen.some((x) => x.what === 'easylist.to'), names().join(', '));
    console.log('     seen idle:', names().join(', '));

    seen = [];
    await go('http://site-a.test/normal');
    await bar(`api.send('tab', { a: 'newPrivate' }); true`);
    await sleep(500);
    await go('http://site-a.test/priv');
    await go('http://site-a.test/priv2');
    await bar(`api.send('tab', { a: 'close' }); true`);
    await sleep(500);
    await go('http://site-a.test/normal2');
    // (linked.test: a link on the page, not followed)
    const sites = /^(site-a\.test|third\.test|127\.0\.0\.2)$/;
    check('browsing: only the sites\' own servers', !unexpected(new RegExp(`${sites.source}|${LISTS.source}`)).length, unexpected(new RegExp(`${sites.source}|${LISTS.source}`)).join(', '));
    console.log('     seen browsing:', names().join(', '));
    const got = (p) => cookies.find((c) => c.host === 'site-a.test' && c.path === p);
    check('private tabs share no cookies, either way', got('/priv') && got('/priv').cookie === '' && /fromprivate/.test(got('/priv2').cookie) && /fromnormal/.test(got('/normal2').cookie) && !/fromprivate/.test(got('/normal2').cookie),
      JSON.stringify([got('/priv'), got('/priv2'), got('/normal2')]));

    // encrypted DNS: a fresh start with it on, the lists old again
    await bar(`api.send('do', { a: 'set', key: 'dns', value: 'quad9' }); true`);
    await sleep(500);
    await stop();
    rmSync(join(home, 'config', 'myoni', 'adblock-8'), { recursive: true, force: true });
    seen = [];
    await start();
    await sleep(95000);
    await go('http://site-b.test/x');
    await go('site-c.test');
    const only = /^dns\.quad9\.net$|^127\.0\.0\.2$/;
    const clear = names().filter((x) => x.startsWith('dns ') && !only.test(x.slice(4)));
    check('encrypted DNS on: no other name asked in the clear', !clear.length, clear.join(', '));
    check('... and its server was tried', seen.some((x) => x.what === 'dns.quad9.net'), names().join(', '));
    console.log('     seen with encrypted DNS:', names().join(', '));
    await stop();
  } catch (e) {
    check('the test itself', false, e.stack);
  } finally {
    try { app.child.kill('SIGKILL'); } catch (e) { /* gone */ }
    dump.kill();
    console.log(`${n - bad}/${n} checks passed`);
    process.exit(bad ? 1 : 0);
  }
}
