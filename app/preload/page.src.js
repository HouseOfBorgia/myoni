// page.js -- preload for web pages: runs in every frame, sandboxed, in an
// isolated world (the page can't see or call any of this). Built from
// page.src.js by tools/gen-preload.py, which inlines the include below.
//   - keyboard: shared/kbdfield.js reports the focused text field; typed text
//     comes back as kbd:apply (to the frame that reported focus);
//   - top frame only: scroll direction and whether the page is at its end
//     (the bar collapses; inset mode b), a one-off look at the page's layout
//     for the inset test, frame timing when stats are on ([raf] lines), and
//     a phone's navigator.userAgentData for page scripts.
'use strict';

const { ipcRenderer, contextBridge } = require('electron');

// @include ../shared/kbdfield.js

const isTop = window === window.top;
let pcfg = { inset: 'a', stats: false };

const kf = myoniKbdField((o) => {
  if (o && o.vp && !isTop)
    return;
  ipcRenderer.send('page:kbd', o);
});
ipcRenderer.on('kbd:apply', (e, t, isPre, rs, rl) => kf.apply(String(t), !!isPre, rs | 0, rl | 0));
ipcRenderer.on('kbd:closed', () => kf.closed());

if (isTop) {
  // Page scripts asking navigator.userAgentData see a phone, as the user
  // agent and the client-hint headers say (main/index.js). Not for "desktop
  // site", whose user agent says Linux: then the real values stay.
  if (/Android/.test(navigator.userAgent)) {
    try {
      contextBridge.executeInMainWorld({
        func: () => {
          const d = navigator.userAgentData;
          if (!d)
            return;
          const proto = Object.getPrototypeOf(d);
          const real = proto.getHighEntropyValues;
          Object.defineProperty(proto, 'mobile', { get: () => true, configurable: true });
          Object.defineProperty(proto, 'platform', { get: () => 'Android', configurable: true });
          proto.getHighEntropyValues = function (hints) {
            return real.call(this, hints).then((v) =>
              Object.assign(v, { mobile: true, platform: 'Android' }));
          };
        },
      });
    } catch (e) { /* older Electron: headers only */ }
  }

  // ---- scrolling: direction, top, end (of the document or of an inner
  // scroller that fills the page, as app-like pages use)
  let lastY = 0, dir = '', sent = '', ticking = false, target = null;
  let wasEnd = false, lastH = innerHeight;
  function check() {
    ticking = false;
    const se = document.scrollingElement || document.documentElement;
    let el = se;
    if (target && target !== document && target !== se && target.clientHeight > innerHeight * 0.6)
      el = target;
    const y = el === se ? window.scrollY : el.scrollTop;
    const view = el === se ? innerHeight : el.clientHeight;
    const max = el.scrollHeight - view;
    const end = max <= 4 || y >= max - 4;
    const top = y <= 4;
    wasEnd = end;
    if (y > lastY + 3) dir = 'down';
    else if (y < lastY - 3) dir = 'up';
    lastY = y;
    const s = dir + (end ? 'E' : '') + (top ? 'T' : '');
    if (s !== sent) {
      sent = s;
      ipcRenderer.send('page:scroll', { dir, end, top });
    }
  }
  function soon(e) {
    if (e && e.target)
      target = e.target;
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(check);
    }
  }
  addEventListener('scroll', soon, { passive: true, capture: true });
  addEventListener('load', () => soon());
  document.addEventListener('DOMContentLoaded', () => soon());
  // Mode b: when the page gets shorter at its end, stay at the end.
  addEventListener('resize', () => {
    if (pcfg.inset === 'b' && wasEnd && innerHeight < lastH) {
      const se = document.scrollingElement || document.documentElement;
      se.scrollTop = se.scrollHeight;
    }
    lastH = innerHeight;
    soon();
  });

  // ---- the page's layout, after load: does the document scroll,
  // are there inner scrollers filling the page, and fixed elements along the
  // bottom edge (which the floating bar would cover)?
  const look = () => {
    const se = document.scrollingElement || document.documentElement;
    let inner = 0, fixedBottom = 0, n = 0;
    for (const el of document.querySelectorAll('body *')) {
      if (++n > 4000)
        break;
      const r = el.getBoundingClientRect();
      if (r.height < 1 || r.width < innerWidth * 0.5)
        continue;
      const st = getComputedStyle(el);
      if ((st.position === 'fixed' || st.position === 'sticky') &&
          r.bottom >= innerHeight - 2 && r.top > innerHeight * 0.5)
        fixedBottom++;
      if (r.height > innerHeight * 0.6 && el.scrollHeight > el.clientHeight + 4 &&
          /(auto|scroll)/.test(st.overflowY))
        inner++;
    }
    // Our own inset (html::after, mode a) makes any page scroll a little:
    // leave it out.
    const ours = parseFloat(getComputedStyle(document.documentElement, '::after').height) || 0;
    ipcRenderer.send('page:layout', { scrolls: se.scrollHeight - ours > innerHeight + 4, inner, fixedBottom });
  };
  // Soon after load, and again once late content has settled.
  addEventListener('load', () => { setTimeout(look, 500); setTimeout(look, 2500); });

  // ---- frame timing, as the probes logged it (tools/myoni.sh reads it)
  function raf() {
    let last = 0, n = 0, l12 = 0, l17 = 0, l33 = 0, t0 = performance.now();
    function f(t) {
      if (last) {
        const d = t - last;
        if (d > 12.5) l12++;
        if (d > 17.5) l17++;
        if (d > 33.5) l33++;
      }
      last = t;
      n++;
      if (t - t0 >= 2000) {
        ipcRenderer.send('page:raf', `[raf] frames=${n} fps=${(n * 1000 / (t - t0)).toFixed(1)} ` +
          `late12=${l12} late17=${l17} late33=${l33} scrollY=${Math.round(window.scrollY)}`);
        n = l12 = l17 = l33 = 0;
        t0 = t;
      }
      requestAnimationFrame(f);
    }
    requestAnimationFrame(f);
  }

  let rafOn = false;
  function setCfg(c) {
    if (!c || typeof c !== 'object')
      return;
    pcfg = c;
    if (c.stats && !rafOn) {
      rafOn = true;
      raf();
    }
  }
  ipcRenderer.invoke('page:cfg').then(setCfg).catch(() => {});
  ipcRenderer.on('page:cfg', (e, c) => setCfg(c));
}
