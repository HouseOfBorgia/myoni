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
  // The document and the shadow roots in it: Reddit's two fields are each in
  // a component of their own. Looked for by going through the page (some 3 ms
  // for Reddit's 7,500 elements on the PC), so not on every look (roam).
  let roots = [document], roamed = -1e9, took = 0;
  function roam() {
    const t0 = performance.now();
    if (t0 - roamed < (took > 4 ? 10000 : 500))
      return;
    const found = [document];
    let left = 50000;
    for (let i = 0; i < found.length && i < 2000 && left > 0; i++)
      for (const e of found[i].querySelectorAll('*')) {
        if (e.shadowRoot)
          found.push(e.shadowRoot);
        if (--left <= 0)
          break;
      }
    roots = found;
    roamed = performance.now();
    took = roamed - t0;
  }
  // An element, then the component it is in, then that one's, to the page.
  function chain(e) {
    const c = [e];
    for (let r = e.getRootNode(); r instanceof ShadowRoot && c.length < 20; r = c[c.length - 1].getRootNode())
      c.push(r.host);
    return c;
  }
  // The form a field is in, through its components.
  function formOf(e) {
    if (e.form)
      return e.form;
    for (const x of chain(e)) {
      const f = x.closest('form');
      if (f)
        return f;
    }
    return null;
  }
  // Is a before b on the page?
  function precedes(a, b) {
    const cb = chain(b);
    for (const x of chain(a)) {
      const y = cb.find((z) => z.getRootNode() === x.getRootNode());
      if (y)
        return x !== y && !!(x.compareDocumentPosition(y) & 4);
    }
    return false;
  }
  const TEXT = /^(text|email|tel|)$/;
  const has = (e, token) => (e.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/).includes(token);
  const type = (e) => (e.getAttribute('type') || '').toLowerCase();

  // A form's own properties can be hidden by fields named like them
  // (<input name=elements>): read past those.
  const elementsOf = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get;
  const inputsOf = (f) => (f instanceof HTMLFormElement ? [...elementsOf.call(f)].filter((x) => x.localName === 'input') : []);
  // Does a form of this https page send to plain http? Then it's none of ours.
  function leaks(form) {
    if (!form)
      return false;
    // (every button of its own: form.elements leaves picture buttons out,
    // <input type=image formaction=...>)
    const root = Node.prototype.getRootNode.call(form);
    const buttons = [...root.querySelectorAll('[formaction]')].filter((x) => x.form === form);
    for (const [e, name] of [[form, 'action'], ...buttons.map((x) => [x, 'formaction'])]) {
      const a = Element.prototype.getAttribute.call(e, name);
      let u = null;
      try { u = a && new URL(a, document.baseURI); } catch (err) { /* sends nowhere */ }
      if (u && u.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/.test(u.hostname))
        return true;
    }
    return false;
  }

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
      if (r === document || r.host.isConnected)
        all.push(...Array.prototype.slice.call(r.querySelectorAll('input'), 0, 500));
    const secret = (e) => type(e) === 'password' && usable(e);
    // A first page that asks for the name only and doesn't mark it as one, but
    // has the password's field there already, out of sight (Netflix).
    const hint = (e) => TEXT.test(type(e)) && usable(e) &&
      (has(e, 'email') || /user|login|e-?mail/i.test(`${e.getAttribute('name')} ${e.getAttribute('id')}`)) &&
      !!formOf(e) && all.some((x) => type(x) === 'password' && formOf(x) === formOf(e));
    const hub = near && near.isConnected ? near : all.find(secret) || all.find((e) => has(e, 'username') && usable(e)) || all.find(hint);
    const form = hub ? formOf(hub) : null;
    if (!hub || leaks(form))
      return null;
    const mine = all.filter((e) => formOf(e) === form);
    if (roots.length > 1)
      mine.sort((x, y) => (x === y ? 0 : precedes(x, y) ? -1 : 1));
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
    const before = first ? names.filter((e) => precedes(e, first)) : [];
    const user = names.find((e) => has(e, 'username') && seen(e)) || before.filter(seen).pop() ||
      names.find((e) => has(e, 'username') && e.value) || (first ? null : names.find(hint)) || null;
    if (!first && !(user && (has(user, 'username') || hint(user))))
      return null;
    return { old, fresh, user, kind: old ? 'login' : fresh.length ? 'new' : 'user' };
  }

  function look(again) {
    if (!on)
      return;
    roam();
    const g = group(lastField) || group(null);
    const kind = g ? g.kind : '';
    if (kind !== told || (again === true && kind)) {   // (again: the first message may have come before the page counted as new)
      told = kind;
      ipcRenderer.send('pw:form', { kind, doc });
    }
  }

  // The form is being sent (a tap on a button, Enter, the submit itself).
  function sending(near) {
    roam();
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
    if (!roots.includes(x.getRootNode()))
      roots.push(x.getRootNode());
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
      sending(b.form ? inputsOf(b.form).find((x) => type(x) === 'password') || lastField : lastField);
    setTimeout(look, 600);
    setTimeout(look, 2000);
  }, true);
  addEventListener('keydown', (e) => {
    if (on && e.isTrusted && e.key === 'Enter' && inputOf(e))
      sending(inputOf(e));
  }, true);
  addEventListener('submit', (e) => {
    if (on && e.isTrusted)
      sending(inputsOf(e.target).find((x) => type(x) === 'password' || has(x, 'username')) || lastField);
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
    roam();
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
