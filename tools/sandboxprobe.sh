#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# sandboxprobe.sh -- on the phone: what Myoni can read, write and call from
# inside its sandbox. Start Myoni from the App Grid, then as defaultuser:
#
#   sh ~/sandboxprobe.sh
#
# The report is ~/myoni-sandbox.txt. No file's contents are read (but for
# sailjail's own rules in /etc). It writes in its own folder in Myoni's
# cache, and tries an empty marker file in a few folders that look writable,
# to see whether that reaches the phone; all of it is removed again. It does name folders, sockets
# and D-Bus services of the phone: read it before sending it on. POSIX sh
# (BusyBox). Development only.
#
# (The same file runs inside the sandbox, as "sandboxprobe.sh inside <bus>".)
export LC_ALL=C
# Myoni's sandbox refuses ls, grep and the like by name; busybox itself it
# allows (the profile's private-bin)
if busybox true 2>/dev/null; then
  for a in ls grep sort uniq sed wc cat head tr; do eval "$a() { busybox $a \"\$@\"; }"; done
fi
MARK=.myoni-probe-marker
# folders worth knowing about, if they can be written
dirs() {
  printf '%s\n' "$HOME" "$HOME/.config" "$HOME/.local" "$HOME/.local/share" "$HOME/.local/share/applications" \
    "$HOME/.local/share/system" "$HOME/.cache" /run/user/100000
}
line() { printf '\n== %s\n' "$1"; }

# ---- inside the sandbox
if [ "$1" = inside ]; then
  HERE=$(dirname "$0")
  line "the bus addresses in here"
  echo "as joined: session=$DBUS_SESSION_BUS_ADDRESS system=$DBUS_SYSTEM_BUS_ADDRESS"
  # the sandbox's filtered session bus (the plain socket is blocked in here)
  if [ -S /run/firejail/mnt/dbus/user ]; then
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/firejail/mnt/dbus/user
  else
    DBUS_SESSION_BUS_ADDRESS=${DBUS_SESSION_BUS_ADDRESS:-$2}
  fi
  export DBUS_SESSION_BUS_ADDRESS
  echo "asking: session=$DBUS_SESSION_BUS_ADDRESS"

  line "am I inside? (few programs here = yes)"
  echo "programs in /usr/bin: $(ls /usr/bin | wc -l)"
  grep -E '^(Uid|CapEff|CapBnd|NoNewPrivs|Seccomp):' /proc/self/status
  ls /usr/bin

  # r = read, w = write, - = not; "none" = not there at all. By the file's
  # own permissions: BusyBox doesn't see a read-only mount (the mounts and
  # the marker below say what a write really does)
  acc() {
    if [ ! -e "$1" ]; then echo "none  $1"; return; fi
    r=-; w=-
    [ -r "$1" ] && r=r
    [ -w "$1" ] && w=w
    echo "$r$w    $1"
  }
  line "what matters: not to be reachable, or not writable"
  for p in .ssh .gnupg .profile .bashrc .config/autostart .config/systemd .config/user-dirs.dirs \
           .local/share/applications .local/share/dbus-1 .local/share/systemd .local/share/commhistory \
           .local/share/system .local/share/system/privacy .local/share/system/Contacts \
           .local/share/sailfish-secrets .local/share/org.sailfishos .config/lipstick .local/share/harbour-myoni; do
    acc "$HOME/$p"
  done
  for p in /etc/passwd /etc/shadow /etc/sailjail /var/lib/sailjail /home/.system /run/user/100000/dconf; do
    acc "$p"
  done

  line "what is mounted over home and /run (a tmpfs = a throwaway folder)"
  while read -r _ _ dev root at opts rest; do
    case "$at" in /home*|/run*|/) echo "$at  $opts  from $dev$root  ${rest#*- }" ;; esac
  done < /proc/self/mountinfo

  line "trying a marker file (looked for from outside afterwards)"
  dirs | while IFS= read -r d; do
    # (not ":", whose failed redirection ends the shell)
    if { true > "$d/$MARK"; } 2>/dev/null; then echo "made    $d"; else echo "refused $d"; fi
  done

  line "home folders: names only"
  for d in "$HOME" "$HOME/.config" "$HOME/.local" "$HOME/.local/share" "$HOME/.cache"; do
    echo "-- $d"
    ls -A1 "$d" 2>/dev/null | while IFS= read -r n; do
      [ -d "$d/$n" ] || [ -e "$d/$n" ] || continue
      r=-; w=-
      [ -r "$d/$n" ] && r=r
      [ -w "$d/$n" ] && w=w
      echo "$r$w    $n"
    done
  done

  line "other places"
  for d in /home /media /run/media /run/media/defaultuser /tmp /var /opt; do
    echo "-- $d: $(ls -A "$d" 2>/dev/null | wc -l) entries"
  done

  line "sockets and folders under /run"
  ls -A1 /run /run/user/100000 /run/dbus 2>/dev/null

  line "devices"
  ls /dev

  line "processes seen"
  for p in /proc/[0-9]*; do cat "$p/comm" 2>/dev/null; done | sort | uniq -c

  if [ -x "$HERE/dbus-send" ]; then
    for bus in session system; do
      line "D-Bus, $bus bus: services visible, and whether a call gets through"
      "$HERE/dbus-send" --$bus --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
          org.freedesktop.DBus.ListNames > "$HERE/names" 2>&1 || head -n 3 "$HERE/names"
      sed -n 's/^ *string "\([^:].*\)"$/\1/p' "$HERE/names" | sort |
      while IFS= read -r name; do
        # Ping does nothing in the service; refused = the sandbox's filter
        if out=$("$HERE/dbus-send" --$bus --print-reply --reply-timeout=2000 --dest="$name" / \
                   org.freedesktop.DBus.Peer.Ping 2>&1); then
          echo "talk  $name"
        else
          echo "no    $name  ($(printf %s "$out" | head -n 1 | sed 's/^Error \([^:]*\):.*/\1/'))"
        fi
      done
    done
    rm -f "$HERE/names"
  else
    line "D-Bus: no dbus-send to ask with"
  fi
  exit 0
