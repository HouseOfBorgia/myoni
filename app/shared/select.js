// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// select.js -- text selection, its handles and the caret, Sailfish's way;
// included in preload/page.js, preload/written.js, preload/pdf.js and
// preload/bar.js (tools/gen-preload.py).
// Uses: ipcRenderer, pcfg, isTop, h and styleInto (shared/dom.js); and
// selFieldsOnly if defined (the bar: only its text fields, never its other
// text, no link menu); selCaretMoved() if defined (tells the keyboard
// bridge, kbdTell below).
const FIELDS_ONLY = typeof selFieldsOnly !== 'undefined' && !!selFieldsOnly;

// ---- selecting text, Sailfish's way: a finger held on text selects the
// word under it; held on, its line, then its paragraph, then all of the
// page (in a text field: the word, the line (a one-line field: all of it),
// the paragraph, all). Letting go copies the selection: the bar then says
// "Copied to clipboard" and offers Call (a phone number), Share, Search and
// Clear, as Sailfish Browser does (main/index.js page:copy). A move past
// the slop before the word comes is a scroll or a swipe: nothing selected.
// The tap that would follow the hold (a link under the finger) is eaten.
// The selection's ends get Sailfish Browser's handles (the theme's
// icon-m-textselection-start/end, beside the ends, level with the text);
// dragging one moves that end, with Silica's zoom: the page grows 2x around
// the finger, the end sits above it (TextBase.qml: _contentScale, the
// origin a little below the text, following the finger sideways and
// stepping a line at a time past the window's top or bottom). Let go, the
// new selection is copied.
// Chromium's own touch selection stays out: its long press (500 ms on
// Linux) would select the word itself, with its handles (tiny at Myoni's
// zoom) and its "Copy ..." bubble, which then followed Myoni's selection.
// A selectstart cancelled while a finger is down stops that (Blink leaves
// the selection alone then); Myoni's own selections (Selection API,
// setSelectionRange) don't fire selectstart. Taps still place the caret:
// their mousedown comes after the finger is up.
const SEL_MS = [550, 1300, 2050, 2800];
const SEL_SLOP = 8;   // CSS px
// field: the text field of this hold; selField: that of the copied selection
const hold = { id: null, x: 0, y: 0, stage: 0, timers: [], at: null, field: null, selField: null, eat: 0, copied: '', shown: false, ctx: false };
let fingers = 0;
addEventListener('selectstart', (e) => {
  if (fingers > 0)
    e.preventDefault();
}, true);
// A field's selectstart stays inside the field (Blink: dispatched in its
// user-agent shadow tree), so a double tap in one selected its word with
// Chromium's tiny handles and Cut/Copy/Paste menu (operator
// 2026-12-19: email and password fields, Stripe's frames): the second tap's
// mousedown (detail 2: a double tap) is cancelled in fields, so the caret
// stays where the first tap put it. Myoni's own hold selects there instead.
// A tap in a field that holds a selection (Myoni's, after a hold) is
// Blink's "tap inside the selection": Chromium's handles on it and its
// Cut/Copy/Paste menu (operator 2026-12-20: "a second tap brings
// Chromium's handles and controls", Stripe, odeon). As in Silica, the
// selection goes and the caret goes where the finger was, put there from
// here, so with no handles. (Not the tap that ends a hold: hold.eat.
// Email and number fields have no offsets: left to Blink.) A tap on selected
// page text lets go of the selection.
addEventListener('mousedown', (e) => {
  if (!e.isTrusted || Date.now() - hold.eat < 700)
    return;
  const p = e.composedPath()[0];
  const el = p && p.nodeType === 1 ? p : p && p.parentElement;
  if (!el || !el.closest)
    return;
  const field = el.closest('input, textarea');
  const editable = !field && el.isContentEditable;
  if (!field && !editable) {
    // Page text: a tap on the selection was Blink's "tap inside the
    // selection" too (Chromium's handles, at times its menu: operator
    // 2026-12-20). As a tap beside it, and in Silica, it lets go of it.
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount)
      return;
    let inside = false;
    try {
      for (const q of sel.getRangeAt(0).getClientRects())
        if (e.clientX >= q.left && e.clientX <= q.right && e.clientY >= q.top && e.clientY <= q.bottom)
          inside = true;
    } catch (err) { /* no rects */ }
    if (!inside)
      return;
    e.preventDefault();
    sel.removeAllRanges();
    return;
  }
  if (e.detail >= 2) {
    e.preventDefault();
    return;
  }
  let act = document.activeElement;
  while (act && act.shadowRoot && act.shadowRoot.activeElement)
    act = act.shadowRoot.activeElement;
  if (field) {
    if (act !== field)
      return;
    let a, b;
    try {
      a = field.selectionStart;
      b = field.selectionEnd;
    } catch (err) {
      return;
    }
    if (a === null || b === null || a === b)
      return;
    e.preventDefault();
    const c = caretAt(e.clientX, e.clientY);
    const off = c && c.node === field ? c.off : b;
    try { field.setSelectionRange(off, off); } catch (err) { /* left as it is */ }
    return;
  }
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !act || !(act === el || act.contains(el)))
    return;
  e.preventDefault();
  const c = caretAt(e.clientX, e.clientY);
  try {
    if (c && act.contains(c.node))
      sel.collapse(c.node, c.off);
    else
      sel.collapseToEnd();
  } catch (err) { /* left as it is */ }
}, true);
// Chromium's own selection handles in fields. Blink marks any selection a
// touch made in an editable place as one with handles (a long press before
// Myoni's hold; a tap inside Myoni's selection), and Chromium shows its
// tiny pair and its Cut/Copy/Paste menu for those. A field's selectstart
// never leaves the field, so that can't be cancelled (operator 2026-12-19).
// A selection set from script has no handles (Blink: SetSelectionOptions
// ShouldShowHandle false), and setting the same one again takes them away,
// menu and all: a touch-made range in a text field or textarea is set again
// (Myoni's hold goes on from it), in a password field it becomes
// a caret at its end (never selected). A touch-made caret is set again too:
// Chromium's caret handle (tiny, its menu on a tap on it, no magnifier on
// Linux: operator 2026-12-20) gives way to Myoni's, Silica's, caret drag
// (the caret's touch area, below); in contenteditable places the same with
// the document's selection. Email and number fields have no
// setSelectionRange, and the document's selection (collapseToEnd) took the
// caret out of odeon.co.uk's email field: left alone, with Chromium's handle.
// Only while a finger is down or just after (a touch's doing).
let touchEnded = 0;
let plainBusy = false;
for (const type of ['touchend', 'touchcancel'])
  addEventListener(type, (e) => { if (e.isTrusted) touchEnded = Date.now(); }, { capture: true, passive: true });
