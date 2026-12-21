// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// pdf-view.js -- Myoni's PDF viewer page (ui/pdf.html, main/pdf.js). PDF.js
// (vendor/pdfjs) draws the pages one under another, to fit the width, only
// those near the screen; after a pinch zoom the pages in sight are drawn
// again sharper (the others stay at the plain size: memory). Pages far away
// are let go. A link in a page opens in the tab (a web address) or goes to
// its page; the page counter shows while the pages move. Each page drawn has
// PDF.js's text layer (the text, see-through, over the picture): selected
// Sailfish's way (preload/pdf.js: shared/select.js), found by Myoni's find
// bar (find() below: the document's text, every page). A password is asked
// in Myoni's dialog; the outline is the page menu's Contents (a list here).
// A form's fields are filled in here (forms below); Download PDF then saves
// the filled copy.
import * as pdfjs from './vendor/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', location.href).href;

const $ = (id) => document.getElementById(id);
const pagesEl = $('pages'), bar = $('bar'), fill = $('fill'), msg = $('msg'), count = $('count');
$('save').addEventListener('click', () => bridge.download());
const MAX_PIXELS = 6e6;   // a page's canvas at most (a pinch zoom: memory)
const bridge = window.pdfBridge;

let doc = null;
const pages = [];
let current = 0, countTimer = 0, sentPage = 0, pageTimer = 0;

// What went wrong, and the document to Downloads (for Sailfish's Documents).
function fail(text, why) {
  bar.className = 'done';
  $('msgtext').textContent = text;
  msg.hidden = false;
  bridge.error(why || text);
}

async function fetchDoc(url) {
  const r = await fetch(url);
  if (!r.ok)
    throw Object.assign(new Error(`status ${r.status}`), { status: r.status });
  const total = Number(r.headers.get('content-length')) || 0;
  bar.className = total ? 'load' : 'busy';
  const rd = r.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await rd.read();
    if (done)
      break;
    chunks.push(value);
    got += value.byteLength;
    if (total)
      fill.style.width = `${Math.min(100, (got * 100) / total)}%`;
  }
  const data = new Uint8Array(got);
  let at = 0;
  for (const c of chunks) {
    data.set(c, at);
    at += c.byteLength;
  }
  return data;
}

const vv = () => window.visualViewport;
const zoomNow = () => (vv() ? vv().scale : 1);
// the visual viewport in page coordinates (a pinch zoom shows part of it)
function seen() {
  const v = vv();
  return v ? { top: v.pageTop, bottom: v.pageTop + v.height } : { top: scrollY, bottom: scrollY + innerHeight };
}
function pageBox(p) {
  const r = p.el.getBoundingClientRect();
  return { top: r.top + scrollY, bottom: r.bottom + scrollY };
}
// the resolution a page is to be drawn at: sharper when in sight in a zoom
function wanted(p) {
  const base = window.devicePixelRatio || 1;
  const z = zoomNow();
  if (z <= 1.01)
    return base;
  const s = seen(), b = pageBox(p);
  return b.bottom > s.top && b.top < s.bottom ? base * z : base;
}

// A page's text layer (PDF.js's TextLayer: spans over the picture, at the
// page's CSS size: --total-scale-factor CSS px a PDF unit), made once the
// page is drawn, let go with its picture.
async function textLayer(p) {
  if (p.text || !p.page)
    return p.textReady;
  const div = document.createElement('div');
  div.className = 'textLayer';
  p.text = div;
  const tl = new pdfjs.TextLayer({
    textContentSource: p.page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
    container: div,
    viewport: p.page.getViewport({ scale: 1 }),
  });
  p.el.append(div);
  p.textReady = tl.render().catch((e) => console.warn(`text on page ${p.n}: ${e && e.message}`));
  await p.textReady;
  if (p.text === div && find.text)
    findMarks();
  return p.textReady;
}
function scaleVar(p) {
  const cssW = p.el.clientWidth;
  if (cssW && p.w)
    p.el.style.setProperty('--total-scale-factor', String(cssW / p.w));
}

