// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// panels.js -- the bar's full-window panels: bookmarks, history, downloads,
// settings (with site permissions), the file picker for uploads, a page's
// dropdown list, and the
// prompt when a site asks for a permission. Uses bar.js's globals (api, $, svg, setMode, mode, modeHooks).
'use strict';

let panelKind = '';
const extraPanels = {};   // panels of other files (passwords.js): kind -> { title(), fill(body), back() }
const prompts = [];   // questions from sites, shown one at a time

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls)
    e.className = cls;
  if (text !== undefined)
    e.textContent = text;
  return e;
}

function shortUrl(u) {
  return String(u || '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
}

function when(ms) {
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return sameDay ? hm : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${hm}`;
}

function size(n) {
  if (!(n > 0))
    return '';
  if (n < 1024 * 1024)
    return `${Math.max(1, Math.round(n / 1024))} kB`;
  if (n < 1024 * 1024 * 1024)
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// ------------------------------------------------------------- Silica pieces
// Silica's components, drawn by bar.css: ListItem with its ContextMenu (press
// and hold), TextSwitch, ComboBox, RemorseItem / RemorsePopup. No buttons:
// Silica has list items, menus and dialog headers for that.

const HOLD_MS = 800;        // Qt's press and hold
const REMORSE_MS = 4000;    // RemorsePopup's default
let openMenu = null;        // { row, menu }: one menu at a time, as in Silica
let remorses = [];          // pending actions: done at once when the page closes

function closeMenu() {
  if (!openMenu)
    return;
  openMenu.menu.remove();
  openMenu.row.classList.remove('menuopen');
  openMenu = null;
}

// A ContextMenu under `anchor`: items [{ text, go, current }]. Tapping the
// same one again closes it. `after`: where it goes, if not right after the
// anchor (the speed dial: after the anchor's row of tiles).
function showMenu(anchor, items, after = anchor) {
  const again = openMenu && openMenu.row === anchor;
  closeMenu();
  if (again || !items || !items.length)
    return;
  const m = el('div', 'cmenu');
  for (const it of items) {
    const b = el('button', it.current ? 'cur' : '', it.text);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu();
      it.go();
    });
    m.append(b);
  }
  anchor.classList.add('menuopen');
  after.after(m);
  openMenu = { row: anchor, menu: m };
  // (it grows open: bar.css; into sight once it has its height)
  m.addEventListener('transitionend', (e) => { if (e.target === m) m.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  if (still.matches)
    requestAnimationFrame(() => m.scrollIntoView({ block: 'nearest' }));
}

// Press and hold on `node` calls fn; the tap that ends it does nothing else.
function onHold(node, fn) {
  let timer = null, x = 0, y = 0, held = false;
  const stop = () => clearTimeout(timer);
  node.addEventListener('pointerdown', (e) => {
    held = false;
    x = e.clientX;
    y = e.clientY;
    stop();
    timer = setTimeout(() => { held = true; fn(); }, HOLD_MS);
  });
  node.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 12) stop(); });
  node.addEventListener('pointerup', stop);
  node.addEventListener('pointercancel', stop);
  node.addEventListener('click', (e) => {
    if (held) {
      held = false;
      e.stopPropagation();
    }
  }, true);
  node.addEventListener('contextmenu', (e) => e.preventDefault());
}

// ListItem: title, a dim second line; a tap calls onTap; press and hold opens
// the menu (items, or a function giving them). A row with a menu and no tap
// action opens the menu on a tap too.
function row({ title, sub, onTap, menu, host, url, hostSub }) {
  const r = el('div', 'row');
  const txt = el('div', 'rowtext');
  txt.append(host ? hostEnd(el('div', 'rowtitle'), title || '') : el('div', 'rowtitle', title || ''));
  if (sub)
    txt.append(url ? urlLine(el('div', 'rowsub'), url) : hostSub ? hostEnd(el('div', 'rowsub'), sub) : el('div', 'rowsub', sub));
  r.append(txt);
  const items = typeof menu === 'function' ? menu : (menu && menu.length ? () => menu : null);
  if (onTap || items) {
    txt.classList.add('tappable');
    txt.addEventListener('click', () => {
      if (onTap) {
        closeMenu();
        onTap();
      } else {
        showMenu(r, items());
      }
    });
  }
  if (items)
    onHold(r, () => showMenu(r, items()));
  return r;
}

function section(text) {
  return el('div', 'section', text);
}

// Silica's undo banner: "Tap to undo" over what is about to happen, a bar
// filling for 4 s; then go(). undone() after a tap.
function remorse(text, undone, go) {
  const b = el('div', 'remorse');
  const bar = el('div', 'rprog');
  bar.style.animationDuration = `${REMORSE_MS}ms`;
  const labels = el('div', 'rlabels');
  labels.append(el('div', 'rtap', 'Tap to undo'), el('div', 'rtext', text));
  b.append(bar, labels);
  const entry = { now: () => { clearTimeout(timer); entry.done = true; go(); } };
  const timer = setTimeout(() => { remorses = remorses.filter((x) => x !== entry); entry.now(); }, REMORSE_MS);
  remorses.push(entry);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    if (entry.done)
      return;
    clearTimeout(timer);
    remorses = remorses.filter((x) => x !== entry);
    undone();
  });
  return b;
}

// RemorseItem: the row turns into the banner.
function remorseItem(r, text, go) {
  closeMenu();
  r.classList.add('removing');
  const b = remorse(text, () => { b.remove(); r.classList.remove('removing'); }, go);
  r.append(b);
}

// RemorsePopup: the banner at the top of the page.
function remorsePopup(text, go) {
  closeMenu();
  const top = $('remorsetop');
  for (const x of remorses.splice(0))
    x.now();   // one at a time: an earlier one is done now
  top.textContent = '';
  top.append(remorse(text, () => { top.textContent = ''; }, () => { top.textContent = ''; go(); }));
}

// TextSwitch: the glass light on the left, the title, a dim description.
function textSwitch(title, sub, on, flip) {
  const r = el('div', 'tswitch');
  r.setAttribute('role', 'switch');
  r.setAttribute('aria-checked', on ? 'true' : 'false');
  r.setAttribute('aria-label', title);
  const ind = el('div', 'tsind');
  const light = el('span', 'gi ' + (on ? 'on' : 'off'));
  ind.append(light);
  const txt = el('div', 'tstext');
  txt.append(el('div', 'tstitle', title));
  if (sub)
    txt.append(el('div', 'tssub', sub));
  r.append(ind, txt);
  r.addEventListener('click', () => {
    closeMenu();
    on = !on;
    light.className = 'gi ' + (on ? 'on' : 'off');
    r.setAttribute('aria-checked', on ? 'true' : 'false');
    flip(on);
  });
  return r;
}

// ComboBox: "Label value" (the value in the highlight colour), a dim
// description; a tap opens the choices under it.
function comboBox(label, options, current, choose, sub) {
  const r = el('div', 'combo');
  const line = el('div', 'cline');
  const cur = options.find((o) => o.value === current);
  line.append(el('span', 'cl', label), document.createTextNode(' '), el('span', 'cv', cur ? cur.text : ''));
  r.append(line);
  if (sub)
    r.append(el('div', 'cd', sub));
  r.addEventListener('click', () => showMenu(r, options.map((o) => ({
    text: o.text, current: o.value === current, go: () => choose(o.value) }))));
  return r;
}

function openPanel(kind) {
  closeMenu();
  for (const x of remorses.splice(0))
    x.now();
  $('remorsetop').textContent = '';
  panelKind = kind;
  $('paneltitle').textContent = { bookmarks: 'Bookmarks', history: 'History', downloads: 'Downloads',
                                   settings: 'Settings',
                                   files: pick && pick.multiple ? 'Choose files' : 'Choose a file',
                                   choose: (choice && choice.title) || 'Choose' }[kind] || (extraPanels[kind] ? extraPanels[kind].title() : '');
  $('panelbody').textContent = '';
  $('panelbody').classList.toggle('settings', kind === 'settings');
  setMode('panel');
  fillPanel();
}

function openUrl(url) {
  api.send('do', { a: 'open', url });
  setMode('bar');
}

function fillPanel() {
  const body = $('panelbody');
  const kind = panelKind;
  if (extraPanels[kind]) {
    extraPanels[kind].fill(body);
  } else if (kind === 'files') {
    fillFiles(body);
  } else if (kind === 'choose') {
    fillChoice(body);
  } else if (kind === 'bookmarks') {
    api.invoke('get', { what: 'bookmarks' }).then((list) => {
      if (panelKind !== kind) return;
      body.textContent = '';
      if (!list.length)
        body.append(el('div', 'empty', 'No bookmarks yet. Menu > Bookmark adds the page you are on.'));
      for (const b of list) {
        const r = row({ title: b.title || shortUrl(b.url), sub: shortUrl(b.url), url: b.url, onTap: () => openUrl(b.url),
          menu: () => [{ text: 'Delete', go: () => remorseItem(r, 'Deleting', () => {
            api.send('do', { a: 'unbookmark', url: b.url });
            setTimeout(fillPanel, 100);
          }) }] });
        body.append(r);
      }
    });
  } else if (kind === 'history') {
    api.invoke('get', { what: 'history' }).then((list) => {
      if (panelKind !== kind) return;
      body.textContent = '';
      if (!list.length)
        body.append(el('div', 'empty', 'No history.'));
      let day = '';
      for (const h of list) {
        const d = new Date(h.last).toDateString();
        if (d !== day) {
          day = d;
          body.append(section(d === new Date().toDateString() ? 'Today'
            : new Date(h.last).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })));
        }
        const r = row({ title: h.title || shortUrl(h.url), sub: shortUrl(h.url), url: h.url, onTap: () => openUrl(h.url),
          menu: () => [{ text: 'Delete', go: () => remorseItem(r, 'Deleting', () => {
            api.send('do', { a: 'forget', url: h.url });
            setTimeout(fillPanel, 100);
          }) }] });
        body.append(r);
      }
    });
  } else if (kind === 'downloads') {
    api.invoke('get', { what: 'downloads' }).then((list) => {
      if (panelKind !== kind) return;
      if (openMenu && body.contains(openMenu.row))
        return;   // not while its menu is open (progress comes often); the next update
      body.textContent = '';
      if (!list.length)
        body.append(el('div', 'empty', 'No downloads. Files are saved in Downloads and listed in Settings > Transfers too.'));
      for (const d of list) {
        const pct = d.total > 0 ? ` (${Math.floor(100 * d.received / d.total)}%)` : '';
        const state = d.state === 'progressing' ? `Downloading ${size(d.received)}${d.total ? ' of ' + size(d.total) : ''}${pct}`
          : d.state === 'completed' ? (d.exists ? size(d.total || d.received) : 'Deleted')
          : d.state === 'interrupted' ? `Stopped at ${size(d.received) || '0 kB'}${pct}`
          : d.state === 'cancelled' ? 'Cancelled' : d.state;
        const menu = [];
        if (d.state === 'progressing')
          menu.push({ text: 'Cancel', go: () => api.send('do', { a: 'dl', op: 'cancel', id: d.id }) });
        if (d.canResume)
          menu.push({ text: 'Resume', go: () => api.send('do', { a: 'dl', op: 'resume', id: d.id }) });
        if (d.state !== 'progressing')
          menu.push({ text: 'Remove from the list', go: () => api.send('do', { a: 'dl', op: 'remove', id: d.id }) });
        body.append(row({ title: d.name, sub: state, menu }));
      }
    });
  } else if (kind === 'settings') {
    Promise.all([api.invoke('get', { what: 'settings' }), api.invoke('get', { what: 'perms' })]).then(([s, perms]) => {
      if (panelKind !== kind) return;
      body.textContent = '';
      const set = (key, value) => { api.send('do', { a: 'set', key, value }); setTimeout(fillPanel, 100); };
      const sw = (title, sub, key) => body.append(textSwitch(title, sub, s[key], (v) => set(key, v)));
      const pickOne = (label, key, options, sub) => body.append(comboBox(label, options, s[key], (v) => set(key, v), sub));

      const engines = s.engines.map((x) => ({ value: x.url, text: x.name }));
      if (!engines.some((x) => x.value === s.search))
        engines.unshift({ value: s.search, text: s.searchName || 'Custom' });
      pickOne('Search with', 'search', engines);

      body.append(section('Privacy'));
      // Ghostery's blocker (also the menu's switch) and its lists
      sw('Ad blocker', s.adblockReady ? 'Blocks ads and trackers; also in the menu' : 'The filter lists are missing from this build', 'adblock');
      const nOn = s.lists.filter((l) => l.on).length;
      const lists = row({ title: 'Filter lists', sub: `${nOn} of ${s.lists.length} on`, onTap: () => openPanel('lists') });
      if (!s.adblock || !s.adblockReady)
        lists.classList.add('dis');
      body.append(lists);
      const checks = textSwitch('Let bot checks through', 'Fewer "are you a robot" pages. The services that ask look closely at your browser', s.botChecks, (v) => set('botChecks', v));
      if (!s.adblock || !s.adblockReady)
        checks.classList.add('dis');
      body.append(checks);
      sw('Reject cookie pop-ups', 'Answers them for you on sites whose pop-up it knows', 'cookiePopups');
      sw('Allow third-party cookies', 'Lets sites follow you through other sites\' frames and ads', 'thirdPartyCookies');
      sw('HTTPS first', 'Tries the encrypted address first; plain http only if a site has nothing else', 'httpsUpgrade');
      pickOne('Encrypted DNS', 'dns', [
        { value: 'off', text: 'Off (the network\'s DNS)' },
        { value: 'quad9', text: 'Quad9' },
        { value: 'mullvad', text: 'Mullvad' },
        { value: 'cloudflare', text: 'Cloudflare' },
      ], 'Hides the names of the sites you open from the network. Turn it off for Wi-Fi with a sign-in page');
      // what sites are told (main/identity.js), the noise (preload/page.js)
      pickOne('Present as', 'identity', [
        { value: 'auto', text: 'Automatic' },
        { value: 'android', text: 'Chromium on Android' },
        { value: 'linux', text: 'Chromium on Linux' },
      ], 'Automatic is Android, which gets phone layouts and stands out less, and Linux for sites that turn it away. One site\'s own choice is in the page menu, Seen as');
      sw('Fingerprint noise', 'Makes it harder for sites to recognise this phone, though a determined one can get around it. Now and then a site\'s checks fail', 'fpNoise');

      passwordSettings(body);   // (passwords.js)

      body.append(section('Appearance'));
      pickOne('Page colours', 'pageColors', [
        { value: 'ambience', text: `As the ambience (${s.ambienceLight ? 'light' : 'dark'})` },
        { value: 'dark', text: 'Dark' },
        { value: 'light', text: 'Light' },
      ], 'For sites that have both a light and a dark look');
      pickOne('Page zoom', 'zoom', [75, 80, 90, 100, 110, 125, 150, 175, 200].map((z) => ({ value: z, text: `${z}%` })),
        'For all sites. One site\'s own zoom is in the page menu');
      sw('Darken all pages', 'Also pages with no dark look of their own; after a restart', 'darkenAll');
      sw('Black/white OLED fix', 'Black slightly lifted, so white text stays clear while scrolling', 'oledFix');
      sw('Floating toolbar', 'Over the page, folding away as you scroll down', 'floatBar');
      pickOne('Tabs button', 'tabsSide', [
        { value: 'left', text: 'On the left' },
        { value: 'right', text: 'On the right' },
      ]);

      body.append(section('Browsing'));
      sw('Swipe for back and forward', 'Drag from the middle of the page', 'swipeNav');
      sw('Word prediction', 'The keyboard suggests words; never in password, email or number fields', 'kbdPredict');
      pickOne('Videos start', 'autoplay', [
        { value: 'auto', text: 'As the page wants' },
        { value: 'tap', text: 'After a tap' },
      ], 'After a tap, the page menu has "Videos start here" for sites that may start them. For pages opened from now on');
      sw('Video turn button', 'Turns a fullscreen video sideways while the phone stays upright', 'turnButton');
      sw('Connect early', 'Starts connecting as your finger touches a suggestion or a speed dial tile', 'earlyConnect');
      pickOne('Sleep background tabs', 'sleepTabs', [
        { value: 'off', text: 'Never' },
        { value: 'low', text: 'When memory runs low' },
        { value: '5', text: 'After 5 minutes' },
        { value: '30', text: 'After 30 minutes' },
        { value: '120', text: 'After 2 hours' },
      ], 'Frees memory; a sleeping tab opens again where you were. Not pinned tabs, tabs playing something or pages you typed in');

      // translation on the phone (main/translate.js)
      body.append(section('Translation'));
      body.append(comboBox('Translate into', [{ value: '', text: `Automatic (${s.translateAuto})` }]
        .concat(s.languages.map((x) => ({ value: x.code, text: x.name }))), s.translateTo, (v) => set('translateTo', v),
      'Pages are translated on the phone, with Firefox\'s language models; nothing you read is sent anywhere'));
      const u = s.trUsage;
      const modelsRow = row({ title: 'Downloaded language models',
        sub: u.pairs ? `${u.pairs} (${size(u.bytes)}); a model is downloaded again when needed` : 'None yet: each is downloaded the first time it is needed (about 20 MB)',
        menu: u.pairs ? [{ text: 'Delete', go: () => remorseItem(modelsRow, 'Deleting', () => {
          api.send('do', { a: 'trClear' });
          setTimeout(fillPanel, 300);
        }) }] : null });
      body.append(modelsRow);

      body.append(section('Site permissions'));
      sw('Sites may ask to send notifications', 'Off: refused without a question. Sites you have allowed can still send them', 'askNotifications');
      if (!perms.length)
        body.append(el('div', 'empty small', 'Sites ask before using your camera, microphone, location or notifications. Your answers show up here.'));
      const PN = { camera: 'Camera', microphone: 'Microphone', location: 'Location', notifications: 'Notifications', autoplay: 'Videos start on their own' };
      for (const p of perms) {
        const r = row({ title: p.host, host: true, sub: `${PN[p.perm] || p.perm}: ${p.allow ? 'allowed' : 'blocked'}`,
          menu: () => [{ text: 'Forget (ask again)', go: () => remorseItem(r, 'Forgetting', () => {
            api.send('do', { a: 'permReset', origin: p.origin, perm: p.perm });
            setTimeout(fillPanel, 100);
          }) }] });
        body.append(r);
      }

      body.append(section('Data'));
      body.append(row({ title: 'Clear history', sub: 'Addresses you have visited and the list of downloads; the files stay',
        onTap: () => remorsePopup('Clearing history', () => api.send('do', { a: 'clear', what: 'history' })) }));
      body.append(row({ title: 'Clear cookies and site data', sub: 'Signs you out of sites',
        onTap: () => remorsePopup('Clearing cookies and site data', () => api.send('do', { a: 'clear', what: 'data' })) }));

      body.append(section('About'));
      body.append(row({ title: `Myoni ${s.about.version}`, sub: `Chromium ${s.about.chrome}, Electron ${s.about.electron}` }));
      body.append(row({ title: 'Source code and licences', sub: shortUrl(s.about.repo),
        onTap: () => { api.send('do', { a: 'about', url: s.about.repo }); setMode('bar'); } }));

      // for looking into a problem: only with the file "debug" in the
      // profile (main/index.js), never otherwise
      if (s.debug) {
        body.append(section('Debugging'));
        sw('Performance log', 'What takes the time, every 2 seconds, into the log. The log names the sites you open', 'perfLog');
        const trace = row({ title: s.tracing ? 'Recording a trace' : 'Record a trace', sub: s.perfLog ? '20 seconds of Chromium\'s events, saved beside the log' : 'With the performance log on',
          onTap: s.perfLog && !s.tracing ? () => { api.send('do', { a: 'trace' }); setTimeout(fillPanel, 300); } : null });
        if (!s.perfLog)
          trace.classList.add('dis');
        body.append(trace);
      }

      body.append(section('Reset'));
      body.append(row({ title: 'Reset settings', sub: 'Everything on this page as it came. Keeps bookmarks, history, passwords and your choices for single sites',
        onTap: () => remorsePopup('Resetting settings', () => { api.send('do', { a: 'resetSettings' }); setTimeout(fillPanel, 300); }) }));
    });
  }
}

// Tabs closed since Myoni started (main/tabs.js keepClosed), from the tab
// view's pull-down menu; back goes there.
extraPanels.closed = {
  title: () => 'Recently closed tabs',
  back() { openGrid(); return true; },
  fill(body) {
    api.invoke('get', { what: 'closed' }).then((list) => {
      if (panelKind !== 'closed')
        return;
      body.textContent = '';
      for (const c of list || [])
        body.append(row({ title: c.title || shortUrl(c.url), sub: shortUrl(c.url), url: c.url,
          onTap: () => { api.send('tab', { a: 'reopen', id: c.id }); setMode('bar'); } }));
      body.append(el('div', 'empty small', list && list.length ? 'Kept until Myoni closes. Private tabs are never listed.' : 'No recently closed tabs.'));
    });
  },
};

// The ad blocker's lists (main/adblock-worker.js LISTS), each with its own
// switch, where it comes from and its age; the project's page on a tap.
const LIST_KINDS = [['ads', 'Ads'], ['privacy', 'Trackers and malware'], ['annoyances', 'Annoyances']];
extraPanels.lists = {
  title: () => 'Filter lists',
  back() { openPanel('settings'); return true; },
  fill(body) {
    api.invoke('get', { what: 'settings' }).then((s) => {
      if (panelKind !== 'lists')
        return;
      body.textContent = '';
      body.append(el('div', 'empty small', 'Each list comes straight from the project that keeps it. Lists that are on are fetched again when a week old. Changes apply to pages opened from now on.'));
      for (const [kind, name] of LIST_KINDS) {
        body.append(section(name));
        for (const l of s.lists.filter((x) => x.kind === kind)) {
          const r = textSwitch(l.name, l.sub, l.on, (v) => api.send('do', { a: 'list', id: l.id, on: v }));
          const from = el('div', 'tsfrom', `${l.from}${l.at ? `, ${new Date(l.at).toLocaleDateString()}` : ''}`);
          from.setAttribute('role', 'link');
          from.addEventListener('click', (e) => {
            e.stopPropagation();
            api.send('do', { a: 'about', url: l.home });
            setMode('bar');
          });
          r.querySelector('.tstext').append(from);
          body.append(r);
        }
      }
    });
  },
};

// Back from a panel: in a folder of the picker up a level (or back to the
// places), otherwise to the page.
function panelBack() {
  if (panelKind === 'files' && pick && pick.dir) {
    pick.dir = pick.up || '';
    fillPanel();
    return;
  }
  if (extraPanels[panelKind] && extraPanels[panelKind].back())
    return;
  setMode('bar');
}
$('paneldone').addEventListener('click', panelBack);

// Silica's page stack: drag the page to the right to go back. It follows the
// finger; let go past a third of the width, or flicked, it goes; otherwise it
// comes back. Vertical drags stay the list's (it scrolls). The panels and
// the tab grid.
function stackSwipe(p, dot, back, starting) {
  let id = null, x0 = 0, y0 = 0, dx = 0, horiz = null, lastX = 0, lastT = 0, v = 0;
  // The back indicator stays at the edge while the page slides away from it
  // (Silica's PageStackIndicator belongs to the stack, not to the page).
  const put = (x, animate) => {
    p.classList.toggle('sliding', !!animate);
    p.style.transform = x ? `translateX(${x}px)` : '';
    dot.style.transform = x ? `translateX(${-x}px)` : '';
  };
  p.addEventListener('pointerdown', (e) => {
    if (id !== null || !e.isPrimary)
      return;
    id = e.pointerId;
    x0 = lastX = e.clientX;
    y0 = e.clientY;
    lastT = e.timeStamp;
    dx = v = 0;
    horiz = null;
  });
  p.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id)
      return;
    const ddx = e.clientX - x0, ddy = e.clientY - y0;
    if (horiz === null) {
      if (Math.hypot(ddx, ddy) < 10)
        return;
      horiz = ddx > 0 && Math.abs(ddx) > 1.2 * Math.abs(ddy);
      if (!horiz) {
        id = null;
        return;
      }
      try { p.setPointerCapture(id); } catch (err) { /* gone */ }
      if (starting)
        starting();
    }
    const dt = e.timeStamp - lastT;
    if (dt > 0)
      v = 0.7 * v + 0.3 * ((e.clientX - lastX) / dt);
    lastX = e.clientX;
    lastT = e.timeStamp;
    dx = Math.max(0, ddx);
    put(dx, false);
  });
  const end = (e) => {
    if (e.pointerId !== id)
      return;
    id = null;
    if (!horiz)
      return;
    horiz = null;
    const w = p.getBoundingClientRect().width || innerWidth;
    if (e.type === 'pointerup' && (dx > w / 3 || v > 0.5)) {
      put(w, true);
      setTimeout(() => {
        put(0, false);
        back();
        if (mode === 'bar')
          setMode('bar', true);   // it has slid out already
      }, 180);
    } else {
      put(0, true);
    }
  };
  p.addEventListener('pointerup', end);
  p.addEventListener('pointercancel', end);
}
stackSwipe($('panel'), $('paneldone'), panelBack, closeMenu);
stackSwipe($('grid'), $('griddot'), gridBack, () => setHousekeeping(false));

// ------------------------------------------------------------- file picker

let pick = null;   // { id, host, accept, multiple, dir, up, all, chosen: Map path -> name }

function fillFiles(body) {
  const q = pick;
  if (!q)
    return;
  api.invoke('get', { what: 'dir', path: q.dir, all: q.all }).then((r) => {
    if (pick !== q || panelKind !== 'files')
      return;
    body.textContent = '';
    if (!r) {
      body.append(el('div', 'empty', 'This folder can\'t be opened.'));
      return;
    }
    q.up = r.up || '';
    if (q.multiple) {
      const n = q.chosen.size;
      const up = row({ title: n ? `Upload ${n} file${n > 1 ? 's' : ''}` : 'Tap files to choose them',
        sub: q.host ? `for ${q.host}` : '', hostSub: true, onTap: n ? () => pickDone([...q.chosen.keys()]) : null });
      up.classList.add(n ? 'accent' : 'hint');
      body.append(up);
    }
    else if (q.host)
      body.append(el('div', 'empty small anywhere', `For ${q.host}`));
    const fileRow = (f) => {
      const on = q.chosen.has(f.path);
      const r2 = row({ title: f.name, sub: `${size(f.size) || '0 kB'} · ${when(f.mtime)}`,
        onTap: () => {
          if (!q.multiple)
            return pickDone([f.path]);
          if (on) q.chosen.delete(f.path); else q.chosen.set(f.path, f.name);
          fillPanel();
        } });
      if (on)
        r2.classList.add('pressed');
      const th = el(f.thumb ? 'img' : 'div', 'thumb');
      if (f.thumb) {
        th.loading = 'lazy';
        th.decoding = 'async';
        th.src = f.thumb;
        th.alt = '';
      } else {
        th.textContent = (/\.([^.]{1,4})$/.exec(f.name) || ['', ''])[1].toUpperCase();
      }
      r2.prepend(th);
      return r2;
    };
    if (!r.path) {
      if (r.recent.length) {
        body.append(el('div', 'section', 'Recent'));
        for (const f of r.recent)
          body.append(fileRow(f));
      }
      body.append(el('div', 'section', 'Places'));
      for (const p of r.roots)
        body.append(row({ title: p.name, onTap: () => { q.dir = p.path; fillPanel(); } }));
      if (!r.roots.length)
        body.append(el('div', 'empty', 'Myoni has not been given any folders.'));
    } else {
      body.append(el('div', 'section', r.name));
      for (const f of r.entries) {
        if (f.dir)
          body.append(row({ title: f.name, sub: 'Folder', onTap: () => { q.dir = f.path; fillPanel(); } }));
        else
          body.append(fileRow(f));
      }
      if (!r.entries.length)
        body.append(el('div', 'empty', r.hidden ? 'No files of the kind the site asks for.' : 'Empty folder.'));
    }
    if (q.accept && !q.all)
      body.append(row({ title: 'Show all files', sub: `The site asks for ${q.accept}`,
        onTap: () => { q.all = true; fillPanel(); } }));
  });
}

function pickDone(paths) {
  const q = pick;
  if (!q)
    return;
  pick = null;
  api.send('do', { a: 'files', id: q.id, paths });
  setMode('bar');
}

api.on('files', (q) => {
  if (!q)
    return;
  if (pick)
    api.send('do', { a: 'files', id: pick.id, paths: [] });
  pick = { id: q.id, host: q.host || '', accept: q.accept || '', multiple: !!q.multiple, dir: '', up: '', all: false, chosen: new Map() };
  openPanel('files');
});
api.on('files-gone', (id) => {
  if (pick && pick.id === id) {
    pick = null;
    if (mode === 'panel' && panelKind === 'files')
      setMode('bar');
  }
});
api.on('downloads', () => {
  if (mode === 'panel' && panelKind === 'downloads')
    fillPanel();
});

// ------------------------------------------------------------- dropdowns

let choice = null;   // { id, host, title, selected, options: [{ label, group, disabled, hidden }] }

function fillChoice(body) {
  const q = choice;
  if (!q)
    return;
  body.textContent = '';
  let group = '';
  let current = null;
  q.options.forEach((o, i) => {
    if (o.hidden)
      return;
    if (o.group !== group) {
      group = o.group;
      if (group)
        body.append(el('div', 'section', group));
    }
    const r = row({ title: o.label || '\u00a0', onTap: o.disabled ? null : () => choose(i) });
    r.classList.add('opt');
    if (o.disabled)
      r.classList.add('off');
    if (i === q.selected) {
      r.classList.add('chosen');
      current = r;
    }
    body.append(r);
  });
  if (current)
    requestAnimationFrame(() => current.scrollIntoView({ block: 'center' }));
}

function choose(index) {
  const q = choice;
  if (!q)
    return;
  choice = null;
  api.send('do', { a: 'choose', id: q.id, index });
  setMode('bar');
}

api.on('choose', (q) => {
  if (!q || !Array.isArray(q.options))
    return;
  if (choice)
    api.send('do', { a: 'choose', id: choice.id, index: -1 });
  choice = { id: q.id, host: q.host || '', title: q.title || '', selected: q.selected, options: q.options };
  openPanel('choose');
});
api.on('choose-gone', (id) => {
  if (choice && choice.id === id) {
    choice = null;
    if (mode === 'panel' && panelKind === 'choose')
      setMode('bar');
  }
});

// ------------------------------------------------------------- permission prompts

// A Silica Dialog, as Sailfish's browser asks (sailfish-components-webview
// LocationDialog): Deny and Allow in the header, the question in the
// highlight colour, "Remember for this site" (not in private tabs).
const PERM_TITLE = { location: 'Location', camera: 'Camera', microphone: 'Microphone', cammic: 'Camera and microphone',
                     notifications: 'Notifications' };
let promptRemember = true;
let dialogStop = false;     // a page's dialog: "Block more dialogs from this page"
let dialogField = null;     // its prompt() field

// A page's alert(), confirm() or prompt() (main/index.js page:dialog) in
// the same Silica Dialog: the site's name as the title, its message, OK
// (and Cancel for confirm and prompt) in the header, prompt()'s text field.
function showDialog(q) {
  dialogStop = false;
  dialogField = null;
  $('prompttitle').textContent = q.host || 'This page';
  const t = $('prompttext');
  t.textContent = String(q.message || '');
  t.classList.add('pagemsg');
  $('promptyes').textContent = q.yes || 'OK';
  $('promptno').textContent = q.no || 'Cancel';
  $('promptno').style.visibility = q.type === 'alert' ? 'hidden' : '';
  const extra = $('promptextra');
  extra.textContent = '';
  if (q.type === 'prompt' || q.type === 'password') {
    dialogField = document.createElement('input');
    dialogField.className = 'dlgfield';
    if (q.type === 'password')
      dialogField.type = 'password';   // (a PDF's: main/index.js askPdfPassword)
    dialogField.value = String(q.def || '');
    dialogField.addEventListener('keydown', (e) => { if (e.key === 'Enter') answer(true); });
    extra.append(dialogField);
  }
  if (q.stop)
    extra.append(textSwitch(q.stopText || 'Block more dialogs from this page', '', false, (v) => { dialogStop = v; }));
  setMode('prompt');
  if (dialogField)
    dialogField.focus();
}

// The question on screen and since when: its OK or Allow waits a moment, so
// a tap meant for the one before (or for the page) doesn't give it.
let asked = null, askedAt = 0;
function showPrompt() {
  const q = prompts[0];
  if (!q || (mode !== 'bar' && mode !== 'prompt'))
    return;
  if (q.id !== asked) {
    asked = q.id;
    askedAt = performance.now();
  }
  if (q.kind === 'dialog')
    return showDialog(q);
  $('prompttext').classList.remove('pagemsg');
  $('promptyes').textContent = 'Allow';
  $('promptno').textContent = 'Deny';
  $('promptno').style.visibility = '';
  promptRemember = true;
  $('prompttitle').textContent = PERM_TITLE[q.perm] || '';
  const t = $('prompttext');
  t.textContent = '';
  const what = String(q.what || '');
  t.append(document.createTextNode('Allow '), el('b', '', q.host),
           document.createTextNode(` ${what.startsWith('to ') ? what : 'to use ' + what}${q.on ? ' on ' : ''}`),
           el('b', '', q.on || ''), document.createTextNode('?'));
  const extra = $('promptextra');
  extra.textContent = '';
  if (q.priv)
    extra.append(el('div', 'dialognote', 'When in private browsing mode permissions choices are not stored'));
  else if (q.on)
    extra.append(el('div', 'dialognote', 'A page inside this one is asking. The answer holds until Myoni closes'));
  else
    extra.append(textSwitch('Remember for this site', '', true, (v) => { promptRemember = v; }));
  setMode('prompt');
}

function answer(allow) {
  const q = prompts.shift();
  if (q && q.kind === 'dialog')
    api.send('do', { a: 'dialog', id: q.id, ok: allow, text: dialogField ? dialogField.value : '', stop: dialogStop });
  else if (q)
    api.send('do', { a: 'perm', id: q.id, allow, remember: q.priv ? true : promptRemember });
  setMode('bar');
  showPrompt();
}

$('promptyes').addEventListener('click', (e) => {
  if (!e.isTrusted || performance.now() - askedAt > 500)
    answer(true);
});
$('promptno').addEventListener('click', () => answer(false));
api.on('prompt', (q) => {
  if (!q || prompts.some((x) => x.id === q.id))
    return;
  prompts.push(q);
  // (one queued behind: the one on screen isn't drawn anew, which switched
  // "Remember for this site" back on)
  if (prompts.length === 1 || mode !== 'prompt')
    showPrompt();
});
api.on('prompt-gone', (id) => {
  const i = prompts.findIndex((x) => x.id === id);
  if (i < 0)
    return;
  prompts.splice(i, 1);
  if (i === 0 && mode === 'prompt') {
    setMode('bar');
    showPrompt();
  }
});
// A question that came while another panel was open waits for the bar.
modeHooks.push((m) => {
  // the picker closed without a choice: the page gets none
  if (m !== 'panel' && pick) {
    api.send('do', { a: 'files', id: pick.id, paths: [] });
    pick = null;
  }
  // the same for a dropdown's list
  if (m !== 'panel' && choice) {
    api.send('do', { a: 'choose', id: choice.id, index: -1 });
    choice = null;
  }
  if (m === 'bar' && prompts.length)
    setTimeout(showPrompt, 0);
  if (m !== 'panel') {
    panelKind = '';
    closeMenu();
    for (const x of remorses.splice(0))
      x.now();   // as Silica: leaving the page does what was waiting
    $('remorsetop').textContent = '';
  }
});

// ------------------------------------------------------------- the link menu

// A finger held on a link or a picture in the page (main/index.js
// page:context): sailfish-components-webview's ContextMenu, its items and
// words, in its order; Google Lens added for pictures. A choice (or none:
// a tap off the items, the mode left) goes back as 'ctx'.
let ctxOpen = null;

function ctxDone(op) {
  if (!ctxOpen)
    return;
  ctxOpen = null;
  api.send('do', { a: 'ctx', op });
  if (mode === 'context')
    setMode('bar');
}

api.on('context', (d) => {
  if (!d || typeof d !== 'object' || (mode !== 'bar' && mode !== 'context'))
    return;
  const link = String(d.link || ''), image = String(d.image || ''), text = String(d.text || '');
  const scheme = String(d.scheme || '');
  const webImage = /^https?:/i.test(image);
  const items = [];
  if (link && !d.web && d.outside)
    items.push([{ mailto: 'Write email', tel: 'Call', sms: 'Send message' }[scheme] || 'Open link', 'outside']);
  if (link && d.web)
    items.push(['Open link in a new tab', 'newtab']);
  if (link) {
    items.push(['Share', 'share']);
    items.push(['Copy link', 'copy']);
  }
  if (link && !image && text && text !== link)
    items.push(['Copy text', 'copytext']);
  if (link && d.web)
    items.push(['Save link', 'savelink']);
  if (image) {
    items.push(['Open image in a new tab', 'openimg']);
    items.push(['Save image', 'saveimg']);
  }
  if (webImage) {
    items.push(['Share image', 'shareimg']);
    items.push(['Copy image link', 'copyimg']);
    items.push(['Search with Google Lens', 'lens']);
  }
  if (!items.length)
    return;
  // the link's text (or its address) on top; the picture's address (or
  // the link's) under it, unless the same; a data: picture has none
  const title = text || link;
  const sub = image === 'data:' ? String(d.alt || '') : (image || link);
  $('ctxtitle').textContent = title;
  $('ctxsub').textContent = sub !== title ? sub : '';
  $('ctxsub').classList.toggle('alone', !title);
  const menu = $('ctxmenu');
  menu.textContent = '';
  for (const [label, op] of items) {
    const b = el('button', '', label);
    b.addEventListener('click', () => ctxDone(op));
    menu.append(b);
  }
  // (a menu already up is simply replaced: main keeps the newest link)
  ctxOpen = { link, image };
  $('ctx').scrollTop = 0;
  setMode('context');
});
for (const id of ['ctxhead', 'ctxgap'])
  $(id).addEventListener('click', () => ctxDone('close'));
$('ctx').addEventListener('contextmenu', (e) => e.preventDefault());
// the mode left some other way (the tab view, a prompt): no choice
modeHooks.push((m, was) => {
  if (was === 'context' && m !== 'context' && ctxOpen) {
    ctxOpen = null;
    api.send('do', { a: 'ctx', op: 'close' });
  }
});
