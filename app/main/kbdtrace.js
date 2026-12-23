// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// kbdtrace.js -- the keyboard trace, for wrong text from the keyboard: what
// it was told of the field and what it sent, line by line, in
// kbd-trace.log beside the log. It holds typed text, so it runs only while
// the user has made the file kbd-trace in Myoni's profile
// (touch ~/.config/myoni/kbd-trace, then start Myoni), is readable by the
// user only and is never part of a report. A password field's text, keys and
// lengths are left out.
'use strict';
const fs = require('fs');
const path = require('path');

const MAX = 2 * 1024 * 1024;

function start(kbd, profile, logDir, log) {
  if (!fs.existsSync(path.join(profile, 'kbd-trace')))
    return false;
  const file = path.join(logDir, 'kbd-trace.log');
  let out, size = 0, hidden = false;
  try {
    fs.rmSync(file, { force: true });
    out = fs.openSync(file, 'wx', 0o600);
  } catch (e) {
    log(`keyboard trace: ${e.message}`);
    return false;
  }
  const t0 = Date.now();
  const line = (dir, o) => {
    if (size > MAX)
      return;
    const s = `${((Date.now() - t0) / 1000).toFixed(3)} ${dir} ${JSON.stringify(o)}\n`;
    size += s.length;
    try { fs.writeSync(out, s); } catch (e) { size = MAX + 1; }
  };
  const send = kbd.send, event = kbd.event;
  kbd.send = function (o) {
    if (o && (o.op === 'focus' || o.op === 'blur')) {
      if (o.op === 'focus')
        hidden = o.kind === 'password';
      line('told', hidden && o.op === 'focus' ? { op: 'focus', kind: 'password' } : o);
    }
    return send.call(this, o);
  };
  kbd.event = function (ev) {
    if (ev && ['commit', 'preedit', 'key', 'closed'].includes(ev.ev) && (!hidden || ev.ev === 'closed'))
      line('sent', ev);
    return event.call(this, ev);
  };
  log(`keyboard trace on: typed text goes to ${file} (remove ${path.join(profile, 'kbd-trace')} to stop)`);
  return true;
}

module.exports = { start };
