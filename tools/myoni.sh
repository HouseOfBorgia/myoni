#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# myoni.sh -- run Myoni on the phone for a test, as defaultuser, and report.
# POSIX sh (BusyBox). Unpack the bundle in ~ so this sits in ~/myoni/.
#   sh ~/myoni/myoni.sh [<arm>[+<arm>...]] [address]
# With no address Myoni reopens the last session. The default arm "std" is
# the probe's best setup: Chromium's own Wayland window on the GPU (ANGLE on
# GLES), the EGL adapter's 90 Hz frame clock locked to lipstick's frame
# callbacks, page frame timing logged. Arms add to it:
#   wl        the Wayland messages about the window (WAYLAND_DEBUG, the
#             per-frame ones left out): what size lipstick asks for
#   kp        keyboard word prediction on
#   nk        no keyboard bridge
#   n60       Chromium's own 60 Hz frame clock instead of the 90 Hz one
#   wsw       software drawing instead of the GPU
#   fps       Chromium's on-screen FPS meter
#   big       run on the big cores only
#   ns        sandbox off
#   ol        phase lock the old way (every swap that waited, GPU waits too)
#   nf        no GPU completion fences (GPU and lipstick waits not told apart)
#   cr        rasterize on the CPU instead of the GPU
#   m0        no multisampling in GPU rasterization
#   ni        Myoni at a lower CPU priority (nice 10) than lipstick
#   nsa       no swap-ahead (on by default since M1.5: Chromium's swap does
#             not wait for the GPU; a helper thread hands the finished frame
#             to lipstick, so the next frame is drawn while the GPU finishes
#             this one; libswapahead.so, Myoni only, nothing phone-wide)
#   cb        the page processes' compositor (scrolling) threads on the big
#             cores only (taskset per thread, from the 2 s sampler)
#   rn        the page processes' other threads at a lower priority (nice 5;
#             a process may lower its own), so the scrolling thread goes first
#             (the IO thread, which brings the touches, stays as it is)
#   tt        (no effect: lipstick's touches arrive on time, 2026-12-12)
#             touch times from lipstick (libtouchtime.so: Chromium on
#             Wayland stamps a touch when it reads it, not when the finger
#             was there; with tt it gets lipstick's own times, so the
#             scroll resampler can even the steps out). Without tt the
#             library only measures ([touch] lines); arm nt leaves it out.
#   nt        no libtouchtime.so at all
#   kal       Chromium's Kalman scroll predictor instead of linear resampling
#             (tried 2026-12-12: awful)
#   (Since M2.11 Myoni itself turns on eqr's scrolling, so std = eqr; an arm
#   below that names the features replaces it, cs turns it off.)
#   cs        Chromium's own scrolling (MYONI_SCROLL=chromium; std before M2.11)
#   eq        a predicted scroll step for frames that got no new touch
#             (lipstick sends ~85 touches/s to a 90 Hz screen: without it
#             about 1 frame in 17 stands still; Chromium's
#             WaitForLateScrollEvents mode UseScrollPredictorForEmptyQueue,
#             linear, at most ~6 ms past the last touch)
#             (tried 2026-12-12: slow drags perfect, something off at mid
#             speed)
#   eqx       eq with Chromium's experimental prediction: no ~6 ms limit,
#             aims 4 ms later (fills those frames fully; may overshoot a
#             little when the finger stops) (tried: slightly worse than eq)
#   ed        eq's predicted step, but only when no touch has come ~3 ms into
#             the frame; touches and fling steps that arrive early in a
#             frame still go out at once, as without an arm (Chromium's mode
#             UseScrollPredictorForDeadline). eq holds everything, flings
#             too, until the next frame starts.
#   eqr       eq, and flings resampled and predicted the same way
#             (ResampleScrollEventsForFling): a fling step that misses its
#             frame is filled in (tried 2026-12-12: best with ed, more
#             natural; Myoni's default since M2.11)
#   eqf       eq with Android Chrome's smoothing of predicted steps (one-euro
#             filter, FilteringScrollPrediction + ScrollPredictorRefined-
#             HasPrediction, both on by default only on Android)
#   nrs       no scroll resampling (Chromium's ResamplingScrollEvents off)
#   q         quiet: no page frame timing ([raf]/[media] lines), which runs a
#             per-frame loop in every page and frame; for CPU comparisons
#   v         verbose (Chromium INFO log, page console messages)
# Log: ~/myoni/logs/<arm>.log. Press Enter to stop; a report follows.
# From the Electron probe's launcher (baltic-engine commit bde08a9).
D=$(cd "$(dirname "$0")" && pwd)
NAME=myoni EXE="$D/electron"
PAT="$D/electro[n] "   # Myoni and its subprocesses, not this script
# Preloads: a stack trace if Myoni crashes; GTK hidden from Chromium;
# swap-ahead (Chromium's swap does not wait for the GPU; arm nsa leaves it out).
PRE="$D/libcrashtrace.so $D/libgtkhide.so"
SA="$D/libswapahead.so"
# the cover in the app switcher (needs swap-ahead's window; SFE_COVER=0 off)
[ -f "$D/libsfecover.so" ] && PRE="$PRE $D/libsfecover.so"
# the cameras for Chromium's capture process (SFE_CAM=off: none)
[ -f "$D/libsfecam.so" ] && PRE="$PRE $D/libsfecam.so"
# touch timing ([touch] lines; arm tt: lipstick's times; arm nt: left out)
TT=""
[ -f "$D/libtouchtime.so" ] && TT="$D/libtouchtime.so"
ARM="${1:-std}"
[ "$(id -u)" = 0 ] && { echo "Run as defaultuser, not root (exit devel-su first)."; exit 1; }
mkdir -p "$D/logs"
L="$D/logs/$ARM.log"

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/100000}"
export DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/100000/dbus/user_bus_socket}"
export WAYLAND_DISPLAY="${WAYLAND_DISPLAY:-../../display/wayland-0}"
export QT_QPA_PLATFORM=wayland
export NO_AT_BRIDGE=1
export MYONI_URL="${2:-}" MYONI_STATS=1 MYONI_ZOOM=2.5 MYONI_KBD=1
export EGLSHIM_FRAME_HZ=90 EGLSHIM_FRAME_LOCK=1
# Myoni for the runtime's parts (as myoni-app.sh: runtime/sfe-run.sh): the
# runtime's own app starts Myoni from app/ (SFE_APP_DIR); the preloaded
# libraries find the browser process by SFE_EXE; sfoshelper's names on the
# bus (runtime/native/sfoshelper/ident.h)
export SFE_APP_DIR="$D/app" SFE_EXE=electron SFE_APP_NAME=Myoni SFE_ORG=org.myoni SFE_OPEN_PATH=/browser SFE_DBUS_NAME=org.myoni.browser

