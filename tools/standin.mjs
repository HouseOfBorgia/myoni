// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// standin.mjs -- for the PC tests: a copy of Electron (links) with a stand-in
// sfoshelper beside it, which writes down what Myoni tells the phone.
//   const s = standIn(electron, dir)   dir: a new folder of the test's own
//   s.exe      the Electron to start, with s.env in its environment
//   s.heard()  [{ op, ... }] so far
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export function standIn(electron, dir) {
  // (links: beside the original, else a copy)
  let copy = join(mkdtempSync(join(dir, 'standin-')), 'electron');
  try {
    execFileSync('cp', ['-al', dirname(electron), copy], { stdio: 'ignore' });
  } catch (e) {
    rmSync(copy, { recursive: true, force: true });   // (half a copy; no links across disks)
    copy = join(mkdtempSync(join(dir, 'standin-')), 'electron');
    execFileSync('cp', ['-a', dirname(electron), copy]);
  }
  const file = join(dirname(copy), 'heard');
  rmSync(join(copy, 'sfoshelper'), { force: true });
  writeFileSync(join(copy, 'sfoshelper'), '#!/bin/sh\nexec cat >> "$MYONI_TEST_HEARD"\n', { mode: 0o755 });
  return {
    exe: join(copy, basename(electron)),
    env: { MYONI_KBD: '1', MYONI_TEST_HEARD: file },
    heard() {
      return (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter(Boolean)
        .map((l) => { try { return JSON.parse(l); } catch (e) { return {}; } });
    },
  };
}
