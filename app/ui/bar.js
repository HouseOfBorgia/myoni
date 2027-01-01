// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// bar.js -- the bar along the bottom: back, address, reload/stop, tabs, menu.
//
// Modes: 'bar' (the strip, 52 CSS px view), 'find' (find in page, in the
// strip) and five that cover the window: 'editor' (address editing with
// suggestions), 'menu', 'grid' (tabs), 'panel' (bookmarks, history,
// downloads, settings: panels.js) and 'prompt' (a site asks for a
// permission: panels.js). The main process sizes the view from our 'size'
// messages and sends 'state' whenever the shown tab changes. Everything goes
// through window.myoni (preload/bar.js).
//
// The look is Silica's (bar.css): the theme's icons, colours and wallpaper
// come from runtime/js/theme.js ('theme'), and where this view sits on the screen
// ('place') lines its glass up with the wallpaper. In fullscreen the view
// is only the button that turns the video's picture ('turn').
'use strict';

const api = window.myoni;
const $ = (id) => document.getElementById(id);

const ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  forward: '<path d="M9 5l7 7-7 7"/>',
  reload: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4.5H15"/>',
  stop: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  shield: '<path d="M12 3.5l7 2.6v5.4c0 4.4-2.9 7.7-7 9-4.1-1.3-7-4.6-7-9V6.1z"/><path d="M8.7 12.1l2.3 2.3 4.3-4.6"/>',
  tabs: '<rect x="4.5" y="4.5" width="15" height="15" rx="3.5"/>',
  menu: '<circle cx="5.5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="18.5" cy="12" r="1.3" fill="currentColor"/>',
  lock: '<rect x="5.5" y="11" width="13" height="9.5" rx="2"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/>',
  warn: '<path d="M12 4.5l8.5 15h-17z"/><path d="M12 10v4.5M12 17v.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  desktop: '<rect x="3.5" y="5" width="17" height="11" rx="1.5"/><path d="M9 19.5h6M12 16v3.5"/>',
  mobile: '<rect x="7" y="3.5" width="10" height="17" rx="2"/><path d="M11 17.5h2"/>',
  mask: '<path d="M3.5 9.5c2.5-1.5 14.5-1.5 17 0 0 4-2 6.5-4.5 6.5-2 0-2.5-2-4-2s-2 2-4 2C5.5 16 3.5 13.5 3.5 9.5z"/>',
  power: '<path d="M12 4v7"/><path d="M7.5 6.8a7 7 0 1 0 9 0"/>',
  star: '<path d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  starOn: '<path fill="currentColor" d="M12 4l2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  zoom: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l4.5 4.5M10.5 8v5M8 10.5h5"/>',
  find: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l4.5 4.5"/>',
  books: '<path d="M7 4.5h10v15l-5-3.5-5 3.5z"/>',
  clock: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4.5l3 2"/>',
  down: '<path d="M12 4.5v11M7 11l5 5 5-5M5 19.5h14"/>',
  eye: '<path d="M2.5 12c2.6-4.4 6-6.5 9.5-6.5s6.9 2.1 9.5 6.5c-2.6 4.4-6 6.5-9.5 6.5S5.1 16.4 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6 6l1.8 1.8M16.2 16.2L18 18M6 18l1.8-1.8M16.2 7.8L18 6"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  dn: '<path d="M6 9l6 6 6-6"/>',
  reader: '<path d="M5 6.5h14M5 10.5h14M5 14.5h14M5 18.5h8.5"/>',
  // translate: a character and an A (Sailfish's theme has no such icon)
  translate: '<path d="M4 6.5h9M8.5 4.5v2M10.8 6.5c-.6 3.2-2.8 5.8-6.3 7.3M6.3 8.8c1 2 2.8 3.6 5 4.6"/><path d="M12.5 20l3.6-9 3.6 9M13.8 17h4.6"/>',
  grid: '<rect x="5" y="5" width="5.5" height="5.5" rx="1.2"/><rect x="13.5" y="5" width="5.5" height="5.5" rx="1.2"/><rect x="5" y="13.5" width="5.5" height="5.5" rx="1.2"/><path d="M16.25 13.5v5.5M13.5 16.25h5.5"/>',
  globe: '<circle cx="12" cy="12" r="7.5"/><path d="M4.5 12h15M12 4.5c2.5 2.5 2.5 12.5 0 15M12 4.5c-2.5 2.5-2.5 12.5 0 15"/>',
  play: '<path fill="currentColor" d="M8 5.5v13l10.5-6.5z"/>',
  pause: '<path d="M9 6v12M15 6v12"/>',
  call: '<path d="M6.5 4.5l3 .5 1 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1 .5 3c-.5 1-1.5 1.5-3 1.5C10.5 19 5 13.5 5 7.5c0-1.5.5-2.5 1.5-3z"/>',
  // pin: Tabler's (MIT, ASSETS.md); the theme's icon-m-pin is a SIM card's PIN
  pin: '<path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4"/><path d="M9 15l-4.5 4.5"/><path d="M14.5 4l5.5 5.5"/>',
  key: '<circle cx="8" cy="15.5" r="4"/><path d="M10.9 12.6L19.5 4M15.5 8l3 3"/>',
  share: '<circle cx="7" cy="12" r="2.2"/><circle cx="17" cy="6.5" r="2.2"/><circle cx="17" cy="17.5" r="2.2"/><path d="M9 11l6-3.5M9 13l6 3.5"/>',
};

// Myoni's icon names: the theme's icon for each (runtime/js/theme.js sends them).
const THEME_ICON = {
  back: 'icon-m-back', forward: 'icon-m-forward', reload: 'icon-m-refresh', stop: 'icon-m-reset',
  tabs: 'icon-m-tabs', menu: 'icon-m-menu', lock: 'icon-s-outline-secure', warn: 'icon-s-warning',
  plus: 'icon-m-add', newtab: 'icon-m-tab-new', close: 'icon-m-clear', closetab: 'icon-m-tab-close',
  cancel: 'icon-m-cancel', copy: 'icon-m-link', desktop: 'icon-m-computer', mobile: 'icon-m-phone',
  mask: 'icon-m-incognito-new', priv: 'icon-m-incognito', privOn: 'icon-m-incognito-selected',
  power: 'icon-m-dismiss', star: 'icon-m-favorite', starOn: 'icon-m-favorite-selected',
  find: 'icon-m-search-on-page', books: 'icon-m-favorite', clock: 'icon-m-history',
  down: 'icon-m-downloads', gear: 'icon-m-setting', up: 'icon-m-up', dn: 'icon-m-down',
  globe: 'icon-m-website', search: 'icon-m-search', delete: 'icon-m-delete', turn: 'icon-m-rotate',
  play: 'icon-l-play', pause: 'icon-l-pause', leave: 'icon-m-dismiss',
  call: 'icon-m-answer', share: 'icon-m-share', selclear: 'icon-m-input-remove', closeapp: 'icon-close-app',
  shield: 'icon-m-browser-permissions', key: 'icon-m-keys',
};
// Drawn ones that stand among the theme's (no theme icon of their own): with
// the theme's icons they're drawn as those are (bar.css svg.th), as big (the
// drawing about 3/4 of the icon, as the theme's icon-m-*) and with as thin a
// line (2 px of a 64 px icon-m-*, measured): [the viewBox around the
// drawing, its line in the viewBox's units: its size / 32].
const LIKE_THEME = {
  pin: ['1.5 1 21.5 21.5', 0.67],
  reader: ['2.3 2.8 19.4 19.4', 0.61],
  translate: ['0.95 1.35 21.8 21.8', 0.68],
  grid: ['2.3 2.3 19.4 19.4', 0.61],
};
const DRAWN_AS = { newtab: 'plus', closetab: 'close', cancel: 'close', priv: 'mask', privOn: 'mask',
                   delete: 'close', search: 'find', turn: 'reload', leave: 'close', selclear: 'close', closeapp: 'close' };
let themeIcons = {};

