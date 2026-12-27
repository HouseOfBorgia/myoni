// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// passwords.js -- Myoni's password manager, the main process's part: starts
// and ends the vault's process (main/vault-host.js: it alone holds the key),
// knows which frame has a login form (preload shared/logins.js), hands one
// login to one frame after the user picked it in the toolbar (ui/passwords.js),
// and asks to save what was typed. The design and its rules: PLAN.md,
// "Passwords, form filling and moving to and from Firefox".
//
// What pages can do here: say that a form is there, and hand over what the
// user typed in them. Their origin is read from the frame, never from the
// message. Nothing about sites, names or passwords goes to the log.
'use strict';

const fs = require('fs');
const path = require('path');
const { app, utilityProcess, clipboard } = require('electron');
const { log } = require('./util');
const { MASTER_MIN, fillable } = require('./vault');

const HOST = path.join(__dirname, 'vault-host.js');
const LOCK_CHOICES = ['1', '5', '15', '60'];
const CLIP_MS = 45000;
const TYPED_MS = 30000;   // a typed login waits this long for a sign that it worked
const CSV_MAX = 10 * 1024 * 1024;

class Passwords {
  // opts: file, settings() -> store.settings, active() -> the shown tab,
  //   tabOf(wc), site(host) -> registrable domain or '', files (main/files.js),
  //   bar() -> its webContents, ui(message) to the panels, ask(tab, question),
  //   toast(text), changed()
  constructor(opts) {
    Object.assign(this, opts);
    this.proc = null;
    this.seq = 0;
    this.wait = new Map();
    this.last = 0;
    this.fails = 0;
    this.until = 0;
    this.forms = new WeakMap();   // tab -> Map(frame id -> { frame, kind, doc })
    this.pick = null;             // { tab, frame, doc, origin, kind }: what the panel fills
    this.typed = null;            // { tab, origin, username, password, at }
    this.users = new WeakMap();   // tab -> { origin, username, at }: the name step of a two-step login
    this.quiet = new Set();       // origins not asked about again while locked (this run)
    this.never = new Set();       // "never", said while locked: into the vault when it opens
    this.asked = [];              // when, in the last minute
    this.saving = null;           // waits for the vault to be unlocked
    this.csv = '';                // the CSV file last read or written, for "Delete the file"
    this.exists = fs.existsSync(this.file);
    setInterval(() => this.tick(), 5000).unref();
  }

  on() { return this.exists && this.settings().passwords; }
  locked() { return !this.proc || !this.open; }

  // ---- the vault's process

  start() {
    const p = utilityProcess.fork(HOST, [this.file], { serviceName: 'Myoni passwords', stdio: 'ignore' });
    this.proc = p;
    this.open = false;
    p.on('message', (m) => {
      const q = m && this.wait.get(m.id);
      if (!q)
        return;
      this.wait.delete(m.id);
      if (m.error)
        q.no(Object.assign(new Error(m.error), { code: m.error }));
      else
        q.ok(m.r);
    });
    p.on('exit', () => {
      if (this.proc !== p)
        return;   // (ended by lock)
      const open = this.open;
      this.ended();
      this.pick = null;
      log('passwords: the vault\'s process ended by itself');
      if (open)
        this.ui({ locked: true });
    });
  }
  ended() {
    this.proc = null;
    this.open = false;
    for (const q of this.wait.values())
      q.no(Object.assign(new Error('locked'), { code: 'locked' }));
    this.wait.clear();
  }
  call(op, a) {
    if (!this.proc)
      return Promise.reject(Object.assign(new Error('locked'), { code: 'locked' }));
    const id = ++this.seq;
    return new Promise((ok, no) => {
      this.wait.set(id, { ok, no });
      this.proc.postMessage({ id, op, a });
    });
  }

  tick() {
    // (by the clock: a timer stands still while the phone sleeps)
    if (this.unclip && Date.now() >= this.clipUntil)
      this.unclip();
    if (this.typed && Date.now() - this.typed.at > TYPED_MS)
      this.typed = null;
    // (the clock, not a timer: the phone sleeps)
    if (!this.locked() && Date.now() - this.last > Number(this.settings().passwordsLock) * 60000)
      this.lock('unused');
  }
  lock(why) {
    const p = this.proc;
    if (!p)
      return;
    this.ended();
    p.kill();
    this.pick = null;
    log(`passwords: locked (${why})`);
    this.ui({ locked: true });
  }

