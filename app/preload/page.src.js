// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// page.js -- preload for web pages: runs in every frame, sandboxed, in an
// isolated world (the page can't see or call any of this). Built from
// page.src.js by tools/gen-preload.py, which inlines the include below.
//   - keyboard: shared/kbdfield.js reports the focused text field; typed text
//     comes back as kbd:apply (to the frame that reported focus);
//   - every frame: turning a fullscreen video's picture (a button), cookie
//     pop-ups answered (main/consent.js), file inputs (main/files.js),
//     dropdowns (main/choices.js);
//   - top frame only: pinch zoom on, swipe for back/forward, the floating
//     bar's part (room at the end, scroll reports, docking), the scroll position after
//     Back, frame timing and media state when stats are on ([raf] and
//     [media] lines), and a phone's navigator.userAgentData for page scripts.
'use strict';

const { ipcRenderer, contextBridge, webFrame } = require('electron');

// @include ../shared/keep.js


// @include ../shared/kbdfield.js
// @include ../shared/trdom.js
// @include ../shared/logins.js

const isTop = window === window.top;
const PINCH_MAX = 5;   // as main/tabs.js
let pcfg = { stats: false };

// Fixed backgrounds scroll with the page (as Safari on iPhone has always
// had them). Chromium can't move a page over a background-attachment: fixed
// background on the compositor: every scroll frame repaints and re-rasters
// the whole view on the page's main thread (palemoon.org, a PC fling: 87
// repaints and 1468 raster jobs against 0 and 12 with this rule), so the
// phone drops frames and moving text smears and judders ("shimmers"). A
// user-origin !important rule wins over the site's own, !important included.
// Inserted at document start in every frame, before the first paint.
try {
  webFrame.insertCSS('*, *::before, *::after { background-attachment: scroll !important; }', { cssOrigin: 'user' });
} catch (e) { /* not Electron's preload */ }

// @include ../shared/dom.js
// A theme icon (runtime/js/theme.js) as a white canvas, or null without the theme.
function themeIcon(name) {
  let ic = null;
  try {
    ic = ipcRenderer.sendSync('page:icon', name);
  } catch (e) {
    return null;
  }
  if (!ic || !ic.w || !ic.h || !ic.a)
    return null;
  const c = document.createElement('canvas');
  c.width = ic.w;
  c.height = ic.h;
  const a = atob(ic.a);
  const img = new ImageData(ic.w, ic.h);
  for (let i = 0; i < a.length; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = a.charCodeAt(i);
  }
  c.getContext('2d').putImageData(img, 0, 0);
  return c;
}

// ---- the screen in CSS pixels, as phone browsers report it. Myoni lays
// pages out with page zoom (2.5x on the phone), and Chromium reports the
// screen and the window's outer size in device pixels whatever the zoom:
// 1032 px wide for a 413 px wide page. Pages that size things from the
// screen got them 2.5x too big (YouTube's fullscreen put the video below the
// bottom edge). devicePixelRatio includes the zoom. The window's outer size
// is never less than the page's, as in any browser: YouTube's player centres
// a fullscreen video in it, and leaves it at the top when it is 0. (CSS
// device-width media queries still see device pixels.)
try {
  contextBridge.executeInMainWorld({
    func: () => {
      // (a Proxy of Chromium's own function, as all replaced ones below: its
      // name, its errors, and no source of ours in a page that prints it)
      const ap = Reflect.apply;
      const css = (get, k) => new Proxy(get, { __proto__: null, apply(f, self, a) {
        const v = Math.round(ap(f, self, a) / (window.devicePixelRatio || 1));
        return window !== window.top ? v : k === 'outerWidth' ? Math.max(v, window.innerWidth) : k === 'outerHeight' ? Math.max(v, window.innerHeight) : v;
      } });
      for (const [o, keys] of [[Screen.prototype, ['width', 'height', 'availWidth', 'availHeight']],
                               [window, ['outerWidth', 'outerHeight']]]) {
        for (const k of keys) {
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (d && d.get)
            Object.defineProperty(o, k, { get: css(d.get, k), set: d.set, enumerable: d.enumerable, configurable: true });
        }
      }
    },
  });
} catch (e) { /* device pixels then */ }

// ---- fingerprinting (main/identity.js; main/index.js page:fp), in the
// page's world before its own scripts, in every frame:
//   - presenting as Android: no plugins and no PDF viewer (Chrome on
//     Android has none; Electron lists five PDF ones), and the graphics
//     chip's name as Android's GL drivers give it ("Mali-G615 MC2", vendor
//     "ARM") rather than ANGLE's Linux form ("ANGLE (ARM, Mali-G615 MC2,
//     OpenGL ES 3.2)");
//   - the noise setting: canvas, WebGL and audio readouts changed a little,
//     the same way for the same site all session (a seed per site and
//     session, from main): one site's fingerprint doesn't match another's
//     or the next session's, and reading twice gives the same answer (bot
//     checks notice answers that change). As Brave's "farbling".
// Tab sleeping (main/index.js): a page the user typed in isn't put to sleep
// (its text might not come back). Told once a document, from any frame; a
// key the page sends itself (untrusted) doesn't count.
{
  let told = false;
  addEventListener('input', (e) => {
    if (told || !e.isTrusted)
      return;
    told = true;
    ipcRenderer.send('page:typed');
  }, true);
}

// A tap or key in a frame, for the tabs it may open (main/tabs.js): the main
// process sees only the top page's own. The page's own events don't count.
if (!isTop)
  for (const type of ['touchend', 'mousedown', 'keydown'])
    addEventListener(type, (e) => {
      if (e.isTrusted)
        ipcRenderer.send('page:tapped');
    }, { capture: true, passive: true });

try {
  const fp = ipcRenderer.sendSync('page:fp');
  if (fp && (fp.android || fp.noise)) {
    contextBridge.executeInMainWorld({ args: [fp], func: (F) => {
      // For a window, then for the blank frames in it as they are first
      // touched: Electron runs no preload in a frame's first, empty page, and
      // its functions were the real ones there (its answers too: a bot check
      // that asks both saw plugins in the frame and none in the page).
      const ap = Reflect.apply;
      // called through the real one (Proxy taken here, and a handler without
      // a prototype: a page's own traps would be handed the real function)
      const P = Proxy;
      const through = (real, apply) => new P(real, { __proto__: null, apply });
      const ours = new WeakSet(), known = WeakSet.prototype.has, keep = WeakSet.prototype.add;   // the getters of windows done
      const install = (window) => {
      const { Navigator, Document, ImageData, screen, document, Event, OffscreenCanvas,
              CanvasRenderingContext2D, OffscreenCanvasRenderingContext2D, HTMLCanvasElement, HTMLIFrameElement } = window;
      const getter = (proto, key, wrap) => {
        const d = proto && Object.getOwnPropertyDescriptor(proto, key);
        if (!d || !d.get)
          return;
        const real = d.get;
        Object.defineProperty(proto, key, Object.assign({}, d, { get: through(real, (f, self, a) => wrap(ap(f, self, a))) }));
      };
      // (Reflect.apply, taken here: a page's own Function.prototype.call or
      // apply would be handed the real method)
      const REAL = new Map();   // prototype -> its real getImageData
      const method = (proto, key, wrap) => {
        const real = proto && proto[key];
        if (typeof real !== 'function')
          return;
        if (key === 'getImageData')
          REAL.set(proto, real);
        Object.defineProperty(proto, key, { value: through(real, (f, self, a) => ap(wrap, self, [f, a])), writable: true, configurable: true, enumerable: true });
      };
      if (F.android) {
        // an empty PluginArray / MimeTypeArray: the real one, seen empty
        const seen = new WeakMap();
        const empty = (arr) => {
          if (!arr || typeof arr !== 'object')
            return arr;
          let p = seen.get(arr);
          if (!p) {
            const proto = Object.getPrototypeOf(arr);
            p = new P(arr, {
              __proto__: null,
              get(t, k) {
                if (k === 'length')
                  return 0;
                if (k === 'item' || k === 'namedItem')
                  return { [k]() { return null; } }[k];
                if (k === Symbol.iterator)
                  return function* values() {};
                if (typeof k === 'string' && !(k in proto))
                  return undefined;
                const v = Reflect.get(t, k, t);
                return typeof v === 'function' ? v.bind(t) : v;
              },
              has: (t, k) => (typeof k === 'string' && !(k in proto) ? false : Reflect.has(t, k)),
              ownKeys: () => [],
              getOwnPropertyDescriptor: () => undefined,
            });
            seen.set(arr, p);
          }
          return p;
        };
        getter(Navigator.prototype, 'plugins', empty);
        getter(Navigator.prototype, 'mimeTypes', empty);
        getter(Navigator.prototype, 'pdfViewerEnabled', () => false);
        // window.orientation and orientationchange, as Chrome on Android
        // has them (Chromium builds them only there), from the screen's
        // orientation. Bot checks count them: with no plugins and neither
        // of these, Bing's (a BotD) took Myoni for a headless browser
        // ("B=Q") and turned its picture searches away (2026-12-19).
        try {
          const so = screen.orientation;
          if (so && !('orientation' in window)) {
            const angle = () => { const a = so.angle | 0; return a === 270 ? -90 : a; };
            Object.defineProperty(window, 'orientation', { get: through(Object.getOwnPropertyDescriptor(window.Screen.prototype, 'orientation').get, () => angle()), configurable: true, enumerable: true });
            let handler = null;
            Object.defineProperty(window, 'onorientationchange', {
              get: through(Object.getOwnPropertyDescriptor(window, 'onresize').get, () => handler),
              set: through(Object.getOwnPropertyDescriptor(window, 'onresize').set, (s, self, a) => { handler = typeof a[0] === 'function' ? a[0] : null; }),
              configurable: true, enumerable: true,
            });
            so.addEventListener('change', () => {
              const ev = new Event('orientationchange');
              window.dispatchEvent(ev);
              if (handler)
                try { handler.call(window, ev); } catch (err) { setTimeout(() => { throw err; }); }
            });
          }
        } catch (e) { /* none then */ }
        const ANGLE = /^ANGLE \((.+?), (.+), (?:OpenGL ES|OpenGL|Vulkan)[^)]*\)$/;
        for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
          method(C && C.prototype, 'getParameter', function (real, a) {
            const v = ap(real, this, a);
            if ((a[0] === 0x9245 || a[0] === 0x9246) && typeof v === 'string') {
              const m = ANGLE.exec(String(ap(real, this, [0x9246])));
              if (m)
                return a[0] === 0x9245 ? m[1] : m[2];
            }
            return v;
          });
        }
      }
      if (F.noise) {
        // a hash of the seed and a position: the same each read
        const imul = Math.imul, Math_trunc = Math.trunc, ArrayBuffer_isView = ArrayBuffer.isView;
        const h = (n) => {
          let x = (F.seed ^ imul(n, 0x9e3779b1)) >>> 0;
          x = imul(x ^ (x >>> 16), 0x85ebca6b);
          x = imul(x ^ (x >>> 13), 0xc2b2ae35);
          return (x ^ (x >>> 16)) >>> 0;
        };
        // about one pixel in 24 with its lowest red, green or blue bit set
        // to what the hash says (set, not flipped: a readout drawn back and
        // read again would have flipped it back), by its place on the
        // canvas (x0, y0: the readout's corner), so a part read alone and
        // the whole say the same. Untouched (clear) pixels stay so.
        const pixels = (data, w, x0, y0, up) => {
          for (let i = 0, x = 0, y = 0; i + 3 < data.length; i += 4) {
            if (data[i + 3] !== 0) {
              const r = h((up ? y0 - y : y0 + y) * 32768 + x0 + x);
              if (r % 24 === 0) {
                const k = i + ((r >>> 8) % 3);
                data[k] = (data[k] & 0xfe) | ((r >>> 16) & 1);
              }
            }
            if (++x === w) {
              x = 0;
              y++;
            }
          }
        };
        // What the page could swap for its own to get at the real readout,
        // taken before its scripts run
        const get = (proto, key) => { const d = proto && Object.getOwnPropertyDescriptor(proto, key); return d && d.get; };
        const make = Document.prototype.createElement;
        const HC = window.HTMLCanvasElement && HTMLCanvasElement.prototype;
        const OC = window.OffscreenCanvas && OffscreenCanvas.prototype;
        const C2D = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
        const O2D = window.OffscreenCanvasRenderingContext2D && OffscreenCanvasRenderingContext2D.prototype;
        const dataOf = get(ImageData.prototype, 'data'), wOf = get(ImageData.prototype, 'width');
        const STRIP = 1024;   // rows at a time: a huge canvas is noised too
        method(C2D, 'getImageData', getData);
        method(O2D, 'getImageData', getData);
        function getData(real, a) {
          const d = ap(real, this, a);
          // (a negative size reads to the left of or above the corner)
          const x = Math_trunc(a[0]), y = Math_trunc(a[1]), w = Math_trunc(a[2]), ht = Math_trunc(a[3]);
          pixels(ap(dataOf, d, []), ap(wOf, d, []), w < 0 ? x + w : x, ht < 0 ? y + ht : y);
          return d;
        }
        // a noised copy of a canvas, for its exports
        const copier = (C, X, create) => {
          if (!C || !X)
            return null;
          const wGet = get(C, 'width'), hGet = get(C, 'height'), context = C.getContext;
          const draw = X.drawImage, read = REAL.get(X), write = X.putImageData;
          return (cv) => {
            const w = ap(wGet, cv, []), ht = ap(hGet, cv, []);
            if (!w || !ht)
              return cv;
            const c = create(w, ht);
            const x = ap(context, c, ['2d']);
            ap(draw, x, [cv, 0, 0]);
            for (let y = 0; y < ht; y += STRIP) {
              const d = ap(read, x, [0, y, w, ht - y < STRIP ? ht - y : STRIP]);
              pixels(ap(dataOf, d, []), w, 0, y);
              ap(write, x, [d, 0, y]);
            }
            return c;
          };
        };
        const wSet = HC && Object.getOwnPropertyDescriptor(HC, 'width').set, hSet = HC && Object.getOwnPropertyDescriptor(HC, 'height').set;
        const copy = copier(HC, C2D, (w, ht) => {
          const c = ap(make, document, ['canvas']);
          ap(wSet, c, [w]);
          ap(hSet, c, [ht]);
          return c;
        });
        const Off = window.OffscreenCanvas;
        const copyOff = copier(OC, O2D, (w, ht) => new Off(w, ht));
        method(HC, 'toDataURL', function (real, a) { return ap(real, copy(this), a); });
        method(HC, 'toBlob', function (real, a) { return ap(real, copy(this), a); });
        if (copyOff)
          method(OC, 'convertToBlob', function (real, a) { return ap(real, copyOff(this), a); });
        const bufH = [window.WebGLRenderingContext, window.WebGL2RenderingContext].map((C) => get(C && C.prototype, 'drawingBufferHeight'));
        [window.WebGLRenderingContext, window.WebGL2RenderingContext].forEach((C, n) => {
          method(C && C.prototype, 'readPixels', function (real, a) {
            const r = ap(real, this, a);
            const out = a[6];
            // (rows from the bottom: the same places as the canvas's exports)
            if (out && ArrayBuffer_isView(out) && out.BYTES_PER_ELEMENT === 1)
              pixels(a[7] ? out.subarray(a[7]) : out, a[2] | 0, a[0] | 0, ap(bufH[n], this, []) - 1 - (a[1] | 0), true);
            return r;
          });
        });
        // audio: each sample scaled by a tiny factor of its own (below what
        // anyone hears: 1e-7), once per buffer
        const done = new WeakSet(), has = WeakSet.prototype.has, add = WeakSet.prototype.add;
        const samples = (arr, from) => {
          for (let i = 0; i < arr.length; i++)
            arr[i] *= 1 + ((h(from + i + 7) & 0xff) - 128) * 1e-9;
        };
        const AB = window.AudioBuffer && AudioBuffer.prototype;
        method(AB, 'getChannelData', function (real, a) {
          const d = ap(real, this, a);
          if (!ap(has, done, [d])) {
            ap(add, done, [d]);
            samples(d, 0);
          }
          return d;
        });
        method(AB, 'copyFromChannel', function (real, a) {
          const r = ap(real, this, a);
          if (a[0] && typeof a[0].length === 'number')
            samples(a[0], a[2] | 0);   // (as the whole channel has them)
          return r;
        });
        const AN = window.AnalyserNode && AnalyserNode.prototype;
        method(AN, 'getFloatFrequencyData', function (real, a) {
          const r = ap(real, this, a);
          if (a[0])
            for (let i = 0; i < a[0].length; i++)
              a[0][i] += ((h(i + 11) & 0xff) - 128) * 1e-5;
          return r;
        });
      }
      const into = (w) => {
        try {   // (another site's frame throws; one with its own preload has them)
          const f = w && w.document && w.HTMLIFrameElement && Object.getOwnPropertyDescriptor(w.HTMLIFrameElement.prototype, 'contentWindow').get;
          if (f && w !== window && !ap(known, ours, [f]))
            install(w);
        } catch (e) { /* not ours to touch */ }
      };
      getter(HTMLIFrameElement && HTMLIFrameElement.prototype, 'contentWindow', (w) => { into(w); return w; });
      getter(HTMLIFrameElement && HTMLIFrameElement.prototype, 'contentDocument', (d) => { into(d && d.defaultView); return d; });
      if (HTMLIFrameElement)
        ap(keep, ours, [Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get]);
      };
      install(window);
    } });
  }
} catch (e) { /* the engine's own values then */ }

