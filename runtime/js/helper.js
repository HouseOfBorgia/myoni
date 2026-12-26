// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// helper.js -- sfoshelper, the runtime's Sailfish side (runtime/native/
// sfoshelper: keyboard, cover buttons, notifications, location, sharing,
// Transfers), run from the app's main process, with the main-process half
// of the Sailfish keyboard bridge.
//
// Fields report focus from a page script (kbdfield.js beside this: Myoni
// pastes it into its page preload for web pages, any frame, and loads it in
// its toolbar for the address field) to focus(). The one that last reported focus is the
// target; sfoshelper talks to maliit-server and sends back commits,
// preedits and keys, which go to the target. Same logic as the Electron
// probe (engine commit bde08a9, eprobe/app/main.js). Typed text is never
// logged.
//
// The helper runs even with the keyboard bridge off (SFE_KBD=0 tells it to
// skip maliit): xfer-* events go to onXfer, the rest to onOther; send()
// asks it for the rest (sfoshelper/main.cpp lists the ops).
//   new Helper({ kbd: true, predict: () => bool, exe })
//     kbd      the keyboard bridge on (default true)
//     predict  word prediction, asked at each field's focus (default off)
//     exe      sfoshelper's path (default beside the Electron binary)
'use strict';

const TEXT_MAX = 65536;   // characters of a field's text sent to sfoshelper

const { spawn } = require('child_process');
const path = require('path');
const { log } = require('./log');

// Keys the keyboard sends as keys (Qt key codes) become real key events.
const KEYS = {
  0x01000003: 'Backspace', 0x01000004: 'Return', 0x01000005: 'Enter',
  0x01000001: 'Tab', 0x01000007: 'Delete', 0x01000000: 'Escape',
  0x01000010: 'Home', 0x01000011: 'End', 0x01000012: 'Left',
  0x01000013: 'Up', 0x01000014: 'Right', 0x01000015: 'Down',
};

// a field's type or inputmode ("text", "datetime-local"), a place in its text
const word = (v) => (typeof v === 'string' && /^[a-z-]{1,20}$/i.test(v) ? v.toLowerCase() : '');
const num = (v) => (Number.isFinite(v) ? v | 0 : 0);

class Helper {
  constructor(opts = {}) {
    this.kbd = opts.kbd !== false;
    this.predict = typeof opts.predict === 'function' ? opts.predict : null;
    this.exe = opts.exe || path.join(path.dirname(process.execPath), 'sfoshelper');
    this.helper = null;
    this.shown = false;
    this.hideGen = 0;
    // target: { wc, apply(text, isPreedit, rs, rl), closed(), key?(name) }
    this.target = null;
    this.counts = { commits: 0, chars: 0, preedits: 0, keys: 0 };
    this.onXfer = null;
    this.onOther = null;  // the helper's other events (cover, loc, notify, open)
  }

