// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// phonesharp.mjs -- development probe: does text lose sharpness as it
// scrolls, in Chromium's own output? Works on a running Myoni (the phone's,
// through an SSH tunnel to MYONI_DEBUG_PORT), on the open tab whose address
// contains <match>; nothing is navigated.
//   node tools/phonesharp.mjs steps <match> <out dir> [port]
//     the page put at scroll offsets a tenth of a CSS pixel apart (from where
//     it is), each frame captured through the compositor and measured: text
//     drawn between device pixels softens with the offset's fraction
//   node tools/phonesharp.mjs watch <match> <out dir> [seconds] [port]
//     every frame the compositor draws while someone scrolls (screencast),
//     each measured; frames in motion against frames at rest
// Sharpness: mean squared luminance gradient over the luminance variance
// (as tools/shimmer.mjs), in the middle of the view.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { connect, evalIn, sleep } from './cdp.mjs';

const [mode, match, out, a4, a5] = process.argv.slice(2);
const port = Number((mode === 'watch' ? a5 : a4) || 9222);
const secs = Number(mode === 'watch' ? a4 || 15 : 0);
mkdirSync(out, { recursive: true });

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const t = list.find((x) => x.type === 'page' && x.url.includes(match || 'http'));
if (!t)
  throw new Error(`no tab with ${match}: ${list.map((x) => x.url).join(' ')}`);
const c = connect(t.webSocketDebuggerUrl);
await c.ready;
console.log('tab', t.url.slice(0, 100));
const info = JSON.parse(await evalIn(c, 'JSON.stringify({ y: scrollY, zoom: devicePixelRatio, iw: innerWidth, ih: innerHeight })'));
console.log('page', JSON.stringify(info));
const frames = async () => evalIn(c, 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))');

function sharpness(files) {
  return JSON.parse(execFileSync('python3', ['-I', '-c', `
import sys, json
from PIL import Image
out = []
for f in sys.argv[1:]:
    im = Image.open(f).convert('L')
    w, h = im.size
    box = im.crop((w // 8, h // 5, w * 7 // 8, h * 4 // 5))
    px = box.load(); bw, bh = box.size
    e = 0; n = 0; s1 = 0; s2 = 0
    for yy in range(bh - 1):
        for xx in range(0, bw - 1, 2):
            a = px[xx, yy]
            e += (a - px[xx + 1, yy]) ** 2 + (a - px[xx, yy + 1]) ** 2
            n += 1; s1 += a; s2 += a * a
    var = max(s2 / n - (s1 / n) ** 2, 1e-9)
    out.append([w, h, round(e / n / var, 4), round(s1 / n, 1)])
print(json.dumps(out))
`, ...files], { maxBuffer: 1 << 26 }).toString());
}

const rows = [];
if (mode === 'steps') {
  const y0 = Math.round(info.y);
  for (let k = 0; k <= 25; k++) {
    const y = y0 + k * 0.1;
    await evalIn(c, `window.scrollTo({ top: ${y.toFixed(2)}, behavior: 'instant' })`);
    await frames();
    await sleep(120);
    const yy = await evalIn(c, 'scrollY');
    const r = await c.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    const f = join(out, `s${String(k).padStart(2, '0')}.png`);
    writeFileSync(f, Buffer.from(r.result.data, 'base64'));
    rows.push({ k, y: yy, f });
  }
  await evalIn(c, `window.scrollTo({ top: ${info.y}, behavior: 'instant' })`);
  const s = sharpness(rows.map((r) => r.f));
  for (const [i, r] of rows.entries())
    console.log(`k=${String(r.k).padStart(2)} scrollY=${r.y.toFixed(3)} device px frac=${((r.y * info.zoom) % 1).toFixed(2)} shot=${s[i][0]}x${s[i][1]} sharpness=${s[i][2]}`);
  const v = s.map((x) => x[2]);
  const mean = v.reduce((p, q) => p + q, 0) / v.length;
  console.log(`sharpness min ${Math.min(...v)} max ${Math.max(...v)} spread ${((Math.max(...v) - Math.min(...v)) / mean * 100).toFixed(1)}%`);
} else if (mode === 'watch') {
  let n = 0;
  c.onEvent = (m, p) => {
    if (m !== 'Page.screencastFrame')
      return;
    c.send('Page.screencastFrameAck', { sessionId: p.sessionId });
    const f = join(out, `f${String(n).padStart(4, '0')}.png`);
    writeFileSync(f, Buffer.from(p.data, 'base64'));
    rows.push({ k: n++, y: p.metadata.scrollOffsetY, ts: p.metadata.timestamp, f });
  };
  await c.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
  console.log(`recording ${secs} s: scroll now (and stop now and then)`);
  await sleep(secs * 1000);
  await c.send('Page.stopScreencast');
  await sleep(500);
  c.onEvent = null;
  console.log(`${rows.length} frames`);
  if (rows.length) {
    const s = sharpness(rows.map((r) => r.f));
    const moving = [], still = [];
    for (let i = 0; i < rows.length; i++) {
      const dy = i ? Math.abs(rows[i].y - rows[i - 1].y) : 0;
      const dyn = i + 1 < rows.length ? Math.abs(rows[i + 1].y - rows[i].y) : 0;
      (dy > 0.05 || dyn > 0.05 ? moving : still).push(s[i][2]);
      rows[i].s = s[i][2];
      rows[i].dy = dy;
    }
    const st = (v) => { v = [...v].sort((p, q) => p - q); return v.length ? `n ${v.length} median ${v[v.length >> 1]} p10 ${v[Math.floor(v.length * 0.1)]} p90 ${v[Math.floor(v.length * 0.9)]}` : 'none'; };
    console.log(`moving: ${st(moving)}`);
    console.log(`still:  ${st(still)}`);
    for (const r of rows.slice(0, 400))
      console.log(`f${r.k} y=${r.y.toFixed(2)} dy=${r.dy.toFixed(2)} frac=${((r.y * info.zoom) % 1).toFixed(2)} sharp=${r.s}`);
  }
}
c.close();