// An icon as HTML: the theme's (a mask in the text colour, bar.css .ic),
// else a drawn one. Small ones (icon-s-*) get the small size.
function svg(name) {
  const t = THEME_ICON[name];
  if (t && themeIcons[t])
    return `<span class="ic ic-${t}${t.startsWith('icon-s-') ? ' s' : ''}" aria-hidden="true"></span>`;
  if (LIKE_THEME[name] && Object.keys(themeIcons).length)
    return `<svg class="th" viewBox="${LIKE_THEME[name][0]}" style="--sw:${LIKE_THEME[name][1]}" aria-hidden="true">${ICONS[name]}</svg>`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS[DRAWN_AS[name]] || ''}</svg>`;
}

// ------------------------------------------------------------- theme

let lightScheme = false;
let turnOn = false;
let turnAngle = 0;
let vstate = { paused: true, t: 0, d: NaN };   // turned: the video (page:vstate)
let selState = null;   // text selected and copied in the page: { phone }
let noticeOn = false;  // "Copied to clipboard"
let noticeTimer = null;
let vdrag = null;   // seeking: the time under the finger
const iconSheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, iconSheet];

function applyTheme(t) {
  if (!t || typeof t !== 'object')
    return;
  const r = document.documentElement.style;
  if (t.unit > 0)
    r.setProperty('--u', `${t.unit}px`);
  if (t.dev > 0)
    r.setProperty('--dev', `${t.dev}px`);
  if (t.barH > 0)
    r.setProperty('--bar-h', `${t.barH}px`);
  r.setProperty('--cutout-top', `calc(${Math.max(0, +t.cutoutTop || 0)} * var(--dev))`);
  const f = t.fonts || {};
  for (const k of ['xs', 's', 'm', 'l', 'xl'])
    if (f[k] > 0)
      r.setProperty(`--fs-${k}`, `${f[k].toFixed(2)}px`);
  const c = t.colors || {};
  for (const [k, v] of [['--primary', c.primaryColor], ['--secondary', c.secondaryColor], ['--hl', c.highlightColor],
                        ['--hl2', c.secondaryHighlightColor], ['--hlbg', c.highlightBackgroundColor],
                        ['--dimmer', c.highlightDimmerColor], ['--bgglow', c.backgroundGlowColor]])
    if (typeof v === 'string' && v)
      r.setProperty(k, v);
  if (t.wallpaper)
    r.setProperty('--wall', `url("${t.wallpaper}")`);
  else
    r.removeProperty('--wall');
  // Silica's grain: one texel per screen pixel (drawn at CSS px it was the
  // page zoom's 2.5x: big dots)
  const texSize = `calc(${(t.textureSize | 0) || 16} * var(--dev))`;
  r.setProperty('--tex', t.texture ? `url("${t.texture}") 0 0 / ${texSize} repeat` : 'none');
  // GlassItem's lights, made from the phone's grain (runtime/js/theme.js glass())
  for (const k of ['on', 'off', 'back'])
    r.setProperty(`--gi-${k}`, t.glass && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(t.glass[k] || '') ? `url("${t.glass[k]}")` : 'none');
  lightScheme = !!t.light;
  themeIcons = t.icons && typeof t.icons === 'object' ? t.icons : {};
  iconSheet.replaceSync(Object.entries(themeIcons)
    .filter(([n, u]) => /^icon-[a-z0-9-]+$/.test(n) && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(u))
    .map(([n, u]) => `.ic-${n}{--m:url("${u}")}`).join('\n'));
  staticIcons();
  render();
  if (mode === 'menu')
    buildMenu();
  if (mode === 'grid')
    refreshGrid();
}
api.invoke('get', { what: 'theme' }).then(applyTheme).catch(() => {});
api.on('theme', applyTheme);
// Where this view is on the screen: its glass samples the wallpaper there.
api.on('place', (p) => {
  if (!p)
    return;
  const r = document.documentElement.style;
  r.setProperty('--view-top', `${p.top | 0}px`);
  r.setProperty('--view-left', `${p.left | 0}px`);
  if (p.vw > 0)
    r.setProperty('--win-w', `${p.vw | 0}px`);
  r.setProperty('--scr-w', `${p.w | 0}px`);
  r.setProperty('--scr-h', `${p.h | 0}px`);
});

let st = null;          // the last state from the main process
let mode = 'bar';
let toastTimer = null;
let gridPriv = false;
let housekeeping = false;   // the tab grid's close mode
let floatOn = false, folded = false;   // the floating bar (main/index.js), folded to its strip
let atEnd = false;                     // ... static at the page's very end
let tabList = [];       // for suggestions: the open tabs

// ------------------------------------------------------------- modes

const FULL = new Set(['editor', 'menu', 'grid', 'panel', 'prompt', 'context']);
const modeHooks = [];  // panels.js: called with (newMode, oldMode)

// Closing an overlay plays its way out (bar.css "ways in and out"): the mode
// is 'bar' at once, but the overlay stays drawn, and the bar's view as big as
// the window, for OUT_MS. now: without that (dragged away already, fullscreen).
const OUT_MS = { menu: 130, editor: 130, context: 150, grid: 180, panel: 220, prompt: 200 };
const still = matchMedia('(prefers-reduced-motion: reduce)');
let leaving = '';
let leaveTimer = null;

function setMode(m, now) {
  const was = mode;
  mode = m;
  if (m !== 'bar' || was !== 'bar' || now) {   // (not: closed again while on its way out)
    clearTimeout(leaveTimer);
    leaving = m === 'bar' && !now && !still.matches && OUT_MS[was] ? was : '';
    if (leaving)
      leaveTimer = setTimeout(left, OUT_MS[leaving]);
  }
  render();
  if (!leaving)
    api.send('size', { full: FULL.has(m), focus: m === 'find' });
  if (was === 'editor' && m !== 'editor')
    $('addr').blur();
  if (was === 'find' && m !== 'find')
    stopFind();
  for (const h of modeHooks)
    h(m, was);
}

function left() {
  leaving = '';
  render();
  api.send('size', { full: FULL.has(mode), focus: mode === 'find' });
}

// ------------------------------------------------------------- render

// the bar floats on under these (they cover it), not under the menu
const OVER_BAR = new Set(['editor', 'grid', 'panel', 'prompt', 'context']);

function render() {
  const b = document.body;
  const seen = leaving || mode;   // the overlay on the screen
  const floats = floatOn && !selState && (mode === 'bar' || OVER_BAR.has(mode));
  const a = st && st.active;
  b.className = [
    lightScheme ? 'light' : '',
    st && st.fullscreen ? 'fs' : '',
    st && st.fullscreen && turnAngle ? 'turned' : '',
    selState && mode === 'bar' ? 'selecting' : '',
    selState && selState.phone ? 'selphone' : '',
    noticeOn ? 'noticeup' : '',
    turnOn ? 'turnon' : '',
    FULL.has(seen) ? 'full' : '',
    leaving ? 'leaving' : '',
    seen === 'editor' ? 'editing' : '',
    seen === 'menu' ? 'menuopen' : '',
    seen === 'grid' ? 'gridopen' : '',
    seen === 'grid' && gridPriv ? 'gridpriv' : '',
    mode === 'grid' && housekeeping ? 'housekeeping' : '',
    seen === 'panel' ? 'panelopen' : '',
    seen === 'prompt' ? 'promptopen' : '',
    seen === 'context' ? 'ctxopen' : '',
    mode === 'find' ? 'finding' : '',
    floats && !atEnd ? 'float' : '',
    floats && !atEnd && folded ? 'folded' : '',
    floats && atEnd ? 'atend' : '',
    st && st.tabsLeft ? 'tabsleft' : '',
    a && a.pw ? 'haspw' : '',
    a && a.priv ? 'priv' : '',
    a && a.loading ? 'loading' : '',
    st && st.app ? 'app' : '',
  ].filter(Boolean).join(' ');
  if (!a)
    return;
  if (a.under)
    b.style.setProperty('--under', a.under);
  else
    b.style.removeProperty('--under');
  $('back').disabled = !a.canBack;
  $('count').textContent = String(a.priv ? st.privTabs : st.tabs);
  if (!toastTimer) {
    const host = a.crashed ? 'Page crashed: tap to reload' : a.host;
    hostEnd($('host'), host || 'Search or enter address');
    $('site').classList.toggle('empty', !host);
    const lock = !a.host ? '' : a.secure ? svg('lock') : svg('warn');
    $('lock').innerHTML = lock;
    $('lock').classList.toggle('warn', !!a.host && !a.secure);
  }
  // Sailfish Browser's tabs icon: a turn forward for a new tab, back for a
  // closed one (TabButton: RotationAnimator, 1.5 s)
  const n = a.priv ? st.privTabs : st.tabs;
  if (tabsSeen && tabsSeen.priv === !!a.priv && n !== tabsSeen.n)
    spinTabs(n > tabsSeen.n ? 1 : -1);
  tabsSeen = { n, priv: !!a.priv };
  if (floatOn)
    foldGeom();
}
// (the Back button came or went: the site's name moved)
$('back').addEventListener('transitionend', (e) => { if (e.propertyName === 'width' && floatOn) foldGeom(); });
let tabsSeen = null;
// A host is read from its end (the site it is): a long one is cut at its
// start, never there (accounts.google.com.<look-alike>.test).
function hostEnd(node, host) {
  const b = document.createElement('bdi');
  b.dir = 'ltr';
  b.textContent = host;
  node.classList.add('hostend');
  node.replaceChildren(b);
  return node;
}
// An address on one line: the host as above, then as much of the rest as fits.
function urlLine(node, url) {
  let u = null;
  try { u = new URL(url); } catch (e) { /* not an address */ }
  if (!u || !/^https?:$/.test(u.protocol)) {
    node.textContent = url;
    return node;
  }
  const rest = document.createElement('span');
  rest.className = 'path';
  rest.textContent = (u.pathname + u.search + u.hash).replace(/\/$/, '');
  node.classList.add('urlline');
  node.replaceChildren(hostEnd(document.createElement('span'), u.host.replace(/^www\./, '')), rest);
  return node;
}
function spinTabs(dir) {
  const ic = $('tabsbtn').firstElementChild;
  if (ic && ic.animate)
    ic.animate([{ rotate: '0deg' }, { rotate: `${dir * 360}deg` }], { duration: 1500 });
}

// The floating bar's state (main/index.js): floating or docked, folded.
api.on('float', (f) => {
  floatOn = !!(f && f.on);
  atEnd = floatOn && !!f.end;
  const fold = floatOn && !!f.fold;
  if (fold && !folded)
    foldGeom();
  folded = fold;
  render();
});
// Where the folded bar's strip goes (bar.css "the bar"): the site's name
// slides to the middle, a strip's height up from paddingMedium, and shrinks
// from the bar's font to fontSizeExtraSmall; the strip is as wide as the
// name and paddingLarge each side. Layout sizes (offset*), so transforms
// don't count; from the bar's bottom (the view's: the bar is anchored
// there, and taller than the view once it is down to the strip), so the
// view's height doesn't either.
function foldGeom() {
  const el = $('sitein'), row = $('barrow'), bar = $('bar');
  const css = getComputedStyle(document.documentElement);
  const u = parseFloat(css.getPropertyValue('--u')) || 0.5;
  const fs = parseFloat(getComputedStyle($('site')).fontSize) || 32 * u;
  const xs = parseFloat(css.getPropertyValue('--fs-xs')) || 24 * u;
  const sc = Math.min(1, xs / fs);
  const w = el.offsetWidth, h = el.offsetHeight;
  const y = row.offsetTop + el.offsetTop;
  // across: in the row (centred, as the strip), not the view (narrower folded)
  const rowW = row.offsetWidth;
  const sw = Math.min(rowW, w * sc + 2 * 24 * u);
  const dx = rowW / 2 - (w * sc) / 2 - el.offsetLeft;
  const fromBottom = bar.offsetHeight - (y + h / 2);
  const dy = fromBottom - (12 * u + (46 * u) / 2);
  const r = document.body.style;
  r.setProperty('--strip-w', `${Math.round(sw)}px`);
  r.setProperty('--fold-dx', `${dx.toFixed(1)}px`);
  r.setProperty('--fold-dy', `${dy.toFixed(1)}px`);
  r.setProperty('--fold-s', sc.toFixed(3));
  // the view goes down to the strip once the page stops (main/index.js)
  const sw1 = Math.ceil(sw);
  if (sw1 !== stripSent) {
    stripSent = sw1;
    api.send('do', { a: 'strip', w: sw1 });
  }
}
let stripSent = 0;
// Folded, a tap anywhere on the bar's view brings the bar back (as Safari's).
$('bar').addEventListener('click', (e) => {
  if (!folded)
    return;
  e.stopPropagation();
  e.preventDefault();
  api.send('do', { a: 'unfold' });
}, true);
addEventListener('resize', () => { if (floatOn) foldGeom(); });

// ------------------------------------------------------------- the bar

function nav(a) {
  api.send('nav', { a });
}

// The icons that don't change with the state (again when the theme comes).
function staticIcons() {
  $('back').innerHTML = svg('back');
  $('tabsbtn').innerHTML = svg('tabs') + '<span id="count"></span>';
  $('menubtn').innerHTML = svg('menu');
  $('pwbtn').innerHTML = svg('key');
  $('gridnew').innerHTML = svg('newtab');
  $('griddone').innerHTML = svg('back');
  $('cancel').innerHTML = svg('cancel');
  $('findprev').innerHTML = svg('up');
  $('findnext').innerHTML = svg('dn');
  $('findclose').innerHTML = svg('cancel');
  $('turnbtn').innerHTML = svg('turn');
  $('vexit').innerHTML = svg('leave');
  for (const [id, ic] of [['selcall', 'call'], ['selshare', 'share'], ['selsearch', 'search'], ['selclear', 'selclear']])
    $(id).querySelector('.selic').innerHTML = svg(ic);
  vrender();
}
staticIcons();

// Back: a tap goes back a page, a hold lists the tab's pages. A second tap
// just as the button goes (the first page reached) is not the address's.
let backAt = 0;
$('back').addEventListener('click', () => {
  if ($('back').dataset.held) {
    delete $('back').dataset.held;
    return;
  }
  backAt = Date.now();
  nav('back');
});
pressable($('back'), openTabHistory, 'down');
// (let go, the click is the backdrop's, over the button by then: not a tap on it)
for (const type of ['touchend', 'touchcancel', 'pointerup'])
  $('back').addEventListener(type, () => setTimeout(() => { delete $('back').dataset.held; }, 100));
$('back').addEventListener('contextmenu', (e) => e.preventDefault());
$('tabsbtn').addEventListener('click', openGrid);
$('menubtn').addEventListener('click', () => {
  if (mode === 'menu') {
    setMode('bar');
  } else {
    tabPages = null;
    buildMenu();
    setMode('menu');
  }
});
$('site').addEventListener('click', () => {
  if (Date.now() - backAt < 500)
    return;
  if (st && st.active.crashed)
    nav('reload');
  else if (!(st && st.app))
    openEditor();
});
$('backdrop').addEventListener('click', () => { if (!$('back').dataset.held) setMode('bar'); });

// Swipes along the bar: left/right for the next/previous tab, up for the grid.
(function () {
  let x0 = 0, y0 = 0, down = false;
  const el = $('bar');
  el.addEventListener('pointerdown', (e) => { down = true; x0 = e.clientX; y0 = e.clientY; });
  el.addEventListener('pointercancel', () => { down = false; });
  el.addEventListener('pointerup', (e) => {
    if (!down)
      return;
    down = false;
    const dx = e.clientX - x0, dy = e.clientY - y0;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy))
      api.send('tab', { a: 'step', dir: dx < 0 ? 1 : -1 });
    else if (dy < -40 && Math.abs(dy) > 2 * Math.abs(dx))
      openGrid();
  });
})();

api.on('state', (s) => {
  st = s;
  if (s.fullscreen && FULL.has(mode))
    setMode('bar', true);
  render();
  if (mode === 'menu' && tabPages && tabPages.id !== st.active.id)
    setMode('bar');
  else if (mode === 'menu' && !tabPages)
    buildMenu();
  if (mode === 'grid')
    markActive();
});

api.on('toast', (text) => {
  clearTimeout(toastTimer);
  $('host').textContent = String(text);
  $('site').classList.remove('empty');
  $('lock').innerHTML = '';
  toastTimer = setTimeout(() => { toastTimer = null; render(); }, 1800);
});

// Fullscreen: the view is the turn button, shown for a while after each touch.
// Turned: it covers the page, Myoni's video controls turned with the picture
// (bar.css .vctl; the page reports the video, preload/page.js).
api.on('turn', (t) => {
  turnOn = !!(t && t.shown);
  turnAngle = t ? t.angle | 0 : 0;
  document.body.style.setProperty('--vturn', `${turnAngle}deg`);
  if (!turnAngle)
    vstate = { paused: true, t: 0, d: NaN };
  vrender();
  render();
});
$('turnbtn').addEventListener('click', () => api.send('do', { a: 'turn' }));

// Text selected in the page and copied (main/index.js 'selection'): the
// notice for 3 s, the selection's toolbar until it goes.
api.on('selection', (s) => {
  selState = s && typeof s === 'object' ? { phone: !!s.phone } : null;
  if (!s) {
    noticeOn = false;
    clearTimeout(noticeTimer);
  }
  render();
});
api.on('notice', () => {
  noticeOn = true;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { noticeOn = false; render(); }, 3000);
  render();
});

// The address, Sailfish's way: a hold on it copies the whole address (when
// let go; a tap still opens the editor). In the editor a hold selects the
// word under the finger, a longer one the whole address; let go, copied
// (the preload's shared/select.js, as in pages).
// Touch events: Chromium's long press (500 ms) can end a hold's pointer
// events with a pointercancel (on the phone the copy never came); a hold
// that reached a stage copies however it ends. Chromium's own long-press
// selection stays out (as in pages: preload/page.src.js).
const SEL_HOLD = [550, 1300];
let barFingers = 0;
for (const type of ['touchstart', 'touchend', 'touchcancel'])
  addEventListener(type, (e) => { barFingers = e.touches.length; }, { capture: true, passive: true });
addEventListener('selectstart', (e) => {
  if (barFingers)
    e.preventDefault();
}, true);
function holdCopy(el, stages, copy) {
  let timers = [], held = 0, x0 = 0, y0 = 0, down = false;
  const stop = () => { timers.forEach(clearTimeout); timers = []; };
  const start = (x, y) => {
    stop();
    held = 0;
    down = true;
    x0 = x;
    y0 = y;
    stages.forEach((fn, i) => timers.push(setTimeout(() => { if (fn(x0, y0) !== false) held = i + 1; }, SEL_HOLD[i])));
  };
  const move = (x, y) => {
    if (Math.hypot(x - x0, y - y0) > 10)
      stop();
  };
  const end = () => {
    if (!down)
      return;
    down = false;
    stop();
    el.classList.remove('held');
    if (held)
      copy();
  };
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1)
      start(e.touches[0].clientX, e.touches[0].clientY);
    else
      end();
  }, { passive: true });
  el.addEventListener('touchmove', (e) => move(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
  // a mouse (a PC)
  el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') start(e.clientX, e.clientY); });
  el.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') move(e.clientX, e.clientY); });
  el.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') end(); });
  // the tap that ends a hold: not a tap
  el.addEventListener('click', (e) => {
    if (held) {
      held = 0;
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
  // no context menu from the long press
  el.addEventListener('contextmenu', (e) => e.preventDefault());
}
holdCopy($('site'), [() => { if (st && st.active && st.active.url) $('site').classList.add('held'); else return false; }],
  () => api.send('do', { a: 'copyurl' }));
// The address editor's field (and the bar's other text fields): the
// pages' caret, hold and handles, from the bar's preload (preload/bar.src.js,
// shared/select.js).
for (const b of document.querySelectorAll('.selbtn'))
  b.addEventListener('click', () => api.send('do', { a: 'sel', op: b.dataset.op }));

function fmtTime(sec) {
  const n = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, x = String(n % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`;
}
function vrender() {
  const d = vstate.d, live = !(Number.isFinite(d) && d > 0);
  const t = vdrag ? vdrag.t : vstate.t;
  $('vplay').innerHTML = svg(vstate.paused ? 'play' : 'pause');
  $('vnow').textContent = fmtTime(t);
  $('vend').textContent = live ? '' : fmtTime(d);
  $('vslider').classList.toggle('live', live);
  $('vctl').style.setProperty('--vpos', live ? '0%' : `${(100 * Math.min(1, Math.max(0, t / d))).toFixed(2)}%`);
}
api.on('vstate', (v) => {
  if (v && typeof v === 'object') {
    vstate = { paused: !!v.paused, t: +v.t || 0, d: +v.d };
    vrender();
  }
});
$('vtap').addEventListener('click', () => api.send('do', { a: turnOn ? 'vhide' : 'vshow' }));
$('vplay').addEventListener('click', () => api.send('do', { a: 'vctl', op: 'toggle' }));
$('vexit').addEventListener('click', () => api.send('do', { a: 'vctl', op: 'exit' }));
// The slider: offsetX is in its own (turned) frame.
(() => {
  const sl = $('vslider');
  const at = (e) => {
    const w = sl.offsetWidth || 1;
    return Math.min(1, Math.max(0, e.offsetX / w)) * vstate.d;
  };
  sl.addEventListener('pointerdown', (e) => {
    if (!(Number.isFinite(vstate.d) && vstate.d > 0))
      return;
    try { sl.setPointerCapture(e.pointerId); } catch (err) { /* gone */ }
    vdrag = { id: e.pointerId, t: at(e) };
    api.send('do', { a: 'vshow' });
    vrender();
  });
  sl.addEventListener('pointermove', (e) => {
    if (vdrag && e.pointerId === vdrag.id) {
      vdrag.t = at(e);
      vrender();
    }
  });
  const end = (e) => {
    if (!vdrag || e.pointerId !== vdrag.id)
      return;
    if (e.type === 'pointerup')
      api.send('do', { a: 'vctl', op: 'seek', t: vdrag.t });
    vstate.t = vdrag.t;
    vdrag = null;
    vrender();
  };
  sl.addEventListener('pointerup', end);
  sl.addEventListener('pointercancel', end);
})();

