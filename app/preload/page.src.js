// page.js -- preload for web pages: runs in every frame, sandboxed, in an
// isolated world (the page can't see or call any of this). Built from
// page.src.js by tools/gen-preload.py, which inlines the include below.
//   - keyboard: shared/kbdfield.js reports the focused text field; typed text
//     comes back as kbd:apply (to the frame that reported focus);
//   - top frame only: frame timing when stats are on ([raf] lines), and a
//     phone's navigator.userAgentData for page scripts.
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
