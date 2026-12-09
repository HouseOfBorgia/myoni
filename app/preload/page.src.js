// page.js -- preload for web pages: runs in every frame, sandboxed, in an
// isolated world (the page can't see or call any of this). Built from
// page.src.js by tools/gen-preload.py, which inlines the include below.
//   - keyboard: shared/kbdfield.js reports the focused text field; typed text
//     comes back as kbd:apply (to the frame that reported focus);
//   - top frame only: swipe for back/forward, the scroll position after
//     Back, frame timing and media state when stats are on ([raf] and
//     [media] lines), and a phone's navigator.userAgentData for page scripts.
'use strict';

const { ipcRenderer, contextBridge } = require('electron');

// @include ../shared/kbdfield.js

const isTop = window === window.top;
let pcfg = { stats: false };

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

  // ---- swipe for back and forward (RooTitanium's gesture, its
  // smoke-test/test.qml swipeNavJs). Drag from the middle of the page: right
  // goes back, left goes forward, past a quarter of the width. Starting only
  // from the middle 60% keeps clear of Sailfish's edge swipes. Every listener
  // is passive: the site gets each touch as before. The gesture stays the
  // site's when the site uses it: carousels calling preventDefault, elements
  // whose touch-action leaves out pan-x (maps, sliders), sideways scrollers,
  // fields, video, canvas, iframes, YouTube's progress bar; also a zoomed-in
  // page, a text selection, two fingers. Chromium adds a case WebKit didn't
  // have: once a touch has started scrolling, a carousel's later
  // preventDefault is ignored, so nothing says it took the swipe. Hence
  // Myoni also watches the elements under the finger: if one of them moves
  // sideways during the swipe, or within 150 ms of the finger lifting (a
  // carousel sliding to its next card), the swipe is the site's. The arrow is drawn here, in a closed
  // shadow root, so following the finger costs no IPC.
  const nav = { back: false, fwd: false, swipe: true };
  ipcRenderer.on('page:nav', (e, n) => {
    if (n && typeof n === 'object')
      Object.assign(nav, { back: !!n.back, fwd: !!n.fwd, swipe: !!n.swipe });
  });
  const SKIP = 'input,textarea,select,[contenteditable=""],[contenteditable="true"],video,canvas,iframe,embed,object,' +
               '[role=slider],[role=scrollbar],yt-progress-bar,.ytp-progress-bar,.ytPlayerProgressBarDragContainer';
  let g = null;
  let arrow = null;
  // The elements under the finger, innermost first, through open shadow roots.
  function under(e) {
    const p = (e.composedPath ? e.composedPath() : []).filter((n) => n && n.nodeType === 1);
    if (p.length)
      return p;
    const l = [];
    for (let el = e.target && (e.target.nodeType === 1 ? e.target : e.target.parentElement); el; el = el.parentElement)
      l.push(el);
    return l;
  }
  function blocked(path) {
    if (!path.length)
      return true;
    for (const el of path) {
      if (el.matches(SKIP))
        return true;
      const cs = getComputedStyle(el);
      const ta = cs.touchAction;
      // touch-action without pan-x: the site handles sideways moves itself
      if (ta && ta !== 'auto' && ta !== 'manipulation' && ta.indexOf('pan-x') < 0)
        return true;
      if (el !== document.documentElement && el !== document.body) {
        const ox = cs.overflowX;
        if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 2)
          return true;
      }
    }
    return false;
  }
  // Where the elements under the finger are across, page elements only (not
  // html, body, or anything as wide as the page scrolled with it).
  function lefts(path) {
    const l = [];
    for (const el of path) {
      if (el === document.documentElement || el === document.body || l.length >= 16)
        break;
      l.push([el, el.getBoundingClientRect().left]);
    }
    return l;
  }
  function moved(l) {
    for (const [el, x] of l)
      if (el.isConnected && Math.abs(el.getBoundingClientRect().left - x) > 6)
        return true;
    return false;
  }
  function makeArrow() {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none';
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = '<style>' +
      '.a{position:fixed;top:50%;width:52px;height:52px;margin-top:-26px;border-radius:26px;' +
      'background:#2a2a30;box-shadow:0 2px 8px rgba(0,0,0,.35);display:none;place-items:center;' +
      'transition:background-color .12s;will-change:transform}' +
      '.a.on{background:#3ec4ff}' +
      'svg{width:26px;height:26px;fill:none;stroke:#fff;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}' +
      '</style><div class="a"><svg viewBox="0 0 24 24"><path d=""/></svg></div>';
    (document.documentElement || document).appendChild(host);
    return { host, el: root.querySelector('.a'), path: root.querySelector('path'), dir: 0 };
  }
  // f: progress toward the threshold, > 0 back, < 0 forward; 0 hides.
  function show(f) {
    if (!f) {
      if (arrow)
        arrow.el.style.display = 'none';
      return;
    }
    if (!arrow || !arrow.host.isConnected)
      arrow = makeArrow();
    const back = f > 0;
    const a = Math.min(Math.abs(f), 1);
    const w = 52, travel = w + 16;
    if (arrow.dir !== (back ? 1 : -1)) {
      arrow.dir = back ? 1 : -1;
      arrow.path.setAttribute('d', back ? 'M19 12H5M11 6l-6 6 6 6' : 'M5 12h14M13 6l6 6-6 6');
      arrow.el.style.left = back ? `${-w}px` : '';
      arrow.el.style.right = back ? '' : `${-w}px`;
    }
    arrow.el.style.display = 'grid';
    arrow.el.style.transform = `translateX(${(back ? 1 : -1) * a * travel}px)`;
    arrow.el.style.opacity = String(0.35 + 0.65 * a);
    arrow.el.classList.toggle('on', a >= 1);
  }
  function finish() {
    removeEventListener('touchmove', onMove, { passive: true });
    const s = g;
    g = null;
    return s;
  }
  function kill() {
    if (g && !g.dead) {
      g.dead = true;
      show(0);
    }
  }
  function onMove(e) {
    if (!g || g.dead)
      return;
    const p = e.touches && e.touches[0];
    // the site took the gesture, or the page scrolled sideways: it's the site's
    if (!p || e.touches.length !== 1 || e.defaultPrevented || window.scrollX !== g.sx) {
      kill();
      return;
    }
    const dx = p.clientX - g.x, dy = p.clientY - g.y, ax = Math.abs(dx), ay = Math.abs(dy);
    if (!g.dir) {
      if (ax < 12 && ay < 12)
        return;
      if (ay > ax * 0.7) {   // mostly vertical: a scroll
        kill();
        return;
      }
      g.dir = 1;
    } else if (++g.n % 2 === 0 && moved(g.at)) {   // the site is sliding something
      kill();
      return;
    } else if (ay > Math.max(48, ax * 0.8)) {
      kill();
      return;
    }
    let f = dx / (g.w * 0.25);  // threshold: a quarter of the width
    if ((f > 0 && !nav.back) || (f < 0 && !nav.fwd))
      f = 0;
    g.f = f;
    show(f);
  }
  addEventListener('touchstart', (e) => {
    if (g) {                     // a second finger, or a new gesture
      kill();
      finish();
    }
    if (!nav.swipe || !e.touches || e.touches.length !== 1)
      return;
    const vv = window.visualViewport;
    if (vv && vv.scale > 1.05)   // zoomed in: sideways moves are for panning
      return;
    const p = e.touches[0], w = innerWidth;
    if (p.clientX < w * 0.2 || p.clientX > w * 0.8)   // from the middle only
      return;
    const sel = getSelection && getSelection();
    if (sel && !sel.isCollapsed)  // selecting text: the handles need the moves
      return;
    const path = under(e);
    if (blocked(path))
      return;
    g = { x: p.clientX, y: p.clientY, sx: window.scrollX, w, dir: 0, f: 0, n: 0, dead: false, at: lefts(path) };
    // Added now, after the page's own handlers: each touchmove then shows
    // whether one of them called preventDefault.
    addEventListener('touchmove', onMove, { passive: true });
  }, { capture: true, passive: true });
  addEventListener('touchend', () => {
    const s = finish();
    if (!s || s.dead)
      return;
    if (!(s.dir && Math.abs(s.f) >= 1) || moved(s.at)) {
      show(0);
      return;
    }
    // A carousel may slide only now, when the finger lifts: look again.
    setTimeout(() => {
      show(0);
      if (!moved(s.at))
        ipcRenderer.send('page:swipe', { go: s.f > 0 ? 'back' : 'fwd' });
    }, 150);
  }, { capture: true, passive: true });
  addEventListener('touchcancel', () => { kill(); finish(); }, { capture: true, passive: true });
  addEventListener('pagehide', () => { kill(); finish(); });

  // ---- the scroll position after Back and Forward
  // Chromium keeps each history entry's offset and applies it while the page
  // loads. Electron has no back-forward cache, so Back loads the page again,
  // and content a script adds after the load event comes too late: the page
  // stays at the top. So the offset goes to the main process too (per tab
  // and entry), and a page reached by Back or Forward that is still at the
  // top when loaded is scrolled there once its content is tall enough. Not
  // if the page or the user has moved it, and for 5 s at most.
  let scrollTimer = 0;
  addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => ipcRenderer.send('page:scroll', { url: location.href, y: scrollY }), 250);
  }, { passive: true });
  let touched = false;
  for (const ev of ['touchstart', 'wheel', 'keydown', 'mousedown'])
    addEventListener(ev, () => { touched = true; }, { capture: true, passive: true });
  function navType() {
    try {
      const n = performance.getEntriesByType('navigation')[0];
      return n ? n.type : '';
    } catch (e) {
      return '';
    }
  }
  if (navType() === 'back_forward') {
    const url = location.href;
    const want = ipcRenderer.invoke('page:scroll-get', url).catch(() => 0);
    const restore = () => want.then((y) => {
      y = Math.round(+y || 0);
      if (y < 100 || touched || scrollY > 20 || location.href !== url)
        return;
      const t0 = performance.now();
      (function wait() {
        if (touched || scrollY > 20 || location.href !== url || performance.now() - t0 > 5000)
          return;
        if (document.documentElement.scrollHeight - innerHeight >= y - 1) {
          scrollTo(0, y);
          if (pcfg.stats)
            ipcRenderer.send('page:raf', `[scroll] restored to ${y} px, ${Math.round(performance.now() - t0)} ms after loading`);
          return;
        }
        setTimeout(wait, 100);
      })();
    });
    if (document.readyState === 'complete')
      restore();
    else
      addEventListener('load', restore, { once: true });
  }

  // ---- media state when stats are on: [media] lines every 2 s while a
  // video plays or changes (decoded frames, size, error, the stream's codecs).
  function mediaStats() {
    const codecs = [];
    addEventListener('myoni-mse', (e) => {
      const c = typeof e.detail === 'string' ? e.detail.replace(/\s+/g, '') : '';
      if (c && codecs.indexOf(c) < 0 && codecs.length < 6)
        codecs.push(c);
    });
    try {
      contextBridge.executeInMainWorld({
        func: () => {
          for (const MS of [window.MediaSource, window.ManagedMediaSource]) {
            if (!MS || MS.prototype.__myoniWrapped)
              continue;
            const real = MS.prototype.addSourceBuffer;
            Object.defineProperty(MS.prototype, '__myoniWrapped', { value: true });
            MS.prototype.addSourceBuffer = function (type) {
              try { dispatchEvent(new CustomEvent('myoni-mse', { detail: String(type) })); } catch (e) { /* only stats */ }
              return real.apply(this, arguments);
            };
          }
        },
      });
    } catch (e) { /* no codecs then */ }
    let lastKey = '';
    setInterval(() => {
      const vs = document.querySelectorAll('video');
      if (!vs.length)
        return;
      const parts = [];
      vs.forEach((v, i) => {
        if (i > 2)
          return;
        const q = v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : null;
        parts.push(`v${i} rs=${v.readyState} ${v.paused ? 'paused' : 'playing'} t=${v.currentTime.toFixed(1)} ` +
          `${v.videoWidth}x${v.videoHeight} frames=${q ? q.totalVideoFrames : '?'} dropped=${q ? q.droppedVideoFrames : '?'}` +
          (v.error ? ` error=${v.error.code}:${String(v.error.message || '').slice(0, 120)}` : '') +
          ` src=${(v.currentSrc || '').split(':')[0] || '-'}`);
      });
      const line = parts.join(' | ') + (codecs.length ? ` | codecs ${codecs.join(' ')}` : '');
      // while playing, every time; otherwise when something besides the clock changed
      const key = line.replace(/t=[\d.]+ /g, '').replace(/frames=\d+ dropped=\d+/g, '');
      if (key !== lastKey || [...vs].some((v) => !v.paused)) {
        ipcRenderer.send('page:raf', '[media] ' + line);
        lastKey = key;
      }
    }, 2000);
  }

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
      mediaStats();
    }
  }
  ipcRenderer.invoke('page:cfg').then(setCfg).catch(() => {});
  ipcRenderer.on('page:cfg', (e, c) => setCfg(c));
}
