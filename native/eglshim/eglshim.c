// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* eglshim.c -- libEGL.so.1 adapter between ANGLE and libhybris on Sailfish.
 *
 * ANGLE's EGL backend (Chromium 158, ANGLE 53259702) opens the system display
 * only through eglGetPlatformDisplayEXT for Wayland, GBM and surfaceless
 * platform types, and only when the client extensions list
 * EGL_EXT_platform_base plus the matching platform extension. Chromium's
 * Wayland backend (WAYLAND_GBM builds) always names EGL_PLATFORM_GBM_KHR, even
 * with the in-process GPU where the native display is the wl_display. libhybris
 * advertises "EGL_EXT_client_extensions EGL_EXT_platform_wayland
 * EGL_KHR_platform_wayland" and exports only the EGL 1.5 name, so ANGLE gives
 * up with "Failed to get system egl display" although plain eglGetDisplay()
 * on the same wl_display works (Qt uses it).
 *
 * This library sits in the probe directory as libEGL.so.1, so the probe and
 * ANGLE's dlopen("libEGL.so.1") both get it. It loads the real hybris library
 * by path and forwards every standard EGL entry point to it with a tail jump
 * (arguments untouched). Overrides:
 *   eglQueryString(EGL_NO_DISPLAY, EGL_EXTENSIONS)  adds EGL_EXT_platform_base,
 *       EGL_KHR_platform_gbm and EGL_MESA_platform_surfaceless
 *   eglGetPlatformDisplay[EXT]  Wayland or GBM with a native display ->
 *       eglGetDisplay(native display; this phone has no GBM device, so it is
 *       the wl_display), otherwise eglGetDisplay(EGL_DEFAULT_DISPLAY)
 *   eglGetProcAddress  returns the overrides above
 *   eglGetDisplay, eglInitialize, eglCreateContext, eglCreateWindowSurface
 *       forwarded with a log line; eglGetProcAddress logs names it can't find
 *   eglSwapBuffers, eglSwapBuffersWithDamage{KHR,EXT}  forwarded; every 2 s
 *       of swapping logs "[eglswap]" per surface: swaps per second, time
 *       spent inside the swap call, gaps between swaps, and for each gap of
 *       17.5-100 ms whose fault it was. Inside the swap hybris first waits
 *       for the GPU to finish the frame (queueBuffer: sync_wait on the
 *       render fence), then for lipstick's frame callback of the previous
 *       commit (finishSwap). A native fence made just before the swap tells
 *       the two apart (its signal time, from the sync_file): "late_comp"
 *       when the swap waited for the frame callback (lipstick was late),
 *       "late_gpu" when it waited only for our GPU work, "late_ours" when it
 *       did not wait (Chromium came late); gpu_avg/gpu_max and cb_avg are
 *       those two waits. work_avg/work_max is the time between the end of
 *       one swap and the start of the next (Chromium producing a frame).
 *       Without the fence extension every wait counts as late_comp (as
 *       before). With libswapahead.so preloaded (myoni.sh default since
 *       M1.5; arm nsa leaves it out) the GPU wait moves to that library's
 *       helper thread: the shim calls its myoni_swap_begin/end around each
 *       real swap and makes no fences (the swap only waits for the frame
 *       callback; GPU times are in the "[swapahead]" lines). thr_run/thr_rq:
 *       per gap between swaps, ms the swapping thread (Chromium's GPU
 *       thread) was on a CPU / runnable but waiting for one; late_gap,
 *       late_run, late_rq the same for the late_ours gaps only (the rest
 *       of a gap it had nothing to do: waiting for the page or the clock)
 *
 * Frame clock (EGLSHIM_FRAME_HZ=<rate>, off by default). Lipstick has no
 * wp_presentation and ANGLE's EGL backend passes no sync control through, so
 * Chromium's GL surface has no vsync source and viz falls back to its default
 * 60 Hz begin-frame timer on the 90 Hz panel. Chromium does enable
 * EGL_ANDROID_get_frame_timestamps when the driver supports
 * EGL_COMPOSITE_INTERVAL_ANDROID, and then uses that interval for its
 * presentation feedback, which resets viz's frame interval. With the variable
 * set, the shim answers those queries itself (the real driver is not asked):
 * composite interval 1/rate, frame ids counted per surface, rendering-complete,
 * first-composition-start and display-present timestamps "supported" but
 * always EGL_TIMESTAMP_INVALID_ANDROID, so Chromium stamps presentation with
 * the current time and keeps a free-running clock at the given rate.
 * eglSurfaceAttrib(EGL_TIMESTAMPS_ANDROID) is accepted without forwarding.
 *
 * Phase lock (EGLSHIM_FRAME_LOCK=1, needs the frame clock). hybris waits in
 * each swap for the frame callback of the previous commit (as Mesa does), so
 * a swap that blocked on it returns just after lipstick composited. Those
 * return times feed a slow phase-locked grid per surface (interval 1/rate).
 * Swaps that only waited for our own GPU work are left out: their return
 * times follow the GPU, not lipstick (EGLSHIM_LOCK_ANY=1: every swap that
 * waited counts, the old way). A frame's
 * display-present and first-composition-start times are then the first grid
 * point after its swap (EGL_TIMESTAMP_PENDING_ANDROID until that point has
 * passed), which Chromium reports with the vsync flag, so viz's frame clock
 * follows lipstick's cadence instead of free-running.
 *
 * No hybris library imports libEGL symbols by name (checked on the phone's
 * copies), so hybris-internal exports (ws_*, hybris_egl_*) are not re-exported.
 * Log lines start with "[eglshim]". EGLSHIM_REAL overrides the real path.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <math.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include <EGL/egl.h>