function plainSelection() {
  if (plainBusy || (fingers === 0 && Date.now() - touchEnded > 800))
    return;
  let f = document.activeElement;
  while (f && f.shadowRoot && f.shadowRoot.activeElement)
    f = f.shadowRoot.activeElement;
  if (f && f.isContentEditable && f.tagName !== 'INPUT' && f.tagName !== 'TEXTAREA') {
    const sel = getSelection();
    if (sel && sel.rangeCount && sel.isCollapsed && sel.focusNode && f.contains(sel.focusNode)) {
      plainBusy = true;
      try { sel.collapse(sel.focusNode, sel.focusOffset); } catch (err) { /* left as it is */ }
      plainBusy = false;
    }
    return;
  }
  if (!f || (f.tagName !== 'INPUT' && f.tagName !== 'TEXTAREA'))
    return;
  // a hold selecting page text while a field has the focus: that selection
  // isn't the field's (setting the field's again took it away: no selection)
  if (hold.stage && !hold.field)
    return;
  const password = String(f.type).toLowerCase() === 'password';
  if (f.tagName === 'INPUT' && !password && !/^(text|search|url|tel)$/i.test(f.type || 'text'))
    return;
  let s, e, dir;
  try {
    s = f.selectionStart;
    e = f.selectionEnd;
    dir = f.selectionDirection || 'none';
  } catch (err) {
    return;
  }
  if (s === null || e === null)
    return;
  plainBusy = true;
  try {
    if (password || s === e)
      f.setSelectionRange(e, e);
    else
      f.setSelectionRange(s, e, dir);
  } catch (err) { /* left as it is */ }
  plainBusy = false;
}
// (selectionchange: at the field, or at the document; seen here either way)
addEventListener('selectionchange', plainSelection, true);
function holdStop() {
  for (const t of hold.timers)
    clearTimeout(t);
  hold.timers = [];
}
function textField(el) {
  const f = el && el.closest ? el.closest('input, textarea') : null;
  if (!f || f.disabled)
    return null;
  // (setSelectionRange works in these; email and number fields throw)
  return f.tagName === 'TEXTAREA' || /^(text|search|url|tel)$/i.test(f.type || 'text') ? f : null;
}
// The open shadow roots around the focused element and under a point: a
// field or text in one (Reddit's search box: a textarea some shadow roots
// deep) is found only when caretPositionFromPoint is given them; else it
// answers the outermost host, and the caret never moved there (operator
// 2026-12-22).
function shadowRootsAt(x, y) {
  const out = [];
  let f = document.activeElement;
  while (f && f.shadowRoot && f.shadowRoot.activeElement)
    f = f.shadowRoot.activeElement;
  for (let r = f && f.getRootNode(), i = 0; r && r !== document && r.host && i < 16; r = r.host.getRootNode(), i++)
    out.push(r);
  let root = document;
  for (let i = 0; i < 12; i++) {
    let el = null;
    try { el = root.elementFromPoint(x, y); } catch (e) { /* none */ }
    if (!el || !el.shadowRoot || el.shadowRoot === root)
      break;
    root = el.shadowRoot;
    if (!out.includes(root))
      out.push(root);
  }
  return out;
}
function caretAt(x, y) {
  // (through the caret's touch area, which takes touches: below)
  const g = sh.grip;
  if (g)
    g.style.pointerEvents = 'none';
  try {
    if (document.caretPositionFromPoint) {
      const roots = shadowRootsAt(x, y);
      const p = roots.length ? document.caretPositionFromPoint(x, y, { shadowRoots: roots }) : document.caretPositionFromPoint(x, y);
      return p && p.offsetNode ? { node: p.offsetNode, off: p.offset } : null;
    }
    const r = document.caretRangeFromPoint && document.caretRangeFromPoint(x, y);
    return r ? { node: r.startContainer, off: r.startOffset } : null;
  } finally {
    if (g)
      g.style.pointerEvents = '';
  }
}
// A point for caretAt in a field: on its text. A point in the padding above
// or below a field's text answers the text's start or end, so a caret drag
// whose finger slipped above or below the field jumped there (the address
// field and GitHub's search field: to the end, operator 2026-12-22; Google's
// box, a textarea with no padding there, kept following). A one-line field:
// the middle of its line (fieldBox puts the line there); a textarea: inside
// its padding. Sideways inside the border, as before (beyond the text's
// end: the end; before its start: the start).
function intoField(f, x, y) {
  const fr = f.getBoundingClientRect();
  const cx = Math.max(fr.left + 1, Math.min(fr.right - 1, x));
  if (f.tagName !== 'TEXTAREA')
    return { x: cx, y: fr.top + fr.height / 2 };
  // (computed sizes are layout px: the drag's zoom times them)
  const cs = getComputedStyle(f), k = f.offsetHeight ? fr.height / f.offsetHeight : 1;
  const top = fr.top + ((parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.paddingTop) || 0)) * k;
  const bottom = fr.bottom - ((parseFloat(cs.borderBottomWidth) || 0) + (parseFloat(cs.paddingBottom) || 0)) * k;
  if (bottom - top <= 2)
    return { x: cx, y: (top + bottom) / 2 };
  // not under the last line either (a short text in a tall box: the room
  // below it answers the end too), its middle at most, as a Silica TextArea
  // puts the cursor on the last line under the finger's x
  let hi = bottom - 1;
  if (sh.root) {
    const e = fieldBox(f, (f.value || '').length);
    hi = Math.max(top + 1, Math.min(hi, e.top + e.h / 2));
  }
  return { x: cx, y: Math.max(top + 1, Math.min(hi, y)) };
}
// The finger on a character of the text (not beside it, on blank page).
function overText(node, off, x, y) {
  const len = node.data.length;
  const r = document.createRange();
  for (const [a, b] of [[off, off + 1], [off - 1, off]]) {
    if (a < 0 || b > len)
      continue;
    r.setStart(node, a);
    r.setEnd(node, b);
    for (const q of r.getClientRects()) {
      if (x >= q.left - 6 && x <= q.right + 6 && y >= q.top - 6 && y <= q.bottom + 6)
        return true;
    }
  }
  return false;
}
function unselectable(node) {
  const el = node.parentElement;
  if (!el)
    return true;
  const cs = getComputedStyle(el);
  return (cs.userSelect || cs.webkitUserSelect) === 'none';
}
// [start, end) of the word at off in text: on a space, the word before it.
function wordAround(text, off) {
  let prev = null;
  for (const g of new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)) {
    const end = g.index + g.segment.length;
    if (off < end || end === text.length) {
      if (g.isWordLike || /\S/.test(g.segment))
        return [g.index, end];
      return prev ? [prev.index, prev.index + prev.segment.length] : [off, off];
    }
    if (g.isWordLike)
      prev = g;
  }
  return [off, off];
}
function fieldRange(f, stage, off) {
  const v = f.value || '', multi = f.tagName === 'TEXTAREA';
  off = Math.max(0, Math.min(off, v.length));
  if (stage === 1)
    return wordAround(v, off);
  if (stage === 2 && multi) {
    const a = v.lastIndexOf('\n', off - 1) + 1, b = v.indexOf('\n', off);
    return [a, b < 0 ? v.length : b];
  }
  if (stage === 3 && multi) {
    const gap = [...v.slice(0, off).matchAll(/\n\s*\n/g)].pop();
    const m = /\n\s*\n/.exec(v.slice(off));
    return [gap ? gap.index + gap[0].length : 0, m ? off + m.index : v.length];
  }
  return [0, v.length];
}
function selectStage(n) {
  const a = hold.at;
  if (hold.field) {
    const f = hold.field;
    const [s, e] = fieldRange(f, n, a.off);
    if (e <= s)
      return false;
    try {
      if (document.activeElement !== f)
        f.focus({ preventScroll: true });
      f.setSelectionRange(s, e);
    } catch (err) {
      return false;
    }
    return true;
  }
  const sel = getSelection();
  if (n === 1) {
    const [s, e] = wordAround(a.node.data, a.off);
    if (e <= s)
      return false;
    const r = document.createRange();
    r.setStart(a.node, s);
    r.setEnd(a.node, e);
    sel.removeAllRanges();
    sel.addRange(r);
  } else if (n === 4) {
    sel.selectAllChildren(document.body || document.documentElement);
  } else {
    const unit = n === 2 ? 'lineboundary' : 'paragraphboundary';
    sel.collapse(a.node, a.off);
    sel.modify('move', 'backward', unit);
    sel.modify('extend', 'forward', unit);
  }
  return !sel.isCollapsed;
}
// ---- a finger held on a link or an image: Sailfish's link menu instead
// (sailfish-components-webview ContextMenu: open in a new tab, share, copy,
// save; the bar shows it, main/index.js page:context). A link wins over its
// text; an image only where the finger isn't on text (a picture behind a
// paragraph stays the paragraph's). Pages' overlays (a transparent layer
// over a picture, shadow roots) are looked through.
// (Hit tests within a budget: Reddit's components nest shadow roots many
// deep, and searching each from each cost seconds there (M4.12.1).)
function deepStack(x, y, root, depth, budget = { n: 24 }) {
  const out = [];
  let els = [];
  if (budget.n-- <= 0)
    return out;
  try { els = root.elementsFromPoint(x, y); } catch (e) { /* none */ }
  for (const el of els.slice(0, 12)) {
    if (el.shadowRoot && depth < 6 && budget.n > 0) {
      for (const inner of deepStack(x, y, el.shadowRoot, depth + 1, budget))
        if (!out.includes(inner))
          out.push(inner);
    }
    if (!out.includes(el))
      out.push(el);
  }
  return out;
}
// closest() across shadow roots
function composedClosest(el, sel) {
  for (let n = el; n; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
    if (n.matches && n.matches(sel))
      return n;
  }
  return null;
}
const oneLine = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
function imageIn(stack) {
  for (const el of stack.slice(0, 8)) {
    if (el.tagName === 'IMG') {
      const src = el.currentSrc || el.src || '';
      if (/^(https?|data):/i.test(src) && src.length < 2000000)
        return { src, alt: oneLine(el.alt || el.title, 300) };
    }
  }
  return null;
}
function contextAt(x, y, onText) {
  const stack = deepStack(x, y, document, 0);
  if (!stack.length)
    return null;
  const a = composedClosest(stack[0], 'a[href], area[href]');
  let link = null;
  if (a && typeof a.href === 'string' && !/^javascript:/i.test(a.href) && a.href.length < 100000)
    link = { href: a.href, text: oneLine(a.innerText || a.title || a.getAttribute('aria-label'), 300) };
  // an image inside the link (or anywhere under the finger, off text)
  let image = imageIn(stack);
  if (image && link && !a.contains(stack.find((el) => el.tagName === 'IMG')))
    image = null;
  if (!link && (onText || !image))
    return null;
  return { link: link ? link.href : '', text: link ? link.text : '', image: image ? image.src : '', alt: image ? image.alt : '' };
}
function holdStage(n) {
  if (hold.id === null)
    return;
  if (n === 1) {
    const c = caretAt(hold.x, hold.y);
    const onText = !!(c && c.node.nodeType === 3 && overText(c.node, c.off, hold.x, hold.y) && !unselectable(c.node));
    const ctx = hold.field ? null : contextAt(hold.x, hold.y, onText);
    if (ctx) {
      holdStop();
      hold.ctx = true;
      ipcRenderer.send('page:context', ctx);
      return;
    }
    if (hold.field) {
      hold.at = { off: c && c.node === hold.field ? c.off : (hold.field.selectionStart | 0) };
    } else if (onText) {
      hold.at = c;
    } else {
      holdStop();
      return;
    }
  }
  if (hold.at && selectStage(n)) {
    hold.stage = n;
    ipcRenderer.send('page:buzz');   // (as Silica's text: each time more is selected)
    handlesFor(hold.field);
  } else if (n === 1) {
    holdStop();
  }
}
function selText(f) {
  if (f && document.activeElement === f)
    return (f.value || '').slice(f.selectionStart | 0, f.selectionEnd | 0);
  return String(getSelection() || '');
}
function selCopy(f) {
  const text = selText(f);
  if (!text.trim())
    return;
  hold.selField = f;
  hold.copied = text;
  hold.shown = true;
  ipcRenderer.send('page:copy', { text: text.slice(0, 200000) });
}
// a touch on the handles is theirs (sh: the handles' host, retargeted)
const onHandles = (e) => !!sh.host && e.target === sh.host;
// (isTrusted, here and below: a page's own events are no finger. They
// selected and copied its text over what the user had copied, and moved the
// handles; audit, 2026-12-26.)
addEventListener('touchstart', (e) => {
  if (!e.isTrusted)
    return;
  fingers = e.touches.length;
  holdStop();
  // (the touched element itself, inside open shadow roots: e.target is
  // their outermost host here)
  const p0 = e.composedPath()[0];
  const field = textField(p0 && p0.nodeType === 1 ? p0 : p0 && p0.parentElement);
  if (e.touches.length !== 1 || onHandles(e) || (FIELDS_ONLY && !field)) {
    hold.id = null;
    return;
  }
  holdBegin(e.touches[0], field);
}, { capture: true, passive: true });
// (also from the caret's touch area: a hold there selects as anywhere)
function holdBegin(t, field) {
  holdStop();
  hold.id = t.identifier;
  hold.x = t.clientX;
  hold.y = t.clientY;
  hold.stage = 0;
  hold.at = null;
  hold.ctx = false;
  hold.field = field;
  SEL_MS.forEach((ms, i) => hold.timers.push(setTimeout(() => holdStage(i + 1), ms)));
}
addEventListener('touchmove', (e) => {
  if (!e.isTrusted || hold.id === null || !hold.timers.length)
    return;
  const t = [...e.touches].find((x) => x.identifier === hold.id);
  if (t && Math.hypot(t.clientX - hold.x, t.clientY - hold.y) > SEL_SLOP)
    holdStop();   // a scroll; or, once selecting, no further stages
}, { capture: true, passive: true });
function holdEnd(e) {
  if (!e.isTrusted)
    return;
  fingers = e.touches.length;
  holdStop();
  if (hold.id === null)
    return;
  hold.id = null;
  if (hold.ctx) {
    // the menu is up: the tap that ends the hold opens nothing
    hold.ctx = false;
    hold.eat = Date.now();
    return;
  }
  if (e.type !== 'touchend')
    return;
  if (hold.stage) {
    hold.eat = Date.now();
    selCopy(hold.field);
  }
  hold.stage = 0;
}
addEventListener('touchend', holdEnd, { capture: true, passive: true });
addEventListener('touchcancel', holdEnd, { capture: true, passive: true });
// (its mousedown too: that would put the caret there, the selection gone)
for (const type of ['mousedown', 'mouseup', 'click']) {
  addEventListener(type, (e) => {
    if (Date.now() - hold.eat < 700) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}
document.addEventListener('selectionchange', () => {
  if (!selText(sh.field) && !sh.drag) {
    handlesOff();
    if (hold.shown) {
      hold.shown = false;
      ipcRenderer.send('page:sel-gone');
    }
  } else if (sh.host) {
    handlesPlace();
  }
});
ipcRenderer.on('page:sel-clear', () => {
  hold.shown = false;
  const f = hold.selField;
  if (f && document.activeElement === f) {
    try { f.setSelectionRange(f.selectionEnd, f.selectionEnd); } catch (err) { /* gone */ }
  }
  getSelection().removeAllRanges();
  handlesOff();
});

// The handles: a closed shadow root on the page's <html>, placed in the
// page's own coordinates (so they scroll, and zoom, with it).
const sh = { host: null, root: null, h: [null, null], field: null, ends: null, drag: null, zoom: null, raf: 0, off: 0, route: null,
  fix: 1, measures: 0, measureLogged: false, grip: null, gripOn: false, gripT: null, gripRaf: 0,
  caret: null, caretOn: false, caretF: null, caretOwn: false, caretCol: '', caretPrev: null, caretKey: '', caretAnim: null };
const ZOOM = 2;
// CSS px per Silica unit at this page's zoom (pcfg.ratio: the theme's pixel
// ratio; Chromium's devicePixelRatio is the page zoom here), times the pinch
// (Stripe's checkout frame got handles about four times too big on the
// phone, 2026-12-19, and bigger still without the pinch: what frames see
// is in the log's "[handles] frame:" lines; to be sized from those)
const selUnit = () => (pcfg.ratio || 1.25) / (devicePixelRatio || 1) / ((window.visualViewport && visualViewport.scale) || 1);
let handlesLogged = false;
let handleImgs = null;
function handleImages() {
  if (handleImgs)
    return handleImgs;
  handleImgs = [null, null];
  ['icon-m-textselection-start', 'icon-m-textselection-end'].forEach((name, i) => {
    let png = null;
    try { png = ipcRenderer.sendSync('page:image', name); } catch (e) { /* none */ }
    if (!png)
      return;
    // decoded here, drawn on a canvas: a page's CSP may refuse data: images
    const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
    handleImgs[i] = createImageBitmap(new Blob([bytes], { type: 'image/png' })).catch(() => null);
  });
  return handleImgs;
}
// The handles' container, which the zoom also goes on: <html>, or the
// nearest fixed element the field or text is in.
// - a top-layer element (a modal dialog, a popover, a fullscreen element)
//   is drawn over all of <html>, Myoni's handles and caret too, and takes
//   their touches (search.brave.com's search box is in a modal dialog: the
//   caret could not be dragged there, operator 2026-12-22);
// - any fixed element is placed against <html> once <html> is zoomed (a
//   transformed element holds its fixed children), so it jumped by the
//   page's size and scroll: Reddit's search box went 800 px up at the
//   zoom's start (its full-screen fixed layer, centred, then centred in
//   <html>'s 52 px) and the finger was never over its text (operator
//   2026-12-22: "it jumps to results when I try to move it").
// Up the tree as drawn: a slotted element's box is its slot's (Reddit's
// layer is in a shadow root its search box is slotted into).
function zoomBoxOf(node) {
  for (let n = node; n; n = n.assignedSlot || n.parentNode || n.host) {
    if (n.nodeType !== 1 || n === document.documentElement)
      continue;
    try {
      if (n.matches(':modal, :popover-open, :fullscreen') || getComputedStyle(n).position === 'fixed')
        return n;
    } catch (e) { /* an older engine */ }
  }
  return null;
}
function handlesHost(near) {
  const de = document.documentElement;
  if (!de)
    return false;
  const into = (near && zoomBoxOf(near)) || de;
  if (sh.host && sh.host.isConnected) {
    // (moved where the field is; never in a drag, the zoom on the old place)
    if (sh.host.parentNode !== into && !sh.drag && !sh.zoom)
      into.appendChild(sh.host);
    return true;
  }
  const host = document.createElement('myoni-selection');
  host.style.cssText = 'all:initial!important;display:block!important;position:absolute!important;left:0!important;top:0!important;' +
    'width:0!important;height:0!important;overflow:visible!important;z-index:2147483647!important;pointer-events:none!important';
  const root = host.attachShadow({ mode: 'closed' });
  styleInto(root, '.h{position:absolute;left:0;top:0;pointer-events:auto;touch-action:none;opacity:0;transition:opacity .2s}' +
    '.on .h{opacity:1}.drag .h{pointer-events:none}' +
    '.g{position:absolute;left:0;top:0;display:none;pointer-events:auto;touch-action:none}.drag .g{pointer-events:none}' +
    '.c{position:absolute;left:0;top:0;display:none;pointer-events:none}' +
    '.h canvas{display:block;width:100%;height:100%}' +
    // without the theme (a PC): the teardrop drawn
    '.h.css{background:linear-gradient(to bottom left,#05c0e4,#1d9bff);border-radius:50% 0 50% 50%}' +
    '.h.css.e{background:linear-gradient(to bottom right,#06c0e4,#1d9bff);border-radius:0 50% 50% 50%}' +
    '.m{position:absolute;left:0;top:0;visibility:hidden;white-space:pre;overflow:hidden}');
  const box = document.createElement('div');
  root.append(box);
  const imgs = handleImages();
  for (let i = 0; i < 2; i++) {
    const d = document.createElement('div');
    d.className = i ? 'h e css' : 'h css';
    if (imgs[i]) {
      imgs[i].then((bm) => {
        if (!bm)
          return;
        const c = document.createElement('canvas');
        c.width = bm.width;
        c.height = bm.height;
        c.getContext('2d').drawImage(bm, 0, 0);
        // (its size in the box set here as well: a style property is
        // never a CSP's to block)
        c.style.cssText = 'display:block;width:100%;height:100%';
        d.classList.remove('css');
        d.appendChild(c);
      });
    }
    d.addEventListener('touchstart', (e) => grabStart(e, i), { passive: false });
    d.addEventListener('touchmove', grabMove, { passive: false });
    d.addEventListener('touchend', grabEnd, { passive: false });
    d.addEventListener('touchcancel', grabEnd, { passive: false });
    box.appendChild(d);
    sh.h[i] = d;
  }
  const g = document.createElement('div');
  g.className = 'g';
  g.addEventListener('touchstart', gripStart, { passive: false });
  g.addEventListener('touchmove', gripMove, { passive: false });
  g.addEventListener('touchend', gripEnd, { passive: false });
  g.addEventListener('touchcancel', gripEnd, { passive: false });
  box.appendChild(g);
  sh.grip = g;
  sh.gripOn = false;
  const c = document.createElement('div');
  c.className = 'c';
  box.appendChild(c);
  sh.caret = c;
  sh.caretOn = false;
  sh.caretAnim = null;
  sh.caretKey = '';
  sh.box = box;
  into.appendChild(host);
  sh.host = host;
  sh.root = root;
  return true;
}
// The keyboard learns where the caret went. Touches on the handles and the
// caret's touch area stop at the router below, before the keyboard bridge's
// own listeners (shared/kbdfield.js reports its field at a pointerup), so
// after a drag or a tap there the bridge is told from here: selCaretMoved,
// given by the file this is included in (page.js, pdf.js: the bridge in the
// same world; written.js: the parent frame's, through its kit; bar.js: an
// event for the bar page's own). Untold, the keyboard went on from where the
// caret had been, and with word prediction a backspace took back the word
// there ("meteor shower", the caret dragged into "meteor", a backspace:
// "metshoweor shower", operator 2026-12-22).
function kbdTell() {
  try {
    if (typeof selCaretMoved === 'function')
      selCaretMoved();
  } catch (e) { /* no keyboard bridge here */ }
}
// Touches on Myoni's handles and the caret's touch area are Myoni's alone:
// the page never sees them, as an app never sees Silica's (search.brave.com
// closed its search dialog on such a touch, taken for one outside its box:
// operator 2026-12-22). The preload's window listeners come before any of
// the page's, so the events stop here, and go to the handle or the touch
// area from here (sh.route: 0, 1 a handle, 2 the touch area). Mouse and
// pointer events for them stop here as well.
for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel', 'pointerdown', 'pointermove', 'pointerup',
  'pointercancel', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'gotpointercapture', 'lostpointercapture',
  'mousedown', 'mousemove', 'mouseup', 'mouseover', 'mouseout', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
  addEventListener(type, (e) => {
    if (!e.isTrusted || !sh.host || e.target !== sh.host)
      return;
    e.stopImmediatePropagation();
    if (type === 'touchstart') {
      const t = e.changedTouches[0];
      let el = null;
      try { el = t && sh.root.elementFromPoint(t.clientX, t.clientY); } catch (err) { /* none */ }
      const hd = el && el.closest ? el.closest('.h') : null;
      sh.route = el === sh.grip ? 2 : hd === sh.h[0] ? 0 : hd === sh.h[1] ? 1 : null;
      if (sh.route === 2)
        gripStart(e);
      else if (sh.route !== null)
        grabStart(e, sh.route);
      else if (e.cancelable)
        e.preventDefault();
    } else if (type.startsWith('touch')) {
      const r = sh.route;
      if (r === 2)
        (type === 'touchmove' ? gripMove : gripEnd)(e);
      else if (r === 0 || r === 1)
        (type === 'touchmove' ? grabMove : grabEnd)(e);
      else if (e.cancelable)
        e.preventDefault();
      if (type !== 'touchmove' && !e.touches.length)
        sh.route = null;
    } else if (e.cancelable && (type === 'mousedown' || type === 'click' || type === 'contextmenu')) {
      e.preventDefault();
    }
  }, { capture: true, passive: false });
}
function handlesFor(field) {
  sh.field = field || null;
  // what a frame's handles were sized from, once a frame (main/index.js
  // page:raf, [handles] lines)
  if (!isTop && !handlesLogged) {
    handlesLogged = true;
    try {
      ipcRenderer.send('page:raf', `[handles] frame: dpr=${devicePixelRatio} vv=${window.visualViewport ? visualViewport.scale : '-'} ` +
        `ratio=${pcfg.ratio || '-'} size=${(48 * selUnit()).toFixed(1)} css px, ${innerWidth}x${innerHeight}`);
    } catch (e) { /* none */ }
  }
  clearTimeout(sh.off);
  const sel = getSelection();
  if (!handlesHost(field || (sel && sel.anchorNode)))
    return;
  handlesPlace();
  requestAnimationFrame(() => sh.box && sh.box.classList.add('on'));
}
function handlesOff() {
  if (!sh.host || sh.drag)
    return;
  sh.box.classList.remove('on');
  sh.field = null;
  sh.ends = null;
  clearTimeout(sh.off);
  sh.off = setTimeout(() => {
    if (sh.host && !sh.box.classList.contains('on') && !sh.gripOn && !sh.caretOn && !sh.drag) {
      sh.host.remove();
      sh.host = null;
      sh.grip = null;
      sh.caret = null;
    }
  }, 250);
}

// The zoom while a handle moves (see the top): <html> scaled about the
// origin o (viewport px, as before the zoom). A point p of the page then
// shows at o + ZOOM * (p - o). <html> is a layer of its own meanwhile
// (will-change): the origin following the finger then moves that layer on
// the compositor; before, every move repainted and rerastered the page at
// twice its size, and the zoom went in steps ("choppy", operator
// 2026-12-21; PC, 60 moves: 97 paints and 580 raster jobs).
// The viewport point (before the zoom) of the handles' (0, 0): where they
// are placed from. In <html>: the page's origin (the initial containing
// block); while zoomed, <html>'s own box (a transformed element holds its
// absolutely placed children). In a fixed element (holding them anyway):
// its padding box, as it scrolls.
function hostOrigin() {
  if (sh.zoom)
    return { x: sh.zoom.dx, y: sh.zoom.dy };
  const c = sh.host && sh.host.parentNode;
  if (!c || c === document.documentElement || c.nodeType !== 1)
    return { x: -scrollX, y: -scrollY };
  const r = c.getBoundingClientRect();
  return { x: r.left + c.clientLeft - c.scrollLeft, y: r.top + c.clientTop - c.scrollTop };
}
// (the zoom goes on the handles' container: a top-layer element isn't drawn
// inside <html>, so <html>'s zoom would leave it as it was, and a fixed one
// would jump; see zoomBoxOf)
function zoomSet(o) {
  if (!sh.zoom) {
    const c = sh.host && sh.host.parentNode;
    const de = c && c.nodeType === 1 ? c : document.documentElement;
    const keep = {};
    for (const p of ['transform', 'transform-origin', 'transition', 'will-change'])
      keep[p] = [de.style.getPropertyValue(p), de.style.getPropertyPriority(p)];
    const r = de.getBoundingClientRect();
    const at = de === document.documentElement ? { x: r.left, y: r.top } : hostOrigin();
    sh.zoom = { el: de, keep, tx: r.left, ty: r.top, dx: at.x, dy: at.y, o: null, at: performance.now(), step: 0 };
    de.style.setProperty('transition', 'transform 0.1s', 'important');
    // (once zoomed: a layer made at twice the size is drawn at twice the
    // size, as sharp as without one)
    const z = sh.zoom;
    setTimeout(() => {
      if (sh.zoom === z)
        de.style.setProperty('will-change', 'transform', 'important');
    }, 120);
  }
  sh.zoom.o = o;
  const de = sh.zoom.el;
  de.style.setProperty('transform-origin', `${o.x - sh.zoom.tx}px ${o.y - sh.zoom.ty}px`, 'important');
  de.style.setProperty('transform', `scale(${ZOOM})`, 'important');
}
function zoomOff() {
  const z = sh.zoom;
  if (!z)
    return;
  sh.zoom = null;
  const de = z.el;
  de.style.setProperty('transform', 'scale(1)', 'important');
  setTimeout(() => {
    if (sh.zoom)
      return;
    for (const p of Object.keys(z.keep))
      de.style.setProperty(p, z.keep[p][0], z.keep[p][1]);
    handlesPlace();
  }, 120);
}
// viewport px as shown -> as before the zoom, and back
const unzoom = (x, y) => (sh.zoom ? { x: sh.zoom.o.x + (x - sh.zoom.o.x) / ZOOM, y: sh.zoom.o.y + (y - sh.zoom.o.y) / ZOOM } : { x, y });
const rezoom = (x, y) => (sh.zoom ? { x: sh.zoom.o.x + (x - sh.zoom.o.x) * ZOOM, y: sh.zoom.o.y + (y - sh.zoom.o.y) * ZOOM } : { x, y });

// The selection's two ends as shown: [{x, top, h}, {x, top, h}] in viewport
// px, or null. Page text: the first and the last selected character's box.
function edgeChar(r, first) {
  const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
  let n = first ? r.startContainer : r.endContainer, off = first ? r.startOffset : r.endOffset;
  if (n.nodeType !== 3 || (first ? off >= n.data.length : off <= 0)) {
    if (n.nodeType === 3) {
      w.currentNode = n;
    } else if (first) {
      const c = n.childNodes[off];
      if (c && c.nodeType === 3 && c.data.length) {
        w.currentNode = c;
        return [c, 0];
      }
      w.currentNode = c || n;
      if (!c) {   // after n's last child: the next node after n
        let x = n;
        while (x && !x.nextSibling)
          x = x.parentNode;
        if (!x)
          return null;
        w.currentNode = x.nextSibling;
        if (x.nextSibling.nodeType === 3 && x.nextSibling.data.length)
          return [x.nextSibling, 0];
      }
    } else {
      const c = n.childNodes[off];
      if (c) {
        w.currentNode = c;
      } else {
        // the last text inside n ends the selection (n's own deepest last)
        w.currentNode = n;
        const last = w.lastChild();
        if (last && last.data.trim().length)
          return [last, last.data.trimEnd().length];
        w.currentNode = last || n;
      }
    }
    for (let i = 0; i < 400; i++) {
      const t = first ? w.nextNode() : w.previousNode();
      if (!t)
        return null;
      if (!r.intersectsNode(t))
        return null;
      if (t.data.trim().length)
        return first ? [t, t.data.search(/\S/)] : [t, t.data.trimEnd().length];
    }
    return null;
  }
  return [n, off];
}
function charBox(n, off, first) {
  const q = document.createRange();
  const len = n.data.length;
  const a = first ? off : Math.max(0, off - 1);
  q.setStart(n, Math.min(a, len));
  q.setEnd(n, Math.min(a + 1, len));
  const rs = [...q.getClientRects()].filter((b) => b.height > 0);
  return rs.length ? rs[first ? 0 : rs.length - 1] : null;
}
// A text field's position pos as shown: measured on a copy of the field's
// text in the handles' root, laid out as the field lays it out.
function fieldBox(f, pos) {
  const cs = getComputedStyle(f), multi = f.tagName === 'TEXTAREA';
  const m = document.createElement('div');
  m.className = 'm';
  for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'letterSpacing',
    'wordSpacing', 'textTransform', 'textIndent', 'tabSize', 'lineHeight', 'direction'])
    m.style[p] = cs[p];
  const pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
  const bl = parseFloat(cs.borderLeftWidth) || 0, bt = parseFloat(cs.borderTopWidth) || 0;
  const pt = parseFloat(cs.paddingTop) || 0;
  const cw = f.clientWidth - pl - pr;
  if (multi) {
    m.style.whiteSpace = 'pre-wrap';
    m.style.overflowWrap = 'break-word';
    m.style.width = cw + 'px';
  }
  // (a password measured as shown, dots, and never its text)
  const v = String(f.type).toLowerCase() === 'password' ? '\u2022'.repeat((f.value || '').length) : (f.value || '');
  m.textContent = v.slice(0, pos);
  const mark = document.createElement('span');
  mark.textContent = v.slice(pos, pos + 1).replace(/\n/, '') || '​';
  m.appendChild(mark);
  sh.root.appendChild(m);
  // layout sizes (offset*): not scaled by the zoom
  const x0 = mark.offsetLeft, y0 = mark.offsetTop, h = mark.offsetHeight;
  let full = 0;
  if (!multi) {
    mark.textContent = '';
    m.textContent = v;
    full = m.offsetWidth;
  }
  m.remove();
  const fr = f.getBoundingClientRect();
  const o = unzoom(fr.left, fr.top);
  let x = o.x + bl + pl + x0 - f.scrollLeft;
  if (!multi && full < cw && /center|right|end/.test(cs.textAlign))
    x += cs.textAlign === 'center' ? (cw - full) / 2 : cw - full;
  const top = multi ? o.y + bt + pt + y0 - f.scrollTop : o.y + (f.offsetHeight - h) / 2;
  const a = rezoom(x, top);
  return { x: a.x, top: a.y, h: h * (sh.zoom ? ZOOM : 1) };
}
function selEnds() {
  const f = sh.field;
  if (f) {
    if (!f.isConnected || document.activeElement !== f || f.selectionStart === f.selectionEnd)
      return null;
    return [fieldBox(f, f.selectionStart), fieldBox(f, f.selectionEnd)];
  }
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed)
    return null;
  const r = sel.getRangeAt(0);
  const a = edgeChar(r, true), b = edgeChar(r, false);
  const ba = a && charBox(a[0], a[1], true), bb = b && charBox(b[0], b[1], false);
  if (!ba || !bb)
    return null;
  return [{ x: ba.left, top: ba.top, h: ba.height }, { x: bb.right, top: bb.top, h: bb.height }];
}
// Place the handles: the start's point at the selection's start, the end's
// at its end, each centred on its line; their size 48 units
// (Theme.iconSizeSmallPlus), as shown (so twice that in the zoom).
function handlesPlace() {
  if (!sh.host || sh.raf)
    return;
  sh.raf = requestAnimationFrame(() => {
    sh.raf = 0;
    if (!sh.host)
      return;
    const ends = selEnds();
    sh.ends = ends;
    const asked = 48 * selUnit(), s = asked * sh.fix, O = hostOrigin();
    for (let i = 0; i < 2; i++) {
      const d = sh.h[i];
      if (!ends) {
        d.style.display = 'none';
        continue;
      }
      // the end as before the zoom, in the page's coordinates
      const e = ends[i], p = unzoom(e.x, e.top), hh = sh.zoom ? e.h / ZOOM : e.h;
      const left = (i ? p.x : p.x - s) - O.x;
      const top = p.y + hh / 2 - s / 2 - O.y;
      d.style.display = '';
      d.style.width = d.style.height = s + 'px';
      d.style.transform = `translate(${left}px, ${top}px)`;
    }
    // Drawn as asked? Stripe's checkout frame drew them some 3.3 times too
    // big on the phone (2026-12-19) though asked for the right size (log:
    // "[handles] frame: ... size=28.8 css px"; the PC draws that frame
    // right): measured once drawn, put right if 20 % off, and what was
    // measured logged once a frame. (Not in the drag zoom: it is meant to
    // be twice the size then.)
    if (ends && !sh.zoom && !sh.drag && sh.measures < 2) {
      const pic = sh.h[0].firstElementChild;
      const r = Math.max(sh.h[0].getBoundingClientRect().width, pic ? pic.getBoundingClientRect().width : 0);
      if (r > 0) {
        sh.measures++;
        const off = Math.abs(r - asked) > asked * 0.2;
        if (!isTop && !sh.measureLogged) {
          sh.measureLogged = true;
          try {
            ipcRenderer.send('page:raf', `[handles] frame: drawn ${r.toFixed(1)} css px for ${s.toFixed(1)} asked` +
              `${off ? ', put right' : ''}; html zoom=${getComputedStyle(document.documentElement).zoom}`);
          } catch (e) { /* none */ }
        }
        if (off) {
          sh.fix *= asked / r;
          handlesPlace();
        }
      }
    }
  });
}
addEventListener('scroll', () => handlesPlace(), { capture: true, passive: true });
addEventListener('resize', () => handlesPlace());
if (window.visualViewport)
  visualViewport.addEventListener('resize', () => handlesPlace());