async function draw(p, ratio) {
  const cssW = p.el.clientWidth;
  if (!cssW)
    return;
  if (!p.page)
    p.page = await doc.getPage(p.n);
  scaleVar(p);
  let vp = p.page.getViewport({ scale: (cssW / p.w) * ratio });
  if (vp.width * vp.height > MAX_PIXELS)
    vp = p.page.getViewport({ scale: (cssW / p.w) * ratio * Math.sqrt(MAX_PIXELS / (vp.width * vp.height)) });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width);
  c.height = Math.floor(vp.height);
  // (with the form's values as filled in: forms below)
  p.task = p.page.render({ canvas: c, viewport: vp, annotationMode: pdfjs.AnnotationMode.ENABLE_STORAGE });
  try {
    await p.task.promise;
  } finally {
    p.task = null;
  }
  if (p.canvas) {
    p.canvas.width = 0;
    p.canvas.remove();
  }
  p.el.prepend(c);
  p.canvas = c;
  p.ratio = ratio;
  if (!p.linked) {
    p.linked = true;
    links(p).catch((e) => console.warn(`links on page ${p.n}: ${e && e.message}`));
  }
  textLayer(p);
}

// One page at a time, the nearest to the middle of the screen first; pages
// no longer near are let go.
let busy = false;
async function work() {
  if (busy || !doc)
    return;
  const s = seen(), mid = (s.top + s.bottom) / 2;
  const todo = pages.filter((p) => p.near && Math.abs((p.ratio || 0) - wanted(p)) > 0.01);
  for (const p of pages) {
    if (!p.near && p.canvas) {
      p.canvas.width = 0;
      p.canvas.remove();
      p.canvas = null;
      p.ratio = 0;
      if (p.text && !(find.cur && find.cur.page === p.n - 1)) {
        p.text.remove();
        p.text = null;
        p.textReady = null;
      }
    }
  }
  if (!todo.length)
    return;
  const dist = (p) => {
    const b = pageBox(p);
    return Math.abs((b.top + b.bottom) / 2 - mid);
  };
  todo.sort((a, b) => dist(a) - dist(b));
  const p = todo[0];
  busy = true;
  try {
    await draw(p, wanted(p));
  } catch (e) {
    if (!e || e.name !== 'RenderingCancelledException') {
      console.warn(`page ${p.n}: ${e && e.message}`);
      p.ratio = wanted(p);   // not again and again
    }
  }
  busy = false;
  work();
}

// A page's links: web addresses to the tab, the document's own to their page;
// and its form fields (forms below).
async function links(p) {
  const list = await p.page.getAnnotations({ intent: 'display' });
  const v = p.page.getViewport({ scale: 1 });
  for (const a of list) {
    if (a.subtype === 'Widget' && Array.isArray(a.rect)) {
      field(p, a, v);
      continue;
    }
    if (a.subtype !== 'Link' || !Array.isArray(a.rect))
      continue;
    const url = a.url || a.unsafeUrl || '';
    if (!url && !a.dest)
      continue;
    // (the rectangle's corners in the page as shown: PDF.js 6 has points only)
    const el = document.createElement('div');
    el.className = 'link';
    el.setAttribute('role', 'link');
    place(el, a.rect, v);
    el.addEventListener('click', (e) => {
      e.preventDefault();
      if (url) {
        if (/^https?:/i.test(url))
          bridge.link(url);
      } else {
        goTo(a.dest);
      }
    });
    p.el.appendChild(el);
  }
}
// an element over a rectangle of the page (in the page as shown: PDF.js 6
// has points only)
function place(el, rect, v) {
  const [x1, y1] = v.convertToViewportPoint(rect[0], rect[1]);
  const [x2, y2] = v.convertToViewportPoint(rect[2], rect[3]);
  el.style.left = `${(Math.min(x1, x2) / v.width) * 100}%`;
  el.style.top = `${(Math.min(y1, y2) / v.height) * 100}%`;
  el.style.width = `${(Math.abs(x2 - x1) / v.width) * 100}%`;
  el.style.height = `${(Math.abs(y2 - y1) / v.height) * 100}%`;
  return Math.abs(y2 - y1);
}

