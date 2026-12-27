// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// cdp.mjs -- shared by the PC tests (hosttest.mjs, m1test.mjs): start Myoni
// on the x64 Electron with a headless display and drive it through the
// DevTools protocol. Development only: nothing here ships.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const W = 413, H = 874;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Starts Myoni; returns { child, log() , port }.
// tail: arguments after the app directory (myoni-app.sh's marker).
// switches: more Chromium switches (one string each: spaces kept).
export function launch(electron, appDir, out, url, extraEnv = {}, port = 9333, tail = [], switches = []) {
  mkdirSync(out, { recursive: true });
  const env = Object.assign({}, process.env, {
    MYONI_WINDOW: `${W}x${H}`, MYONI_ZOOM: '1', MYONI_KBD: '0', MYONI_URL: url,
    HOME: out, XDG_CONFIG_HOME: join(out, 'config'),
  }, extraEnv);
  // as myoni-app.sh: the languages from LANG, listed once
  if (!env.LANGUAGE) {
    const l = (env.LANG || '').split('.')[0];
    env.LANGUAGE = !l || l === 'C' || l === 'POSIX' ? 'en_US' : l;
  }
  // MYONI_TEST_ARGS: extra Chromium switches, space-separated
  const extra = (process.env.MYONI_TEST_ARGS || '').split(' ').filter(Boolean);
  const child = spawn(electron, ['--ozone-platform=headless', '--touch-events=enabled', ...extra, ...switches,
    `--remote-debugging-port=${port}`, appDir, ...tail], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  return { child, port, log: () => log };
}

export async function targets(port) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      const l = await r.json();
      if (l.some((t) => t.url.endsWith('ui/bar.html')) && l.some((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page'))
        return l;
    } catch (e) { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('no targets');
}

const CLOSED = { message: 'DevTools connection closed (Myoni gone?)' };

export function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const wait = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && wait.has(d.id)) {
      wait.get(d.id)(d);
      wait.delete(d.id);
    } else if (d.method && c.onEvent) {
      c.onEvent(d.method, d.params);
    }
  };
  // Myoni gone (a crash, or quitting on purpose): the calls still waiting,
  // and any later ones, answer CLOSED at once (evalIn throws on it), so a
  // test ends with Myoni's log instead of waiting for ever.
  let closed = false;
  let opened;
  ws.onclose = () => {
    closed = true;
    opened();   // (never opened: its target went; the calls say so)
    for (const r of wait.values())
      r({ error: CLOSED });
    wait.clear();
  };
  const ready = new Promise((r) => { ws.onopen = opened = r; });
  const c = {
    ready,
    onEvent: null,  // (method, params) for protocol events
    send(method, params = {}) {
      if (closed)
        return Promise.resolve({ error: CLOSED });
      const i = ++id;
      ws.send(JSON.stringify({ id: i, method, params }));
      return new Promise((r) => wait.set(i, r));
    },
    close() { ws.close(); },
  };
  return c;
}

// A finger tap (Myoni keeps the compositor's mouse events from pages, so
// test taps are touches, as on the phone).
export async function tap(c, x, y) {
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(50);
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

// Two fingers on a vertical line through (x, y), their gap going from
// `from` to `to` px in 15 moves: a pinch out when to > from, in when less.
// Through Chromium's gesture recognizer, as a real touch screen.
export async function pinch(c, x, y, from, to) {
  const pts = (g) => [{ x, y: y - g / 2, id: 1 }, { x, y: y + g / 2, id: 2 }];
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pts(from)[0]] });
  await c.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(from) });
  for (let i = 1; i <= 15; i++) {
    await c.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(from + (to - from) * i / 15) });
    await sleep(16);
  }
  await c.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

export async function evalIn(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.error === CLOSED)
    throw new Error(CLOSED.message);
  if (r.result && r.result.exceptionDetails)
    return 'EXCEPTION ' + JSON.stringify(r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description);
  return r.result && r.result.result ? r.result.result.value : undefined;
}

export async function shot(c, file, transparent) {
  if (transparent)
    await c.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const r = await c.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(r.result.data, 'base64'));
}

// A numbered screenshot pair (page + bar) and their heights.
export function stepper(out) {
  let n = 0;
  return async function step(name, pageC, barC) {
    await sleep(450);
    const base = join(out, `${String(++n).padStart(2, '0')}-${name}`);
    await shot(pageC, base + '.page.png', false);
    await shot(barC, base + '.bar.png', true);
    const vh = await evalIn(barC, 'innerHeight');
    const ph = await evalIn(pageC, 'innerHeight');
    writeFileSync(base + '.json', JSON.stringify({ barHeight: vh, pageHeight: ph, W, H }));
    console.log(`step ${name}: bar view ${vh} px high, page ${ph} px high`);
  };
}