// Dragging a handle (i: 0 the start, 1 the end).
function grabStart(e, i) {
  e.preventDefault();
  e.stopPropagation();
  const t = e.changedTouches[0], ends = selEnds();
  if (!t || !ends || sh.drag)
    return;
  const f = sh.field;
  let fixed;
  if (f) {
    fixed = i ? f.selectionStart : f.selectionEnd;
  } else {
    const r = getSelection().getRangeAt(0);
    fixed = i ? { node: r.startContainer, off: r.startOffset } : { node: r.endContainer, off: r.endOffset };
  }
  const end = ends[i], h = end.h, u = selUnit();
  const so = 40 * u, tm = 24 * u;   // Theme.itemSizeSmall / 2, Theme.paddingLarge
  // the origin: under the line, by so (near the top: the line at tm)
  const oy = end.top < (ZOOM - 1) * h + so + tm ? (ZOOM * end.top - tm) / (ZOOM - 1) : end.top + h + so / (ZOOM - 1);
  sh.drag = { id: t.identifier, i, fixed, h, dx: end.x - t.clientX, dy: 0, last: 0 };
  sh.box.classList.add('drag');
  zoomSet({ x: t.clientX, y: oy });
  // the end, zoomed, against the finger: kept as the finger moves
  sh.drag.dy = end.top + h / 2 - unzoom(t.clientX, t.clientY).y;   // the finger's place as before the zoom
  handlesPlace();
}
function grabMove(e) {
  const d = sh.drag;
  e.preventDefault();
  e.stopPropagation();
  if (!d)
    return;
  const t = [...e.changedTouches].find((x) => x.identifier === d.id);
  const z = sh.zoom;
  if (!t || !z || performance.now() - z.at < 100)   // as Silica: not while it grows
    return;
  // sideways the zoom follows the finger: under it, what's there unzoomed
  zoomSet({ x: t.clientX, y: z.o.y });
  const f0 = unzoom(t.clientX, t.clientY);
  const pre = { x: f0.x + d.dx, y: f0.y + d.dy };
  const at = rezoom(pre.x, pre.y);
  const f = sh.field;
  if (f) {
    const q = intoField(f, at.x, at.y);
    const c = caretAt(q.x, q.y);
    if (c && c.node === f && d.caret) {
      if (f.selectionStart !== c.off || f.selectionEnd !== c.off)
        f.setSelectionRange(c.off, c.off);
    } else if (c && c.node === f) {
      const a = Math.min(d.fixed, c.off), b = Math.max(d.fixed, c.off);
      if (b > a)
        f.setSelectionRange(a, b, c.off < d.fixed ? 'backward' : 'forward');
    }
  } else if (d.caret) {
    const c = caretAt(at.x, at.y);
    if (c && d.editable && d.editable.contains(c.node)) {
      try { getSelection().collapse(c.node, c.off); } catch (err) { /* not a place for a caret */ }
    }
  } else {
    const c = caretAt(at.x, at.y);
    if (c && !(sh.host && sh.host.contains(c.node)) && !(c.node === d.fixed.node && c.off === d.fixed.off)) {
      try {
        getSelection().setBaseAndExtent(d.fixed.node, d.fixed.off, c.node, c.off);
      } catch (err) { /* not a place for a caret */ }
    }
  }
  // past the window's top or bottom: a line further, every 80 ms
  const now = performance.now();
  if (now - d.last > 80) {
    const shown = rezoom(0, pre.y).y;
    const step = d.h * ZOOM / (ZOOM - 1);
    if (shown < 24 * selUnit()) {
      zoomSet({ x: t.clientX, y: z.o.y - step });
      d.last = now;
    } else if (shown + d.h * ZOOM > innerHeight - 12 * selUnit()) {
      zoomSet({ x: t.clientX, y: z.o.y + step });
      d.last = now;
    }
  }
  handlesPlace();
}
function grabEnd(e) {
  e.preventDefault();
  e.stopPropagation();
  const d = sh.drag;
  if (!d || ![...e.changedTouches].some((x) => x.identifier === d.id))
    return;
  sh.drag = null;
  sh.box.classList.remove('drag');
  zoomOff();
  fingers = e.touches.length;
  kbdTell();
  if (d.caret) {
    handlesOff();
    setTimeout(gripSoon, 150);   // after the zoom's way back
  } else if (selText(sh.field)) {
    selCopy(sh.field);
  } else {
    handlesOff();
  }
}

