#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
"""electron-watch.py -- Electron's security releases and major-version
calendar, for .github/workflows/electron-watch.yml (daily).

Security: Chromium's fixes reach Myoni through Electron patch releases of
the major tools/deps.json pins. The newest stable release of that major, if
newer than the pin, goes into deps.json with its two zips' sha256 from its
SHASUMS256.txt, each checked against GitHub's own digest of the asset (two
sources must agree). Myoni's version goes up by a patch when the pinned one
is already released (a tag), so the next tag is new to Harpoon. Prints
version=<new> for the workflow (GITHUB_OUTPUT), which opens a pull request.

Calendar: Electron's schedule (releases.electronjs.org/schedule.json). An
issue when a newer major is stable (porting Myoni to it is work: GTK stubs,
the checks), and one when the pinned major's end of life is 60 days away
(a reminder at 14). One issue per event: an open or closed issue with the
same title is left alone. The calendar goes into the run's summary.

  tools/electron-watch.py check     # read only: what would change
  tools/electron-watch.py apply     # deps.json (+ version) and issues
Environment: GITHUB_TOKEN, GITHUB_REPOSITORY (issues, tag lookup).
"""
import datetime
import json
import os
import re
import sys
import urllib.error
import urllib.request

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
DEPS = os.path.join(ROOT, 'tools', 'deps.json')
PKG = os.path.join(ROOT, 'app', 'package.json')
LOCK = os.path.join(ROOT, 'app', 'package-lock.json')
API = 'https://api.github.com'
SCHEDULE = 'https://releases.electronjs.org/schedule.json'
EOL_WARN_DAYS = 60
EOL_AGAIN_DAYS = 14
ZIPS = ('linux-arm64', 'linux-x64')