api.on('open', (what) => {
  if (what === 'editor')
    openEditor();
  else if (what === 'grid')
    openGrid();
  // a link from another app opened in a new tab (main/index.js openLink):
  // its page, not the tab grid or a panel left open (a question waiting for
  // an answer stays)
  else if (what === 'page' && ['grid', 'menu', 'editor', 'panel'].includes(mode))
    setMode('bar');
});

// ------------------------------------------------------------- address editor

const kf = sfeKbdField((o) => api.send('kbd', o));
api.on('kbd-apply', (t, isPre, rs, rl) => kf.apply(String(t), !!isPre, rs | 0, rl | 0));
api.on('kbd-closed', () => kf.closed());
// the caret moved by Myoni's handles (preload/bar.js: their touches never
// reach this page's own listeners)
document.addEventListener('myoni-caret-moved', () => kf.moved());

function openEditor() {
  const a = st && st.active;
  const addr = $('addr');
  addr.value = a && a.url && a.url !== 'about:blank' ? a.url : '';
  stored = [];
  typed = false;
  setMode('editor');
  loadDial();
  api.invoke('tabs').then((l) => { tabList = l; suggest(); }).catch(() => {});
  suggest();
  // The main process gives the bar keyboard focus with the 'size' message;
  // focus the field once that has happened.
  setTimeout(() => {
    addr.focus();
    addr.select();
    kf.show();
  }, 60);
}

