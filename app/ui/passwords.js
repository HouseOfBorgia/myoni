// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// passwords.js -- the password panels (main/passwords.js does the work):
// unlocking, picking a login for the page, the list, one login, moving to
// and from Firefox. One panel kind, 'pw', whose view changes. A password is
// here only while it is shown, and what is typed goes as soon as it is used.
// User names are typed in email fields: the keyboard gets no text of those
// (runtime/js/kbdfield.js), so it doesn't learn them.
'use strict';

const pw = { view: '', back: [], arg: null, seq: 0 };

const PW_ERRORS = {
  wrong: 'Wrong master password.',
  short: 'Too short: at least 10 characters.',
  damaged: 'The password file is damaged and can\'t be read.',
  newer: 'The password file is from a newer Myoni.',
  moved: 'The page changed. Tap the key again.',
  address: 'That isn\'t a web address.',
  empty: 'The password is empty.',
  csv: 'This isn\'t a password file Myoni can read. It needs url, username and password columns, as Firefox exports them.',
  site: 'This login is for another site.',
  locked: 'Locked.',
};
const PW_TITLES = { setup: 'Passwords', unlock: 'Unlock passwords', pick: 'Fill a login', list: 'Passwords', item: 'Login', edit: 'Edit login',
                    add: 'Add a login', import: 'Import passwords', export: 'Export passwords', change: 'Master password', link: 'Another address' };

// -> the answer; throws { code, message }
async function pwAsk(op, a) {
  const r = await api.invoke('pw', Object.assign({ op }, a));
  if (!r || r.error) {
    const code = r ? r.error : 'failed';
    throw { code, message: code === 'wait' ? `Too many tries. Wait ${r.left} s.` : PW_ERRORS[code] || 'That didn\'t work.' };
  }
  return r.r;
}

function pwOpen(view, arg, root) {
  if (root || panelKind !== 'pw')
    pw.back = [];
  else if (pw.view !== 'unlock')
    pw.back.push([pw.view, pw.arg]);
  pw.view = view;
  pw.arg = arg;
  openPanel('pw');
}
function pwBack() {
  if (pw.view === 'unlock')
    pwAsk('dropSave').catch(() => {});
  const b = pw.back.pop();
  if (!b)
    return false;
  [pw.view, pw.arg] = b;
  openPanel('pw');
  return true;
}
// Once unlocked: on to what was asked for
function pwLocked(view, arg) {
  pw.view = 'unlock';
  pw.arg = { then: [view, arg] };
  openPanel('pw');
}

// The master password goes as bytes and is wiped after use, here and in the
// main process; its field empties once it has worked (a text could stay in
// memory until who knows when). As good as a web page can: tools/pwmem.mjs
// tells what is left.
async function pwMaster(op, fields) {
  const a = {};
  for (const [k, f] of Object.entries(fields))
    a[k] = new TextEncoder().encode(f.value);
  try {
    const r = await pwAsk(op, a);
    for (const f of Object.values(fields))
      f.value = '';
    return r;
  } finally {
    for (const b of Object.values(a))
      b.fill(0);
  }
}

function pwField(body, label, o = {}) {
  body.append(el('div', 'pwlabel', label));
  const f = document.createElement('input');
  f.className = 'dlgfield';
  f.type = o.type || 'password';
  f.autocapitalize = 'none';
  f.autocomplete = 'off';
  f.value = o.value || '';
  if (o.enter)
    f.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); o.enter(); } });
  body.append(f);
  return f;
}
function pwNote(body, text, bad) {
  const n = el('div', bad ? 'pwnote bad' : 'pwnote', text);
  body.append(n);
  return n;
}
// A line that does something: `go` runs once at a time, its error is shown.
function pwDo(body, title, sub, go) {
  let busy = false;
  const run = async () => {
    if (busy)
      return;
    busy = true;
    r.classList.add('dis');
    const at = pw.seq;
    try {
      await go();
    } catch (e) {
      if (pw.seq === at && panelKind === 'pw') {
        if (e.code === 'locked')
          return pwLocked(pw.view, pw.arg);
        err.textContent = e.message;
        err.scrollIntoView({ block: 'nearest' });
      }
    } finally {
      busy = false;
      r.classList.remove('dis');
    }
  };
  const r = row({ title, sub, onTap: run });
  r.classList.add('accent');
  const err = el('div', 'pwnote bad');
  body.append(r, err);
  return run;
}
const pwName = (l) => l.username || '(no user name)';

