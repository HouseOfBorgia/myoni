// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// artwork.js -- which picture stands for what a tab plays, on Myoni's cover
// (main/lipstick.js):
//   PAGE       code run in the page's document but a world of its own, so
//              the page's scripts can't change what it calls; every text cut
//              to what is used: { title, artist, art: [{src, sizes}],
//              own } -- navigator.mediaSession's, and `own`, the picture the
//              page names for itself (og:image, for link previews): an album's
//              on Bandcamp, which has no mediaSession
//   pick(r)    the address to fetch, or null
// What the page says is only read here; the fetch is safefetch.js's.
'use strict';

const WIDE = 480;    // px: enough for the cover, about 370 px wide on the phone
const HUGE = 1600;   // more than this only if there is nothing else

// (og:image only when the page's own address says it is about this page:
// a site that swaps its pages by script may leave an earlier one's behind)
const PAGE = `(() => {
  // (a longer address is no picture: a data: one of 4 MB is 5.6e6)
  const cut = (s, n) => { s = String(s || ''); return s.length > n ? '' : s; };
  const text = (s) => String(s || '').slice(0, 300);
  let sum = 0;
  const m = navigator.mediaSession && navigator.mediaSession.metadata;
  const art = m ? Array.from(m.artwork || []).slice(0, 20).map((a) => ({ src: cut(a.src, 6e6), sizes: cut(a.sizes, 200) })).filter((a) => (sum += a.src.length) <= 6e6) : [];
  let own = '';
  try {
    const q = (s, k) => { const e = document.querySelector(s); return (e && e.getAttribute(k)) || ''; };
    const img = q('meta[property="og:image"]', 'content');
    const at = q('meta[property="og:url"]', 'content') || q('link[rel="canonical"]', 'href');
    const path = (u) => u.pathname.replace(/\\/+$/, '');
    if (img && at && path(new URL(at, location.href)) === path(location))
      own = cut(new URL(img, location.href).href, 1e5);
  } catch (e) { /* no address */ }
  return { title: m ? text(m.title) : '', artist: m ? text(m.artist) : '', art, own };
})()`;

const usable = (s) => /^https?:|^data:image\//.test(s);

// The smallest picture that is big enough, else the biggest smaller one, else
// one of unknown size, else a huge one, else the page's own.
function pick(r) {
  let best = null, bestRank = [0, 0];
  for (const a of Array.isArray(r && r.art) ? r.art.slice(0, 20) : []) {
    const src = String((a && a.src) || '');
    if (!usable(src))
      continue;
    // ("500x500"; SoundCloud says "Square500xSquare500", which left its first
    // picture, 20 px, on the cover: phone 2026-12-27)
    const sizes = String(a.sizes || '').slice(0, 200).toLowerCase().split(/\s+/)
      .map((s) => (s === 'any' ? WIDE : Number((/\d{1,5}/.exec(s) || [0])[0])));
    const n = Math.max(0, ...sizes);
    const rank = n >= WIDE && n <= HUGE ? [4, -n] : n > HUGE ? [1, -n] : n ? [3, n] : [2, 0];
    if (rank[0] > bestRank[0] || (rank[0] === bestRank[0] && rank[1] > bestRank[1])) {
      best = src;
      bestRank = rank;
    }
  }
  const own = String((r && r.own) || '');
  return best || (usable(own) ? own : null);
}

module.exports = { PAGE, pick };
