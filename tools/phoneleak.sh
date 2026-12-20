#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# phoneleak.sh -- Myoni's resource use over time, on the phone. Every few
# seconds, for every process of each running Myoni (the browser and its web
# apps, with their helpers): memory (PSS), file descriptors (and how many of
# them are shared memory or GPU buffers) and threads, into
# ~/myoni-leak-<time>.csv; a line a minute on the screen. Ctrl-C prints what
# grew, process by process. As defaultuser it can't read the GPU process
# (Chromium makes it undumpable: -1); as root (devel-su) it can. The CSV goes
# beside the script either way. Plain POSIX sh: Sailfish's sh and bash are
# BusyBox's. Development only (tools/leaktest.mjs is the PC's).
#
#   sh ~/phoneleak.sh [seconds between samples, default 10]
set -u
INT=${1:-10}
DIR=$(cd "$(dirname "$0")" && pwd)
OUT=$DIR/myoni-leak-$(date +%Y%m%d-%H%M).csv
LIST=$DIR/.myoni-leak-procs
echo "time,main,pid,type,pss_kb,fds,memfd,dmabuf,threads" > "$OUT"
LIMITS=""
ALSO=${MYONI_EXE:-/nonexistent}   # another binary to follow (the PC's test Electron)
T=0

# Every process as "pid ppid exe"; then awk keeps those under a Myoni main
# process (a myoni whose parent isn't one), as "pid main"
sample() {
  T=$(date +%s)
  for p in /proc/[0-9]*; do
    { read -r s < "$p/stat"; } 2>/dev/null || continue
    s=${s##*) }
    set -- $s
    e=$(readlink "$p/exe" 2>/dev/null) || e=-
    echo "${p#/proc/} $2 $e"
  done | awk -v also="$ALSO" '
    function myoni(x) { return x ~ /\/harbour-myoni\/myoni$/ || x ~ /\/myoni\/myoni$/ || x == also }
    { par[$1] = $2; exe[$1] = $3; ids[++n] = $1 }
    END {
      # up from each process to the first myoni whose parent is not one;
      # only keys that exist are read (BusyBox awk and changing arrays)
      for (j = 1; j <= n; j++) {
        p = ids[j]; m = ""; q = p
        for (i = 0; i < 64; i++) {
          pq = (q in par) ? par[q] : ""
          if (myoni(exe[q]) && !((pq in exe) && myoni(exe[pq]))) { m = q; break }
          if (pq == "" || pq == "0" || !(pq in par)) break
          q = pq
        }
        if (m != "") print p, m, exe[p]
      }
    }' > "$LIST"
  [ -s "$LIST" ] || return 1
  while read -r pid m e; do
    cmd=$(tr '\0' ' ' 2>/dev/null < /proc/$pid/cmdline)
    type=$(echo "$cmd" | grep -o -- '--type=[a-z-]*' | head -1)
    type=${type#--type=}
    sub=$(echo "$cmd" | grep -o -- '--utility-sub-type=[A-Za-z._]*' | head -1)
    [ -n "$sub" ] && type=$(echo "${sub#--utility-sub-type=}" | sed 's/\.mojom\.[A-Za-z]*$//; s/.*\.//')
    [ -z "$type" ] && type=$(basename "$e")
    [ "$pid" = "$m" ] && type=browser
    pss=$(awk '/^Pss:/{print $2}' /proc/$pid/smaps_rollup 2>/dev/null)
    threads=$(awk '/^Threads:/{print $2}' /proc/$pid/status 2>/dev/null)
    f=$(cd /proc/$pid/fd 2>/dev/null && for x in *; do readlink "$x" 2>/dev/null || echo "?"; done |
        awk '{n++} /memfd:/{m++} /dmabuf/{d++} END{print n+0" "m+0" "d+0}')
    [ -z "$f" ] && f="-1 -1 -1"
    set -- $f
    echo "$T,$m,$pid,$type,${pss:--1},$1,$2,$3,${threads:--1}" >> "$OUT"
    if [ "$type" = gpu-process ] && [ -z "$LIMITS" ]; then
      LIMITS=$(awk '/Max open files/{print $4" soft, "$5" hard"}' /proc/$pid/limits 2>/dev/null)
    fi
  done < "$LIST"
  return 0
}

# First and last sample of each process still running at the end, and the
# change; the ones that came and went (closed tabs' renderers) counted
report() {
  echo
  echo "Myoni over $(( ($(date +%s) - START) / 60 )) min, samples in $OUT"
  [ -n "$LIMITS" ] && echo "GPU process open files limit: $LIMITS"
  awk -F, 'NR>1{k=$2" "$4" "$3; if(!(k in f)){f[k]=$0; o[++n]=k} l[k]=$0; if($1>lt) lt=$1}
    END{gone=0; for(i=1;i<=n;i++){split(l[o[i]],b,","); if(b[1]!=lt) gone++}
      printf "%-9s %-16s %8s %16s %12s %12s %12s %10s\n","main","process","pid","PSS MB","fds","memfd","dmabuf","threads"
      for(i=1;i<=n;i++){k=o[i]; split(f[k],a,","); split(l[k],b,","); if(b[1]!=lt) continue
        printf "%-9s %-16s %8s %7.1f>%-7.1f %5d>%-5d %5d>%-5d %5d>%-5d %4d>%-4d\n", a[2], a[4], a[3], a[5]/1024, b[5]/1024, a[6], b[6], a[7], b[7], a[8], b[8], a[9], b[9]}
      printf "plus %d processes that came and went (closed tabs and the like)\n", gone}' "$OUT"
  rm -f "$LIST"
  exit 0
}
START=$(date +%s)
trap report INT TERM
echo "Recording Myoni every $INT s into $OUT. Browse as usual; Ctrl-C to stop."
[ "$(id -u)" = 0 ] || echo "(not root: the GPU process will show -1; devel-su first to see it)"
last=0
while :; do
  if sample; then
    if [ $((T - last)) -ge 60 ]; then
      last=$T
      awk -F, -v t="$T" -v hm="$(date +%H:%M)" '$1==t{p+=($5>0?$5:0); n++; if($4=="gpu-process"){g=$6; gm=$7; gd=$8} if($4=="browser"){b=$6}}
        END{printf "%s  %d processes, PSS %.0f MB, browser fds %d, GPU fds %d (memfd %d, dmabuf %d)\n", hm, n, p/1024, b, g, gm, gd}' "$OUT"
      awk '/MemAvailable/{printf "        phone MemAvailable %.0f MB\n", $2/1024}' /proc/meminfo
    fi
  else
    echo "$(date +%H:%M:%S) Myoni is not running"
  fi
  sleep "$INT"
done
