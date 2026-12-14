// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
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
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { W, H, sleep, launch, targets, connect, evalIn, stepper } from './cdp.mjs';

const [electron, appDir, out, url] = process.argv.slice(2);

const page = url || 'data:text/html,' + encodeURIComponent(
  '<title>Long test page</title><meta name="theme-color" content="#225588">' +
  '<body style="margin:0;font:18px sans-serif">' +
  '<div style="height:2600px;background:linear-gradient(#fde,#def);padding:12px">Top of the page. ' +
  '<input placeholder="a text field" style="font-size:18px"></div>' +
  '<p style="margin:0;padding:12px;background:#ffd">LAST LINE OF THE PAGE</p></body>');

const run = launch(electron, appDir, out, page);
const child = run.child;
const step = stepper(out);

try {
  const l = await targets(run.port);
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
  writeFileSync(join(out, 'myoni.log'), run.log());
}