  // The phone locked (sfoshelper): locked at once, nothing waits for later
  screenLocked() {
    this.saving = null;
    this.typed = null;
    this.lock('the screen locked');
  }

  // Myoni quits: a copied password goes too, and the vault's process.
  // Resolves when the clipboard is done.
  stop() {
    this.lock('Myoni quits');
    return this.unclip ? this.unclip() : Promise.resolve();
  }

  async enter(op, a) {
    const left = this.until - Date.now();
    if (left > 0)
      throw Object.assign(new Error('wait'), { code: 'wait', left: Math.ceil(left / 1000) });
    if (!this.proc)
      this.start();
    try {
      const r = await this.call(op, a);
      this.fails = 0;
      return r;
    } catch (e) {
      if (e.code === 'wrong' && ++this.fails >= 3)
        this.until = Date.now() + 1000 * Math.min(300, 2 ** this.fails);
      if (!this.open && this.proc) {   // (nothing opened: nothing left running)
        const p = this.proc;
        this.ended();
        p.kill();
      }
      throw e;
    }
  }
  async opened() {
    this.open = true;
    this.last = Date.now();
    for (const o of this.never)
      await this.call('never', { origin: o });
    this.never.clear();
  }

  // ---- from pages (preload shared/logins.js)

  // Every frame up to the top one https and of one site.
  sound(frame) {
    try {
      const site = (o) => this.siteOrHost(o);
      const mine = frame.origin;
      for (let f = frame; f; f = f.parent)
        if (!fillable(f.origin) || site(f.origin) !== site(mine))
          return '';
      return mine;
    } catch (e) {
      return '';
    }
  }
  form(e, d) {
    const t = this.tabOf(e.sender), f = e.senderFrame;
    if (!this.on() || !t || !f || !d || typeof d.doc !== 'string')
      return;
    let m = this.forms.get(t);
    if (!m)
      this.forms.set(t, m = new Map());
    if (['login', 'new', 'user'].includes(d.kind) && this.sound(f)) {
      if (m.size > 50)
        m.clear();
      m.set(f.frameTreeNodeId, { frame: f, kind: d.kind, doc: d.doc.slice(0, 40) });
    } else {
      m.delete(f.frameTreeNodeId);
    }
    if (t === this.active())
      this.changed();
  }
  formOf(t) {
    const m = this.on() && t && this.forms.get(t);
    if (!m)
      return null;
    let last = null;
    for (const x of m.values())
      if (!x.frame.isDestroyed() && !x.frame.detached)
        last = x;
    return last;
  }
  kind(t) {
    const f = this.formOf(t);
    return f ? f.kind : '';
  }
  left(t) {
    this.forms.delete(t);
    if (this.pick && this.pick.tab === t) {
      this.pick = null;
      this.ui({ pickGone: true });
    }
  }
  closed(t) {
    this.left(t);
    if (this.typed && this.typed.tab === t)
      this.typed = null;
  }

