// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// pdf-view.js -- Myoni's PDF viewer page (ui/pdf.html, main/pdf.js). PDF.js
// (vendor/pdfjs) draws the pages one under another, to fit the width, only
// those near the screen; after a pinch zoom the pages in sight are drawn
// again sharper (the others stay at the plain size: memory). Pages far away
// are let go. A link in a page opens in the tab (a web address) or goes to
// its page; the page counter shows while the pages move.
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

async function draw(p, ratio) {
  const cssW = p.el.clientWidth;
  if (!cssW)
    return;
  if (!p.page)
    p.page = await doc.getPage(p.n);
  let vp = p.page.getViewport({ scale: (cssW / p.w) * ratio });
  if (vp.width * vp.height > MAX_PIXELS)
    vp = p.page.getViewport({ scale: (cssW / p.w) * ratio * Math.sqrt(MAX_PIXELS / (vp.width * vp.height)) });
  const c = document.createElement('canvas');
  c.width = Math.floor(vp.width);
  c.height = Math.floor(vp.height);
  p.task = p.page.render({ canvas: c, viewport: vp });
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

// A page's links: web addresses to the tab, the document's own to their page.
async function links(p) {
  const list = await p.page.getAnnotations({ intent: 'display' });
  const v = p.page.getViewport({ scale: 1 });
  for (const a of list) {
    if (a.subtype !== 'Link' || !Array.isArray(a.rect))
      continue;
    const url = a.url || a.unsafeUrl || '';
    if (!url && !a.dest)
      continue;
    // (the rectangle's corners in the page as shown: PDF.js 6 has points only)
    const [x1, y1] = v.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [x2, y2] = v.convertToViewportPoint(a.rect[2], a.rect[3]);
    const el = document.createElement('div');
    el.className = 'link';
    el.setAttribute('role', 'link');
    el.style.left = `${(Math.min(x1, x2) / v.width) * 100}%`;
    el.style.top = `${(Math.min(y1, y2) / v.height) * 100}%`;
    el.style.width = `${(Math.abs(x2 - x1) / v.width) * 100}%`;
    el.style.height = `${(Math.abs(y2 - y1) / v.height) * 100}%`;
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
addEventListener('resize', () => {
  for (const p of pages)
    p.ratio = 0;   // a new width: all drawn again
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
  try {
    doc = await pdfjs.getDocument({
      data,
      cMapUrl: './vendor/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: './vendor/standard_fonts/',
      wasmUrl: './vendor/wasm/',
      iccUrl: './vendor/iccs/',
      enableXfa: false,
    }).promise;
  } catch (e) {
    return fail(e && e.name === 'PasswordException' ? "This PDF has a password. Myoni can't open those yet: Documents can."
      : "Myoni can't show this PDF.", e && `${e.name}: ${e.message}`);
  }
  let title = '';
  try {
    const m = await doc.getMetadata();
    title = (m && m.info && typeof m.info.Title === 'string' && m.info.Title.trim()) || '';
  } catch (e) { /* none */ }
  bridge.info(title, doc.numPages);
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

bridge.onOpen((o) => {
  if (!o || typeof o !== 'object' || typeof o.doc !== 'string')
    return;
  open(o).catch((e) => fail("This PDF couldn't be shown.", e && e.message));
});