// ---- the caret, as in Silica (silica-ref private/TextBase.qml, Cursor.qml):
// no handle, a line Theme.dp(2) wide in the text's colour, blinking every
// 800 ms (Cursor.qml; Chromium's own is a device pixel wide on the phone,
// "very thin and hard to grab", operator 2026-12-20: drawn here, Chromium's
// made transparent in that field while it has the focus; not where the page
// has hidden it itself: an editor drawing its own). A finger pressed on it
// (Theme.itemSizeExtraSmall wide about it, and as high about its line, in
// the field: Silica's positionHit goes from the line's top down, the field
// being taller there than a web page's) and moved
// past Theme.paddingMedium drags it, the page zoomed twice as for the
// selection handles; let go where it should be. A tap there steps one
// character when beside the caret on its line (cursorStepThreshold,
// itemSizeSmall / 2), else puts it at the tap, at a word's end for the
// space after it; a hold selects as anywhere. Chromium's own caret handle
// is taken away (plainSelection above). The touch area is a transparent
// element in the handles' root over that part of the field (so the page
// scrolls as ever elsewhere); text, search, url, tel and password fields,
// textareas and contenteditable places (email and number fields can't be
// given a caret from here: Chromium's handle stays there).
const GRIP_W = 70, GRIP_STEP = 40, GRIP_MOVE = 12;
function gripField() {
  let f = document.activeElement;
  while (f && f.shadowRoot && f.shadowRoot.activeElement)
    f = f.shadowRoot.activeElement;
  if (!f || f.disabled || f.readOnly)
    return null;
  if (f.tagName === 'TEXTAREA' || (f.tagName === 'INPUT' && /^(text|search|url|tel|password)$/i.test(f.type || 'text'))) {
    let a, b;
    try {
      a = f.selectionStart;
      b = f.selectionEnd;
    } catch (err) {
      return null;
    }
    return a !== null && a === b ? { f, pos: b, editable: false } : null;
  }
  if (f.isContentEditable) {
    const sel = getSelection();
    if (sel && sel.rangeCount && sel.isCollapsed && sel.focusNode && f.contains(sel.focusNode))
      return { f, pos: -1, editable: true };
  }
  return null;
}
// the caret as shown: {x, top, h} in viewport px, or null
function caretBox(g) {
  if (!g.editable)
    return fieldBox(g.f, g.pos);
  const sel = getSelection();
  if (!sel.rangeCount)
    return null;
  const r = sel.getRangeAt(0);
  const rr = r.getClientRects()[0] || r.getBoundingClientRect();
  if (rr && rr.height)
    return { x: rr.left, top: rr.top, h: rr.height };
  return pointBox(sel.focusNode, sel.focusOffset);
}
// A caret between elements (CodeMirror's: (span, 0); w3schools' Try it
// editor, operator 2026-12-21) has no box of its own: the character after
// it, its left edge, else the one before, its right edge, on the same line
// (an empty line: null, Chromium's caret).
function pointBox(node, off) {
  if (!node)
    return null;
  const ch = (t, o, after) => {
    const rg = document.createRange();
    try {
      rg.setStart(t, o);
      rg.setEnd(t, o + 1);
    } catch (err) {
      return null;
    }
    const q = rg.getClientRects()[0];
    return q && q.height ? { x: after ? q.left : q.right, top: q.top, h: q.height } : null;
  };
  if (node.nodeType === 3) {
    return (off < node.data.length ? ch(node, off, true) : null) || (off > 0 ? ch(node, off - 1, false) : null);
  }
  // the text after the point, then the text before it, in that element
  const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const at = node.childNodes[off];
  let t = null;
  if (at) {
    w.currentNode = at;
    t = at.nodeType === 3 ? at : w.nextNode();
    while (t && !t.data.length)
      t = w.nextNode();
    if (t && node.contains(t)) {
      const b = ch(t, 0, true);
      if (b)
        return b;
    }
  }
  const before = off > 0 ? node.childNodes[off - 1] : null;
  if (before) {
    let last = before.nodeType === 3 ? before : null;
    if (!last) {
      const w2 = document.createTreeWalker(before, NodeFilter.SHOW_TEXT);
      for (let n = w2.nextNode(); n; n = w2.nextNode()) {
        if (n.data.length)
          last = n;
      }
    }
    if (last && last.data.length)
      return ch(last, last.data.length - 1, false);
  }
  return null;
}
function gripHide() {
  if (sh.grip)
    sh.grip.style.display = 'none';
  if (!sh.gripOn)
    return;
  sh.gripOn = false;
  // the root goes too when nothing else of it is up (as handlesOff)
  clearTimeout(sh.off);
  sh.off = setTimeout(() => {
    if (sh.host && !sh.box.classList.contains('on') && !sh.gripOn && !sh.caretOn && !sh.drag && !sh.field) {
      sh.host.remove();
      sh.host = null;
      sh.grip = null;
      sh.caret = null;
    }
  }, 250);
}
// Myoni's caret in field f (above): Chromium's made transparent there, its
// colour kept for this one. False where the page hid the caret itself, or
// the field can't be seen (an editor's hidden textarea).
function caretTake(f) {
  if (sh.caretF === f) {
    // (the page may have written its style afresh)
    if (sh.caretOwn && f.style.getPropertyValue('caret-color') !== 'transparent')
      f.style.setProperty('caret-color', 'transparent', 'important');
    return sh.caretOwn;
  }
  caretFree();
  sh.caretF = f;
  const cs = getComputedStyle(f), cc = cs.caretColor || 'auto';
  const clear = (v) => v === 'transparent' || /^rgba\(.*,\s*0(\.0*)?\)$/.test(v);
  let seen = true;
  try {
    seen = !f.checkVisibility || f.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  } catch (err) { /* asked plainly */ }
  if (clear(cc) || !seen || parseFloat(cs.opacity) < 0.05) {
    sh.caretOwn = false;
    return false;
  }
  sh.caretCol = cc !== 'auto' && cc !== 'currentcolor' ? cc : cs.color;
  if (clear(sh.caretCol))
    sh.caretCol = '#888';   // text drawn by the page over a see-through field
  sh.caretPrev = { v: f.style.getPropertyValue('caret-color'), p: f.style.getPropertyPriority('caret-color'), attr: f.hasAttribute('style') };
  f.style.setProperty('caret-color', 'transparent', 'important');
  sh.caretOwn = true;
  return true;
}
// Chromium's caret back in the field that had Myoni's.
function caretFree() {
  const f = sh.caretF, was = sh.caretPrev;
  sh.caretF = null;
  if (f && sh.caretOwn && was) {
    try {
      if (was.v)
        f.style.setProperty('caret-color', was.v, was.p);
      else
        f.style.removeProperty('caret-color');
      if (!was.attr && f.getAttribute('style') === '')
        f.removeAttribute('style');
    } catch (err) { /* gone */ }
  }
  sh.caretOwn = false;
  sh.caretPrev = null;
  caretHide();
}
function caretHide() {
  if (sh.caret)
    sh.caret.style.display = 'none';
  sh.caretOn = false;
}
// Draw it at b ({x, top, h}, viewport px, as caretBox), or not (null: not in
// sight); blinking anew when it moved or the text changed (Cursor.reset()).
function caretDraw(g, b) {
  if (!b || !document.hasFocus() || !sh.caret)
    return caretHide();
  const dpr = (devicePixelRatio || 1) * ((window.visualViewport && visualViewport.scale) || 1);
  const w = Math.max(1, Math.floor(2 * (pcfg.ratio || 1.25))) / dpr;   // Theme.dp(2), whole pixels
  const p = unzoom(b.x, b.top), hh = sh.zoom ? b.h / ZOOM : b.h;
  const snap = (v) => Math.round(v * dpr) / dpr;
  const O = hostOrigin();
  const left = snap(p.x - w / 2 - O.x);
  const top = snap(p.y - O.y);
  const c = sh.caret;
  c.style.width = w + 'px';
  c.style.height = snap(hh) + 'px';
  c.style.background = sh.caretCol;
  c.style.transform = `translate(${left}px, ${top}px)`;
  c.style.display = 'block';
  sh.caretOn = true;
  clearTimeout(sh.off);
  const key = `${left},${top},${g.editable ? '' : (g.f.value || '').length}`;
  if (!sh.caretAnim) {
    try {
      sh.caretAnim = c.animate([{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }],
        { duration: 1600, iterations: Infinity });
    } catch (err) { /* steady then */ }
  } else if (key !== sh.caretKey) {
    sh.caretAnim.currentTime = 0;
  }
  sh.caretKey = key;
}
// a is b or an ancestor of it, across shadow roots
function composedHas(a, b) {
  for (let n = b; n; n = n.parentNode || n.host) {
    if (n === a)
      return true;
  }
  return false;
}
function gripPlace() {
  // (in a drag of the caret or a finger on it the touch area stays; the
  // caret follows)
  const busy = !!(sh.drag || sh.gripT);
  const g = hold.stage ? null : gripField();
  if (!g) {
    caretFree();
    return busy ? undefined : gripHide();
  }
  if (!handlesHost(g.f))
    return;
  const b = caretBox(g);
  const fr = g.f.getBoundingClientRect();
  // no place for it (an empty line of an editable place): Chromium's own
  if (!b) {
    caretFree();
    return busy ? undefined : gripHide();
  }
  const seen = !(b.x < fr.left - 1 || b.x > fr.right + 1 || b.top + b.h < fr.top || b.top > fr.bottom);
  if (caretTake(g.f))
    caretDraw(g, seen ? b : null);
  if (busy)
    return;
  if (!seen)
    return gripHide();
  const w = GRIP_W * selUnit();
  const yc = b.top + b.h / 2, half = Math.max(b.h, w) / 2;
  const x0 = Math.max(b.x - w / 2, fr.left), x1 = Math.min(b.x + w / 2, fr.right);
  const y0 = Math.max(yc - half, fr.top), y1 = Math.min(yc + half, fr.bottom);
  if (x1 - x0 < 4 || y1 - y0 < 4)
    return gripHide();
  const d = sh.grip;
  d.style.width = (x1 - x0) + 'px';
  d.style.height = (y1 - y0) + 'px';
  const O = hostOrigin();
  d.style.transform = `translate(${x0 - O.x}px, ${y0 - O.y}px)`;
  d.style.display = 'block';
  sh.gripOn = true;
  clearTimeout(sh.off);
}
function gripSoon() {
  if (sh.gripRaf)
    return;
  sh.gripRaf = requestAnimationFrame(() => {
    sh.gripRaf = 0;
    gripPlace();
  });
}
for (const type of ['selectionchange', 'input', 'focusin', 'focusout'])
  addEventListener(type, gripSoon, true);