// ---- forms: fields filled in here. PDF.js keeps the values (the document's
// annotationStorage) and draws the pages with them (ENABLE_STORAGE in draw);
// each value goes to main too, so the view made again after a tab switch
// has them (open). A text field gets an input over it (the Sailfish
// keyboard: preload/pdf.js), a check box or radio button changes at a tap,
// a choice field lists its choices. No form scripts (PDF.js runs none here).
let fieldObjs = null;   // Map: name -> [{id, page, exportValues}] (doc.getFieldObjects)
function store(id, value) {
  doc.annotationStorage.setValue(id, { value });
  bridge.field(id, value);
}
function redraw(list) {
  for (const i of new Set(list))
    if (pages[i])
      pages[i].ratio = 0;   // drawn again (the old picture stays until then)
  work();
}
// the other widgets of the field (a radio button's group; check boxes with
// one name): [{id, page}] from the document's field list
function others(a) {
  const all = (fieldObjs && a.fieldName && fieldObjs.get(a.fieldName)) || [];
  return all.filter((f) => f && f.id !== a.id && typeof f.id === 'string' && f.page >= 0);
}
function field(p, a, v) {
  if (a.hidden || a.readOnly || a.fieldType === 'Sig' || a.pushButton)
    return;
  const S = doc.annotationStorage;
  let el;
  if (a.fieldType === 'Tx') {
    el = document.createElement(a.multiLine ? 'textarea' : 'input');
    if (!a.multiLine)
      el.type = a.password ? 'password' : 'text';
    if (a.maxLen > 0)
      el.maxLength = a.maxLen;
    el.spellcheck = false;
    el.autocomplete = 'off';
    const now = () => {
      const x = S.getValue(a.id, { value: a.fieldValue }).value;
      return Array.isArray(x) ? x.join('\n') : x === null || x === undefined ? '' : String(x);
    };
    el.value = now();
    el.addEventListener('focus', () => { el.value = now(); });
    const commit = () => {
      if (el.value !== now()) {
        store(a.id, el.value);
        redraw([p.n - 1]);
      }
    };
    el.addEventListener('change', commit);
    el.addEventListener('blur', commit);
    if (!a.multiLine)
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.blur(); });
  } else if (a.fieldType === 'Btn' && (a.checkBox || a.radioButton)) {
    el = document.createElement('div');
    el.setAttribute('role', a.checkBox ? 'checkbox' : 'radio');
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const touched = [p.n - 1];
      if (a.checkBox) {
        let on = S.getValue(a.id, { value: a.exportValue === a.fieldValue }).value;
        if (typeof on === 'string')
          on = on !== 'Off';
        on = !on;
        // (boxes with one name and another export value: off, as in PDF.js)
        for (const f of others(a)) {
          if (on && f.exportValues !== a.exportValue) {
            store(f.id, false);
            touched.push(f.page);
          }
        }
        store(a.id, on);
      } else {
        for (const f of others(a)) {
          store(f.id, false);
          touched.push(f.page);
        }
        store(a.id, true);
      }
      redraw(touched);
    });
  } else if (a.fieldType === 'Ch' && Array.isArray(a.options) && a.options.length) {
    el = document.createElement('div');
    el.setAttribute('role', 'listbox');
    el.addEventListener('click', (e) => {
      e.preventDefault();
      const x = S.getValue(a.id, { value: a.fieldValue }).value;
      const chosen = new Set(Array.isArray(x) ? x : x === null || x === undefined ? [] : [String(x)]);
      const rows = a.options.slice(0, 1000).map((o) => {
        const val = String(o.exportValue ?? o.displayValue ?? '');
        return { text: String(o.displayValue ?? val), on: chosen.has(val), val };
      });
      sheet(a.alternativeText || a.fieldName || 'Choose', rows.map((r) => ({
        text: r.text, on: r.on,
        go: (row) => {
          if (a.multiSelect) {
            r.on = !r.on;
            row.classList.toggle('on', r.on);
            store(a.id, rows.filter((y) => y.on).map((y) => y.val));
            redraw([p.n - 1]);
            return true;   // the list stays
          }
          store(a.id, r.val);
          redraw([p.n - 1]);
          return false;
        },
      })));
    });
  } else {
    return;
  }
  el.classList.add('field', a.fieldType === 'Tx' ? 'text' : 'tap');
  el.dataset.id = a.id;
  const h = place(el, a.rect, v);
  if (a.fieldType === 'Tx') {
    // the field's own size, or one that fits it (in PDF units: the page's
    // --total-scale-factor makes them CSS px)
    const fs = (a.defaultAppearanceData && a.defaultAppearanceData.fontSize) || (a.multiLine ? 12 : Math.max(6, Math.min(h * 0.7, 16)));
    el.style.fontSize = `calc(var(--total-scale-factor) * ${fs}px)`;
  }
  p.el.append(el);
}

async function goTo(dest) {
  try {
    const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(d) || !d.length)
      return;
    const i = typeof d[0] === 'number' ? d[0] : await doc.getPageIndex(d[0]);
    if (pages[i])
      pages[i].el.scrollIntoView();
  } catch (e) { /* not a place in this document */ }
}