const PW_VIEWS = {
  setup(body) {
    pwNote(body, 'Your logins are kept on this phone in one encrypted file. Only your master password opens it.');
    pwNote(body, 'If you forget it, the logins are gone: nobody can bring them back. Several words you can remember are better than a short, tricky one.');
    const a = pwField(body, 'Master password (at least 10 characters)', { enter: () => b.focus() });
    const b = pwField(body, 'The same again', { enter: () => go() });
    const go = pwDo(body, 'Create', '', async () => {
      if (a.value !== b.value)
        throw { code: '', message: 'The two aren\'t the same.' };
      await pwMaster('create', { master: a });
      b.value = '';
      pwOpen('list', null, true);
    });
  },
  unlock(body, arg) {
    if (arg.why === 'save')
      pwNote(body, 'Unlock to save the login.');
    const f = pwField(body, 'Master password', { enter: () => go() });
    const go = pwDo(body, 'Unlock', '', async () => {
      const r = await pwMaster('unlock', { master: f });
      if (r.saved && !arg.then)
        return setMode('bar');
      [pw.view, pw.arg] = arg.then || ['list', null];
      openPanel('pw');
      if (r.fromBackup)
        pwNote($('panelbody'), 'The password file was damaged. Its copy from before the last change was opened instead.', true);
    });
    f.focus();
  },
  async pick(body, arg, live) {
    const p = await pwAsk('pick');
    if (!live())
      return;
    if (!p) {
      pwNote(body, 'There is no login form Myoni may fill on this page.');
    } else if (p.locked) {
      return pwLocked('pick', null);
    } else {
      body.append(section(p.host));
      const fill = async (l, link) => {
        try {
          await pwAsk('fill', { id: l.id, link });
          setMode('bar');
        } catch (e) {
          pwNote(body, e.message, true);
        }
      };
      for (const l of p.mine)
        body.append(row({ title: pwName(l), sub: l.host !== p.host ? `saved for ${l.host}` : '', onTap: () => fill(l) }));
      if (!p.mine.length)
        body.append(el('div', 'empty small', 'No login saved for this address.'));
      if (p.near.length) {
        body.append(section('Other addresses of the same site'));
        for (const l of p.near)
          body.append(row({ title: pwName(l), sub: `saved for ${l.host}`, onTap: () => pwOpen('link', { l, host: p.host, fill }) }));
      }
      if (p.kind !== 'user')
        pwDo(body, 'New password', 'Makes a strong one and puts it in the form; Myoni asks to save it once you send the form', async () => {
          await pwAsk('fillNew');
          setMode('bar');
        });
    }
    body.append(row({ title: 'All passwords', onTap: () => pwOpen('list') }));
  },
  link(body, { l, host, fill }) {
    pwNote(body, `This login was saved for ${l.host}. The page you are on is ${host}.`);
    pwNote(body, 'Use it here only if you know that both belong together. Myoni remembers it for this address.');
    pwDo(body, `Use it on ${host}`, pwName(l), () => fill(l, true));
  },
  async list(body, arg, live) {
    const list = await pwAsk('list'), st2 = await pwAsk('status');
    if (!live())
      return;
    const add = row({ title: 'Add a login', onTap: () => pwOpen('add') });
    add.classList.add('accent');
    body.append(add);
    const rows = el('div');
    const show = (text) => {
      rows.textContent = '';
      const t = text.trim().toLowerCase();
      const hit = t ? list.filter((l) => l.host.includes(t) || l.username.toLowerCase().includes(t)) : list;
      for (const l of hit.slice(0, 200))
        rows.append(row({ title: l.host, sub: pwName(l) + (l.http ? ' · http, not filled there' : ''), onTap: () => pwOpen('item', l.id) }));
      if (hit.length > 200)
        rows.append(el('div', 'empty small', `${hit.length - 200} more: search for them.`));
      if (!hit.length)
        rows.append(el('div', 'empty small', list.length ? 'Nothing found.' : 'No logins yet. Myoni asks to save one when you sign in somewhere.'));
    };
    if (list.length > 8) {
      const f = pwField(body, `Search ${list.length} logins`, { type: 'email' });
      f.addEventListener('input', () => show(f.value));
    }
    body.append(rows);
    show('');
    body.append(section('Firefox'));
    body.append(row({ title: 'Import a CSV file', sub: 'Made with Export passwords in Firefox', onTap: () => pwAsk('importFile').catch(() => {}) }));
    body.append(row({ title: 'Export a CSV file', sub: 'For Import from a file in Firefox', onTap: () => pwOpen('export') }));
    body.append(section('Master password'));
    body.append(comboBox('Lock', [['1', 'After 1 minute'], ['5', 'After 5 minutes'], ['15', 'After 15 minutes'], ['60', 'After an hour']]
      .map(([value, text]) => ({ value, text })), st2.after, (v) => { api.send('do', { a: 'set', key: 'passwordsLock', value: v }); setTimeout(fillPanel, 100); },
    'Unused for that long, or when Myoni closes'));
    body.append(row({ title: 'Lock now', onTap: () => pwAsk('lock').then(() => setMode('bar')) }));
    body.append(row({ title: 'Change the master password', onTap: () => pwOpen('change') }));
  },
  async item(body, id, live) {
    const l = await pwAsk('item', { id });
    if (!live())
      return;
    body.append(section(l.host));
    if (l.also.length)
      pwNote(body, `Also for ${l.also.map(shortUrl).join(', ')}`);
    if (l.origin.startsWith('http:'))
      pwNote(body, 'Saved for http. Filled only on the site\'s https pages.');
    if (l.realm)
      pwNote(body, 'For the site\'s own sign-in box, not a form: copy it.');
    const copied = (what) => () => pwAsk('copy', { id, what }).then(() => { note.textContent = what === 'password' ? 'Password copied. It is cleared from the clipboard in 45 seconds.' : 'User name copied.'; });
    body.append(row({ title: pwName(l), sub: 'User name: tap to copy', onTap: l.username ? copied('username') : null }));
    const shown = el('div', 'pwtext');
    shown.hidden = true;
    const r = row({ title: 'Show the password', sub: `Changed ${new Date(l.changed).toLocaleDateString()}`, onTap: async () => {
      const on = shown.hidden;
      const text = on ? await pwAsk('show', { id }).catch(() => '') : '';
      shown.textContent = text;
      shown.hidden = !on;
      r.querySelector('.rowtitle').textContent = on ? 'Hide the password' : 'Show the password';
    } });
    body.append(r, shown, row({ title: 'Copy the password', onTap: copied('password') }));
    const note = pwNote(body, '');
    body.append(row({ title: 'Edit', onTap: () => pwOpen('edit', l) }));
    const del = row({ title: 'Delete', onTap: () => remorseItem(del, 'Deleting', () => pwAsk('remove', { id }).then(() => { if (pw.view === 'item') pwBack() || pwOpen('list', null, true); }).catch(() => {})) });
    body.append(del);
  },
  add(body) {
    const s = pwField(body, 'Address (example.com)', { type: 'url' });
    const u = pwField(body, 'User name', { type: 'email' });
    pwSecret(body, async (p) => {
      await pwAsk('add', { origin: s.value.trim(), username: u.value.trim(), password: p });
      pwOpen('list', null, true);
    });
  },
  edit(body, l) {
    body.append(section(l.host));
    const u = pwField(body, 'User name', { type: 'email', value: l.username });
    pwSecret(body, async (p) => {
      await pwAsk('edit', { id: l.id, username: u.value.trim(), password: p });
      pwBack();
    }, true);
  },
  import(body, d) {
    body.append(section(d.name));
    if (d.error)
      return pwNote(body, PW_ERRORS[d.error] || 'The file could not be read.', true);
    const s = d.sum;
    const n = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : '');
    if (!d.done) {
      pwNote(body, [n(s.add, 'new login', 'new logins'), n(s.changeN, 'with a newer password', 'with newer passwords'), n(s.same, 'already here', 'already here'),
        n(s.older, 'older than the one here (kept as it is here)', 'older than the ones here (kept as they are here)'),
        n(s.skipped, 'not for a website, left out', 'not for websites, left out')].filter(Boolean).join('\n') || 'No logins in the file.').style.whiteSpace = 'pre-line';
      if (s.add || s.changeN)
        pwDo(body, 'Import', '', async () => {
          const r = await pwAsk('importApply');
          pwOpen('import', Object.assign({}, d, { done: r }), true);
        });
      if (s.changeN) {
        body.append(section('Changed'));
        for (const l of s.change)
          body.append(row({ title: l.host, sub: pwName(l) }));
      }
      if (s.missingN) {
        body.append(section('Not in the file any more'));
        pwNote(body, 'Perhaps deleted in Firefox. Myoni keeps them: delete them here yourself if you want to.');
        for (const l of s.missing)
          body.append(row({ title: l.host, sub: pwName(l) }));
      }
    } else {
      pwNote(body, `${d.done.added} added, ${d.done.changed} changed.`);
    }
    if (d.done || !(s.add || s.changeN))
      pwDrop(body);
  },
  export(body, d) {
    if (d) {
      pwNote(body, `${d.n} logins are in Downloads: ${d.name}`);
      pwNote(body, 'In Firefox: Passwords, the menu, Import from a file. The newer password wins; deletions don\'t carry over.');
      return pwDrop(body);
    }
    pwNote(body, 'The file is not encrypted: whoever gets it can read every password. Copy it to the computer, import it in Firefox, then delete it in both places.', true);
    const f = pwField(body, 'Master password', { enter: () => go() });
    const go = pwDo(body, 'Write the file', 'To Downloads', async () => pwOpen('export', await pwMaster('export', { master: f }), true));
  },
  change(body) {
    const o = pwField(body, 'Master password now', { enter: () => a.focus() });
    const a = pwField(body, 'New one (at least 10 characters)', { enter: () => b.focus() });
    const b = pwField(body, 'The new one again', { enter: () => go() });
    const go = pwDo(body, 'Change', '', async () => {
      if (a.value !== b.value)
        throw { code: '', message: 'The two new ones aren\'t the same.' };
      await pwMaster('change', { old: o, master: a });
      b.value = '';
      pwOpen('list', null, true);
      pwNote($('panelbody'), 'Master password changed.');
    });
  },
};

