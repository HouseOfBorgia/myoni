# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# fuzz-helper.py -- sfoshelper built with ASan and UBSan, on its own D-Bus:
# broken and crafted lines on its stdin, and calls to its D-Bus objects from
# "another app". And it hears the screen lock (fake-mce.cpp).
import glob, json, os, random, select, subprocess, sys, time

S = ['-g', '-O1', '-fsanitize=address,undefined', '-fno-sanitize-recover=all', '-fno-omit-frame-pointer', '-std=c++17', '-fPIC', '-DQT_NO_KEYWORDS']
qt = subprocess.check_output(['pkg-config', '--cflags', '--libs', 'Qt5Core', 'Qt5DBus', 'Qt5Positioning']).decode().split()
src = sorted(glob.glob('/r/native/sfoshelper/*.cpp'))
moc = subprocess.check_output(['pkg-config', '--variable=host_bins', 'Qt5Core']).decode().strip() + '/moc'
subprocess.check_call([moc, '-DQT_NO_KEYWORDS', '/r/native/sfoshelper/sfos.cpp', '-o', '/tmp/w/sfos.moc'])
subprocess.check_call(['g++', *S, '-I/tmp/w', *src, '-o', '/tmp/w/helper', *qt, '-lpthread'])

if len(sys.argv) < 2:   # inside a session bus of our own
    os.execvp('dbus-run-session', ['dbus-run-session', '--', sys.executable, '-I', __file__, 'bus'])

# the screen lock, from a stand-in mce on a "system bus" (this one)
subprocess.check_call(['g++', '-std=c++17', '-fPIC', '/r/native/test/fake-mce.cpp', '-o', '/tmp/w/fake-mce', *qt])
os.environ['DBUS_SYSTEM_BUS_ADDRESS'] = os.environ['DBUS_SESSION_BUS_ADDRESS']
h = subprocess.Popen(['/tmp/w/helper'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                     env=dict(os.environ, SFE_KBD='0', QT_QPA_PLATFORM='offscreen', ASAN_OPTIONS='detect_leaks=0'))
time.sleep(2)
heard = b''
def told(member, value):
    global heard
    subprocess.check_call(['/tmp/w/fake-mce', member, value], timeout=10)
    got = b''
    while select.select([h.stdout], [], [], 1)[0]:
        chunk = os.read(h.stdout.fileno(), 4096)
        if not chunk:
            break
        got += chunk
    return got.count(b'"screen-locked"')
want = [('tklock_mode_ind', 'locked', 1), ('tklock_mode_ind', 'unlocked', 0), ('display_status_ind', 'off', 1), ('display_status_ind', 'on', 0)]
for member, value, n in want:
    got = told(member, value)
    if got != n:
        print(f'FAIL helper: {member} {value}: told {got} times, not {n}')
        sys.exit(1)
h.stdin.close()
h.wait(timeout=20)
print('ok   helper: the screen locking and the display going off are passed on')

# notifications closed or replaced before lipstick has answered for them, and
# one closed as Myoni ends: all gone from the Events view (they stayed)
subprocess.check_call(['g++', '-std=c++17', '-fPIC', '/r/native/test/fake-notes.cpp', '-o', '/tmp/w/fake-notes', *qt])
notes = subprocess.Popen(['/tmp/w/fake-notes'], stdout=subprocess.PIPE, text=True)
notes.stdout.readline()
h = subprocess.Popen(['/tmp/w/helper'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     env=dict(os.environ, SFE_KBD='0', QT_QPA_PLATFORM='offscreen', ASAN_OPTIONS='detect_leaks=0'))
time.sleep(1.5)
def tell(*ops):
    for o in ops:
        h.stdin.write(json.dumps(o).encode() + b'\n')
    h.stdin.flush()
note = lambda i, **k: dict({'op': 'notify', 'id': i, 'title': 't', 'body': 'b'}, **k)
tell(note(1), {'op': 'notify-close', 'id': 1})        # 100: closed at once
time.sleep(1)
tell(note(2), note(3, replaces=2))                    # 101, and 102 in its place
time.sleep(1)
tell(note(4, replaces=3))                             # 102 again, answered for by now
time.sleep(1)
tell(note(5), {'op': 'notify-close', 'id': 5})        # 103: closed at the end
h.stdin.close()
h.wait(timeout=20)
time.sleep(0.5)
notes.kill()
got = notes.stdout.read().split('\n')
shown = [x.split()[1] for x in got if x.startswith('shown')]
closed = [x.split()[1] for x in got if x.startswith('closed')]
if shown != ['100', '101', '102', '102', '103'] or closed != ['100', '101', '103']:
    print(f'FAIL helper: notifications shown {shown}, closed {closed}')
    sys.exit(1)
print('ok   helper: a notification closed before lipstick answered is closed')

# haptics: Silica's events asked of the feedback service, no others
subprocess.check_call(['g++', '-std=c++17', '-fPIC', '/r/native/test/fake-ngf.cpp', '-o', '/tmp/w/fake-ngf', *qt])
ngf = subprocess.Popen(['/tmp/w/fake-ngf'], stdout=subprocess.PIPE, text=True)
ngf.stdout.readline()
h = subprocess.Popen(['/tmp/w/helper'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     env=dict(os.environ, SFE_KBD='0', QT_QPA_PLATFORM='offscreen', ASAN_OPTIONS='detect_leaks=0'))
time.sleep(1)
asked = ['pulldown_highlight', 'ringtone', 'pulldown_lock', '', 'feedback_press_weak', 'close_app']
tell(*({'op': 'buzz', 'event': e} for e in asked), {'op': 'buzz'}, {'op': 'buzz', 'event': 7})
time.sleep(1)
h.stdin.close()
h.wait(timeout=20)
ngf.kill()
got = ngf.stdout.read().split('\n')[:-1]
if got != [f'play {e} sa{{sv}}' for e in asked if e not in ('ringtone', '')]:
    print(f'FAIL helper: haptics {got}')
    sys.exit(1)
print('ok   helper: haptics reach the feedback service, only the four')

random.seed(7)
JUNK = [None, 0, -1, 1, 2**31, 2**63, 1e308, -1e308, True, '', 'x' * 100000, '\u0000\ud800', [], {}, [[1] * 1000], {'a': {'b': {}}}]
OPS = ['focus', 'blur', 'xfer-new', 'xfer-progress', 'xfer-start', 'xfer-done', 'xfer-', 'mpris', 'mpris-play', 'loc-start', 'loc-stop', 'loc-', 'notify', 'notify-close', 'notifyx', 'share', 'buzz', 'cover', 'bogus']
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