# Scale 1 (lipstick sends no fractional scale; a forced device scale breaks
# the input region on Wayland), page zoom 2.5x instead: pages lay out 413 CSS
# px wide. GTK is a stand-in: Chromium's fallback toolkit instead.
FLAGS="--enable-logging=stderr --touch-events=enabled --disable-background-networking --ui-toolkit=fallback"
GFX="--ozone-platform=wayland --in-process-gpu --use-gl=angle --use-angle=gles"
PIN="" WL="" NICE="" CB="" RN=""
FEAT="" DFEAT=""   # Chromium features the arms turn on / off (one switch each)
_ifs=$IFS; IFS=+; set -f; set -- $ARM; set +f; IFS=$_ifs
for a in "$@"; do
  case "$a" in
    std)  ;;
    wl)   export WAYLAND_DEBUG=client; WL=1 ;;
    kp)   export MYONI_KBD_PREDICT=1 ;;
    nk)   export MYONI_KBD=0 ;;
    n60)  unset EGLSHIM_FRAME_HZ EGLSHIM_FRAME_LOCK ;;
    wsw)  GFX="--ozone-platform=wayland --disable-gpu" ;;
    fps)  FLAGS="$FLAGS --show-fps-counter" ;;
    ns)   FLAGS="$FLAGS --no-sandbox" ;;
    v)    export MYONI_VERBOSE=1 ;;
    q)    export MYONI_STATS=0 ;;
    ol)   export EGLSHIM_LOCK_ANY=1 ;;
    nf)   export EGLSHIM_FENCE=0 ;;
    cr)   FLAGS="$FLAGS --disable-gpu-rasterization" ;;
    m0)   FLAGS="$FLAGS --gpu-rasterization-msaa-sample-count=0" ;;
    ni)   NICE="nice -n 10" ;;
    cb)   CB=1 ;;
    rn)   RN=1 ;;
    tt)   export SFE_TOUCH_TIME=1 ;;
    nt)   TT="" ;;
    kal)  FEAT="$FEAT,ResamplingScrollEvents:predictor/kalman" ;;
    eq)   FEAT="$FEAT,WaitForLateScrollEvents:mode/UseScrollPredictorForEmptyQueue" ;;
    eqx)  FEAT="$FEAT,WaitForLateScrollEvents:mode/UseScrollPredictorForEmptyQueue,ResamplingScrollEventsExperimentalPrediction" ;;
    cs)   export MYONI_SCROLL=chromium ;;
    ed)   FEAT="$FEAT,WaitForLateScrollEvents:mode/UseScrollPredictorForDeadline" ;;
    eqr)  FEAT="$FEAT,WaitForLateScrollEvents:mode/UseScrollPredictorForEmptyQueue,ResampleScrollEventsForFling" ;;
    eqf)  FEAT="$FEAT,WaitForLateScrollEvents:mode/UseScrollPredictorForEmptyQueue,FilteringScrollPrediction,ScrollPredictorRefinedHasPrediction" ;;
    nrs)  DFEAT="$DFEAT,ResamplingScrollEvents" ;;
    sa)   ;;   # the default now
    nsa)  SA="" ;;
    big)  BIG=$(for c in /sys/devices/system/cpu/cpu[0-9]*; do
                  echo "$(cat "$c/cpu_capacity" 2>/dev/null || echo 0) ${c##*cpu}"
                done | sort -n | awk '{ cap[NR] = $1; id[NR] = $2 }
                  END { s = ""; for (i = 1; i <= NR; i++) if (cap[i] == cap[NR]) s = s (s ? "," : "") id[i]; print s }')
          command -v taskset >/dev/null || { echo "taskset not found (util-linux)"; exit 1; }
          PIN="taskset -c $BIG" ;;
    *)    echo "unknown arm: $a (std wl kp nk n60 wsw fps big ns v ol nf cr m0 ni nsa cb rn tt nt kal cs eq eqx ed eqr eqf nrs)"; exit 1 ;;
  esac
done
[ -n "$FEAT" ] && FLAGS="$FLAGS --enable-features=${FEAT#,}"
[ -n "$DFEAT" ] && FLAGS="$FLAGS --disable-features=${DFEAT#,}"

# Every 10 s: CPU ticks (100/s) and RSS of each process, by type.
# Once at 20 s: is each process sandboxed (own pid/user namespace, seccomp)?
# Media controls: the MPRIS players on the session bus (what the lock screen
# reads), and the state of Chromium's, logged when it changes.
mpris_get() {   # name property
  dbus-send --session --print-reply --dest="$1" /org/mpris/MediaPlayer2 org.freedesktop.DBus.Properties.Get \
    string:org.mpris.MediaPlayer2${3:+.$3} string:"$2" 2>/dev/null | sed -n 's/.*variant *//p' | head -1 | tr -d '"' | sed 's/^[a-z0-9]* //'
}
sample() {
  t=0; me=$(readlink /proc/self/ns/user); lastmp=""
  command -v dbus-send >/dev/null 2>&1 || echo "[mpris] dbus-send missing: players not checked"
  while sleep 10; do
    t=$((t + 10))
    if command -v dbus-send >/dev/null 2>&1; then
      mp=$(dbus-send --session --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ListNames 2>/dev/null |
        grep -o 'org\.mpris\.MediaPlayer2\.[^"]*' | tr '\n' ' ')
      st=""
      for n in $mp; do
        case $n in *chromium*|*myoni*)
          st="$st ${n#org.mpris.MediaPlayer2.}: id=$(mpris_get "$n" Identity) status=$(mpris_get "$n" PlaybackStatus Player) control=$(mpris_get "$n" CanControl Player) play=$(mpris_get "$n" CanPlay Player) pause=$(mpris_get "$n" CanPause Player)" ;;
        esac
      done
      line="players: ${mp:-none};${st:- no Myoni player}"
      [ "$line" != "$lastmp" ] && echo "[mpris] t=$t $line" && lastmp=$line
    fi
    for p in $(pgrep -f "$PAT"); do
      ty=$(tr '\000' ' ' < /proc/$p/cmdline 2>/dev/null | grep -o -- '--type=[a-z-]*' | head -1)
      ty=${ty#--type=}; ty=${ty:-browser}
      tk=$(awk '{ r = $0; sub(/^.*\) /, "", r); split(r, f, " "); print f[12] + f[13] }' /proc/$p/stat 2>/dev/null)
      rs=$(awk '/^VmRSS/ { print int($2 / 1024) }' /proc/$p/status 2>/dev/null)
      echo "[proc] t=$t pid=$p type=$ty ticks=${tk:-0} rssMB=${rs:-0}"
      if [ "$t" = 20 ]; then
        ns=$(awk '/^NSpid:/ { $1 = ""; sub(/^ /, ""); gsub(/[ \t]+/, "/"); print }' /proc/$p/status 2>/dev/null)
        sc=$(awk '/^Seccomp:/ { print $2 }' /proc/$p/status 2>/dev/null)
        un=same; [ "$(readlink /proc/$p/ns/user 2>/dev/null)" = "$me" ] || un=own
        echo "[sandbox] pid=$p type=$ty nspid=${ns:-?} userns=$un seccomp=${sc:-?}"
      fi
    done
  done
}