  start() {
    if (this.helper)
      return;
    const h = spawn(this.exe, [], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env: Object.assign({}, process.env, {
        SFE_KBD: this.kbd ? '1' : '0',
        SFE_KBD_PREDICT: this.predict && this.predict() ? '1' : '0',
      }),
    });
    this.helper = h;
    h.on('error', (e) => {
      log(`keyboard helper failed: ${e.message}`);
      if (this.helper === h)
        this.helper = null;
    });
    h.on('exit', (code, sig) => {
      if (this.helper === h) {
        log(`keyboard helper exited (${code !== null ? code : sig})`);
        this.helper = null;
      }
    });
    h.stdin.on('error', () => {});  // the helper may be gone first
    let buf = '';
    h.stdout.setEncoding('utf8');
    h.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        let ev;
        try {
          ev = JSON.parse(line);
        } catch (e) {
          continue;
        }
        this.event(ev);
      }
    });
  }

  // Resolves when the helper has gone (at most 1.5 s).
  stop() {
    const h = this.helper;
    if (!h)
      return Promise.resolve();
    this.helper = null;
    return new Promise((done) => {
      const t = setTimeout(() => { try { h.kill(); } catch (e) { /* gone */ } done(); }, 1500);
      h.once('exit', () => { clearTimeout(t); done(); });
      h.stdin.end();  // the helper resets and hides the keyboard, then exits
    });
  }

  send(o) {
    if (this.helper && this.helper.stdin.writable)
      this.helper.stdin.write(JSON.stringify(o) + '\n');
  }

  // A field's report. d: {on:1, kind, im, fc?, rs?, ac?, text?, cur?, anc?} | {on:0}.
  // A page's words, whatever their type: each is checked here.
  focus(target, d, what) {
    if (!this.kbd)
      return;
    if (d.on) {
      const f = { op: 'focus', kind: word(d.kind), im: word(d.im), fc: d.fc ? 1 : 0 };
      // the word being typed is over (a tap moved the cursor): the keyboard
      // drops it and takes the text afresh
      if (d.rs)
        f.rs = 1;
      // autocapitalize off: no capital at the start
      if (d.ac === 0)
        f.ac = 0;
      // word prediction: the setting (sfoshelper still keeps it out of
      // passwords, addresses, emails and numbers)
      f.pred = this.predict && this.predict() ? 1 : 0;
      if (typeof d.text === 'string') {
        // the keyboard's surrounding text: at most TEXT_MAX of it, around
        // the cursor (sfoshelper holds it for prediction)
        const cur = Math.min(Math.max(num(d.cur), 0), d.text.length);
        const anc = Math.min(Math.max(num(d.anc), 0), d.text.length);
        const from = d.text.length <= TEXT_MAX ? 0 : Math.max(0, Math.min(Math.min(cur, anc) - TEXT_MAX / 2, d.text.length - TEXT_MAX));
        f.text = d.text.slice(from, from + TEXT_MAX);
        f.cur = Math.min(cur - from, f.text.length);
        f.anc = Math.min(anc - from, f.text.length);
      }
      const changed = !this.target || this.target.wc !== target.wc;
      if (changed)
        f.fc = 1;
      this.target = target;
      this.hideGen++;
      if (f.fc || !this.shown)
        log(`keyboard show for a ${f.kind} field in ${what}${f.im ? ` (inputmode ${f.im})` : ''}`);
      this.shown = true;
      this.send(f);
    } else if (this.target && this.target.wc === target.wc) {
      // Wait a moment: focus moving to the next field reports "off" first.
      const gen = ++this.hideGen;
      setTimeout(() => { if (gen === this.hideGen) this.hide('focus left the field'); }, 150);
    }
  }

  hide(why) {
    if (!this.shown)
      return;
    this.shown = false;
    this.send({ op: 'blur' });
    const c = this.counts;
    log(`keyboard hide (${why}): ${c.commits} commits, ${c.chars} chars, ` +
        `${c.preedits} preedits, ${c.keys} keys`);
    c.commits = c.chars = c.preedits = c.keys = 0;
  }

  // The target's page went away (navigation, tab switch, closed).
  forget(wc, why) {
    if (this.target && this.target.wc === wc) {
      this.hide(why);
      this.target = null;
    }
  }

  live() {
    const t = this.target;
    return t && t.wc && !t.wc.isDestroyed() ? t : null;
  }

  event(ev) {
    if (typeof ev.ev === 'string' && ev.ev.startsWith('xfer-')) {
      if (this.onXfer)
        this.onXfer(ev);
      return;
    }
    if (!['commit', 'preedit', 'key', 'closed'].includes(ev.ev)) {
      if (this.onOther)
        this.onOther(ev);
      return;
    }
    const t = this.live();
    if (ev.ev === 'commit' || ev.ev === 'preedit') {
      const text = String(ev.text || '');
      const pre = ev.ev === 'preedit';
      if (pre) {
        this.counts.preedits++;
      } else {
        this.counts.commits++;
        this.counts.chars += [...text].length;
      }
      if (t)
        t.apply(text, pre, ev.rs | 0, ev.rl | 0);
    } else if (ev.ev === 'key') {
      this.key(t, ev.qt, !!ev.press, String(ev.text || ''));
    } else if (ev.ev === 'closed' && this.shown) {
      this.hide('closed on the keyboard');
      if (t)
        t.closed();
    }
  }

  key(t, qt, press, text) {
    const k = KEYS[qt];
    if (!k) {
      if (press && text && t)  // a printable key sent as a key
        t.apply(text, false, 0, 0);
      return;
    }
    if (!t)
      return;
    if (press)
      this.counts.keys++;
    // a frame in a process of its own: webContents key events go to the
    // top page's process only, so the frame's preload acts the key out
    if (t.key) {
      if (press)
        t.key(k);
      return;
    }
    t.wc.sendInputEvent({ type: press ? 'keyDown' : 'keyUp', keyCode: k });
    if (press && (k === 'Return' || k === 'Enter'))
      t.wc.sendInputEvent({ type: 'char', keyCode: '\r' });
  }
}

module.exports = { Helper };
