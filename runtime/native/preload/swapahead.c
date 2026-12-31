// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* swapahead.c -- lets Chromium draw the next frame while the GPU finishes
 * the last one. Preloaded by sfe-run.sh (and Myoni's myoni.sh, by default
 * since M1.5; its arm nsa leaves it out), in the app's processes only.
 *
 * On this phone eglSwapBuffers goes through libhybris: the Android driver
 * queues the frame with a render fence and hybris's Wayland window
 * (eglplatform_wayland.so, queueBuffer) waits for that fence with
 * sync_wait() before finishSwap hands the buffer to lipstick (wait for the
 * previous frame callback, frame request, attach, damage, commit, flush).
 * So Chromium's GPU thread sits idle while the GPU finishes each frame, and
 * its work on the next frame cannot overlap the GPU's work on this one
 * (M1.4 phone runs: 7-8 ms of Chromium plus 3.5 ms of GPU per frame).
 *
 * Inside a swap (eglshim calls sfe_swap_begin/end around the real swap,
 * on the swapping thread) this library:
 *   - sync_wait(): keeps a copy of the render fence and returns at once;
 *   - wl_surface attach / damage / damage_buffer / commit: holds them back.
 *     A helper thread waits for the fence, then sends them in order and
 *     flushes. Lipstick still only ever gets finished buffers, at the same
 *     moment as before (when the GPU is done); only Chromium is let go early.
 * Everything else is sent at once. Order is kept: another wl_surface
 * request (e.g. the frame request), a second swap, or destroying an object
 * a held request names first waits until the helper has sent what it holds.
 * At most one frame is held. hybris still waits in finishSwap for the
 * previous frame's callback, which needs the previous commit, so Chromium
 * stays paced by lipstick.
 *
 * Only libhybris goes through these functions: Electron has its own copy of
 * libwayland built in (nothing exported), and hybris uses the system one.
 * The system libwayland-client and libsync are dlopened by libEGL, so the
 * real functions are found through their already-loaded handles.
 *
 * wl_proxy_marshal_flags is replaced by one that reads its arguments from
 * the request's signature (as libwayland does) and passes them to
 * wl_proxy_marshal_array_flags (libwayland >= 1.20; the phone has 1.24).
 *
 * Log: "[swapahead]" every 2 s of swapping: swaps, frames held, time the
 * helper waited for the GPU, time from the commit to sending it, waits for
 * the helper, other surface requests inside swaps, wl_display.sync requests
 * inside swaps (hybris's throttle at swap interval 0, where it has no frame
 * callback to wait for). SFE_SWAP_AHEAD=0 turns it off.
 */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <link.h>
#include <poll.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

struct wl_proxy;
struct wl_display;
struct wl_object;
struct wl_array;
struct wl_interface;
struct wl_message {
  const char* name;
  const char* signature;
  const struct wl_interface** types;
};
struct wl_interface {
  const char* name;
  int version;
  int method_count;
  const struct wl_message* methods;
  int event_count;
  const struct wl_message* events;
};
union wl_argument {
  int32_t i;
  uint32_t u;
  int32_t f;
  const char* s;
  struct wl_object* o;
  uint32_t n;
  struct wl_array* a;
  int32_t h;
};
#define MAX_ARGS 20           /* WL_CLOSURE_MAX_ARGS */
#define MARSHAL_FLAG_DESTROY 1 /* WL_MARSHAL_FLAG_DESTROY */

/* wl_surface requests */
enum { ATTACH = 1, DAMAGE = 2, FRAME = 3, COMMIT = 6, DAMAGE_BUFFER = 9 };

#define WAYLAND "libwayland-client.so.0"

typedef struct wl_proxy* (*MarshalArrayFn)(struct wl_proxy*, uint32_t,
                                           const struct wl_interface*, uint32_t,
                                           uint32_t, union wl_argument*);
static MarshalArrayFn real_marshal_array;
static int (*real_display_flush)(struct wl_display*);
static void (*real_proxy_destroy)(struct wl_proxy*);
static void (*real_wrapper_destroy)(void*);
static struct wl_display* (*real_get_display)(struct wl_proxy*);
static uint32_t (*real_get_id)(struct wl_proxy*);
static int (*real_sync_wait)(int, int);

