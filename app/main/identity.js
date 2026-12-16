// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// identity.js -- what Myoni tells sites it is, all of it agreeing, as
// fingerprinting scripts and bot checks compare one readout with another:
//   - 'android' (the default): Chromium on an Android phone, as Chrome's
//     own reduced values have it (user-agent reduction, Chrome 113 on):
//     "Linux; Android 10; K", the major version only, client hints with the
//     Chromium brand (no "Google Chrome": Myoni lacks what goes with it),
//     platform Android, no architecture or bitness (Android's are empty),
//     form factor Mobile;
//   - 'linux' (Settings): Chromium on Linux, phone-sized: the same with
//     Linux's reduced platform ("X11; Linux x86_64"), Mobile kept;
//   - 'desktop' (a tab's "Desktop site"): Chromium on Linux, no Mobile.
// Electron has no setting for the client-hint metadata, so each tab's
// DevTools agent gets it (Emulation.setUserAgentOverride): headers,
// navigator.userAgentData in pages, frames and workers, across renderer
// swaps. The client-hint headers themselves Electron never sends; privacy.js
// adds the low-entropy three, as Chrome sends them to every https site.
// The brand list is Chromium's own for this major version
// (components/embedder_support/user_agent_utils.cc GenerateBrandVersionList).
'use strict';

const { app } = require('electron');
const { log } = require('./util');

const FULL = process.versions.chrome;
const MAJOR = FULL.split('.')[0];
// Android's version, as Chromium reports it (major.minor.bugfix): a common one
const ANDROID_VERSION = '15.0.0';
// The device model (Sec-CH-UA-Model, getHighEntropyValues): '' until chosen
// to go with the phone's screen and graphics chip (PLAN.md M3.5)
const ANDROID_MODEL = '';

// Chromium's greased brand and its order, seeded by the major version
function brands(full) {
  const seed = +MAJOR;
  const chars = [' ', '(', ':', '-', '.', '/', ')', ';', '=', '?', '_'];
  const vers = ['8', '99', '24'];
  const grease = { brand: `Not${chars[seed % 11]}A${chars[(seed + 1) % 11]}Brand`, version: vers[seed % 3] + (full ? '.0.0.0' : '') };
  const list = [grease, { brand: 'Chromium', version: full ? FULL : MAJOR }];
  const order = [seed % 2, (seed + 1) % 2];
  const out = [];
  list.forEach((b, i) => { out[order[i]] = b; });
  return out;
}

