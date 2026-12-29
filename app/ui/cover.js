// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// cover.js -- draws Myoni's cover (its tile in the app switcher) for
// main/lipstick.js, in the ambience's colours and font. The background stays
// clear: lipstick draws the cover background under it, as for Silica's
// covers. The bottom is left free when lipstick draws a cover button there.
//   media: the artwork (or the tab's picture), title, artist
//   page:  a snapshot of the page, its title and site; with another tab
//          playing (q.now), a note and its title and artist or site above
//          the button row
'use strict';

(() => {
  const api = window.myoni;
  const css = (k, d) => getComputedStyle(document.documentElement).getPropertyValue(k).trim() || d;
  const FONT = '"Sail Sans Pro Light", "Source Sans Pro", sans-serif';

  function load(src) {
    if (!src)
      return Promise.resolve(null);
    const img = new Image();
    img.src = src;
    return img.decode().then(() => img, () => null);
  }

  // Lines of text that fit the width, at most max; the last ends in "…".
  // (300 characters are more than fit; each cut below measures the rest again)
  function wrap(g, text, width, max) {
    text = String(text || '').slice(0, 300);
    const words = text.replace(/\s+/g, ' ').trim().split(' ');
    const lines = [];
    let cur = '';
    for (let i = 0; i < words.length; i++) {
      let w = words[i];
      // a word too long for a line is cut
      while (g.measureText(w).width > width && w.length > 1) {
        if (!cur) {
          let k = w.length;
          while (k > 1 && g.measureText(w.slice(0, k)).width > width)
            k--;
          lines.push(w.slice(0, k));
          w = w.slice(k);
          if (lines.length === max)
            break;
        } else {
          break;
        }
      }
      if (lines.length === max)
        break;
      const next = cur ? `${cur} ${w}` : w;
      if (g.measureText(next).width <= width) {
        cur = next;
      } else {
        lines.push(cur);
        cur = w;
        if (lines.length === max)
          break;
      }
    }
    if (lines.length < max && cur)
      lines.push(cur);
    const used = lines.join(' ').length;
    if (lines.length && used < text.replace(/\s+/g, ' ').trim().length) {
      let last = lines[lines.length - 1];
      while (last && g.measureText(last + '…').width > width)
        last = last.slice(0, -1);
      lines[lines.length - 1] = last + '…';
    }
    return lines;
  }

  // The picture fills the top, faded out into the background below.
  function picture(g, img, w, top) {
    const s = Math.max(w / img.naturalWidth, top / img.naturalHeight);
    const iw = img.naturalWidth * s;
    const ih = img.naturalHeight * s;
    g.save();
    g.beginPath();
    g.rect(0, 0, w, top);
    g.clip();
    // a page snapshot keeps its top (the head of the page); artwork its middle
    g.drawImage(img, (w - iw) / 2, img.naturalHeight > img.naturalWidth * 1.2 ? 0 : (top - ih) / 2, iw, ih);
    g.restore();
    g.save();
    g.globalCompositeOperation = 'destination-out';
    const f = g.createLinearGradient(0, top * 0.45, 0, top);
    f.addColorStop(0, 'rgba(0,0,0,0)');
    f.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = f;
    g.fillRect(0, 0, w, top);
    g.restore();
  }

  // A web app's icon (main/webapps.js): a rounded square, the site's icon
  // filling it if big and opaque, else on white; the first letter if none.
  async function icon(q) {
    const s = Math.max(32, Math.min(512, q.w | 0));
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    const r = s * 0.22;
    g.beginPath();
    g.roundRect(0, 0, s, s, r);
    g.clip();
    const img = await load(q.img);
    let opaque = false;
    if (img && img.naturalWidth >= 120) {
      // corners and edge middles opaque: it is a full picture
      const t = document.createElement('canvas');
      t.width = t.height = 16;
      const tg = t.getContext('2d');
      tg.drawImage(img, 0, 0, 16, 16);
      const d = tg.getImageData(0, 0, 16, 16).data;
      opaque = [0, 15, 240, 255, 7, 112, 127, 247].every((i) => d[i * 4 + 3] > 240);
    }
    if (img && opaque) {
      g.drawImage(img, 0, 0, s, s);
    } else if (img) {
      g.fillStyle = '#fff';
      g.fillRect(0, 0, s, s);
      const m = s * 0.16;
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, m, m, s - 2 * m, s - 2 * m);
    } else {
      const col = /^#[0-9a-f]{3,8}$|^rgb/i.test(String(q.color || '')) ? q.color : css('--hlbg', '#2f9be0');
      g.fillStyle = col;
      g.fillRect(0, 0, s, s);
      g.fillStyle = '#fff';
      g.font = `${Math.round(s * 0.56)}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(q.letter || '?').toUpperCase(), s / 2, s * 0.53);
    }
    return c.toDataURL('image/png');
  }

  async function draw(q) {
    if (q.kind === 'icon')
      return icon(q);
    const w = Math.max(60, Math.min(1200, q.w | 0));
    const h = Math.max(60, Math.min(2000, q.h | 0));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    try {
      await document.fonts.ready;
    } catch (e) { /* the fallback font */ }
    g.textRendering = 'geometricPrecision';   // letters where they belong, not on whole pixels
    const pad = Math.round(w * 0.075);
    const free = q.buttons ? Math.round(h * 0.2) : Math.round(h * 0.05);  // lipstick's button row
    const img = await load(q.img);
    // the picture takes the room lipstick's button row would
    const top = img ? Math.round(h * (q.kind === 'media' ? 0.5 : q.buttons ? 0.46 : 0.62)) : Math.round(h * 0.12);
    if (img)
      picture(g, img, w, top);

    const primary = css('--primary', '#fff');
    const hl = css('--hl', '#6fcfff');
    const secondary = css('--secondary', 'rgba(255,255,255,0.6)');
    g.textBaseline = 'top';
    let y = img ? top - Math.round(h * 0.04) : top;
    // what plays in another tab: two small lines above the button row
    const nowSize = Math.round(w * 0.078);
    const nowH = q.now ? Math.round(nowSize * 2.6) : 0;
    const room = h - free - y - nowH;

    const big = Math.round(w * 0.106);
    g.font = `${big}px ${FONT}`;
    g.fillStyle = primary;
    const titleLines = wrap(g, q.title, w - 2 * pad, Math.max(1, Math.min(4, Math.floor((room * 0.7) / (big * 1.2)))));
    for (const l of titleLines) {
      g.fillText(l, pad, y);
      y += Math.round(big * 1.2);
    }
    if (q.sub) {
      const small = Math.round(w * 0.088);
      y += Math.round(small * 0.25);
      g.font = `${small}px ${FONT}`;
      g.fillStyle = q.kind === 'media' ? secondary : hl;
      let lines;
      if (q.kind !== 'media' && !/\s/.test(q.sub)) {
        // a host: cut at its start, its end says which site
        let s = q.sub.slice(-200), cut = s !== q.sub;
        while (s.length > 1 && g.measureText((cut ? '…' : '') + s).width > w - 2 * pad) {
          s = s.slice(1);
          cut = true;
        }
        lines = [(cut ? '…' : '') + s];
      } else {
        lines = wrap(g, q.sub, w - 2 * pad, q.kind === 'media' ? 2 : 1);
      }
      for (const l of lines) {
        if (y + small > h - free - nowH)
          break;
        g.fillText(l, pad, y);
        y += Math.round(small * 1.2);
      }
    }
    if (q.now) {
      const ny = h - free - nowH;
      const ic = Math.round(nowSize * 1.1);   // a note, drawn
      g.save();
      g.strokeStyle = g.fillStyle = q.now.playing ? hl : secondary;
      g.lineWidth = Math.max(1, nowSize * 0.09);
      const nx = pad, nt = ny + nowSize * 0.15;
      g.beginPath();
      g.ellipse(nx + ic * 0.28, nt + ic * 0.78, ic * 0.2, ic * 0.15, -0.35, 0, Math.PI * 2);
      g.fill();
      g.beginPath();
      g.moveTo(nx + ic * 0.46, nt + ic * 0.76);
      g.lineTo(nx + ic * 0.46, nt + ic * 0.05);
      g.quadraticCurveTo(nx + ic * 0.62, nt + ic * 0.3, nx + ic * 0.9, nt + ic * 0.38);
      g.stroke();
      g.restore();
      const tx = pad + ic + Math.round(nowSize * 0.4), tw = w - tx - pad;
      g.font = `${nowSize}px ${FONT}`;
      g.fillStyle = primary;
      const nl = wrap(g, q.now.title, tw, 1);
      if (nl.length)
        g.fillText(nl[0], tx, ny);
      if (q.now.sub) {
        g.fillStyle = secondary;
        const sl = wrap(g, q.now.sub, tw, 1);
        if (sl.length)
          g.fillText(sl[0], tx, ny + Math.round(nowSize * 1.2));
      }
    }
    if (!q.buttons && q.kind === 'page' && q.count > 1 && !q.now) {
      const small = Math.round(w * 0.078);
      g.font = `${small}px ${FONT}`;
      g.fillStyle = secondary;
      const t = `${q.count} tabs${q.priv ? ' · private' : ''}`;
      g.fillText(t, pad, h - free - small * 1.3);
    }
    return c.toDataURL('image/png');
  }

  api.on('cover', (q) => {
    if (!q || typeof q !== 'object')
      return;
    draw(q).then((png) => api.send('cover', { id: q.id, png }),
                 () => api.send('cover', { id: q.id, png: null }));
  });
})();