struct find_lib {
  const char* stem;
  char path[512];
};
static int find_cb(struct dl_phdr_info* info, size_t size, void* data) {
  (void)size;
  struct find_lib* f = data;
  const char* base = info->dlpi_name ? strrchr(info->dlpi_name, '/') : NULL;
  base = base ? base + 1 : info->dlpi_name;
  if (base && !strncmp(base, f->stem, strlen(f->stem))) {
    snprintf(f->path, sizeof f->path, "%s", info->dlpi_name);
    return 1;
  }
  return 0;
}

/* The real function: next in the global scope, else from the library's
 * own handle (it is already loaded, by libEGL, so not global). */
static void* real_sym(const char* lib, const char* name) {
  void* p = dlsym(RTLD_NEXT, name);
  if (p)
    return p;
  void* h = dlopen(lib, RTLD_NOW | RTLD_NOLOAD);
  if (!h) {
    /* by file name, in case it was loaded under another name */
    struct find_lib f = {lib, ""};
    const char* dot = strstr(lib, ".so");
    char stem[64];
    snprintf(stem, sizeof stem, "%.*s.so", dot ? (int)(dot - lib) : (int)strlen(lib), lib);
    f.stem = stem;
    if (dl_iterate_phdr(find_cb, &f) && f.path[0])
      h = dlopen(f.path, RTLD_NOW | RTLD_NOLOAD);
  }
  if (h) {
    p = dlsym(h, name);
    dlclose(h); /* drops only the reference NOLOAD took */
  }
  return p;
}

static void load_wayland(void) {
  if (real_marshal_array)
    return;
  real_display_flush = (int (*)(struct wl_display*))real_sym(WAYLAND, "wl_display_flush");
  real_proxy_destroy = (void (*)(struct wl_proxy*))real_sym(WAYLAND, "wl_proxy_destroy");
  real_wrapper_destroy = (void (*)(void*))real_sym(WAYLAND, "wl_proxy_wrapper_destroy");
  real_get_display =
      (struct wl_display * (*)(struct wl_proxy*)) real_sym(WAYLAND, "wl_proxy_get_display");
  real_get_id = (uint32_t (*)(struct wl_proxy*))real_sym(WAYLAND, "wl_proxy_get_id");
  __atomic_store_n(&real_marshal_array,
                   (MarshalArrayFn)real_sym(WAYLAND, "wl_proxy_marshal_array_flags"),
                   __ATOMIC_RELEASE);
}

static int enabled = -1;
static __thread int in_swap;
static __thread int kept_fence = -1; /* this swap's render fence */

static double now_ms(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec * 1e3 + ts.tv_nsec / 1e6;
}

static int on(void) {
  if (enabled < 0) {
    const char* e = getenv("SFE_SWAP_AHEAD");
    load_wayland();
    enabled = !(e && *e == '0') && real_marshal_array && real_display_flush &&
              real_proxy_destroy && real_wrapper_destroy;
    fprintf(stderr, "[swapahead] %s\n",
            enabled ? "on: frames go to lipstick from a helper thread once the GPU is done"
            : real_marshal_array ? "off"
                                 : "off: libwayland-client not found");
  }
  return enabled;
}

static int wait_fence(int fd, int ms) {
  struct pollfd p = {fd, POLLIN, 0};
  for (;;) {
    int r = poll(&p, 1, ms);
    if (r >= 0 || errno != EINTR)
      return r;
  }
}

/* ---------------------------------------------------------- held frames */

#define MAX_OPS 64
struct op {
  struct wl_proxy* proxy;
  uint32_t opcode, version, flags;
  const struct wl_interface* iface;
  union wl_argument args[4];
};

static void send_ops(const struct op* ops, int n) {
  for (int i = 0; i < n; i++)
    real_marshal_array(ops[i].proxy, ops[i].opcode, ops[i].iface, ops[i].version,
                       ops[i].flags, (union wl_argument*)ops[i].args);
}

static struct {
  pthread_mutex_t mu;
  pthread_cond_t cv;
  int started;
  int full;          /* a frame is waiting for the helper */
  int busy;          /* full, or the helper is still sending it */
  int fence;
  double submitted;  /* commit time (ms) */
  int n;
  struct op ops[MAX_OPS];
  struct wl_display* display;
  /* stats over 2 s windows */
  double t0, gpu_sum, gpu_max, lag_sum, lag_max, drain_ms;
  int swaps, frames, drains, direct, syncs;
} H = {.mu = PTHREAD_MUTEX_INITIALIZER, .cv = PTHREAD_COND_INITIALIZER, .fence = -1};

