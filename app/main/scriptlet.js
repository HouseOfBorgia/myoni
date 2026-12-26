// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// scriptlet.js -- a filter list's arguments go into a page's script as text.
//
// The blocker library puts each one into a `...` literal, but leaves the
// backtick unescaped, and puts it there with String.replace, where "$'" and
// "$`" in the argument copy parts of the script (backticks and all). Either
// way a list could run any JavaScript in pages (audit, 2026-12-26). This is
// its CosmeticFilter.getScript with both closed.
'use strict';

const { CosmeticFilter } = require('@ghostery/adblocker');

CosmeticFilter.prototype.getScript = function (getScriptlet) {
  const parsed = this.parseScript();
  if (parsed === undefined)
    return undefined;
  let script = getScriptlet(parsed.name);
  if (script === undefined)
    return undefined;
  parsed.args.forEach((a, i) => {
    const arg = a.replace(/[.*+?^${}()|[\]\\`]/g, '\\$&');
    script = script.replace(`{{${i + 1}}}`, () => arg);
  });
  return script;
};
