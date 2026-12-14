// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// icons.js -- draws icons/icon.svg into the App Grid sizes
// (icons/<n>x<n>/harbour-myoni.png) with Chromium's own SVG renderer:
//   <x64 electron> --ozone-platform=headless tools/icons.js
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const R = path.join(__dirname, '..');
const SIZES = [86, 108, 128, 172];   // Sailfish's launcher sizes (pixel ratios 1, 1.25, 1.5, 2)

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('data:text/html,<body></body>');
  const svg = Buffer.from(fs.readFileSync(path.join(R, 'icons/icon.svg'))).toString('base64');
  for (const n of SIZES) {
    const url = await w.webContents.executeJavaScript(`new Promise((ok, no) => {
      const i = new Image();
      i.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = ${n};
        c.getContext('2d').drawImage(i, 0, 0, ${n}, ${n});
        ok(c.toDataURL('image/png'));
      };
      i.onerror = () => no(new Error('icon.svg did not load'));
      i.src = 'data:image/svg+xml;base64,${svg}';
    })`);
    const out = path.join(R, `icons/${n}x${n}/harbour-myoni.png`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(url.split(',')[1], 'base64'));
    console.log(`${n}x${n}: ${path.relative(R, out)}`);
  }
  app.quit();
}).catch((e) => {
  console.error(e);
  app.exit(1);
});