/* Frame being built in the current swap (swapping thread only). */
static __thread struct op pend[MAX_OPS];
static __thread int npend = -1; /* -1: not holding in this swap */

static void* helper(void* arg) {
  (void)arg;
  pthread_mutex_lock(&H.mu);
  for (;;) {
    while (!H.full)
      pthread_cond_wait(&H.cv, &H.mu);
    int fence = H.fence, n = H.n;
    struct op ops[MAX_OPS];
    memcpy(ops, H.ops, n * sizeof ops[0]);
    struct wl_display* d = H.display;
    double sub = H.submitted;
    H.full = 0;
    pthread_mutex_unlock(&H.mu);

    double t0 = now_ms();
    if (fence >= 0) {
      if (wait_fence(fence, 2000) == 0)
        fprintf(stderr, "[swapahead] render fence not done after 2 s; sending anyway\n");
      close(fence);
    }
    double t1 = now_ms();
    send_ops(ops, n);
    if (d)
      real_display_flush(d);
    double t2 = now_ms();

    pthread_mutex_lock(&H.mu);
    H.frames++;
    H.gpu_sum += t1 - t0;
    if (t1 - t0 > H.gpu_max)
      H.gpu_max = t1 - t0;
    H.lag_sum += t2 - sub;
    if (t2 - sub > H.lag_max)
      H.lag_max = t2 - sub;
    H.busy = H.full;
    pthread_cond_broadcast(&H.cv);
  }
  return NULL;
}

/* Wait until the helper has sent what it holds (all of it, or only if a
 * held request names proxy p). */
static void drain_for(const void* p) {
  if (!__atomic_load_n(&H.busy, __ATOMIC_ACQUIRE))
    return;
  double t = now_ms();
  pthread_mutex_lock(&H.mu);
  int uses = !p;
  for (int i = 0; !uses && H.busy && i < H.n; i++)
    uses = (const void*)H.ops[i].proxy == p ||
           (H.ops[i].opcode == ATTACH && (const void*)H.ops[i].args[0].o == p);
  int waited = 0;
  while (uses && H.busy) {
    waited = 1;
    pthread_cond_wait(&H.cv, &H.mu);
  }
  if (waited) {
    H.drains++;
    H.drain_ms += now_ms() - t;
  }
  pthread_mutex_unlock(&H.mu);
}
static void drain(void) { drain_for(NULL); }

/* Send the held part of this swap here, after the GPU (fallback). */
static void flush_here(void) {
  if (kept_fence >= 0) {
    wait_fence(kept_fence, 2000);
    close(kept_fence);
    kept_fence = -1;
  }
  drain();
  if (npend > 0)
    send_ops(pend, npend);
  npend = -1;
}

static void submit(void) {
  drain(); /* at most one frame held */
  pthread_mutex_lock(&H.mu);
  if (!H.started) {
    pthread_t th;
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setdetachstate(&a, PTHREAD_CREATE_DETACHED);
    if (pthread_create(&th, &a, helper, NULL) == 0) {
      H.started = 1;
      pthread_setname_np(th, "swapahead");
    }
    pthread_attr_destroy(&a);
    if (!H.started) {
      pthread_mutex_unlock(&H.mu);
      flush_here();
      return;
    }
  }
  if (real_get_display && npend > 0)
    H.display = real_get_display(pend[0].proxy);
  H.fence = kept_fence;
  H.n = npend;
  memcpy(H.ops, pend, npend * sizeof pend[0]);
  H.submitted = now_ms();
  H.full = 1;
  __atomic_store_n(&H.busy, 1, __ATOMIC_RELEASE);
  kept_fence = -1;
  npend = -1;
  pthread_cond_broadcast(&H.cv);
  pthread_mutex_unlock(&H.mu);
}

/* ------------------------------------------------- hooks for the EGL shim */

void sfe_swap_begin(void) {
  if (!on())
    return;
  in_swap = 1;
  npend = -1;
  kept_fence = -1;
}

