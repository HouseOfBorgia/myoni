// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// arttest.mjs -- the picture Myoni's cover shows for what plays
// (main/artwork.js), its page code run against stand-in pages:
//   node tools/arttest.mjs
import { createRequire } from 'node:module';
import vm from 'node:vm';

const { PAGE, pick } = createRequire(import.meta.url)('../app/main/artwork.js');
let bad = 0, n = 0;
function check(what, got, want) {
  n++;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  bad += !ok;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`}`);
}
const S = 'https://i.test/';
const art = (...l) => ({ art: l.map(([src, sizes]) => ({ src: S + src, sizes })) });
check('several sizes: the smallest that is big enough', pick(art(['a', '100x100'], ['c', '1000x1000'], ['b', '600x600'])), S + 'b');
check('only small ones: the biggest', pick(art(['a', '96x96'], ['b', '256x256'], ['c', '128x128'])), S + 'b');
check('small or huge: the small one', pick(art(['a', '3000x3000'], ['b', '256x256'])), S + 'b');
check('only a huge one: that', pick(art(['a', '3000x3000'])), S + 'a');
check('no sizes said: the first', pick(art(['a', ''], ['b', ''])), S + 'a');
check('several sizes in one', pick(art(['a', '256x256'], ['b', '96x96 512x512'])), S + 'b');
check('SoundCloud\'s way of saying sizes', pick(art(['20', 'Square20xSquare20'], ['200', 'Square200xSquare200'], ['500', 'Square500xSquare500'])), S + '500');
check('no address but http(s) and pictures', pick({ art: [{ src: 'file:///etc/passwd', sizes: '512x512' }, { src: 'blob:x' }], own: 'javascript:1' }), null);
check('the site\'s artwork before the page\'s own picture', pick({ ...art(['a', '96x96']), own: S + 'own' }), S + 'a');
check('nothing said', [pick(null), pick({}), pick({ art: 'x' })], [null, null, null]);

function page(href, tags, metadata) {
  const el = (k, v) => ({ getAttribute: (a) => (a === k ? v : null) });
  const find = { 'meta[property="og:image"]': tags.image && el('content', tags.image), 'meta[property="og:url"]': tags.url && el('content', tags.url),
                 'link[rel="canonical"]': tags.canonical && el('href', tags.canonical) };
  const navigator = { mediaSession: { metadata: metadata || null } };
  return vm.runInNewContext(PAGE, { navigator, document: { querySelector: (s) => find[s] || null }, location: new URL(href), URL });
}
const album = 'https://band.test/album/one';
check('an album page without media metadata: its own picture', pick(page(album, { image: S + 'cover.jpg', url: album })), S + 'cover.jpg');
check('... a relative address, canonical instead of og:url', pick(page(album + '/?x=1', { image: '/c.jpg', canonical: album })), 'https://band.test/c.jpg');
check('... another page\'s picture left behind: not used', pick(page('https://band.test/album/two', { image: S + 'cover.jpg', url: album })), null);
check('... nothing says which page it is of: not used', pick(page(album, { image: S + 'cover.jpg' })), null);
const r = page(album, { image: S + 'cover.jpg', url: album }, { title: 'T', artist: 'A', artwork: [{ src: S + 'track', sizes: '512x512' }] });
check('media metadata: its title, artist and artwork', [r.title, r.artist, pick(r)], ['T', 'A', S + 'track']);
console.log(`${n - bad}/${n} checks passed`);
process.exit(bad ? 1 : 0);
