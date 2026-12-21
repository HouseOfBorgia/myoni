// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// electron-sailfish -- the Sailfish Electron runtime's JavaScript half, for
// an app's main process:
//   Helper  sfoshelper (keyboard bridge, cover buttons, notifications,
//           location, sharing, Transfers): helper.js
//   Theme   the ambience's colours, text sizes, icons and wallpaper: theme.js
//   Cover   the app in lipstick (cover, buttons, links for other apps,
//           raise, background): cover.js
//   setLog  where its lines go (default stderr, "[sfe] ...")
// The runtime's native half (runtime/native) and sfe-run.sh do the rest.
'use strict';

const { setLog } = require('./log');
const { Helper } = require('./helper');
const { Theme } = require('./theme');
const { Cover } = require('./cover');

module.exports = { Helper, Theme, Cover, setLog };