fi

# ---- outside: find Myoni, go in, collect sailjail's rules
[ "$(id -u)" = 0 ] && { echo "Run as defaultuser, not root." >&2; exit 1; }
PID=
for p in /proc/[0-9]*; do
  if tr '\0' ' ' < "$p/cmdline" 2>/dev/null | grep -q 'myoni-entry:/myoni-browser'; then
    case "$(cat "$p/comm" 2>/dev/null)" in
      firejail|invoker|sailjail|sh|busybox) ;;
      *) PID=${p#/proc/}; break ;;
    esac
  fi
done
[ -n "$PID" ] || { echo "Myoni is not running: start it from the App Grid first." >&2; exit 1; }

OUT=$HOME/myoni-sandbox.txt
DIR=$HOME/.cache/myoni/sandboxprobe
mkdir -p "$DIR" || exit 1
cp "$0" "$DIR/probe.sh"
[ -x /usr/bin/dbus-send ] && cp /usr/bin/dbus-send "$DIR/dbus-send"
BUS=$(tr '\0' '\n' < "/proc/$PID/environ" 2>/dev/null | sed -n 's/^DBUS_SESSION_BUS_ADDRESS=//p')
BUS=${BUS:-unix:path=/run/user/100000/dbus/user_bus_socket}

{
  line "Myoni"
  rpm -q harbour-myoni 2>/dev/null
  rpm -qa 2>/dev/null | grep -E '^(sailfish-electron|sailjail|firejail|xdg-dbus-proxy|sailfish-version)'
  line "the browser process (seen from outside)"
  grep -E '^(Uid|CapEff|CapBnd|NoNewPrivs|Seccomp):' "/proc/$PID/status"
  line "services on the session bus outside the sandbox (count, to compare)"
  dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus \
      org.freedesktop.DBus.ListNames 2>/dev/null | grep -c 'string "[^:]'

  echo; echo "######## inside the sandbox"
  firejail --join="$PID" /bin/sh "$DIR/probe.sh" inside "$BUS" 2>&1 ||
    echo "FAILED to join the sandbox (firejail --join, exit $?)"

  echo; echo "######## markers that reached the phone's own folders"
  dirs | while IFS= read -r d; do
    if [ -e "$d/$MARK" ]; then echo "REAL  $d"; rm -f "$d/$MARK"; else echo "no    $d"; fi
  done

  echo; echo "######## sailjail's rules"
  for f in /etc/sailjail/permissions/Notifications.permission /etc/sailjail/permissions/Sharing.permission \
           /etc/sailjail/permissions/Base.permission \
           /etc/sailjail/permissions/Internet.permission /etc/sailjail/permissions/Audio.permission \
           /etc/sailjail/permissions/Microphone.permission /etc/sailjail/permissions/Camera.permission \
           /etc/sailjail/permissions/Location.permission /etc/sailjail/permissions/UserDirs.permission \
           /etc/sailjail/permissions/RemovableMedia.permission /etc/sailjail/permissions/harbour-myoni.profile; do
    line "$f"
    grep -v '^[[:space:]]*#' "$f" 2>&1 | grep -v '^[[:space:]]*$'
  done
  line "rule files there"
  ls /etc/sailjail/permissions /etc/sailjail/applications 2>/dev/null
} > "$OUT" 2>&1

rm -f "$DIR/probe.sh" "$DIR/dbus-send"
rmdir "$DIR"
echo "Written: $OUT ($(wc -l < "$OUT") lines)"
grep -E '^FAILED|^programs in|^REAL' "$OUT"
