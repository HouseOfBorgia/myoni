// panels.js -- the bar's full-window panels: bookmarks, history, downloads,
// settings (with site permissions), and the prompt when a site asks for a
// permission. Uses bar.js's globals (api, $, svg, setMode, mode, modeHooks).
'use strict';

let panelKind = '';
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

// A list row: title, a dim second line, optional small buttons on the right.
function row({ title, sub, onTap, buttons = [] }) {
  const r = el('div', 'row');
  const txt = el('div', 'rowtext');
  txt.append(el('div', 'rowtitle', title || ''));
  if (sub)
    txt.append(el('div', 'rowsub', sub));
  r.append(txt);
  if (onTap) {
    txt.classList.add('tappable');
    txt.addEventListener('click', onTap);
  }
  for (const b of buttons) {
    const btn = el('button', 'rowbtn' + (b.text ? ' text' : ''));
    if (b.icon)
      btn.innerHTML = svg(b.icon);
    else
      btn.textContent = b.text;
    btn.setAttribute('aria-label', b.label || b.text || '');
    btn.addEventListener('click', (e) => { e.stopPropagation(); b.go(); });
    r.append(btn);
  }
  return r;
}

function openPanel(kind) {
  panelKind = kind;
  $('paneltitle').textContent = { bookmarks: 'Bookmarks', history: 'History', downloads: 'Downloads',
                                   settings: 'Settings' }[kind] || '';
  $('panelbody').textContent = '';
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
  if (kind === 'bookmarks') {
    api.invoke('get', { what: 'bookmarks' }).then((list) => {
      if (panelKind !== kind) return;
      body.textContent = '';
      if (!list.length)
        body.append(el('div', 'empty', 'No bookmarks yet. Menu > Bookmark adds the page you are on.'));
      for (const b of list)
        body.append(row({ title: b.title || shortUrl(b.url), sub: shortUrl(b.url), onTap: () => openUrl(b.url),
          buttons: [{ icon: 'delete', label: 'Remove bookmark', go: () => { api.send('do', { a: 'unbookmark', url: b.url }); setTimeout(fillPanel, 100); } }] }));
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
          body.append(el('div', 'section', d === new Date().toDateString() ? 'Today'
            : new Date(h.last).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })));
        }
        body.append(row({ title: h.title || shortUrl(h.url), sub: shortUrl(h.url), onTap: () => openUrl(h.url),
          buttons: [{ icon: 'delete', label: 'Remove from history', go: () => { api.send('do', { a: 'forget', url: h.url }); setTimeout(fillPanel, 100); } }] }));
      }
    });
  } else if (kind === 'downloads') {
    api.invoke('get', { what: 'downloads' }).then((list) => {
      if (panelKind !== kind) return;
      body.textContent = '';
      if (!list.length)
        body.append(el('div', 'empty', 'No downloads. Files are saved in Downloads and listed in Settings > Transfers too.'));
      for (const d of list) {
        const pct = d.total > 0 ? ` (${Math.floor(100 * d.received / d.total)}%)` : '';
        const state = d.state === 'progressing' ? `Downloading ${size(d.received)}${d.total ? ' of ' + size(d.total) : ''}${pct}`
          : d.state === 'completed' ? (d.exists ? size(d.total || d.received) : 'Deleted')
          : d.state === 'interrupted' ? `Stopped at ${size(d.received) || '0 kB'}${pct}`
          : d.state === 'cancelled' ? 'Cancelled' : d.state;
        const buttons = [];
        if (d.state === 'progressing')
          buttons.push({ text: 'Cancel', go: () => api.send('do', { a: 'dl', op: 'cancel', id: d.id }) });
        if (d.canResume)
          buttons.push({ text: 'Resume', go: () => api.send('do', { a: 'dl', op: 'resume', id: d.id }) });
        if (d.state !== 'progressing')
          buttons.push({ icon: 'close', label: 'Remove from the list', go: () => api.send('do', { a: 'dl', op: 'remove', id: d.id }) });
        body.append(row({ title: d.name, sub: state, buttons }));
      }
    });
  } else if (kind === 'settings') {
    Promise.all([api.invoke('get', { what: 'settings' }), api.invoke('get', { what: 'perms' })]).then(([s, perms]) => {
      if (panelKind !== kind) return;
      body.textContent = '';
      const set = (key, value) => { api.send('do', { a: 'set', key, value }); setTimeout(fillPanel, 100); };
      const toggle = (title, sub, key, on) => {
        // Silica's TextSwitch: the whole row toggles, the indicator on the left
        const r = row({ title, sub, buttons: [] });
        r.classList.add('toggle');
        const sw = el('button', 'switch' + (on ? ' on' : ''));
        sw.setAttribute('role', 'switch');
        sw.setAttribute('aria-checked', on ? 'true' : 'false');
        sw.setAttribute('aria-label', title);
        sw.addEventListener('click', () => set(key, !on));
        r.append(sw);
        r.querySelector('.rowtext').addEventListener('click', () => set(key, !on));
        return r;
      };
      body.append(el('div', 'section', 'Privacy'));
      body.append(toggle('Block ads and trackers',
        s.adblockReady ? 'Also hides other annoyances' : 'The filter lists are missing from this build',
        'adblock', s.adblock));
      body.append(toggle('Reject cookie pop-ups', 'Answers them for you where it knows the site\'s pop-up; others stay for you to answer',
        'cookiePopups', s.cookiePopups));
      body.append(toggle('Allow third-party cookies', 'Off: sites can\'t follow you through other sites\' frames and ads',
        'thirdPartyCookies', s.thirdPartyCookies));
      body.append(el('div', 'section', 'Browsing'));
      body.append(toggle('Swipe for back and forward', 'Drag from the middle of the page: right goes back, left goes forward',
        'swipeNav', s.swipeNav));
      // Page colours: a three-way choice, tapped round like the search engine.
      const PC = ['ambience', 'dark', 'light'];
      const pcName = (v) => v === 'dark' ? 'Dark' : v === 'light' ? 'Light'
        : `As the ambience (${s.ambienceLight ? 'light' : 'dark'})`;
      const pcNext = () => set('pageColors', PC[(PC.indexOf(s.pageColors) + 1) % PC.length]);
      body.append(row({ title: 'Page colours', sub: `${pcName(s.pageColors)}: sites with a dark look of their own use it`,
        onTap: pcNext, buttons: [{ text: 'Change', go: pcNext }] }));
      body.append(toggle('Darken all pages', 'Also pages with no dark look (Chromium\'s automatic dark mode); after a restart',
        'darkenAll', s.darkenAll));
      const i = s.engines.findIndex((x) => x.url === s.search);
      body.append(row({ title: 'Search with', sub: s.searchName, onTap: () => set('search', s.engines[(i + 1) % s.engines.length].url),
        buttons: [{ text: 'Change', go: () => set('search', s.engines[(i + 1) % s.engines.length].url) }] }));
      body.append(el('div', 'section', 'Site permissions'));
      if (!perms.length)
        body.append(el('div', 'empty small', 'Sites ask before using your microphone, location or notifications. Your answers show up here.'));
      const PN = { microphone: 'Microphone', location: 'Location', notifications: 'Notifications' };
      for (const p of perms)
        body.append(row({ title: p.host, sub: `${PN[p.perm] || p.perm}: ${p.allow ? 'allowed' : 'blocked'}`,
          buttons: [{ text: 'Reset', go: () => { api.send('do', { a: 'permReset', origin: p.origin, perm: p.perm }); setTimeout(fillPanel, 100); } }] }));
      body.append(el('div', 'section', 'Data'));
      body.append(row({ title: 'Clear history', sub: 'Addresses you have visited',
        buttons: [{ text: 'Clear', go: () => confirmThen('Clear all history?', () => api.send('do', { a: 'clear', what: 'history' })) }] }));
      body.append(row({ title: 'Clear cookies and site data', sub: 'Signs you out of sites',
        buttons: [{ text: 'Clear', go: () => confirmThen('Clear cookies and site data?', () => api.send('do', { a: 'clear', what: 'data' })) }] }));
    });
  }
}