#include <EGL/eglext.h>

#ifndef EGL_PLATFORM_GBM_KHR
#define EGL_PLATFORM_GBM_KHR 0x31D7
#endif
#ifndef EGL_PLATFORM_SURFACELESS_MESA
#define EGL_PLATFORM_SURFACELESS_MESA 0x31DD
#endif

/* Standard EGL entry points libhybris exports, minus the overrides below. */
#define FORWARDS(X)                                                           \
  X(eglBindAPI) X(eglBindTexImage) X(eglChooseConfig) X(eglCopyBuffers)       \
  X(eglCreatePbufferFromClientBuffer)                                         \
  X(eglCreatePbufferSurface) X(eglCreatePixmapSurface)                        \
  X(eglCreatePlatformWindowSurface)                                           \
  X(eglDestroyContext) X(eglDestroySurface) X(eglGetConfigAttrib)             \
  X(eglGetConfigs) X(eglGetCurrentContext) X(eglGetCurrentDisplay)            \
  X(eglGetCurrentSurface) X(eglGetError) X(eglMakeCurrent) X(eglQueryAPI)     \
  X(eglQueryContext) X(eglQuerySurface) X(eglReleaseTexImage)                 \
  X(eglReleaseThread)                                                         \
  X(eglSwapInterval) X(eglTerminate) X(eglWaitClient) X(eglWaitGL)            \
  X(eglWaitNative)

static void* real;
static int logged;

#define LOG(...)                                   \
  do {                                             \
    if (logged < 80) {                             \
      logged++;                                    \
      fprintf(stderr, "[eglshim] " __VA_ARGS__);   \
      fputc('\n', stderr);                         \
    }                                              \
  } while (0)

/* A forwarder whose target is missing returns 0 (EGL_FALSE / NULL). */
static long missing(void) {
  LOG("call to an entry point the real libEGL lacks");
  return 0;
}

#define DECL(n) __attribute__((visibility("hidden"))) void* fwd_##n = (void*)missing;
FORWARDS(DECL)

