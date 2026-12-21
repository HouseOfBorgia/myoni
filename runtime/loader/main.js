// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// main.js -- the Sailfish Electron runtime's own app (the runtime's
// resources/app): starts the app an app's start script names through
// sfe-run.sh. Electron runs resources/app by itself; with several apps on one
// runtime, this hands over to the app's folder, as Electron's own default app
// (left out of the runtime) does for "electron <folder>":
//   SFE_APP_DIR   the app's folder (its package.json and main script); or,
//                 unset, the first argument that is such a folder (on a PC:
//                 electron <folder>)
// The app's name and version (package.json: productName or name, version)
// and its path (app.getAppPath()) are set, then its main script runs as the
// main module. require('electron-sailfish') in the app gets the runtime's own
// copy (resources/app/node_modules/electron-sailfish, beside this file), so
// the JS always matches the runtime's native helpers, whatever the app
// bundles.
'use strict';

const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const Module = require('module');

function fail(msg) {
  process.stderr.write(`[sfe] ${msg}\n`);
  process.exit(2);
}

function appDir() {
  const env = process.env.SFE_APP_DIR;
  if (env)
    return path.isAbsolute(env) ? env : fail('SFE_APP_DIR: the app\'s folder, as an absolute path');
  for (const a of process.argv.slice(1)) {
    if (a.startsWith('-'))
      continue;
    const d = path.resolve(a);
    try {
      if (fs.statSync(path.join(d, 'package.json')).isFile())
        return d;
    } catch (e) { /* not an app folder */ }
  }
  return fail('no app: SFE_APP_DIR (the app\'s folder) is not set');
}

const dir = appDir();
let pkg;
try {
  pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
} catch (e) {
  fail(`${dir}/package.json: ${e.message}`);
}
if (!pkg || typeof pkg !== 'object')
  fail(`${dir}/package.json: not an app's`);
const main = path.resolve(dir, typeof pkg.main === 'string' && pkg.main ? pkg.main : 'index.js');
if (path.relative(dir, main).startsWith('..'))
  fail(`${dir}/package.json: its main script is outside the app`);

const name = typeof pkg.productName === 'string' && pkg.productName.trim() ? pkg.productName.trim()
  : typeof pkg.name === 'string' ? pkg.name : '';
if (name)
  app.setName(name);
if (typeof pkg.version === 'string' && pkg.version)
  app.setVersion(pkg.version);
if (typeof app.setAppPath === 'function')   // (Electron's own, what its default app calls)
  app.setAppPath(dir);

// the runtime's JS for every app on it
let ours = null;
try {
  ours = require.resolve('electron-sailfish');
} catch (e) { /* a runtime without it: the app's own then */ }
if (ours) {
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, isMain, options) {
    if (request === 'electron-sailfish')
      return ours;
    return resolve.call(this, request, parent, isMain, options);
  };
}

Module._load(main, module, true);
