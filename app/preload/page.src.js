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

// A page that writes a frame with document.open() (w3schools' Try it
// result, editors' previews) erases every listener on that frame's window
// and document, Myoni's too: its fields then got no keyboard. This world's
// own EventTarget methods (the page's are another world's) keep a list of
// what Myoni adds to the window and the document, and the list goes back on
// when the document's children are replaced (adding a listener twice is a
// no-op). One-time listeners are left out.
const keptListeners = [];
{
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const capt = (o) => !!(o === true || (o && typeof o === 'object' && o.capture));
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if ((this === window || this === document) && fn && !(opts && typeof opts === 'object' && opts.once))
      keptListeners.push([this, type, fn, opts]);
    return add.call(this, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, opts) {
    const i = keptListeners.findIndex((k) => k[0] === this && k[1] === type && k[2] === fn && capt(k[3]) === capt(opts));
    if (i >= 0)
      keptListeners.splice(i, 1);
    return remove.call(this, type, fn, opts);
  };
  try {
    new MutationObserver(() => {
      for (const [target, type, fn, opts] of keptListeners)
        add.call(target, type, fn, opts);
    }).observe(document, { childList: true });
  } catch (e) { /* no document */ }
}

// @include ../shared/kbdfield.js
// @include ../shared/trdom.js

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