// ---- the ad blocker's scriptlets (main/privacy.js), in the page's world
// before any of the page's own scripts, as uBlock Origin runs them. Each
// is self-contained; executeInMainWorld compiles it there itself, so the
// page's Content-Security-Policy doesn't apply to it.
// (The same call says whether videos wait for a tap: startAutoplay below.)
let startAutoplay = 'auto';
try {
  const got = ipcRenderer.sendSync('page:scriptlets', location.href);
  const scripts = got && got.scripts;
  if (got && got.autoplay === 'tap')
    startAutoplay = 'tap';
  if (Array.isArray(scripts)) {
    for (const code of scripts) {
      try {
        contextBridge.executeInMainWorld({ func: new Function(String(code)) });
      } catch (e) { /* one scriptlet failing doesn't stop the others */ }
    }
  }
} catch (e) { /* no ad blocker */ }

// ---- cookie pop-ups answered "reject" (main/consent.js): the main process
// sends autoconsent's engine and the rules for this address, or nothing
// (setting off, or a subframe no rule is for). It runs here, in the isolated
// world; its "eval" steps go back to the main process.
if (/^https?:$/.test(location.protocol)) {
  ipcRenderer.invoke('consent:init', location.href, isTop).then((r) => {
    if (!r || typeof r.code !== 'string')
      return;
    const mod = { exports: {} };
    new Function('module', 'exports', r.code)(mod, mod.exports);
    const AutoConsent = mod.exports.default;
    let ac = null;
    const send = (m) => {
      if (m && m.type === 'init') {
        // its init message answered from here (config given to the
        // constructor starts it before its DOM helpers exist)
        Promise.resolve().then(() => ac.receiveMessageCallback({ type: 'initResp', config: r.config, rules: r.rules }));
        return;
      }
      ipcRenderer.invoke('consent:msg', m).then((resp) => {
        if (resp && ac)
          ac.receiveMessageCallback(resp);
      }, () => {});
    };
    ac = new AutoConsent(send);
  }).catch((e) => { ipcRenderer.invoke('consent:msg', { type: 'autoconsentError', url: location.href, details: String(e) }).catch(() => {}); });
}

// ---- file uploads (main/files.js): a tap on a file input opens Myoni's
// picker in the bar instead of Chromium's chooser (which needs GTK or a
// portal Sailfish lacks); the chosen files come back as bytes and go into
// the input as File objects, with the input and change events a real pick
// fires. showPicker() on a file input goes the same way (as a click); only
// clicks with a user gesture open the picker.
try {
  contextBridge.executeInMainWorld({ func: () => {
    const P = HTMLInputElement.prototype;
    const sp = P.showPicker;
    if (typeof sp !== 'function')
      return;
    Object.defineProperty(P, 'showPicker', { configurable: true, writable: true, value: function showPicker() {
      if (this.type === 'file') {
        this.click();
        return undefined;
      }
      return sp.call(this);
    } });
  } });
} catch (e) { /* not Electron's preload */ }
let filePicking = false;
window.addEventListener('click', (e) => {
  const t = e.composedPath ? e.composedPath()[0] : e.target;
  if (!(t instanceof HTMLInputElement) || t.type !== 'file' || t.disabled)
    return;
  e.preventDefault();
  if (filePicking || !(navigator.userActivation && navigator.userActivation.isActive))
    return;
  filePicking = true;
  ipcRenderer.invoke('page:files', { accept: t.accept, multiple: t.multiple }).then((list) => {
    filePicking = false;
    if (!Array.isArray(list) || !list.length) {
      t.dispatchEvent(new Event('cancel', { bubbles: true }));
      return;
    }
    const dt = new DataTransfer();
    for (const f of list)
      dt.items.add(new File([f.data], String(f.name), { type: String(f.type || ''), lastModified: +f.lastModified || Date.now() }));
    t.files = dt.files;
    t.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    t.dispatchEvent(new Event('change', { bubbles: true }));
  }, () => { filePicking = false; });
}, true);

// ---- dropdowns (main/choices.js): Chromium on Linux opens a <select>'s
// options as a desktop pop-up window, which on the phone takes no touches.
// A tap (Chromium opens the list on mousedown, also for a touch tap) or
// showPicker() shows Myoni's list in the bar instead; the choice comes back
// as an index and fires input and change as a real one. Selects drawn as
// lists (multiple, size > 1) and customizable ones (appearance: base-select,
// whose list is part of the page) are left to Chromium.
function popupSelect(t) {
  if (!(t instanceof HTMLSelectElement) || t.multiple || t.size > 1 || t.disabled)
    return false;
  try {
    return getComputedStyle(t).appearance !== 'base-select';
  } catch (e) {
    return true;
  }
}
function selectTitle(t) {
  const lab = t.labels && t.labels[0] ? t.labels[0].textContent : '';
  return String(t.getAttribute('aria-label') || lab || t.title || '').replace(/\s+/g, ' ').trim();
}
let choosing = null;
function chooseFor(t) {
  if (choosing)
    return;
  choosing = t;
  const options = [];
  for (const o of t.options) {
    const g = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement : null;
    options.push({ label: String(o.label || o.text || '').replace(/\s+/g, ' ').trim(), group: g ? String(g.label || '') : '',
                   disabled: o.disabled || !!(g && g.disabled), hidden: o.hidden });
  }
  ipcRenderer.invoke('page:choose', { title: selectTitle(t), selected: t.selectedIndex, options }).then((i) => {
    choosing = null;
    if (!Number.isInteger(i) || i < 0 || i >= t.options.length || i === t.selectedIndex || !t.isConnected || t.disabled)
      return;
    t.selectedIndex = i;
    t.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    t.dispatchEvent(new Event('change', { bubbles: true }));
  }, () => { choosing = null; });
}
window.addEventListener('mousedown', (e) => {
  const t = e.composedPath ? e.composedPath()[0] : e.target;
  if (!e.isTrusted || e.button !== 0 || !popupSelect(t))
    return;
  e.preventDefault();   // no pop-up (and no focus: given here)
  try {
    t.focus({ preventScroll: true });
  } catch (err) { /* focus refused */ }
  chooseFor(t);
}, true);
// showPicker() from the page's world: a request the preload hears (only
// with a user gesture, as Chromium's own).
const choosePick = '__myoni_choose_' + Math.random().toString(36).slice(2);
window.addEventListener(choosePick, (e) => {
  const t = e.composedPath ? e.composedPath()[0] : e.target;
  if (popupSelect(t) && navigator.userActivation && navigator.userActivation.isActive)
    chooseFor(t);
}, true);
try {
  contextBridge.executeInMainWorld({ func: (name) => {
    const P = HTMLSelectElement.prototype;
    const sp = P.showPicker;
    if (typeof sp !== 'function')
      return;
    Object.defineProperty(P, 'showPicker', { configurable: true, writable: true, value: function showPicker() {
      if (this.multiple || this.size > 1 || getComputedStyle(this).appearance === 'base-select')
        return sp.call(this);
      if (!this.isConnected || this.disabled)
        throw new DOMException('The select is not available.', 'InvalidStateError');
      if (!(navigator.userActivation && navigator.userActivation.isActive))
        throw new DOMException('showPicker() needs a user gesture.', 'NotAllowedError');
      this.dispatchEvent(new CustomEvent(name, { composed: true }));
      return undefined;
    } });
  }, args: [choosePick] });
} catch (e) { /* not Electron's preload */ }