void sfe_swap_end(void) {
  if (!in_swap)
    return;
  in_swap = 0;
  if (npend > 0 || kept_fence >= 0)
    flush_here(); /* hybris kept a fence but did not commit */
  npend = -1;

  double t = now_ms();
  pthread_mutex_lock(&H.mu);
  H.swaps++;
  if (!H.t0)
    H.t0 = t;
  if (t - H.t0 >= 2000) {
    fprintf(stderr,
            "[swapahead] swaps=%d held=%d gpu_avg=%.2f gpu_max=%.1f lag_avg=%.2f "
            "lag_max=%.1f drains=%d drain_ms=%.1f direct=%d syncs=%d\n",
            H.swaps, H.frames, H.frames ? H.gpu_sum / H.frames : 0.0, H.gpu_max,
            H.frames ? H.lag_sum / H.frames : 0.0, H.lag_max, H.drains, H.drain_ms,
            H.direct, H.syncs);
    H.t0 = t;
    H.swaps = H.frames = H.drains = H.direct = H.syncs = 0;
    H.gpu_sum = H.gpu_max = H.lag_sum = H.lag_max = H.drain_ms = 0;
  }
  pthread_mutex_unlock(&H.mu);
}

/* ------------------------------------------------------- interposed calls */

/* libsync. Inside a swap: keep the fence, report it done. */
int sync_wait(int fd, int timeout) {
  if (in_swap && fd >= 0 && kept_fence < 0) {
    int d = dup(fd);
    if (d >= 0) {
      kept_fence = d;
      npend = 0;
      return 0;
    }
  }
  if (!real_sync_wait)
    real_sync_wait = (int (*)(int, int))real_sym("libsync.so.2", "sync_wait");
  if (real_sync_wait)
    return real_sync_wait(fd, timeout);
  int r = wait_fence(fd, timeout);
  if (r == 0) {
    errno = ETIME;
    return -1;
  }
  return r > 0 ? 0 : -1;
}

/* As libwayland's wl_argument_from_va_list. */
static int args_from_va(const char* sig, union wl_argument* args, va_list ap) {
  int i = 0;
  for (const char* s = sig; *s && i < MAX_ARGS; s++) {
    switch (*s) {
      case 'i': args[i++].i = va_arg(ap, int32_t); break;
      case 'u': args[i++].u = va_arg(ap, uint32_t); break;
      case 'f': args[i++].f = va_arg(ap, int32_t); break;
      case 's': args[i++].s = va_arg(ap, const char*); break;
      case 'o': args[i++].o = va_arg(ap, struct wl_object*); break;
      case 'n': args[i++].o = va_arg(ap, struct wl_object*); break;
      case 'a': args[i++].a = va_arg(ap, struct wl_array*); break;
      case 'h': args[i++].h = va_arg(ap, int32_t); break;
      default: break; /* since-version digits, '?' */
    }
  }
  return i;
}

/* The app's window surface and display (Chromium's connection), as hybris
 * uses them: libsfecover.so adds the cover's window properties there. */
static pthread_mutex_t main_mu = PTHREAD_MUTEX_INITIALIZER;
static void* g_main_surface; /* hybris's wrapper of it, which goes with each EGL window */
static void* g_main_display;
static uint32_t g_main_id; /* the surface under it (0: none yet) */
void* sfe_main_display(void) {
  return __atomic_load_n(&g_main_surface, __ATOMIC_ACQUIRE) ? g_main_display : NULL;
}
/* fn(surface) with the surface kept from going meanwhile (so fn does little:
 * no roundtrip); 0: there is none right now. (Issue #3: on a phone where
 * Chromium makes its EGL window anew, the one remembered was gone, and
 * lipstick ends a connection for a request with an object it doesn't know.) */
int sfe_with_main_surface(void (*fn)(void* surface, void* arg), void* arg) {
  pthread_mutex_lock(&main_mu);
  void* s = g_main_surface;
  if (s)
    fn(s, arg);
  pthread_mutex_unlock(&main_mu);
  return !!s;
}
/* hybris draws to a surface: the app's, if it is the first, or the same one
 * again through another wrapper */
