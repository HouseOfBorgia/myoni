// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// logins.js -- login forms in pages, part of the page preload (isolated
// world, every frame; preload/page.src.js): tells the main process that a
// form is here (its kind, nothing else), hands over a login the user typed
// when it is sent, and puts in what the user picked in Myoni's toolbar
// (main/passwords.js). Does nothing at all until there is a vault
// (page:cfg's pw). No watching of the page's changes, which would cost on
// every page: it looks when the page is up, when a field gets the focus and
// after a tap.
const logins = (() => {
  let on = false, told = '', lastField = null, sent = '';
  const doc = Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('');
  const roots = new Set([document]);   // and the shadow roots a focused field was in
  const TEXT = /^(text|email|tel|)$/;
  const has = (e, token) => (e.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).includes(token);
  const type = (e) => (e.getAttribute('type') || '').toLowerCase();

  // On the page, as big as a field, not transparent or out of the way.
  function seen(e) {
    if (!e.isConnected || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }))
      return false;
    const r = e.getBoundingClientRect();
    return r.width >= 8 && r.height >= 8 && r.right + scrollX > 0 && r.bottom + scrollY > 0;
  }
  const usable = (e) => seen(e) && !e.disabled && !e.readOnly;

  // The fields that belong with `near` (its form, else those outside forms).
  function group(near) {
    const all = [];
    for (const r of roots)
      if (r === document || (r.host && r.host.isConnected))
        all.push(...Array.prototype.slice.call(r.querySelectorAll('input'), 0, 500));
      else
        roots.delete(r);
    const secret = (e) => type(e) === 'password' && usable(e);
    const hub = near && near.isConnected ? near : all.find(secret) || all.find((e) => has(e, 'username') && usable(e));
    if (!hub)
      return null;
    const mine = all.filter((e) => e.form === hub.form && e.getRootNode() === hub.getRootNode());
    const pw = mine.filter(secret);
    // which are for a new password: said by the page, else two alike (the
    // second to make sure), or the last two of three
    let fresh = pw.filter((e) => has(e, 'new-password'));
    if (fresh.length)
      fresh = pw.filter((e) => !has(e, 'current-password') && (fresh.includes(e) || pw.indexOf(e) > pw.indexOf(fresh[0])));
    else if (pw.length === 2 && !pw.some((e) => has(e, 'current-password')))
      fresh = pw;
    else if (pw.length === 3)
      fresh = pw.slice(1);
    const old = pw.find((e) => !fresh.includes(e)) || null;
    const first = pw[0] || null;
    const names = mine.filter((e) => TEXT.test(type(e)) && !has(e, 'one-time-code'));
    const before = first ? names.filter((e) => e.compareDocumentPosition(first) & 4) : [];
    const user = names.find((e) => has(e, 'username') && seen(e)) || before.filter(seen).pop() ||
      names.find((e) => has(e, 'username') && e.value) || null;
    if (!first && !(user && has(user, 'username')))
      return null;
    return { old, fresh, user, kind: old ? 'login' : fresh.length ? 'new' : 'user' };
  }

  function look(again) {
    if (!on)
      return;
    const g = group(lastField) || group(null);
    const kind = g ? g.kind : '';
    if (kind !== told || (again === true && kind)) {   // (again: the first message may have come before the page counted as new)
      told = kind;
      ipcRenderer.send('pw:form', { kind, doc });
    }
  }

  // The form is being sent (a tap on a button, Enter, the submit itself).
  function sending(near) {
    const g = group(near);
    if (!g)
      return;
    const field = g.fresh[0] || g.old;
    const password = field ? field.value : '';
    const username = g.user ? g.user.value.trim() : '';
    if (g.fresh.length > 1 && g.fresh[1].value !== password)
      return;
    const key = JSON.stringify([username, password]);
    if ((!password && !username) || key === sent)
      return;
    sent = key;
    setTimeout(() => { sent = ''; }, 3000);
    ipcRenderer.send('pw:typed', { username, password });
    if (!field)
      return;
    // gone while the page stays: signed in without a new page
    let n = 0;
    const timer = setInterval(() => {
      if (!seen(field)) {
        clearInterval(timer);
        ipcRenderer.send('pw:gone');
        look();
      } else if (++n > 12) {
        clearInterval(timer);
      }
    }, 700);
  }

  const inputOf = (e) => { const x = e.composedPath()[0]; return x && x.localName === 'input' ? x : null; };
  addEventListener('focusin', (e) => {
    const x = on && inputOf(e);
    if (!x)
      return;
    if (x.getRootNode() !== document && roots.size < 20)
      roots.add(x.getRootNode());
    if (type(x) === 'password' || has(x, 'username'))
      lastField = x;
    look();
  }, true);
  addEventListener('click', (e) => {
    if (!on || !e.isTrusted)
      return;
    const b = e.composedPath().find((x) => x.localName === 'button' || (x.localName === 'input' && /^(submit|image|button)$/.test(type(x))) ||
      (x.getAttribute && (x.getAttribute('role') === 'button' || x.localName === 'a')));
    if (b && told)
      sending(b.form ? [...b.form.elements].find((x) => x.localName === 'input' && type(x) === 'password') || lastField : lastField);
    setTimeout(look, 600);
    setTimeout(look, 2000);
  }, true);
  addEventListener('keydown', (e) => {
    if (on && e.isTrusted && e.key === 'Enter' && inputOf(e))
      sending(inputOf(e));
  }, true);
  addEventListener('submit', (e) => {
    if (on && e.isTrusted && e.target.elements)
      sending([...e.target.elements].find((x) => x.localName === 'input' && (type(x) === 'password' || has(x, 'username'))) || lastField);
  }, true);

  // As typed: the page's scripts hear of it (React and others listen to input).
  function put(e, v) {
    e.value = v;
    e.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: v }));
    e.dispatchEvent(new Event('change', { bubbles: true }));
  }
  ipcRenderer.on('pw:fill', (ev, d) => {
    if (!on || !d || d.doc !== doc || d.origin !== self.origin)
      return;
    const g = group(lastField) || group(null);
    if (!g)
      return;
    if (typeof d.username === 'string' && d.username && g.user && usable(g.user))
      put(g.user, d.username);
    if (typeof d.password === 'string' && d.password) {
      if (d.fresh && g.fresh.length)
        g.fresh.forEach((x) => put(x, d.password));
      else if (g.old || g.fresh[0])
        put(g.old || g.fresh[0], d.password);
    }
  });

  let set = false;
  return {
    cfg(c) {
      const want = !!(c && c.pw);
      if (want === on)
        return;
      on = want;
      told = '';
      look();
      if (set)
        return;
      set = true;
      for (const ms of [400, 1500, 4000])
        setTimeout(look, ms, true);
      addEventListener('DOMContentLoaded', look);
      addEventListener('load', () => { look(); setTimeout(look, 1000); });
      addEventListener('pageshow', look);
    },
  };
})();