// ---- videos start after a tap (Settings, Performance: Videos start;
// pcfg.autoplay 'tap'; 0.4.0 step 11, off until a phone A/B wins). Chromium's
// own policy (user-gesture-required) still lets muted videos play by
// themselves (Reddit's feed): here a video that starts with no tap in the
// last 5 s (navigator.userActivation) is paused at its play event, in the
// page itself and in every shadow root the page makes (a player's video
// there: the event stays inside). One started with a tap may go on and on;
// video calls (a MediaStream) are never held. Only in pages loaded while
// the setting says so (startAutoplay, known at the frame's start): with
// the default nothing of the page's own changes (attachShadow stays
// Chromium's). Set back to automatic, such a page holds no more videos.
const holdName = '__myoni_hold_' + Math.random().toString(36).slice(2);
let videosHeld = 0;
if (startAutoplay === 'tap') try {
  contextBridge.executeInMainWorld({ func: (name) => {
    let mode = 'tap';
    const allowed = new WeakSet();
    const held = () => dispatchEvent(new CustomEvent(name + '-held'));
    const check = (v) => {
      if (!(v instanceof HTMLMediaElement) || allowed.has(v))
        return;
      if (typeof MediaStream !== 'undefined' && v.srcObject instanceof MediaStream)
        return;
      if (navigator.userActivation && navigator.userActivation.isActive) {
        allowed.add(v);
        return;
      }
      if (mode === 'tap') {
        v.pause();
        held();
      }
    };
    const onPlay = (e) => check(e.composedPath ? e.composedPath()[0] : e.target);
    addEventListener(name, (e) => { mode = e.detail === 'tap' ? 'tap' : 'auto'; }, true);
    document.addEventListener('play', onPlay, true);
    const attach = Element.prototype.attachShadow;
    Object.defineProperty(Element.prototype, 'attachShadow', { configurable: true, writable: true, value: function attachShadow(init) {
      const root = attach.call(this, init);
      try {
        root.addEventListener('play', onPlay, true);
      } catch (e) { /* not a root */ }
      return root;
    } });
  }, args: [holdName] });
  addEventListener(holdName + '-held', () => {
    videosHeld++;
    if (pcfg.stats && videosHeld <= 20)
      ipcRenderer.send('page:raf', `[media] a video held until a tap (${videosHeld} on ${location.host})`);
  });
} catch (e) { /* not Electron's preload */ }
function tellAutoplay() {
  try {
    dispatchEvent(new CustomEvent(holdName, { detail: pcfg.autoplay === 'tap' ? 'tap' : 'auto' }));
  } catch (e) { /* none */ }
}

// ---- cameras (runtime/native/camera: the phone's cameras as V4L2 devices for
// Chromium, named "Back camera", "Front camera", "Back camera 2"). Chromium can't tell
// which way a Linux camera faces, so a page asking for facingMode got the
// first camera (the back one) or, asking for an exact one, nothing. Here
// facingMode is taken out of the request; once the camera is allowed (names
// show then), the first camera facing the right way takes the first one's place
// (no second question). Tracks and devices report facingMode as a phone's.
try {
  contextBridge.executeInMainWorld({ func: () => {
    const MD = window.MediaDevices && MediaDevices.prototype;
    if (!MD || typeof MD.getUserMedia !== 'function')
      return;
    const faceOf = (label) => (/^Back camera( \d+)?$/.test(label) ? 'environment' : /^Front camera( \d+)?$/.test(label) ? 'user' : '');
    const facing = (x) => (x && x.kind && /video/.test(x.kind) && faceOf(x.label)) || '';
    const asked = (v) => {
      if (!v || typeof v !== 'object' || v.facingMode === undefined || v.deviceId !== undefined)
        return null;
      let f = v.facingMode, exact = false;
      if (f && typeof f === 'object' && !Array.isArray(f)) {
        exact = f.exact !== undefined;
        f = exact ? f.exact : f.ideal;
      }
      if (Array.isArray(f))
        f = f[0];
      return f === 'user' || f === 'environment' ? { want: f, exact } : null;
    };
    const define = (o, name, fn) => Object.defineProperty(o, name, { configurable: true, writable: true, value: fn });
    const gum = MD.getUserMedia;
    define(MD, 'getUserMedia', async function getUserMedia(c) {
      const v = c && c.video;
      const a = asked(v);
      if (!a)
        return gum.call(this, c);
      const rest = Object.assign({}, v);
      delete rest.facingMode;
      const s = await gum.call(this, Object.assign({}, c, { video: Object.keys(rest).length ? rest : true }));
      const t = s.getVideoTracks()[0];
      if (!t || !facing(t) || facing(t) === a.want)
        return s;
      const d = (await this.enumerateDevices()).find((x) => x.kind === 'videoinput' && faceOf(x.label) === a.want);
      if (!d) {
        if (!a.exact)
          return s;
        s.getTracks().forEach((x) => x.stop());
        throw new OverconstrainedError('facingMode', 'No camera faces that way');
      }
      t.stop();
      s.removeTrack(t);
      const s2 = await gum.call(this, { video: Object.assign({}, rest, { deviceId: { exact: d.deviceId } }) });
      for (const x of s2.getVideoTracks())
        s.addTrack(x);
      return s;
    });
    const T = MediaStreamTrack.prototype;
    const settings = T.getSettings, caps = T.getCapabilities;
    define(T, 'getSettings', function getSettings() {
      const r = settings.call(this);
      if (facing(this) && !r.facingMode)
        r.facingMode = facing(this);
      return r;
    });
    const withFacing = (orig) => function getCapabilities() {
      const r = orig.call(this);
      if (r && facing(this) && !(r.facingMode && r.facingMode.length))
        r.facingMode = [facing(this)];
      return r;
    };
    if (typeof caps === 'function')
      define(T, 'getCapabilities', withFacing(caps));
    const I = window.InputDeviceInfo && InputDeviceInfo.prototype;
    if (I && typeof I.getCapabilities === 'function')
      define(I, 'getCapabilities', withFacing(I.getCapabilities));
  } });
} catch (e) { /* not Electron's preload */ }

// ---- location (main/geo.js): Chromium has no location provider on
// Sailfish, so navigator.geolocation is answered from here; positions come
// from the phone's positioning through the main process, after the site's
// permission (the bar's prompt). The page's world gets the same objects as
// Chromium's (GeolocationPosition etc., by prototype).
let geoSeq = 0;
const geoCbs = new Map();
ipcRenderer.on('geo:pos', (e, id, pos) => {
  const cb = geoCbs.get(id);
  if (cb)
    cb(pos);
});
const geoBridge = {
  get: (o) => ipcRenderer.invoke('geo:get', o).catch(() => ({ code: 2, msg: 'Position unavailable' })),
  watch(o, onPos, onErr) {
    const id = ++geoSeq;
    geoCbs.set(id, onPos);
    ipcRenderer.invoke('geo:watch', id, o).then((r) => {
      if (!r || r.code) {
        geoCbs.delete(id);
        onErr(r && r.code ? r.code : 2, (r && r.msg) || 'Position unavailable');
      }
    }, () => onErr(2, 'Position unavailable'));
    return id;
  },
  clear(id) {
    if (geoCbs.delete(id))
      ipcRenderer.send('geo:clear', id);
  },
};
try {
  contextBridge.executeInMainWorld({ args: [geoBridge], func: (B) => {
    if (typeof Geolocation !== 'function' || typeof GeolocationCoordinates !== 'function')
      return;
    const def = (proto, fields) => {
      const o = Object.create(proto);
      for (const k of Object.keys(fields))
        Object.defineProperty(o, k, { value: fields[k], enumerable: true });
      Object.defineProperty(o, 'toJSON', { value: function toJSON() {
        const r = {};
        for (const k of Object.keys(fields))
          r[k] = fields[k] && typeof fields[k] === 'object' && fields[k].toJSON ? fields[k].toJSON() : fields[k];
        return r;
      } });
      return o;
    };
    const position = (p) => def(GeolocationPosition.prototype, {
      coords: def(GeolocationCoordinates.prototype, {
        latitude: p.lat, longitude: p.lon, altitude: p.alt, accuracy: p.acc,
        altitudeAccuracy: p.altacc, heading: p.heading, speed: p.speed,
      }),
      timestamp: p.t,
    });
    const error = (code, msg) => def(GeolocationPositionError.prototype, { code, message: String(msg) });
    const call = (f, v) => { if (typeof f === 'function') setTimeout(() => f(v), 0); };
    const opts = (o) => ({
      enableHighAccuracy: !!(o && o.enableHighAccuracy),
      timeout: o && o.timeout !== undefined ? Number(o.timeout) : null,
      maximumAge: o && o.maximumAge !== undefined ? Number(o.maximumAge) : 0,
    });
    const need = (f) => {
      if (typeof f !== 'function')
        throw new TypeError("Failed to execute on 'Geolocation': parameter 1 is not of type 'Function'.");
    };
    const watching = new Map();  // the page's id -> ours
    let next = 1;
    const G = Geolocation.prototype;
    const methods = {
      getCurrentPosition(ok, fail, o) {
        need(ok);
        B.get(opts(o)).then((r) => (r && r.pos ? call(ok, position(r.pos))
          : call(fail, error((r && r.code) || 2, (r && r.msg) || 'Position unavailable'))));
      },
      watchPosition(ok, fail, o) {
        need(ok);
        const id = next++;
        const ours = B.watch(opts(o), (p) => { if (watching.has(id)) call(ok, position(p)); },
                             (code, msg) => { watching.delete(id); call(fail, error(code, msg)); });
        watching.set(id, ours);
        return id;
      },
      clearWatch(id) {
        const ours = watching.get(id);
        if (ours !== undefined) {
          watching.delete(id);
          B.clear(ours);
        }
      },
    };
    for (const k of Object.keys(methods))
      Object.defineProperty(G, k, { value: methods[k], writable: true, configurable: true, enumerable: true });
  } });
} catch (e) { /* Chromium's own then */ }

// ---- notifications (main/notify.js): Electron shows them with libnotify,
// which Sailfish lacks; the page's Notification is replaced by one that
// sends them to lipstick through the main process. Permission stays
// Chromium's (Notification.permission / requestPermission, the bar's
// prompt). Events: show, error, click (a tap), close.
const noteCbs = new Map();
const noteFire = (id, types) => {
  const cb = noteCbs.get(id);
  if (!cb)
    return;
  if (types.includes('close'))
    noteCbs.delete(id);
  for (const t of types)
    cb(t);
};
ipcRenderer.on('notify:click', (e, id) => noteFire(id, ['click', 'close']));
ipcRenderer.on('notify:closed', (e, id) => noteFire(id, ['close']));
const noteBridge = {
  show(o, cb) {
    noteCbs.set(o.pageId, cb);
    ipcRenderer.invoke('notify:show', o).then((r) => {
      if (r && r.ok)
        cb('show');
      else
        noteFire(o.pageId, ['error', 'close']);
    }, () => noteFire(o.pageId, ['error', 'close']));
  },
  close(id) {
    if (noteCbs.delete(id))
      ipcRenderer.send('notify:close', id);
  },
};
try {
  contextBridge.executeInMainWorld({ args: [noteBridge], func: (B) => {
    const N0 = window.Notification;
    if (typeof N0 !== 'function')
      return;
    let seq = 0;
    const TYPES = ['show', 'error', 'click', 'close'];
    class Notification extends EventTarget {
      constructor(title, options) {
        super();
        if (arguments.length < 1)
          throw new TypeError("Failed to construct 'Notification': 1 argument required, but only 0 present.");
        const o = options || {};
        const id = ++seq;
        const fields = {
          title: String(title), body: String(o.body || ''), tag: String(o.tag || ''),
          icon: String(o.icon || ''), badge: String(o.badge || ''), image: String(o.image || ''),
          dir: o.dir || 'auto', lang: String(o.lang || ''), data: o.data === undefined ? null : o.data,
          silent: o.silent === undefined ? null : !!o.silent, requireInteraction: !!o.requireInteraction,
          renotify: !!o.renotify, timestamp: Number(o.timestamp) || Date.now(), actions: [],
          vibrate: [],
        };
        for (const k of Object.keys(fields))
          Object.defineProperty(this, k, { value: fields[k], enumerable: true });
        let closed = false;
        const fire = (type) => {
          if (type === 'close') {
            if (closed)
              return;
            closed = true;
          }
          const ev = new Event(type, { cancelable: type === 'click' });
          const h = this['on' + type];
          if (typeof h === 'function')
            try { h.call(this, ev); } catch (err) { setTimeout(() => { throw err; }); }
          this.dispatchEvent(ev);
        };
        Object.defineProperty(this, 'close', { value: function close() {
          B.close(id);
          setTimeout(() => fire('close'), 0);
        } });
        if (N0.permission !== 'granted') {
          setTimeout(() => { fire('error'); fire('close'); }, 0);
          return;
        }
        B.show({ pageId: id, title: fields.title, body: fields.body, tag: fields.tag, silent: !!fields.silent }, fire);
      }
      static get permission() { return N0.permission; }
      static requestPermission(cb) { return N0.requestPermission(cb); }
      static get maxActions() { return 0; }
    }
    for (const t of TYPES)
      Notification.prototype['on' + t] = null;
    Object.defineProperty(window, 'Notification', { value: Notification, writable: true, configurable: true, enumerable: false });
  } });
} catch (e) { /* Electron's own then */ }

