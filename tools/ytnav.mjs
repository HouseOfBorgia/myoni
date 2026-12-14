// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// ytnav.mjs -- YouTube's own navigation (home -> tap a video) on the PC,
// as on the phone: does the video come into view? Development only.
//   node tools/ytnav.mjs <electron> <app dir> <out dir> [adblock on|off]
import { sleep, launch, targets, connect, evalIn, shot, tap } from './cdp.mjs';
import { join } from 'node:path';
const [electron, appDir, out, ab = 'on'] = process.argv.slice(2);
const app = launch(electron, appDir, out, 'about:blank', { MYONI_STATS: '1' });
const state = `JSON.stringify((() => { const v = document.querySelector('video'); if (!v) return { url: location.pathname + location.search };
  const q = v.getVideoPlaybackQuality(), cs = getComputedStyle(v), p = document.querySelector('#movie_player');
  return { url: (location.pathname + location.search).slice(0, 30), rs: v.readyState, playing: !v.paused, t: +v.currentTime.toFixed(1), frames: q.totalVideoFrames,
    top: cs.top, size: v.videoWidth + 'x' + v.videoHeight, ad: p ? /ad-showing|ad-interrupting/.test(p.className) : null,
    playerClass: p ? String(p.className).split(' ').filter((c) => /ad|unstarted|playing|paused|buffering|ended|cued/.test(c)).join(' ') : null }; })())`;
try {
  const l = await targets(app.port);
  const bar = connect(l.find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  const page = connect(l.find((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page').webSocketDebuggerUrl);
  await bar.ready; await page.ready;
  // after the tap: script errors and requests the blocker stopped
  let after = false;
  const seen = new Set();
  page.onEvent = (m, p) => {
    if (!after)
      return;
    let line = null;
    if (m === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails, ex = d.exception || {};
      const fr = ((d.stackTrace && d.stackTrace.callFrames) || []).slice(0, 4).map((f) => (f.functionName || '?') + '@' + f.url.split('/').pop().slice(0, 30) + ':' + f.columnNumber).join(' < ');
      line = 'EXC ' + String(ex.description || d.text).split('\n')[0].slice(0, 200) + ' :: ' + fr;
    } else if (m === 'Network.loadingFailed' && /BLOCKED_BY_CLIENT/.test(p.errorText)) {
      line = 'BLOCKED ' + (reqs.get(p.requestId) || p.requestId).slice(0, 160);
    } else if (m === 'Network.requestWillBeSent') {
      reqs.set(p.requestId, p.request.url);
    }
    if (line && !seen.has(line)) { seen.add(line); console.log(line); }
  };
  const reqs = new Map();
  await page.send('Runtime.enable');
  await page.send('Network.enable');
  await evalIn(bar, `myoni.send('do', {a:'set', key:'adblock', value:${ab === 'on'}})`);
  await evalIn(page, `location.href = 'https://m.youtube.com/results?search_query=official+music+video'`);
  await sleep(6000);
  const rej = await evalIn(page, `(() => { const b = [...document.querySelectorAll('button')].find((b) => /reject all/i.test(b.textContent)); if (b) { b.click(); return true; } return false; })()`);
  if (rej) {
    console.log('consent: rejected');
    await sleep(4000);
    if (!/results/.test(await evalIn(page, 'location.pathname')))
      await evalIn(page, `location.href = 'https://m.youtube.com/results?search_query=official+music+video'`);
    await sleep(5000);
  }
  await evalIn(page, `(() => { const a = document.querySelector('a[href^="${process.env.YT_LINK || '/watch'}"]'); if (a) a.scrollIntoView({ block: 'center' }); })()`);
  await sleep(800);
  const links = JSON.parse(await evalIn(page, `JSON.stringify([...document.querySelectorAll('a[href^="${process.env.YT_LINK || '/watch'}"]')].map((a) => { const r = a.getBoundingClientRect(); return [a.getAttribute('href'), r.x + r.width / 2, r.y + r.height / 2, r.width]; }).filter((x) => x[3] > 50 && x[2] > 60 && x[2] < 700))`));
  console.log('home: watch links in view', links.length, links[0] && links[0][0]);
  if (!links.length) { await shot(page, join(out, 'home.png')); throw new Error('no video links'); }
  after = true;
  await tap(page, links[0][1], links[0][2]);
  for (let i = 0; i < (+process.env.YT_STEPS || 4); i++) {
    await sleep(2000);
    console.log(2 * (i + 1) + 's', await evalIn(page, state));
  }
  await shot(page, join(out, 'watch.png'));
} finally {
  app.child.kill('SIGKILL');
  console.log(app.log().split('\n').filter((x) => /^\[media\]|^\[abtest\]|load end|ad blocker|setting/.test(x)).slice(0, 14).map((x) => x.slice(0, 300)).join('\n'));
}
process.exit(0);