function looksLikeAddress(s) {
  return !/\s/.test(s) && (/^[a-z][a-z0-9+.-]*:/i.test(s) || /\.[a-z]{2,}(:\d+)?([/?#]|$)/i.test(s) ||
         /^localhost/i.test(s));
}

let stored = [];        // history and bookmarks matching the field
let suggestGen = 0;
function fetchSuggest() {
  const q = $('addr').value.trim();
  const gen = ++suggestGen;
  if (!q) {
    stored = [];
    suggest();
    return;
  }
  api.invoke('get', { what: 'suggest', text: q }).then((l) => {
    if (gen === suggestGen) {
      stored = Array.isArray(l) ? l : [];
      suggest();
    }
  }).catch(() => {});
}

function suggest() {
  const ul = $('suggest');
  const q = $('addr').value.trim();
  ul.textContent = '';
  if (!q || !typed)
    return;   // the speed dial instead
  const items = [];
  // pre: where a finger on it connects early (main/index.js preconnect)
  if (looksLikeAddress(q))
    items.push({ kind: 'Go to', icon: 'globe', text: q, go: () => api.send('nav', { a: 'go', url: q }), pre: { go: q } });
  for (const r of stored.slice(0, 5))
    items.push({ kind: r.bookmark ? 'Bookmark' : 'History', icon: r.bookmark ? 'books' : 'clock', text: r.title || r.url, sub: r.url,
                 go: () => api.send('do', { a: 'open', url: r.url }), pre: { url: r.url } });
  items.push({ kind: 'Search', icon: 'search', text: q, go: () => api.send('nav', { a: 'go', url: q, search: true }), pre: { search: true } });
  const lq = q.toLowerCase();
  for (const t of tabList) {
    if (t.active || items.length >= 7)
      continue;
    if ((t.title || '').toLowerCase().includes(lq) || (t.url || '').toLowerCase().includes(lq))
      items.push({ kind: 'Switch to tab', icon: 'tabs', text: t.title || t.url, go: () => api.send('tab', { a: 'activate', id: t.id }) });
  }
  // The field sits at the bottom: the best match goes nearest to it.
  for (const it of items.reverse()) {
    const li = document.createElement('li');
    li.innerHTML = svg(it.icon);
    const txt = document.createElement('span');
    txt.className = 'txt';
    const k = document.createElement('span');
    k.className = 'vh';
    k.textContent = it.kind + ' ';
    const title = document.createElement('span');
    title.className = 'title';
    title.textContent = it.text;
    txt.append(k, title);
    if (it.sub && it.sub !== it.text) {
      const u = document.createElement('span');
      u.className = 'sub';
      urlLine(u, it.sub);
      txt.append(u);
    }
    li.append(txt);
    if (it.pre)
      li.addEventListener('pointerdown', () => connectEarly(it.pre));
    li.addEventListener('click', () => { it.go(); setMode('bar'); });
    ul.append(li);
  }
}

// ---- the speed dial (main/dial.js): while nothing is typed, or the field
// is emptied, the editor shows sites as tiles over the field, four a row
// (Sailfish Browser's favourites grid): bookmarks and the most visited, up
// to the window's top, and under a line, next to the field, the pinned ones.
// A tap opens one in this tab; press and hold for its menu.
let typed = false;      // typed in the field since the editor opened
// Connect early (Settings, Performance): the main process ignores it when off
function connectEarly(pre) {
  api.send('do', { a: 'preconnect', ...pre });
}
let dialList = [];
function loadDial() {
  dialList = [];
  renderDial();
  api.invoke('get', { what: 'dial' }).then((l) => {
    dialList = Array.isArray(l) ? l : [];
    renderDial();
  }).catch(() => {});
}
function renderDial() {
  const box = $('dial'), most = $('dialtiles'), pins = $('dialpins');
  if (typeof closeMenu === 'function' && box.querySelector('.cmenu'))
    closeMenu();
  most.textContent = '';
  pins.textContent = '';
  const show = mode === 'editor' && (!typed || !$('addr').value.trim()) && dialList.length > 0;
  box.hidden = !show;
  document.querySelector('.editor').classList.toggle('dialling', show);
  if (!show)
    return;
  for (const d of dialList)
    (d.kind === 'pin' ? pins : most).append(dialTile(d));
  pins.hidden = !pins.children.length;
  // the pinned sites and the field stay; what is above scrolls, from its end
  most.parentElement.scrollTop = most.parentElement.scrollHeight;
}
// A letter tile's colour: the site's name hashed to a hue, Silica-dim
function dialHue(s) {
  let h = 0;
  for (const c of s)
    h = (h * 31 + c.codePointAt(0)) % 360;
  return h;
}
function dialTile(d) {
  const b = document.createElement('button');
  b.className = 'dtile' + (d.kind === 'pin' ? ' dpinned' : '');
  b.dataset.url = d.url;
  const ic = document.createElement('div');
  ic.className = 'dicon';
  if (d.icon && d.icon.startsWith('data:image/')) {
    const img = document.createElement('img');
    img.src = d.icon;
    img.alt = '';
    ic.append(img);
  } else {
    ic.classList.add('letter');
    ic.style.setProperty('--dh', dialHue(d.site || d.url));
    ic.textContent = (d.site || '?').charAt(0).toUpperCase();
  }
  if (d.kind === 'pin') {
    const mark = document.createElement('span');
    mark.className = 'dpin';
    mark.innerHTML = svg('pin');
    ic.append(mark);
  }
  const label = document.createElement('div');
  label.className = 'dlabel';
  label.textContent = d.title || d.site || d.url;
  b.append(ic, label);
  b.setAttribute('aria-label', `${d.title || d.site} (${d.kind === 'pin' ? 'pinned' : d.kind === 'bookmark' ? 'bookmark' : 'most visited'})`);
  b.addEventListener('click', () => {
    if (b.dataset.held) {   // the hold's own lift
      delete b.dataset.held;
      return;
    }
    api.send('do', { a: 'open', url: d.url });
    setMode('bar');
  });
  b.addEventListener('contextmenu', (e) => e.preventDefault());
  b.addEventListener('pointerdown', () => connectEarly({ url: d.url }));
  // touch events, as the tab view's covers (pressable): Chromium's own long
  // press cancels a held pointer at 500 ms
  {
    pressable(b, () => {
      const items = [];
      if (d.kind === 'pin') {
        items.push({ text: 'Unpin', go: () => dialOp('unpin', d) });
      } else {
        items.push({ text: 'Pin to speed dial', go: () => dialOp('pin', d) });
        if (d.kind === 'top')
          items.push({ text: 'Remove from speed dial', go: () => dialOp('hide', d) });
      }
      // the menu under the tile's row (four a row)
      const tiles = [...b.parentElement.querySelectorAll('.dtile')];
      const end = tiles[Math.min(tiles.length - 1, Math.floor(tiles.indexOf(b) / 4) * 4 + 3)];
      showMenu(b, items, end);
      // The dial sits on the field, so the menu pushes the tiles up and its
      // items come under the finger: the hold's own lift picks none.
      const m = typeof openMenu !== 'undefined' && openMenu && openMenu.menu;
      if (m) {
        const t0 = Date.now();
        m.addEventListener('click', (e) => {
          if (Date.now() - t0 < 400) {
            e.stopPropagation();
            e.preventDefault();
          }
        }, true);
      }
    }, 'pressed');
  }
  return b;
}
function dialOp(op, d) {
  api.send('do', { a: 'dial', op, url: d.url, title: d.title });
  setTimeout(loadDial, 50);
}

$('addr').addEventListener('input', () => {
  if (!typed && $('addr').value.trim())
    connectEarly({ search: true });   // the first key: most typing ends in a search
  typed = true;
  renderDial();
  suggest();
  fetchSuggest();
});
$('addr').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    const v = $('addr').value.trim();
    if (v)
      api.send('nav', { a: 'go', url: v });
    setMode('bar');
  } else if (e.key === 'Escape') {
    setMode('bar');
  }
});
$('cancel').addEventListener('click', () => setMode('bar'));

