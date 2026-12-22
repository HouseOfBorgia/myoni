// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// dom.js -- included in preload/page.js, preload/written.js, preload/pdf.js and
// preload/bar.js (tools/gen-preload.py).

// Myoni's own bits in pages are built with DOM calls, never innerHTML: pages
// with Trusted Types (YouTube) make an innerHTML assignment throw, here too.
function h(tag, attrs, kids) {
  const svg = /^(svg|path)$/.test(tag);
  const e = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {}))
    e.setAttribute(k, v);
  for (const k of kids || [])
    e.append(k);
  return e;
}
function styleEl(css) {
  const st = document.createElement('style');
  st.textContent = css;
  return st;
}
// Styles for Myoni's shadow roots, as a constructed sheet: a page's CSP
// (style-src without 'unsafe-inline': Stripe's checkout) blocks a <style>
// element, here too, and a constructed sheet is not its to block. With the
// <style> blocked the handle picture drew at its own pixel size, so
// enormous on the phone (2026-12-19; PC: 200 px for 20 under such a CSP).
function styleInto(root, css) {
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    root.adoptedStyleSheets = [sheet];
    return;
  } catch (e) { /* no constructed sheets */ }
  root.append(styleEl(css));
}
