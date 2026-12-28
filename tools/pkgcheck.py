#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
"""pkgcheck.py -- the finished RPM, looked at before anyone gets them:
Electron's fuses, no switch that turns protection off, no debug port of its
own, the sandbox entry's permissions, file modes.

    python3 -I tools/pkgcheck.py <harbour-myoni.rpm>

Needs rpm and bsdtar or rpm2cpio + cpio. (The running browser:
tools/surfacetest.mjs.)
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
FUSES = {'run as Node': 'off', 'NODE_OPTIONS': 'off', '--inspect arguments': 'off', 'extra file:// rights': 'off'}
PERMISSIONS = 'Internet;Audio;Microphone;Camera;Location;UserDirs;RemovableMedia'
# as a switch, or a name handed to appendSwitch
OFF = re.compile(rb'''(?:--|appendSwitch\(\s*['"])(no-sandbox|disable-seccomp-filter-sandbox|disable-namespace-sandbox|no-zygote-sandbox|disable-web-security|'''
                 rb'''disable-site-isolation-trials|single-process|ignore-certificate-errors|allow-running-insecure-content|remote-allow-origins)\b''')
bad = 0


def check(what, ok, more=''):
    global bad
    bad += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {what}{'' if ok else f': {more}'}")


def unpack(rpm, to):
    if shutil.which('bsdtar'):
        subprocess.run(['bsdtar', '-xf', rpm, '-C', to], check=True)
    else:
        a = subprocess.Popen(['rpm2cpio', rpm], stdout=subprocess.PIPE)
        subprocess.run(['cpio', '-idm', '--quiet'], stdin=a.stdout, cwd=to, check=True)
        if a.wait():
            sys.exit(f'{rpm}: rpm2cpio failed')


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    rpms = [os.path.abspath(p) for p in sys.argv[1:]]
    with tempfile.TemporaryDirectory(prefix='pkgcheck.') as d:
        modes = []
        for r in rpms:
            unpack(r, d)
            modes += subprocess.run(['rpm', '-qp', '--nosignature', '--qf', r'[%{FILEMODES:perms} %{FILEUSERNAME} %{FILENAMES}\n]', r],
                                    check=True, capture_output=True, text=True).stdout.splitlines()
        # the App Grid removes, and Sailfish's installer installs, this one package only
        needs = subprocess.run(['rpm', '-qp', '--nosignature', '--requires', rpms[0]], check=True, capture_output=True, text=True).stdout
        check('it needs no other package of ours', 'sailfish-electron' not in needs and 'myoni' not in needs, needs)
        exe = [os.path.join(p, 'electron') for p, _, f in os.walk(d) if 'electron' in f and 'chrome_100_percent.pak' in f]
        check('one Electron in the package', len(exe) == 1, str(exe))
        if exe:
            r = subprocess.run([sys.executable, '-I', os.path.join(HERE, '../runtime/tools/fuses.py'), exe[0]], capture_output=True, text=True)
            got = dict(x.rsplit(': ', 1) for x in r.stdout.splitlines())
            wrong = {k: got.get(k) for k, v in FUSES.items() if got.get(k) != v}
            check('fuses: no Node mode, NODE_OPTIONS, debugger or extra file:// rights', not wrong, f'{wrong} {r.stderr}')
        texts, found = 0, []
        for p, _, files in os.walk(d):
            for f in files:
                x = os.path.join(p, f)
                if os.path.islink(x) or not re.search(r'\.(js|sh|desktop|service|profile|json)$|/bin/', x):
                    continue
                texts += 1
                for m in OFF.finditer(open(x, 'rb').read()):
                    found.append(f'{os.path.relpath(x, d)}: {m.group(1).decode()}')
        check('no switch that turns protection off, in any script', texts > 50 and not found, f'{texts} files; {found}')
        entry = os.path.join(d, 'usr/share/applications/harbour-myoni.desktop')
        text = open(entry).read() if os.path.exists(entry) else ''
        check('the sandbox entry asks for the known permissions only', re.findall(r'^Permissions=(.*)$', text, re.M) == [PERMISSIONS], text)
        check('... and nothing turns Sailjail off', not re.search(r'^(Sandboxing=Disabled|X-Nemo-Sandbox)', text, re.M | re.I), text)
        # (perms: -rwsr-xr-x; links are always rwxrwxrwx)
        odd = [m for m in modes if m[0] != 'l' and (m[3] in 'sS' or m[6] in 'sS' or m[8] == 'w' or m.split()[1] != 'root')]
        check('no setuid files, all root\'s, none writable by others', len(modes) > 50 and not odd, str(odd[:5]))
    print('all checks passed' if not bad else f'{bad} FAILED')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