// The password of a login being added or edited, made or typed
function pwSecret(body, save, edit) {
  const f = pwField(body, edit ? 'New password (empty: as it is)' : 'Password', { enter: () => go() });
  const seen = el('div', 'pwtext');
  const see = () => { seen.textContent = f.value; };
  f.addEventListener('input', () => { if (seen.textContent) see(); });
  body.append(seen, row({ title: 'Make a strong one', onTap: () => pwAsk('generate').then((p) => { f.value = p; see(); }) }),
              row({ title: 'Show or hide it', onTap: () => { if (seen.textContent) seen.textContent = ''; else see(); } }));
  const go = pwDo(body, 'Save', '', () => save(f.value));
}
function pwDrop(body) {
  pwDo(body, 'Delete the file from the phone', 'It has your passwords in plain text', async () => {
    await pwAsk('dropFile');
    pwOpen('list', null, true);
  });
}

extraPanels.pw = {
  title: () => PW_TITLES[pw.view] || 'Passwords',
  back: pwBack,
  fill(body) {
    const at = ++pw.seq;
    const live = () => at === pw.seq && panelKind === 'pw';
    body.textContent = '';
    Promise.resolve().then(() => PW_VIEWS[pw.view](body, pw.arg, live)).catch((e) => {
      if (!live())
        return;
      if (e.code === 'locked')
        pwLocked(pw.view, pw.arg);
      else
        pwNote(body, e.message || 'That didn\'t work.', true);
    });
  },
};