const UA = {
  android: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Mobile Safari/537.36`,
  linux: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Mobile Safari/537.36`,
  desktop: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${MAJOR}.0.0.0 Safari/537.36`,
};

function metadata(kind) {
  const android = kind === 'android';
  const mobile = kind !== 'desktop';
  return {
    brands: brands(false),
    fullVersionList: brands(true),
    fullVersion: FULL,
    platform: android ? 'Android' : 'Linux',
    platformVersion: android ? ANDROID_VERSION : '',
    architecture: android ? '' : 'arm',
    model: android ? ANDROID_MODEL : '',
    mobile,
    bitness: android ? '' : '64',
    wow64: false,
    formFactors: [mobile ? 'Mobile' : 'Desktop'],
  };
}

// The identity's three low-entropy client hints, as Chrome sends them
function hints(kind) {
  const m = metadata(kind);
  return {
    'Sec-CH-UA': m.brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', '),
    'Sec-CH-UA-Mobile': m.mobile ? '?1' : '?0',
    'Sec-CH-UA-Platform': `"${m.platform}"`,
  };
}
const HINTS = { android: hints('android'), linux: hints('linux'), desktop: hints('desktop') };

// The languages, as pages see them (navigator.languages; myoni-app.sh sets
// LANGUAGE so workers list them once): the phone's, each followed by its
// base language. The Accept-Language header says the same (Electron's says
// the first only).
let langs = '';
function languages() {
  if (!langs) {
    const l = [];
    for (const x of app.getPreferredSystemLanguages())
      for (const y of [x, x.split('-')[0]])
        if (y && !l.includes(y))
          l.push(y);
    langs = l.join(',') || 'en-US,en';
  }
  return langs;
}

// A tab's identity: the user agent (also for requests the DevTools agent
// doesn't see) and the client-hint metadata, in its pages and their
// same-site frames and workers. Cross-site frames run in renderers of their
// own, which the page's override doesn't reach (they said Linux, with a
// desktop user agent: where captchas and bot checks run), so the agent
// attaches to each as it starts, held until it has the same override.
// Workers and service workers it lets go at once with nothing sent: a
// dedicated worker has its page's identity already, and a service worker
// closes at any command (preload/sw.js covers those instead).
const kinds = new WeakMap();   // webContents -> identity kind
function override(k) {
  return { userAgent: UA[k], acceptLanguage: languages(), userAgentMetadata: metadata(k) };
}
// While attached, the agent also reports the tab's failed videos and sounds
// (its Media domain: the error and the decoder that had the stream, which a
// page can't see), into Myoni's log; at most 20 a tab. (Reddit's feed: some
// videos failed there that played on their post's page.)
function mediaHost(wc, p) {
  try { return new URL(p.kFrameUrl || wc.getURL()).host; } catch (err) { return ''; }
}
function mediaLog(wc, method, params) {
  const m = wc.myoniMedia || (wc.myoniMedia = { dec: new Map(), n: 0 });
  if (method === 'Media.playerPropertiesChanged') {
    const p = m.dec.get(params.playerId) || {};
    for (const x of params.properties || [])
      if (/^k(VideoDecoderName|AudioDecoderName|IsPlatformVideoDecoder|Resolution|FrameUrl)$/.test(x.name))
        p[x.name] = x.value;
    m.dec.set(params.playerId, p);
    if (m.dec.size > 200) {
      m.dec.delete(m.dec.keys().next().value);
    }
  } else if (method === 'Media.playerErrorsRaised' && m.n < 20) {
    m.n++;
    const p = m.dec.get(params.playerId) || {};
    const host = mediaHost(wc, p);
    const errs = (params.errors || []).map((x) => `${x.errorType}:${x.code}`).join(',');
    log(`media error tab-wc=${wc.id} ${errs} page=${host} decoder=${p.kVideoDecoderName || '-'}` +
      `${p.kIsPlatformVideoDecoder ? '(platform)' : ''} audio=${p.kAudioDecoderName || '-'} size=${p.kResolution || '-'} players=${m.dec.size}`);
  }
}
function wire(wc, d) {
  d.on('message', (e, method, params) => {
    if (method && method.startsWith('Media.')) {
      mediaLog(wc, method, params || {});
      return;
    }
    if (method !== 'Target.attachedToTarget' || !params || !params.sessionId)
      return;
    const s = params.sessionId;
    const type = params.targetInfo && params.targetInfo.type;
    const go = () => d.sendCommand('Runtime.runIfWaitingForDebugger', {}, s).catch(() => { /* gone */ });
    if (type !== 'iframe') {
      go();
      return;
    }
    const k = kinds.get(wc) || 'android';
    Promise.all([
      d.sendCommand('Emulation.setUserAgentOverride', override(k), s),
      d.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, s),
    ]).catch((err) => log(`identity: frame: ${err.message}`)).finally(go);
  });
}
function apply(wc, kind) {
  const k = UA[kind] ? kind : 'android';
  kinds.set(wc, k);
  wc.setUserAgent(UA[k]);
  const d = wc.debugger;
  try {
    if (!d.isAttached()) {
      d.attach('1.3');
      if (!d.myoniWired) {
        d.myoniWired = true;
        wire(wc, d);
      }
      d.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
        .catch((e) => log(`identity: frames: ${e.message}`));
      d.sendCommand('Media.enable').catch(() => { /* older agent */ });
    }
    d.sendCommand('Emulation.setUserAgentOverride', override(k))
      .catch((e) => log(`identity: ${e.message}`));
  } catch (e) {
    // DevTools already attached (development): the user agent only
    log(`identity: ${e.message}`);
  }
}

module.exports = { UA, HINTS, apply, metadata };
