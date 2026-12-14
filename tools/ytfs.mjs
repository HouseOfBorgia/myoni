// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// ytfs.mjs -- YouTube fullscreen on the PC: where does the video end up?
// Development only.  node tools/ytfs.mjs <electron> <app dir> <out dir> <url>
import { sleep, launch, targets, connect, evalIn, shot, tap as touchTap } from './cdp.mjs';
import { join } from 'node:path';
const [electron, appDir, out, url] = process.argv.slice(2);
const app = launch(electron, appDir, out, url, { MYONI_ZOOM: process.env.Z || '1', MYONI_WINDOW: process.env.WIN || '413x874' });
const geo = `JSON.stringify((() => { const v = document.querySelector('video'); const fe = document.fullscreenElement;
  const r = v ? v.getBoundingClientRect() : null;
  return { inner: [innerWidth, innerHeight], vv: visualViewport ? [Math.round(visualViewport.width), Math.round(visualViewport.height), visualViewport.scale] : null,
    screen: [screen.width, screen.height], fs: fe ? fe.tagName + '#' + fe.id + '.' + String(fe.className).slice(0, 60) : null,
    fsRect: fe ? (([a]) => [a.x, a.y, a.width, a.height].map(Math.round))([fe.getBoundingClientRect()]) : null,
    video: r ? [r.x, r.y, r.width, r.height].map(Math.round) : null, scrollY,
    chain: v ? (() => { const o = []; for (let e = v; e && e !== document.body && o.length < 12; e = e.parentElement) {
      const q = e.getBoundingClientRect(), cs = getComputedStyle(e);
      o.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0].slice(0, 30) + ' ' + [q.x, q.y, q.width, q.height].map(Math.round).join(',') +
        (cs.position !== 'static' ? ' ' + cs.position : '') + (cs.transform !== 'none' ? ' T' + cs.transform : '') + (cs.top !== 'auto' ? ' top=' + cs.top : '')); } return o; })() : null }; })())`;
try {
  const l = await targets(app.port);
  const page = connect(l.find((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page').webSocketDebuggerUrl);
  await page.ready;
  await sleep(9000);
  console.log('before', await evalIn(page, geo));
  await shot(page, join(out, 'before.png'));
  // show the controls, then press YouTube's own fullscreen button
  const tap = (x, y) => touchTap(page, x, y);
  const pr = JSON.parse(await evalIn(page, `JSON.stringify((() => { const e = document.querySelector('#player-container-id, .player-container, #player'); const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; })())`));
  console.log('player box', pr);
  await tap(pr[0] + pr[2] / 2, pr[1] + pr[3] / 2);   // start
  await sleep(4000);
  await tap(pr[0] + pr[2] / 2, pr[1] + pr[3] / 2);   // controls
  await sleep(300);
  console.log('labels', await evalIn(page, `JSON.stringify([...document.querySelectorAll('[aria-label]')].map((e) => e.getAttribute('aria-label')).filter((l) => /screen/i.test(l)))`));
  const b = await evalIn(page, `JSON.stringify((() => { const c = [...document.querySelectorAll('button, [role=button]')].filter((e) => /full ?screen/i.test(e.getAttribute('aria-label') || '') || /fullscreen/i.test(String(e.className)));
    return c.map((e) => { const r = e.getBoundingClientRect(); return { l: e.getAttribute('aria-label'), c: String(e.className).slice(0, 50), x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width }; }); })())`);
  console.log('buttons', b);
  // whether the player asks for an orientation (Screen Orientation API)
  await evalIn(page, `window.__or = []; { const P = ScreenOrientation.prototype, lock = P.lock, unlock = P.unlock;
    P.lock = function (o) { __or.push('lock ' + o); return lock.call(this, o).catch((e) => { __or.push('rejected: ' + e.name); throw e; }); };
    P.unlock = function () { __or.push('unlock'); return unlock.call(this); }; } true`);
  const btn = JSON.parse(b).find((e) => e.w > 0);
  if (btn) await tap(btn.x, btn.y);
  for (const ms of [300, 1500]) {
    await sleep(ms);
    console.log(`fullscreen +${ms}`, await evalIn(page, geo));
  }
  await shot(page, join(out, 'fs.png'));
  if (process.env.ROT) {
    // Myoni's turn button: the bar's view, shrunk to a disc over the page
    const barT = (await targets(app.port)).find((t) => t.url.endsWith('ui/bar.html'));
    const barC = connect(barT.webSocketDebuggerUrl);
    await barC.ready;
    console.log('bar view', await evalIn(barC, `JSON.stringify([innerWidth, innerHeight, document.body.className])`));
    await evalIn(barC, `document.getElementById('turnbtn').click(); true`);
    await sleep(1200);
    console.log('turned', await evalIn(page, geo));
    console.log('video style', await evalIn(page, `(() => { const v = document.querySelector('video'); return [v.style.rotate, v.style.scale, v.style.translate, v.paused, v.currentTime.toFixed(1)].join(' | '); })()`));
    await shot(page, join(out, 'rot.png'));
    await shot(barC, join(out, 'rot-btn.png'), true);
    await sleep(3800);   // the button goes
    console.log('bar view after 4 s', await evalIn(barC, `document.body.className`));
    await tap(206, 450);  // the site's controls; the button comes back
    await sleep(700);
    console.log('bar view after a touch', await evalIn(barC, `document.body.className`));
    await shot(page, join(out, 'rot-controls.png'));
    await evalIn(barC, `document.getElementById('turnbtn').click(); true`);
    await sleep(800);
    console.log('second tap', await evalIn(page, `document.querySelector('video').style.rotate`));
    await evalIn(barC, `document.getElementById('turnbtn').click(); true`);
    await sleep(800);
    console.log('third tap', JSON.stringify(await evalIn(page, `document.querySelector('video').style.rotate`)));
  }
  console.log('orientation calls', await evalIn(page, 'JSON.stringify(__or)'), 'screen.orientation', await evalIn(page, 'screen.orientation.type'));
  console.log('window', await evalIn(page, 'JSON.stringify([outerWidth, outerHeight, innerWidth, innerHeight, devicePixelRatio])'));
} finally {
  app.child.kill('SIGKILL');
  console.log(app.log().split('\n').filter((x) => /fullscreen|window/i.test(x)).slice(-8).join('\n'));
}
process.exit(0);