static void main_seen(struct wl_proxy* p) {
  uint32_t id = real_get_id ? real_get_id(p) : 0;
  pthread_mutex_lock(&main_mu);
  if (!g_main_surface && (!g_main_id || id == g_main_id)) {
    g_main_id = id;
    g_main_display = real_get_display ? real_get_display(p) : NULL;
    __atomic_store_n(&g_main_surface, (void*)p, __ATOMIC_RELEASE);
  }
  pthread_mutex_unlock(&main_mu);
}
/* p goes. surface: the surface itself, not a wrapper of it. */
static void main_gone(void* p, int surface) {
  if (!surface && p != __atomic_load_n(&g_main_surface, __ATOMIC_ACQUIRE))
    return;
  pthread_mutex_lock(&main_mu);
  if (surface && real_get_id && g_main_id && real_get_id(p) == g_main_id) {
    g_main_id = 0;
    __atomic_store_n(&g_main_surface, NULL, __ATOMIC_RELEASE);
  }
  if (p == g_main_surface)
    __atomic_store_n(&g_main_surface, NULL, __ATOMIC_RELEASE);
  pthread_mutex_unlock(&main_mu);
}

struct wl_proxy* wl_proxy_marshal_flags(struct wl_proxy* proxy, uint32_t opcode,
                                        const struct wl_interface* iface,
                                        uint32_t version, uint32_t flags, ...) {
  if (!__atomic_load_n(&real_marshal_array, __ATOMIC_ACQUIRE)) {
    load_wayland();
    if (!real_marshal_array) {
      fprintf(stderr, "[swapahead] wl_proxy_marshal_array_flags not found\n");
      abort();
    }
  }
  /* struct wl_proxy begins with struct wl_object, which begins with the
   * interface pointer */
  const struct wl_interface* pi = *(const struct wl_interface* const*)proxy;
  union wl_argument args[MAX_ARGS];
  va_list ap;
  va_start(ap, flags);
  int na = args_from_va(pi->methods[opcode].signature, args, ap);
  va_end(ap);

  /* the window surface hybris draws to, for libsfecover.so */
  if (opcode == ATTACH && !__atomic_load_n(&g_main_surface, __ATOMIC_ACQUIRE) &&
      !strcmp(pi->name, "wl_surface") && args[0].o)
    main_seen(proxy);
  else if ((flags & MARSHAL_FLAG_DESTROY) && !strcmp(pi->name, "wl_surface"))
    main_gone(proxy, 1);

  if (in_swap && !strcmp(pi->name, "wl_surface")) {
    int held = opcode == ATTACH || opcode == DAMAGE || opcode == DAMAGE_BUFFER ||
               opcode == COMMIT;
    if (held && npend >= 0 && npend < MAX_OPS && na <= 4) {
      struct op* o = &pend[npend++];
      o->proxy = proxy;
      o->opcode = opcode;
      o->iface = iface;
      o->version = version;
      o->flags = flags;
      memcpy(o->args, args, na * sizeof args[0]);
      if (opcode == COMMIT)
        submit();
      return NULL; /* none of these makes an object */
    }
    if (npend > 0) {
      /* another surface request mid-frame, or too many damage rects:
       * send the held part first, after the GPU */
      flush_here();
    } else {
      drain(); /* e.g. the frame request: after the commit before it */
    }
    if (!held && opcode != FRAME)
      __atomic_add_fetch(&H.direct, 1, __ATOMIC_RELAXED);
  } else if (in_swap && !strcmp(pi->name, "wl_display")) {
    /* sync = hybris's throttle when the swap interval is 0 (no frame
     * callback); it goes out before the held commit */
    if (opcode == 0)
      __atomic_add_fetch(&H.syncs, 1, __ATOMIC_RELAXED);
  } else if (flags & MARSHAL_FLAG_DESTROY) {
    drain_for(proxy); /* e.g. wl_buffer.destroy of a buffer still held */
  }
  return real_marshal_array(proxy, opcode, iface, version, flags, args);
}

int wl_display_flush(struct wl_display* d) {
  if (!real_display_flush)
    load_wayland();
  if (in_swap && d && !H.display)
    H.display = d;
  return real_display_flush(d);
}

void wl_proxy_destroy(struct wl_proxy* p) {
  if (!real_proxy_destroy)
    load_wayland();
  drain_for(p);
  main_gone(p, 0);
  real_proxy_destroy(p);
}

void wl_proxy_wrapper_destroy(void* p) {
  if (!real_wrapper_destroy)
    load_wayland();
  drain_for(p);
  main_gone(p, 0);
  real_wrapper_destroy(p);
}