// ------------------------------------------------------------- menu

// Atlantic's pop-up menu: groups of rows (the page's, tabs, the library,
// which is nearest the thumb), over a row of icon buttons. The ad blocker's
// row is a switch (the setting adblock; its kinds are in Settings): the menu
// stays, the page loads again.
function menuGroups() {
  const a = st.active;
  const web = !!a.host;
  // a PDF in Myoni's viewer (main/pdf.js): to Downloads, for Documents; the
  // page tools aren't for it
  if (a.pdf) {
    const pdfPage = [
      { icon: 'shield', label: 'Ad blocker', sw: !!st.adblock, stay: true, on: !!st.adblockReady,
        go: () => api.send('do', { a: 'set', key: 'adblock', value: !st.adblock }) },
      { icon: 'down', label: a.pdfFilled ? 'Save filled PDF' : 'Download PDF', go: () => api.send('menu', { a: 'savepdf' }) },
      { icon: 'find', label: 'Find in page', go: openFind },
      { icon: 'share', label: 'Share', go: () => api.send('do', { a: 'sharepage' }) },
    ];
    if (a.pdfContents)
      pdfPage.splice(1, 0, { icon: 'reader', label: 'Contents', go: () => api.send('menu', { a: 'pdfcontents' }) });
    if (!st.app && !a.priv)
      pdfPage.push({ icon: 'pin', label: a.pinned ? 'Unpin tab' : 'Pin tab',
                     go: () => api.send('tab', { a: 'pin', id: a.id, on: !a.pinned }) });
    if (st.app)
      return [pdfPage];
    return [pdfPage, ...libraryGroups()];
  }
  const page = [
    { icon: 'shield', label: 'Ad blocker', sw: !!st.adblock, stay: true, on: !!st.adblockReady,
      note: st.adblock && a.blocked > 0 ? `${a.blocked} blocked` : '',
      go: () => api.send('do', { a: 'set', key: 'adblock', value: !st.adblock }) },
    { icon: 'reader', label: a.reader ? 'Close reader view' : 'Reader view', on: web || a.reader,
      go: () => api.send('menu', { a: 'reader' }) },
    // on the phone (main/translate.js): lit when the page is in another
    // language there are models for; off when there is nothing to translate
    { icon: 'translate', label: a.tr && a.tr.on ? 'Show original' : 'Translate page',
      on: web && (!a.tr || a.tr.can !== false), lit: !!(web && a.tr && a.tr.lit),
      note: a.tr ? a.tr.note : '', go: () => api.send('menu', { a: 'translate' }) },
    { icon: a.desktop ? 'mobile' : 'desktop', label: a.desktop ? 'Mobile site' : 'Desktop site',
      on: web, go: () => api.send('menu', { a: 'desktop' }) },
    // what this site is told Myoni is (main/identity.js); with Auto the one
    // it comes to is marked
    { icon: 'eye', label: 'Seen as', on: web, value: a.desktop ? '' : a.sees, now: a.sees === 'auto' ? a.seesNow : '',
      choices: [['auto', 'Auto'], ['android', 'Android'], ['linux', 'Linux']],
      pick: (v) => api.send('do', { a: 'sees', value: v }) },
    { icon: 'find', label: 'Find in page', on: web, go: openFind },
    // this site's zoom (main/index.js stepZoom; every site's: Settings)
    { icon: 'zoom', label: 'Page zoom', on: web && !a.reader, zoom: a.zoom | 0, own: !!a.zoomOwn },
    // Sailfish's share sheet with the page's address and title
    { icon: 'share', label: 'Share', on: web, go: () => api.send('do', { a: 'sharepage' }) },
  ];
  // a web app (App Grid): its page only
  if (st.app)
    return [page];
  // with "Videos start: After a tap": this site's exception (main/privacy.js)
  if (a.autoplayHere !== null && a.autoplayHere !== undefined)
    page.push({ icon: 'play', label: 'Videos start here', sw: !!a.autoplayHere, stay: true,
                go: () => api.send('do', { a: 'autoplayHere', on: !a.autoplayHere }) });
  if (st.webApps)   // (parked: main/webapps.js)
    page.push({ icon: 'grid', label: 'Add to App Grid', on: web && !a.priv,
                go: () => api.send('menu', { a: 'webapp' }) });
  if (!a.priv)
    page.push({ icon: 'pin', label: a.pinned ? 'Unpin tab' : 'Pin tab', on: web || a.pinned,
                go: () => api.send('tab', { a: 'pin', id: a.id, on: !a.pinned }) });
  return [page, ...libraryGroups()];
}
function libraryGroups() {
  return [
    [
      { icon: 'books', label: 'Bookmarks', go: () => openPanel('bookmarks') },
      { icon: 'clock', label: 'History', go: () => openPanel('history') },
      { icon: 'down', label: 'Downloads', go: () => openPanel('downloads') },
      { icon: 'gear', label: 'Settings', go: () => openPanel('settings') },
    ],
  ];
}
// Reload (Stop while loading; off the toolbar since M4.9), Forward,
// Bookmark, Close tab
function menuFooter() {
  const a = st.active;
  const web = !!a.host;
  const reload = { icon: a.loading ? 'stop' : 'reload', label: a.loading ? 'Stop' : 'Reload',
                   go: () => nav(a.loading ? 'stop' : 'reload') };
  const fwd = { icon: 'forward', label: 'Forward', on: a.canFwd, go: () => nav('forward') };
  if (st.app)
    return [reload, fwd];
  return [
    reload,
    fwd,
    { icon: a.bookmarked ? 'starOn' : 'star', label: a.bookmarked ? 'Bookmarked' : 'Bookmark',
      on: web && !a.priv, go: () => api.send('do', { a: 'bookmark' }) },
    { icon: 'closetab', label: 'Close tab', go: () => api.send('tab', { a: 'close' }) },
  ];
}

