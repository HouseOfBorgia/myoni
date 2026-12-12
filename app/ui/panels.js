// panels.js -- the bar's full-window panels: bookmarks, history, downloads,
// settings (with site permissions), the file picker for uploads, a page's
// dropdown list, and the
// prompt when a site asks for a permission. Uses bar.js's globals (api, $, svg, setMode, mode, modeHooks).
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
                                   settings: 'Settings',
                                   files: pick && pick.multiple ? 'Choose files' : 'Choose a file',
                                   choose: (choice && choice.title) || 'Choose' }[kind] || '';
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
  if (kind === 'files') {
    fillFiles(body);
  } else if (kind === 'choose') {
    fillChoice(body);
  } else if (kind === 'bookmarks') {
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

$('paneldone').addEventListener('click', () => {
  // in a folder of the picker: up a level (or back to the places)
  if (panelKind === 'files' && pick && pick.dir) {
    pick.dir = pick.up || '';
    fillPanel();
    return;
  }
  setMode('bar');
});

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
    if (q.multiple)
      body.append(row({ title: q.chosen.size ? `${q.chosen.size} chosen` : 'Tap files to choose them',
        sub: q.host ? `for ${q.host}` : '',
        buttons: q.chosen.size ? [{ text: 'Upload', go: () => pickDone([...q.chosen.keys()]) }] : [] }));
    else if (q.host)
      body.append(el('div', 'empty small', `For ${q.host}`));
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
      body.append(row({ title: 'Other kinds of files', sub: `The site asks for ${q.accept}`,
        buttons: [{ text: 'Show all', go: () => { q.all = true; fillPanel(); } }] }));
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
  if (m !== 'panel')
    panelKind = '';
});