// The key in the bar: a login form is on the page
$('pwbtn').addEventListener('click', () => pwOpen('pick', null, true));

api.on('pw', (m) => {
  const here = mode === 'panel' && panelKind === 'pw';
  if (m.hide) {
    // Myoni went to the background: no password stays on show
    for (const t of $('panelbody').querySelectorAll('.pwtext')) {
      t.textContent = '';
      if (pw.view === 'item')
        t.hidden = true;
    }
    for (const t of $('panelbody').querySelectorAll('.rowtitle'))
      if (t.textContent === 'Hide the password')
        t.textContent = 'Show the password';
  } else if (m.locked) {
    if (here && pw.view !== 'unlock' && pw.view !== 'setup')
      pwLocked(pw.view === 'pick' || pw.view === 'link' ? 'pick' : 'list', null);
  } else if (m.pickGone) {
    if (here && (pw.view === 'pick' || pw.view === 'link'))
      setMode('bar');
  } else if (m.view === 'unlock') {
    pwOpen('unlock', { why: m.why }, true);
  } else if (m.view) {
    pwOpen(m.view, m.view === 'list' ? null : m, true);
  }
});
// Left: nothing of it stays in the page (once it has slid away)
modeHooks.push((m, was) => {
  if (was === 'panel' && m !== 'panel' && pw.view) {
    if (pw.view === 'unlock')
      pwAsk('dropSave').catch(() => {});
    pw.view = '';
    pw.arg = null;
    pw.back = [];
    pw.seq++;
    setTimeout(() => { if (mode !== 'panel') $('panelbody').textContent = ''; }, 300);
  }
});

// Settings, Passwords
function passwordSettings(body) {
  const box = el('div');
  body.append(box);
  api.invoke('pw', { op: 'status' }).then((r) => {
    const s = r && r.r;
    if (!s)
      return;   // (a web app)
    box.append(section('Passwords'));
    if (!s.exists) {
      box.append(row({ title: 'Set up passwords', sub: 'Logins saved encrypted on the phone, filled when you ask', onTap: () => pwOpen('setup') }));
      return;
    }
    box.append(row({ title: 'Passwords', sub: s.locked ? 'Locked' : 'Unlocked', onTap: () => pwOpen('list', null, true) }));
    box.append(textSwitch('Fill and save logins', 'A key in the toolbar where a page has a login form; nothing is filled until you pick a login',
      s.on, (v) => api.send('do', { a: 'set', key: 'passwords', value: v })));
    const del = row({ title: 'Delete all passwords', sub: 'Also the way out if the master password is forgotten',
      menu: () => [{ text: 'Delete all, for good', go: () => remorseItem(del, 'Deleting all passwords', () => pwAsk('destroy', { sure: true }).then(fillPanel, () => {})) }] });
    box.append(del);
  }).catch(() => {});
}
