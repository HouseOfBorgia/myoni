// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// ytprobe.mjs -- does a YouTube video play? Development only.
//   node tools/ytprobe.mjs <electron> <app dir> <out dir> <url> [adblock on|off] [tpc on|off]
import { sleep, launch, targets, connect, evalIn } from './cdp.mjs';
const [electron, appDir, out, url, ab = 'on', tpc = 'off'] = process.argv.slice(2);
const app = launch(electron, appDir, out, 'about:blank');
try {
  const l = await targets(app.port);
  const bar = connect(l.find((t) => t.url.endsWith('ui/bar.html')).webSocketDebuggerUrl);
  const page = connect(l.find((t) => !t.url.endsWith('ui/bar.html') && t.type === 'page').webSocketDebuggerUrl);
  await bar.ready; await page.ready;
  await evalIn(bar, `myoni.send('do', {a:'set', key:'adblock', value:${ab === 'on'}})`);
  await evalIn(bar, `myoni.send('do', {a:'set', key:'thirdPartyCookies', value:${tpc === 'on'}})`);
  page.onEvent = (m, p) => {
    if (m === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails, ex = d.exception || {};
      const fr = (d.stackTrace && d.stackTrace.callFrames || []).slice(0, 8)
        .map((f) => `${f.functionName || '?'}@${f.url.split('/').pop().slice(0, 40)}:${f.lineNumber}:${f.columnNumber}`).join(' < ');
      console.log('EXC', (ex.description || d.text || '').split('\n').slice(0, 6).join(' | ').slice(0, 600), '\n   ', fr, d.url || '');
    }
  };
  await page.send('Runtime.enable');
  await evalIn(page, `location.href=${JSON.stringify(url)}`);
  for (let i = 0; i < 12; i++) {
    await sleep(2500);
    const s = await evalIn(page, `(()=>{const v=document.querySelector('video');
      if(!v) return 'no video';
      if(v.paused && i0===undefined) {}
      return JSON.stringify({src:(v.currentSrc||'').slice(0,40), rs:v.readyState, t:v.currentTime.toFixed(1), p:v.paused, err:v.error&&v.error.code,
        ad: !!document.querySelector('.ad-showing, .ad-interrupting'), w: v.videoWidth, q: v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames : -1,
        msg: ((document.querySelector('.ytp-error, .player-error-message, ytm-player-error-message-renderer')||{}).textContent||'').slice(0,80)})})()`.replace('if(v.paused && i0===undefined) {}', ''));
    console.log(i, s);
    if (i === 3) await evalIn(page, `(()=>{const v=document.querySelector('video'); if(v){v.muted=true; v.play().catch(e=>0)}; const b=document.querySelector('.ytp-large-play-button, button.ytmCuedOverlayPlayButton, .ytm-autonav-bar'); b&&b.click()})()`);
  }
} finally {
  app.child.kill('SIGKILL');
  const lines = app.log().split('\n').filter((x) => /ad blocker|\[media\]/i.test(x));
  console.log(lines.slice(-25).join('\n'));
}
process.exit(0);