// A row (labelled): the icon in a slot of a toolbar button's width (theme
// and drawn icons differ in size; the labels line up), the label, a note,
// a switch's light. A footer button: the icon alone.
// A row with a choice in it: the label, then the choices side by side.
function menuChoice(it) {
  const r = document.createElement('div');
  r.className = 'mrow' + (it.on === false ? ' dis' : '');
  r.setAttribute('role', 'radiogroup');
  r.setAttribute('aria-label', it.label);
  r.innerHTML = `<span class="mic">${svg(it.icon)}</span>`;
  const l = document.createElement('span');
  l.className = 'mlabel';
  l.textContent = it.label;
  r.append(l);
  for (const [v, text] of it.choices) {
    const b = document.createElement('button');
    b.className = 'mpick' + (v === it.value ? ' on' : '') + (v === it.now ? ' now' : '');
    b.dataset.value = v;
    b.textContent = text;
    b.disabled = it.on === false;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', v === it.value ? 'true' : 'false');
    b.addEventListener('click', () => {
      setMode('bar');
      if (v !== it.value)
        it.pick(v);
    });
    r.append(b);
  }
  return r;
}
// The page zoom's row: smaller, the zoom (a tap: back to the setting's),
// larger. The menu stays, the page changes behind it.
function menuZoom(it) {
  const r = document.createElement('div');
  r.className = 'mrow mzoom' + (it.on === false ? ' dis' : '');
  r.innerHTML = `<span class="mic">${svg(it.icon)}</span>`;
  const l = document.createElement('span');
  l.className = 'mlabel';
  l.textContent = it.label;
  r.append(l);
  for (const [step, text, label] of [[-1, '\u2212', 'Smaller'], [0, `${it.zoom}%`, 'As in Settings'], [1, '+', 'Larger']]) {
    const b = document.createElement('button');
    b.className = step ? 'mstep' : 'mper' + (it.own ? ' on' : '');
    b.textContent = text;
    b.setAttribute('aria-label', step ? label : `${text}, ${label}`);
    b.disabled = it.on === false || (step < 0 && it.zoom <= 50) || (step > 0 && it.zoom >= 300) || (!step && !it.own);
    b.addEventListener('click', () => api.send('do', { a: 'zoom', step }));
    r.append(b);
  }
  return r;
}
function menuButton(it, labelled) {
  if (it.zoom !== undefined)
    return menuZoom(it);
  if (it.choices)
    return menuChoice(it);
  const b = document.createElement('button');
  b.innerHTML = labelled ? `<span class="mic">${it.icon ? svg(it.icon) : ''}</span>` : svg(it.icon);
  const l = document.createElement('span');
  l.className = labelled ? 'mlabel' : 'vh';
  l.textContent = it.label;
  b.append(l);
  if (labelled && it.note) {
    const n = document.createElement('span');
    n.className = 'mnote';
    n.textContent = it.note;
    b.append(n);
  }
  if (labelled && it.sw !== undefined) {
    const g = document.createElement('span');
    g.className = 'gi ' + (it.sw ? 'on' : 'off');
    b.append(g);
    b.setAttribute('role', 'switch');
    b.setAttribute('aria-checked', it.sw ? 'true' : 'false');
  }
  if (!labelled)
    b.setAttribute('aria-label', it.label);
  b.disabled = it.on === false;
  if (it.lit && !b.disabled)
    b.classList.add('lit');   // something for it to do here (Translate page)
  // The item's own mode (find, a panel) replaces the menu; others close it
  // (a switch keeps it, to show it flipped).
  b.addEventListener('click', () => {
    if (!it.stay)
      setMode('bar');
    it.go();
  });
  return b;
}

// The Back button held: the menu lists the tab's pages (main/index.js
// tabHistory) instead, the newest at the top (the icon: a history), the shown one lit; last the tab
// a link opened this one from (going there closes this one, as Back does).
let tabPages = null;
function openTabHistory() {
  api.invoke('get', { what: 'tabhistory' }).then((h) => {
    if (!h || mode !== 'bar' || h.id !== st.active.id)
      return;
    tabPages = h;
    buildMenu();
    setMode('menu');
    const now = $('menulist').querySelector('.lit');
    if (now)
      now.scrollIntoView({ block: 'nearest' });
  }).catch(() => {});
}
function historyRows({ id, index, opener, entries }) {
  const go = (d) => () => api.send('nav', Object.assign({ a: 'goto', id }, d));
  const rows = entries.map((e, i) => ({
    lit: i === index,
    label: e.title || hostOf(e.url) || 'New tab', note: hostOf(e.url), go: go({ index: i, url: e.url }),
  })).reverse();
  if (opener)
    rows.push({ label: opener.title || hostOf(opener.url) || 'New tab', note: 'Closes this tab', go: go({ opener: true }) });
  if (rows[0])
    rows[0].icon = 'clock';
  return rows;
}

function buildMenu() {
  const list = $('menulist');
  const foot = $('menufoot');
  list.textContent = '';
  foot.textContent = '';
  for (const g of tabPages ? [historyRows(tabPages)] : menuGroups()) {
    const box = document.createElement('div');
    box.className = 'menugroup';
    for (const it of g)
      box.append(menuButton(it, true));
    list.append(box);
  }
  for (const it of tabPages ? [] : menuFooter())
    foot.append(menuButton(it, false));
}

// ------------------------------------------------------------- find in page

let findActive = false;

function openFind() {
  setMode('find');
  $('findtext').value = '';
  $('findcount').textContent = '';
  setTimeout(() => {
    $('findtext').focus();
    kf.show();  // one bridge for the whole bar: it follows the focused field
  }, 60);
}

function stopFind(keepField) {
  if (!keepField)
    $('findtext').blur();
  if (findActive) {
    findActive = false;
    api.send('do', { a: 'find', stop: true });
  }
}

function find(next, back) {
  const t = $('findtext').value;
  if (!t) {
    stopFind(true);   // the field emptied: keep it, and the keyboard
    $('findcount').textContent = '';
    return;
  }
  findActive = true;
  api.send('do', { a: 'find', text: t, next, back });
}

$('findtext').addEventListener('input', () => find(false, false));
$('findtext').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    find(true, false);
  } else if (e.key === 'Escape') {
    setMode('bar');
  }
});
$('findprev').addEventListener('click', () => find(true, true));
$('findnext').addEventListener('click', () => find(true, false));
$('findclose').addEventListener('click', () => setMode('bar'));
api.on('found', (r) => {
  if (mode === 'find')
    $('findcount').textContent = r.matches ? `${r.active}/${r.matches}` : '0/0';
});

// ------------------------------------------------------------- tab grid
// The Home screen's switcher (bar.css "tab grid"): covers in Silica's sizes,
// each drawn as Myoni's cover; press and hold for close mode.

function openGrid() {
  gridPriv = !!(st && st.active.priv);
  housekeeping = false;
  setMode('grid');
  refreshGrid();
}