// A second tap to confirm, on the same row's button.
function confirmThen(question, go) {
  const body = $('panelbody');
  const box = el('div', 'confirm');
  box.append(el('div', 'confirmtext', question));
  const no = el('button', 'pbtn', 'Cancel');
  const yes = el('button', 'pbtn yes danger', 'Clear');
  no.addEventListener('click', () => box.remove());
  yes.addEventListener('click', () => { box.remove(); go(); });
  const btns = el('div', 'promptbtns');
  btns.append(no, yes);
  box.append(btns);
  body.append(box);
  box.scrollIntoView({ block: 'end' });
}

$('paneldone').addEventListener('click', () => setMode('bar'));
api.on('downloads', () => {
  if (mode === 'panel' && panelKind === 'downloads')
    fillPanel();
});

// ------------------------------------------------------------- permission prompts

function showPrompt() {
  const q = prompts[0];
  if (!q || (mode !== 'bar' && mode !== 'prompt'))
    return;
  const t = $('prompttext');
  t.textContent = '';
  const host = el('b', '', q.host);
  t.append(host, document.createTextNode(` wants to use ${q.what}`));
  if (q.priv)
    t.append(el('div', 'promptnote', 'Private tab: remembered until Myoni closes'));
  setMode('prompt');
}

function answer(allow) {
  const q = prompts.shift();
  if (q)
    api.send('do', { a: 'perm', id: q.id, allow });
  setMode('bar');
  showPrompt();
}

$('promptyes').addEventListener('click', () => answer(true));
$('promptno').addEventListener('click', () => answer(false));
api.on('prompt', (q) => {
  if (!q || prompts.some((x) => x.id === q.id))
    return;
  prompts.push(q);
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
  if (m === 'bar' && prompts.length)
    setTimeout(showPrompt, 0);
  if (m !== 'panel')
    panelKind = '';
});
