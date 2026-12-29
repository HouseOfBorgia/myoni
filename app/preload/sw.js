// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// sw.js -- the service workers' preload (main/index.js setupSession): what
// they say Myoni is, as pages and their workers say it (main/identity.js).
// A service worker belongs to no tab, so the DevTools agent that gives tabs
// their identity can't reach it (it closes at the agent's first command).
// Its user agent is the app's (app.userAgentFallback), which isn't what every
// site is told, so main is asked for this one's (sw:sees); its
// navigator.userAgentData said Linux and desktop, and its languages the
// first only. Here, in the worker's own world before its script: the
// client-hint platform and mobile bit that go with the user agent, and the
// languages each followed by its base language, as pages list them.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let sees = null;
try { sees = ipcRenderer.sendSync('sw:sees'); } catch (e) { /* the app's user agent then */ }

try {
  contextBridge.executeInMainWorld({ args: [sees && typeof sees.ua === 'string' ? sees.ua : ''], func: (told) => {
    const ua = told || String(self.navigator && navigator.userAgent);
    const N = self.WorkerNavigator && WorkerNavigator.prototype;
    if (N && ua !== navigator.userAgent)
      for (const [k, v] of [['userAgent', ua], ['appVersion', ua.replace(/^Mozilla\//, '')]]) {
        const d = Object.getOwnPropertyDescriptor(N, k);
        if (d && d.get)
          Object.defineProperty(N, k, Object.assign({}, d, { get: { [k]() { return v; } }[k] }));
      }
    const android = /\(Linux; Android /.test(ua);
    const mobile = / Mobile /.test(ua);
    const P = self.NavigatorUAData && NavigatorUAData.prototype;
    if (P) {
      const real = P.getHighEntropyValues;
      const set = (o) => Object.assign(o, android ? { platform: 'Android' } : {}, { mobile });
      const def = (k, v) => {
        const d = Object.getOwnPropertyDescriptor(P, k);
        if (d && d.get)
          Object.defineProperty(P, k, Object.assign({}, d, { get: { [k]() { return v; } }[k] }));
      };
      if (android)
        def('platform', 'Android');
      def('mobile', mobile);
      if (typeof real === 'function') {
        P.getHighEntropyValues = { getHighEntropyValues(hints) {
          return real.call(this, hints).then((v) => {
            set(v);
            if (android) {
              // Android's: no architecture or bitness, the version, Mobile
              Object.assign(v, 'architecture' in v ? { architecture: '' } : {}, 'bitness' in v ? { bitness: '' } : {},
                'platformVersion' in v ? { platformVersion: '15.0.0' } : {}, 'formFactors' in v ? { formFactors: ['Mobile'] } : {},
                'model' in v ? { model: '' } : {});
            }
            return v;
          });
        } }.getHighEntropyValues;
      }
    }
    // the languages, each followed by its base language (main/identity.js)
    const WN = self.WorkerNavigator && WorkerNavigator.prototype;
    const ld = WN && Object.getOwnPropertyDescriptor(WN, 'languages');
    if (ld && ld.get) {
      const realL = ld.get;
      let cached = null;
      Object.defineProperty(WN, 'languages', Object.assign({}, ld, { get: { languages() {
        if (!cached) {
          const l = [];
          for (const x of realL.call(this))
            for (const y of [x, String(x).split('-')[0]])
              if (y && !l.includes(y))
                l.push(y);
          cached = Object.freeze(l);
        }
        return cached;
      } }.languages }));
    }
  } });
} catch (e) { /* the engine's own values then */ }