def get(url, token=True, data=None, method=None):
    h = {'User-Agent': 'myoni-electron-watch', 'Accept': 'application/vnd.github+json'}
    if token and url.startswith(API) and os.environ.get('GITHUB_TOKEN'):
        h['Authorization'] = 'Bearer ' + os.environ['GITHUB_TOKEN']
    body = json.dumps(data).encode() if data is not None else None
    if body:
        h['Content-Type'] = 'application/json'
    req = urllib.request.Request(url, data=body, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def getjson(url, **kw):
    return json.loads(get(url, **kw))


def vtuple(v):
    return tuple(int(x) for x in v.split('.'))


def newest_patch(major):
    best = None
    for page in (1, 2):
        rels = getjson(f'{API}/repos/electron/electron/releases?per_page=100&page={page}')
        for r in rels:
            m = re.fullmatch(r'v(\d+\.\d+\.\d+)', r.get('tag_name', ''))
            if not m or r.get('prerelease') or r.get('draft') or not m.group(1).startswith(f'{major}.'):
                continue
            if best is None or vtuple(m.group(1)) > vtuple(best[0]):
                best = (m.group(1), r)
    return best


def hashes(version, release):
    """sha256 of the two zips: SHASUMS256.txt and GitHub's digests, agreeing."""
    sums = get(f'https://github.com/electron/electron/releases/download/v{version}/SHASUMS256.txt', token=False).decode()
    out = {}
    for p in ZIPS:
        name = f'electron-v{version}-{p}.zip'
        m = re.search(r'^([0-9a-f]{64}) \*?' + re.escape(name) + r'$', sums, re.M)
        if not m:
            raise SystemExit(f'{name}: not in SHASUMS256.txt')
        digest = next((a.get('digest') or '' for a in release.get('assets', []) if a.get('name') == name), '')
        if digest != 'sha256:' + m.group(1):
            raise SystemExit(f'{name}: SHASUMS256.txt says {m.group(1)}, GitHub says {digest or "nothing"}')
        out[p] = m.group(1)
    return out


def released(version):
    repo = os.environ.get('GITHUB_REPOSITORY')
    if not repo:
        return True
    try:
        get(f'{API}/repos/{repo}/git/ref/tags/v{version}')
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def bump_patch(v):
    a, b, c = vtuple(v)
    return f'{a}.{b}.{c + 1}'


def write_json(path, d):
    with open(path, 'w') as f:
        f.write(json.dumps(d, indent=2, ensure_ascii=False) + '\n')


# The titles this watcher has opened before. Only its own (GitHub Actions'):
# anyone can open an issue with a title of this kind, which would have kept
# the real one from being opened.
def issues_titles(repo):
    titles = {}
    for state in ('open', 'closed'):
        for page in (1, 2, 3):
            l = getjson(f'{API}/repos/{repo}/issues?state={state}&per_page=100&page={page}')
            for i in l:
                if 'pull_request' not in i and (i.get('user') or {}).get('login') == 'github-actions[bot]':
                    titles[i['title']] = i
            if len(l) < 100:
                break
    return titles


def main():
    mode = sys.argv[1] if len(sys.argv) > 1 else 'check'
    deps = json.load(open(DEPS))
    pinned = deps['electron']['version']
    major = int(pinned.split('.')[0])
    today = datetime.date.today()
    summary = []
    out = {}

    # ---- security: the pinned major's newest patch release
    best = newest_patch(major)
    if best and vtuple(best[0]) > vtuple(pinned):
        new, rel = best
        h = hashes(new, rel)
        summary.append(f'Electron {new} is out (pinned: {pinned}); sha256 agree in SHASUMS256.txt and GitHub\'s digests.')
        if mode == 'apply':
            deps['electron']['version'] = new
            deps['electron']['sha256'] = h
            write_json(DEPS, deps)
            pkg = json.load(open(PKG))
            cur = pkg['version']
            if released(cur):
                nv = bump_patch(cur)
                pkg['version'] = nv
                write_json(PKG, pkg)
                lock = json.load(open(LOCK))
                lock['version'] = nv
                if '' in lock.get('packages', {}):
                    lock['packages']['']['version'] = nv
                write_json(LOCK, lock)
                summary.append(f'Myoni {cur} -> {nv}.')
                out['myoni'] = nv
            else:
                out['myoni'] = cur
            out['version'] = new
    else:
        summary.append(f'Electron {pinned} is the newest {major}.x.')

    # ---- the calendar
    sched = json.loads(get(SCHEDULE, token=False))
    rows = {int(x['version'].split('.')[0]): x for x in sched if re.fullmatch(r'\d+\.0\.0', x.get('version', ''))}
    events = []   # (title, body)
    cur = rows.get(major)
    summary.append('')
    summary.append('| Electron | stable | end of life | status |')
    summary.append('|---|---|---|---|')
    for n in sorted(rows):
        if n >= major - 1 and n <= major + 3:
            r = rows[n]
            mark = ' (Myoni)' if n == major else ''
            summary.append(f"| {n}{mark} | {r.get('stableDate', '?')} | {r.get('eolDate', '?')} | {r.get('status', '?')} |")
    if cur and cur.get('eolDate'):
        eol = datetime.date.fromisoformat(cur['eolDate'])
        left = (eol - today).days
        summary.append('')
        summary.append(f'Electron {major} gets fixes until {eol} ({left} days).')
        plan = ('Port Myoni to a newer major (tools/deps.json, the GTK stubs from runtime/native/stubs/gen-stubs.py, '
                'tools/m1test.mjs on the PC, a phone build), then release.')
        if left <= EOL_WARN_DAYS:
            events.append((f'Electron {major} reaches end of life on {eol}',
                           f'Electron {major}, which Myoni uses, gets no more security fixes after {eol} '
                           f'({left} days from {today}). {plan}'))
        if left <= EOL_AGAIN_DAYS:
            events.append((f'Electron {major} ends in {EOL_AGAIN_DAYS} days ({eol})',
                           f'{left} days of security fixes left for Electron {major}. {plan}'))
    for n, r in sorted(rows.items()):
        if n > major and r.get('status') == 'stable':
            events.append((f'Electron {n} is stable: port Myoni',
                           f'Electron {n} (Chromium {r.get("chromiumVersion")}) went stable on {r.get("stableDate")}; '
                           f'it gets fixes until {r.get("eolDate")}. Myoni is on {pinned}'
                           + (f', whose fixes end on {cur["eolDate"]}' if cur else '') + '. '
                           'Port when its first patch releases are out: tools/deps.json, the GTK stubs, '
                           'the PC checks, a phone build.'))

    repo = os.environ.get('GITHUB_REPOSITORY')
    if events and repo and mode == 'apply':
        have = issues_titles(repo)
        for title, body in events:
            if title in have:
                continue
            get(f'{API}/repos/{repo}/issues', data={'title': title, 'body': body + '\n\n(opened by tools/electron-watch.py)'}, method='POST')
            summary.append(f'Opened: {title}')
    else:
        for title, _ in events:
            summary.append(f'Due: {title}')

    text = '\n'.join(summary) + '\n'
    print(text)
    if os.environ.get('GITHUB_STEP_SUMMARY'):
        with open(os.environ['GITHUB_STEP_SUMMARY'], 'a') as f:
            f.write('## Electron watch\n\n' + text)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as f:
            for k, v in out.items():
                f.write(f'{k}={v}\n')


if __name__ == '__main__':
    main()
