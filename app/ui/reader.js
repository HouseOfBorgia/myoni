// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// reader.js -- the reader view's page: puts the article in, cleaned. The
// article is the site's HTML (by Readability), so everything that could run
// or reach out besides pictures is dropped: scripts, frames, forms, styles,
// event attributes, javascript: links (the CSP blocks scripts as well).
'use strict';

(() => {
  const R = window.reader;
  const $ = (id) => document.getElementById(id);
  const DROP = 'script,style,link,meta,base,iframe,frame,frameset,object,embed,applet,form,input,' +
               'button,select,textarea,dialog,template,noscript,portal,svg script,math';
  const KEEP_ATTR = new Set(['href', 'src', 'srcset', 'sizes', 'alt', 'title', 'width', 'height', 'colspan',
                             'rowspan', 'lang', 'dir', 'start', 'reversed', 'type', 'datetime', 'cite', 'controls',
                             'poster', 'loading', 'decoding', 'viewbox', 'd', 'fill', 'stroke', 'xmlns']);

  function clean(html, base) {
    const doc = new DOMParser().parseFromString(String(html), 'text/html');
    for (const el of doc.body.querySelectorAll(DROP))
      el.remove();
    for (const el of doc.body.querySelectorAll('*')) {
      for (const a of [...el.attributes]) {
        const n = a.name.toLowerCase();
        if (!KEEP_ATTR.has(n)) {
          el.removeAttribute(a.name);
          continue;
        }
        if (n === 'href' || n === 'src' || n === 'poster' || n === 'cite') {
          let u = null;
          try {
            u = new URL(a.value, base);
          } catch (e) { /* bad */ }
          if (!u || !/^(https?|data):$/.test(u.protocol) || (u.protocol === 'data:' && n === 'href'))
            el.removeAttribute(a.name);
          else
            el.setAttribute(a.name, u.href);
        }
      }
      if (el.tagName === 'IMG') {
        el.setAttribute('loading', 'lazy');
        el.setAttribute('decoding', 'async');
      }
      if (el.tagName === 'VIDEO' || el.tagName === 'AUDIO')
        el.setAttribute('controls', '');
    }
    return doc.body.childNodes;
  }

  function look(l) {
    if (!l)
      return;
    const r = document.documentElement;
    r.classList.toggle('light', !l.dark);
    if (l.hl)
      r.style.setProperty('--hl', l.hl);
  }

  R.on('look', look);
  R.on('article', (a) => {
    look(a.look);
    if (a.lang)
      document.documentElement.lang = a.lang;
    if (a.dir === 'rtl')
      document.documentElement.dir = 'rtl';
    document.title = a.title || 'Reader view';
    $('site').textContent = a.site || a.host || '';
    $('title').textContent = a.title || '';
    $('byline').textContent = a.byline || '';
    $('body').replaceChildren(...clean(a.content, a.url));
  });

  // Links go to the tab (the main process closes this view).
  document.addEventListener('click', (e) => {
    const l = e.target.closest && e.target.closest('a[href]');
    if (!l)
      return;
    e.preventDefault();
    if (/^https?:/i.test(l.href))
      R.link(l.href);
  });
})();