// ---- the Web Share API (navigator.share), which Chromium has on Android,
// ChromeOS, Windows and Mac but not on Linux: sites' Share buttons find no
// navigator.share and fall back to their own copy-link boxes. Here it's
// Sailfish's share sheet (main/index.js page:share, sfoshelper "share"):
// a link as text/x-url with its title, or text. As the standard has it: a
// secure page, a user's tap just before, http(s) links; files not taken
// (canShare says so). The promise resolves when the sheet is asked for.
const shareBridge = {
  // the tap checked here too, in this world: the page's own world can fake
  // navigator.userActivation (a getter of its own), this one can't
  share: (d) => (navigator.userActivation && navigator.userActivation.isActive
    ? ipcRenderer.invoke('page:share', d).then((r) => (r && r.ok ? '' : String((r && r.err) || 'AbortError')), () => 'AbortError')
    : Promise.resolve('NotAllowedError')),
};
try {
  contextBridge.executeInMainWorld({ args: [shareBridge], func: (B) => {
    if (!window.isSecureContext || typeof navigator.share === 'function')
      return;
    let busy = false;
    const fields = (data) => {
      if (data === undefined || data === null || typeof data !== 'object')
        throw new TypeError("Failed to execute 'share' on 'Navigator': No known share data fields supplied.");
      const has = ['title', 'text', 'url', 'files'].some((k) => data[k] !== undefined);
      if (!has)
        throw new TypeError("Failed to execute 'share' on 'Navigator': No known share data fields supplied.");
      let url = '';
      if (data.url !== undefined) {
        let u;
        try { u = new URL(String(data.url), document.baseURI); } catch (e) {
          throw new TypeError("Failed to execute 'share' on 'Navigator': Invalid URL");
        }
        if (!/^https?:$/.test(u.protocol))
          throw new TypeError("Failed to execute 'share' on 'Navigator': Invalid URL");
        url = u.href;
      }
      const files = data.files !== undefined && data.files !== null && Array.from(data.files).length > 0;
      return { title: data.title === undefined ? '' : String(data.title), text: data.text === undefined ? '' : String(data.text), url, files };
    };
    const share = function share(data) {
      let d;
      try { d = fields(data); } catch (e) { return Promise.reject(e); }
      if (d.files)
        return Promise.reject(new DOMException('Sharing files is not supported.', 'NotAllowedError'));
      if (!(navigator.userActivation && navigator.userActivation.isActive))
        return Promise.reject(new DOMException('Must be handling a user gesture to perform a share request.', 'NotAllowedError'));
      if (busy)
        return Promise.reject(new DOMException('An earlier share has not yet completed.', 'InvalidStateError'));
      if (!d.url && !d.text && !d.title)
        return Promise.reject(new TypeError("Failed to execute 'share' on 'Navigator': No known share data fields supplied."));
      busy = true;
      return B.share({ title: d.title.slice(0, 1000), text: d.text.slice(0, 100000), url: d.url.slice(0, 100000) }).then((err) => {
        busy = false;
        if (err)
          throw new DOMException('Share canceled', err === 'NotAllowedError' ? 'NotAllowedError' : 'AbortError');
      });
    };
    const canShare = function canShare(data) {
      try { const d = fields(data); return !d.files && !!(d.url || d.text || d.title); } catch (e) { return false; }
    };
    for (const [k, f] of [['share', share], ['canShare', canShare]])
      Object.defineProperty(Navigator.prototype, k, { value: f, writable: true, configurable: true, enumerable: true });
  } });
} catch (e) { /* no share then */ }

// ---- alert(), confirm() and prompt(): Myoni's own dialog (the toolbar's,
// main/index.js page:dialog). Electron draws its own with GTK, which Myoni
// hasn't got, and one alert() took Myoni down: the tabs have disableDialogs
// (main/tabs.js), and these take the page's calls where this preload runs
// (a frame it doesn't run in gets the quiet answers: nothing, false, null).
// Synchronous as the real ones: the page waits for the answer.
const dialogBridge = {
  ask: (type, message, def) => {
    try {
      const r = ipcRenderer.sendSync('page:dialog', { type, message: String(message).slice(0, 5000), def: String(def).slice(0, 5000) });
      return r && typeof r === 'object' ? { ok: !!r.ok, text: typeof r.text === 'string' ? r.text : null } : { ok: false, text: null };
    } catch (e) {
      return { ok: false, text: null };
    }
  },
};
try {
  contextBridge.executeInMainWorld({ args: [dialogBridge], func: (B) => {
    const str = (v) => { try { return v === undefined ? '' : String(v); } catch (e) { return ''; } };
    const alert = function alert(message) { B.ask('alert', str(message), ''); };
    const confirm = function confirm(message) { return !!B.ask('confirm', str(message), '').ok; };
    const prompt = function prompt(message, def) {
      const r = B.ask('prompt', str(message), def === undefined || def === null ? '' : str(def));
      return r.ok ? String(r.text === null ? '' : r.text) : null;
    };
    for (const [k, f] of [['alert', alert], ['confirm', confirm], ['prompt', prompt]])
      Object.defineProperty(window, k, { value: f, writable: true, configurable: true, enumerable: true });
  } });
} catch (e) { /* the quiet answers then */ }

const kf = sfeKbdField((o) => {
  if (o && o.vp && !isTop)
    return;
  ipcRenderer.send('page:kbd', o);
});
ipcRenderer.on('kbd:apply', (e, t, isPre, rs, rl) => kf.apply(String(t), !!isPre, rs | 0, rl | 0));
ipcRenderer.on('kbd:closed', () => kf.closed());
// keys for a frame in a process of its own (main/index.js page:kbd): the
// main process's key events reach only the top page's process
ipcRenderer.on('kbd:key', (e, name) => kf.key(String(name)));
ipcRenderer.on('kbd:reveal', () => kf.reveal());
// the caret or a selection moved by Myoni's own handles (shared/select.js)
const selCaretMoved = () => kf.moved();

// @include ../shared/select.js

// ---- frames the page writes (an iframe with no address filled by
// document.open()/write(): w3schools' Try it result, editors' previews):
// Electron runs no preload there, so Myoni's selection and caret
// (written.js, from main: page:written) are run into them from here, in
// their isolated world (999, this one's: the page can't reach it), with
// this frame's ipcRenderer for their few messages (__myoniKit). Looked for
// when the page has loaded, when a frame of it loads (written frames fire
// load at document.close()), and when the focus goes into a frame; a frame
// with a preload of its own, or done already, says so (__myoniPre,
// __myoniSel). Same-process frames only (webFrame's children; another
// site's frame is another process, with its own preload).
window.__myoniPre = true;
{
  const SEND = new Set(['page:context', 'page:copy', 'page:sel-gone', 'page:raf', 'page:buzz']);
  const ON = new Set(['page:sel-clear', 'page:cfg']);
  const hooks = new Map();   // channel -> the written frames' listeners
  window.__myoniKit = Object.freeze({
    send: (ch, ...a) => {
      if (SEND.has(ch))
        ipcRenderer.send(ch, ...a);
    },
    sendSync: (ch, ...a) => (ch === 'page:image' ? ipcRenderer.sendSync(ch, ...a) : null),
    invoke: (ch) => (ch === 'page:cfg' ? ipcRenderer.invoke(ch) : Promise.reject(new Error(String(ch)))),
    on: (ch, fn) => {
      if (!ON.has(ch) || typeof fn !== 'function')
        return;
      if (!hooks.has(ch)) {
        const set = new Set();
        hooks.set(ch, set);
        ipcRenderer.on(ch, (e, ...a) => {
          for (const f of set) {
            try {
              f(e, ...a);
            } catch (err) {
              set.delete(f);   // its frame is gone
            }
          }
        });
      }
      hooks.get(ch).add(fn);
    },
    // the caret moved by the frame's handles: this frame's keyboard bridge
    // looks after the written frame's fields (shared/kbdfield.js)
    moved: () => kf.moved(),
  });
  let src = null, timer = 0, asked = false;
  const CHECK = '!window.__myoniPre && !window.__myoniSel';
  const frames = () => {
    const out = [];
    const walk = (f, depth) => {
      for (let c = f.firstChild; c && out.length < 32; c = c.nextSibling) {
        out.push(c);
        if (depth < 3)
          walk(c, depth + 1);
      }
    };
    try {
      walk(webFrame, 0);
    } catch (e) { /* no such API */ }
    return out;
  };
  const run = (f) => {
    f.executeJavaScriptInIsolatedWorld(999, [{ code: CHECK }]).then((need) => {
      if (!need)
        return;
      if (src)
        return f.executeJavaScriptInIsolatedWorld(999, [{ code: src }]);
      if (asked)
        return;
      asked = true;
      ipcRenderer.invoke('page:written').then((code) => {
        if (typeof code === 'string' && code) {
          src = code;
          scan();
        }
      }).catch(() => {}).finally(() => {
        asked = false;
      });
    }).catch(() => {});
  };
  const scan = () => {
    timer = 0;
    if (!document.querySelector('iframe, frame'))
      return;
    for (const f of frames())
      run(f);
  };
  const soon = () => {
    if (!timer)
      timer = setTimeout(scan, 100);
  };
  addEventListener('load', (e) => {
    if (e.target === document || (e.target && /^(IFRAME|FRAME)$/.test(e.target.tagName)))
      soon();
  }, true);
  addEventListener('blur', soon);
  if (document.readyState !== 'loading')
    soon();
  else
    document.addEventListener('DOMContentLoaded', soon, { once: true });
}

// ---- a tap on a video player, in Myoni's log (main/index.js page:tap-log):
// what was under the finger, whether the page got its click, and the video
// before, 1.5 s and 6 s after (paused, how much it has: readyState 0 = no
// data yet; Reddit's feed on the phone: the play button of some videos took
// no taps, without an error). At most 20 a page.
let tapLogs = 0;
const playerOf = (path) => path.find((e) => e.localName && (/player/.test(e.localName) || e.localName === 'video'));
const videoIn = (p) => (p.localName === 'video' ? p : (p.shadowRoot && p.shadowRoot.querySelector('video')) || p.querySelector('video'));
let tapProbe = null;
addEventListener('touchstart', (e) => {
  tapProbe = null;
  if (e.touches.length !== 1 || tapLogs >= 20)
    return;
  const path = e.composedPath();
  const pl = playerOf(path);
  if (!pl)
    return;
  const v = videoIn(pl);
  const t = e.touches[0];
  tapProbe = { pl, v, x: t.clientX, y: t.clientY, at: e.timeStamp, before: v ? v.paused : null, click: '',
    under: path.slice(0, 3).map((x) => x.localName || '').join('<') };   // (no labels: they can name the video)
}, { capture: true, passive: true });
addEventListener('click', (e) => {
  if (tapProbe && !tapProbe.click) {
    const c = e.composedPath()[0];
    tapProbe.click = (c.localName || '?') + (e.defaultPrevented ? '(prevented)' : '');
  }
}, true);
addEventListener('touchend', (e) => {
  const tp = tapProbe;
  if (!tp)
    return;
  const t = e.changedTouches[0];
  if (!t || Math.hypot(t.clientX - tp.x, t.clientY - tp.y) > 12 || e.timeStamp - tp.at > 500)
    return;   // a drag or a hold, not a tap
  tapLogs++;
  const v = tp.v;
  const look = () => (v ? `${v.paused ? 'paused' : 'playing'} ready=${v.readyState} net=${v.networkState} t=${Math.round(v.currentTime * 10) / 10}` : 'no video');
  setTimeout(() => {
    tapProbe = tp === tapProbe ? null : tapProbe;
    const soon = look();
    setTimeout(() => ipcRenderer.send('page:tap-log', {
      player: tp.pl.localName, under: tp.under, click: tp.click || 'none',
      before: tp.before === null ? 'no video' : tp.before ? 'paused' : 'playing', soon, later: look(),
    }), 4500);
  }, 1500);
}, { capture: true, passive: true });