// The page counter: the page in the middle of the screen, shown while the
// pages move, then gone; Myoni told which page it is (to come back to).
function where() {
  if (!pages.length)
    return;
  const s = seen(), mid = (s.top + s.bottom) / 2;
  let n = 1;
  for (const p of pages) {
    const b = pageBox(p);
    if (b.top <= mid)
      n = p.n;
    else
      break;
  }
  if (n !== current) {
    current = n;
    count.textContent = `${n} / ${pages.length}`;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => {
      if (current !== sentPage) {
        sentPage = current;
        bridge.page(current);
      }
    }, 400);
  }
  count.classList.add('on');
  clearTimeout(countTimer);
  countTimer = setTimeout(() => count.classList.remove('on'), 1200);
}

let moveTimer = 0;
function moved() {
  where();
  clearTimeout(moveTimer);
  moveTimer = setTimeout(work, 200);   // a zoom: sharper once it rests
}
addEventListener('scroll', moved, { passive: true });
if (vv()) {
  vv().addEventListener('scroll', moved);
  vv().addEventListener('resize', moved);
}
let lastW = innerWidth;
addEventListener('resize', () => {
  // a new width: all drawn again (the keyboard changes the height only)
  if (innerWidth !== lastW) {
    lastW = innerWidth;
    for (const p of pages) {
      p.ratio = 0;
      scaleVar(p);
    }
  }
  moved();
});
addEventListener('contextmenu', (e) => e.preventDefault());

