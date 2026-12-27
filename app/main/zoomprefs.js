// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// zoomprefs.js -- the zooms in Chromium's own preferences, set right at each
// start before Chromium reads them.
'use strict';

const fs = require('fs');
const path = require('path');

// Every site's starting zoom. Chromium keeps zoom per site, so a new site
// first came up at 100% (the desktop layout flashed) until Myoni set it
// again. Electron has no call for the default zoom but does read it from
// <userData>/Preferences, under a key it makes from the profile path; it
// writes that key itself the first time a site gets a zoom, so Myoni reads it
// from there (one start at the catch-up zoom, then the default is in place).
// Private tabs live in memory and keep the catch-up.
function seedDefaultZoom(dir, zoom, log) {
  const file = path.join(dir, 'Preferences');
  let prefs;
  try {
    prefs = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return;   // first start: no profile yet
  }
  const part = prefs && prefs.partition;
  if (!part || typeof part !== 'object')
    return;
  const keys = new Set([...Object.keys(part.per_host_zoom_levels || {}), ...Object.keys(part.default_zoom_level || {})]);
  if (!keys.size)
    return;
  // The zooms Chromium kept by site: a list of sites visited (those with
  // "Desktop site"), which outlived clearing the history and the site data.
  // Myoni sets every page's zoom itself (main/tabs.js ensureZoom).
  const hosts = Object.values(part.per_host_zoom_levels || {}).some((x) => x && Object.keys(x).length);
  for (const k of hosts ? Object.keys(part.per_host_zoom_levels) : [])
    part.per_host_zoom_levels[k] = {};
  const level = Math.log(zoom) / Math.log(1.2);   // Chromium's zoom levels: 1.2 per step
  const dz = part.default_zoom_level = (part.default_zoom_level && typeof part.default_zoom_level === 'object') ? part.default_zoom_level : {};
  let same = true;
  for (const k of keys) {
    if (Math.abs((dz[k] || 0) - level) > 1e-6)
      same = false;
    dz[k] = level;
  }
  if (same && !hosts)
    return;
  try {
    fs.writeFileSync(file + '.myoni', JSON.stringify(prefs));
    fs.renameSync(file + '.myoni', file);
    log(`default zoom ${zoom} set for ${keys.size} profile key(s)`);
  } catch (e) {
    log(`default zoom: ${e.message}`);
  }
}

module.exports = { seedDefaultZoom };