// ---- turning a fullscreen video's picture, to watch it sideways while the
// phone's orientation lock stays on. Myoni's button for it is drawn by the
// bar's view, shrunk to a disc over the page (main/index.js): a page can't
// show one, as Chromium makes everything outside the fullscreen element
// inert. Each tap there sends the angle (0, 90 or 270) to every frame;
// the one with a fullscreen video turns its picture. Only the picture
// turns, through the video's own rotate/scale/translate properties
// (Chromium's fullscreen style pins `transform` on the fullscreen element,
// not these). The site's controls can't turn with it: Chromium pins the
// fullscreen element to the window's (portrait) size, above any page or
// user style. So while turned they're hidden (inline styles: no page CSP
// stops those) and Myoni's own controls, turned, cover the page (the bar's
// view, ui/bar.js): this frame tells them the video's state (page:vstate)
// and takes their play, pause, seek and leave (page:vctl).
// Touches in fullscreen bring the button back (page:fs-touch).
const turn = { angle: 0, v: null, ro: null, touched: 0, hidden: [] };
const VEVENTS = ['play', 'pause', 'timeupdate', 'durationchange', 'seeked', 'ended', 'loadedmetadata'];
function vstateSend() {
  const v = turn.v;
  if (v && turn.angle)
    ipcRenderer.send('page:vstate', { paused: v.paused || v.ended, t: v.currentTime || 0, d: v.duration });
}
// The site's controls: everything in the fullscreen element beside the
// video's line of ancestors, hidden while turned; put back as they were.
function turnHide(on) {
  for (const [e, val, pri] of turn.hidden) {
    if (val)
      e.style.setProperty('visibility', val, pri);
    else
      e.style.removeProperty('visibility');
  }
  turn.hidden = [];
  const f = document.fullscreenElement, v = turn.v;
  if (!on || !f || !v || !f.contains(v))
    return;
  for (let n = v; n && n !== f; n = n.parentElement) {
    for (const c of n.parentElement ? n.parentElement.children : []) {
      if (c !== n) {
        turn.hidden.push([c, c.style.getPropertyValue('visibility'), c.style.getPropertyPriority('visibility')]);
        c.style.setProperty('visibility', 'hidden', 'important');
      }
    }
  }
}
function turnVideo() {
  const f = document.fullscreenElement;
  if (!f)
    return null;
  if (f.tagName === 'VIDEO')
    return f;
  let best = null, area = 0;
  for (const v of f.querySelectorAll('video')) {
    const a = v.offsetWidth * v.offsetHeight;
    if (a > area) {
      best = v;
      area = a;
    }
  }
  return best;
}
function turnClear(v) {
  for (const p of ['translate', 'rotate', 'scale'])
    v.style.removeProperty(p);
}
// The picture turned and as large as fits, centred: worked out from where it
// is upright (the box, and the picture inside it when letterboxed).
function turnApply() {
  const v = turn.v;
  if (!v)
    return;
  turnClear(v);
  if (!turn.angle || !v.isConnected)
    return;
  const r = v.getBoundingClientRect();
  if (r.width < 2 || r.height < 2)
    return;
  let cw = r.width, ch = r.height;
  const fit = getComputedStyle(v).objectFit;
  if ((fit === 'contain' || fit === 'scale-down') && v.videoWidth && v.videoHeight) {
    const k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight);
    cw = v.videoWidth * k;
    ch = v.videoHeight * k;
  }
  const W = innerWidth, H = innerHeight;
  const k = Math.min(W / ch, H / cw);
  const tx = W / 2 - (r.left + r.width / 2), ty = H / 2 - (r.top + r.height / 2);
  v.style.setProperty('translate', `${tx.toFixed(1)}px ${ty.toFixed(1)}px`, 'important');
  v.style.setProperty('rotate', `${turn.angle}deg`, 'important');
  v.style.setProperty('scale', k.toFixed(4), 'important');
}
function turnTo(v, angle) {
  turnHide(false);
  if (turn.v) {
    for (const ev of VEVENTS)
      turn.v.removeEventListener(ev, vstateSend);
  }
  if (turn.v && turn.v !== v) {
    turnClear(turn.v);
    turn.v.removeEventListener('resize', turnApply);
  }
  if (turn.ro) {
    turn.ro.disconnect();
    turn.ro = null;
  }
  turn.v = v;
  turn.angle = v ? angle : 0;
  if (!v)
    return;
  if (turn.angle) {
    turnHide(true);
    for (const ev of VEVENTS)
      v.addEventListener(ev, vstateSend);
    vstateSend();
  }
  // the site resizing its video, or a new one with another shape
  turn.ro = new ResizeObserver(() => turnApply());
  turn.ro.observe(v);
  v.addEventListener('resize', turnApply);
  turnApply();
}
ipcRenderer.on('page:turn', (e, angle) => {
  const v = turnVideo();
  if (v || turn.v)
    turnTo(v, [0, 90, 270].includes(angle) ? angle : 0);
});
ipcRenderer.on('page:vctl', (e, c) => {
  const v = turn.v;
  if (!c || typeof c !== 'object')
    return;
  if (c.op === 'exit') {
    if (document.fullscreenElement)
      document.exitFullscreen().catch(() => { /* already out */ });
  } else if (v && c.op === 'toggle') {
    if (v.paused || v.ended)
      Promise.resolve(v.play()).catch(() => { /* the site's to allow */ });
    else
      v.pause();
  } else if (v && c.op === 'seek' && Number.isFinite(+c.t) && Number.isFinite(v.duration)) {
    v.currentTime = Math.max(0, Math.min(v.duration - 0.25, +c.t));
  }
});
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && turn.v)
    turnTo(null, 0);
}, true);
// Going fullscreen always resizes the page on other phone browsers (their
// bars go), and some players put their picture in the middle only then. Under
// the floating bar a page has the whole window already and isn't resized: the
// picture stayed at the top (operator 2027-01-01). Told so here, unless a
// resize came by itself; and again while the picture isn't in the middle, for
// a player that wasn't ready for the first (YouTube's, presented with Linux: the
// resize comes some ms before the page is told it is fullscreen).
{
  let resized = 0;
  const low = () => {   // the picture not in the middle
    const v = turnVideo();
    if (!v)
      return false;
    const r = v.getBoundingClientRect();
    return r.height > 1 && r.height < innerHeight * 0.9 && Math.abs(r.top + r.height / 2 - innerHeight / 2) > innerHeight * 0.03;
  };
  addEventListener('resize', (e) => { if (e.isTrusted) resized = performance.now(); }, true);
  document.addEventListener('fullscreenchange', () => {
    const at = performance.now(), on = !!document.fullscreenElement;
    for (const ms of [30, 120, 200, 300, 450, 600, 900, 1300])
      setTimeout(() => {
        if (on === !!document.fullscreenElement && ((ms === 120 && resized < at - 100) || (on && low())))
          window.dispatchEvent(new Event('resize'));
      }, ms);
  }, true);
}
addEventListener('touchstart', (e) => {
  if (e.isTrusted && document.fullscreenElement && Date.now() - turn.touched > 500) {
    turn.touched = Date.now();
    ipcRenderer.send('page:fs-touch');
  }
}, { capture: true, passive: true });
addEventListener('resize', () => {
  if (turn.v)
    turnApply();
});

// Pinch zoom: the tab turns it on (main/tabs.js, setVisualZoomLevelLimits,
// kept in the tab's web preferences); each page sets it again here at once,
// for a renderer that has not had the preferences yet.
if (isTop) {
  try {
    webFrame.setVisualZoomLevelLimits(1, PINCH_MAX);
  } catch (e) {
    /* no webFrame (not Electron's preload): leave it */
  }
}