async function open(o) {
  const root = document.documentElement;
  root.classList.toggle('light', !!(o.look && o.look.dark === false));
  if (o.look && /^#[0-9a-f]{3,8}$/i.test(o.look.hl || ''))
    root.style.setProperty('--hl', o.look.hl);
  document.title = o.host || 'PDF';
  let data;
  try {
    data = await fetchDoc(o.doc);
  } catch (e) {
    return fail(e && e.status === 413 ? 'This PDF is too large to show here.' : "This PDF couldn't be loaded.", e && e.message);
  }
  bar.className = 'done';
  fill.style.width = '100%';
  const task = pdfjs.getDocument({
    data,
    password: typeof o.password === 'string' ? o.password : undefined,
    cMapUrl: './vendor/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: './vendor/standard_fonts/',
    wasmUrl: './vendor/wasm/',
    iccUrl: './vendor/iccs/',
    enableXfa: false,
  });
  // a password: Myoni's dialog (reason 2: the last one was wrong); Cancel
  // leaves the message and Download PDF
  let cancelled = false;
  task.onPassword = (update, reason) => {
    bridge.password(reason, (pw) => {
      if (pw === null) {
        cancelled = true;
        task.destroy().catch(() => {});
        fail('This PDF has a password. Without it, it can be saved and opened in Documents.', 'password not given');
      } else {
        update(pw);
      }
    });
  };
  try {
    doc = await task.promise;
  } catch (e) {
    if (cancelled)
      return;
    return fail(e && e.name === 'PasswordException' ? 'This PDF has a password.'
      : "Myoni can't show this PDF.", e && `${e.name}: ${e.message}`);
  }
  let title = '';
  try {
    const m = await doc.getMetadata();
    title = (m && m.info && typeof m.info.Title === 'string' && m.info.Title.trim()) || '';
  } catch (e) { /* none */ }
  try {
    outline = flatten(await doc.getOutline());
  } catch (e) { /* none */ }
  // a form: its fields, and the values filled in before (a tab switch)
  try {
    const f = await doc.getFieldObjects();
    fieldObjs = f instanceof Map ? f : null;
  } catch (e) { /* none */ }
  if (o.values && typeof o.values === 'object')
    for (const [id, value] of Object.entries(o.values))
      doc.annotationStorage.setValue(id, { value });
  bridge.info(title, doc.numPages, outline.length > 0);
  if (title)
    document.title = title;
  const first = await doc.getPage(1);
  const v1 = first.getViewport({ scale: 1 });
  const io = new IntersectionObserver((ents) => {
    for (const e of ents)
      pages[Number(e.target.dataset.n) - 1].near = e.isIntersecting;
    work();
  }, { rootMargin: '150% 0px' });
  for (let i = 1; i <= doc.numPages; i++) {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.n = String(i);
    el.style.aspectRatio = `${v1.width} / ${v1.height}`;
    pagesEl.appendChild(el);
    pages.push({ n: i, el, w: v1.width, h: v1.height, page: i === 1 ? first : null, canvas: null, ratio: 0, near: false, task: null, linked: false });
  }
  // each page's own size (pages differ); then to the page last read
  const start = Math.max(1, Math.min(doc.numPages, Number(o.page) | 0 || 1));
  for (const p of pages) {
    if (!p.page)
      p.page = await doc.getPage(p.n);
    const v = p.page.getViewport({ scale: 1 });
    if (v.width !== p.w || v.height !== p.h) {
      p.w = v.width;
      p.h = v.height;
      p.el.style.aspectRatio = `${v.width} / ${v.height}`;
      p.ratio = 0;
    }
    if (p.n === start && start > 1)
      p.el.scrollIntoView();
    if (p.n === 1 || p.n === start)
      for (const q of pages)
        io.observe(q.el);   // (observed once the first sizes are in)
    if (p.n > start + 50)
      break;   // the rest as it comes (below)
  }
  where();
  // the rest of the sizes, a few at a time
  for (const p of pages) {
    if (p.page)
      continue;
    p.page = await doc.getPage(p.n);
    const v = p.page.getViewport({ scale: 1 });
    if (v.width !== p.w || v.height !== p.h) {
      p.w = v.width;
      p.h = v.height;
      p.el.style.aspectRatio = `${v.width} / ${v.height}`;
    }
  }
}

// ---- find (Myoni's find bar, main/pdf.js find): the document's text, page
// by page (PDF.js's text content, as the text layer has it: an item's text,
// a line break after an item that ends one), any case; the matches counted
// in every page, the current one shown and marked in its page's text layer
// (CSS highlights: pdf-find, pdf-find-cur).
const find = { text: '', list: [], cur: null, seq: 0 };
const pageTexts = [];
async function pageText(i) {
  if (pageTexts[i] === undefined) {
    const p = pages[i];
    if (!p.page)
      p.page = await doc.getPage(p.n);
    const tc = await p.page.getTextContent({ disableNormalization: true });
    pageTexts[i] = tc.items.map((it) => (typeof it.str === 'string' ? it.str + (it.hasEOL ? '\n' : '') : '')).join('').toLowerCase();
  }
  return pageTexts[i];
}
function occurrences(hay, needle) {
  const at = [];
  for (let i = hay.indexOf(needle); i >= 0 && at.length < 1000; i = hay.indexOf(needle, i + needle.length))
    at.push(i);
  return at;
}
// the text layer's text as find counts it, and where each character is
function layerText(div) {
  let str = '';
  const map = [];   // [offset in str, text node]
  for (const el of div.querySelectorAll('span:not(.markedContent), br')) {
    if (el.tagName === 'BR') {
      str += '\n';
      continue;
    }
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        map.push([str.length, n]);
        str += n.data;
      }
    }
  }
  return { str: str.toLowerCase(), map };
}
function rangeIn(lt, start, len) {
  const at = (off) => {
    let k = 0;
    while (k + 1 < lt.map.length && lt.map[k + 1][0] <= off)
      k++;
    const [base, node] = lt.map[k] || [];
    return node ? [node, Math.max(0, Math.min(node.data.length, off - base))] : null;
  };
  const a = at(start), b = at(start + len);
  if (!a || !b)
    return null;
  const r = document.createRange();
  try {
    r.setStart(a[0], a[1]);
    r.setEnd(b[0], b[1]);
  } catch (e) {
    return null;
  }
  return r;
}
function findMarks() {
  if (!window.CSS || !CSS.highlights)
    return;
  const all = [], cur = [];
  if (find.text) {
    for (const p of pages) {
      if (!p.text)
        continue;
      const lt = layerText(p.text);
      occurrences(lt.str, find.text).forEach((off, k) => {
        const r = rangeIn(lt, off, find.text.length);
        if (!r)
          return;
        if (find.cur && find.cur.page === p.n - 1 && find.cur.k === k)
          cur.push(r);
        else
          all.push(r);
      });
    }
  }
  CSS.highlights.set('pdf-find', new Highlight(...all));
  CSS.highlights.set('pdf-find-cur', new Highlight(...cur));
}
async function showMatch() {
  const m = find.cur;
  if (!m)
    return;
  const p = pages[m.page];
  const b = pageBox(p), s = seen();
  if (b.bottom < s.top || b.top > s.bottom)
    p.el.scrollIntoView({ block: 'center' });
  await textLayer(p);
  if (find.cur !== m)
    return;
  findMarks();
  const lt = layerText(p.text);
  const off = occurrences(lt.str, find.text)[m.k];
  const r = off === undefined ? null : rangeIn(lt, off, find.text.length);
  const rr = r && r.getBoundingClientRect();
  if (rr && rr.height) {
    const v = vv(), top = v ? v.offsetTop : 0, h = v ? v.height : innerHeight;
    if (rr.top < top + h * 0.15 || rr.bottom > top + h * 0.75)
      scrollBy(0, rr.top - top - h * 0.35);
  }
}
async function runFind(o) {
  const seq = ++find.seq;
  if (o.stop || !o.text) {
    find.text = '';
    find.list = [];
    find.cur = null;
    findMarks();
    if (!o.stop)
      bridge.found(0, 0);
    return;
  }
  const text = o.text.toLowerCase();
  if (text !== find.text || !o.next) {
    // a new search: every page's matches, from the page in sight on
    find.text = text;
    find.list = [];
    find.cur = null;
    for (let i = 0; i < pages.length; i++) {
      const hay = await pageText(i);
      if (seq !== find.seq)
        return;   // typed on
      occurrences(hay, text).forEach((_, k) => find.list.push({ page: i, k }));
    }
    const from = Math.max(0, current - 1);
    find.cur = find.list.find((m) => m.page >= from) || find.list[0] || null;
  } else if (find.list.length) {
    const i = find.list.indexOf(find.cur);
    const n = find.list.length;
    find.cur = find.list[((i < 0 ? 0 : i) + (o.back ? n - 1 : 1)) % n];
  }
  bridge.found(find.cur ? find.list.indexOf(find.cur) + 1 : 0, find.list.length);
  findMarks();
  showMatch();
}
bridge.onFind((o) => {
  if (doc)
    runFind(o).catch((e) => console.warn(`find: ${e && e.message}`));
});

