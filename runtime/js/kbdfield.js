// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// kbdfield.js -- the page half of the Sailfish keyboard bridge (the main
// process's half: Helper in helper.js).
//
// Lipstick gives Chromium's window no on-screen keyboard, so the app watches
// which text field has focus and tells the main process, which drives the
// keyboard through sfoshelper (runtime/native/sfoshelper/kbd.cpp). Text the keyboard
// commits comes back here and is typed with execCommand, so the page sees
// ordinary input events. From the CEF probe's page script (engine commit
// bde08a9, cefprobe/main.cpp kKbdScript).
//
// Plain script, no modules: defines the global function sfeKbdField. An app
// pastes it into its preload (sandboxed preloads can't require files; the
// path is require('electron-sailfish').kbdFieldScript) or loads it in a page
// of its own. Myoni: inlined into preload/page.js (an isolated world in
// every frame of a web page) and preload/pdf.js, and loaded by ui/bar.html
// for the address field (app/shared/kbdfield.js links here).
//
//   const k = sfeKbdField(send)     send(obj) gets {on:1, kind, im, fc?, text?,
//                                   cur?, anc?} | {on:0} | {vp:[w,h]}
//   k.apply(text, isPreedit, replaceStart, replaceLength)
//   k.closed()                      the keyboard was closed on its own side
//   k.key(name)                     a key (runtime/js/helper.js KEYS) in a frame of
//                                   its own process
//   k.show()                        report the focused field now (after a
//                                   programmatic focus, which has no tap)
//   k.moved()                       the app's own caret or selection handles
//                                   moved the caret (their touches reach
//                                   neither the page nor this file): as a tap
// Field text goes to the keyboard as a Qt field's does (never a password's):
// the text around the caret, also in rich-text editors and also while a word
// is being typed (then without that word). Never logged, unless the user
// turned the keyboard trace on (Myoni: main/kbdtrace.js).

