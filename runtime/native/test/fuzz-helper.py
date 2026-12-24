# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# fuzz-helper.py -- sfoshelper built with ASan and UBSan, on its own D-Bus:
# broken and crafted lines on its stdin, and calls to its D-Bus objects from
# "another app".
import glob, json, os, random, subprocess, sys, time

S = ['-g', '-O1', '-fsanitize=address,undefined', '-fno-sanitize-recover=all', '-fno-omit-frame-pointer', '-std=c++17', '-fPIC', '-DQT_NO_KEYWORDS']
qt = subprocess.check_output(['pkg-config', '--cflags', '--libs', 'Qt5Core', 'Qt5DBus', 'Qt5Positioning']).decode().split()
src = sorted(glob.glob('/r/native/sfoshelper/*.cpp'))
subprocess.check_call(['g++', *S, *src, '-o', '/tmp/w/helper', *qt, '-lpthread'])

if len(sys.argv) < 2:   # inside a session bus of our own
    os.execvp('dbus-run-session', ['dbus-run-session', '--', sys.executable, '-I', __file__, 'bus'])

random.seed(7)
JUNK = [None, 0, -1, 1, 2**31, 2**63, 1e308, -1e308, True, '', 'x' * 100000, '\u0000\ud800', [], {}, [[1] * 1000], {'a': {'b': {}}}]
OPS = ['focus', 'blur', 'xfer-new', 'xfer-progress', 'xfer-start', 'xfer-done', 'xfer-', 'mpris', 'mpris-play', 'loc-start', 'loc-stop', 'loc-', 'notify', 'notify-close', 'notifyx', 'share', 'cover', 'bogus']
KEYS = ['kind', 'im', 'fc', 'pred', 'rs', 'ac', 'text', 'cur', 'anc', 'dl', 'name', 'path', 'mime', 'size', 'xfer', 'p', 'status', 'reason', 'id', 'title', 'body', 'replaces', 'silent', 'icon', 'url', 'high', 'cmd', 'actions', 'n']

def line():
    r = random.random()
    if r < 0.1:
        return os.urandom(random.randrange(1, 5000)).replace(b'\n', b' ')
    if r < 0.12:
        return b'[' * random.randrange(1, 200000)
    o = {'op': random.choice(OPS)}
    for k in random.sample(KEYS, random.randrange(0, 9)):
        o[k] = random.choice(JUNK + ['text', 'password', 'url', 'numeric', 'https://x/', 'tel:1'])
    return json.dumps(o).encode('utf-8', 'surrogatepass')

log = open('/tmp/w/helper.log', 'wb')
h = subprocess.Popen(['/tmp/w/helper'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=log,
                     env=dict(os.environ, SFE_DBUS_NAME='org.myoni.browser', SFE_ORG='org.myoni', SFE_OPEN_PATH='/browser', SFE_APP_NAME='Myoni', QT_QPA_PLATFORM='offscreen',
                              ASAN_OPTIONS='detect_leaks=0', UBSAN_OPTIONS='print_stacktrace=1'))
time.sleep(2)
n = calls = 0
end = time.time() + 40
try:
    while time.time() < end and h.poll() is None:
        for _ in range(200):
            h.stdin.write(line() + b'\n'); n += 1
        if random.random() < 0.3:   # a line over the limit, in pieces
            h.stdin.write(b'{"op":"focus","text":"' + b'a' * 3_000_000 + b'"}\n')
        h.stdin.flush()
        for _ in range(5):          # another app on the bus
            member = random.choice(['openUrl', 'activate', 'cancelTransfer', 'restartTransfer', 'Cover', 'x'])
            path = random.choice(['/browser', '/transfers', '/cover', '/', '/sfe'])
            iface = random.choice(['org.myoni.browser', 'io.github.HouseOfBorgia.SailfishElectron.Transfers', 'io.github.HouseOfBorgia.SailfishElectron.Cover'])
            args = random.choice([[], ['string:x'], ['array:string:https://a.test/', ], ['array:string:javascript:alert(1)'], ['int32:5'], ['int32:-2147483648'], ['string:' + 'h' * 100000], ['array:int32:1,2,3'], ['boolean:true', 'string:y']])
            subprocess.run(['dbus-send', '--session', '--type=method_call', '--dest=org.myoni.browser', path, f'{iface}.{member}', *args], capture_output=True, timeout=10)
            calls += 1
except (BrokenPipeError, OSError) as e:
    print('pipe:', e)
alive = h.poll() is None
try:
    h.stdin.close()
    h.wait(timeout=20)
except Exception as e:
    h.kill(); print('did not end:', e)
log.close()
text = open('/tmp/w/helper.log', 'rb').read().decode('utf-8', 'replace')
bad = not alive or h.returncode != 0 or 'runtime error' in text or 'AddressSanitizer' in text
if bad:
    i = max(text.find('runtime error'), text.find('AddressSanitizer'), 0)
    print('FAIL helper: exit', h.returncode, '\n', text[max(0, i - 300):i + 3000])
    sys.exit(1)
print(f'ok   helper: {n} lines and {calls} D-Bus calls, ended cleanly')