/* Tail jump through fwd_<name>: x0-x7/v0-v7 and the stack are untouched. */
#define TRAMP(n)                                   \
  __asm__(".text\n"                                \
          ".globl " #n "\n"                        \
          ".type " #n ", %function\n"              \
          ".p2align 2\n" #n ":\n"                  \
          "  adrp x16, fwd_" #n "\n"               \
          "  ldr x16, [x16, :lo12:fwd_" #n "]\n"   \
          "  br x16\n"                             \
          ".size " #n ", .-" #n "\n");
FORWARDS(TRAMP)

typedef const char* (*QueryStringFn)(EGLDisplay, EGLint);
typedef EGLDisplay (*GetDisplayFn)(EGLNativeDisplayType);
typedef EGLBoolean (*InitializeFn)(EGLDisplay, EGLint*, EGLint*);
typedef __eglMustCastToProperFunctionPointerType (*GetProcFn)(const char*);
typedef EGLContext (*CreateContextFn)(EGLDisplay, EGLConfig, EGLContext,
                                      const EGLint*);
typedef EGLSurface (*CreateWindowSurfaceFn)(EGLDisplay, EGLConfig,
                                            EGLNativeWindowType, const EGLint*);
typedef EGLBoolean (*SwapFn)(EGLDisplay, EGLSurface);
typedef EGLBoolean (*SwapDamageFn)(EGLDisplay, EGLSurface, const EGLint*,
                                   EGLint);
typedef EGLBoolean (*SurfaceAttribFn)(EGLDisplay, EGLSurface, EGLint, EGLint);
static SwapFn real_SwapBuffers;
static SwapDamageFn real_SwapDamageKHR, real_SwapDamageEXT;
static SurfaceAttribFn real_SurfaceAttrib;
static int64_t frame_interval_ns; /* EGLSHIM_FRAME_HZ; 0 = off */
static int frame_lock;            /* EGLSHIM_FRAME_LOCK */
static CreateContextFn real_CreateContext;
static CreateWindowSurfaceFn real_CreateWindowSurface;
static QueryStringFn real_QueryString;
static GetDisplayFn real_GetDisplay;
static InitializeFn real_Initialize;
static GetProcFn real_GetProcAddress;

/* ------------------------------------------------- GPU completion fences */

typedef EGLSyncKHR (*CreateSyncFn)(EGLDisplay, EGLenum, const EGLint*);
typedef EGLBoolean (*DestroySyncFn)(EGLDisplay, EGLSyncKHR);
typedef EGLint (*DupFenceFn)(EGLDisplay, EGLSyncKHR);
static CreateSyncFn real_CreateSync;
static DestroySyncFn real_DestroySync;
static DupFenceFn real_DupFence;
static int fence_state;   /* 0 unknown, 1 usable, -1 not (EGLSHIM_FENCE=0) */
static int lock_any;      /* EGLSHIM_LOCK_ANY */

#ifndef EGL_SYNC_NATIVE_FENCE_ANDROID
#define EGL_SYNC_NATIVE_FENCE_ANDROID 0x3144
#endif

/* linux/sync_file.h (UAPI; the SDK headers lack it) */
struct shim_sync_fence_info {
  char obj_name[32];
  char driver_name[32];
  int32_t status;
  uint32_t flags;
  uint64_t timestamp_ns;
};
struct shim_sync_file_info {
  char name[32];
  int32_t status;
  uint32_t flags;
  uint32_t num_fences;
  uint32_t pad;
  uint64_t sync_fence_info;
};
#define SHIM_SYNC_IOC_FILE_INFO _IOWR('>', 4, struct shim_sync_file_info)

static double now_ms(void);

/* Swap-ahead (native/preload/swapahead.c), when preloaded: told when a
 * real swap starts and ends, on the swapping thread. */
static void (*swap_begin_hook)(void);
static void (*swap_end_hook)(void);

/* A native fence after the frame's last GPU command (before the swap). */
static EGLSyncKHR fence_begin(EGLDisplay dpy) {
  if (swap_begin_hook)
    return EGL_NO_SYNC_KHR; /* swap-ahead: the swap no longer waits for the GPU */
  if (fence_state == 0) {
    const char* x = real_QueryString ? real_QueryString(dpy, EGL_EXTENSIONS) : NULL;
    const char* off = getenv("EGLSHIM_FENCE");
    fence_state = real_CreateSync && real_DestroySync && real_DupFence && x &&
                  strstr(x, "EGL_ANDROID_native_fence_sync") && !(off && *off == '0')
                      ? 1 : -1;
    LOG("frame timing: %s", fence_state > 0 ? "GPU completion from native fences"
                                            : "no native fences (GPU and lipstick waits not told apart)");
  }
  if (fence_state < 0)
    return EGL_NO_SYNC_KHR;
  return real_CreateSync(dpy, EGL_SYNC_NATIVE_FENCE_ANDROID, NULL);
}

/* When the GPU finished (ms, CLOCK_MONOTONIC as the dma_fence timestamp);
 * 0 if unknown, -1 if not finished yet. The swap has flushed the fence. */
static double fence_end(EGLDisplay dpy, EGLSyncKHR sync) {
  if (sync == EGL_NO_SYNC_KHR)
    return 0;
  int fd = real_DupFence(dpy, sync);
  real_DestroySync(dpy, sync);
  if (fd < 0)
    return 0;
  struct shim_sync_fence_info fi[4];
  struct shim_sync_file_info info;
  memset(&info, 0, sizeof info);
  double t = 0;
  if (ioctl(fd, SHIM_SYNC_IOC_FILE_INFO, &info) == 0 && info.num_fences > 0 &&
      info.num_fences <= 4) {
    uint32_t n = info.num_fences;
    memset(&info, 0, sizeof info);
    memset(fi, 0, sizeof fi);
    info.num_fences = n;
    info.sync_fence_info = (uint64_t)(uintptr_t)fi;
    if (ioctl(fd, SHIM_SYNC_IOC_FILE_INFO, &info) == 0) {
      for (uint32_t i = 0; i < n; i++) {
        if (fi[i].status != 1 || !fi[i].timestamp_ns) {
          t = fi[i].status == 0 ? -1 : 0;
          break;
        }
        double ms = fi[i].timestamp_ns / 1e6;
        if (ms > t)
          t = ms;
      }
    }
  }
  close(fd);
  return t;
}

#define REAL_SWAP(call)                           \
  do {                                            \
    if (swap_begin_hook)                          \
      swap_begin_hook();                          \
    ok = (call);                                  \
    if (swap_end_hook)                            \
      swap_end_hook();                            \
  } while (0)

__attribute__((constructor)) static void shim_init(void) {
  const char* path = getenv("EGLSHIM_REAL");
  if (!path || !*path)
    path = "/usr/lib64/libEGL.so.1";
  real = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  if (!real) {
    LOG("cannot load %s: %s", path, dlerror());
    return;
  }
#define LOAD(n)                         \
  {                                     \
    void* p = dlsym(real, #n);          \
    if (p)                              \
      fwd_##n = p;                      \
  }
  FORWARDS(LOAD)
  real_QueryString = (QueryStringFn)dlsym(real, "eglQueryString");
  real_GetDisplay = (GetDisplayFn)dlsym(real, "eglGetDisplay");
  real_Initialize = (InitializeFn)dlsym(real, "eglInitialize");
  real_GetProcAddress = (GetProcFn)dlsym(real, "eglGetProcAddress");
  real_CreateContext = (CreateContextFn)dlsym(real, "eglCreateContext");
  real_CreateWindowSurface =
      (CreateWindowSurfaceFn)dlsym(real, "eglCreateWindowSurface");
  real_SwapBuffers = (SwapFn)dlsym(real, "eglSwapBuffers");
  real_SurfaceAttrib = (SurfaceAttribFn)dlsym(real, "eglSurfaceAttrib");
  if (real_GetProcAddress) {
    real_SwapDamageKHR =
        (SwapDamageFn)real_GetProcAddress("eglSwapBuffersWithDamageKHR");
    real_SwapDamageEXT =
        (SwapDamageFn)real_GetProcAddress("eglSwapBuffersWithDamageEXT");
    real_CreateSync = (CreateSyncFn)real_GetProcAddress("eglCreateSyncKHR");
    real_DestroySync = (DestroySyncFn)real_GetProcAddress("eglDestroySyncKHR");
    real_DupFence = (DupFenceFn)real_GetProcAddress("eglDupNativeFenceFDANDROID");
  }
  const char* any = getenv("EGLSHIM_LOCK_ANY");
  lock_any = any && *any && *any != '0';
  LOG("loaded %s", path);
  swap_begin_hook = (void (*)(void))dlsym(RTLD_DEFAULT, "myoni_swap_begin");
  swap_end_hook = (void (*)(void))dlsym(RTLD_DEFAULT, "myoni_swap_end");
  if (!swap_begin_hook || !swap_end_hook)
    swap_begin_hook = swap_end_hook = NULL;
  else
    LOG("swap-ahead: libswapahead.so preloaded, swaps no longer wait for the GPU");
  const char* hz = getenv("EGLSHIM_FRAME_HZ");
  double rate = hz ? atof(hz) : 0;
  if (rate >= 20 && rate <= 240) {
    frame_interval_ns = (int64_t)(1e9 / rate + 0.5);
    LOG("frame clock: reporting composite interval %.3f ms (%.1f Hz)",
        frame_interval_ns / 1e6, rate);
    const char* lock = getenv("EGLSHIM_FRAME_LOCK");
    frame_lock = lock && *lock && *lock != '0';
    if (frame_lock)
      LOG("frame clock: phase locked to frame callbacks%s",
          lock_any ? " (and GPU waits: EGLSHIM_LOCK_ANY)" : "");
  }
}

EGLAPI const char* EGLAPIENTRY eglQueryString(EGLDisplay dpy, EGLint name) {
  const char* s = real_QueryString ? real_QueryString(dpy, name) : NULL;
  if (dpy != EGL_NO_DISPLAY || name != EGL_EXTENSIONS)
    return s;
  static char ext[1024];
  if (!ext[0]) {
    snprintf(ext, sizeof ext, "%s%sEGL_EXT_platform_base %s%s",
             s ? s : "", s && *s ? " " : "",
             s && strstr(s, "EGL_EXT_platform_wayland") ? "" : "EGL_EXT_platform_wayland ",
             "EGL_KHR_platform_gbm EGL_MESA_platform_gbm "
             "EGL_MESA_platform_surfaceless");
    LOG("client extensions: real \"%s\" -> \"%s\"", s ? s : "(null)", ext);
  }
  return ext;
}

static EGLDisplay platformDisplay(const char* fn, EGLenum platform,
                                  void* native) {
  EGLDisplay d = EGL_NO_DISPLAY;
  if (!real_GetDisplay) {
    LOG("%s: real libEGL not loaded", fn);
    return d;
  }
  if ((platform == EGL_PLATFORM_WAYLAND_EXT || platform == EGL_PLATFORM_GBM_KHR) &&
      native)
    d = real_GetDisplay((EGLNativeDisplayType)native);
  else if (platform == EGL_PLATFORM_WAYLAND_EXT ||
           platform == EGL_PLATFORM_GBM_KHR ||
           platform == EGL_PLATFORM_SURFACELESS_MESA)
    d = real_GetDisplay(EGL_DEFAULT_DISPLAY);
  LOG("%s(platform 0x%x, native %p) -> %p", fn, platform, native, d);
  return d;
}

EGLAPI EGLDisplay EGLAPIENTRY eglGetPlatformDisplayEXT(EGLenum platform,
                                                       void* native,
                                                       const EGLint* attribs) {
  return platformDisplay("eglGetPlatformDisplayEXT", platform, native);
}

EGLAPI EGLDisplay EGLAPIENTRY eglGetPlatformDisplay(EGLenum platform,
                                                    void* native,
                                                    const EGLAttrib* attribs) {
  return platformDisplay("eglGetPlatformDisplay", platform, native);
}

EGLAPI EGLDisplay EGLAPIENTRY eglGetDisplay(EGLNativeDisplayType native) {
  EGLDisplay d = real_GetDisplay ? real_GetDisplay(native) : EGL_NO_DISPLAY;
  LOG("eglGetDisplay(%p) -> %p", (void*)native, d);
  return d;
}

EGLAPI EGLBoolean EGLAPIENTRY eglInitialize(EGLDisplay dpy, EGLint* major,
                                            EGLint* minor) {
  EGLBoolean ok = real_Initialize ? real_Initialize(dpy, major, minor) : EGL_FALSE;
  if (ok) {
    const char* v = real_QueryString(dpy, EGL_VENDOR);
    const char* e = real_QueryString(dpy, EGL_EXTENSIONS);
    LOG("eglInitialize(%p) ok: EGL %d.%d vendor \"%s\"", dpy,
        major ? *major : -1, minor ? *minor : -1, v ? v : "?");
    LOG("display extensions: %.900s", e ? e : "(null)");
  } else {
    EGLint (*getError)(void) = (EGLint(*)(void))fwd_eglGetError;
    LOG("eglInitialize(%p) failed: 0x%x", dpy, getError ? getError() : 0);
  }
  return ok;
}

EGLAPI EGLContext EGLAPIENTRY eglCreateContext(EGLDisplay dpy, EGLConfig cfg,
                                               EGLContext share,
                                               const EGLint* attribs) {
  EGLContext c = real_CreateContext ? real_CreateContext(dpy, cfg, share, attribs)
                                    : EGL_NO_CONTEXT;
  int version = 0;
  for (const EGLint* a = attribs; a && *a != EGL_NONE; a += 2)
    if (*a == EGL_CONTEXT_MAJOR_VERSION_KHR)
      version = a[1];
  EGLint (*getError)(void) = (EGLint(*)(void))fwd_eglGetError;
  LOG("eglCreateContext(major %d, share %p) -> %p%s", version, share, c,
      c == EGL_NO_CONTEXT ? " FAILED" : "");
  if (c == EGL_NO_CONTEXT && getError)
    LOG("  error 0x%x", getError());
  return c;
}

EGLAPI EGLSurface EGLAPIENTRY eglCreateWindowSurface(EGLDisplay dpy,
                                                     EGLConfig cfg,
                                                     EGLNativeWindowType win,
                                                     const EGLint* attribs) {
  EGLSurface s = real_CreateWindowSurface
                     ? real_CreateWindowSurface(dpy, cfg, win, attribs)
                     : EGL_NO_SURFACE;
  EGLint (*getError)(void) = (EGLint(*)(void))fwd_eglGetError;
  LOG("eglCreateWindowSurface(window %p) -> %p%s", (void*)win, s,
      s == EGL_NO_SURFACE ? " FAILED" : "");
  if (s == EGL_NO_SURFACE && getError)
    LOG("  error 0x%x", getError());
  return s;
}

/* ------------------------------------------------------------ swap stats */

static double now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1e3 + ts.tv_nsec / 1e6;
}

/* Swaps come from Chromium's GPU thread; a handful of surfaces at most. */
#define NSURF 4
#define NRING 64
static struct Surf {
  EGLSurface s;
  uint64_t frames;   /* swaps so far = id of the last swapped frame */
  double t0, last, call_sum, call_max;
  int n, g12, g17, g33, pauses, late_ours, late_comp, late_gpu;
  double work_sum, work_max;
  double gpu_sum, gpu_max, cb_sum;  /* waits inside the swap (ms) */
  int timed;                        /* swaps with a known GPU finish */
  double paused;     /* ms in gaps > PAUSE_MS (nothing to draw) */
  /* phase lock */
  double tb;                  /* a grid point (ms); 0 = no lock yet */
  double swap_end[NRING];     /* by frame id % NRING */
  uint64_t swap_id[NRING];
  int blocked;                /* swaps in this window that fed the lock */
  double err_sum;             /* sum of |phase error| (ms) */
  /* the swapping thread between swaps (ms): on a CPU, waiting for one */
  int shave;                  /* sr/sq valid */
  double sr, sq;              /* its times at the last swap's end */
  int sn, late_n;             /* gaps measured; of them Chromium-late */
  double run_sum, rq_sum, late_run, late_rq, late_gap;
} surfs[NSURF];

/* This thread's scheduler times (ms): on a CPU, and runnable but waiting
 * for one. /proc/thread-self/schedstat, kept open per thread; 0 if not
 * readable. */
static __thread int sched_fd = -2;
static int thread_sched(double* run, double* rq) {
  if (sched_fd == -2)
    sched_fd = open("/proc/thread-self/schedstat", O_RDONLY | O_CLOEXEC);
  if (sched_fd < 0)
    return 0;
  char b[96];
  ssize_t n = pread(sched_fd, b, sizeof b - 1, 0);
  if (n <= 0)
    return 0;
  b[n] = 0;
  unsigned long long a, w;
  if (sscanf(b, "%llu %llu", &a, &w) != 2)
    return 0;
  *run = a / 1e6;
  *rq = w / 1e6;
  return 1;
}

/* A swap that waited this long returned on a frame callback. */
#define BLOCKED_MS 1.0
#define LOCK_GAIN 0.1
/* Gaps longer than this are pauses (nothing changed), not stalls. */
#define PAUSE_MS 100.0
static int swap_lines;

static struct Surf* surf(EGLSurface s) {
  struct Surf* victim = &surfs[0];
  for (int i = 0; i < NSURF; i++) {
    if (surfs[i].s == s)
      return &surfs[i];
    if (surfs[i].last < victim->last)
      victim = &surfs[i];
  }
  memset(victim, 0, sizeof *victim);
  victim->s = s;
  return victim;
}

static void lock_update(struct Surf* f, double t) {
  double iv = frame_interval_ns / 1e6;
  if (!f->tb) {
    f->tb = t;
    return;
  }
  double k = floor((t - f->tb) / iv + 0.5);
  double e = t - (f->tb + k * iv); /* in [-iv/2, iv/2] */
  f->tb += k * iv + LOCK_GAIN * e;
  f->blocked++;
  f->err_sum += fabs(e);
}

/* gpu_done: when the GPU finished the frame (fence_end). sok/run0/rq0:
 * thread_sched() just before the swap. */
static void count_swap(EGLSurface s, double start, double gpu_done, double end,
                       int sok, double run0, double rq0) {
  struct Surf* f = surf(s);
  double run1 = 0, rq1 = 0;
  int sok1 = sok && thread_sched(&run1, &rq1);
  f->frames++;
  f->swap_end[f->frames % NRING] = end;
  f->swap_id[f->frames % NRING] = f->frames;
  /* the two waits inside the swap: our GPU work, then the frame callback */
  double gpu_wait = 0, cb_wait = end - start;
  if (gpu_done > 0) {
    double g = gpu_done < start ? start : gpu_done > end ? end : gpu_done;
    gpu_wait = g - start;
    cb_wait = end - g;
    f->timed++;
    f->gpu_sum += gpu_wait;
    f->cb_sum += cb_wait;
    if (gpu_wait > f->gpu_max)
      f->gpu_max = gpu_wait;
  }
  int on_callback = cb_wait > BLOCKED_MS;
  if (frame_lock && (lock_any ? end - start > BLOCKED_MS : on_callback))
    lock_update(f, end);
  if (!f->t0)
    f->t0 = start;
  if (f->last) {
    double gap = end - f->last;
    if (gap > PAUSE_MS) {
      f->pauses++;
      f->paused += gap;
    } else {
      f->g12 += gap > 12.5;
      f->g17 += gap > 17.5;
      f->g33 += gap > 33.5;
      int ours = 0;
      if (gap > 17.5) {
        if (on_callback)
          f->late_comp++;
        else if (gpu_wait > BLOCKED_MS)
          f->late_gpu++;
        else
          ours = ++f->late_ours;
      }
      double work = start - f->last;
      if (sok && f->shave) {
        double run = run0 - f->sr, rq = rq0 - f->sq;
        f->sn++;
        f->run_sum += run;
        f->rq_sum += rq;
        if (ours) {
          f->late_n++;
          f->late_run += run;
          f->late_rq += rq;
          f->late_gap += work;
        }
      }
      f->work_sum += work;
      if (work > f->work_max)
        f->work_max = work;
    }
  }
  f->last = end;
  f->shave = sok1;
  f->sr = run1;
  f->sq = rq1;
  f->n++;
  double call = end - start;
  f->call_sum += call;
  if (call > f->call_max)
    f->call_max = call;
  if (end - f->t0 >= 2000) {
    if (swap_lines < 3000) {
      swap_lines++;
      fprintf(stderr,
              "[eglswap] surf=%d swaps=%d fps=%.1f call_avg=%.2f call_max=%.1f "
              "gap12=%d gap17=%d gap33=%d pauses=%d paused_ms=%.0f "
              "late_ours=%d late_comp=%d late_gpu=%d work_avg=%.2f work_max=%.1f "
              "blocked=%d phase_err=%.2f gpu_avg=%.2f gpu_max=%.1f cb_avg=%.2f timed=%d "
              "thr_n=%d thr_run=%.2f thr_rq=%.2f late_n=%d late_gap=%.2f late_run=%.2f late_rq=%.2f\n",
              (int)(f - surfs), f->n, f->n * 1000.0 / (end - f->t0),
              f->call_sum / f->n, f->call_max, f->g12, f->g17, f->g33,
              f->pauses, f->paused, f->late_ours, f->late_comp, f->late_gpu,
              f->n > f->pauses ? f->work_sum / (f->n - f->pauses) : 0.0,
              f->work_max, f->blocked,
              f->blocked ? f->err_sum / f->blocked : 0.0,
              f->timed ? f->gpu_sum / f->timed : 0.0, f->gpu_max,
              f->timed ? f->cb_sum / f->timed : 0.0, f->timed,
              f->sn, f->sn ? f->run_sum / f->sn : 0.0, f->sn ? f->rq_sum / f->sn : 0.0,
              f->late_n, f->late_n ? f->late_gap / f->late_n : 0.0,
              f->late_n ? f->late_run / f->late_n : 0.0, f->late_n ? f->late_rq / f->late_n : 0.0);
    }
    f->t0 = end;
    f->n = f->g12 = f->g17 = f->g33 = f->blocked = f->pauses = 0;
    f->late_ours = f->late_comp = f->late_gpu = f->timed = 0;
    f->gpu_sum = f->gpu_max = f->cb_sum = 0;
    f->err_sum = f->paused = f->work_sum = f->work_max = 0;
    f->call_sum = f->call_max = 0;
    f->sn = f->late_n = 0;
    f->run_sum = f->rq_sum = f->late_run = f->late_rq = f->late_gap = 0;
  }
}

EGLAPI EGLBoolean EGLAPIENTRY eglSwapBuffers(EGLDisplay dpy, EGLSurface s) {
  EGLSyncKHR fence = real_SwapBuffers ? fence_begin(dpy) : EGL_NO_SYNC_KHR;
  double r0 = 0, q0 = 0;
  int sok = thread_sched(&r0, &q0);
  double t = now_ms();
  EGLBoolean ok = EGL_FALSE;
  if (real_SwapBuffers)
    REAL_SWAP(real_SwapBuffers(dpy, s));
  double end = now_ms();
  count_swap(s, t, fence_end(dpy, fence), end, sok, r0, q0);
  return ok;
}

static EGLBoolean swapDamageKHR(EGLDisplay dpy, EGLSurface s,
                                const EGLint* rects, EGLint n) {
  EGLSyncKHR fence = fence_begin(dpy);
  double r0 = 0, q0 = 0;
  int sok = thread_sched(&r0, &q0);
  double t = now_ms();
  EGLBoolean ok;
  REAL_SWAP(real_SwapDamageKHR(dpy, s, rects, n));
  double end = now_ms();
  count_swap(s, t, fence_end(dpy, fence), end, sok, r0, q0);
  return ok;
}

static EGLBoolean swapDamageEXT(EGLDisplay dpy, EGLSurface s,
                                const EGLint* rects, EGLint n) {
  EGLSyncKHR fence = fence_begin(dpy);
  double r0 = 0, q0 = 0;
  int sok = thread_sched(&r0, &q0);
  double t = now_ms();
  EGLBoolean ok;
  REAL_SWAP(real_SwapDamageEXT(dpy, s, rects, n));
  double end = now_ms();
  count_swap(s, t, fence_end(dpy, fence), end, sok, r0, q0);
  return ok;
}

/* ----------------------------------------------------------- frame clock */

EGLAPI EGLBoolean EGLAPIENTRY eglSurfaceAttrib(EGLDisplay dpy, EGLSurface s,
                                               EGLint attr, EGLint value) {
  if (frame_interval_ns && attr == EGL_TIMESTAMPS_ANDROID)
    return EGL_TRUE;
  return real_SurfaceAttrib ? real_SurfaceAttrib(dpy, s, attr, value)
                            : EGL_FALSE;
}

static EGLBoolean compositorTimingSupported(EGLDisplay dpy, EGLSurface s,
                                            EGLint name) {
  (void)dpy;
  (void)s;
  return name == EGL_COMPOSITE_INTERVAL_ANDROID;
}

static EGLBoolean compositorTiming(EGLDisplay dpy, EGLSurface s, EGLint num,
                                   const EGLint* names,
                                   EGLnsecsANDROID* values) {
  (void)dpy;
  (void)s;
  for (EGLint i = 0; i < num; i++)
    values[i] = names[i] == EGL_COMPOSITE_INTERVAL_ANDROID
                    ? frame_interval_ns
                    : EGL_TIMESTAMP_INVALID_ANDROID;
  return EGL_TRUE;
}

static EGLBoolean nextFrameId(EGLDisplay dpy, EGLSurface s,
                              EGLuint64KHR* id) {
  (void)dpy;
  *id = surf(s)->frames + 1;
  return EGL_TRUE;
}

static EGLBoolean frameTimestampSupported(EGLDisplay dpy, EGLSurface s,
                                          EGLint ts) {
  (void)dpy;
  (void)s;
  /* Chromium indexes all three without checking, so all must be present. */
  return ts == EGL_RENDERING_COMPLETE_TIME_ANDROID ||
         ts == EGL_FIRST_COMPOSITION_START_TIME_ANDROID ||
         ts == EGL_DISPLAY_PRESENT_TIME_ANDROID;
}

static EGLBoolean frameTimestamps(EGLDisplay dpy, EGLSurface s,
                                  EGLuint64KHR id, EGLint num,
                                  const EGLint* names,
                                  EGLnsecsANDROID* values) {
  (void)dpy;
  EGLnsecsANDROID present = EGL_TIMESTAMP_INVALID_ANDROID;
  struct Surf* f = frame_lock ? surf(s) : NULL;
  if (f && f->tb && f->swap_id[id % NRING] == id) {
    double iv = frame_interval_ns / 1e6;
    double t = f->tb + ceil((f->swap_end[id % NRING] - f->tb) / iv) * iv;
    present = t > now_ms() ? EGL_TIMESTAMP_PENDING_ANDROID
                           : (EGLnsecsANDROID)(t * 1e6);
  }
  for (EGLint i = 0; i < num; i++)
    values[i] = names[i] == EGL_DISPLAY_PRESENT_TIME_ANDROID ||
                        names[i] == EGL_FIRST_COMPOSITION_START_TIME_ANDROID
                    ? present
                    : EGL_TIMESTAMP_INVALID_ANDROID;
  return EGL_TRUE;
}

EGLAPI __eglMustCastToProperFunctionPointerType EGLAPIENTRY
eglGetProcAddress(const char* name) {
  if (name) {
    if (!strcmp(name, "eglGetPlatformDisplayEXT"))
      return (__eglMustCastToProperFunctionPointerType)eglGetPlatformDisplayEXT;
    if (!strcmp(name, "eglGetPlatformDisplay"))
      return (__eglMustCastToProperFunctionPointerType)eglGetPlatformDisplay;
    if (!strcmp(name, "eglQueryString"))
      return (__eglMustCastToProperFunctionPointerType)eglQueryString;
    if (!strcmp(name, "eglGetDisplay"))
      return (__eglMustCastToProperFunctionPointerType)eglGetDisplay;
    if (!strcmp(name, "eglInitialize"))
      return (__eglMustCastToProperFunctionPointerType)eglInitialize;
    if (!strcmp(name, "eglCreateContext"))
      return (__eglMustCastToProperFunctionPointerType)eglCreateContext;
    if (!strcmp(name, "eglCreateWindowSurface"))
      return (__eglMustCastToProperFunctionPointerType)eglCreateWindowSurface;
    if (!strcmp(name, "eglSwapBuffers"))
      return (__eglMustCastToProperFunctionPointerType)eglSwapBuffers;
    if (!strcmp(name, "eglSurfaceAttrib"))
      return (__eglMustCastToProperFunctionPointerType)eglSurfaceAttrib;
    if (!strcmp(name, "eglSwapBuffersWithDamageKHR"))
      return real_SwapDamageKHR
                 ? (__eglMustCastToProperFunctionPointerType)swapDamageKHR
                 : NULL;
    if (!strcmp(name, "eglSwapBuffersWithDamageEXT"))
      return real_SwapDamageEXT
                 ? (__eglMustCastToProperFunctionPointerType)swapDamageEXT
                 : NULL;
    if (frame_interval_ns) {
#define FT(n, f)          \
  if (!strcmp(name, n)) { \
    LOG("frame clock: serving %s", n); \
    return (__eglMustCastToProperFunctionPointerType)f; \
  }
      FT("eglGetCompositorTimingSupportedANDROID", compositorTimingSupported)
      FT("eglGetCompositorTimingANDROID", compositorTiming)
      FT("eglGetNextFrameIdANDROID", nextFrameId)
      FT("eglGetFrameTimestampSupportedANDROID", frameTimestampSupported)
      FT("eglGetFrameTimestampsANDROID", frameTimestamps)
#undef FT
    }
  }
  __eglMustCastToProperFunctionPointerType f =
      real_GetProcAddress ? real_GetProcAddress(name) : NULL;
  static int misses;
  if (!f && name && !strncmp(name, "egl", 3) && misses++ < 12)
    LOG("eglGetProcAddress(%s): not available", name);
  return f;
}