# Every 2 s, to set beside the frame windows: lipstick's main and render
# threads (schedstat: ns on a CPU, ns waiting for one) and whatever GPU load
# and clock files this phone lets a user read.
fast() {
  # pgrep -x found nothing in the M1.4 runs: look in /proc too
  lp=$(pgrep -x lipstick 2>/dev/null | head -1)
  [ -n "$lp" ] || lp=$(for c in /proc/[0-9]*/comm; do
    [ "$(cat "$c" 2>/dev/null)" = lipstick ] && { p=${c%/comm}; echo "${p#/proc/}"; break; }; done)
  [ -n "$lp" ] || lp=$(for c in /proc/[0-9]*/cmdline; do
    case "$(tr '\0' ' ' < "$c" 2>/dev/null | cut -d' ' -f1)" in
      */lipstick|lipstick) p=${c%/cmdline}; echo "${p#/proc/}"; break ;; esac; done)
  if [ -n "$lp" ]; then
    echo "[lip] lipstick pid $lp ($(cat "/proc/$lp/comm" 2>/dev/null)), schedstat $([ -r "/proc/$lp/schedstat" ] && echo readable || echo NOT readable)"
    # the lock screen's media controls see the players on lipstick's bus
    lb=$(tr '\0' '\n' < "/proc/$lp/environ" 2>/dev/null | sed -n 's/^DBUS_SESSION_BUS_ADDRESS=//p')
    echo "[mpris] session bus: lipstick ${lb:-(environ not readable)}, Myoni $DBUS_SESSION_BUS_ADDRESS"
  else
    echo "[lip] lipstick not found (pgrep -x, /proc/*/comm, /proc/*/cmdline)"
  fi
  gs=""
  for f in /sys/kernel/ged/hal/gpu_utilization /sys/kernel/ged/hal/current_freqency \
           /sys/class/misc/mali0/device/utilization /proc/gpufreqv2/gpufreq_status; do
    [ -r "$f" ] && head -c 1 "$f" >/dev/null 2>&1 && gs="$gs $f"
  done
  for d in /sys/class/devfreq/*; do
    case "$(readlink -f "$d" 2>/dev/null)$(cat "$d/name" 2>/dev/null)" in
      *mali*|*gpu*|*GPU*) for f in "$d/cur_freq" "$d/load"; do [ -r "$f" ] && gs="$gs $f"; done ;;
    esac
  done
  echo "[gpu] sources:${gs:- none readable}"
  rt="" DONE=" "
  if [ -n "$CB" ]; then
    BIGC=$(for c in /sys/devices/system/cpu/cpu[0-9]*; do
             echo "$(cat "$c/cpu_capacity" 2>/dev/null || echo 0) ${c##*cpu}"
           done | sort -n | awk '{ cap[NR] = $1; id[NR] = $2 }
             END { s = ""; for (i = 1; i <= NR; i++) if (cap[i] == cap[NR]) s = s (s ? "," : "") id[i]; print s }')
    command -v taskset >/dev/null || { echo "[arm] cb: taskset not found"; CB=""; }
    echo "[arm] cb: big cores $BIGC"
  fi
  [ -n "$RN" ] && echo "[arm] rn: page threads other than the compositor at nice 5"
  while sleep 2; do
    if [ -n "$lp" ]; then
      [ -n "$rt" ] && [ -r "/proc/$lp/task/$rt/schedstat" ] || \
        rt=$(for t in /proc/$lp/task/*; do [ "$(cat "$t/comm" 2>/dev/null)" = QSGRenderThread ] && { echo "${t##*/}"; break; }; done)
      m=$(awk '{ print $1 "," $2 }' "/proc/$lp/schedstat" 2>/dev/null)
      r=$( [ -n "$rt" ] && awk '{ print $1 "," $2 }' "/proc/$lp/task/$rt/schedstat" 2>/dev/null)
      echo "[lip] main=${m:-0,0} render=${r:-0,0} rtid=${rt:-?}"
    fi
    # Myoni's page processes: the main thread, the compositor thread (it
    # scrolls) and the tile workers, summed per renderer (cumulative ns on
    # a CPU, ns waiting for one). Shell builtins only, no process per thread.
    for p in $(pgrep -f "${PAT}.*--type=renderer" 2>/dev/null); do
      mr=0 mq=0 cr=0 cq=0 wr=0 wq=0
      for t in /proc/$p/task/*; do
        read -r c 2>/dev/null < "$t/comm" || continue
        read -r a b x 2>/dev/null < "$t/schedstat" || continue
        case "${t##*/}:$c" in
          "$p":*) mr=$((mr + a)); mq=$((mq + b)) ;;
          *:Compositor) cr=$((cr + a)); cq=$((cq + b)) ;;
          *:CompositorTile*) wr=$((wr + a)); wq=$((wq + b)) ;;
        esac
      done
      echo "[rthr] pid=$p main=$mr,$mq comp=$cr,$cq tiles=$wr,$wq"
      # arms cb / rn: each page thread once
      [ -n "$CB$RN" ] || continue
      for t in /proc/$p/task/*; do
        id=${t##*/}
        case "$DONE" in *" $id "*) continue ;; esac
        DONE="$DONE $id "
        read -r c 2>/dev/null < "$t/comm" || continue
        if [ "$c" = Compositor ]; then
          [ -n "$CB" ] && taskset -p -c "$BIGC" "$id" >/dev/null 2>&1 && echo "[arm] compositor thread $id on cores $BIGC"
        elif [ -n "$RN" ] && [ "$c" != Chrome_ChildIOT ]; then   # (it brings the touches)
          renice -n 5 -p "$id" >/dev/null 2>&1
        fi
      done
    done
    if [ -n "$gs" ]; then
      g=""
      for f in $gs; do
        v=$(head -c 200 "$f" 2>/dev/null | tr -s ' \t\n' ',' | sed 's/,$//')
        g="$g ${f#/sys/}=$v"
      done
      echo "[gpu]$g"
    fi
  done
}