  submitted(e, d) {
    const t = this.tabOf(e.sender);
    const s = (v, n) => (typeof v === 'string' && v.length <= n ? v : '');
    if (!this.on() || !t || t.priv || !e.senderFrame || !d)
      return;
    const origin = this.sound(e.senderFrame);
    if (!origin)
      return;
    let username = s(d.username, 1000);
    const password = s(d.password, 5000);
    if (!password) {
      if (username)
        this.users.set(t, { origin, username, at: Date.now() });
      return;
    }
    const u = this.users.get(t);
    if (!username && u && Date.now() - u.at < 300000 && this.siteOrHost(u.origin) === this.siteOrHost(origin))
      username = u.username;
    this.typed = { tab: t, origin, username, password, at: Date.now() };
  }
  // The field went without the page going (a one-page site): it worked.
  gone(e) {
    const t = this.tabOf(e.sender);
    if (this.typed && this.typed.tab === t)
      this.consider();
  }
  // A page came up: if it asks for a password again, the login failed.
  loaded(t) {
    const q = this.typed;
    if (!q || q.tab !== t)
      return;
    setTimeout(() => {
      if (this.typed !== q || t.loading)
        return;   // (another page is on its way: asked after it)
      if (this.kind(t) === 'login')
        this.typed = null;
      else
        this.consider();
    }, 1500);
  }
  async consider() {
    const q = this.typed;
    this.typed = null;
    if (!q || q.tab.wc.isDestroyed())
      return;
    let j = { what: 'new' };
    if (this.locked()) {
      if (this.quiet.has(q.origin) || this.never.has(q.origin))
        return;
    } else {
      try { j = await this.call('judge', { origin: q.origin, username: q.username, password: q.password }); } catch (e) { return; }
      if (j.what !== 'new' && j.what !== 'changed')
        return;
    }
    // (the page's own text in Myoni's question: short, on one line)
    const who = (q.username || j.username || '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').slice(0, 80);
    this.asked = this.asked.filter((x) => Date.now() - x < 60000);
    if (this.asked.length >= 3)
      return;   // (a page can't keep asking)
    this.asked.push(Date.now());
    this.ask(q.tab, {
      host: new URL(q.origin).host,
      message: j.what === 'changed' ? `Change the saved password${who ? ` of ${who}` : ''}?` : `Save this login${who ? ` (${who})` : ''} in Myoni's passwords?`,
      yes: j.what === 'changed' ? 'Change' : 'Save',
      done: (ok, never) => {
        if (ok)
          this.asked = [];
        if (never) {
          if (this.locked())
            this.never.add(q.origin);
          else
            this.call('never', { origin: q.origin }).catch(() => {});
        } else if (!ok) {
          this.quiet.add(q.origin);
        } else if (this.locked()) {
          this.saving = q;
          this.ui({ view: 'unlock', why: 'save' });
        } else {
          this.save(q);
        }
      },
    });
  }
  async save(q) {
    try {
      const what = await this.call('keep', { origin: q.origin, username: q.username, password: q.password });
      this.last = Date.now();
      this.toast(what === 'same' ? 'Already saved' : what === 'never' ? 'Not saved: this site is on your never list' : 'Password saved');
      log('passwords: a login saved');
    } catch (e) {
      this.toast('The password could not be saved');
      log(`passwords: not saved (${e.code})`);
    }
  }

  // ---- filling

  aim() {
    const t = this.active(), f = this.formOf(t);
    const origin = f && this.sound(f.frame);
    this.pick = origin ? { tab: t, frame: f.frame, doc: f.doc, kind: f.kind, origin } : null;
    return this.pick;
  }
  // Still the same tab, frame, page and origin as when the panel opened?
  aimed() {
    const p = this.pick;
    const f = p && this.active() === p.tab && this.formOf(p.tab);
    if (!f || f.frame.frameTreeNodeId !== p.frame.frameTreeNodeId || f.doc !== p.doc || this.sound(p.frame) !== p.origin)
      throw Object.assign(new Error('moved'), { code: 'moved' });
    return p;
  }
  give(p, what) {
    p.frame.send('pw:fill', Object.assign({ doc: p.doc, origin: p.origin }, what));
    p.tab.typed = true;   // (a page with something in it doesn't sleep)
  }
  // (an address or a name with no registrable domain is a site of its own:
  // all of those were one site here, "")
  siteOrHost(origin) {
    const h = new URL(origin).hostname;
    return this.site(h) || h;
  }
  siteOf(origin) {
    return this.site(new URL(origin).hostname) || '';
  }

  // ---- from the toolbar's panels (bar:pw)

  async request(d) {
    try {
      const op = String(d && d.op);
      if (!Object.hasOwn(OPS, op))
        return { error: 'op' };
      if (!this.locked())
        this.last = Date.now();
      return { r: await OPS[op].call(this, d) };
    } catch (e) {
      return { error: String(e.code || 'failed'), left: e.left };
    } finally {
      for (const k of ['master', 'old'])   // (bytes: ui/passwords.js pwMaster)
        if (d && ArrayBuffer.isView(d[k]))
          d[k].fill(0);
    }
  }

  async importFile() {
    const got = await this.files.request({ sender: this.bar(), own: true, senderFrame: null }, { accept: '.csv', withPath: true });
    if (!got)
      return this.ui({ view: 'list' });
    try {
      if (got[0].data.length > CSV_MAX)
        throw Object.assign(new Error('csv'), { code: 'csv' });
      this.csv = got[0].path;
      this.last = Date.now();
      this.ui({ view: 'import', name: got[0].name, sum: await this.call('plan', { data: got[0].data }) });
    } catch (e) {
      this.ui({ view: 'import', name: got[0].name, error: e.code || 'failed' });
    }
  }
}

