// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// kbdfield.js -- the page half of the Sailfish keyboard bridge.
//
// Lipstick gives Chromium's window no on-screen keyboard, so Myoni watches
// which text field has focus and tells the main process, which drives the
// keyboard through sfoshelper (native/sfoshelper/kbd.cpp). Text the keyboard
// commits comes back here and is typed with execCommand, so the page sees
// ordinary input events. From the CEF probe's page script (engine commit
// bde08a9, cefprobe/main.cpp kKbdScript).
//
// Used twice: inlined into preload/page.js (an isolated world in every frame
// of a web page) and loaded by ui/bar.html for the address field. Plain script,
// no modules: defines the global function myoniKbdField.
//
//   const k = myoniKbdField(send)   send(obj) gets {on:1, kind, im, fc?, text?,
//                                   cur?, anc?} | {on:0} | {vp:[w,h]}
//   k.apply(text, isPreedit, replaceStart, replaceLength)
//   k.closed()                      the keyboard was closed on its own side
//   k.show()                        report the focused field now (after a
//                                   programmatic focus, which has no tap)
// Field text is sent only for short plain fields, and never logged.

function myoniKbdField(send) {
  'use strict';
  var shown = false, cur = null, pre = 0, lastTap = 0, sent = '';
  var TYPES = ['text', 'search', 'url', 'email', 'tel', 'number', 'password'];

  function deep(e) {
    while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
    return e;
  }
  function kind(e) {
    if (!e || e.disabled || e.readOnly) return '';
    if (e.isContentEditable) return 'editable';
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
  function report(reopen) {
    var e = deep(document.activeElement), k = kind(e);
    if (k && (shown || reopen || Date.now() - lastTap < 1500)) {
      var o = {on: 1, kind: k, im: (e.getAttribute('inputmode') || '').toLowerCase()};
      if (e !== cur || !shown || reopen) { o.fc = 1; pre = 0; }
      if (pre === 0 && k !== 'editable' && k !== 'email' && k !== 'number' &&
          (e.value || '').length <= 2000) {
        o.text = e.value || ''; o.cur = e.selectionEnd; o.anc = e.selectionStart;
      }
      cur = e; shown = true; emit(o);
    } else if (!k && shown) {
      cur = null; shown = false; pre = 0; emit({on: 0});
    }
  }
  function later(reopen) { setTimeout(function () { report(reopen); }, 0); }

  document.addEventListener('pointerdown', function () { lastTap = Date.now(); }, true);
  // Focus events need page focus, which may wait for Wayland keyboard focus:
  // every tap checks too.
  document.addEventListener('pointerup', function () {
    lastTap = Date.now();
    later(!shown);
  }, true);
  document.addEventListener('focusin', function () { later(false); }, true);
  document.addEventListener('focusout', function () { later(false); }, true);
  document.addEventListener('input', function () { if (shown) later(false); }, true);
  window.addEventListener('resize', function () {
    send({vp: [innerWidth, innerHeight]});
    if (shown && cur && cur.scrollIntoViewIfNeeded)
      setTimeout(function () { if (cur) cur.scrollIntoViewIfNeeded(true); }, 50);
  });

  return {
    apply: function (t, isPre, rs, rl) {
      var e = deep(document.activeElement);
      if (!kind(e)) { pre = 0; return; }
      var del = pre;
      if (!isPre && rl > 0 && rs === -rl) del += rl;
      for (var i = 0; i < del; i++) document.execCommand('delete', false);
      if (t.length) document.execCommand('insertText', false, t);
      pre = isPre ? t.length : 0;
    },
    closed: function () { shown = false; sent = ''; },
    show: function () { lastTap = Date.now(); report(true); },
  };
}