const unitPx = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--u')) || 0.5;
const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch (e) { return ''; } };

// Pinned tabs (main/tabs.js): a row of small covers above the rest,
// coverSizeSmall wide and as high as wide, three to a row.
// Theme.coverSizeLarge and coverSizeSmall as Silica sizes them for the
// screen's width (the 540 px Jolla 1 has 234x374 and 148x237):
// (width - 3 paddingLarge) / 2 and (width - 4 paddingLarge) / 3 wide, 1.6
// times as high. Large while the tabs fit largeColumns x largeRows
// (SwitcherGrid: largeRows = the page's height less the status bar and 3
// paddingLarge, over the large height).
let gridCount = 0;
function gridLayout(n) {
  gridCount = n;
  const u = unitPx(), pL = 24 * u;
  const W = innerWidth, H = innerHeight;
  const lw = Math.floor((W - 3 * pL) / 2), sw = Math.floor((W - 4 * pL) / 3);
  const lh = Math.round(lw * 1.6), sh = Math.round(sw * 1.6);
  const largeRows = Math.max(1, Math.floor((H - 42 * u - 3 * pL) / lh));
  const large = n <= 2 * largeRows;
  const t = $('tiles');
  t.style.setProperty('--cols', large ? 2 : 3);
  t.style.setProperty('--cw', `${large ? lw : sw}px`);
  t.style.setProperty('--ch', `${large ? lh : sh}px`);
  const p = $('pins');
  p.style.setProperty('--cols', 3);
  p.style.setProperty('--cw', `${sw}px`);
  p.style.setProperty('--ch', `${sw}px`);
}
// the bar's view grows to the window after the grid opens
addEventListener('resize', () => { if (mode === 'grid') { gridLayout(gridCount); gridFades(); } });

function setHousekeeping(on) {
  if (housekeeping === !!on)
    return;
  housekeeping = !!on;
  render();
}
modeHooks.push((m) => { if (m !== 'grid') housekeeping = false; });

// Covers being closed: the tab manager may not have heard yet.
const closing = new Set();
let gridAsk = 0;

// stay: a cover was closed: the view stays where it is scrolled to.
function refreshGrid(stay) {
  $('gridpriv').innerHTML = svg(gridPriv ? 'privOn' : 'priv');
  const ask = ++gridAsk;
  api.invoke('tabs').then((list) => {
    if (ask !== gridAsk)
      return;   // (a later one is on its way)
    for (const id of closing)
      if (!list.some((t) => t.id === id))
        closing.delete(id);
    tabList = list;
    const box = $('tiles'), pins = $('pins');
    for (const e of box.querySelectorAll('.nocards'))
      e.remove();
    const all = list.filter((t) => t.priv === gridPriv && !closing.has(t.id));
    const pinned = all.filter((t) => t.pinned), shown = all.filter((t) => !t.pinned);
    const put = () => {
      gridLayout(shown.length);
      putTiles(pins, pinned);
      putTiles(box, shown);
      pins.hidden = !pinned.length;
    };
    if (stay)
      glide(put);
    else
      put();
    if (!all.length) {
      const p = document.createElement('div');
      p.className = 'nocards';
      p.style.gridColumn = '1 / -1';
      p.textContent = gridPriv ? 'No private tabs' : 'No tabs';
      box.append(p);
      housekeeping = false;
    }
    render();
    pulleyItems();
    const a = $('cardsin').querySelector('.tile.active');
    if (a && !stay)
      a.scrollIntoView({ block: 'nearest' });
    gridFades();
  }).catch(() => {});
}

// The covers of list in box, in its order. One already there stays the same
// element (redrawn if its tab changed), so that what moves it goes on.
function putTiles(box, list) {
  const have = new Map([...box.querySelectorAll('.tile')].map((e) => [+e.dataset.id, e]));
  for (const [id, e] of have)
    if (!list.some((t) => t.id === id) && !closing.has(id))
      e.remove();
  let at = box.firstElementChild;
  for (const t of list) {
    while (at && closing.has(+at.dataset.id))
      at = at.nextElementSibling;
    let e = have.get(t.id);
    if (!e) {
      e = tileFor(t);
    } else {
      e.classList.toggle('active', t.active);
      e.classList.remove('pressed', 'closing');
      if (['title', 'url', 'thumb', 'icon'].some((k) => e.tab[k] !== t[k]))
        drawTile(e, t);
    }
    if (e === at)
      at = at.nextElementSibling;
    else
      box.insertBefore(e, at);
  }
}

// The covers glide from where they are to where change() puts them (a cover
// closed: the ones after it move up; fewer tabs: larger covers).
const GLIDE_MS = 280;
function glide(change) {
  const from = new Map();
  if (!still.matches)
    for (const e of $('cardsin').querySelectorAll('.tile:not(.closing)'))
      from.set(e, e.getBoundingClientRect());
  change();
  for (const e of from.keys())
    for (const a of e.getAnimations())
      if (a.id === 'glide')
        a.cancel();
  const seen = (r) => r.bottom > 0 && r.top < innerHeight;
  const moves = [];
  for (const [e, a] of from) {
    const b = e.getBoundingClientRect();
    const x = a.left + a.width / 2 - b.left - b.width / 2, y = a.top + a.height / 2 - b.top - b.height / 2;
    const s = b.width ? a.width / b.width : 1;
    if (e.isConnected && (seen(a) || seen(b)) && (Math.hypot(x, y) > 0.5 || Math.abs(s - 1) > 0.005))
      moves.push([e, x, y, s]);
  }
  for (const [e, x, y, s] of moves)
    e.animate([{ translate: `${x}px ${y}px`, scale: String(s) }, { translate: '0px 0px', scale: '1' }],
              { id: 'glide', duration: GLIDE_MS, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
}

// The shown tab closed: the one that takes its place is marked at once.
function markActive() {
  for (const e of $('cardsin').querySelectorAll('.tile'))
    e.classList.toggle('active', +e.dataset.id === st.active.id);
  pulleyItems();
}

// A tab as Myoni's cover draws a page (ui/cover.js): the top of the page,
// fading out, over 62% of the height; the title from 58%, the site under
// it in the highlight colour; without a picture, the title from 12%.
function tileFor(t) {
  const tile = document.createElement('div');
  tile.className = 'tile' + (t.active ? ' active' : '') + (t.pinned ? ' pinned' : '');
  tile.dataset.id = t.id;
  const x = document.createElement('button');
  x.className = 'cx';
  x.setAttribute('aria-label', 'Close tab');
  x.innerHTML = svg('closeapp');
  tile.append(x);
  drawTile(tile, t);
  pressable(tile, () => setHousekeeping(true));
  pressable(x, null, 'down');
  tile.addEventListener('click', (e) => {
    if (tile.dataset.held) {
      delete tile.dataset.held;
      return;
    }
    if (e.target.closest('.cx')) {
      buzz('close_app');
      closeTile(tile);
      return;
    }
    if (housekeeping) {
      setHousekeeping(false);
      return;
    }
    api.send('tab', { a: 'activate', id: t.id });
    setMode('bar');
  });
  tile.addEventListener('contextmenu', (e) => e.preventDefault());
  return tile;
}
function drawTile(tile, t) {
  tile.tab = t;
  const card = document.createElement('div');
  card.className = 'card';
  if (t.thumb && t.thumb.startsWith('data:image/')) {
    const shot = document.createElement('div');
    shot.className = 'shot';
    shot.style.backgroundImage = `url("${t.thumb}")`;
    card.append(shot);
  } else {
    card.classList.add('noshot');
  }
  const text = document.createElement('div');
  text.className = 'ctext';
  const title = document.createElement('div');
  title.className = 'ctitle';
  title.textContent = t.title || hostOf(t.url) || 'New tab';
  text.append(title);
  if (hostOf(t.url)) {
    const site = document.createElement('div');
    site.className = 'csite';
    site.append(hostEnd(document.createElement('div'), hostOf(t.url)));
    text.append(site);
  }
  card.append(text);
  if (t.pinned) {
    const mark = document.createElement('div');
    mark.className = 'cpin';
    mark.innerHTML = svg('pin');
    card.append(mark);
  }
  const old = tile.querySelector('.card');
  if (old)
    old.replaceWith(card);
  else
    tile.prepend(card);
  tileIcon(text, t.icon);
}

// The site's icon (main/dial.js icons): before the site's name, on a pinned
// tab (which has no room for the name) before the title.
function tileIcon(text, icon) {
  const old = text.querySelector('.cicon');
  if (old)
    old.remove();
  if (!icon || !icon.startsWith('data:image/'))
    return;
  const img = document.createElement('img');
  img.className = 'cicon';
  img.alt = '';
  img.src = icon;
  if (text.closest('.pinned') || !text.querySelector('.csite'))
    text.prepend(img);
  else
    text.querySelector('.csite').prepend(img);
}
api.on('icons', () => {   // one came while the tab view shows
  if (mode === 'grid')
    api.invoke('get', { what: 'icons' }).then((l) => {
      for (const { id, icon } of l || []) {
        const text = document.querySelector(`.tile[data-id="${id | 0}"] .ctext`);
        if (text)
          tileIcon(text, icon);
      }
    }).catch(() => {});
});

// Pressed (after a moment, not while scrolling) and press and hold (Qt's
// 800 ms; HOLD_MS in panels.js): touch events, and a mouse on a PC.
function pressable(el, onHold, cls = 'pressed') {
  let tPress = 0, tHold = 0, x0 = 0, y0 = 0;
  const stop = () => {
    clearTimeout(tPress);
    clearTimeout(tHold);
    el.classList.remove(cls);
  };
  const down = (x, y) => {
    stop();
    delete el.dataset.held;
    x0 = x;
    y0 = y;
    tPress = setTimeout(() => el.classList.add(cls), 50);
    if (onHold) {
      tHold = setTimeout(() => {
        el.dataset.held = '1';
        stop();
        onHold();
      }, HOLD_MS);
    }
  };
  const move = (x, y) => {
    if (Math.hypot(x - x0, y - y0) > 10)
      stop();
  };
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length === 1 && !(el.classList.contains('tile') && e.target.closest('.cx')))
      down(e.touches[0].clientX, e.touches[0].clientY);
    else
      stop();
  }, { passive: true });
  el.addEventListener('touchmove', (e) => move(e.touches[0].clientX, e.touches[0].clientY), { passive: true });
  el.addEventListener('touchend', () => setTimeout(stop, 60));
  el.addEventListener('touchcancel', stop);
  el.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse') down(e.clientX, e.clientY); });
  el.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') move(e.clientX, e.clientY); });
  el.addEventListener('pointerup', (e) => { if (e.pointerType === 'mouse') setTimeout(stop, 60); });
}

