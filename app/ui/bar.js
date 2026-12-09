// bar.js -- the floating bar: back, address, reload/stop, tabs, menu.
//
// Modes: 'bar' (full bar, 64 CSS px view), 'collapsed' (a small pill while
// scrolling down, 34 px view), and three that cover the window: 'editor'
// (address editing with suggestions), 'menu' and 'grid' (tabs). The main
// process sizes the view from our 'size' messages and sends 'state' whenever
// the shown tab changes. Everything goes through window.myoni (preload/bar.js).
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
  inset: '<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M7.5 16.5h9"/>',
  power: '<path d="M12 4v7"/><path d="M7.5 6.8a7 7 0 1 0 9 0"/>',
};

function svg(name) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ''}</svg>`;
}

let st = null;          // the last state from the main process
let mode = 'bar';
let lastActive = null;  // id and address of the shown tab at the last render
let toastTimer = null;
let gridPriv = false;
let tabList = [];       // for suggestions: the open tabs

// ------------------------------------------------------------- modes

const FULL = new Set(['editor', 'menu', 'grid']);

function setMode(m) {
  const was = mode;
  mode = m;
  render();
  if (FULL.has(m))
    api.send('size', { full: true, h: 64 });
  else
    api.send('size', { full: false, h: m === 'collapsed' ? 34 : 64 });
  if (was === 'editor' && m !== 'editor')
    $('addr').blur();
}

// ------------------------------------------------------------- render

function render() {
  const b = document.body;
  const a = st && st.active;
  b.className = [
    mode === 'collapsed' ? 'collapsed' : '',
    FULL.has(mode) ? 'full' : '',
    mode === 'editor' ? 'editing' : '',
    mode === 'menu' ? 'menuopen' : '',
    mode === 'grid' ? 'gridopen' : '',
    mode === 'grid' && gridPriv ? 'gridpriv' : '',
    a && a.priv ? 'priv' : '',
    a && a.loading ? 'loading' : '',
    a && a.dock && !FULL.has(mode) ? 'docked' : '',
  ].filter(Boolean).join(' ');
  if (!a)
    return;
  if (a.dock)
    b.style.setProperty('--dock', a.theme || '#111');
  $('back').disabled = !a.canBack;
  $('reload').innerHTML = svg(a.loading ? 'stop' : 'reload');
  $('reload').setAttribute('aria-label', a.loading ? 'Stop' : 'Reload');
  $('count').textContent = String(a.priv ? st.privTabs : st.tabs);
  if (!toastTimer) {
    const host = a.crashed ? 'Page crashed: tap reload' : a.host;
    $('host').textContent = host || 'Search or enter address';
    $('site').classList.toggle('empty', !host);
    $('pillhost').textContent = a.host || '';
    const lock = !a.host ? '' : a.secure ? svg('lock') : svg('warn');
    $('lock').innerHTML = lock;
    $('lock').classList.toggle('warn', !!a.host && !a.secure);
    $('pilllock').innerHTML = lock;
  }
}

// ------------------------------------------------------------- the bar

function nav(a) {
  api.send('nav', { a });
}

$('back').innerHTML = svg('back');
$('tabsbtn').insertAdjacentHTML('afterbegin', svg('tabs'));
$('menubtn').innerHTML = svg('menu');
$('gridnew').innerHTML = svg('plus');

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
$('site').addEventListener('click', openEditor);
$('pill').addEventListener('click', () => setMode('bar'));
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

// The page's scrolling folds the bar into the pill and back.
api.on('scroll', (s) => {
  if (!st || st.active.dock || st.collapse === false || FULL.has(mode))
    return;
  if (s.end || s.top || s.dir === 'up') {
    if (mode === 'collapsed')
      setMode('bar');
  } else if (s.dir === 'down' && mode === 'bar') {
    setMode('collapsed');
  }
});

api.on('state', (s) => {
  st = s;
  const key = s.active.id + ' ' + s.active.url;
  if (key !== lastActive) {
    lastActive = key;
    if (mode === 'collapsed')
      setMode('bar');
  }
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
  if (mode === 'collapsed')
    setMode('bar');
  toastTimer = setTimeout(() => { toastTimer = null; render(); }, 1800);
});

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

function suggest() {
  const ul = $('suggest');
  const q = $('addr').value.trim();
  ul.textContent = '';
  if (!q)
    return;
  const items = [];
  if (looksLikeAddress(q))
    items.push({ kind: 'Go to', text: q, go: () => api.send('nav', { a: 'go', url: q }) });
  items.push({ kind: 'Search', text: q, go: () => api.send('nav', { a: 'go', url: q, search: true }) });
  const lq = q.toLowerCase();
  for (const t of tabList) {
    if (t.active || items.length >= 7)
      continue;
    if ((t.title || '').toLowerCase().includes(lq) || (t.url || '').toLowerCase().includes(lq))
      items.push({ kind: 'Switch to tab', text: t.title || t.url, go: () => api.send('tab', { a: 'activate', id: t.id }) });
  }
  // The field sits at the bottom: the best match goes nearest to it.
  for (const it of items.reverse()) {
    const li = document.createElement('li');
    const k = document.createElement('span');
    k.className = 'kind';
    k.textContent = it.kind;
    li.append(k, document.createTextNode(it.text));
    li.addEventListener('click', () => { it.go(); setMode('bar'); });
    ul.append(li);
  }
}

$('addr').addEventListener('input', suggest);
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

const INSET_NAMES = { a: 'inset', b: 'shrink', c: 'docked' };

function menuItems() {
  const a = st.active;
  return [
    { icon: 'forward', label: 'Forward', on: a.canFwd, go: () => nav('forward') },
    { icon: 'plus', label: 'New tab', go: () => api.send('tab', { a: 'new' }) },
    { icon: 'mask', label: 'Private tab', go: () => api.send('tab', { a: 'newPrivate' }) },
    { icon: 'close', label: 'Close tab', go: () => api.send('tab', { a: 'close' }) },
    { icon: 'copy', label: 'Copy link', on: !!a.host, go: () => api.send('menu', { a: 'copy' }) },
    { icon: a.desktop ? 'mobile' : 'desktop', label: a.desktop ? 'Mobile site' : 'Desktop site',
      on: !!a.host, go: () => api.send('menu', { a: 'desktop' }) },
    { icon: 'inset', label: `Bottom: ${INSET_NAMES[st.inset]}`,
      go: () => api.send('menu', { a: 'inset', v: { a: 'b', b: 'c', c: 'a' }[st.inset] }) },
    { icon: 'power', label: 'Quit', go: () => api.send('menu', { a: 'quit' }) },
  ];
}

function buildMenu() {
  const m = $('menu');
  m.textContent = '';
  for (const it of menuItems()) {
    const b = document.createElement('button');
    b.innerHTML = svg(it.icon);
    b.append(document.createTextNode(it.label));
    b.disabled = it.on === false;
    b.addEventListener('click', () => { setMode('bar'); it.go(); });
    m.append(b);
  }
}

// ------------------------------------------------------------- tab grid

function openGrid() {
  gridPriv = !!(st && st.active.priv);
  setMode('grid');
  refreshGrid();
}

function refreshGrid() {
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