// Myoni's own bits in pages are built with DOM calls, never innerHTML: pages
// with Trusted Types (YouTube) make an innerHTML assignment throw, here too.
function h(tag, attrs, kids) {
  const svg = /^(svg|path)$/.test(tag);
  const e = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {}))
    e.setAttribute(k, v);
  for (const k of kids || [])
    e.append(k);
  return e;
}
function styleEl(css) {
  const st = document.createElement('style');
  st.textContent = css;
  return st;
}
// Styles for Myoni's shadow roots, as a constructed sheet: a page's CSP
// (style-src without 'unsafe-inline': Stripe's checkout) blocks a <style>
// element, here too, and a constructed sheet is not its to block. With the
// <style> blocked the handle picture drew at its own pixel size, so
// enormous on the phone (2026-12-19; PC: 200 px for 20 under such a CSP).
function styleInto(root, css) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    return;
  } catch (e) { /* no constructed sheets */ }
  root.append(styleEl(css));
}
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
// bottom edge). devicePixelRatio includes the zoom. (CSS device-width media
// queries still see device pixels.)
try {
  contextBridge.executeInMainWorld({
    func: () => {
      const css = (get) => function () { return Math.round(get.call(this) / (window.devicePixelRatio || 1)); };
      for (const [o, keys] of [[Screen.prototype, ['width', 'height', 'availWidth', 'availHeight']],
                               [window, ['outerWidth', 'outerHeight']]]) {
        for (const k of keys) {
          const d = Object.getOwnPropertyDescriptor(o, k);
          if (d && d.get)
            Object.defineProperty(o, k, { get: css(d.get), set: d.set, enumerable: d.enumerable, configurable: true });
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

try {
  const fp = ipcRenderer.sendSync('page:fp');
  if (fp && (fp.android || fp.noise)) {
    contextBridge.executeInMainWorld({ args: [fp], func: (F) => {
      const getter = (proto, key, wrap) => {
        const d = proto && Object.getOwnPropertyDescriptor(proto, key);
        if (!d || !d.get)
          return;
        const real = d.get;
        Object.defineProperty(proto, key, Object.assign({}, d, { get: { [key]() { return wrap(real.call(this)); } }[key] }));
      };
      const method = (proto, key, wrap) => {
        const real = proto && proto[key];
        if (typeof real !== 'function')
          return;
        Object.defineProperty(proto, key, { value: { [key](...a) { return wrap.call(this, real, a); } }[key], writable: true, configurable: true, enumerable: true });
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
            p = new Proxy(arr, {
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
            Object.defineProperty(window, 'orientation', { get: { orientation() { return angle(); } }.orientation, configurable: true, enumerable: true });
            let handler = null;
            Object.defineProperty(window, 'onorientationchange', {
              get: { onorientationchange() { return handler; } }.onorientationchange,
              set: { onorientationchange(f) { handler = typeof f === 'function' ? f : null; } }.onorientationchange,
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
            const v = real.apply(this, a);
            if ((a[0] === 0x9245 || a[0] === 0x9246) && typeof v === 'string') {
              const m = ANGLE.exec(String(real.call(this, 0x9246)));
              if (m)
                return a[0] === 0x9245 ? m[1] : m[2];
            }
            return v;
          });
        }
      }
      if (F.noise) {
        // a hash of the seed and a position: the same each read
        const h = (n) => {
          let x = (F.seed ^ Math.imul(n, 0x9e3779b1)) >>> 0;
          x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
          x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
          return (x ^ (x >>> 16)) >>> 0;
        };
        // about one pixel in 48, its lowest red, green or blue bit flipped
        const pixels = (data) => {
          for (let i = 0; i < data.length; i += 4) {
            const r = h(i >> 2);
            if (r % 48 === 0)
              data[i + ((r >>> 8) % 3)] ^= 1;
          }
        };
        const MAX = 4096 * 4096;
        const C2D = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
        const realGet = C2D && C2D.getImageData;
        method(C2D, 'getImageData', function (real, a) {
          const d = real.apply(this, a);
          pixels(d.data);
          return d;
        });
        // a noised copy of a canvas, for its exports
        const copy = (cv) => {
          const w = cv.width, ht = cv.height;
          if (!w || !ht || w * ht > MAX)
            return cv;
          const c = document.createElement('canvas');
          c.width = w;
          c.height = ht;
          const x = c.getContext('2d');
          x.drawImage(cv, 0, 0);
          const d = realGet.call(x, 0, 0, w, ht);
          pixels(d.data);
          x.putImageData(d, 0, 0);
          return c;
        };
        const HC = window.HTMLCanvasElement && HTMLCanvasElement.prototype;
        method(HC, 'toDataURL', function (real, a) { return real.apply(copy(this), a); });
        method(HC, 'toBlob', function (real, a) { return real.apply(copy(this), a); });
        for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
          method(C && C.prototype, 'readPixels', function (real, a) {
            const r = real.apply(this, a);
            const out = a[6];
            if (out && ArrayBuffer.isView(out) && out.BYTES_PER_ELEMENT === 1)
              pixels(out);
            return r;
          });
        }
        // audio: each sample scaled by a tiny factor of its own (below what
        // anyone hears: 1e-7), once per buffer
        const done = new WeakSet();
        const samples = (arr) => {
          for (let i = 0; i < arr.length; i++)
            arr[i] *= 1 + ((h(i + 7) & 0xff) - 128) * 1e-9;
        };
        const AB = window.AudioBuffer && AudioBuffer.prototype;
        method(AB, 'getChannelData', function (real, a) {
          const d = real.apply(this, a);
          if (!done.has(d)) {
            done.add(d);
            samples(d);
          }
          return d;
        });
        method(AB, 'copyFromChannel', function (real, a) {
          const r = real.apply(this, a);
          if (a[0] && typeof a[0].length === 'number')
            samples(a[0]);
          return r;
        });
        const AN = window.AnalyserNode && AnalyserNode.prototype;
        method(AN, 'getFloatFrequencyData', function (real, a) {
          const r = real.apply(this, a);
          if (a[0])
            for (let i = 0; i < a[0].length; i++)
              a[0][i] += ((h(i + 11) & 0xff) - 128) * 1e-5;
          return r;
        });
      }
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

const kf = myoniKbdField((o) => {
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

// ---- selecting text, Sailfish's way: a finger held on text selects the
// word under it; held on, its line, then its paragraph, then all of the
// page (in a text field: the word, the line (a one-line field: all of it),
// the paragraph, all). Letting go copies the selection: the bar then says
// "Copied to clipboard" and offers Call (a phone number), Share, Search and
// Clear, as Sailfish Browser does (main/index.js page:copy). A move past
// the slop before the word comes is a scroll or a swipe: nothing selected.
// The tap that would follow the hold (a link under the finger) is eaten.
// The selection's ends get Sailfish Browser's handles (the theme's
// icon-m-textselection-start/end, beside the ends, level with the text);
// dragging one moves that end, with Silica's zoom: the page grows 2x around
// the finger, the end sits above it (TextBase.qml: _contentScale, the
// origin a little below the text, following the finger sideways and
// stepping a line at a time past the window's top or bottom). Let go, the
// new selection is copied.
// Chromium's own touch selection stays out: its long press (500 ms on
// Linux) would select the word itself, with its handles (tiny at Myoni's
// zoom) and its "Copy ..." bubble, which then followed Myoni's selection.
// A selectstart cancelled while a finger is down stops that (Blink leaves
// the selection alone then); Myoni's own selections (Selection API,
// setSelectionRange) don't fire selectstart. Taps still place the caret:
// their mousedown comes after the finger is up.
const SEL_MS = [550, 1300, 2050, 2800];
const SEL_SLOP = 8;   // CSS px
// field: the text field of this hold; selField: that of the copied selection
const hold = { id: null, x: 0, y: 0, stage: 0, timers: [], at: null, field: null, selField: null, eat: 0, copied: '', shown: false, ctx: false };
let fingers = 0;
addEventListener('selectstart', (e) => {
  if (fingers > 0)
    e.preventDefault();
}, true);
// A field's selectstart stays inside the field (Blink: dispatched in its
// user-agent shadow tree), so a double tap in one selected its word with
// Chromium's tiny handles and Cut/Copy/Paste menu (operator
// 2026-12-19: email and password fields, Stripe's frames): the second tap's
// mousedown (detail 2: a double tap) is cancelled in fields, so the caret
// stays where the first tap put it. Myoni's own hold selects there instead.
// A tap in a field that holds a selection (Myoni's, after a hold) is
// Blink's "tap inside the selection": Chromium's handles on it and its
// Cut/Copy/Paste menu (operator 2026-12-20: "a second tap brings
// Chromium's handles and controls", Stripe, odeon). As in Silica, the
// selection goes and the caret goes where the finger was, put there from
// here, so with no handles. (Not the tap that ends a hold: hold.eat.
// Email and number fields have no offsets: left to Blink.) A tap on selected
// page text lets go of the selection.
addEventListener('mousedown', (e) => {
  if (!e.isTrusted || Date.now() - hold.eat < 700)
    return;
  const p = e.composedPath()[0];
  const el = p && p.nodeType === 1 ? p : p && p.parentElement;
  if (!el || !el.closest)
    return;
  const field = el.closest('input, textarea');
  const editable = !field && el.isContentEditable;
  if (!field && !editable) {
    // Page text: a tap on the selection was Blink's "tap inside the
    // selection" too (Chromium's handles, at times its menu: operator
    // 2026-12-20). As a tap beside it, and in Silica, it lets go of it.
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount)
      return;
    let inside = false;
    try {
      for (const q of sel.getRangeAt(0).getClientRects())
        if (e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom)
          inside = true;
    } catch (err) { /* no rects */ }
    if (!inside)
      return;
    e.preventDefault();
    sel.removeAllRanges();
    return;
  }
  if (e.detail >= 2) {
    e.preventDefault();
    return;
  }
  let act = document.activeElement;
  while (act && act.shadowRoot && act.shadowRoot.activeElement)
    act = act.shadowRoot.activeElement;
  if (field) {
    if (act !== field)
      return;
    let a, b;
    try {
      a = field.selectionStart;
      b = field.selectionEnd;
    } catch (err) {
      return;
    }
    if (a === null || b === null || a === b)
      return;
    e.preventDefault();
    const c = caretAt(e.clientX, e.clientY);
    const off = c && c.node === field ? c.off : b;
    try { field.setSelectionRange(off, off); } catch (err) { /* left as it is */ }
    return;
  }
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !act || !(act === el || act.contains(el)))
    return;
  e.preventDefault();
  const c = caretAt(e.clientX, e.clientY);
  try {
    if (c && act.contains(c.node))
      sel.collapse(c.node, c.off);
    else
      sel.collapseToEnd();
  } catch (err) { /* left as it is */ }
}, true);
// Chromium's own selection handles in fields. Blink marks any selection a
// touch made in an editable place as one with handles (a long press before
// Myoni's hold; a tap inside Myoni's selection), and Chromium shows its
// tiny pair and its Cut/Copy/Paste menu for those. A field's selectstart
// never leaves the field, so that can't be cancelled (operator 2026-12-19).
// A selection set from script has no handles (Blink: SetSelectionOptions
// ShouldShowHandle false), and setting the same one again takes them away,
// menu and all: a touch-made range in a text field or textarea is set again
// (Myoni's hold goes on from it), in a password field it becomes
// a caret at its end (never selected). A touch-made caret is set again too:
// Chromium's caret handle (tiny, its menu on a tap on it, no magnifier on
// Linux: operator 2026-12-20) gives way to Myoni's, Silica's, caret drag
// (the caret's touch area, below); in contenteditable places the same with
// the document's selection. Email and number fields have no
// setSelectionRange, and the document's selection (collapseToEnd) took the
// caret out of odeon.co.uk's email field: left alone, with Chromium's handle.
// Only while a finger is down or just after (a touch's doing).
let touchEnded = 0;
let plainBusy = false;
for (const type of ['touchend', 'touchcancel'])
  addEventListener(type, () => { touchEnded = Date.now(); }, { capture: true, passive: true });
function plainSelection() {
  if (plainBusy || (fingers === 0 && Date.now() - touchEnded > 800))
    return;
  let f = document.activeElement;
  while (f && f.shadowRoot && f.shadowRoot.activeElement)
    f = f.shadowRoot.activeElement;
  if (f && f.isContentEditable && f.tagName !== 'INPUT' && f.tagName !== 'TEXTAREA') {
    const sel = getSelection();
    if (sel && sel.rangeCount && sel.isCollapsed && sel.focusNode && f.contains(sel.focusNode)) {
      plainBusy = true;
      try { sel.collapse(sel.focusNode, sel.focusOffset); } catch (err) { /* left as it is */ }
      plainBusy = false;
    }
    return;
  }
  if (!f || (f.tagName !== 'INPUT' && f.tagName !== 'TEXTAREA'))
    return;
  const password = String(f.type).toLowerCase() === 'password';
  if (f.tagName === 'INPUT' && !password && !/^(text|search|url|tel)$/i.test(f.type || 'text'))
    return;
  let s, e, dir;
  try {
    s = f.selectionStart;
    e = f.selectionEnd;
    dir = f.selectionDirection || 'none';
  } catch (err) {
    return;
  }
  if (s === null || e === null)
    return;
  plainBusy = true;
  try {
    if (password || s === e)
      f.setSelectionRange(e, e);
    else
      f.setSelectionRange(s, e, dir);
  } catch (err) { /* left as it is */ }
  plainBusy = false;
}
// (selectionchange: at the field, or at the document; seen here either way)
addEventListener('selectionchange', plainSelection, true);
function holdStop() {
  for (const t of hold.timers)
    clearTimeout(t);
  hold.timers = [];
}
function textField(el) {
  const f = el && el.closest ? el.closest('input, textarea') : null;
  if (!f || f.disabled)
    return null;
  // (setSelectionRange works in these; email and number fields throw)
  return f.tagName === 'TEXTAREA' || /^(text|search|url|tel)$/i.test(f.type || 'text') ? f : null;
}
function caretAt(x, y) {
  // (through the caret's touch area, which takes touches: below)
  const g = sh.grip;
  if (g)
    g.style.pointerEvents = 'none';
  try {
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      return p && p.offsetNode ? { node: p.offsetNode, off: p.offset } : null;
    }
    const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
    return r ? { node: r.startContainer, off: r.startOffset } : null;
  } finally {
    if (g)
      g.style.pointerEvents = '';
  }
}
// The finger on a character of the text (not beside it, on blank page).
function overText(node, off, x, y) {
  const len = node.data.length;
  const r = document.createRange();
  for (const [a, b] of [[off, off + 1], [off - 1, off]]) {
    if (a < 0 || b > len)
      continue;
    r.setStart(node, a);
    r.setEnd(node, b);
    for (const q of r.getClientRects()) {
      if (x >= q.left - 6 && x <= q.right + 6 && y >= q.top - 6 && y <= q.bottom + 6)
        return true;
    }
  }
  return false;
}
function unselectable(node) {
  const el = node.parentElement;
  if (!el)
    return true;
  const cs = getComputedStyle(el);
  return (cs.userSelect || cs.webkitUserSelect) === 'none';
}
// [start, end) of the word at off in text: on a space, the word before it.
function wordAround(text, off) {
  let prev = null;
  for (const g of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    const end = g.index + g.segment.length;
    if (off < end || end === text.length) {
      if (g.isWordLike || /\S/.test(g.segment))
        return [g.index, end];
      return prev ? [prev.index, prev.index + prev.segment.length] : [off, off];
    }
    if (g.isWordLike)
      prev = g;
  }
  return [off, off];
}
function fieldRange(f, stage, off) {
  const v = f.value || '', multi = f.tagName === 'TEXTAREA';
  off = Math.max(0, Math.min(off, v.length));
  if (stage === 1)
    return wordAround(v, off);
  if (stage === 2 && multi) {
    const a = v.lastIndexOf('\n', off - 1) + 1, b = v.indexOf('\n', off);
    return [a, b < 0 ? v.length : b];
  }
  if (stage === 3 && multi) {
    const gap = [...v.slice(0, off).matchAll(/\n\s*\n/g)].pop();
    const m = /\n\s*\n/.exec(v.slice(off));
    return [gap ? gap.index + gap[0].length : 0, m ? off + m.index : v.length];
  }
  return [0, v.length];
}
function selectStage(n) {
  const a = hold.at;
  if (hold.field) {
    const f = hold.field;
    const [s, e] = fieldRange(f, n, a.off);
    if (e <= s)
      return false;
    try {
      if (document.activeElement !== f)
        f.focus({ preventScroll: true });
      f.setSelectionRange(s, e);
    } catch (err) {
      return false;
    }
    return true;
  }
  const sel = getSelection();
  if (n === 1) {
    const [s, e] = wordAround(a.node.data, a.off);
    if (e <= s)
      return false;
    const r = document.createRange();
    r.setStart(a.node, s);
    r.setEnd(a.node, e);
    sel.removeAllRanges();
    sel.addRange(r);
  } else if (n === 4) {
    sel.selectAllChildren(document.body || document.documentElement);
  } else {
    const unit = n === 2 ? 'lineboundary' : 'paragraphboundary';
    sel.collapse(a.node, a.off);
    sel.modify('move', 'backward', unit);
    sel.modify('extend', 'forward', unit);
  }
  return !sel.isCollapsed;
}
// ---- a finger held on a link or an image: Sailfish's link menu instead
// (sailfish-components-webview ContextMenu: open in a new tab, share, copy,
// save; the bar shows it, main/index.js page:context). A link wins over its
// text; an image only where the finger isn't on text (a picture behind a
// paragraph stays the paragraph's). Pages' overlays (a transparent layer
// over a picture, shadow roots) are looked through.
// (Hit tests within a budget: Reddit's components nest shadow roots many
// deep, and searching each from each cost seconds there (M4.12.1).)
function deepStack(x, y, root, depth, budget = { n: 24 }) {
  const out = [];
  let els = [];
  if (budget.n-- <= 0)
    return out;
  try { els = root.elementsFromPoint(x, y); } catch (e) { /* none */ }
  for (const el of els.slice(0, 12)) {
    if (el.shadowRoot && depth < 6 && budget.n > 0) {
      for (const inner of deepStack(x, y, el.shadowRoot, depth + 1, budget))
        if (!out.includes(inner))
          out.push(inner);
    }
    if (!out.includes(el))
      out.push(el);
  }
  return out;
}
// closest() across shadow roots
function composedClosest(el, sel) {
  for (let n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
    if (n.matches && n.matches(sel))
      return n;
  }
  return null;
}
const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
function imageIn(stack) {
  for (const el of stack.slice(0, 8)) {
    if (el.tagName === 'IMG') {
      const src = el.currentSrc || el.src || '';
      if (/^(https?|data):/i.test(src) && src.length < 2000000)
        return { src, alt: oneLine(el.alt || el.title, 300) };
    }
  }
  return null;
}
function contextAt(x, y, onText) {
  const stack = deepStack(x, y, document, 0);
  if (!stack.length)
    return null;
  const a = composedClosest(stack[0], 'a[href], area[href]');
  let link = null;
  if (a && typeof a.href === 'string' && !/^javascript:/i.test(a.href) && a.href.length < 100000)
    link = { href: a.href, text: oneLine(a.innerText || a.title || a.getAttribute('aria-label'), 300) };
  // an image inside the link (or anywhere under the finger, off text)
  let image = imageIn(stack);
  if (image && link && !a.contains(stack.find((el) => el.tagName === 'IMG')))
    image = null;
  if (!link && (onText || !image))
    return null;
  return { link: link ? link.href : '', text: link ? link.text : '', image: image ? image.src : '', alt: image ? image.alt : '' };
}
function holdStage(n) {
  if (hold.id === null)
    return;
  if (n === 1) {
    const c = caretAt(hold.x, hold.y);
    const onText = !!(c && c.node.nodeType === 3 && overText(c.node, c.off, hold.x, hold.y) && !unselectable(c.node));
    const ctx = hold.field ? null : contextAt(hold.x, hold.y, onText);
    if (ctx) {
      holdStop();
      hold.ctx = true;
      ipcRenderer.send('page:context', ctx);
      return;
    }
    if (hold.field) {
      hold.at = { off: c && c.node === hold.field ? c.off : (hold.field.selectionStart | 0) };
    } else if (onText) {
      hold.at = c;
    } else {
      holdStop();
      return;
    }
  }
  if (hold.at && selectStage(n)) {
    hold.stage = n;
    handlesFor(hold.field);
  } else if (n === 1) {
    holdStop();
  }
}
function selText(f) {
  if (f && document.activeElement === f)
    return (f.value || '').slice(f.selectionStart | 0, f.selectionEnd | 0);
  return String(getSelection() || '');
}
function selCopy(f) {
  const text = selText(f);
  if (!text.trim())
    return;
  hold.selField = f;
  hold.copied = text;
  hold.shown = true;
  ipcRenderer.send('page:copy', { text: text.slice(0, 200000) });
}
// a touch on the handles is theirs (sh: the handles' host, retargeted)
const onHandles = (e) => !!sh.host && e.target === sh.host;
addEventListener('touchstart', (e) => {
  fingers = e.touches.length;
  holdStop();
  if (e.touches.length !== 1 || onHandles(e)) {
    hold.id = null;
    return;
  }
  holdBegin(e.touches[0], textField(e.target));
}, { capture: true, passive: true });
// (also from the caret's touch area: a hold there selects as anywhere)
function holdBegin(t, field) {
  holdStop();
  hold.id = t.identifier;
  hold.x = t.clientX;
  hold.y = t.clientY;
  hold.stage = 0;
  hold.at = null;
  hold.ctx = false;
  hold.field = field;
  SEL_MS.forEach((ms, i) => hold.timers.push(setTimeout(() => holdStage(i + 1), ms)));
}
addEventListener('touchmove', (e) => {
  if (hold.id === null || !hold.timers.length)
    return;
  const t = [...e.touches].find((x) => x.identifier === hold.id);
  if (t && Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SEL_SLOP)
    holdStop();   // a scroll; or, once selecting, no further stages
}, { capture: true, passive: true });
function holdEnd(e) {
  fingers = e.touches.length;
  holdStop();
  if (hold.id === null)
    return;
  hold.id = null;
  if (hold.ctx) {
    // the menu is up: the tap that ends the hold opens nothing
    hold.ctx = false;
    hold.eat = Date.now();
    return;
  }
  if (e.type !== 'touchend')
    return;
  if (hold.stage) {
    hold.eat = Date.now();
    selCopy(hold.field);
  }
  hold.stage = 0;
}
addEventListener('touchend', holdEnd, { capture: true, passive: true });
addEventListener('touchcancel', holdEnd, { capture: true, passive: true });
// (its mousedown too: that would put the caret there, the selection gone)
for (const type of ['mousedown', 'mouseup', 'click']) {
  addEventListener(type, (e) => {
    if (Date.now() - hold.eat < 700) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}
document.addEventListener('selectionchange', () => {
  if (!selText(sh.field) && !sh.drag) {
    handlesOff();
    if (hold.shown) {
      hold.shown = false;
      ipcRenderer.send('page:sel-gone');
    }
  } else if (sh.host) {
    handlesPlace();
  }
});
ipcRenderer.on('page:sel-clear', () => {
  hold.shown = false;
  const f = hold.selField;
  if (f && document.activeElement === f) {
    try { f.setSelectionRange(f.selectionEnd, f.selectionEnd); } catch (err) { /* gone */ }
  }
  getSelection().removeAllRanges();
  handlesOff();
});

// The handles: a closed shadow root on the page's <html>, placed in the
// page's own coordinates (so they scroll, and zoom, with it).
const sh = { host: null, root: null, h: [null, null], field: null, ends: null, drag: null, zoom: null, raf: 0, off: 0,
  fix: 1, measures: 0, measureLogged: false, grip: null, gripOn: false, gripT: null, gripRaf: 0,
  caret: null, caretOn: false, caretF: null, caretOwn: false, caretCol: '', caretPrev: null, caretKey: '', caretAnim: null };
const ZOOM = 2;
// CSS px per Silica unit at this page's zoom (pcfg.ratio: the theme's pixel
// ratio; Chromium's devicePixelRatio is the page zoom here), times the pinch
// (Stripe's checkout frame got handles about four times too big on the
// phone, 2026-12-19, and bigger still without the pinch: what frames see
// is in the log's "[handles] frame:" lines; to be sized from those)
const selUnit = () => (pcfg.ratio || 1.25) / (devicePixelRatio || 1) / ((window.visualViewport && visualViewport.scale) || 1);
let handlesLogged = false;
let handleImgs = null;
function handleImages() {
  if (handleImgs)
    return handleImgs;
  handleImgs = [null, null];
  ['icon-m-textselection-start', 'icon-m-textselection-end'].forEach((name, i) => {
    let png = null;
    try { png = ipcRenderer.sendSync('page:image', name); } catch (e) { /* none */ }
    if (!png)
      return;
    // decoded here, drawn on a canvas: a page's CSP may refuse data: images
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    handleImgs[i] = createImageBitmap(new Blob([bytes], { type: 'image/png' })).catch(() => null);
  });
  return handleImgs;
}
function handlesHost() {
  if (sh.host && sh.host.isConnected)
    return true;
  const de = document.documentElement;
  if (!de)
    return false;
  const host = document.createElement('myoni-selection');
  host.style.cssText = 'all:initial!important;display:block!important;position:absolute!important;left:0!important;top:0!important;' +
    'width:0!important;height:0!important;overflow:visible!important;z-index:2147483647!important;pointer-events:none!important';
  const root = host.attachShadow({ mode: 'closed' });
  styleInto(root, '.h{position:absolute;left:0;top:0;pointer-events:auto;touch-action:none;opacity:0;transition:opacity .2s}' +
    '.on .h{opacity:1}.drag .h{pointer-events:none}' +
    '.g{position:absolute;left:0;top:0;display:none;pointer-events:auto;touch-action:none}.drag .g{pointer-events:none}' +
    '.c{position:absolute;left:0;top:0;display:none;pointer-events:none}' +
    '.h canvas{display:block;width:100%;height:100%}' +
    // without the theme (a PC): the teardrop drawn
    '.h.css{background:linear-gradient(to bottom left,#05c0e4,#1d9bff);border-radius:50% 0 50% 50%}' +
    '.h.css.e{background:linear-gradient(to bottom right,#06c0e4,#1d9bff);border-radius:0 50% 50% 50%}' +
    '.m{position:absolute;left:0;top:0;visibility:hidden;white-space:pre;overflow:hidden}');
  const box = document.createElement('div');
  root.append(box);
  const imgs = handleImages();
  for (let i = 0; i < 2; i++) {
    const d = document.createElement('div');
    d.className = i ? 'h e css' : 'h css';
    if (imgs[i]) {
      imgs[i].then((bm) => {
        if (!bm)
          return;
        const c = document.createElement('canvas');
        c.width = bm.width;
        c.height = bm.height;
        c.getContext('2d').drawImage(bm, 0, 0);
        // (its size in the box set here as well: a style property is
        // never a CSP's to block)
        c.style.cssText = 'display:block;width:100%;height:100%';
        d.classList.remove('css');
        d.appendChild(c);
      });
    }
    d.addEventListener('touchstart', (e) => grabStart(e, i), { passive: false });
    d.addEventListener('touchmove', grabMove, { passive: false });
    d.addEventListener('touchend', grabEnd, { passive: false });
    d.addEventListener('touchcancel', grabEnd, { passive: false });
    box.appendChild(d);
    sh.h[i] = d;
  }
  const g = document.createElement('div');
  g.className = 'g';
  g.addEventListener('touchstart', gripStart, { passive: false });
  g.addEventListener('touchmove', gripMove, { passive: false });
  g.addEventListener('touchend', gripEnd, { passive: false });
  g.addEventListener('touchcancel', gripEnd, { passive: false });
  box.appendChild(g);
  sh.grip = g;
  sh.gripOn = false;
  const c = document.createElement('div');
  c.className = 'c';
  box.appendChild(c);
  sh.caret = c;
  sh.caretOn = false;
  sh.caretAnim = null;
  sh.caretKey = '';
  sh.box = box;
  de.appendChild(host);
  sh.host = host;
  sh.root = root;
  return true;
}
function handlesFor(field) {
  sh.field = field || null;
  // what a frame's handles were sized from, once a frame (main/index.js
  // page:raf, [handles] lines)
  if (!isTop && !handlesLogged) {
    handlesLogged = true;
    try {
      ipcRenderer.send('page:raf', `[handles] frame: dpr=${devicePixelRatio} vv=${window.visualViewport ? visualViewport.scale : '-'} ` +
        `ratio=${pcfg.ratio || '-'} size=${(48 * selUnit()).toFixed(1)} css px, ${innerWidth}x${innerHeight}`);
    } catch (e) { /* none */ }
  }
  clearTimeout(sh.off);
  if (!handlesHost())
    return;
  handlesPlace();
  requestAnimationFrame(() => sh.box && sh.box.classList.add('on'));
}
function handlesOff() {
  if (!sh.host || sh.drag)
    return;
  sh.box.classList.remove('on');
  sh.field = null;
  sh.ends = null;
  clearTimeout(sh.off);
  sh.off = setTimeout(() => {
    if (sh.host && !sh.box.classList.contains('on') && !sh.gripOn && !sh.caretOn && !sh.drag) {
      sh.host.remove();
      sh.host = null;
      sh.grip = null;
      sh.caret = null;
    }
  }, 250);
}

// The zoom while a handle moves (see the top): <html> scaled about the
// origin o (viewport px, as before the zoom). A point p of the page then
// shows at o + ZOOM * (p - o).
function zoomSet(o) {
  const de = document.documentElement;
  if (!sh.zoom) {
    const keep = {};
    for (const p of ['transform', 'transform-origin', 'transition'])
      keep[p] = [de.style.getPropertyValue(p), de.style.getPropertyPriority(p)];
    const r = de.getBoundingClientRect();
    sh.zoom = { keep, dx: r.left, dy: r.top, o: null, at: performance.now(), step: 0 };
    de.style.setProperty('transition', 'transform 0.1s', 'important');
  }
  sh.zoom.o = o;
  de.style.setProperty('transform-origin', `${o.x - sh.zoom.dx}px ${o.y - sh.zoom.dy}px`, 'important');
  de.style.setProperty('transform', `scale(${ZOOM})`, 'important');
}
function zoomOff() {
  const z = sh.zoom;
  if (!z)
    return;
  sh.zoom = null;
  const de = document.documentElement;
  de.style.setProperty('transform', 'scale(1)', 'important');
  setTimeout(() => {
    if (sh.zoom)
      return;
    for (const p of Object.keys(z.keep))
      de.style.setProperty(p, z.keep[p][0], z.keep[p][1]);
    handlesPlace();
  }, 120);
}
// viewport px as shown -> as before the zoom, and back
const unzoom = (x, y) => (sh.zoom ? { x: sh.zoom.o.x + (x - sh.zoom.o.x) / ZOOM, y: sh.zoom.o.y + (y - sh.zoom.o.y) / ZOOM } : { x, y });
const rezoom = (x, y) => (sh.zoom ? { x: sh.zoom.o.x + (x - sh.zoom.o.x) * ZOOM, y: sh.zoom.o.y + (y - sh.zoom.o.y) * ZOOM } : { x, y });

// The selection's two ends as shown: [{x, top, h}, {x, top, h}] in viewport
// px, or null. Page text: the first and the last selected character's box.
function edgeChar(r, first) {
  const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  let n = first ? r.startContainer : r.endContainer, off = first ? r.startOffset : r.endOffset;
  if (n.nodeType !== 3 || (first ? off >= n.data.length : off <= 0)) {
    if (n.nodeType === 3) {
      w.currentNode = n;
    } else if (first) {
      const c = n.childNodes[off];
      if (c && c.nodeType === 3 && c.data.length) {
        w.currentNode = c;
        return [c, 0];
      }
      w.currentNode = c || n;
      if (!c) {   // after n's last child: the next node after n
        let x = n;
        while (x && !x.nextSibling)
          x = x.parentNode;
        if (!x)
          return null;
        w.currentNode = x.nextSibling;
        if (x.nextSibling.nodeType === 3 && x.nextSibling.data.length)
          return [x.nextSibling, 0];
      }
    } else {
      const c = n.childNodes[off];
      if (c) {
        w.currentNode = c;
      } else {
        // the last text inside n ends the selection (n's own deepest last)
        w.currentNode = n;
        const last = w.lastChild();
        if (last && last.data.trim().length)
          return [last, last.data.trimEnd().length];
        w.currentNode = last || n;
      }
    }
    for (let i = 0; i < 400; i++) {
      const t = first ? w.nextNode() : w.previousNode();
      if (!t)
        return null;
      if (!r.intersectsNode(t))
        return null;
      if (t.data.trim().length)
        return first ? [t, t.data.search(/\S/)] : [t, t.data.trimEnd().length];
    }
    return null;
  }
  return [n, off];
}
function charBox(n, off, first) {
  const q = document.createRange();
  const len = n.data.length;
  const a = first ? off : Math.max(0, off - 1);
  q.setStart(n, Math.min(a, len));
  q.setEnd(n, Math.min(a + 1, len));
  const rs = [...q.getClientRects()].filter((b) => b.height > 0);
  return rs.length ? rs[first ? 0 : rs.length - 1] : null;
}
// A text field's position pos as shown: measured on a copy of the field's
// text in the handles' root, laid out as the field lays it out.
function fieldBox(f, pos) {
  const cs = getComputedStyle(f), multi = f.tagName === 'TEXTAREA';
  const m = document.createElement('div');
  m.className = 'm';
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'letterSpacing',
    'wordSpacing', 'textTransform', 'textIndent', 'tabSize', 'lineHeight', 'direction'])
    m.style[p] = cs[p];
  const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  const bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
  const pt = parseFloat(cs.paddingTop) || 0;
  const cw = f.clientWidth - pl - pr;
  if (multi) {
    m.style.whiteSpace = 'pre-wrap';
    m.style.overflowWrap = 'break-word';
    m.style.width = cw + 'px';
  }
  // (a password measured as shown, dots, and never its text)
  const v = String(f.type).toLowerCase() === 'password' ? '\u2022'.repeat((f.value || '').length) : (f.value || '');
  m.textContent = v.slice(0, pos);
  const mark = document.createElement('span');
  mark.textContent = v.slice(pos, pos + 1).replace(/\n/, '') || '​';
  m.appendChild(mark);
  sh.root.appendChild(m);
  // layout sizes (offset*): not scaled by the zoom
  const x0 = mark.offsetLeft, y0 = mark.offsetTop, h = mark.offsetHeight;
  let full = 0;
  if (!multi) {
    mark.textContent = '';
    m.textContent = v;
    full = m.offsetWidth;
  }
  m.remove();
  const fr = f.getBoundingClientRect();
  const o = unzoom(fr.left, fr.top);
  let x = o.x + bl + pl + x0 - f.scrollLeft;
  if (!multi && full < cw && /center|right|end/.test(cs.textAlign))
    x += cs.textAlign === 'center' ? (cw - full) / 2 : cw - full;
  const top = multi ? o.y + bt + pt + y0 - f.scrollTop : o.y + (f.offsetHeight - h) / 2;
  const a = rezoom(x, top);
  return { x: a.x, top: a.y, h: h * (sh.zoom ? ZOOM : 1) };
}
function selEnds() {
  const f = sh.field;
  if (f) {
    if (!f.isConnected || document.activeElement !== f || f.selectionStart === f.selectionEnd)
      return null;
    return [fieldBox(f, f.selectionStart), fieldBox(f, f.selectionEnd)];
  }
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed)
    return null;
  const r = sel.getRangeAt(0);
  const a = edgeChar(r, true), b = edgeChar(r, false);
  const ba = a && charBox(a[0], a[1], true), bb = b && charBox(b[0], b[1], false);
  if (!ba || !bb)
    return null;
  return [{ x: ba.left, top: ba.top, h: ba.height }, { x: bb.right, top: bb.top, h: bb.height }];
}
// Place the handles: the start's point at the selection's start, the end's
// at its end, each centred on its line; their size 48 units
// (Theme.iconSizeSmallPlus), as shown (so twice that in the zoom).
function handlesPlace() {
  if (!sh.host || sh.raf)
    return;
  sh.raf = requestAnimationFrame(() => {
    sh.raf = 0;
    if (!sh.host)
      return;
    const ends = selEnds();
    sh.ends = ends;
    const asked = 48 * selUnit(), s = asked * sh.fix;
    for (let i = 0; i < 2; i++) {
      const d = sh.h[i];
      if (!ends) {
        d.style.display = 'none';
        continue;
      }
      // the end as before the zoom, in the page's coordinates
      const e = ends[i], p = unzoom(e.x, e.top), hh = sh.zoom ? e.h / ZOOM : e.h;
      const left = (i ? p.x : p.x - s) + scrollX - (sh.zoom ? sh.zoom.dx + scrollX : 0);
      const top = p.y + hh / 2 - s / 2 + scrollY - (sh.zoom ? sh.zoom.dy + scrollY : 0);
      d.style.display = '';
      d.style.width = d.style.height = s + 'px';
      d.style.transform = `translate(${left}px, ${top}px)`;
    }
    // Drawn as asked? Stripe's checkout frame drew them some 3.3 times too
    // big on the phone (2026-12-19) though asked for the right size (log:
    // "[handles] frame: ... size=28.8 css px"; the PC draws that frame
    // right): measured once drawn, put right if 20 % off, and what was
    // measured logged once a frame. (Not in the drag zoom: it is meant to
    // be twice the size then.)
    if (ends && !sh.zoom && !sh.drag && sh.measures < 2) {
      const pic = sh.h[0].firstElementChild;
      const r = Math.max(sh.h[0].getBoundingClientRect().width, pic ? pic.getBoundingClientRect().width : 0);
      if (r > 0) {
        sh.measures++;
        const off = Math.abs(r - asked) > asked * 0.2;
        if (!isTop && !sh.measureLogged) {
          sh.measureLogged = true;
          try {
            ipcRenderer.send('page:raf', `[handles] frame: drawn ${r.toFixed(1)} css px for ${s.toFixed(1)} asked` +
              `${off ? ', put right' : ''}; html zoom=${getComputedStyle(document.documentElement).zoom}`);
          } catch (e) { /* none */ }
        }
        if (off) {
          sh.fix *= asked / r;
          handlesPlace();
        }
      }
    }
  });
}
addEventListener('scroll', () => handlesPlace(), { capture: true, passive: true });
addEventListener('resize', () => handlesPlace());
if (window.visualViewport)
  visualViewport.addEventListener('resize', () => handlesPlace());

// Dragging a handle (i: 0 the start, 1 the end).
function grabStart(e, i) {
  e.preventDefault();
  e.stopPropagation();
  const t = e.changedTouches[0], ends = selEnds();
  if (!t || !ends || sh.drag)
    return;
  const f = sh.field;
  let fixed;
  if (f) {
    fixed = i ? f.selectionStart : f.selectionEnd;
  } else {
    const r = getSelection().getRangeAt(0);
    fixed = i ? { node: r.startContainer, off: r.startOffset } : { node: r.endContainer, off: r.endOffset };
  }
  const end = ends[i], h = end.h, u = selUnit();
  const so = 40 * u, tm = 24 * u;   // Theme.itemSizeSmall / 2, Theme.paddingLarge
  // the origin: under the line, by so (near the top: the line at tm)
  const oy = end.top < (ZOOM - 1) * h + so + tm ? (ZOOM * end.top - tm) / (ZOOM - 1) : end.top + h + so / (ZOOM - 1);
  sh.drag = { id: t.identifier, i, fixed, h, dx: end.x - t.clientX, dy: 0, last: 0 };
  sh.box.classList.add('drag');
  zoomSet({ x: t.clientX, y: oy });
  // the end, zoomed, against the finger: kept as the finger moves
  sh.drag.dy = end.top + h / 2 - unzoom(t.clientX, t.clientY).y;   // the finger's place as before the zoom
  handlesPlace();
}
function grabMove(e) {
  const d = sh.drag;
  e.preventDefault();
  e.stopPropagation();
  if (!d)
    return;
  const t = [...e.changedTouches].find((x) => x.identifier === d.id);
  const z = sh.zoom;
  if (!t || !z || performance.now() - z.at < 100)   // as Silica: not while it grows
    return;
  // sideways the zoom follows the finger: under it, what's there unzoomed
  zoomSet({ x: t.clientX, y: z.o.y });
  const f0 = unzoom(t.clientX, t.clientY);
  const pre = { x: f0.x + d.dx, y: f0.y + d.dy };
  const at = rezoom(pre.x, pre.y);
  const f = sh.field;
  if (f) {
    const fr = f.getBoundingClientRect();
    const c = caretAt(Math.max(fr.left + 1, Math.min(fr.right - 1, at.x)), Math.max(fr.top + 1, Math.min(fr.bottom - 1, at.y)));
    if (c && c.node === f && d.caret) {
      if (f.selectionStart !== c.off || f.selectionEnd !== c.off)
        f.setSelectionRange(c.off, c.off);
    } else if (c && c.node === f) {
      const a = Math.min(d.fixed, c.off), b = Math.max(d.fixed, c.off);
      if (b > a)
        f.setSelectionRange(a, b, c.off < d.fixed ? 'backward' : 'forward');
    }
  } else if (d.caret) {
    const c = caretAt(at.x, at.y);
    if (c && d.editable && d.editable.contains(c.node)) {
      try { getSelection().collapse(c.node, c.off); } catch (err) { /* not a place for a caret */ }
    }
  } else {
    const c = caretAt(at.x, at.y);
    if (c && !(sh.host && sh.host.contains(c.node)) && !(c.node === d.fixed.node && c.off === d.fixed.off)) {
      try {
        getSelection().setBaseAndExtent(d.fixed.node, d.fixed.off, c.node, c.off);
      } catch (err) { /* not a place for a caret */ }
    }
  }
  // past the window's top or bottom: a line further, every 80 ms
  const now = performance.now();
  if (now - d.last > 80) {
    const shown = rezoom(0, pre.y).y;
    const step = d.h * ZOOM / (ZOOM - 1);
    if (shown < 24 * selUnit()) {
      zoomSet({ x: t.clientX, y: z.o.y - step });
      d.last = now;
    } else if (shown + d.h * ZOOM > innerHeight - 12 * selUnit()) {
      zoomSet({ x: t.clientX, y: z.o.y + step });
      d.last = now;
    }
  }
  handlesPlace();
}
function grabEnd(e) {
  e.preventDefault();
  e.stopPropagation();
  const d = sh.drag;
  if (!d || ![...e.changedTouches].some((x) => x.identifier === d.id))
    return;
  sh.drag = null;
  sh.box.classList.remove('drag');
  zoomOff();
  fingers = e.touches.length;
  if (d.caret) {
    handlesOff();
    setTimeout(gripSoon, 150);   // after the zoom's way back
  } else if (selText(sh.field)) {
    selCopy(sh.field);
  } else {
    handlesOff();
  }
}

// ---- the caret, as in Silica (silica-ref private/TextBase.qml, Cursor.qml):
// no handle, a line Theme.dp(2) wide in the text's colour, blinking every
// 800 ms (Cursor.qml; Chromium's own is a device pixel wide on the phone,
// "very thin and hard to grab", operator 2026-12-20: drawn here, Chromium's
// made transparent in that field while it has the focus; not where the page
// has hidden it itself: an editor drawing its own). A finger pressed on it
// (Theme.itemSizeExtraSmall wide about it, and as high about its line, in
// the field: Silica's positionHit goes from the line's top down, the field
// being taller there than a web page's) and moved
// past Theme.paddingMedium drags it, the page zoomed twice as for the
// selection handles; let go where it should be. A tap there steps one
// character when beside the caret on its line (cursorStepThreshold,
// itemSizeSmall / 2), else puts it at the tap, at a word's end for the
// space after it; a hold selects as anywhere. Chromium's own caret handle
// is taken away (plainSelection above). The touch area is a transparent
// element in the handles' root over that part of the field (so the page
// scrolls as ever elsewhere); text, search, url, tel and password fields,
// textareas and contenteditable places (email and number fields can't be
// given a caret from here: Chromium's handle stays there).
const GRIP_W = 70, GRIP_STEP = 40, GRIP_MOVE = 12;
function gripField() {
  let f = document.activeElement;
  while (f && f.shadowRoot && f.shadowRoot.activeElement)
    f = f.shadowRoot.activeElement;
  if (!f || f.disabled || f.readOnly)
    return null;
  if (f.tagName === 'TEXTAREA' || (f.tagName === 'INPUT' && /^(text|search|url|tel|password)$/i.test(f.type || 'text'))) {
    let a, b;
    try {
      a = f.selectionStart;
      b = f.selectionEnd;
    } catch (err) {
      return null;
    }
    return a !== null && a === b ? { f, pos: b, editable: false } : null;
  }
  if (f.isContentEditable) {
    const sel = getSelection();
    if (sel && sel.rangeCount && sel.isCollapsed && sel.focusNode && f.contains(sel.focusNode))
      return { f, pos: -1, editable: true };
  }
  return null;
}
// the caret as shown: {x, top, h} in viewport px, or null
function caretBox(g) {
  if (!g.editable)
    return fieldBox(g.f, g.pos);
  const sel = getSelection();
  if (!sel.rangeCount)
    return null;
  const r = sel.getRangeAt(0);
  const rr = r.getClientRects()[0] || r.getBoundingClientRect();
  return rr && rr.height ? { x: rr.left, top: rr.top, h: rr.height } : null;
}
function gripHide() {
  if (sh.grip)
    sh.grip.style.display = 'none';
  if (!sh.gripOn)
    return;
  sh.gripOn = false;
  // the root goes too when nothing else of it is up (as handlesOff)
  clearTimeout(sh.off);
  sh.off = setTimeout(() => {
    if (sh.host && !sh.box.classList.contains('on') && !sh.gripOn && !sh.caretOn && !sh.drag && !sh.field) {
      sh.host.remove();
      sh.host = null;
      sh.grip = null;
      sh.caret = null;
    }
  }, 250);
}
// Myoni's caret in field f (above): Chromium's made transparent there, its
// colour kept for this one. False where the page hid the caret itself, or
// the field can't be seen (an editor's hidden textarea).
function caretTake(f) {
  if (sh.caretF === f) {
    // (the page may have written its style afresh)
    if (sh.caretOwn && f.style.getPropertyValue('caret-color') !== 'transparent')
      f.style.setProperty('caret-color', 'transparent', 'important');
    return sh.caretOwn;
  }
  caretFree();
  sh.caretF = f;
  const cs = getComputedStyle(f), cc = cs.caretColor || 'auto';
  const clear = (v) => v === 'transparent' || /^rgba\(.*,\s*0(\.0*)?\)$/.test(v);
  let seen = true;
  try {
    seen = !f.checkVisibility || f.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  } catch (err) { /* asked plainly */ }
  if (clear(cc) || !seen || parseFloat(cs.opacity) < 0.05) {
    sh.caretOwn = false;
    return false;
  }
  sh.caretCol = cc !== 'auto' && cc !== 'currentcolor' ? cc : cs.color;
  if (clear(sh.caretCol))
    sh.caretCol = '#888';   // text drawn by the page over a see-through field
  sh.caretPrev = { v: f.style.getPropertyValue('caret-color'), p: f.style.getPropertyPriority('caret-color'), attr: f.hasAttribute('style') };
  f.style.setProperty('caret-color', 'transparent', 'important');
  sh.caretOwn = true;
  return true;
}
// Chromium's caret back in the field that had Myoni's.
function caretFree() {
  const f = sh.caretF, was = sh.caretPrev;
  sh.caretF = null;
  if (f && sh.caretOwn && was) {
    try {
      if (was.v)
        f.style.setProperty('caret-color', was.v, was.p);
      else
        f.style.removeProperty('caret-color');
      if (!was.attr && f.getAttribute('style') === '')
        f.removeAttribute('style');
    } catch (err) { /* gone */ }
  }
  sh.caretOwn = false;
  sh.caretPrev = null;
  caretHide();
}
function caretHide() {
  if (sh.caret)
    sh.caret.style.display = 'none';
  sh.caretOn = false;
}
// Draw it at b ({x, top, h}, viewport px, as caretBox), or not (null: not in
// sight); blinking anew when it moved or the text changed (Cursor.reset()).
function caretDraw(g, b) {
  if (!b || !document.hasFocus() || !sh.caret)
    return caretHide();
  const dpr = (devicePixelRatio || 1) * ((window.visualViewport && visualViewport.scale) || 1);
  const w = Math.max(1, Math.floor(2 * (pcfg.ratio || 1.25))) / dpr;   // Theme.dp(2), whole pixels
  const p = unzoom(b.x, b.top), hh = sh.zoom ? b.h / ZOOM : b.h;
  const snap = (v) => Math.round(v * dpr) / dpr;
  const left = snap(p.x - w / 2 + scrollX - (sh.zoom ? sh.zoom.dx + scrollX : 0));
  const top = snap(p.y + scrollY - (sh.zoom ? sh.zoom.dy + scrollY : 0));
  const c = sh.caret;
  c.style.width = w + 'px';
  c.style.height = snap(hh) + 'px';
  c.style.background = sh.caretCol;
  c.style.transform = `translate(${left}px, ${top}px)`;
  c.style.display = 'block';
  sh.caretOn = true;
  clearTimeout(sh.off);
  const key = `${left},${top},${g.editable ? '' : (g.f.value || '').length}`;
  if (!sh.caretAnim) {
    try {
      sh.caretAnim = c.animate([{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }],
        { duration: 1600, iterations: Infinity });
    } catch (err) { /* steady then */ }
  } else if (key !== sh.caretKey) {
    sh.caretAnim.currentTime = 0;
  }
  sh.caretKey = key;
}
// a is b or an ancestor of it, across shadow roots
function composedHas(a, b) {
  for (let n = b; n; n = n.parentNode || n.host) {
    if (n === a)
      return true;
  }
  return false;
}
function gripPlace() {
  // (in a drag of the caret or a finger on it the touch area stays; the
  // caret follows)
  const busy = !!(sh.drag || sh.gripT);
  const g = hold.stage ? null : gripField();
  if (!g) {
    caretFree();
    return busy ? undefined : gripHide();
  }
  if (!handlesHost())
    return;
  const b = caretBox(g);
  const fr = g.f.getBoundingClientRect();
  // no place for it (an empty line of an editable place): Chromium's own
  if (!b) {
    caretFree();
    return busy ? undefined : gripHide();
  }
  const seen = !(b.x < fr.left - 1 || b.x > fr.right + 1 || b.top + b.h < fr.top || b.top > fr.bottom);
  if (caretTake(g.f))
    caretDraw(g, seen ? b : null);
  if (busy)
    return;
  if (!seen)
    return gripHide();
  const w = GRIP_W * selUnit();
  const yc = b.top + b.h / 2, half = Math.max(b.h, w) / 2;
  const x0 = Math.max(b.x - w / 2, fr.left), x1 = Math.min(b.x + w / 2, fr.right);
  const y0 = Math.max(yc - half, fr.top), y1 = Math.min(yc + half, fr.bottom);
  if (x1 - x0 < 4 || y1 - y0 < 4)
    return gripHide();
  const d = sh.grip;
  d.style.width = (x1 - x0) + 'px';
  d.style.height = (y1 - y0) + 'px';
  d.style.transform = `translate(${x0 + scrollX}px, ${y0 + scrollY}px)`;
  d.style.display = 'block';
  sh.gripOn = true;
  clearTimeout(sh.off);
}
function gripSoon() {
  if (sh.gripRaf)
    return;
  sh.gripRaf = requestAnimationFrame(() => {
    sh.gripRaf = 0;
    gripPlace();
  });
}
for (const type of ['selectionchange', 'input', 'focusin', 'focusout'])
  addEventListener(type, gripSoon, true);
// (the frame's focus: the caret shows only with it, as Chromium's)
addEventListener('focus', gripSoon);
addEventListener('blur', gripSoon);
addEventListener('scroll', gripSoon, { capture: true, passive: true });
addEventListener('resize', gripSoon);
if (window.visualViewport)
  visualViewport.addEventListener('resize', gripSoon);
function gripStart(e) {
  e.preventDefault();
  e.stopPropagation();
  const t = e.changedTouches[0], g = gripField();
  if (!t || !g || sh.drag || sh.gripT)
    return;
  sh.gripT = { id: t.identifier, x: t.clientX, y: t.clientY, g };
  // (Silica's selection timer runs from the press as well)
  holdBegin(t, g.editable ? null : textField(g.f));
}
function gripMove(e) {
  e.preventDefault();
  e.stopPropagation();
  const gt = sh.gripT;
  if (!gt)
    return;
  if (sh.drag) {
    grabMove(e);
    return;
  }
  const t = [...e.changedTouches].find((x) => x.identifier === gt.id);
  const lim = GRIP_MOVE * selUnit();
  if (!t || (Math.abs(t.clientX - gt.x) <= lim && Math.abs(t.clientY - gt.y) <= lim))
    return;
  holdStop();
  if (hold.stage)
    return;   // a hold selected already: that selection stays
  caretGrab(t, gt.g);
}
function caretGrab(t, g) {
  if (!handlesHost())
    return;
  const end = caretBox(g);
  if (!end)
    return;
  const h = end.h, u = selUnit();
  const so = 40 * u, tm = 24 * u;   // as grabStart
  const oy = end.top < (ZOOM - 1) * h + so + tm ? (ZOOM * end.top - tm) / (ZOOM - 1) : end.top + h + so / (ZOOM - 1);
  sh.field = g.editable ? null : g.f;
  sh.drag = { id: t.identifier, i: 1, caret: true, editable: g.editable ? g.f : null, fixed: null, h, dx: end.x - t.clientX, dy: 0, last: 0 };
  sh.box.classList.add('drag');
  zoomSet({ x: t.clientX, y: oy });
  sh.drag.dy = end.top + h / 2 - unzoom(t.clientX, t.clientY).y;
}
function gripEnd(e) {
  e.preventDefault();
  e.stopPropagation();
  const gt = sh.gripT;
  const t = gt && [...e.changedTouches].find((x) => x.identifier === gt.id);
  if (!t)
    return;
  sh.gripT = null;
  if (sh.drag) {
    grabEnd(e);
    return;
  }
  // a hold that selected (the window's touchend has copied it), or no tap
  const g = gripField();
  if (e.type !== 'touchend' || !g || g.f !== gt.g.f) {
    gripSoon();
    return;
  }
  gripTap(g, t.clientX, t.clientY);
  gripSoon();
}
// A tap on the caret's area: on something of the page's over the field (a
// "show password" eye), that thing's click; else Silica's onReleased.
function gripTap(g, x, y) {
  const f = g.f;
  const under = document.elementsFromPoint(x, y).find((el) => el !== sh.host);
  if (under && !composedHas(under, f) && !composedHas(f, under) && typeof under.click === 'function') {
    under.click();
    return;
  }
  if (g.editable) {
    const c = caretAt(x, y);
    if (c && f.contains(c.node)) {
      try { getSelection().collapse(c.node, c.off); } catch (err) { /* not a place for a caret */ }
    }
    return;
  }
  const pos = g.pos, v = f.value || '', cr = fieldBox(f, pos), th = GRIP_STEP * selUnit();
  const onLine = y > cr.top && y < cr.top + cr.h;
  let p = pos;
  if (onLine && x < cr.x && x > cr.x - th) {
    if (pos > 0 && fieldBox(f, pos - 1).x < cr.x)
      p = pos - 1;                     // a character back
  } else if (onLine && x > cr.x + 2 && x < cr.x + 2 + th) {
    if (pos < v.length && fieldBox(f, pos + 1).x > cr.x)
      p = pos + 1;                     // a character on
  }
  if (p === pos) {
    const fr = f.getBoundingClientRect();
    const c = caretAt(Math.max(fr.left + 1, Math.min(fr.right - 1, x)), Math.max(fr.top + 1, Math.min(fr.bottom - 1, y)));
    if (c && c.node === f) {
      p = c.off;
      // the space after a word: the word's end
      if (p > 1 && p !== v.length && v[p - 1] === ' ' && v[p - 2] !== ' ' && fieldBox(f, p - 1).top === fieldBox(f, p).top)
        p--;
    }
  }
  try { f.setSelectionRange(p, p); } catch (err) { /* left as it is */ }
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
    under: path.slice(0, 3).map((x) => (x.localName || '') + (x.getAttribute && x.getAttribute('aria-label') ? `[${x.getAttribute('aria-label').slice(0, 30)}]` : '')).join('<') };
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
addEventListener('touchstart', () => {
  if (document.fullscreenElement && Date.now() - turn.touched > 500) {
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
    const look = (why) => {
      lookT = Date.now();
      if (!fl.enabled || !document.body)
        return;
      const de = document.documentElement;
      let ov = getComputedStyle(de).overflowY;
      if (ov === 'visible')
        ov = getComputedStyle(document.body).overflowY;
      const scrolls = !/hidden|clip/.test(ov);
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
      for (const b of found.values()) {
        if (b.rt - b.l >= innerWidth * 0.4 || b.r.height >= innerHeight * 0.5) {
          fixed++;
        } else if (fl.on) {
          liftUp(b.el, b.sticky);
          lift++;
        }
      }
      ipcRenderer.send('page:fold', { look: { scrolls, fixed, lifted: lift, early, why } });
      placeRoom();
    };
    addEventListener('touchstart', () => { early = false; }, { capture: true, passive: true });
    document.addEventListener('DOMContentLoaded', () => look('ready'));
    addEventListener('load', () => {
      look('load');
      setTimeout(() => look('load+1.5s'), 1500);
      setTimeout(() => { look('load+5s'); early = false; }, 5000);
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
