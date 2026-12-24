// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// vault-host.js -- the vault's own process (Electron's utilityProcess,
// started by main/passwords.js): the only place that holds the vault's key
// and the opened logins. Locking ends the process, so both are gone.
//
// Messages from main/passwords.js: { id, op, a } -> { id, r } or { id, error }.
// Errors are codes; nothing here writes to the log.
'use strict';

const fs = require('fs');
const { Vault, generate } = require('./vault');

try {
  fs.writeFileSync('/proc/self/coredump_filter', '0');   // no memory in a core dump
} catch (e) { /* not here */ }

const v = new Vault(process.argv[2]);
const text = (b) => (ArrayBuffer.isView(b) ? Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('utf8') : b);   // the master password, as bytes
const OPS = {
  create: (a) => v.create(text(a.master)),
  unlock: (a) => v.unlock(text(a.master)),
  verify: (a) => v.verify(text(a.master)),
  change: (a) => v.change(text(a.old), text(a.master)),
  list: () => v.list(),
  item: (a) => v.item(a.id),
  secret: (a) => v.byId(a.id).password,
  match: (a) => v.match(a.page, a.site),
  take: (a) => v.take(a.id, a.page, a.link, a.site),
  judge: (a) => v.judge(a),
  keep: (a) => v.keep(a),
  never: (a) => v.never(a.origin),
  add: (a) => v.add(a),
  edit: (a) => v.edit(a),
  remove: (a) => v.remove(a.id),
  generate: () => generate(),
  plan: (a) => v.plan(Buffer.from(a.data).toString('utf8')),
  apply: () => v.apply(),
  export: (a) => v.exportTo(a.file),
};
let queue = Promise.resolve();   // one at a time
process.parentPort.on('message', (e) => {
  const m = e.data || {};
  queue = queue.then(async () => {
    try {
      if (!Object.hasOwn(OPS, m.op))
        throw new Error('op');
      if (!v.key && m.op !== 'create' && m.op !== 'unlock' && m.op !== 'generate')
        throw Object.assign(new Error('locked'), { code: 'locked' });
      process.parentPort.postMessage({ id: m.id, r: await OPS[m.op](m.a || {}) });
    } catch (err) {
      process.parentPort.postMessage({ id: m.id, error: String(err.code || 'failed') });
    }
  });
});