// Closing: the cover fades and sinks a quarter of its height in 200 ms;
// the tab goes at 170 ms (SwitcherItem closeAnimation). Then the others
// glide into its place, and only then is the list asked for again.
// all: every one goes, so the others stay where they are.
function closeTile(tile, all) {
  const id = +tile.dataset.id;
  if (closing.has(id))
    return;
  closing.add(id);
  tile.classList.add('closing');
  setTimeout(() => api.send('tab', { a: 'close', id }), 170);
  if (!all)
    setTimeout(() => {
      if (!tile.isConnected)
        return;
      glide(() => {
        tile.remove();
        $('pins').hidden = !$('pins').querySelector('.tile');
        gridLayout($('tiles').querySelectorAll('.tile').length);
      });
      gridFades();
    }, 200);
  clearTimeout(closeTile.refresh);
  closeTile.refresh = setTimeout(() => { if (mode === 'grid') refreshGrid(true); }, 200 + GLIDE_MS + 40);
}
// Close all: the last first, one every 100 ms (Switcher closeAll). Pinned
// tabs stay (#pins).
function closeAllTiles() {
  const tiles = [...$('tiles').querySelectorAll('.tile')].reverse();
  tiles.forEach((tile, k) => setTimeout(() => closeTile(tile, true), k * 100));
  setTimeout(() => setHousekeeping(false), tiles.length * 100 + 300);
}

// The grid's edges fade where more covers are (bar.css .fadetop, .fadebottom).
function gridFades() {
  const c = $('cards');
  c.classList.toggle('fadetop', c.scrollTop > 2);
  c.classList.toggle('fadebottom', c.scrollTop + c.clientHeight < c.scrollHeight - 2);
}
$('cards').addEventListener('scroll', gridFades, { passive: true });

// The PullDownMenu (bar.css .pulley), pulled from the top: its items from
// the content up, those there is something for.
const PULLEY = [
  ['closedtabs', () => !gridPriv && !!st && st.closed > 0, () => openPanel('closed')],
  ['closeall', () => !!$('tiles').querySelector('.tile'), closeAllTiles],
];
let pulley = [];   // the ones shown: { el, go }
function pulleyItems() {
  if (pull.on)
    return;
  pulley = [];
  for (const [id, has, go] of PULLEY) {
    $(id).hidden = !has();
    if ($(id).hidden)
      continue;
    $(id).style.setProperty('--i', pulley.length);
    pulley.push({ el: $(id), go });
  }
  $('pulley').hidden = !pulley.length;
  $('pulley').style.setProperty('--n', pulley.length);
}
const pull = { id: null, y0: 0, on: false, hi: null, open: false };
const buzz = (event) => api.send('do', { a: 'buzz', event });
function pullTo(d) {
  const u = unitPx(), item = 70 * u, bottom = 24 * u, top = 80 * u, pS = 6 * u;
  const M = top + pulley.length * item + bottom;
  const shown = d <= M ? d : M + (d - M) * 0.3;
  const cin = $('cardsin'), bar = $('pbar');
  cin.style.transform = shown ? `translateY(${shown}px)` : '';
  // each lit from fully in view until pulled past it
  const i = Math.floor((shown - bottom) / item) - 1;
  const hi = pulley[i] || null, open = d >= M;
  // as Silica's: onto an item, and at the fully open point
  if (hi && hi !== pull.hi)
    buzz('pulldown_highlight');
  else if (open && !pull.open)
    buzz('pulldown_lock');
  pull.hi = hi;
  pull.open = open;
  for (const p of pulley)
    p.el.classList.toggle('hi', p === pull.hi);
  if (pull.hi) {
    bar.style.bottom = `${bottom + i * item}px`;
    bar.style.opacity = '0.3';
  } else {
    bar.style.bottom = `${-pS + Math.min(1, shown / (item + bottom)) * (pS + bottom)}px`;
    bar.style.opacity = String(0.3 * Math.max(1.5 - shown / item, shown <= 2 * item + bottom ? 0.5 : 0));
  }
}
function pullBack() {
  pull.hi = null;
  pull.open = false;
  const cin = $('cardsin'), bar = $('pbar');
  cin.classList.add('back');
  cin.style.transform = '';
  bar.style.bottom = '';
  bar.style.opacity = '';
  for (const p of pulley)
    p.el.classList.remove('hi');
  setTimeout(() => cin.classList.remove('back', 'pulling'), 220);
}
$('cards').addEventListener('touchstart', (e) => {
  pull.id = null;
  if ($('pulley').hidden || e.touches.length !== 1 || $('cards').scrollTop > 0)
    return;
  pull.id = e.touches[0].identifier;
  pull.y0 = e.touches[0].clientY;
  pull.on = false;
}, { passive: true });
$('cards').addEventListener('touchmove', (e) => {
  if (pull.id === null)
    return;
  const t = [...e.touches].find((x) => x.identifier === pull.id);
  if (!t)
    return;
  if (!pull.on) {
    const dy = t.clientY - pull.y0;
    if (dy < -8) {
      pull.id = null;
      return;
    }
    if (dy <= 8)
      return;
    pull.on = true;
    pull.y0 = t.clientY;
    $('cardsin').classList.remove('back');
    $('cardsin').classList.add('pulling');
  }
  e.preventDefault();
  pullTo(Math.max(0, t.clientY - pull.y0));
}, { passive: false });
const pullEnd = (e) => {
  if (pull.id === null)
    return;
  const was = pull.on, hi = e.type === 'touchend' && pull.hi;
  pull.id = null;
  pull.on = false;
  if (!was)
    return;
  if (hi) {
    // the item flashes (110 + 55 ms), then it's done and the menu closes
    $('pbar').style.opacity = '0.15';
    setTimeout(() => { $('pbar').style.opacity = '0.3'; }, 110);
    setTimeout(() => { pullBack(); hi.go(); }, 165);
  } else {
    pullBack();
  }
};
$('cards').addEventListener('touchend', pullEnd);
$('cards').addEventListener('touchcancel', pullEnd);
// a tap beside the covers ends close mode
$('cards').addEventListener('click', (e) => {
  if (housekeeping && !e.target.closest('.tile, .pulley'))
    setHousekeeping(false);
});

$('gridpriv').addEventListener('click', () => { gridPriv = !gridPriv; housekeeping = false; refreshGrid(); });
$('gridnew').addEventListener('click', () => {
  setMode('bar');
  api.send('tab', { a: gridPriv ? 'newPrivate' : 'new' });
});
$('griddone').addEventListener('click', () => {
  if (housekeeping)
    setHousekeeping(false);
  else
    setMode('bar');
});
// the back indicator and the grid dragged right (panels.js stackSwipe): to the page
function gridBack() {
  setMode('bar');
}
$('griddot').addEventListener('click', gridBack);

render();
