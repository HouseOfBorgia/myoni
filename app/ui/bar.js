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
// come from main/theme.js ('theme'), and where this view sits on the screen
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
  find: '<circle cx="10.5" cy="10.5" r="5.5"/><path d="M15 15l4.5 4.5"/>',
  books: '<path d="M7 4.5h10v15l-5-3.5-5 3.5z"/>',
  clock: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4.5l3 2"/>',
  down: '<path d="M12 4.5v11M7 11l5 5 5-5M5 19.5h14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.5M12 18v2.5M3.5 12H6M18 12h2.5M6 6l1.8 1.8M16.2 16.2L18 18M6 18l1.8-1.8M16.2 7.8L18 6"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  dn: '<path d="M6 9l6 6 6-6"/>',
  reader: '<path d="M5 6.5h14M5 10.5h14M5 14.5h14M5 18.5h8.5"/>',
  grid: '<rect x="5" y="5" width="5.5" height="5.5" rx="1.2"/><rect x="13.5" y="5" width="5.5" height="5.5" rx="1.2"/><rect x="5" y="13.5" width="5.5" height="5.5" rx="1.2"/><path d="M16.25 13.5v5.5M13.5 16.25h5.5"/>',
  globe: '<circle cx="12" cy="12" r="7.5"/><path d="M4.5 12h15M12 4.5c2.5 2.5 2.5 12.5 0 15M12 4.5c-2.5 2.5-2.5 12.5 0 15"/>',
};

// Myoni's icon names: the theme's icon for each (main/theme.js sends them).
const THEME_ICON = {
  back: 'icon-m-back', forward: 'icon-m-forward', reload: 'icon-m-refresh', stop: 'icon-m-reset',
  tabs: 'icon-m-tabs', menu: 'icon-m-menu', lock: 'icon-s-outline-secure', warn: 'icon-s-warning',
  plus: 'icon-m-add', newtab: 'icon-m-tab-new', close: 'icon-m-clear', closetab: 'icon-m-tab-close',
  cancel: 'icon-m-cancel', copy: 'icon-m-link', desktop: 'icon-m-computer', mobile: 'icon-m-phone',
  mask: 'icon-m-incognito-new', priv: 'icon-m-incognito', privOn: 'icon-m-incognito-selected',
  power: 'icon-m-dismiss', star: 'icon-m-favorite', starOn: 'icon-m-favorite-selected',
  find: 'icon-m-search-on-page', books: 'icon-m-favorite', clock: 'icon-m-history',
  down: 'icon-m-downloads', gear: 'icon-m-setting', up: 'icon-m-up', dn: 'icon-m-down',
  globe: 'icon-m-website', search: 'icon-m-search', delete: 'icon-m-delete', turn: 'icon-m-rotate-right',
};
const DRAWN_AS = { newtab: 'plus', closetab: 'close', cancel: 'close', priv: 'mask', privOn: 'mask',
                   delete: 'close', search: 'find', turn: 'reload' };
let themeIcons = {};