const OPS = {
  status() {
    const s = this.settings();
    return { exists: this.exists, on: s.passwords, locked: this.locked(), after: s.passwordsLock, min: MASTER_MIN };
  },
  async create(d) {
    await this.enter('create', { master: d.master });
    this.exists = true;
    await this.opened();
    log('passwords: a new vault');
    this.changed('cfg');
  },
  async unlock(d) {
    const r = await this.enter('unlock', { master: d.master });
    await this.opened();
    log(`passwords: unlocked${r.fromBackup ? ' (from the copy before the last change: the file was damaged)' : ''}`);
    const q = this.saving;
    this.saving = null;
    if (q)
      await this.save(q);
    return { fromBackup: r.fromBackup, saved: !!q };
  },
  lock() { this.lock('by the user'); },
  dropSave() { this.saving = null; },
  async change(d) {
    await this.enter('change', { old: d.old, master: d.master });
    log('passwords: the master password changed');
  },
  // Everything gone, the vault and its copy (also for a forgotten master password)
  destroy(d) {
    if (d.sure !== true)
      throw new Error('sure');
    this.lock('deleted');
    for (const x of ['', '.bak', '.tmp'])
      fs.rmSync(this.file + x, { force: true });
    this.exists = false;
    log('passwords: the vault deleted');
    this.changed('cfg');
  },
  list() { return this.call('list'); },
  item(d) { return this.call('item', { id: d.id }); },
  show(d) { return this.call('secret', { id: d.id }); },
  async copy(d) {
    const text = d.what === 'username' ? (await this.call('item', { id: d.id })).username : await this.call('secret', { id: d.id });
    await clipboard.writeText(text);
    if (d.what === 'username') {
      this.unclip = null;
      return;
    }
    clearTimeout(this.clipTimer);
    this.clipUntil = Date.now() + CLIP_MS;
    // Written over with a space, not cleared: Chromium's clear (and an empty
    // text) tells a Wayland compositor nothing, and lipstick keeps a copy of
    // its own, so the password stayed for every app to paste, even after
    // Myoni had quit (phone 2026-12-27).
    this.unclip = async () => {
      this.unclip = null;
      try {
        if (await clipboard.readText() === text)
          await clipboard.writeText(' ');
      } catch (e) {
        log(`passwords: the clipboard: ${e.message}`);
      }
    };
    this.clipTimer = setTimeout(() => { if (this.unclip) this.unclip(); }, CLIP_MS);
  },
  add(d) { return this.call('add', { origin: String(d.origin), username: String(d.username), password: String(d.password) }); },
  edit(d) { return this.call('edit', { id: d.id, username: d.username, password: d.password }); },
  remove(d) { return this.call('remove', { id: d.id }); },
  generate() { return this.call('generate'); },
  // the logins for the page's form
  async pick() {
    const p = this.aim();
    if (!p)
      return null;
    const what = { host: new URL(p.origin).host, kind: p.kind, locked: this.locked(), mine: [], near: [] };
    return what.locked ? what : Object.assign(what, await this.call('match', { page: p.origin, site: this.siteOf(p.origin) }));
  },
  async fill(d) {
    this.aimed();
    const l = await this.call('take', { id: d.id, page: this.pick.origin, link: d.link === true && (this.pick.tab.priv ? 'once' : true), site: this.siteOf(this.pick.origin) });
    const p = this.aimed();   // (again: it may have moved meanwhile)
    this.give(p, p.kind === 'user' ? { username: l.username } : l);
    log('passwords: a login filled');
  },
  // A new password into the page's form; saved like a typed one, once sent.
  async fillNew() {
    this.aimed();
    const password = await this.call('generate');
    this.give(this.aimed(), { password, fresh: true });
    log('passwords: a new password filled');
  },
  importFile() { this.importFile().catch((e) => log(`passwords: import failed (${e.code})`)); },
  async importApply() {
    const r = await this.call('apply');
    log(`passwords: ${r.added} added, ${r.changed} changed from a file`);
    return r;
  },
  async export(d) {
    await this.enter('verify', { master: d.master });
    const day = new Date().toISOString().slice(0, 10);
    for (let i = 1; ; i++) {
      const name = `myoni-passwords-${day}${i > 1 ? `-${i}` : ''}.csv`;
      const file = path.join(app.getPath('home'), 'Downloads', name);
      try {
        const n = await this.call('export', { file });
        this.csv = file;
        log(`passwords: ${n} written to a file`);
        return { n, name };
      } catch (e) {
        if (e.code !== 'EEXIST' || i > 50)
          throw e;
      }
    }
  },
  // the CSV just read or written: only that one, whatever is asked
  dropFile() {
    if (!this.csv)
      throw new Error('none');
    fs.rmSync(this.csv);
    this.csv = '';
    log('passwords: the CSV file deleted');
  },
};

module.exports = { Passwords, LOCK_CHOICES };