report() {
  echo "== $NAME $ARM report"
  grep -E "^\[$NAME\].*(browser process|window created|bar ready|tab [0-9]+ (opened|closed)|session|load (end|error)|failed|window [0-9]|exit now|zoom lost|fullscreen|gpu|process gone|helper|permission|popup|download|refused|ad blocker|setting|Transfers|history trimmed)" "$L" | cut -c1-260 | head -60
  m=$(grep -c "^\[$NAME\].*media started playing" "$L")
  [ "$m" -gt 0 ] && echo "(media started playing $m times)"
  grep '^\[xfer\]' "$L" | sort | uniq -c | head -5
  if grep -q '^\[media\]\|^\[scroll\]' "$L"; then
    # [media]: one line per change (besides the clock and frame counts), and
    # every 15th while playing, to show the frames count going up or not.
    # @<s>: when, as t= in Myoni's lines (fullscreen, video turned).
    echo "-- video (every 2 s while playing; @ = time as t= above) and scroll restores after Back"
    grep '^\[media\]\|^\[scroll\]' "$L" | awk '
      { k = $0; gsub(/@[0-9.]+ /, "", k); gsub(/t=[0-9.]+ /, "", k); gsub(/frames=[0-9]+ dropped=[0-9]+/, "", k)
        if (k != last || ++n % 15 == 0) { print; n = 0 } last = k }' | cut -c1-400 | head -40
  fi
  if grep -q '^\[mpris\]' "$L"; then
    echo "-- media controls (MPRIS players on the session bus, as the lock screen sees them; 10 s samples)"
    grep '^\[mpris\]' "$L" | cut -c1-400 | head -12
    # lipstick's MPRIS library (Amber) logs players it could not read
    if command -v journalctl >/dev/null 2>&1; then
      j=$(journalctl -b --since "-$(( $(date +%s) - ${RUN0:-$(date +%s)} + 5 ))s" 2>/dev/null | grep -i -E 'mpris|amber' | grep -v myoni.sh | tail -8)
      echo "journal (mpris/amber lines this run): ${j:-none readable}"
    fi
  fi
  # M2: the cover (libsfecover.so, main/lipstick.js), links for other
  # apps, location, notifications, reader view, web apps
  if grep -q -E '^\[(cover|loc|notify)\]|\] t=[0-9.]+ (cover:|opened in another app|location|notification|reader view|web app|window lost focus|window has focus|pages hidden|pages shown|window shown|window in the background)' "$L"; then
    echo "-- Sailfish integration (cover, links, location, notifications, reader, web apps)"
    grep -E '^\[(cover|loc|notify)\]|\] t=[0-9.]+ (cover:|opened in another app|could not open|location|notification|reader|web app|window lost focus|window has focus|pages hidden|pages shown|window shown|window in the background)' "$L" \
      | sed 's/^\[myoni\] //' | cut -c1-200 | awk '{ k = $0; sub(/^t=[0-9.]+ /, "", k); if (k ~ /focus|pages (hidden|shown)|^window (shown|in the)/ || !(k in s)) { s[k] = 1; print } }' | head -40
  fi
  if grep -q 'theme:' "$L"; then
    echo "-- Sailfish theme as Myoni read it (dconf; sizes and colours of the bar)"
    grep 'theme:' "$L" | sed 's/^\[myoni\] t=[0-9.]* theme: //' | cut -c1-700 | head -8
  fi
  if grep -q 'kept from pages' "$L"; then
    echo "-- mouse events from the compositor (kept from pages; touch only)"
    grep 'kept from pages' "$L" | sed 's/.*kept from pages: //' | head -5
  fi
  if grep -q '^\[swipe\]' "$L"; then
    echo "-- swipe gestures (sideways moves only)"
    grep '^\[swipe\]' "$L" | cut -c1-260 | head -50
  fi
  if grep -q '^\[touch\]' "$L"; then
    echo "-- touch timing (libtouchtime.so; 2 s windows with touches: lipstick's own intervals,"
    echo "   when Chromium read them, how late against lipstick's clock)"
    grep '^\[touch\] [a-z]' "$L" | grep -v ' events=' | head -3 | cut -c1-200
    grep '^\[touch\] events=' "$L" | awk '
      { for (i = 2; i <= NF; i++) if (split($i, kv, "=") == 2) v[kv[1]] = kv[2]
        n++; hz += v["hz"]; bun += v["bunched"] + 0
        if ($0 ~ /arrival_dt_ms/) { split($0, a, "arrival_dt_ms "); split(a[2], b, " "); split(b[2], c, "="); asd += c[2] }
        split($0, a, "late_ms "); split(a[2], b, " "); split(b[1], c, "="); split(b[2], d, "="); split(b[3], e, "=")
        lm += c[2]; lsd += d[2]; if (e[2] + 0 > lmax) lmax = e[2] + 0
        split($0, a, "lipstick_dt_ms "); split(a[2], b, " "); split(b[2], d, "="); dsd += d[2] }
      END { if (n) printf "windows %d: lipstick %.0f Hz (interval sd %.2f ms); read by Chromium: interval sd %.2f ms, bunched %.0f%%; late mean %.2f ms, sd %.2f, max %.1f\n",
        n, hz / n, dsd / n, asd / n, bun / n, lm / n, lsd / n, lmax }'
    grep '^\[touch\] events=' "$L" | head -4 | cut -c1-330
  fi
  if grep -q '^\[drag\]' "$L"; then
    echo "-- finger drags that scrolled the page (steps per frame while the finger is down, device px;"
    echo "   even = smooth; stalls = frames that did not move, doubles = > 1.6x the median,"
    echo "   backwards = a lone step against its neighbours (an overshoot put right);"
    echo "   speed by the median step: slow < 10, mid < 30, fast)"
    grep '^\[drag\]' "$L" | awk '
      { delete v; for (i = 2; i <= NF; i++) if (split($i, kv, "=") == 2) v[kv[1]] = kv[2]
        n++; F += v["frames"]; S += v["stalls"]; D += v["doubles"]; B += v["backs"]; LF += v["late_frames"]; sd[n] = v["step_sd"] + 0; jt[n] = v["jitter"] + 0; fd[n] = v["first_dt"] + 0
        fm[n] = v["first_ms"] + 0; ft[n] = v["finger_then"] + 0; fs[n] = v["first_step"] + 0
        if (v["slop_ms"] != "" && v["slop_ms"] != "-" && v["start_ms"] != "-") { q++; sl[q] = v["slop_ms"] + 0; st[q] = v["start_ms"] + 0; fa[q] = v["finger_at_start"] + 0; wt[q] = v["first_ms"] - v["start_ms"] }
        if (v["blocking"] != "") { nb++; if (v["blocking"] == 1) BL++ }
        c = v["speed"]; if (c == "") c = "slow"; cn[c]++; cF[c] += v["frames"]; cS[c] += v["stalls"]; cD[c] += v["doubles"]; cB[c] += v["backs"]
        cj[c, cn[c]] = v["jitter"] + 0 }
      function med(a, n,   i, j, x) { for (i = 2; i <= n; i++) { x = a[i]; j = i - 1; while (j > 0 && a[j] > x) { a[j + 1] = a[j]; j-- } a[j + 1] = x } return a[int((n + 1) / 2)] }
      END { printf "drags %d, frames %d: JITTER median %d%% (each step against its neighbours; 0 = even); stalls %.1f%%, doubles %.1f%%, backwards %.1f%%, late frames %.1f%%; spread %d%%\n", n, F, med(jt, n), 100 * S / F, 100 * D / F, 100 * B / F, 100 * LF / F, med(sd, n)
        for (k = 1; k <= 3; k++) { c = k == 1 ? "slow" : k == 2 ? "mid" : "fast"; if (!cn[c]) continue
          delete a; for (i = 1; i <= cn[c]; i++) a[i] = cj[c, i]
          printf "  %-4s %2d drags, %4d frames: jitter median %d%%, stalls %.1f%%, doubles %.1f%%, backwards %.1f%%\n", c, cn[c], cF[c], med(a, cn[c]), 100 * cS[c] / cF[c], 100 * cD[c] / cF[c], 100 * cB[c] / cF[c] }
        printf "start: first move %d ms after touch-down (median), finger had gone %d px, first step %d px over a %d ms frame\n", med(fm, n), med(ft, n), med(fs, n), med(fd, n)
        if (q) printf "start, step by step (medians of %d drags): page heard of the finger past 15 px at %d ms; Chromium started the scroll at %d ms (finger %d px); page moved %d ms after that\n", q, med(sl, q), med(st, q), med(fa, q), med(wt, q)
        if (nb) printf "touches that waited for the page (a non-passive touch listener under the finger): %d of %d drags\n", BL, nb }'
    grep '^\[drag\]' "$L" | tail -6 | cut -c1-400
  fi
  if grep -q '^\[fling\]' "$L"; then
    echo "-- flings after the finger lifted (steps per frame until the page stands still, device px;"
    echo "   a fling slows down smoothly, so jitter = each step against its neighbours; 0 = even)"
    grep '^\[fling\]' "$L" | awk '
      { delete v; for (i = 2; i <= NF; i++) if (split($i, kv, "=") == 2) v[kv[1]] = kv[2]
        n++; F += v["frames"]; S += v["stalls"]; D += v["doubles"]; B += v["backs"]; LF += v["late_frames"]; C += v["caught"]
        jt[n] = v["jitter"] + 0; lp[n] = v["lift_pause"] + 0; if (v["lift_pause"] + 0 > 0) LPN++
        if (v["lift_jump"] != "-") { m++; lj[m] = v["lift_jump"] + 0 } }
      function med(a, n,   i, j, x) { for (i = 2; i <= n; i++) { x = a[i]; j = i - 1; while (j > 0 && a[j] > x) { a[j + 1] = a[j]; j-- } a[j + 1] = x } return a[int((n + 1) / 2)] }
      END { printf "flings %d (%d stopped by a touch), frames %d: JITTER median %d%%; stalls %.1f%%, doubles %.1f%%, backwards %.1f%%, late frames %.1f%%\n", n, C, F, med(jt, n), 100 * S / F, 100 * D / F, 100 * B / F, 100 * LF / F
        printf "hand-over at the lift: page stood still after %d of %d lifts (median %d frames); first fling step / finger'"'"'s last step median %s (1 = seamless)\n", LPN, n, med(lp, n), m ? sprintf("%.2f", med(lj, m)) : "-" }'
    grep '^\[fling\]' "$L" | tail -6 | cut -c1-280
  fi
  echo "-- page animation frames ([raf], 2 s windows; scrolling = scroll position changed)"
  grep '^\[raf\]' "$L" | awk '
    { for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
      w++; f = v["fps"] + 0; if (f > top) top = f
      if (w > 1 && v["scrollY"] != last) { n++; F += v["frames"]; L12 += v["late12"]; L17 += v["late17"]; L33 += v["late33"]; fps[n] = f }
      last = v["scrollY"] }
    END { if (!w) { print "none"; exit }
      printf "windows %d, highest fps %.0f (the frame clock)\n", w, top
      if (!n) { print "no scrolling seen"; exit }
      for (i = 2; i <= n; i++) { x = fps[i]; j = i - 1; while (j > 0 && fps[j] > x) { fps[j + 1] = fps[j]; j-- } fps[j + 1] = x }
      printf "scrolling: %d windows, fps median %.0f (lowest %.0f); gaps >12.5 ms %.1f%%, >17.5 ms %.1f%%, >33.5 ms %.1f%%\n",
        n, fps[int((n + 1) / 2)], fps[1], 100 * L12 / F, 100 * L17 / F, 100 * L33 / F }'
  if grep -q '^\[eglswap\]' "$L"; then
    echo "-- frames handed to lipstick (eglSwapBuffers, busiest surface, 2 s windows with >= 10 swaps)"
    grep '^\[eglswap\]' "$L" | awk '
      { for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
        k = v["surf"]; tot[k] += v["swaps"]; line[NR] = $0; sf[NR] = k }
      END { best = -1; for (k in tot) if (best < 0 || tot[k] > tot[best]) best = k
        for (r = 1; r <= NR; r++) { if (sf[r] != best) continue
          delete v; m = split(line[r], f, " "); for (i = 2; i <= m; i++) { split(f[i], kv, "="); v[kv[1]] = kv[2] }
          if (v["swaps"] + 0 < 10) continue
          n++; S += v["swaps"]; B += v["blocked"]; PE += v["phase_err"] * v["blocked"]; G12 += v["gap12"]; G17 += v["gap17"]; G33 += v["gap33"]; C += v["call_avg"] * v["swaps"]
          len = 1000 * v["swaps"] / v["fps"]; ACT += len - v["paused_ms"]; P += v["pauses"]; if ("pauses" in v) NP = 1
          LO += v["late_ours"]; LC += v["late_comp"]; LG += v["late_gpu"]; W += v["work_avg"] * v["swaps"]; if (v["work_max"] + 0 > WM) WM = v["work_max"] + 0
          T += v["timed"]; GW += v["gpu_avg"] * v["timed"]; CW += v["cb_avg"] * v["timed"]; if (v["gpu_max"] + 0 > GM) GM = v["gpu_max"] + 0
          TN += v["thr_n"]; TR += v["thr_run"] * v["thr_n"]; TQ += v["thr_rq"] * v["thr_n"]
          LN += v["late_n"]; LGP += v["late_gap"] * v["late_n"]; LR += v["late_run"] * v["late_n"]; LQ += v["late_rq"] * v["late_n"]
          if (v["call_max"] + 0 > CM) CM = v["call_max"] + 0; fps[n] = v["fps"] + 0 }
        if (!n) { print "none"; exit }
        for (i = 2; i <= n; i++) { x = fps[i]; j = i - 1; while (j > 0 && fps[j] > x) { fps[j + 1] = fps[j]; j-- } fps[j + 1] = x }
        printf "%d windows, swaps/s median %.0f (lowest %.0f, highest %.0f); gaps >12.5 ms %.1f%%, >17.5 ms %.1f%%, >33.5 ms %.1f%%; time in swap call avg %.2f ms, max %.1f ms\n",
          n, fps[int((n + 1) / 2)], fps[1], fps[n], 100 * G12 / S, 100 * G17 / S, 100 * G33 / S, C / S, CM
        if (NP && ACT > 0) printf "while drawing (%.1f s, %d pauses >100 ms left out): %.1f swaps/s; one refresh missed (17.5-33.5 ms) %.2f/s, two or more (33.5-100 ms) %.2f/s\n",
          ACT / 1000, P, 1000 * S / ACT, 1000 * (G17 - G33) / ACT, 1000 * G33 / ACT
        if (NP && ACT > 0 && (LO + LC + LG)) printf "late frames: Chromium late %.2f/s, our GPU work late %.2f/s, lipstick late %.2f/s; Chromium time between swaps avg %.1f ms, max %.1f ms\n",
          1000 * LO / ACT, 1000 * LG / ACT, 1000 * LC / ACT, W / S, WM
        if (T) printf "inside the swap: waiting for our GPU work avg %.2f ms (max %.1f), for lipstick'"'"'s frame callback avg %.2f ms (%.0f%% of swaps timed)\n",
          GW / T, GM, CW / T, 100 * T / S
        if (B) printf "phase lock: %.0f%% of swaps waited for a frame callback, avg phase error %.2f ms\n", 100 * B / S, PE / B
        if (TN) printf "Chromium'"'"'s GPU thread between swaps: on a CPU avg %.1f ms, waiting for a CPU avg %.2f ms\n", TR / TN, TQ / TN
        if (LN) printf "in the %d Chromium-late gaps (avg %.1f ms): on a CPU %.1f ms, waiting for a CPU %.1f ms, idle %.1f ms (waiting for the page or the frame clock)\n",
          LN, LGP / LN, LR / LN, LQ / LN, (LGP - LR - LQ) / LN }'
  fi
  if grep -q '^\[eglswap\]' "$L" && grep -q '^\[raf\]' "$L"; then
    # Each 2 s swap window goes with the page frame window after it: did
    # the page scroll (> 300 CSS px), move a little, or stay still (video,
    # animation)? Misses while still are not scrolling stutter.
    echo "-- frames handed to lipstick, by what the page did (2 s windows with >= 10 swaps)"
    grep '^\[eglswap\]\|^\[raf\]' "$L" | awk '
      /^\[eglswap\]/ { delete v; for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
        have = v["swaps"] + 0 >= 10 && v["fps"] + 0 > 0
        if (have) { ps = v["swaps"]; pg = v["gap17"]; p3 = v["gap33"]; po = v["late_ours"]; pc = v["late_comp"]; pt = 1000 * v["swaps"] / v["fps"] - v["paused_ms"] }
        next }
      /^\[raf\]/ { y = $NF; sub(/scrollY=/, "", y); d = y - last; if (d < 0) d = -d
        k = !seen ? "" : d > 300 ? "scrolling" : d > 0 ? "small moves" : "still"; seen = 1; last = y
        if (!have || k == "" || pt <= 0) next
        n[k]++; S[k] += ps; G[k] += pg; G3[k] += p3; O[k] += po; C[k] += pc; T[k] += pt; have = 0 }
      END { for (k in n) printf "%-11s %3d windows: %.1f swaps/s; missed one refresh %.2f/s, two or more %.2f/s; Chromium late %.2f/s, lipstick late %.2f/s\n",
              k, n[k], 1000 * S[k] / T[k], 1000 * (G[k] - G3[k]) / T[k], 1000 * G3[k] / T[k], 1000 * O[k] / T[k], 1000 * C[k] / T[k] }'
  fi
  grep '^\[arm\]' "$L" | head -4
  if grep -q '^\[rthr\]' "$L"; then
    # The busiest page process (most CPU over the run), per 2 s sample:
    # while Myoni was drawing (swapping >= 40/s) or idle.
    echo "-- page process threads (busiest renderer; ms per second: on a CPU / waiting for one)"
    grep '^\[eglswap\]\|^\[rthr\]' "$L" | awk '
      /^\[eglswap\]/ { delete v; for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
        drawing = (v["swaps"] + 0 >= 10 && v["fps"] + 0 >= 40); next }
      { delete w; for (i = 2; i <= NF; i++) { split($i, kv, "="); w[kv[1]] = kv[2] }
        p = w["pid"]; k = drawing ? "drawing" : "idle"
        for (j = 1; j <= 3; j++) { th = j == 1 ? "main" : j == 2 ? "comp" : "tiles"; split(w[th], a, ",")
          if ((p, th) in R && a[1] >= R[p, th]) { DR[p, k, th] += a[1] - R[p, th]; DQ[p, k, th] += a[2] - Q[p, th]; tot[p] += a[1] - R[p, th]; ok = 1 }
          R[p, th] = a[1]; Q[p, th] = a[2] }
        if ((p, "seen") in R) N[p, k]++; R[p, "seen"] = 1 }
      END { best = ""; for (p in tot) if (best == "" || tot[p] > tot[best]) best = p
        if (best == "") { print "too few samples"; exit }
        for (s = 1; s <= 2; s++) { k = s == 1 ? "drawing" : "idle"; n = N[best, k]; if (!n) continue
          printf "while %s (%d samples): main thread %.0f / %.1f, compositor (scrolling) %.0f / %.1f, tile workers %.0f / %.1f\n", k, n,
            DR[best, k, "main"] / n / 2e6, DQ[best, k, "main"] / n / 2e6, DR[best, k, "comp"] / n / 2e6, DQ[best, k, "comp"] / n / 2e6,
            DR[best, k, "tiles"] / n / 2e6, DQ[best, k, "tiles"] / n / 2e6 } }'
  fi
  if grep -q '^\[raf\].*loaf=' "$L"; then
    echo "-- long animation frames (page scripts holding a frame >= 50 ms)"
    grep '^\[raf\]' "$L" | awk '
      { y = $NF; sub(/scrollY=/, "", y); d = y - last; if (d < 0) d = -d
        k = !seen ? "" : d > 300 ? "scrolling" : "other"; seen = 1; last = y; if (k == "") next
        for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
        n[k]++; F[k] += v["loaf"]; M[k] += v["loaf_ms"] }
      END { for (k in n) printf "%s: %d windows, %.2f long frames/s, %.0f ms/s of them\n", k, n[k], F[k] / n[k] / 2, M[k] / n[k] / 2 }'
    grep '^\[loaf\]' "$L" | awk '{ for (i = 2; i <= NF; i++) { j = index($i, "="); if (j) T[substr($i, 1, j - 1)] += substr($i, j + 1) } }
      END { for (h in T) printf "%d %s\n", T[h], h }' | sort -rn | head -6 | awk 'NR == 1 { printf "scripts in them (ms in all):" } { printf " %s %s", $2, $1 } END { if (NR) print "" }'
  fi
  if grep -q '^\[swapahead\]' "$L"; then
    echo "-- swap-ahead (the GPU wait moved off Chromium's thread)"
    grep '^\[swapahead\] o[nf]' "$L" | head -1
    grep '^\[swapahead\] swaps=' "$L" | awk '
      { for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
        if (v["swaps"] + 0 < 10) next
        n++; S += v["swaps"]; H += v["held"]; G += v["gpu_avg"] * v["held"]; LG += v["lag_avg"] * v["held"]
        if (v["gpu_max"] + 0 > GM) GM = v["gpu_max"] + 0; if (v["lag_max"] + 0 > LM) LM = v["lag_max"] + 0
        D += v["drains"]; DM += v["drain_ms"]; X += v["direct"]; Y += v["syncs"] }
      END { if (!n || !S) { print "no swapping seen"; exit }
        printf "%d windows: %d swaps, %.0f%% handed to the helper; it waited for the GPU avg %.2f ms (max %.1f), sent the commit avg %.2f ms after hybris made it (max %.1f)\n",
          n, S, 100 * H / S, H ? G / H : 0, GM, H ? LG / H : 0, LM
        printf "swaps that waited for the helper: %d (%.1f ms in all); other surface requests inside swaps: %d; display syncs inside swaps: %d (%s)\n",
          D, DM, X, Y, (Y > S / 2 ? "swap interval 0: paced by roundtrips, not frame callbacks" : "swap interval 1: paced by frame callbacks") }'
    grep -c 'render fence not done' "$L" | awk '$1 > 0 { print "render fence not done after 2 s: " $1 " times" }'
  fi
  if grep -q '^\[lip\]\|^\[gpu\]' "$L"; then
    echo "-- lipstick and the GPU (2 s samples; drawing = Myoni swapping >= 40/s)"
    grep '^\[gpu\] sources' "$L" | head -1 | cut -c1-300
    grep '^\[lip\] l\|^\[lip\] not' "$L" | head -1
    grep '^\[eglswap\]\|^\[lip\]\|^\[gpu\]' "$L" | grep -v 'sources' | awk '
      /^\[eglswap\]/ { for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
        drawing = (v["swaps"] + 0 >= 10 && v["fps"] + 0 >= 40); next }
      /^\[lip\] (lipstick|not)/ { next }
      /^\[lip\]/ { for (i = 2; i <= NF; i++) { split($i, kv, "="); w[kv[1]] = kv[2] }
        split(w["main"], a, ","); split(w["render"], b, ",")
        if (seen && w["rtid"] == rt && a[1] >= m1 && b[1] >= r1) { k = drawing ? "drawing" : "idle"
          n[k]++; MR[k] += a[1] - m1; MW[k] += a[2] - m2; RR[k] += b[1] - r1; RW[k] += b[2] - r2 }
        seen = 1; rt = w["rtid"]; m1 = a[1]; m2 = a[2]; r1 = b[1]; r2 = b[2]; next }
      /^\[gpu\]/ { if (!g1) { g1 = $0; print "first GPU sample:" substr($0, 6, 300) }
        k = drawing ? "drawing" : "idle"
        for (i = 2; i <= NF; i++) { split($i, kv, "="); x = kv[2]; sub(/,.*/, "", x); if (x ~ /^[0-9.]+$/) { G[k, kv[1]] += x; GN[k, kv[1]]++; names[kv[1]] = 1 } } }
      END { for (k in n) if (n[k]) printf "lipstick while %s (%d samples): main thread on a CPU %.0f ms/s, waiting for one %.1f ms/s; render thread on a CPU %.0f ms/s, waiting %.1f ms/s\n",
              k, n[k], MR[k] / n[k] / 2e6, MW[k] / n[k] / 2e6, RR[k] / n[k] / 2e6, RW[k] / n[k] / 2e6
        for (k in n) { s = ""; for (nm in names) if (GN[k, nm]) s = s sprintf(" %s avg %.0f", nm, G[k, nm] / GN[k, nm]); if (s != "") print "GPU while " k ":" s } }' | cut -c1-400
  fi
  if grep -q '^\[gpuinfo\]' "$L"; then
    echo "-- chrome://gpu"
    # The page text arrives with "|" for line breaks and "*   " before each
    # feature; the info table runs its "key   :value" pairs together.
    G=$(grep '^\[gpuinfo\]' "$L" | sed 's/^\[gpuinfo\] //' | tr -d '\n')
    echo "$G" | tr '|' '\n' | sed 's/\*   /\n/g' | sed 's/^ *//; s/ *$//' \
      | grep -E '^(Canvas|Compositing|Multiple Raster Threads|OpenGL|Rasterization|Skia Graphite|Video Decode|Video Encode|Vulkan|WebGL|WebGPU):' | head -15
    K='GL_RENDERER|GL_VERSION|GL_VENDOR|GL_EXTENSIONS|Skia Backend|In-process GPU|Passthrough Command Decoder|Sandboxed|Display type|Disabled Extensions|Interfaces exposed by the Wayland compositor|Ozone platform|Direct rendering version'
    echo "$G" | sed -E "s/($K) *:/\n\1: /g" | grep -E '^(GL_RENDERER|GL_VERSION|Skia Backend|In-process GPU|Interfaces exposed by the Wayland compositor):' \
      | sed -E 's/(GL_RENDERER: ANGLE \([^)]*\)).*/\1/' | cut -c1-400
  fi
  if grep -q '^\[eglshim\]' "$L"; then
    echo "-- egl adapter (first lines)"
    grep '^\[eglshim\]' "$L" | cut -c1-400 | head -30
  fi
  if [ "$MYONI_KBD" != 0 ]; then
    # Typed text is never logged, only counts.
    echo "-- keyboard (Maliit bridge)"
    grep -E "^\[kbd\]|^\[$NAME\].* (keyboard (show|hide)|page viewport)" "$L" | sed "s/^\[$NAME\] t=/t=/" | cut -c1-200 | head -40
  fi
  echo "-- sandbox"
  grep '^\[sandbox\]' "$L" | head -12
  echo "-- cpu (cores used, by process type) and memory"
  grep '^\[proc\]' "$L" | awk '{ for (i = 2; i <= NF; i++) { split($i, kv, "="); v[kv[1]] = kv[2] }
      p = v["pid"]; if (!(p in t0)) { t0[p] = v["t"]; k0[p] = v["ticks"] } t1[p] = v["t"]; k1[p] = v["ticks"]; ty[p] = v["type"]; if (v["rssMB"] + 0 > mx[p]) mx[p] = v["rssMB"] + 0 }
    END { for (p in ty) { d = t1[p] - t0[p]; c[ty[p]] += d > 0 ? (k1[p] - k0[p]) / d / 100 : 0; r[ty[p]] += mx[p]; n[ty[p]]++ }
      for (x in c) printf "%s x%d: %.2f cores, max RSS %d MB\n", x, n[x], c[x], r[x] }'
  # Chromium's own lines look like "[pid:tid:MMDD/HHMMSS.us:ERROR:file.cc(n)] msg".
  echo "-- Chromium errors (most common)"
  grep -E '^\[[0-9]+:[0-9]+:[0-9/.]+:(ERROR|FATAL)|Check failed|Received signal|vkCreateInstance' "$L" \
    | sed 's/^\[[0-9]*:[0-9]*:[0-9/.]*:\([A-Z]*\):\([^]]*\)\] /\1 \2: /; s/[0-9]\{4,\}/N/g' | cut -c1-200 | sort | uniq -c | sort -rn | head -15
  if grep -q '^\[crash\]' "$L"; then
    echo "-- crash"
    grep '^\[crash\]' "$L" | head -40
  fi
  grep '^\[run\] browser exited' "$L"
  if ! grep -q "^\[$NAME\].* window created" "$L"; then
    echo "-- no browser came up; last log lines"
    grep -v '^\[proc\]\|^\[sandbox\]' "$L" | tail -n 25 | cut -c1-220
  fi
  echo "== end (full log: $L)"
}