function sfeKbdField(send) {
  'use strict';
  var shown = false, cur = null, pre = 0, lastTap = 0, sent = '', tapped = false;
  var preText = '';  // the word being typed, as last put in the field
  var ghost = '';    // apply(): text the keyboard has in its word, the field not
  var TYPES = ['text', 'search', 'url', 'email', 'tel', 'number', 'password'];
  // This frame's copy, for a parent frame's (below). The world's globals
  // are per frame and shared by the frame's parent in the same world.
  try { window.sfeKbdHere = true; } catch (x) { /* none */ }

  // Electron runs no preload in a frame the page writes itself (an iframe
  // without an address, filled with document.write: w3schools' Try it,
  // TinyMCE's and CKEditor's classic editors), so the frame above it, which
  // may reach into it (same origin), looks after its fields: its document
  // gets this copy's listeners (again after a document.open(), which drops
  // them) and the focused field is followed into it.
  var hooked = typeof WeakSet === 'function' ? new WeakSet() : null;
  function bare(f) {
    if (!hooked || !f || (f.tagName !== 'IFRAME' && f.tagName !== 'FRAME')) return null;
    try {
      var w = f.contentWindow;
      if (!w || w.sfeKbdHere) return null;
      var d = w.document;
      if (!d) return null;
      hook(d);
      return d;
    } catch (x) {
      return null;  // another origin: its own preload
    }
  }
  function hook(d) {
    if (hooked.has(d)) return;
    hooked.add(d);
    listen(d);
    try {
      new MutationObserver(function () { listen(d); }).observe(d, {childList: true});
    } catch (x) { /* none */ }
  }
  function deep(e) {
    for (var i = 0; e && i < 8; i++) {
      if (e.shadowRoot && e.shadowRoot.activeElement) { e = e.shadowRoot.activeElement; continue; }
      var d = bare(e);
      if (d && d.activeElement) { e = d.activeElement; continue; }
      break;
    }
    return e;
  }
  function docOf(e) { return (e && e.ownerDocument) || document; }
  // A password's field stays one for the keyboard when the page shows what is
  // in it: "show password" makes it a text field (or puts one in its place),
  // and the keyboard was then sent the password, and learned from it.
  // Known by having been one, by its autocomplete, or by its name.
  var secret = new WeakSet();
  var NAMED = /passw|passphrase|passcode|(^|[^a-z])(pwd?|pin|otp|cvv|cvc)([^a-z]|$)|salasana|l[o\u00f6]senord|contrase|mot.?de.?passe|kennwort|(^|[^a-z])senha/i;
  // One can also be shown before it has ever had the focus (filled in by the
  // password manager, then "show"): every change of a field's type away from
  // password is seen, in the document and in the open shadow roots touched.
  var watched = typeof WeakSet === 'function' ? new WeakSet() : null;
  function watch(root) {
    if (!watched || !root || watched.has(root)) return;
    watched.add(root);
    try {
      new MutationObserver(function (list) {
        for (var i = 0; i < list.length; i++)
          if (/^password$/i.test(list[i].oldValue || '')) secret.add(list[i].target);
      }).observe(root, {subtree: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true});
    } catch (x) { /* none */ }
  }
  function watchPath(ev) {
    var p = ev.composedPath ? ev.composedPath() : [];
    for (var i = 0; i < p.length; i++)
      if (p[i].nodeType === 11) watch(p[i]);
  }
  function hidden(e) {
    try {
      if (secret.has(e)) return true;
      if (e.type === 'password' ||
          /(^|\s)(current-password|new-password|one-time-code|cc-csc)(\s|$)/i.test(e.getAttribute('autocomplete') || '') ||
          NAMED.test(e.getAttribute('name') || '') || NAMED.test(e.id || '')) {
        secret.add(e);
        return true;
      }
    } catch (x) { /* no field */ }
    return false;
  }
  function kind(e) {
    if (!e || e.disabled || e.readOnly) return '';
    if (e.isContentEditable || (e === docOf(e).body && docOf(e).designMode === 'on')) return 'editable';
    if (e.tagName === 'TEXTAREA') return 'textarea';
    if (e.tagName === 'INPUT') {
      var t = (e.getAttribute('type') || 'text').toLowerCase();
      return TYPES.indexOf(t) >= 0 ? t : '';
    }
    return '';
  }
  function emit(o) {
    var s = JSON.stringify(o);
    if (s !== sent) { sent = s; send(o); }
  }
  // The field's text around the caret for the keyboard: {text, cur, anc}
  // (the caret at cur), at most BEFORE and AFTER characters around it. null:
  // not known. An editor's: the caret's line of its paragraph, as Qt's.
  var BEFORE = 1000, AFTER = 500;
  function around(e, k) {
    try {
      var t, c, a;
      if (k !== 'editable') {
        if (e.selectionEnd === null || e.selectionEnd === undefined) return null;
        t = e.value || '';
        c = e.selectionEnd;
        a = e.selectionStart;
      } else {
        var root = e.getRootNode(), d = docOf(e);
        var sel = root !== d && root.getSelection ? root.getSelection() : d.getSelection();
        if (!sel || !sel.isCollapsed || !sel.focusNode || !e.contains(sel.focusNode)) return null;
        var n = sel.focusNode, off = sel.focusOffset;
        var b = n.nodeType === 1 ? n : n.parentElement;
        while (b && b !== e && /^(inline|contents)/.test(getComputedStyle(b).display)) b = b.parentElement;
        if (!b || b.textContent.length > 20000) return null;
        var r = d.createRange(), brs = b.querySelectorAll('br');
        if (brs.length > 200) return null;
        r.setStart(n, off);
        r.collapse(true);
        var from = null, to = null;
        for (var i = 0; i < brs.length; i++) {
          var at = Array.prototype.indexOf.call(brs[i].parentNode.childNodes, brs[i]);
          if (r.comparePoint(brs[i].parentNode, at + 1) <= 0) from = brs[i];
          else if (!to) to = brs[i];
        }
        r.selectNodeContents(b);
        if (from) r.setStartAfter(from);
        if (to) r.setEndBefore(to);
        var rest = r.cloneRange();
        r.setEnd(n, off);
        rest.setStart(n, off);
        t = r.toString();
        c = a = t.length;
        // (the space an editor keeps at a line's end is a no-break one)
        t = (t + rest.toString()).replace(/\u00a0/g, ' ');
      }
      var lo = Math.max(0, Math.min(a, c) - BEFORE);
      return {text: t.slice(lo, Math.max(a, c) + AFTER), cur: c - lo, anc: a - lo};
    } catch (x) {
      return null;
    }
  }
  function same(a, b) { return a.toLowerCase() === b.toLowerCase(); }

  function report(reopen) {
    var e = deep(document.activeElement), k = kind(e);
    if (k && (shown || reopen || Date.now() - lastTap < 1500)) {
      var o = {on: 1, kind: k, im: (e.getAttribute('inputmode') || '').toLowerCase()};
      var sec = e.tagName === 'INPUT' && hidden(e);
      // (a code's field with a number pad keeps the pad: no suggestions there)
      if (sec && !/^(numeric|decimal|tel)$/.test(o.im) && k !== 'number' && k !== 'tel') o.kind = 'password';
      // autocapitalize="off"/"none" (Chromium reads both as "none"): no capital
      // letter at the start (user names, the address bar)
      if (e.autocapitalize === 'none') o.ac = 0;
      if (e !== cur || !shown || reopen) { o.fc = 1; pre = 0; ghost = ''; }
      // A tap in the field while a word was being typed: the word is over,
      // the keyboard told so with the new cursor (it went on with its word
      // where the tap put the cursor, over the text there: PC 2026-12-20,
      // "he", a tap at the start, "l" gave "helabc xyzhe")
      else if (tapped && (pre > 0 || ghost)) { o.rs = 1; pre = 0; ghost = ''; }
      tapped = false;
      // (never a password's: the keyboard would hold it, and learn from it)
      // While a word is being typed, the text without it: a Qt field's text
      // has no preedit in it, so it stays the same until the commit. (Left
      // out, the keyboard took the field for empty: every word emptied and
      // refilled its copy, 2026-12-23.) Not if the page changed the word.
      var ar = sec || k === 'email' || k === 'number' || k === 'password' ? null : around(e, k);
      if (ar && pre > 0) {
        if (ar.cur === ar.anc && ar.cur >= pre && same(ar.text.slice(ar.cur - pre, ar.cur), preText)) {
          ar.text = ar.text.slice(0, ar.cur - pre) + ar.text.slice(ar.cur);
          ar.cur = ar.anc = ar.cur - pre;
        } else {
          ar = null;
        }
      }
      if (ar) { o.text = ar.text; o.cur = ar.cur; o.anc = ar.anc; }
      cur = e; shown = true; emit(o);
    } else if (!k && shown) {
      cur = null; shown = false; pre = 0; ghost = ''; emit({on: 0});
    }
  }
  function later(reopen) { setTimeout(function () { report(reopen); }, 0); }

  // (isTrusted: a page's own events are no tap, and open no keyboard)
  function onDown(ev) { if (!ev.isTrusted) return; watchPath(ev); lastTap = Date.now(); }
  // Focus events need page focus, which may wait for Wayland keyboard focus:
  // every tap checks too.
  function onUp(ev) { if (!ev.isTrusted) return; lastTap = Date.now(); tapped = true; later(!shown); }
  function onFocus(ev) { watchPath(ev); later(false); }
  function onInput() { if (shown) later(false); }
  // The caret moved, whoever moved it (the page's scripts too): once it rests.
  var selTimer = 0;
  function onSel() {
    if (!shown || selTimer) return;
    selTimer = setTimeout(function () { selTimer = 0; if (shown) report(false); }, 60);
  }
  // a real key (the keyboard sends keys only with no word being typed)
  function onKey(ev) { if (ev.isTrusted) { pre = 0; ghost = ''; } }
  function listen(d) {
    watch(d);
    d.addEventListener('pointerdown', onDown, true);
    d.addEventListener('pointerup', onUp, true);
    d.addEventListener('focusin', onFocus, true);
    d.addEventListener('focusout', onFocus, true);
    d.addEventListener('input', onInput, true);
    d.addEventListener('keydown', onKey, true);
    d.addEventListener('selectionchange', onSel, true);
  }
  listen(document);
  // A tap into a written frame (above) takes the focus from this window
  // before that frame's document has this copy's listeners: counted as a tap.
  window.addEventListener('blur', function () {
    if (bare(document.activeElement)) { lastTap = Date.now(); later(false); }
  });
  window.addEventListener('resize', function () {
    send({vp: [innerWidth, innerHeight]});
    if (shown && cur && cur.scrollIntoViewIfNeeded)
      setTimeout(function () { if (cur) cur.scrollIntoViewIfNeeded(true); }, 50);
  });

  return {
    // The word being typed (preedit) and the keyboard's replacements (the
    // rl characters before it, rs = -rl: autocorrection, or a finished word
    // taken back for editing by a backspace) go in one edit: the text to
    // replace selected, then typed over, so the page sees one input event a
    // key, not one per character of the word (Stripe's address fields
    // crawled), and nothing is left behind (the word came twice, 2026-12-19:
    // preedit replacements were dropped).
    apply: function (t, isPre, rs, rl) {
      var e = deep(document.activeElement), k = kind(e);
      if (!k) { pre = 0; ghost = ''; return; }
      var del = pre;
      // The keyboard takes words back from its own copy of the text. When
      // that is out of step, it brings back a word that isn't at the caret
      // ("metshoweor shower": a backspace after "met" brought "showe";
      // Android apps on Sailfish have it too, forum 14046). Such a word stays
      // out of the field, now and in the updates that follow (ghost): only
      // what the key did to it is done.
      var g = ghost;
      ghost = '';
      if (g && !(rl > 0)) {
        if (t.indexOf(g) === 0) {
          if (isPre) ghost = g;
          t = t.slice(g.length);
        } else if (isPre && pre === 0 && g.indexOf(t) === 0) {
          del = g.length - t.length;  // backspaces: from what is really there
          ghost = t;
          t = '';
        }
      } else if (rl > 0 && rs === -rl) {
        var ar = isPre ? around(e, k) : null;
        var end0 = ar && ar.cur === ar.anc ? ar.cur - pre : -1;
        var have = end0 >= 0 ? ar.text.slice(Math.max(0, end0 - rl), end0) : null;
        var kept = t.slice(0, rl);
        // (a correction starts as the word it corrects does)
        if (have === null || (have.length === rl && (!kept || same(have.charAt(0), kept.charAt(0))))) {
          del += rl;
        } else if (t.length < rl) {
          del += Math.min(have.length, rl - t.length);
          ghost = t;
          t = '';
        } else {
          ghost = kept;
          t = t.slice(rl);
        }
      }
      var d = docOf(e), done = false;
      if (del > 0) {
        try {
          if (k !== 'editable' && e.setSelectionRange && e.selectionEnd !== null) {
            var end = e.selectionEnd;
            e.setSelectionRange(Math.max(0, end - del), end);
            done = true;
          } else if (k === 'editable') {
            var sel = d.getSelection();
            if (sel && sel.modify) {
              sel.collapseToEnd();
              for (var j = 0; j < del; j++) sel.modify('extend', 'backward', 'character');
              done = true;
            }
          }
        } catch (x) { done = false; }
        if (!done)
          for (var i = 0; i < del; i++) d.execCommand('delete', false);
        else if (!t.length)
          d.execCommand('delete', false);
      }
      if (t.length) d.execCommand('insertText', false, t);
      pre = isPre ? t.length : 0;
      preText = isPre ? t : '';
    },
    // A key (runtime/js/helper.js KEYS names) for a frame whose process the main
    // process's key events don't reach (a cross-site iframe): untrusted
    // keydown/keypress/keyup for the page's scripts, and unless the page
    // cancels the keydown, what the key does in the field.
    key: function (name) {
      var e = deep(document.activeElement), k = kind(e);
      if (!k) return;
      var CODES = {Backspace: 8, Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36,
                   ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46};
      var key = name === 'Return' ? 'Enter' : /^(Left|Right|Up|Down)$/.test(name) ? 'Arrow' + name : name;
      if (!CODES[key]) return;
      var init = function () {
        return {key: key, code: key, keyCode: CODES[key], which: CODES[key],
                bubbles: true, cancelable: true, composed: true};
      };
      pre = 0;
      ghost = '';
      var go = e.dispatchEvent(new KeyboardEvent('keydown', init()));
      if (go && key === 'Enter')
        go = e.dispatchEvent(new KeyboardEvent('keypress', Object.assign(init(), {charCode: 13})));
      if (go) {
        var ml = k === 'textarea' || k === 'editable', sel = docOf(e).getSelection();
        var plain = !ml && e.setSelectionRange && /^(text|search|url|tel|password)$/.test(k);
        if (key === 'Backspace') docOf(e).execCommand('delete', false);
        else if (key === 'Delete') docOf(e).execCommand('forwardDelete', false);
        else if (key === 'Enter' && k === 'textarea') docOf(e).execCommand('insertLineBreak', false);
        else if (key === 'Enter' && k === 'editable') docOf(e).execCommand('insertParagraph', false);
        else if (key === 'Enter' && e.form) { try { e.form.requestSubmit(); } catch (x) { /* no */ } }
        else if (plain || (k === 'textarea' && /^(ArrowLeft|ArrowRight|Home|End)$/.test(key))) {
          var n = e.value.length, a = e.selectionStart, b = e.selectionEnd, p = b;
          if (key === 'ArrowLeft') p = a === b ? Math.max(0, a - 1) : a;
          else if (key === 'ArrowRight') p = a === b ? Math.min(n, b + 1) : b;
          else if (key === 'Home') p = k === 'textarea' ? e.value.lastIndexOf('\n', a - 1) + 1 : 0;
          else if (key === 'End') { p = k === 'textarea' ? e.value.indexOf('\n', b) : n; if (p < 0) p = n; }
          if (p !== b || a !== b) e.setSelectionRange(p, p);
        } else if (sel && sel.modify && (k === 'editable' || k === 'textarea')) {
          var how = {ArrowLeft: ['backward', 'character'], ArrowRight: ['forward', 'character'],
                     ArrowUp: ['backward', 'line'], ArrowDown: ['forward', 'line'],
                     Home: ['backward', 'lineboundary'], End: ['forward', 'lineboundary']}[key];
          if (how) sel.modify('move', how[0], how[1]);
        }
      }
      e.dispatchEvent(new KeyboardEvent('keyup', init()));
      later(false);
    },
    closed: function () { shown = false; sent = ''; ghost = ''; },
    // The keyboard took room (main/index.js): this frame's field into sight
    // (scrolling into view goes on up through the frames above it).
    reveal: function () {
      var e = cur || deep(document.activeElement);
      if (e && kind(e) && e.scrollIntoViewIfNeeded) e.scrollIntoViewIfNeeded(true);
    },
    show: function () { lastTap = Date.now(); report(true); },
    // (what a tap's pointerup does above: the keyboard gets the new cursor,
    // and a word being typed is over)
    moved: function () { lastTap = Date.now(); tapped = true; later(!shown); },
  };
}