// An icon as HTML: the theme's (a mask in the text colour, bar.css .ic),
// else a drawn one. Small ones (icon-s-*) get the small size.
function svg(name) {
  const t = THEME_ICON[name];
  if (t && themeIcons[t])
    return `<span class="ic ic-${t}${t.startsWith('icon-s-') ? ' s' : ''}" aria-hidden="true"></span>`;
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS[DRAWN_AS[name]] || ''}</svg>`;
}

// ------------------------------------------------------------- theme

let lightScheme = false;
let turnOn = false;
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
  const f = t.fonts || {};
  for (const k of ['xs', 's', 'm', 'l', 'xl'])
    if (f[k] > 0)
      r.setProperty(`--fs-${k}`, `${f[k].toFixed(2)}px`);
  const c = t.colors || {};
  for (const [k, v] of [['--primary', c.primaryColor], ['--secondary', c.secondaryColor], ['--hl', c.highlightColor],
                        ['--hl2', c.secondaryHighlightColor], ['--hlbg', c.highlightBackgroundColor],
                        ['--dimmer', c.highlightDimmerColor]])
    if (typeof v === 'string' && v)
      r.setProperty(k, v);
  if (t.wallpaper)
    r.setProperty('--wall', `url("${t.wallpaper}")`);
  else
    r.removeProperty('--wall');
  r.setProperty('--tex', t.texture ? `url("${t.texture}") repeat` : 'none');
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
  r.setProperty('--scr-w', `${p.w | 0}px`);
  r.setProperty('--scr-h', `${p.h | 0}px`);
});

let st = null;          // the last state from the main process
let mode = 'bar';
let toastTimer = null;
let gridPriv = false;
let tabList = [];       // for suggestions: the open tabs

// ------------------------------------------------------------- modes

const FULL = new Set(['editor', 'menu', 'grid', 'panel', 'prompt']);
const modeHooks = [];  // panels.js: called with (newMode, oldMode)

function setMode(m) {
  const was = mode;
  mode = m;
  render();
  api.send('size', { full: FULL.has(m), focus: m === 'find' });
  if (was === 'editor' && m !== 'editor')
    $('addr').blur();
  if (was === 'find' && m !== 'find')
    stopFind();
  for (const h of modeHooks)
    h(m, was);
}

// ------------------------------------------------------------- render

function render() {
  const b = document.body;
  const a = st && st.active;
  b.className = [
    lightScheme ? 'light' : '',
    st && st.fullscreen ? 'fs' : '',
    turnOn ? 'turnon' : '',
    FULL.has(mode) ? 'full' : '',
    mode === 'editor' ? 'editing' : '',
    mode === 'menu' ? 'menuopen' : '',
    mode === 'grid' ? 'gridopen' : '',
    mode === 'grid' && gridPriv ? 'gridpriv' : '',
    mode === 'panel' ? 'panelopen' : '',
    mode === 'prompt' ? 'promptopen' : '',
    mode === 'find' ? 'finding' : '',
    a && a.priv ? 'priv' : '',
    a && a.loading ? 'loading' : '',
    st && st.app ? 'app' : '',
  ].filter(Boolean).join(' ');
  if (!a)
    return;
  $('back').disabled = !a.canBack;
  $('reload').innerHTML = svg(a.loading ? 'stop' : 'reload');
  $('reload').setAttribute('aria-label', a.loading ? 'Stop' : 'Reload');
  $('count').textContent = String(a.priv ? st.privTabs : st.tabs);
  if (!toastTimer) {
    const host = a.crashed ? 'Page crashed: tap reload' : a.host;
    $('host').textContent = host || 'Search or enter address';
    $('site').classList.toggle('empty', !host);
    const lock = !a.host ? '' : a.secure ? svg('lock') : svg('warn');
    $('lock').innerHTML = lock;
    $('lock').classList.toggle('warn', !!a.host && !a.secure);
  }
}

// ------------------------------------------------------------- the bar

function nav(a) {
  api.send('nav', { a });
}

// The icons that don't change with the state (again when the theme comes).
function staticIcons() {
  $('back').innerHTML = svg('back');
  $('tabsbtn').innerHTML = svg('tabs') + '<span id="count"></span>';
  $('menubtn').innerHTML = svg('menu');
  $('gridnew').innerHTML = svg('newtab');
  $('griddone').innerHTML = svg('back');
  $('cancel').innerHTML = svg('cancel');
  $('findprev').innerHTML = svg('up');
  $('findnext').innerHTML = svg('dn');
  $('findclose').innerHTML = svg('cancel');
  $('paneldone').innerHTML = svg('back');
  $('turnbtn').innerHTML = svg('turn');
}
staticIcons();

$('back').addEventListener('click', () => nav('back'));
$('reload').addEventListener('click', () => nav(st && st.active.loading ? 'stop' : 'reload'));
$('tabsbtn').addEventListener('click', openGrid);
$('menubtn').addEventListener('click', () => {
  if (mode === 'menu') {
    setMode('bar');
  } else {
    buildMenu();
    setMode('menu');
  }
});
$('site').addEventListener('click', () => { if (!(st && st.app)) openEditor(); });
$('backdrop').addEventListener('click', () => setMode('bar'));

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
    setMode('bar');
  render();
  if (mode === 'menu')
    buildMenu();
});

api.on('toast', (text) => {
  clearTimeout(toastTimer);
  $('host').textContent = String(text);
  $('site').classList.remove('empty');
  $('lock').innerHTML = '';
  toastTimer = setTimeout(() => { toastTimer = null; render(); }, 1800);
});

// Fullscreen: the view is the turn button, shown for a while after each touch.
api.on('turn', (t) => {
  turnOn = !!(t && t.shown);
  render();
});
$('turnbtn').addEventListener('click', () => api.send('do', { a: 'turn' }));

api.on('open', (what) => {
  if (what === 'editor')
    openEditor();
  else if (what === 'grid')
    openGrid();
});

// ------------------------------------------------------------- address editor

const kf = myoniKbdField((o) => api.send('kbd', o));
api.on('kbd-apply', (t, isPre, rs, rl) => kf.apply(String(t), !!isPre, rs | 0, rl | 0));
api.on('kbd-closed', () => kf.closed());

function openEditor() {
  const a = st && st.active;
  const addr = $('addr');
  addr.value = a && a.url && a.url !== 'about:blank' ? a.url : '';
  stored = [];
  setMode('editor');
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
  if (!q)
    return;
  const items = [];
  if (looksLikeAddress(q))
    items.push({ kind: 'Go to', icon: 'globe', text: q, go: () => api.send('nav', { a: 'go', url: q }) });
  for (const r of stored.slice(0, 5))
    items.push({ kind: r.bookmark ? 'Bookmark' : 'History', icon: r.bookmark ? 'books' : 'clock', text: r.title || r.url, sub: r.url,
                 go: () => api.send('do', { a: 'open', url: r.url }) });
  items.push({ kind: 'Search', icon: 'search', text: q, go: () => api.send('nav', { a: 'go', url: q, search: true }) });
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
      u.textContent = it.sub.replace(/^https?:\/\/(www\.)?/, '');
      txt.append(u);
    }
    li.append(txt);
    li.addEventListener('click', () => { it.go(); setMode('bar'); });
    ul.append(li);
  }
}

$('addr').addEventListener('input', () => { suggest(); fetchSuggest(); });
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
// which is nearest the thumb), over a row of icon buttons.
function menuGroups() {
  const a = st.active;
  const web = !!a.host;
  const page = [
    { icon: 'reader', label: a.reader ? 'Close reader view' : 'Reader view', on: web || a.reader,
      go: () => api.send('menu', { a: 'reader' }) },
    { icon: a.desktop ? 'mobile' : 'desktop', label: a.desktop ? 'Mobile site' : 'Desktop site',
      on: web, go: () => api.send('menu', { a: 'desktop' }) },
    { icon: 'find', label: 'Find in page', on: web, go: openFind },
    { icon: 'copy', label: 'Copy link', on: web, go: () => api.send('menu', { a: 'copy' }) },
  ];
  // a web app (App Grid): its page, and Quit
  if (st.app)
    return [page, [{ icon: 'power', label: 'Quit', go: () => api.send('menu', { a: 'quit' }) }]];
  page.push({ icon: 'grid', label: 'Add to App Grid', on: web && !a.priv,
              go: () => api.send('menu', { a: 'webapp' }) });
  return [
    page,
    [
      { icon: 'mask', label: 'Private tab', go: () => api.send('tab', { a: 'newPrivate' }) },
    ],
    [
      { icon: 'books', label: 'Bookmarks', go: () => openPanel('bookmarks') },
      { icon: 'clock', label: 'History', go: () => openPanel('history') },
      { icon: 'down', label: 'Downloads', go: () => openPanel('downloads') },
      { icon: 'gear', label: 'Settings', go: () => openPanel('settings') },
      { icon: 'power', label: 'Quit', go: () => api.send('menu', { a: 'quit' }) },
    ],
  ];
}
function menuFooter() {
  const a = st.active;
  const web = !!a.host;
  if (st.app)
    return [{ icon: 'forward', label: 'Forward', on: a.canFwd, go: () => nav('forward') }];
  return [
    { icon: 'newtab', label: 'New tab', go: () => api.send('tab', { a: 'new' }) },
    { icon: 'closetab', label: 'Close tab', go: () => api.send('tab', { a: 'close' }) },
    { icon: 'forward', label: 'Forward', on: a.canFwd, go: () => nav('forward') },
    { icon: a.bookmarked ? 'starOn' : 'star', label: a.bookmarked ? 'Bookmarked' : 'Bookmark',
      on: web && !a.priv, go: () => api.send('do', { a: 'bookmark' }) },
  ];
}

function menuButton(it, labelled) {
  const b = document.createElement('button');
  b.innerHTML = svg(it.icon);
  const l = document.createElement('span');
  if (!labelled)
    l.className = 'vh';
  l.textContent = it.label;
  b.append(l);
  if (!labelled)
    b.setAttribute('aria-label', it.label);
  b.disabled = it.on === false;
  // The item's own mode (find, a panel) replaces the menu; others close it.
  b.addEventListener('click', () => { setMode('bar'); it.go(); });
  return b;
}

function buildMenu() {
  const list = $('menulist');
  const foot = $('menufoot');
  list.textContent = '';
  foot.textContent = '';
  for (const g of menuGroups()) {
    const box = document.createElement('div');
    box.className = 'menugroup';
    for (const it of g)
      box.append(menuButton(it, true));
    list.append(box);
  }
  for (const it of menuFooter())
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

function openGrid() {
  gridPriv = !!(st && st.active.priv);
  setMode('grid');
  refreshGrid();
}

function refreshGrid() {
  $('gridpriv').innerHTML = svg(gridPriv ? 'privOn' : 'priv');
  api.invoke('tabs').then((list) => {
    tabList = list;
    const box = $('cards');
    box.textContent = '';
    const shown = list.filter((t) => t.priv === gridPriv);
    if (!shown.length) {
      const p = document.createElement('div');
      p.className = 'nocards';
      p.textContent = gridPriv ? 'No private tabs' : 'No tabs';
      box.append(p);
    }
    for (const t of shown) {
      const c = document.createElement('div');
      c.className = 'card' + (t.active ? ' active' : '');
      const shot = document.createElement('div');
      shot.className = 'shot';
      if (t.thumb && t.thumb.startsWith('data:image/'))
        shot.style.backgroundImage = `url("${t.thumb}")`;
      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = t.title || t.url || 'New tab';
      const x = document.createElement('button');
      x.className = 'x';
      x.setAttribute('aria-label', 'Close tab');
      x.innerHTML = svg('close');
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        api.send('tab', { a: 'close', id: t.id });
        setTimeout(refreshGrid, 150);
      });
      c.append(shot, title, x);
      c.addEventListener('click', () => {
        api.send('tab', { a: 'activate', id: t.id });
        setMode('bar');
      });
      box.append(c);
    }
    render();
  }).catch(() => {});
}

$('gridpriv').addEventListener('click', () => { gridPriv = !gridPriv; refreshGrid(); });
$('gridnew').addEventListener('click', () => {
  setMode('bar');
  api.send('tab', { a: gridPriv ? 'newPrivate' : 'new' });
});
$('griddone').addEventListener('click', () => setMode('bar'));

render();
