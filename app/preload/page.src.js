// page.js -- preload for web pages: runs in every frame, sandboxed, in an
// isolated world (the page can't see or call any of this). Built from
// page.src.js by tools/gen-preload.py, which inlines the include below.
//   - keyboard: shared/kbdfield.js reports the focused text field; typed text
//     comes back as kbd:apply (to the frame that reported focus);
//   - every frame: turning a fullscreen video's picture (a button), cookie
//     pop-ups answered (main/consent.js), file inputs (main/files.js),
//     dropdowns (main/choices.js);
//   - top frame only: pinch zoom on, swipe for back/forward, the scroll position after
//     Back, frame timing and media state when stats are on ([raf] and
//     [media] lines), and a phone's navigator.userAgentData for page scripts.
'use strict';

const { ipcRenderer, contextBridge, webFrame } = require('electron');

// @include ../shared/kbdfield.js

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
// A theme icon (main/theme.js) as a white canvas, or null without the theme.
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

// ---- the ad blocker's scriptlets (main/privacy.js), in the page's world
// before any of the page's own scripts, as uBlock Origin runs them. Each
// is self-contained; executeInMainWorld compiles it there itself, so the
// page's Content-Security-Policy doesn't apply to it.
try {
  const scripts = ipcRenderer.sendSync('page:scriptlets', location.href);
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

const kf = myoniKbdField((o) => {
  if (o && o.vp && !isTop)
    return;
  ipcRenderer.send('page:kbd', o);
});
ipcRenderer.on('kbd:apply', (e, t, isPre, rs, rl) => kf.apply(String(t), !!isPre, rs | 0, rl | 0));
ipcRenderer.on('kbd:closed', () => kf.closed());

// ---- turning a fullscreen video's picture, to watch it sideways while the
// phone's orientation lock stays on. Myoni's button for it is drawn by the
// bar's view, shrunk to a disc over the page (main/index.js): a page can't
// show one, as Chromium makes everything outside the fullscreen element
// inert. Each tap there sends the angle (0, 90 or 270) to every frame;
// the one with a fullscreen video turns its picture. Only the picture
// turns, through the video's own rotate/scale/translate properties
// (Chromium's fullscreen style pins `transform` on the fullscreen element,
// not these). The site's controls stay as they are and work as before.
// Touches in fullscreen bring the button back (page:fs-touch).
const turn = { angle: 0, v: null, ro: null, touched: 0 };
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
    root.append(styleEl(
      '.a{position:fixed;top:50%;width:52px;height:52px;margin-top:-26px;border-radius:26px;box-sizing:border-box;' +
      'background:rgba(0,0,0,.6);border:1px solid rgba(255,255,255,.18);box-shadow:0 2px 8px rgba(0,0,0,.35);' +
      'display:none;place-items:center;transition:background-color .12s;will-change:transform}' +
      `.a.on{background:${pcfg.hlbg || '#2f9be0'}}` +
      '.i{grid-area:1/1;width:30px;height:30px;display:none}.a.back .i.back,.a.fwd .i.fwd{display:block}' +
      'svg{fill:none;stroke:#fff;stroke-width:2.4;stroke-linecap:round;stroke-linejoin:round}'), el);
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
    if (c.stats && !rafOn) {
      rafOn = true;
      raf();
      mediaStats();
      if (isTop)
        dragStats();
    }
  }
  ipcRenderer.invoke('page:cfg').then(setCfg).catch(() => {});
  ipcRenderer.on('page:cfg', (e, c) => setCfg(c));
}
