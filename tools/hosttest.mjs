// hosttest.mjs -- drive Myoni on the PC (x64 Electron, headless display)
// through the DevTools protocol and save screenshots of each step.
//
//   node tools/hosttest.mjs <electron> <app dir> <out dir> [url]
//
// Runs with a 413x874 window at zoom 1 (the phone's CSS size), no keyboard
// helper. For each step it saves <n>-<name>.png: the page with the bar view
// drawn over it where the main process placed it (the bar's own screenshot
// has a transparent background; tools/composite.py merges them).
// Development only: nothing here ships.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const [electron, appDir, out, url] = process.argv.slice(2);
const PORT = 9333;
const W = 413, H = 874;
mkdirSync(out, { recursive: true });

const page = url || 'data:text/html,' + encodeURIComponent(
  '<title>Long test page</title><meta name="theme-color" content="#225588">' +
  '<body style="margin:0;font:18px sans-serif">' +
  '<div style="height:2600px;background:linear-gradient(#fde,#def);padding:12px">Top of the page. ' +
  '<input placeholder="a text field" style="font-size:18px"></div>' +
  '<p style="margin:0;padding:12px;background:#ffd">LAST LINE OF THE PAGE</p></body>');

const env = Object.assign({}, process.env, {
  MYONI_WINDOW: `${W}x${H}`, MYONI_ZOOM: '1', MYONI_KBD: '0', MYONI_URL: page,
  MYONI_INSET: process.env.MYONI_INSET || 'a',
  HOME: out, XDG_CONFIG_HOME: join(out, 'config'),
});
const child = spawn(electron, ['--ozone-platform=headless', `--remote-debugging-port=${PORT}`, appDir],
  { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
child.stdout.on('data', (d) => { log += d; });
child.stderr.on('data', (d) => { log += d; });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const l = await r.json();
      if (l.some((t) => t.url.endsWith('ui/bar.html')) && l.some((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page'))
        return l;
    } catch (e) { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('no targets');
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const wait = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && wait.has(d.id)) {
      wait.get(d.id)(d);
      wait.delete(d.id);
    }
  };
  const ready = new Promise((r) => { ws.onopen = r; });
  return {
    ready,
    send(method, params = {}) {
      const i = ++id;
      ws.send(JSON.stringify({ id: i, method, params }));
      return new Promise((r) => wait.set(i, r));
    },
    close() { ws.close(); },
  };
}

async function evalIn(c, expr) {
  const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
}

async function shot(c, file, transparent) {
  if (transparent)
    await c.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  const r = await c.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(r.result.data, 'base64'));
}

let n = 0;
async function step(name, pageC, barC) {
  await sleep(450);
  const base = join(out, `${String(++n).padStart(2, '0')}-${name}`);
  await shot(pageC, base + '.page.png', false);
  await shot(barC, base + '.bar.png', true);
  const vh = await evalIn(barC, 'innerHeight');
  const ph = await evalIn(pageC, 'innerHeight');
  writeFileSync(base + '.json', JSON.stringify({ barHeight: vh, pageHeight: ph, W, H }));
  console.log(`step ${name}: bar view ${vh} px high, page ${ph} px high`);
}

try {
  const l = await targets();
  const barT = l.find((t) => t.url.endsWith('ui/bar.html'));
  const pageT = l.find((t) => t !== barT && t.type === 'page');
  const barC = connect(barT.webSocketDebuggerUrl);
  const pageC = connect(pageT.webSocketDebuggerUrl);
  await barC.ready;
  await pageC.ready;
  await sleep(800);
  const click = (id) => evalIn(barC, `document.getElementById(${JSON.stringify(id)}).click()`);

  await step('bar', pageC, barC);
  await evalIn(pageC, 'window.scrollBy(0, 300)');
  await sleep(200);
  await evalIn(pageC, 'window.scrollBy(0, 300)');
  await step('scrolled-down', pageC, barC);
  await evalIn(pageC, 'window.scrollTo(0, document.documentElement.scrollHeight)');
  await step('page-end', pageC, barC);
  await click('menubtn');
  await step('menu', pageC, barC);
  await click('backdrop');
  await click('site');
  await sleep(300);
  await barC.send('Input.insertText', { text: 'yle.fi' });
  await step('editor', pageC, barC);
  await click('cancel');
  await click('tabsbtn');
  await step('tab-grid', pageC, barC);
  await click('griddone');
  await step('back-to-bar', pageC, barC);
  barC.close();
  pageC.close();
} catch (e) {
  console.log('error: ' + e.message);
} finally {
  child.kill('SIGTERM');
  await sleep(1500);
  writeFileSync(join(out, 'myoni.log'), log);
}
