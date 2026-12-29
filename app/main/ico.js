// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// ico.js -- a site's favicon.ico, which Electron's nativeImage can't read:
// the picture in it that suits best, as { png } (a whole PNG file: imgsize.js
// says its size) or { width, height, bgra } (premultiplied, top row first),
// or null. The file is the site's: every length is checked against it.
'use strict';

const MOST = 256;   // px a side: the format's own limit

// want: px a side; the smallest picture at least that big, else the biggest
function ico(b, want = 64) {
  if (b.length < 22 || b.readUInt16LE(0) !== 0 || b.readUInt16LE(2) !== 1)
    return null;
  const list = [];
  const n = Math.min(b.readUInt16LE(4), 64);
  for (let i = 0; i < n && 22 + i * 16 <= b.length; i++) {
    const at = 6 + i * 16;
    const size = b.readUInt32LE(at + 8), off = b.readUInt32LE(at + 12);
    if (size >= 40 && off <= b.length && size <= b.length - off)
      list.push({ side: b[at] || 256, bits: b.readUInt16LE(at + 6), data: b.subarray(off, off + size) });
  }
  list.sort((x, y) => {
    const big = (y.side >= want) - (x.side >= want);
    return big || (x.side >= want ? x.side - y.side : y.side - x.side) || y.bits - x.bits;
  });
  for (const e of list) {
    if (e.data.readUInt32BE(0) === 0x89504e47)
      return { png: e.data };
    const r = dib(e.data);
    if (r)
      return r;
  }
  return null;
}

// A bitmap without its file header, twice as high as the picture: the
// colours, then a mask of one bit a pixel (1 = clear), bottom row first.
function dib(d) {
  const head = d.readUInt32LE(0), w = d.readInt32LE(4), h = d.readInt32LE(8) / 2;
  const bits = d.readUInt16LE(14), packed = d.readUInt32LE(16);
  if (head < 40 || head > d.length || packed !== 0 || !Number.isInteger(h) || w < 1 || h < 1 || w > MOST || h > MOST ||
      ![1, 4, 8, 24, 32].includes(bits))
    return null;
  const said = d.readUInt32LE(32);
  const colours = bits <= 8 ? (said > 0 && said <= 1 << bits ? said : 1 << bits) : 0;
  const row = Math.ceil((w * bits) / 32) * 4, maskRow = Math.ceil(w / 32) * 4;
  const px = head + colours * 4, mask = px + row * h;
  if (mask > d.length)
    return null;
  const masked = mask + maskRow * h <= d.length;
  const out = Buffer.alloc(w * h * 4);
  // (32 bits with every alpha 0: an old file without any, the mask counts)
  let alpha = false;
  if (bits === 32)
    for (let i = px + 3; i < mask && !alpha; i += 4)
      alpha = d[i] !== 0;
  for (let y = 0; y < h; y++) {
    const from = px + (h - 1 - y) * row, m = mask + (h - 1 - y) * maskRow;
    for (let x = 0; x < w; x++) {
      let at;
      if (bits >= 24) {
        at = from + x * (bits / 8);
      } else {
        const v = d[from + ((x * bits) >> 3)] >> (8 - bits - ((x * bits) & 7)) & ((1 << bits) - 1);
        if (v >= colours)
          continue;
        at = head + v * 4;
      }
      const a = alpha ? d[at + 3] : masked && (d[m + (x >> 3)] >> (7 - (x & 7))) & 1 ? 0 : 255;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++)
        out[o + c] = Math.round((d[at + c] * a) / 255);
      out[o + 3] = a;
    }
  }
  return { width: w, height: h, bgra: out };
}

module.exports = { ico };
