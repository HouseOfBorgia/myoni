// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// imgsize.js -- a picture's type and size in pixels, from its header, before
// anything decodes it: a small file can say it is huge, and a page made the
// main process take 800 MB with 200 kB (tools/filetest.mjs). null: not one
// of these types, or one whose size a decoder could read another way.
'use strict';

function png(b) {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('latin1', 12, 16) !== 'IHDR')
    return null;
  return { type: 'image/png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

// Marker by marker up to the picture's data. A decoder skips what isn't a
// marker and takes some without a length (01, d0-d7): a file that leaves the
// path walked here can hide its real size, so it has none.
function jpeg(b) {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8)
    return null;
  let size = null;
  for (let i = 2; i + 4 <= b.length && b[i] === 0xff;) {
    const m = b[i + 1];
    if (m === 0xff) { i += 1; continue; }
    if (m === 0xda)                               // the picture's data
      return size;
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd9))
      return null;
    const len = b.readUInt16BE(i + 2);
    if (len < 2)
      return null;
    if (m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      if (size || i + 9 > b.length)
        return null;                              // two sizes: not one to trust
      size = { type: 'image/jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  return null;
}

function webp(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP')
    return null;
  const kind = b.toString('latin1', 12, 16);
  const type = 'image/webp';
  if (kind === 'VP8X')
    return { type, width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  if (kind === 'VP8L' && b[20] === 0x2f) {
    const v = b.readUInt32LE(21);
    return { type, width: 1 + (v & 0x3fff), height: 1 + ((v >>> 14) & 0x3fff) };
  }
  if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a)
    return { type, width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  return null;
}

const sizeOf = (b) => png(b) || jpeg(b) || webp(b);

module.exports = { sizeOf };