// (the frame's focus: the caret shows only with it, as Chromium's)
addEventListener('focus', gripSoon);
addEventListener('blur', gripSoon);
addEventListener('scroll', gripSoon, { capture: true, passive: true });
addEventListener('resize', gripSoon);
if (window.visualViewport)
  visualViewport.addEventListener('resize', gripSoon);
function gripStart(e) {
  e.preventDefault();
  e.stopPropagation();
  const t = e.changedTouches[0], g = gripField();
  if (!t || !g || sh.drag || sh.gripT)
    return;
  sh.gripT = { id: t.identifier, x: t.clientX, y: t.clientY, g };
  // (Silica's selection timer runs from the press as well)
  holdBegin(t, g.editable ? null : textField(g.f));
}
function gripMove(e) {
  e.preventDefault();
  e.stopPropagation();
  const gt = sh.gripT;
  if (!gt)
    return;
  if (sh.drag) {
    grabMove(e);
    return;
  }
  const t = [...e.changedTouches].find((x) => x.identifier === gt.id);
  const lim = GRIP_MOVE * selUnit();
  if (!t || (Math.abs(t.clientX - gt.x) <= lim && Math.abs(t.clientY - gt.y) <= lim))
    return;
  holdStop();
  if (hold.stage)
    return;   // a hold selected already: that selection stays
  caretGrab(t, gt.g);
}
function caretGrab(t, g) {
  if (!handlesHost(g.f))
    return;
  const end = caretBox(g);
  if (!end)
    return;
  const h = end.h, u = selUnit();
  const so = 40 * u, tm = 24 * u;   // as grabStart
  const oy = end.top < (ZOOM - 1) * h + so + tm ? (ZOOM * end.top - tm) / (ZOOM - 1) : end.top + h + so / (ZOOM - 1);
  sh.field = g.editable ? null : g.f;
  sh.drag = { id: t.identifier, i: 1, caret: true, editable: g.editable ? g.f : null, fixed: null, h, dx: end.x - t.clientX, dy: 0, last: 0 };
  sh.box.classList.add('drag');
  zoomSet({ x: t.clientX, y: oy });
  sh.drag.dy = end.top + h / 2 - unzoom(t.clientX, t.clientY).y;
}
function gripEnd(e) {
  e.preventDefault();
  e.stopPropagation();
  const gt = sh.gripT;
  const t = gt && [...e.changedTouches].find((x) => x.identifier === gt.id);
  if (!t)
    return;
  sh.gripT = null;
  if (sh.drag) {
    grabEnd(e);
    return;
  }
  // a hold that selected (the window's touchend has copied it), or no tap
  const g = gripField();
  if (e.type !== 'touchend' || !g || g.f !== gt.g.f) {
    gripSoon();
    kbdTell();
    return;
  }
  gripTap(g, t.clientX, t.clientY);
  gripSoon();
  kbdTell();
}
// A tap on the caret's area: on something of the page's over the field (a
// "show password" eye), that thing's click; else Silica's onReleased.
function gripTap(g, x, y) {
  const f = g.f;
  const under = document.elementsFromPoint(x, y).find((el) => el !== sh.host);
  if (under && !composedHas(under, f) && !composedHas(f, under) && typeof under.click === 'function') {
    under.click();
    return;
  }
  if (g.editable) {
    const c = caretAt(x, y);
    if (c && f.contains(c.node)) {
      try { getSelection().collapse(c.node, c.off); } catch (err) { /* not a place for a caret */ }
    }
    return;
  }
  const pos = g.pos, v = f.value || '', cr = fieldBox(f, pos), th = GRIP_STEP * selUnit();
  const onLine = y > cr.top && y < cr.top + cr.h;
  let p = pos;
  if (onLine && x < cr.x && x > cr.x - th) {
    if (pos > 0 && fieldBox(f, pos - 1).x < cr.x)
      p = pos - 1;                     // a character back
  } else if (onLine && x > cr.x + 2 && x < cr.x + 2 + th) {
    if (pos < v.length && fieldBox(f, pos + 1).x > cr.x)
      p = pos + 1;                     // a character on
  }
  if (p === pos) {
    const q = intoField(f, x, y);
    const c = caretAt(q.x, q.y);
    if (c && c.node === f) {
      p = c.off;
      // the space after a word: the word's end
      if (p > 1 && p !== v.length && v[p - 1] === ' ' && v[p - 2] !== ' ' && fieldBox(f, p - 1).top === fieldBox(f, p).top)
        p--;
    }
  }
  try { f.setSelectionRange(p, p); } catch (err) { /* left as it is */ }
}