if (isTop) {
  // ---- swipe for back and forward (RooTitanium's gesture, its
  // smoke-test/test.qml swipeNavJs). Drag from the middle of the page: right
  // goes back, left goes forward, past a quarter of the width. Starting only
  // from the middle 80% keeps clear of Sailfish's edge swipes (first 60%; a
  // phone run's swipes started 57-69 of 413 px in, and were left out). Every listener
  // is passive: the site gets each touch as before. The gesture stays the
  // site's when the site uses it: elements whose touch-action leaves out
  // pan-x (maps, sliders), sideways scrollers, fields, video, canvas,
  // iframes, YouTube's progress bar; also a zoomed-in page, a text
  // selection, two fingers. Changed from RooTitanium for Chromium and
  // today's sites: preventDefault isn't taken as the site's claim (YouTube
  // prevents every move below its player, sideways too, and a carousel's
  // late preventDefault is ignored by Chromium anyway); instead, if an
  // element under the finger moves sideways during the swipe, or within
  // 150 ms of the finger lifting (a carousel sliding to its next card), the
  // swipe is the site's. And the moves are followed in the capture phase,
  // as pages may stop their propagation (YouTube does). The arrow is drawn
  // here, in a closed shadow root, so following the finger costs no IPC.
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
  const desc = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') +
    (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
  // Why the site keeps sideways moves under the finger; '' if it doesn't.
  function blocked(path) {
    if (!path.length)
      return 'no element';
    for (const el of path) {
      if (el.matches(SKIP))
        return `on ${desc(el)}`;
      const cs = getComputedStyle(el);
      const ta = cs.touchAction;
      // touch-action without pan-x: the site handles sideways moves itself
      if (ta && ta !== 'auto' && ta !== 'manipulation' && ta.indexOf('pan-x') < 0)
        return `touch-action ${ta} on ${desc(el)}`;
      if (el !== document.documentElement && el !== document.body) {
        const ox = cs.overflowX;
        if ((ox === 'auto' || ox === 'scroll') && el.scrollWidth > el.clientWidth + 2)
          return `sideways scroller ${desc(el)}`;
      }
    }
    return '';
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
  // The first element under the finger that has moved sideways, or null.
  function moved(l) {
    for (const [el, x] of l)
      if (el.isConnected && Math.abs(el.getBoundingClientRect().left - x) > 6)
        return el;
    return null;
  }
  // Stats runs: what became of each sideways gesture ([swipe] lines).
  function swipeLog(msg) {
    if (pcfg.stats)
      ipcRenderer.send('page:raf', `[swipe] ${location.host}: ${msg}`);
  }
  // The arrow: the theme's back and forward icons (drawn ones without it) on
  // a dark disc that takes the ambience's highlight once the swipe will go.
  function makeArrow() {
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;top:0;left:0;width:0;height:0;z-index:2147483647;pointer-events:none';
    const root = host.attachShadow({ mode: 'closed' });
    const icons = {};
    for (const [k, name, d] of [['back', 'icon-m-back', 'M19 12H5M11 6l-6 6 6 6'], ['fwd', 'icon-m-forward', 'M5 12h14M13 6l6 6-6 6']]) {
      icons[k] = themeIcon(name) || h('svg', { viewBox: '0 0 24 24' }, [h('path', { d })]);
      icons[k].classList.add('i');
    }
    const el = h('div', { class: 'a' }, [icons.back, icons.fwd]);
    styleInto(root,
      '.a{position:fixed;top:50%;width:52px;height:52px;margin-top:-26px;border-radius:26px;box-sizing:border-box;' +
      'background:rgba(0,0,0,.6);border:1px solid rgba(255,255,255,.18);box-shadow:0 2px 8px rgba(0,0,0,.35);' +
      'display:none;place-items:center;transition:background-color .12s;will-change:transform}' +
      `.a.on{background:${pcfg.hlbg || '#2f9be0'}}` +
      '.i{grid-area:1/1;width:30px;height:30px;display:none}.a.back .i.back,.a.fwd .i.fwd{display:block}' +
      'svg{fill:none;stroke:#fff;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}');
    root.append(el);
    icons.back.classList.add('back');
    icons.fwd.classList.add('fwd');
    (document.documentElement || document).appendChild(host);
    return { host, el, dir: 0 };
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
      arrow.el.classList.toggle('back', back);
      arrow.el.classList.toggle('fwd', !back);
      arrow.el.style.left = back ? `${-w}px` : '';
      arrow.el.style.right = back ? '' : `${-w}px`;
    }
    arrow.el.style.display = 'grid';
    arrow.el.style.transform = `translateX(${(back ? 1 : -1) * a * travel}px)`;
    arrow.el.style.opacity = String(0.35 + 0.65 * a);
    arrow.el.classList.toggle('on', a >= 1);
  }
  function finish() {
    removeEventListener('touchmove', onMove, { capture: true, passive: true });
    const s = g;
    g = null;
    return s;
  }
  function kill(why) {
    if (g && !g.dead) {
      g.dead = true;
      g.why = why;
      show(0);
    }
  }
  function onMove(e) {
    if (!g)
      return;
    const p = e.touches && e.touches[0];
    if (p) {
      g.dx = p.clientX - g.x;
      g.dy = p.clientY - g.y;
    }
    // This listener runs first (capture), so whether the page's handlers
    // called preventDefault shows on the previous move, read now. Only noted:
    // YouTube prevents every move below its player (its drag-to-minimise),
    // sideways ones too, while nothing there slides. A site that really
    // slides something sideways is caught by moved() below.
    const prev = g.last;
    g.last = e;
    if (prev && prev.defaultPrevented)
      g.prevented = true;
    if (g.dead || g.why)
      return;
    if (!p || e.touches.length !== 1)
      return kill('two fingers');
    // the page scrolled sideways: the move is the site's
    if (window.scrollX !== g.sx)
      return kill(`the page scrolled sideways (${g.sx} -> ${window.scrollX})`);
    if (g.blockedWhy)
      return;
    const dx = g.dx, dy = g.dy, ax = Math.abs(dx), ay = Math.abs(dy);
    if (!g.dir) {
      if (ax < 12 && ay < 12)
        return;
      if (ay > ax * 0.7) {   // mostly vertical: a scroll (not logged)
        g.dead = true;
        g.why = 'vertical';
        return;
      }
      g.dir = 1;
    } else {
      const m = ++g.n % 2 === 0 ? moved(g.at) : null;
      if (m)                               // the site is sliding something
        return kill(`${desc(m)} moved sideways`);
      if (ay > Math.max(48, ax * 0.8))
        return kill(`turned vertical (dx ${Math.round(dx)}, dy ${Math.round(dy)})`);
    }
    let f = dx / (g.w * 0.25);  // threshold: a quarter of the width
    g.raw = f;
    if ((f > 0 && !nav.back) || (f < 0 && !nav.fwd))
      f = 0;
    g.f = f;
    show(f);
  }
  // After a swipe is sent the arrow stays lit until the page changes:
  // Back loads the page again (no back-forward cache), which takes a moment.
  let pendingNav = 0;
  function navStarted() {
    clearTimeout(pendingNav);
    pendingNav = 0;
    show(0);
  }
  addEventListener('popstate', navStarted);
  addEventListener('touchstart', (e) => {
    if (!e.isTrusted)
      return;
    if (g) {                     // a second finger, or a new gesture
      kill('two fingers');
      finish();
    }
    if (!nav.swipe || !e.touches || e.touches.length !== 1)
      return;
    const p = e.touches[0], w = innerWidth;
    // Why this touch can't become a swipe ('' if it can). In stats runs a
    // blocked touch is still followed, to log the reason if it went sideways.
    let why = '';
    const vv = window.visualViewport;
    const sel = getSelection && getSelection();
    let path = null;
    if (vv && vv.scale > 1.05)   // zoomed in: sideways moves are for panning
      why = 'zoomed in';
    else if (p.clientX < w * 0.1 || p.clientX > w * 0.9)   // from the middle only
      why = `started at the edge (x ${Math.round(p.clientX)} of ${w})`;
    else if (sel && !sel.isCollapsed)  // selecting text: the handles need the moves
      why = 'text selected';
    else if (document.fullscreenElement)  // a video's controls, not pages
      why = 'fullscreen';
    else
      why = blocked(path = under(e));
    if (why && !pcfg.stats)
      return;
    g = { x: p.clientX, y: p.clientY, sx: window.scrollX, w, dir: 0, f: 0, raw: 0, n: 0, dx: 0, dy: 0,
          dead: false, why: '', blockedWhy: why, at: why ? [] : lefts(path), t0: performance.now() };
    // In the capture phase: pages that stop the moves' propagation (YouTube)
    // would hide them from a later listener.
    addEventListener('touchmove', onMove, { capture: true, passive: true });
  }, { capture: true, passive: true });
  addEventListener('touchend', () => {
    const s = finish();
    if (!s)
      return;
    const sideways = Math.abs(s.dx) > 40 && Math.abs(s.dx) > Math.abs(s.dy);
    if (s.blockedWhy) {
      if (sideways)
        swipeLog(`not a swipe, ${s.blockedWhy} (dx ${Math.round(s.dx)})`);
      return;
    }
    if (s.last && s.last.defaultPrevented)   // the last move, read after the page's handlers
      s.prevented = true;
    if (s.dead) {
      if (s.why !== 'vertical')
        swipeLog(`stopped: ${s.why}`);
      show(0);
      return;
    }
    const bad = moved(s.at);
    if (!(s.dir && Math.abs(s.f) >= 1) || bad) {
      show(0);
      if (bad)
        swipeLog(`stopped: ${desc(bad)} moved sideways`);
      else if (sideways)
        swipeLog(Math.abs(s.raw) >= 1 ? `no ${s.raw > 0 ? 'back' : 'forward'} page` :
          `too short (${Math.round(Math.abs(s.raw) * 100)}% of the way)`);
      return;
    }
    // A carousel may slide only now, when the finger lifts: look again.
    const go = s.f > 0 ? 'back' : 'fwd';
    setTimeout(() => {
      const m = moved(s.at);
      if (m) {
        show(0);
        swipeLog(`stopped: ${desc(m)} slid after release`);
        return;
      }
      ipcRenderer.send('page:swipe', { go });
      swipeLog(`${go === 'back' ? 'back' : 'forward'} (${Math.round(performance.now() - s.t0)} ms touch to sent` +
               `${s.prevented ? '; the page prevented the moves, nothing slid' : ''})`);
      pendingNav = setTimeout(navStarted, 3000);  // the arrow stays lit until then at most
    }, 150);
  }, { capture: true, passive: true });
  addEventListener('touchcancel', () => { kill('touch cancelled'); finish(); }, { capture: true, passive: true });
  addEventListener('pagehide', () => { kill('page left'); finish(); navStarted(); });

  // ---- the floating bar (main/index.js, "the floating bar"): room at the
  // page's end for the bar (a user stylesheet, before the first paint), which
  // way the page scrolls, its top and end, when it stops, and a look at its
  // layout (docked: the page ends above the bar). Reports only on a change:
  // a few per gesture. The document's own scrolling only: pages that scroll
  // inside an element of their own are docked.
  {
    let fl = { enabled: false, on: false, band: 0 };
    try {
      fl = ipcRenderer.sendSync('page:float') || fl;
    } catch (e) { /* not Electron's preload */ }
    let insetKey = null, insetPx = 0;
    const inset = () => {
      const want = fl.on && fl.band > 0 ? Math.round(fl.band / (devicePixelRatio || 1)) : 0;
      if (want === insetPx)
        return;
      if (insetKey) {
        try { webFrame.removeInsertedCSS(insetKey); } catch (e) { /* gone */ }
        insetKey = null;
      }
      insetPx = want;
      if (want) {
        try {
          insetKey = webFrame.insertCSS(`html::after { content: "" !important; display: block !important; ` +
            `position: static !important; float: none !important; clear: both !important; ` +
            `height: ${want}px !important; margin: 0 !important; padding: 0 !important; ` +
            `pointer-events: none !important; visibility: hidden !important; }`, { cssOrigin: 'user' });
        } catch (e) { insetPx = 0; }
      }
      for (const el of liftSet)
        liftPlace(el);
    };
    // The page's own small controls where the floating bar is (a chat
    // bubble, a back-to-top button, Discourse's post counter): lifted above
    // it, iOS Safari's way, the bar floating on. Fixed ones moved up (a
    // translate: no layout), sticky ones stick higher (their bottom: back in
    // place where the page ends). Inline styles (!important), as a chat
    // widget's bubble is often inside its shadow root (outland.no's), where
    // no stylesheet of ours reaches; what the page had there comes back when
    // the bar docks. One that grows tall (a chat bubble opening into a
    // panel) goes back down while it is.
    const liftSet = new Set();
    const liftInfo = new WeakMap();
    let liftWatch = null;
    const liftPlace = (el) => {
      const i = liftInfo.get(el);
      if (!i)
        return;
      if (!el.isConnected) {
        liftSet.delete(el);
        if (liftWatch)
          liftWatch.unobserve(el);
        return;
      }
      const up = insetPx && !i.tall ? insetPx : 0;
      if (up === i.up)
        return;
      i.up = up;
      if (up)
        el.style.setProperty(i.prop, i.sticky ? `calc(${i.b} + ${up}px)` : `0 -${up}px`, 'important');
      else if (i.was)
        el.style.setProperty(i.prop, i.was, i.wasPri);
      else
        el.style.removeProperty(i.prop);
    };
    const liftUp = (el, sticky) => {
      if (liftInfo.has(el))
        return;
      for (const x of liftSet)
        if (x.contains(el) || el.contains(x))
          return;
      const prop = sticky ? 'bottom' : 'translate';
      liftInfo.set(el, { sticky, prop, b: sticky ? getComputedStyle(el).bottom : '', up: 0, tall: false,
                         was: el.style.getPropertyValue(prop), wasPri: el.style.getPropertyPriority(prop) });
      liftSet.add(el);
      liftPlace(el);
      if (!liftWatch && typeof ResizeObserver === 'function') {
        liftWatch = new ResizeObserver((list) => {
          for (const x of list) {
            const i = liftInfo.get(x.target);
            if (i) {
              i.tall = x.contentRect.height >= innerHeight * 0.5;
              liftPlace(x.target);
            }
          }
        });
      }
      if (liftWatch)
        liftWatch.observe(el);
    };
    // Pages laid out out of flow (everything absolutely placed, the body 0
    // high: outland.no) have that room at their top instead. Then the room
    // is an element of our own at the end of what scrolls: placed when the
    // page is looked at, moved on whenever the page grows past it (looks,
    // scrolling). Never taken out to measure: the page would be shorter for
    // a moment and a reader at its end pulled up.
    let roomEl = null, roomTop = 0;
    const placeRoom = () => {
      const de = document.documentElement, se = document.scrollingElement || de;
      if (!insetPx || !de) {
        if (roomEl) {
          roomEl.remove();
          roomEl = null;
        }
        return;
      }
      if (roomEl) {
        roomGrown(se);
        return;
      }
      const end = se.scrollHeight;
      // the stylesheet's room is at the end: nothing to do
      if (de.getBoundingClientRect().bottom + scrollY >= end - 2)
        return;
      roomEl = document.createElement('myoni-room');
      roomEl.setAttribute('aria-hidden', 'true');
      roomTop = end;
      roomEl.style.cssText = `all: initial !important; display: block !important; position: absolute !important; ` +
        `left: 0 !important; top: ${end}px !important; width: 1px !important; height: ${insetPx}px !important; ` +
        `visibility: hidden !important; pointer-events: none !important;`;
      de.append(roomEl);
    };
    const roomGrown = (se) => {
      if (roomEl && se.scrollHeight > roomTop + insetPx + 1) {
        roomTop = se.scrollHeight;
        roomEl.style.setProperty('top', `${roomTop}px`, 'important');
      }
    };
    inset();
    // the page zoom changed (devicePixelRatio): the bar's height in CSS px too
    addEventListener('resize', () => {
      inset();
      if (roomEl)
        roomEl.style.setProperty('height', `${insetPx}px`, 'important');
    });

    // which way: down after 16 CSS px, up after 32, from the farthest point
    // the other way; the end: the very end, the room for the bar in view
    // (the bar is static there, in the room, under the page's last lines)
    let anchor = scrollY, dir = '', sent = '', idleT = 0, lookT = 0, early = true;
    // The page's height, read near its end or twice a second only: reading it
    // lays out a page that changes while it scrolls (Reddit's feed) on every
    // scroll event otherwise.
    let shKnown = 0, shAt = 0;
    const pageH = (se, y) => {
      const now = performance.now();
      if (now - shAt > 500 || y + 2 * innerHeight >= shKnown) {
        shKnown = se.scrollHeight;
        shAt = now;
      }
      return shKnown;
    };
    const report = () => {
      const se = document.scrollingElement || document.documentElement;
      const y = scrollY;
      const sh = pageH(se, y);
      if (roomEl && sh > roomTop + insetPx + 1)
        roomGrown(se);
      const top = y <= 8;
      const end = y >= sh - innerHeight - 4;
      if (y >= anchor) {
        if (dir === 'down' || y - anchor >= 16) {
          dir = 'down';
          anchor = y;
        }
      } else if (dir === 'up' || anchor - y >= 32) {
        dir = 'up';
        anchor = y;
      }
      const k = `${dir}${top ? 'T' : ''}${end ? 'E' : ''}`;
      if (k !== sent) {
        sent = k;
        ipcRenderer.send('page:fold', { dir, top, end });
      }
    };
    addEventListener('scroll', () => {
      if (!fl.enabled)
        return;
      if (fl.on)
        report();
      clearTimeout(idleT);
      idleT = setTimeout(() => {
        if (fl.on)
          ipcRenderer.send('page:fold', { idle: true });
        // things fixed along the bottom edge may come with scrolling
        if (Date.now() - lookT > 3000)
          look('scrolled');
      }, 300);
    }, { passive: true });

    // The layout: may the document scroll (its overflow not hidden, as
    // app-like pages that scroll inside an element of their own have it; not
    // whether it is taller than the window yet: content still coming in
    // would dock and undock the page on every visit), and is a control of
    // the page's own where the bar would cover it (fixed, or sticky to the
    // bottom; any width, as iOS Safari keeps its toolbar fixed under it:
    // Discourse's post counter)? Hit tests across the bar's band (cheap);
    // a control inside a fixed strip that ignores taps counts as the strip.
    // Overflow hidden while the page comes up may be its loading screen
    // (Discourse's splash): taken for an app-like page only with what one
    // has, a tall scroller of its own, or once the page has settled. The bar
    // went wide and then floated on every visit to a forum (operator
    // 2026-12-31).
    let loadAt = 0;
    const settling = () => !loadAt || performance.now() - loadAt < 2800;
    const innerScroller = () => {
      for (let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); el && el !== document.body && el !== document.documentElement; el = el.parentElement)
        if (el.clientHeight >= innerHeight * 0.4 && el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY))
          return true;
      return false;
    };
    // What docked the page may be there for a while only: a sheet or a menu
    // a tap opened (Discourse's post scrubber), a banner a tap closes. Once
    // it has gone the bar floats again; it used to stay docked until the page
    // was loaded again (operator 2027-01-01). Not for what comes and goes
    // with the scrolling (a bottom navigation that hides): the page would
    // change its height at every turn. Such a one is there from the start, or
    // comes back without a tap.
    let clickAt = 0, clearAt = 0, blocked = false, opened = false, watchT = 0;
    // A quick look: what is on top at a few points across the bar's band, is
    // it (mostly) something fixed? One hit test a point.
    const wideThere = () => {
      const y = innerHeight - Math.max(12, Math.round((fl.band || 0) / (devicePixelRatio || 1) / 2));
      let n = 0;
      for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        for (let el = document.elementFromPoint(innerWidth * fx, y); el && el !== document.body && el !== document.documentElement;
          el = el.parentElement || (el.parentNode && el.parentNode.host) || null) {
          const cs = getComputedStyle(el);
          if (cs.position === 'fixed' || (cs.position === 'sticky' && cs.bottom !== 'auto')) {
            n++;
            break;
          }
        }
      }
      return n >= 3;
    };
    const pageScrolls = () => {
      let ov = getComputedStyle(document.documentElement).overflowY;
      if (ov === 'visible')
        ov = getComputedStyle(document.body).overflowY;
      return !/hidden|clip/.test(ov);
    };
    // Or taken out of the page or hidden outright, without a tap (a cookie
    // banner Myoni answered: main/consent.js). Three times a page at most
    // without a tap in between, for a navigation that comes and goes so.
    let blockers = [], free = 3;
    const leftPage = () => blockers.length > 0 && blockers.every((el) => !el.isConnected ||
      !el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    setInterval(() => {
      if (blocked && !opened && !document.hidden && !document.fullscreenElement && leftPage())
        look('left');
    }, 1000);
    // While something a tap opened docks the page: has it gone?
    const watch = () => {
      clearTimeout(watchT);
      let misses = 0;
      const step = () => {
        if (!blocked || !opened)
          return;
        if (!document.hidden && !document.fullscreenElement && !wideThere() && pageScrolls()) {
          look('gone?');
          if (blocked && ++misses > 5)
            return;   // (the two don't agree: the looks after scrolling do)
        }
        watchT = setTimeout(step, 400);
      };
      watchT = setTimeout(step, 400);
    };
    addEventListener('click', (e) => {
      if (!e.isTrusted || !fl.enabled)
        return;
      const at = clickAt = performance.now();
      free = 3;
      // a sheet opened, or a banner closed, a while after the tap
      for (const ms of [200, 500, 1000])
        setTimeout(() => {
          if (clickAt === at && document.body && !document.fullscreenElement && (blocked ? !opened && !wideThere() : wideThere()))
            look('tap');
        }, ms);
    }, { capture: true, passive: true });
    // The colour the page has where it meets the docked bar, for the bar to
    // look as it does over the page.
    let underSent = '';
    const tellUnder = () => {
      let c = '';
      for (const el of document.elementsFromPoint(innerWidth / 2, innerHeight - 2)) {
        const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(getComputedStyle(el).backgroundColor);
        if (m && (m[4] === undefined || +m[4] > 0.9)) {
          c = `rgb(${m[1]}, ${m[2]}, ${m[3]})`;
          break;
        }
      }
      if (!c)   // the browser's own page colour: white, or Chromium's dark one
        c = /dark/.test(getComputedStyle(document.documentElement).colorScheme) && matchMedia('(prefers-color-scheme: dark)').matches
          ? 'rgb(18, 18, 18)' : 'rgb(255, 255, 255)';
      if (c !== underSent)
        ipcRenderer.send('page:under', underSent = c);
    };
    const look = (why) => {
      lookT = Date.now();
      if (!document.body || document.fullscreenElement)
        return;   // (in fullscreen all of it would look like a bar at the bottom)
      tellUnder();
      if (!fl.enabled)
        return;
      const de = document.documentElement;
      const scrolls = pageScrolls();
      if (!scrolls && settling() && !innerScroller())
        return;   // (looked at again below)
      const band = Math.max(24, Math.round((fl.band || 0) / (devicePixelRatio || 1)));
      // each fixed (or bottom-sticky) container in the band, with how wide
      // what was hit in it is (a strip that ignores taps counts as its
      // controls): wide ones (a bottom bar) or tall ones (an overlay) dock
      // the page, small ones are lifted above the bar
      const found = new Map();
      const owner = new Map();
      // What is at a point, inside open shadow roots too, but only those
      // whose host isn't there itself: a chat widget's host is often 0 high,
      // its bubble fixed inside (outland.no). A host whose own box is there
      // (Reddit's components, nested many deep) is what was hit; searching
      // every root in the stack again from each root (the first version)
      // made thousands of hit tests per look on Reddit: seconds of frozen
      // page on the phone. Each root once per point, its own elements only,
      // and a cap per look.
      let tests = 0;
      const hitsAt = (root, x, y, out, depth, seen) => {
        if (++tests > 120)
          return out;
        for (const h of root.elementsFromPoint(x, y)) {
          if (root !== document && h.getRootNode() !== root)
            continue;
          out.push(h);
          const sr = h.shadowRoot;
          if (!sr || depth >= 4 || seen.has(sr))
            continue;
          const r = h.getBoundingClientRect();
          if (x >= r.left && x < r.right && y >= r.top && y < r.bottom)
            continue;
          seen.add(sr);
          hitsAt(sr, x, y, out, depth + 1, seen);
        }
        return out;
      };
      const parent = (el) => el.parentElement || (el.parentNode && el.parentNode.host) || null;
      for (const fy of [3, band / 2, band - 4]) {
        for (let fx = 0.05; fx < 1; fx += 0.1) {
          for (const hit of hitsAt(document, innerWidth * fx, innerHeight - fy, [], 0, new Set())) {
            if (hit.localName.startsWith('myoni-'))
              continue;
            let box = owner.get(hit);
            if (box === undefined) {
              box = null;
              for (let el = hit; el && el !== de && el !== document.body; el = parent(el)) {
                if (el.localName.startsWith('myoni-'))
                  break;
                if (owner.has(el)) {
                  box = owner.get(el);
                  break;
                }
                const cs = getComputedStyle(el);
                if (cs.position !== 'fixed' && !(cs.position === 'sticky' && cs.bottom !== 'auto'))
                  continue;
                const r = el.getBoundingClientRect();
                if (r.width >= 24 && r.height >= 16 && r.bottom > innerHeight - band && r.top < innerHeight)
                  box = { el, sticky: cs.position === 'sticky', r, l: Infinity, rt: -Infinity };
                break;
              }
              owner.set(hit, box);
            }
            if (!box)
              continue;
            const h = hit.getBoundingClientRect();
            box.l = Math.min(box.l, h.left);
            box.rt = Math.max(box.rt, h.right);
            found.set(box.el, box);
          }
        }
      }
      let fixed = 0, lift = 0;
      const wide = [];
      for (const b of found.values()) {
        if (b.rt - b.l >= innerWidth * 0.4 || b.r.height >= innerHeight * 0.5) {
          fixed++;
          wide.push(b.el);
        } else if (fl.on) {
          liftUp(b.el, b.sticky);
          lift++;
        }
      }
      const now = performance.now();
      let gone = false;
      if (!scrolls || fixed) {
        // (a look may have come between the tap and what it opened)
        if (!blocked && fl.on)
          opened = clickAt > 0 && clickAt > clearAt - 1200;
        if (opened && !blocked)
          watch();
        blocked = true;
      } else {
        gone = blocked && (opened || now - clickAt < 1500 || (leftPage() && free-- > 0));
        blocked = opened = false;
        clearAt = now;
      }
      blockers = wide;
      ipcRenderer.send('page:fold', { look: { scrolls, fixed, lifted: lift, early, opened, gone, why } });
      placeRoom();
    };
    addEventListener('touchstart', () => { early = false; }, { capture: true, passive: true });
    document.addEventListener('DOMContentLoaded', () => look('ready'));
    addEventListener('load', () => {
      loadAt = performance.now();
      look('load');
      setTimeout(() => look('load+1.5s'), 1500);
      setTimeout(() => look('load+3s'), 3000);
      setTimeout(() => { look('load+5s'); early = false; }, 5000);
    });
    // A new page without a load (a forum's topic opened from its list): its
    // own small controls come with it, a while later when the network is
    // slow. Looked for as things are added, for 10 s, a dozen looks at most;
    // else they'd be under the bar until the next scroll had ended.
    let fresh = null;
    const freshPage = () => {
      if (fresh)
        fresh();
      let looks = 0, timer = 0;
      const again = () => {
        if (!timer && looks < 12)
          timer = setTimeout(() => { timer = 0; looks++; look('new page'); }, looks < 4 ? 120 : 600);
      };
      const mo = new MutationObserver(again);
      const end = setTimeout(() => fresh(), 10000);
      fresh = () => { mo.disconnect(); clearTimeout(timer); clearTimeout(end); fresh = null; early = false; };
      if (document.body)
        mo.observe(document.body, { childList: true, subtree: true });
      again();
    };
    if (window.navigation)
      window.navigation.addEventListener('currententrychange', (e) => {
        if (e.navigationType !== 'push' && e.navigationType !== 'traverse')
          return;
        freshPage();
        // (as after a load: back to floating until touched; not a feed that
        // changes its address while it scrolls)
        early = e.navigationType === 'traverse' || performance.now() - clickAt < 3000;
      });
    ipcRenderer.on('page:float', (e, c) => {
      if (!c || typeof c !== 'object')
        return;
      fl = c;
      inset();
      placeRoom();
      anchor = scrollY;
      dir = sent = '';
    });
  }

  // ---- the scroll position after Back and Forward
  // Chromium keeps each history entry's offset and applies it while the page
  // loads. Electron has no back-forward cache, so Back loads the page again,
  // and content a script adds after the load event comes too late: the page
  // stays at the top. So the offset goes to the main process too (per tab
  // and entry), and a page reached by Back or Forward that isn't there once
  // loaded is taken there. Feeds that load more as you near the bottom
  // (Reddit) need scrolling to grow: it goes down to the bottom of what has
  // loaded, step by step, until the offset is in reach. It stops at a touch,
  // a key or the wheel, when the page jumps back up by itself, and after 8 s.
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
  function scrollLog(msg) {
    if (pcfg.stats)
      ipcRenderer.send('page:raf', `[scroll] ${location.host}: ${msg}`);
  }
  if (navType() === 'back_forward') {
    const url = location.href;
    const want = ipcRenderer.invoke('page:scroll-get', url).catch(() => 0);
    const restore = () => want.then((y) => {
      y = Math.round(+y || 0);
      const maxY = () => document.documentElement.scrollHeight - innerHeight;
      const at = Math.round(scrollY);
      if (y < 100 || location.href !== url)
        return;
      if (touched)
        return scrollLog(`not restored to ${y} px: touched while loading`);
      if (Math.abs(at - y) <= 50)
        return scrollLog(`at ${y} px already (Chromium)`);
      // Somewhere else than the top or the bottom of what loaded: the page chose.
      if (at > 20 && at < maxY() - 2)
        return scrollLog(`not restored to ${y} px: the page put itself at ${at}`);
      const t0 = performance.now();
      let last = at, steps = 0;
      (function step() {
        const ms = Math.round(performance.now() - t0);
        if (location.href !== url)
          return;
        if (touched)
          return scrollLog(`stopped at ${Math.round(scrollY)} of ${y} px: touched (${ms} ms)`);
        if (scrollY < last - 300)
          return scrollLog(`stopped: the page went back up to ${Math.round(scrollY)} (${ms} ms)`);
        const max = maxY();
        if (max >= y - 1) {
          scrollTo(0, y);
          return scrollLog(`restored to ${y} px, ${ms} ms after loading` + (steps ? `, ${steps} steps down` : ''));
        }
        if (ms > 8000)
          return scrollLog(`gave up at ${Math.round(scrollY)} of ${y} px (page ${max + innerHeight} px tall)`);
        if (max > scrollY + 50) {   // down to what has loaded, so the page loads more
          scrollTo(0, max);
          steps++;
        }
        last = Math.round(scrollY);
        setTimeout(step, 150);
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

  // ---- the page's loading, once ([nav], stats on, top frame): 3 s after
  // load, ms from the navigation's start: first byte, DOM ready, load, the
  // largest paint; requests (as the page's resource timing has them: 250
  // at most) and their bytes where the site tells, long tasks (50 ms or
  // more) until then. Main adds what the ad blocker stopped.
  function navStats() {
    let lcp = 0, longs = 0;
    try {
      new PerformanceObserver((l) => {
        for (const e of l.getEntries())
          lcp = Math.max(lcp, e.startTime);
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver((l) => { longs += l.getEntries().length; }).observe({ type: 'longtask', buffered: true });
    } catch (e) { /* not this Chromium */ }
    const send = () => setTimeout(() => {
      const n = performance.getEntriesByType('navigation')[0];
      if (!n)
        return;
      const res = performance.getEntriesByType('resource');
      let bytes = 0;
      for (const r of res)
        bytes += r.transferSize || 0;
      // dns, setup: the page's own DNS lookup and connection (TCP, TLS); 0
      // when it reused one (connected early, or kept from before)
      ipcRenderer.send('page:raf', `[nav] ${location.host} ${n.type} ttfb=${Math.round(n.responseStart)} ` +
        `dns=${Math.round(n.domainLookupEnd - n.domainLookupStart)} setup=${Math.round(n.connectEnd - n.connectStart)} ` +
        `dcl=${Math.round(n.domContentLoadedEventEnd)} load=${Math.round(n.loadEventEnd)} lcp=${Math.round(lcp)} ` +
        `requests=${res.length}${res.length >= 250 ? '+' : ''} kb=${Math.round(bytes / 1024)} longtasks=${longs}`);
    }, 3000);
    if (document.readyState === 'complete')
      send();
    else
      addEventListener('load', send, { once: true });
  }

  // ---- frame timing, as the probes logged it (tools/myoni.sh reads it)
  function raf() {
    let last = 0, n = 0, l12 = 0, l17 = 0, l33 = 0, t0 = performance.now();
    // Long animation frames (Chromium's LoAF, >= 50 ms of main-thread work
    // for one frame): how many, their time, and whose scripts (site names
    // only) took it. scrollY stays the line's last field (myoni.sh).
    let loafN = 0, loafMs = 0;
    const loafBy = new Map();
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          loafN++;
          loafMs += e.duration;
          for (const sc of e.scripts || []) {
            let host;
            try {
              host = new URL(sc.sourceURL).host || sc.invokerType || '?';
            } catch (x) {
              host = sc.invokerType || '?';
            }
            loafBy.set(host, (loafBy.get(host) || 0) + sc.duration);
          }
        }
      }).observe({ type: 'long-animation-frame' });
    } catch (e) {
      /* no LoAF: the fields stay 0 */
    }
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
          `late12=${l12} late17=${l17} late33=${l33} loaf=${loafN} loaf_ms=${Math.round(loafMs)} ` +
          `scrollY=${Math.round(window.scrollY)}`);
        if (loafBy.size)
          ipcRenderer.send('page:raf', '[loaf] ' + [...loafBy].sort((a, b) => b[1] - a[1]).slice(0, 4)
            .map(([h, ms]) => `${h.replace(/[\s=]/g, '_')}=${Math.round(ms)}`).join(' '));
        loafBy.clear();
        n = l12 = l17 = l33 = loafN = loafMs = 0;
        t0 = t;
      }
      requestAnimationFrame(f);
    }
    requestAnimationFrame(f);
  }

  // ---- one finger drag that scrolls the page ([drag], stats on, top frame):
  // the page's scroll each frame while the finger is down, in device
  // pixels. Even steps = smooth; stalls (no move) and doubles (> 1.6x the
  // median) = the ripple. speed = slow/mid/fast by the median step. first =
  // the first move after touch-down (touch slop: Chromium waits for the
  // finger to leave a small circle, then catches up). Chromium hands the
  // page few touchmoves while it scrolls (every 200 ms or so), so the
  // touches' own timing is libtouchtime.so's [touch] line.
  // ---- the fling after the finger lifts ([fling]): the same steps until the
  // page stands still. A fling slows down smoothly, so each step should be
  // close to the mean of its neighbours (jitter); lift = how the hand-over
  // from finger to fling looks (frames that stood still right after the
  // lift, and the first fling steps against the finger's last ones).
  function dragStats() {
    let d = null, fl = null, looping = false;
    const dpr = () => window.devicePixelRatio || 1;
    const median = (a) => {
      const s = a.slice().sort((x, y) => x - y);
      return s.length ? s[s.length >> 1] : 0;
    };
    // each step against the mean of its two neighbours, % of the mean step
    // (a finger speeding up or a fling slowing down hardly counts; a stall
    // or a double does)
    const jitter = (a) => {
      let j = 0;
      for (let i = 1; i < a.length - 1; i++)
        j += Math.abs(a[i] - (a[i - 1] + a[i + 1]) / 2);
      const mean = a.reduce((x, y) => x + y, 0) / Math.max(a.length, 1);
      return Math.round(100 * j / Math.max(a.length - 2, 1) / Math.max(mean, 0.01));
    };
    // a lone step against the steps on both sides (an overshoot put right),
    // not a finger that turned round
    const backsOf = (a) => {
      let n = 0;
      for (let i = 1; i < a.length - 1; i++)
        if (a[i] !== 0 && Math.sign(a[i - 1]) === -Math.sign(a[i]) && Math.sign(a[i + 1]) === -Math.sign(a[i]))
          n++;
      return n;
    };
    const lateFrames = (dts) => {
      const m = median(dts);
      return dts.filter((x) => x > 1.5 * m).length;
    };
    const stepsOf = (f, k) => {
      const s = [];
      for (let i = 1; i < f.length; i++)
        s.push({ s: (f[i][1] - f[i - 1][1]) * k, dt: f[i][0] - f[i - 1][0], t: f[i][0] });
      return s;
    };
    function frame(t) {
      if (d) {
        d.f.push([t, window.scrollY]);
      } else if (fl) {
        const y = window.scrollY, last = fl.f[fl.f.length - 1][1];
        fl.f.push([t, y]);
        fl.still = y === last ? fl.still + 1 : 0;
        if (fl.still >= 12 || t - fl.t0 > 6000)
          flingEnd(0);
      }
      if (!d && !fl) {
        looping = false;
        return;
      }
      requestAnimationFrame(frame);
    }
    function flingEnd(caught) {
      const r = fl;
      fl = null;
      if (!r)
        return;
      const k = dpr();
      const s = stepsOf(r.f, k);
      let e = s.length;
      while (e > 0 && s[e - 1].s === 0)
        e--;
      const i0 = s.findIndex((x) => x.s !== 0);
      if (i0 < 0 || i0 >= e)
        return;
      const a = s.slice(i0, e).map((x) => Math.abs(x.s));
      const v0 = Math.max(...a.slice(0, 3));
      if (a.length < 10 || v0 < 6)
        return;   // the page settling after a slow drag, not a fling
      // the fling's body: from its second step until it crawls (< 2 px)
      let j = a.length;
      while (j > 1 && a[j - 1] < 2)
        j--;
      const body = a.slice(1, j);
      if (body.length < 8)
        return;
      let doubles = 0, stalls = 0;
      for (let i = 1; i < body.length - 1; i++) {
        const nb = (body[i - 1] + body[i + 1]) / 2;
        if (body[i] === 0)
          stalls++;
        else if (body[i] > 1.6 * nb)
          doubles++;
      }
      const backs = backsOf(s.slice(i0, e).map((x) => x.s));
      const dist = Math.abs(s.slice(i0, e).reduce((x, y) => x + y.s, 0));
      ipcRenderer.send('page:raf', `[fling] ms=${Math.round(s[e - 1].t - r.t0)} frames=${body.length} dist=${dist.toFixed(0)} ` +
        `first_steps=${a.slice(0, 4).map((x) => x.toFixed(0)).join(',')} finger_last=${r.lift >= 0 ? r.lift.toFixed(0) : '-'} ` +
        `lift_pause=${i0} lift_jump=${r.lift > 0 ? (v0 / r.lift).toFixed(2) : '-'} ` +
        `jitter=${jitter(body)}% stalls=${stalls} doubles=${doubles} backs=${backs} ` +
        `late_frames=${lateFrames(s.slice(i0, e).map((x) => x.dt))} caught=${caught}`);
    }
    addEventListener('touchstart', (e) => {
      if (fl)
        flingEnd(1);
      if (e.touches.length !== 1) {
        d = null;
        return;
      }
      // cancelable: Chromium sent the touch to the page's main thread and
      // waits for it (a non-passive listener where the finger landed) before
      // it may scroll
      d = { t0: e.timeStamp, y0: e.touches[0].clientY, m: [], f: [], blocking: e.cancelable };
      if (!looping) {
        looping = true;
        requestAnimationFrame(frame);
      }
    }, { capture: true, passive: true });
    addEventListener('touchmove', (e) => {
      if (!d)
        return;
      if (e.touches.length !== 1) {
        d = null;
        return;
      }
      d.m.push([e.timeStamp, e.touches[0].clientY, e.cancelable]);
    }, { capture: true, passive: true });
    // Chromium cancels the finger's pointer when it starts a touch scroll
    // (its TouchScrollStarted), stamped with that moment
    addEventListener('pointercancel', (e) => {
      if (d && e.pointerType === 'touch' && !d.pc)
        d.pc = e.timeStamp;
    }, { capture: true, passive: true });
    const end = (e) => {
      const r = d;
      d = null;
      if (!r)
        return;
      const k = dpr();
      const steps = stepsOf(r.f, k);
      // the finger's last steps, for the hand-over to the fling
      const tail = steps.slice(-3).map((x) => Math.abs(x.s));
      fl = { t0: e.timeStamp, f: r.f.length ? [r.f[r.f.length - 1]] : [[e.timeStamp, window.scrollY]], still: 0,
        lift: tail.length ? median(tail) : -1 };
      if (!looping) {
        looping = true;
        requestAnimationFrame(frame);
      }
      const i0 = steps.findIndex((x) => x.s !== 0);
      if (i0 < 0)
        return;
      // the steady part: from 3 frames after the first move to 2 before the end
      const mid = steps.slice(i0 + 3, steps.length - 2);
      if (mid.length < 8)
        return;
      const abs = mid.map((x) => Math.abs(x.s));
      const med = median(abs);
      const mean = abs.reduce((a, b) => a + b, 0) / abs.length;
      const sd = Math.sqrt(abs.reduce((a, b) => a + (b - mean) ** 2, 0) / abs.length);
      const stalls = mid.filter((x) => x.s === 0).length;
      const backs = backsOf(mid.map((x) => x.s));
      const doubles = mid.filter((x) => Math.abs(x.s) > 1.6 * med).length;
      // touch slop: how far the finger had gone when the page first moved
      const tFirst = steps[i0].t;
      let finger = 0;
      for (const [t, y] of r.m)
        if (t <= tFirst)
          finger = Math.abs(y - r.y0) * k;
      // where the start's time goes: the page hears of the finger past
      // Chromium's 15 px (slop; touchmoves come at most once a frame),
      // Chromium starts the scroll (pointercancel), the page moves (first)
      const slop = r.m.find(([, y]) => Math.abs(y - r.y0) * k >= 15);
      let atStart = null;
      for (const x of r.m)
        if (r.pc && x[0] <= r.pc)
          atStart = x;
      ipcRenderer.send('page:raf', `[drag] ms=${Math.round(e.timeStamp - r.t0)} speed=${med < 10 ? 'slow' : med < 30 ? 'mid' : 'fast'} touchmoves=${r.m.length} ` +
        `frames=${mid.length} step_median=${med.toFixed(1)} step_sd=${Math.round(100 * sd / Math.max(mean, 0.01))}% ` +
        `stalls=${stalls} doubles=${doubles} backs=${backs} late_frames=${lateFrames(mid.map((x) => x.dt))} jitter=${jitter(abs)}% ` +
        `first_ms=${Math.round(tFirst - r.t0)} first_step=${Math.abs(steps[i0].s).toFixed(0)} first_dt=${steps[i0].dt.toFixed(0)} ` +
        `finger_then=${finger.toFixed(0)} slop_ms=${slop ? Math.round(slop[0] - r.t0) : '-'} ` +
        `start_ms=${r.pc ? Math.round(r.pc - r.t0) : '-'} finger_at_start=${atStart ? (Math.abs(atStart[1] - r.y0) * k).toFixed(0) : '-'} ` +
        `blocking=${r.blocking ? 1 : 0} cancelable_moves=${r.m.filter((x) => x[2]).length}`);
    };
    addEventListener('touchend', end, { capture: true, passive: true });
    addEventListener('touchcancel', end, { capture: true, passive: true });
  }

  let rafOn = false;
  function setCfg(c) {
    if (!c || typeof c !== 'object')
      return;
    pcfg = c;
    tellAutoplay();
    logins.cfg(c);
    if (c.stats && !rafOn) {
      rafOn = true;
      raf();
      mediaStats();
      if (isTop) {
        dragStats();
        navStats();
      }
    }
  }
  ipcRenderer.invoke('page:cfg').then(setCfg).catch(() => {});
  ipcRenderer.on('page:cfg', (e, c) => setCfg(c));
}
// Frames take the same settings (the handles' size and colours: the theme's
// ratio and highlight; they used a PC's defaults before), without the stats.
if (!isTop) {
  const frameCfg = (c) => {
    if (c && typeof c === 'object') {
      pcfg = Object.assign({}, c, { stats: false });
      tellAutoplay();
      logins.cfg(c);
    }
  };
  ipcRenderer.invoke('page:cfg').then(frameCfg).catch(() => {});
  ipcRenderer.on('page:cfg', (e, c) => frameCfg(c));
}

// Translation (shared/trdom.js; main/translate.js runs the engine): the top
// page's declared language when it is parsed (main/index.js offers, or goes
// on translating in a tab where the user translated from that language);
// Translate page and Show original from the menu.
if (isTop) {
  const trLang = () => ipcRenderer.send('tr:lang', trdom.lang());
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', trLang, { once: true });
  else
    trLang();
  ipcRenderer.on('tr:start', (e, o) => {
    if (!o || typeof o !== 'object')
      return;
    const go = () => {
      const n = trdom.start(String(o.from), String(o.to), (texts) => ipcRenderer.invoke('tr:run', texts),
        (r) => ipcRenderer.send('tr:progress', r));
      ipcRenderer.send('tr:progress', { done: 0, total: n });
    };
    if (document.body)
      go();
    else
      document.addEventListener('DOMContentLoaded', go, { once: true });
  });
  ipcRenderer.on('tr:stop', () => trdom.stop());
}
