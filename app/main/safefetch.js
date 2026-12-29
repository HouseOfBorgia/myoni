// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// safefetch.js -- the main process's fetch of an address a page chose (site
// icons for the speed dial, a web app's manifest and icons, media artwork
// for the cover). Chromium checks a page's own requests to the phone and
// its local network (Local Network Access); a fetch from the main process
// goes around that, so here: http(s) only, no user:password, every host
// (each redirect's too) resolved and refused when any of its addresses is
// loopback, private, link-local, multicast or otherwise not public, and the
// answer dropped when the address it came from is one (a name that says one
// thing when asked and another when connected to: refused, main/privacy.js
// asks before the headers go on); no
// cookies; at most `max` bytes read (the request ends there) and `timeout`
// ms for all of it. Any failure is null.
'use strict';

const nodeNet = require('net');
const { net } = require('electron');

function v4Public(a) {
  const p = a.split('.').map(Number);
  if (p.length !== 4 || p.some((x) => !(x >= 0 && x <= 255)))
    return false;
  const [x, y] = p;
  return !(x === 0 || x === 10 || x === 127 || x >= 224 ||
           (x === 100 && y >= 64 && y <= 127) ||     // carrier-grade NAT
           (x === 169 && y === 254) ||               // link-local
           (x === 172 && y >= 16 && y <= 31) ||
           (x === 192 && y === 168) ||
           (x === 192 && y === 0 && p[2] === 0) ||
           (x === 198 && (y === 18 || y === 19)));   // benchmarking
}

// An IPv6 address as its 8 groups (an IPv4 tail as two groups)
function groups6(s) {
  let t = s;
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(t);
  if (v4) {
    const b = v4.slice(1).map(Number);
    t = t.slice(0, v4.index) + ((b[0] << 8) | b[1]).toString(16) + ':' + ((b[2] << 8) | b[3]).toString(16);
  }
  const [head, tail] = t.split('::');
  const h = head ? head.split(':') : [];
  const tl = tail === undefined ? [] : tail ? tail.split(':') : [];
  const fill = tail === undefined ? 0 : 8 - h.length - tl.length;
  const g = [...h, ...Array(Math.max(0, fill)).fill('0'), ...tl].map((x) => parseInt(x, 16));
  return g.length === 8 && g.every((x) => x >= 0 && x <= 0xffff) ? g : null;
}

function ipPublic(ip) {
  const s = String(ip).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const kind = nodeNet.isIP(s);
  if (kind === 4)
    return v4Public(s);
  if (kind !== 6)
    return false;
  const g = groups6(s);
  if (!g)
    return false;
  const v4 = () => `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0))
    return g[5] === 0 && g[6] === 0 ? false : v4Public(v4());  // mapped or compatible; ::, ::1
  if (g[0] === 0x64 && g[1] === 0xff9b)
    return false;                                  // NAT64 of an IPv4 address
  return !((g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xff00) === 0xff00 ||
           g[0] === 0x2002 || (g[0] === 0x2001 && g[1] === 0));  // unique local, link-local, multicast, 6to4, Teredo
}

// The PC tests (tools/m1test.mjs) serve their pages from this machine:
// MYONI_TEST_LOCAL=1 lets loopback through, nothing else.
const TEST_LOCAL = process.env.MYONI_TEST_LOCAL === '1';
const loopback = (h) => h === 'localhost' || h === '::1' || /^127\./.test(h);

async function hostPublic(ses, host) {
  const h = String(host).replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!h)
    return false;
  if (TEST_LOCAL && loopback(h))
    return true;
  if (nodeNet.isIP(h))
    return ipPublic(h);
  if (!h.includes('.') || /(^|\.)(localhost|local|localdomain|internal|lan|home|home\.arpa|corp|intranet)$/.test(h))
    return false;
  try {
    const r = await ses.resolveHost(h);
    const list = (r && r.endpoints) || [];
    return list.length > 0 && list.every((e) => ipPublic(e.address));
  } catch (e) {
    return false;
  }
}

async function publicUrl(ses, s) {
  let u;
  try {
    u = new URL(String(s));
  } catch (e) {
    return null;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password)
    return null;
  return (await hostPublic(ses, u.hostname)) ? u : null;
}

// The requests under way here, by address -> how many: main/privacy.js knows
// them by it (Electron tells the address connected to only there).
const asked = new Map();
// a response's headers (webRequest's details): true to drop it
function fromInside(d) {
  if (!d.ip || d.webContentsId || !asked.has(d.url))
    return false;
  return !(ipPublic(d.ip) || (TEST_LOCAL && loopback(d.ip)));
}

// One GET, no redirects followed: -> { redirect: url } | { buf, type } | null.
// (Electron cancels a redirect not followed in its event, and the next
// host's check is asynchronous: fetchSafe asks again instead.)
function once(ses, url, max, left) {
  return new Promise((resolve) => {
    let done = false;
    let req = null;
    const finish = (v) => {
      if (done)
        return;
      done = true;
      clearTimeout(timer);
      const n = asked.get(url) - 1;
      if (n > 0) asked.set(url, n); else asked.delete(url);
      if (req && (v === null || v.redirect))
        try { req.abort(); } catch (e) { /* ended */ }
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), left);
    asked.set(url, (asked.get(url) || 0) + 1);
    req = net.request({ url, session: ses, redirect: 'manual', credentials: 'omit', useSessionCookies: false });
    req.on('redirect', (status, method, to) => finish({ redirect: String(to) }));
    req.on('response', (res) => {
      if (res.statusCode < 200 || res.statusCode > 299)
        return finish(null);
      const len = Number([].concat(res.headers['content-length'] || '')[0]);
      if (len > max)
        return finish(null);
      const type = String([].concat(res.headers['content-type'] || '')[0]).split(';')[0].trim().toLowerCase();
      const parts = [];
      let n = 0;
      res.on('data', (c) => {
        if (done)
          return;
        n += c.length;
        if (n > max)
          return finish(null);
        parts.push(c);
      });
      res.on('end', () => finish({ buf: Buffer.concat(parts), type }));
      res.on('error', () => finish(null));
      res.on('aborted', () => finish(null));
    });
    req.on('error', () => finish(null));
    req.end();
  });
}

// -> Promise<{ buf, type, url } | null>; type: the response's media type
// in lower case ('' when none)
async function fetchSafe(ses, url, { max, timeout = 5000, redirects = 5 } = {}) {
  const end = Date.now() + timeout;
  let next = url;
  try {
    for (let hop = 0; hop <= redirects; hop++) {
      const u = await publicUrl(ses, next);
      const left = end - Date.now();
      if (!u || left <= 0)
        return null;
      const r = await once(ses, u.href, max, left);
      if (!r)
        return null;
      if (!r.redirect)
        return { buf: r.buf, type: r.type, url: u.href };
      next = new URL(r.redirect, u.href).href;
    }
  } catch (e) { /* null */ }
  return null;
}

module.exports = { fetchSafe, fromInside, ipPublic, hostPublic, publicUrl };
