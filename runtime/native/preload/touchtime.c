// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* touchtime.c -- touch timing: what lipstick's touches look like when they
 * reach Chromium, and (SFE_TOUCH_TIME=1) Chromium given lipstick's own
 * times for them instead of the moment they arrived. Preloaded by
 * myoni.sh only (test runs); nothing on the phone changes.
 *
 * Chromium's Wayland backend drops the time each Wayland input event
 * carries: wl::EventMillisecondsToTimeTicks(time) is just
 * ui::EventTimeForNow() (Chromium 156, ui/ozone/platform/wayland/common/
 * wayland_util.cc, a TODO: Weston's times are libinput's, not TimeTicks).
 * So a touch is stamped when Chromium's Wayland thread reads it. The scroll
 * resampler (blink ScrollPredictor, linear resampling) places each frame's
 * scroll by those times; if lipstick hands touches over in bunches, or
 * Chromium's thread reads them late, the stamps say the finger moved
 * unevenly and the steps come out uneven ("ripple" on scrolling text).
 * Android passes the digitizer's times.
 *
 * In the app's browser process only (no --type= switch), this library:
 *   - checks the Electron build: the function must be exactly
 *     "bti c; b ui::EventTimeForNow" at its address in Electron 45.6.2
 *     arm64 (from Electron's breakpad symbols); anything else -> no change;
 *   - points that function at tt_time() below (a branch via a small
 *     trampoline page mapped within branch range below the binary);
 *   - tt_time() maps lipstick's 32-bit millisecond times onto Chromium's
 *     clock (CLOCK_MONOTONIC, microseconds): offset = the smallest
 *     (arrival - lipstick time) of the last 128 events and 4 s, i.e. the
 *     quickest delivery seen; a time is never later than its arrival and
 *     never more than 100 ms before it (then arrival is used);
 *   - every 2 s with touches: a [touch] line on stderr (the app's log):
 *     lipstick's intervals, the arrival intervals, how bunched arrivals
 *     are, and how late each touch arrived against lipstick's time.
 * SFE_TOUCH_TIME=1 returns lipstick's mapped times; otherwise the
 * arrival time as before (statistics only).
 */
#define _GNU_SOURCE
#include <link.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>

#ifndef MAP_FIXED_NOREPLACE
#define MAP_FIXED_NOREPLACE 0x100000
#endif

/* Electron 45.6.2 linux-arm64 (breakpad symbols):
 *   0x440d078 wl::EventMillisecondsToTimeTicks(unsigned int)  (8 bytes)
 *   0x8ac56b4 ui::EventTimeForNow()                            */
#define FN_OFF 0x440d078UL
#define NOW_OFF 0x8ac56b4UL
static const uint32_t FN_CODE[2] = { 0xd503245f /* bti c */, 0x151ae18e /* b EventTimeForNow */ };
static const uint32_t NOW_CODE = 0xd503233f; /* paciasp */

static int use_lipstick;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;

static int64_t now_us(void)
{
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (int64_t)ts.tv_sec * 1000000 + ts.tv_nsec / 1000;
}

/* the offset estimate: (arrival us - lipstick ms * 1000), smallest kept */
#define NOFF 128
static int64_t off_v[NOFF], off_at[NOFF];
static int off_n, off_i;
static int64_t full_ms = INT64_MIN; /* lipstick's time, unwrapped */

/* statistics, one 2 s window */
static int64_t w_start, w_last_arr, w_last_ms = INT64_MIN;
static long w_n, w_dt_n, w_bunch, w_late_n;
static double w_dt, w_dt2, w_adt, w_adt2, w_late, w_late2;
static int64_t w_late_max;
static int w_dt_min = 1 << 30, w_dt_max;
static int w_hist[21];
static int said_clock;

static void flush_stats(int64_t now)
{
  if (w_n >= 10 && w_dt_n >= 5) {
    double m = w_dt / w_dt_n, sd = w_dt2 / w_dt_n - m * m;
    double am = w_adt / w_dt_n, asd = w_adt2 / w_dt_n - am * am;
    double lm = w_late_n ? w_late / w_late_n : 0, lsd = w_late_n ? w_late2 / w_late_n - lm * lm : 0;
    char h[200] = "";
    size_t o = 0;
    for (int i = 0; i <= 20; i++)
      if (w_hist[i] && o < sizeof h - 16)
        o += snprintf(h + o, sizeof h - o, "%s%d%s:%d", o ? " " : "", i, i == 20 ? "+" : "", w_hist[i]);
    fprintf(stderr, "[touch] events=%ld moves=%ld lipstick_dt_ms mean=%.2f sd=%.2f min=%d max=%d hz=%.0f"
            " | arrival_dt_ms mean=%.2f sd=%.2f bunched=%.0f%% | late_ms mean=%.2f sd=%.2f max=%.1f"
            " | times=%s | dt_hist %s\n",
            w_n, w_dt_n, m, sd > 0 ? __builtin_sqrt(sd) : 0, w_dt_min, w_dt_max, m > 0 ? 1000 / m : 0,
            am, asd > 0 ? __builtin_sqrt(asd) : 0, 100.0 * w_bunch / w_dt_n,
            lm, lsd > 0 ? __builtin_sqrt(lsd) : 0, w_late_max / 1000.0,
            use_lipstick ? "lipstick" : "arrival", h);
  }
  w_start = now;
  w_n = w_dt_n = w_bunch = w_late_n = 0;
  w_dt = w_dt2 = w_adt = w_adt2 = w_late = w_late2 = 0;
  w_late_max = 0;
  w_dt_min = 1 << 30;
  w_dt_max = 0;
  memset(w_hist, 0, sizeof w_hist);
}

/* replaces wl::EventMillisecondsToTimeTicks: returns base::TimeTicks (us) */
__attribute__((used)) static int64_t tt_time(uint32_t ms)
{
  int64_t now = now_us(), ret = now;
  pthread_mutex_lock(&mu);
  if (full_ms == INT64_MIN)
    full_ms = ms;
  else
    full_ms += (int32_t)(ms - (uint32_t)full_ms);
  if (!said_clock) {
    said_clock = 1;
    fprintf(stderr, "[touch] lipstick's first time %u ms; CLOCK_MONOTONIC now %lld ms (difference %lld ms); "
            "using %s times\n", ms, (long long)(now / 1000), (long long)(now / 1000 - ms),
            use_lipstick ? "lipstick's" : "arrival");
  }
  off_v[off_i] = now - full_ms * 1000;
  off_at[off_i] = now;
  off_i = (off_i + 1) % NOFF;
  if (off_n < NOFF)
    off_n++;
  int64_t best = INT64_MAX;
  for (int i = 0; i < off_n; i++)
    if (now - off_at[i] <= 4000000 && off_v[i] < best)
      best = off_v[i];
  /* lipstick's time is whole ms: the middle of that ms */
  int64_t mapped = full_ms * 1000 + best + 500;
  if (mapped > now)
    mapped = now;
  int64_t late = now - mapped;
  if (late > 100000)
    mapped = now;
  if (use_lipstick)
    ret = mapped;

  if (!w_start)
    w_start = now;
  if (now - w_start >= 2000000)
    flush_stats(now);
  w_n++;
  if (w_last_ms != INT64_MIN) {
    int64_t dt = full_ms - w_last_ms, adt = now - w_last_arr;
    if (dt >= 0 && dt < 100) {
      w_dt_n++;
      w_dt += dt;
      w_dt2 += (double)dt * dt;
      w_adt += adt / 1000.0;
      w_adt2 += (adt / 1000.0) * (adt / 1000.0);
      if (adt < 1500)
        w_bunch++;
      if (dt < w_dt_min)
        w_dt_min = dt;
      if (dt > w_dt_max)
        w_dt_max = dt;
      w_hist[dt > 20 ? 20 : dt]++;
    }
  }
  if (late <= 100000) {
    w_late_n++;
    w_late += late / 1000.0;
    w_late2 += (late / 1000.0) * (late / 1000.0);
    if (late > w_late_max)
      w_late_max = late;
  }
  w_last_ms = full_ms;
  w_last_arr = now;
  pthread_mutex_unlock(&mu);
  return ret;
}

/* the main program's load address, if both functions' addresses lie in
 * its executable code (any other program: 0) */
static int find_main(struct dl_phdr_info* info, size_t size, void* data)
{
  (void)size;
  if (info->dlpi_name && info->dlpi_name[0])
    return 0;
  int fn_ok = 0, now_ok = 0;
  for (int i = 0; i < info->dlpi_phnum; i++) {
    const ElfW(Phdr)* ph = &info->dlpi_phdr[i];
    if (ph->p_type != PT_LOAD || !(ph->p_flags & PF_X))
      continue;
    if (FN_OFF >= ph->p_vaddr && FN_OFF + 8 <= ph->p_vaddr + ph->p_memsz)
      fn_ok = 1;
    if (NOW_OFF >= ph->p_vaddr && NOW_OFF + 4 <= ph->p_vaddr + ph->p_memsz)
      now_ok = 1;
  }
  if (fn_ok && now_ok)
    *(uintptr_t*)data = info->dlpi_addr;
  return 1;
}

static int is_app_exe(void)
{
  char exe[512];
  ssize_t n = readlink("/proc/self/exe", exe, sizeof exe - 1);
  if (n <= 0)
    return 0;
  exe[n] = 0;
  const char* b = strrchr(exe, '/');
  b = b ? b + 1 : exe;
  /* the app's Electron binary ($SFE_EXE from the runtime's start script),
   * or electron on a PC */
  const char* want = getenv("SFE_EXE");
  return !strcmp(b, want && *want ? want : "electron") || !strcmp(b, "electron");
}

static int is_browser(void)
{
  char buf[4096];
  FILE* f = fopen("/proc/self/cmdline", "r");
  if (!f)
    return 0;
  size_t n = fread(buf, 1, sizeof buf - 1, f);
  fclose(f);
  buf[n] = 0;
  for (size_t i = 0; i < n; i += strlen(buf + i) + 1)
    if (!strncmp(buf + i, "--type=", 7))
      return 0;
  return 1;
}

__attribute__((constructor)) static void touchtime_init(void)
{
  if (!is_app_exe() || !is_browser())
    return;
  const char* e = getenv("SFE_TOUCH_TIME");
  if (e && !strcmp(e, "off"))
    return;
  use_lipstick = e && !strcmp(e, "1");

  uintptr_t base = 0;
  dl_iterate_phdr(find_main, &base);
  if (!base) {
    fprintf(stderr, "[touch] not Electron 45.6.2 arm64 as expected (no code there): touch times left alone\n");
    return;
  }
  uint32_t* fn = (uint32_t*)(base + FN_OFF);
  uint32_t* nowfn = (uint32_t*)(base + NOW_OFF);
  if (fn[0] != FN_CODE[0] || fn[1] != FN_CODE[1] || nowfn[0] != NOW_CODE) {
    fprintf(stderr, "[touch] not Electron 45.6.2 arm64 as expected (%08x %08x %08x): touch times left alone\n",
            fn[0], fn[1], nowfn[0]);
    return;
  }

  /* trampoline: ldr x16, #8; br x16; .quad tt_time -- mapped below the
   * binary, within a b instruction's +-128 MB of the function */
  long pg = sysconf(_SC_PAGESIZE);
  uintptr_t site = (uintptr_t)&fn[1];
  uint32_t* tr = NULL;
  for (uintptr_t back = 0x100000; back < 0x7000000; back += 0x100000) {
    uintptr_t hint = (base - back) & ~(uintptr_t)(pg - 1);
    if (site - hint >= 0x7f00000)
      break;
    void* p = mmap((void*)hint, pg, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS | MAP_FIXED_NOREPLACE, -1, 0);
    if (p == (void*)hint) {
      tr = p;
      break;
    }
    if (p != MAP_FAILED)
      munmap(p, pg);
  }
  if (!tr) {
    fprintf(stderr, "[touch] no room for the trampoline near the binary: touch times left alone\n");
    return;
  }
  tr[0] = 0x58000050; /* ldr x16, #8 */
  tr[1] = 0xd61f0200; /* br x16 */
  uint64_t target = (uint64_t)(uintptr_t)&tt_time;
  memcpy(&tr[2], &target, 8);
  __builtin___clear_cache((char*)tr, (char*)(tr + 4));
  if (mprotect(tr, pg, PROT_READ | PROT_EXEC)) {
    munmap(tr, pg);
    fprintf(stderr, "[touch] trampoline not executable: touch times left alone\n");
    return;
  }
  int64_t rel = ((int64_t)(uintptr_t)tr - (int64_t)site) / 4;
  if (rel < -(1 << 25) || rel >= (1 << 25)) {
    munmap(tr, pg);
    fprintf(stderr, "[touch] trampoline out of branch range: touch times left alone\n");
    return;
  }
  uint32_t b = 0x14000000 | ((uint32_t)rel & 0x3ffffff);
  /* only this thread runs yet (a preload constructor, before main) */
  uintptr_t page = site & ~(uintptr_t)(pg - 1);
  if (mprotect((void*)page, pg, PROT_READ | PROT_WRITE)) {
    munmap(tr, pg);
    fprintf(stderr, "[touch] code page not writable: touch times left alone\n");
    return;
  }
  __atomic_store_n(&fn[1], b, __ATOMIC_SEQ_CST);
  mprotect((void*)page, pg, PROT_READ | PROT_EXEC);
  __builtin___clear_cache((char*)&fn[1], (char*)&fn[2]);
  fprintf(stderr, "[touch] touch timing hooked (times: %s)\n", use_lipstick ? "lipstick's" : "arrival, statistics only");
}
