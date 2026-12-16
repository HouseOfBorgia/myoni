// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// consent.js -- cookie pop-ups answered, not just hidden: DuckDuckGo's
// autoconsent (MPL-2.0, vendor/autoconsent) finds the site's consent tool
// and clicks "reject" (or "only necessary") for the reader.
//
// The engine runs in the page preload's isolated world (preload/page.src.js
// asks for it with consent:init). This side
//   - keeps the rules (700 kB) and hands each frame only those that can apply
//     to its address; a subframe with no rule for it gets nothing, so ad
//     frames don't load the 200 kB engine;
//   - runs the "eval" steps some rules need in the page's own world, taking
//     the code from its own copy of the snippets by name (never code the page
//     sent);
//   - logs what was answered (one line per pop-up).
// A pop-up autoconsent doesn't know stays on screen for the reader to answer.
'use strict';

const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { log } = require('./util');

const DIR = path.join(__dirname, '..', 'vendor', 'autoconsent');
const DEBUG = process.env.MYONI_CONSENT_LOG === '1';   // the engine's own console logs

// Looking for a pop-up stops 10 s into the page (performance.now(): from the
// page's start). The engine retries up to detectRetries times, each after
// 500 ms *and* a change to the page: on a page with no pop-up and little
// change, the rest of its tries came while scrolling (each a pass over every
// rule: 22-36 ms on the phone, two or three frames; a Doxygen site's table of
// contents changed on every scroll). Pop-ups come within seconds of loading.
const DETECT_MS = 10000;
const RETRY = '    if (foundCMPs.length === 0 && retries > 0) {';
function capDetection(code) {
  if (code.split(RETRY).length !== 2) {
    log('cookie pop-ups: the engine changed, detection not capped (consent.js capDetection)');
    return code;
  }
  log(`cookie pop-ups: detection for at most ${DETECT_MS / 1000} s a page`);
  return code.replace(RETRY, `    if (foundCMPs.length === 0 && retries > 0 && performance.now() < ${DETECT_MS}) {`);
}

class Consent {
  // opts: on() -> whether to answer pop-ups (the setting)
  constructor(opts) {
    this.on = opts.on;
    this.lib = null;
    this.code = null;
    this.rules = null;
    this.ready = false;
  }

  load() {
    if (this.lib)
      return true;
    try {
      this.code = capDetection(fs.readFileSync(path.join(DIR, 'autoconsent.cjs.js'), 'utf8'));
      this.rules = JSON.parse(fs.readFileSync(path.join(DIR, 'compact-rules.json'), 'utf8'));
      this.lib = require(path.join(DIR, 'autoconsent.cjs.js'));
      return true;
    } catch (e) {
      log(`cookie pop-ups: autoconsent not available (${e.message})`);
      this.lib = null;
      return false;
    }
  }

  attach() {
    if (this.ready)
      return;
    this.ready = true;
    ipcMain.handle('consent:init', (e, url, main) => this.init(e, url, !!main));
    ipcMain.handle('consent:msg', (e, m) => this.message(e, m));
  }

  init(e, url, main) {
    if (!this.on() || typeof url !== 'string' || !/^https?:/.test(url) || !this.load())
      return null;
    let rules;
    try {
      rules = this.lib.filterCompactRules(this.rules, { url, mainFrame: main });
    } catch (err) {
      log(`cookie pop-ups: rules for ${url.slice(0, 60)}: ${err.message}`);
      return null;
    }
    if (!main && !(rules.r && rules.r.length))
      return null;
    return {
      code: this.code,
      rules: { autoconsent: [], compact: rules },
      config: {
        enabled: true,
        autoAction: 'optOut',
        enablePrehide: true,
        enableCosmeticRules: true,
        enableGeneratedRules: true,
        enableHeuristicDetection: false,
        detectRetries: 20,
        isMainWorld: false,
        prehideTimeout: 2000,
        logs: DEBUG ? { lifecycle: true, rulesteps: true, detectionsteps: false, evals: true, errors: true, messages: true, waits: false }
          : { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
      },
    };
  }

  async message(e, m) {
    if (!m || typeof m !== 'object')
      return null;
    const frame = e.senderFrame;
    switch (m.type) {
      case 'eval': {
        const snip = this.lib && m.snippetId && Object.prototype.hasOwnProperty.call(this.lib.evalSnippets, m.snippetId)
          ? this.lib.evalSnippets[m.snippetId] : null;
        let result = false;
        if (snip && frame) {
          try {
            result = await frame.executeJavaScript(`(${snip.toString()})()`);
          } catch (err) {
            result = false;
          }
        }
        return { type: 'evalResp', id: m.id, result };
      }
      case 'optOutResult':
        if (!m.result)
          log(`cookie pop-up: ${m.cmp} on ${host(m.url)}: could not reject`);
        return null;
      case 'autoconsentDone':
        log(`cookie pop-up: ${m.cmp} on ${host(m.url)}: rejected${m.isCosmetic ? ' (hidden)' : ''}`);
        return null;
      case 'autoconsentError':
        log(`cookie pop-up: error on ${host(m.url || (frame && frame.url))}${DEBUG ? ': ' + String(m.details).slice(0, 200) : ''}`);
        return null;
      default:
        if (DEBUG)
          log(`cookie pop-ups: ${m.type} ${JSON.stringify(m).slice(0, 200)}`);
        return null;
    }
  }
}

function host(url) {
  try {
    return new URL(url).hostname;
  } catch (e) {
    return '?';
  }
}

module.exports = { Consent };
