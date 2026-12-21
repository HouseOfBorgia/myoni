// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// log.js -- where electron-sailfish's lines go: stderr ("[sfe] ..."), or
// the app's own logger (setLog), so they land in its log in its format.
'use strict';

let sink = (s) => process.stderr.write(`[sfe] ${s}\n`);

function log(s) {
  sink(String(s));
}

function setLog(fn) {
  if (typeof fn === 'function')
    sink = fn;
}

function env(k, d) {
  const v = process.env[k];
  return v === undefined || v === '' ? d : v;
}

module.exports = { log, setLog, env };