pkill -f "$PAT" 2>/dev/null; sleep 1
: > "$L"
RUN0=$(date +%s)
echo "[run] arm=$ARM url=${MYONI_URL:-(session)} flags=$GFX $FLAGS" >> "$L"
[ -n "$PIN" ] && echo "[run] pinned: $PIN" >> "$L"
[ -n "$NICE" ] && echo "[run] priority: $NICE" >> "$L"
cd "$D" || exit 1
# The subshell records how Myoni ended (139 = crashed with SIGSEGV,
# 134 = abort; 137 after "exit now" = Myoni's own quick exit, see
# app/main/index.js).
# wl: libwayland logs every message; the ones sent each frame or for each
# touch are left out, the window's own (xdg_*, wl_output, configure) kept.
WLNOISE='wl_surface@[0-9]+\.(frame|attach|damage|damage_buffer|commit|set_buffer_scale)|wl_callback@[0-9]+\.done|wl_display@1\.delete_id|wl_buffer@[0-9]+\.release|wl_touch@|wl_pointer@|wp_presentation|zwp_linux_buffer|zwp_linux_dmabuf|wl_region@|wl_callback#|wl_buffer#|wl_shm_pool'
( LD_LIBRARY_PATH="$D" LD_PRELOAD="$PRE${SA:+ $SA}${TT:+ $TT}" setsid $NICE $PIN "$EXE" $GFX $FLAGS < /dev/null
  echo "[run] browser exited, status $?" ) 2>&1 |
  if [ -n "$WL" ]; then grep -E -v "$WLNOISE"; else cat; fi >> "$L" &
sample >> "$L" 2>/dev/null &
SPID=$!
fast >> "$L" 2>/dev/null &
FPID=$!
echo "== $NAME $ARM running; log $L"
echo "   Use it, then press Enter here to stop (or quit from Myoni's menu first)."
read -r _
pkill -f "$PAT" 2>/dev/null
# Let Myoni close cleanly (session saved, keyboard reset); force it after 8 s.
i=0
while pgrep -f "$PAT" >/dev/null 2>&1 && [ $i -lt 8 ]; do sleep 1; i=$((i + 1)); done
pkill -9 -f "$PAT" 2>/dev/null
sleep 1
pkill -f "$D/sfoshelpe[r]" 2>/dev/null; pkill -f "$D/chrome_crashpad_handle[r]" 2>/dev/null
kill "$SPID" "$FPID" 2>/dev/null
report
# The PC's test gate can read this copy ("fetch cf").
mkdir -p "$HOME/baltic-logs" && cp "$L" "$HOME/baltic-logs/bt-cf.log" 2>/dev/null
echo "Paste everything from '== $NAME $ARM report' here, plus what you saw."