// ---- the outline (the page menu's Contents): a list over the pages; a tap
// on an entry goes to its place (or its web address, in the tab)
let outline = [];
function flatten(items, depth = 0, out = []) {
  for (const it of items || []) {
    if (out.length >= 2000)
      break;
    const title = String(it.title || '').replace(/\s+/g, ' ').trim();
    if (title)
      out.push({ title: title.slice(0, 300), depth: Math.min(depth, 6), dest: it.dest || null, url: it.url || '' });
    if (it.items && it.items.length)
      flatten(it.items, depth + 1, out);
  }
  return out;
}
// A list over the pages (Contents; a choice field's choices): rows
// {text, depth?, on?, go(row) -> true to stay open}.
function sheet(title, rows) {
  const box = $('toc'), list = $('toclist');
  $('toctitle').textContent = title;
  list.textContent = '';
  for (const r of rows) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tocitem';
    b.classList.toggle('on', !!r.on);
    b.style.setProperty('--depth', String(r.depth || 0));
    b.textContent = r.text;
    b.addEventListener('click', () => {
      if (!r.go(b))
        box.hidden = true;
    });
    list.append(b);
  }
  box.hidden = false;
  list.scrollTop = 0;
}
function contents() {
  if (!$('toc').hidden && $('toctitle').textContent === 'Contents') {
    $('toc').hidden = true;
    return;
  }
  sheet('Contents', outline.map((it) => ({
    text: it.title, depth: it.depth,
    go: () => {
      if (it.dest)
        goTo(it.dest);
      else if (/^https?:/i.test(it.url))
        bridge.link(it.url);
      return false;
    },
  })));
}
$('tocclose').addEventListener('click', () => { $('toc').hidden = true; });
// Download PDF on a filled form (main/pdf.js download): the copy with the
// values in it (a field being typed in first)
bridge.onSave(async () => {
  if (!doc)
    return;
  if (document.activeElement && document.activeElement.classList.contains('field'))
    document.activeElement.blur();
  try {
    bridge.saved(await doc.saveDocument());
  } catch (e) {
    console.warn(`saving the filled copy: ${e && e.message}`);
  }
});
bridge.onContents(() => {
  if (outline.length)
    contents();
});

bridge.onOpen((o) => {
  if (!o || typeof o !== 'object' || typeof o.doc !== 'string')
    return;
  open(o).catch((e) => fail("This PDF couldn't be shown.", e && e.message));
});
