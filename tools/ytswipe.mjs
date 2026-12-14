// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// ytswipe.mjs -- swipe-back on YouTube (results -> tap a video -> swipes at
// several heights): what the gesture decided ([swipe] lines). Development only.
//   node tools/ytswipe.mjs <electron> <app dir> <out dir>
import { sleep, launch, targets, connect, evalIn, tap as touchTap } from './cdp.mjs';
const [electron, appDir, out] = process.argv.slice(2);
const app = launch(electron, appDir, out, 'about:blank', { MYONI_STATS: '1' });
const RESULTS = 'https://m.youtube.com/results?search_query=official+music+video';
try {
  const l = await targets(app.port);
  const page = connect(l.find((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page').webSocketDebuggerUrl);
  await page.ready;
  const tap = (x, y) => touchTap(page, x, y);
  const touch = (type, x, y) => page.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const swipe = async (y) => {
    await touch('touchStart', 120, y);
    for (let x = 130; x <= 330; x += 10) { await touch('touchMove', x, y + 1); await sleep(16); }
    await touch('touchEnd');
    await sleep(1500);
  };
  const where = () => evalIn(page, 'location.pathname');
  await evalIn(page, `location.href = ${JSON.stringify(RESULTS)}`);
  await sleep(6000);
  if (await evalIn(page, `(() => { const b = [...document.querySelectorAll('button')].find((b) => /reject all/i.test(b.textContent)); if (b) { b.click(); return true; } return false; })()`)) {
    await sleep(4000);
    await evalIn(page, `location.href = ${JSON.stringify(RESULTS)}`);
    await sleep(5000);
  }
  for (const y of [300, 500, 700]) {
    const a = JSON.parse(await evalIn(page, `JSON.stringify([...document.querySelectorAll('a[href^="/watch"]')].map((a) => { const r = a.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2, r.width]; }).filter((x) => x[2] > 50 && x[1] > 60 && x[1] < 700)[0])`));
    await tap(a[0], a[1]);
    await sleep(5000);
    console.log(`on ${await where()}: swipe at y=${y}`);
    await evalIn(page, `window.__c = { cap: 0, bub: 0, start: 0, end: 0, prevented: 0 };
      addEventListener('touchmove', (e) => { __c.cap++; }, { capture: true, passive: true });
      addEventListener('touchmove', (e) => { __c.bub++; if (e.defaultPrevented) __c.prevented++; }, { passive: true });
      addEventListener('touchstart', () => __c.start++, { capture: true, passive: true });
      addEventListener('touchend', () => __c.end++, { capture: true, passive: true }); true`);
    await evalIn(page, `window.__pd = []; if (!window.__pdWrapped) { window.__pdWrapped = true; const real = Event.prototype.preventDefault;
      Event.prototype.preventDefault = function () { if (this.type === 'touchmove' && __pd.length < 3) { const t = this.currentTarget;
        __pd.push((t && t.tagName ? t.tagName.toLowerCase() + (t.id ? '#' + t.id : '') + '.' + String(t.className).split(' ').slice(0, 3).join('.') : String(t)) +
          ' target ' + this.target.tagName.toLowerCase() + '.' + String(this.target.className).split(' ')[0] + ' :: ' + new Error().stack.split('\\n').slice(2, 4).map((x) => x.trim().slice(0, 90)).join(' < ')); }
        return real.call(this); }; } true`);
    await swipe(y);
    console.log('  preventDefault by:', await evalIn(page, 'JSON.stringify(__pd)'));
    console.log('  under the finger:', await evalIn(page, `(() => { const o = []; for (let e = document.elementFromPoint(200, ${y}); e && o.length < 8; e = e.parentElement) o.push(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0]); return o.join(' < '); })()`));
    console.log(`  -> now ${await where()}`);
    if (!/results/.test(await where())) { await evalIn(page, `history.back()`); await sleep(3000); }
  }
} finally {
  app.child.kill('SIGKILL');
  console.log(app.log().split('\n').filter((x) => /^\[swipe\]/.test(x)).join('\n'));
}
process.exit(0);
