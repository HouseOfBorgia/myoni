// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* cover.c -- libsfecover.so: an Electron app's side of lipstick that Qt apps get
 * from Silica and qtwayland:
 *   - the cover in the app switcher (the tile of a minimised app), with
 *     cover buttons;
 *   - links for other apps (mailto:, tel:, ...): qt_windowmanager.open_url,
 *     as Qt.openUrlExternally does; lipstick picks the app for the scheme;
 *   - raising the app's window (a tapped notification).
 *
 * How Sailfish apps do it (Silica, read from lipstick-jolla-home's QML,
 * lipstick's source and Silica's cover log):
 *   - the cover is a second window of the same process (lipstick pairs them
 *     by process id) with the window properties CATEGORY = "cover" and
 *     WINID = <n>; lipstick asks it for its size (shell configure);
 *   - the app's own window carries SAILFISH_COVER_WINDOW = "__winref:<n>";
 *   - cover buttons: _APP_COVER_ACTION = for each button "<dbus service>\n
 *     trigger\n<index>\n<icon url>\n", then the last index; lipstick draws
 *     them and calls <service> <path from the service name> trigger(int32);
 *   - TRANSPARENT = true: lipstick draws the ambience cover background under
 *     the cover.
 *   Window properties are qt_extended_surface.update_generic_property
 *   requests (qtwayland's surface-extension.xml), the value a QVariant
 *   serialised by QDataStream.
 *
 * This library is preloaded into the app's browser process (sfe-run.sh) and
 * only acts there (no --type= argument, its binary SFE_EXE, SFE_COVER not 0).
 * Its thread:
 *   - opens its own Wayland connection (same process, so lipstick takes the
 *     cover as the app's) and maps the cover with wl_shell, drawn from
 *     $XDG_RUNTIME_DIR/sfe-cover-<pid>/cover.bin, which the main process
 *     writes (runtime/js/cover.js; "MYCV", width, height, straight BGRA);
 *   - on the app's own connection (the display and the window surface that
 *     libswapahead.so saw hybris draw to: sfe_with_main_surface()), sets the
 *     window's SAILFISH_COVER_WINDOW and _APP_COVER_ACTION (from "actions",
 *     also written by the main process) through its own event queue, as
 *     hybris shares that connection;
 *   - writes "size" when lipstick asks for a cover size and "visible" when
 *     the cover shows or hides, for the main process to draw again;
 *   - sends the addresses in "open-<n>" files to lipstick, and raises the
 *     window when a "raise" file appears;
 *   - writes "app-visible" when lipstick shows or hides the app's window, and
 *     "close" when lipstick closes it (the switcher's close button).
 * libwayland-client is the system one, opened with dlopen (the SDK target
 * has no development files for it); its protocol objects are declared here.
 * Logs "[cover]" lines to stderr.
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/inotify.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

struct wl_proxy;
struct wl_display;
struct wl_event_queue;
struct wl_object;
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
struct wl_array {
  size_t size;
  size_t alloc;
  void* data;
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

#define WAYLAND "libwayland-client.so.0"
#define COVER_WINID 1
#define LOG(...) fprintf(stderr, "[cover] " __VA_ARGS__)

static struct {
  struct wl_display* (*connect)(const char*);
  int (*get_fd)(struct wl_display*);
  int (*dispatch)(struct wl_display*);
  int (*dispatch_pending)(struct wl_display*);
  int (*dispatch_queue_pending)(struct wl_display*, struct wl_event_queue*);
  int (*flush)(struct wl_display*);
  int (*roundtrip)(struct wl_display*);
  int (*roundtrip_queue)(struct wl_display*, struct wl_event_queue*);
  struct wl_event_queue* (*create_queue)(struct wl_display*);
  void* (*create_wrapper)(void*);
  void (*set_queue)(struct wl_proxy*, struct wl_event_queue*);
  struct wl_proxy* (*marshal)(struct wl_proxy*, uint32_t, const struct wl_interface*, uint32_t,
                              uint32_t, union wl_argument*);
  int (*add_listener)(struct wl_proxy*, void (**)(void), void*);
  uint32_t (*get_version)(struct wl_proxy*);
  const struct wl_interface *registry, *compositor, *surface, *shm, *shm_pool, *buffer, *shell,
      *shell_surface;
} W;

static int load(void) {
  void* h = dlopen(WAYLAND, RTLD_NOW | RTLD_GLOBAL);
  if (!h)
    return 0;
#define S(f, n) *(void**)&W.f = dlsym(h, n)
  S(connect, "wl_display_connect");
  S(get_fd, "wl_display_get_fd");
  S(dispatch, "wl_display_dispatch");
  S(dispatch_pending, "wl_display_dispatch_pending");
  S(dispatch_queue_pending, "wl_display_dispatch_queue_pending");
  S(flush, "wl_display_flush");
  S(roundtrip, "wl_display_roundtrip");
  S(roundtrip_queue, "wl_display_roundtrip_queue");
  S(create_queue, "wl_display_create_queue");
  S(create_wrapper, "wl_proxy_create_wrapper");
  S(set_queue, "wl_proxy_set_queue");
  S(marshal, "wl_proxy_marshal_array_flags");
  S(add_listener, "wl_proxy_add_listener");
  S(get_version, "wl_proxy_get_version");
  S(registry, "wl_registry_interface");
  S(compositor, "wl_compositor_interface");
  S(surface, "wl_surface_interface");
  S(shm, "wl_shm_interface");
  S(shm_pool, "wl_shm_pool_interface");
  S(buffer, "wl_buffer_interface");
  S(shell, "wl_shell_interface");
  S(shell_surface, "wl_shell_surface_interface");
#undef S
  return W.connect && W.marshal && W.add_listener && W.roundtrip_queue && W.create_wrapper &&
         W.registry && W.surface && W.shm && W.shell && W.shell_surface;
}

/* ---- qt_surface_extension (qtwayland 5.6 surface-extension.xml) */

static const struct wl_interface* ext_types[2];
static const struct wl_interface qt_extended_surface;
static const struct wl_message ext_requests[] = {
    {"get_extended_surface", "no", ext_types},
};
static const struct wl_interface qt_surface_extension = {"qt_surface_extension", 1, 1,
                                                         ext_requests, 0, NULL};
static const struct wl_interface* none[2];
static const struct wl_message es_requests[] = {
    {"update_generic_property", "sa", none},
    {"set_content_orientation_mask", "i", none},
    {"set_window_flags", "i", none},
    {"raise", "", none},
    {"lower", "", none},
};
static const struct wl_message es_events[] = {
    {"onscreen_visibility", "i", none},
    {"set_generic_property", "sa", none},
    {"close", "", none},
};
static const struct wl_interface qt_extended_surface = {"qt_extended_surface", 1, 5, es_requests,
                                                        3, es_events};

/* ---- qt_windowmanager (qtwayland 5.6 windowmanager.xml): open_url is how
 * Qt apps on Sailfish open links in other apps (Qt.openUrlExternally);
 * lipstick hands the address to the app for its scheme */
static const struct wl_message wm_requests[] = {
    {"open_url", "us", none},
};
static const struct wl_message wm_events[] = {
    {"hints", "i", none},
    {"quit", "", none},
};
static const struct wl_interface qt_windowmanager = {"qt_windowmanager", 1, 1, wm_requests, 2,
                                                     wm_events};

/* ---- QVariant in QDataStream form (big endian: type, is-null, value) */

struct buf {
  unsigned char d[8192];
  size_t n;
};
static void put32(struct buf* b, uint32_t v) {
  if (b->n + 4 > sizeof b->d)
    return;
  b->d[b->n++] = v >> 24;
  b->d[b->n++] = v >> 16;
  b->d[b->n++] = v >> 8;
  b->d[b->n++] = v;
}
static void put8(struct buf* b, uint8_t v) {
  if (b->n < sizeof b->d)
    b->d[b->n++] = v;
}
static void var_string(struct buf* b, const char* s) { /* ASCII/Latin-1 only */
  size_t len = strlen(s);
  if (len * 2 + 16 > sizeof b->d)
    len = (sizeof b->d - 16) / 2;
  put32(b, 10); /* QVariant::String */
  put8(b, 0);
  put32(b, (uint32_t)(len * 2));
  for (size_t i = 0; i < len; i++) {
    put8(b, 0);
    put8(b, (unsigned char)s[i]);
  }
}
static void var_uint(struct buf* b, uint32_t v) {
  put32(b, 3); /* QVariant::UInt */
  put8(b, 0);
  put32(b, v);
}
static void var_bool(struct buf* b, int v) {
  put32(b, 1); /* QVariant::Bool */
  put8(b, 0);
  put8(b, v ? 1 : 0);
}

static void set_prop(struct wl_proxy* es, const char* name, struct buf* b) {
  struct wl_array a = {b->n, b->n, b->d};
  union wl_argument args[2];
  args[0].s = name;
  args[1].a = &a;
  W.marshal(es, 0, NULL, W.get_version(es), 0, args);
}

/* ---- the files shared with the main process
 *   written by us: ready, size, visible
 *   read by us: cover.bin, actions, open-<n> (an address to open in
 *   another app; removed once sent), raise (bring the app's window up) */

static char g_dir[256];
static void write_file(const char* name, const char* text) {
  char p[320], t[330];
  snprintf(p, sizeof p, "%s/%s", g_dir, name);
  snprintf(t, sizeof t, "%s.tmp", p);
  unlink(t); /* never through a link left in its place */
  int fd = open(t, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  FILE* f = fd >= 0 ? fdopen(fd, "w") : NULL;
  if (!f) {
    if (fd >= 0)
      close(fd);
    return;
  }
  fputs(text, f);
  fclose(f);
  rename(t, p);
}
static char* read_file(const char* name, size_t* len) {
  char p[320];
  snprintf(p, sizeof p, "%s/%s", g_dir, name);
  int fd = open(p, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
  if (fd < 0)
    return NULL;
  struct stat st;
  if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size > 64 * 1024 * 1024) {
    close(fd);
    return NULL;
  }
  char* d = malloc((size_t)st.st_size + 1);
  size_t n = 0;
  while (d && n < (size_t)st.st_size) {
    ssize_t r = read(fd, d + n, (size_t)st.st_size - n);
    if (r <= 0)
      break;
    n += (size_t)r;
  }
  close(fd);
  if (!d)
    return NULL;
  d[n] = 0;
  *len = n;
  return d;
}

/* ---- the cover connection */

/* the app's own window, on its (Chromium's) connection */
static struct {
  struct wl_display* d;
  struct wl_event_queue* q;
  struct wl_proxy *ext, *es;
  char actions[4096];
} M;

static struct {
  struct wl_display* d;
  struct wl_proxy *compositor, *shm, *shell, *ext, *wm;
  struct wl_proxy *surface, *shell_surface, *es;
  struct wl_proxy* buffer; /* attached, not yet released */
  int w, h;                /* asked for by lipstick (0: not yet) */
  int visible;
} C;

static void reg_global(void* data, struct wl_proxy* reg, uint32_t name, const char* iface,
                       uint32_t version) {
  struct wl_proxy** slot = NULL;
  const struct wl_interface* in = NULL;
  uint32_t v = 1;
  /* data: &C on the cover connection, else the slot for the app's
   * connection's qt_surface_extension */
  int mine = data == (void*)&C;
  if (!strcmp(iface, "qt_surface_extension"))
    slot = mine ? &C.ext : (struct wl_proxy**)data, in = &qt_surface_extension;
  else if (mine && !strcmp(iface, "wl_compositor"))
    slot = &C.compositor, in = W.compositor, v = version < 3 ? version : 3;
  else if (mine && !strcmp(iface, "wl_shm"))
    slot = &C.shm, in = W.shm;
  else if (mine && !strcmp(iface, "wl_shell"))
    slot = &C.shell, in = W.shell;
  else if (mine && !strcmp(iface, "qt_windowmanager"))
    slot = &C.wm, in = &qt_windowmanager;
  if (!in || *slot)
    return;
  union wl_argument a[4];
  a[0].u = name;
  a[1].s = in->name;
  a[2].u = v;
  a[3].o = NULL;
  *slot = W.marshal(reg, 0, in, v, 0, a);
}
static void reg_remove(void* data, struct wl_proxy* reg, uint32_t name) {
  (void)data, (void)reg, (void)name;
}
static void (*reg_listener[])(void) = {(void (*)(void))reg_global, (void (*)(void))reg_remove};

static void ss_ping(void* data, struct wl_proxy* ss, uint32_t serial) {
  (void)data;
  union wl_argument a[1];
  a[0].u = serial;
  W.marshal(ss, 0, NULL, W.get_version(ss), 0, a);
}
static int g_redraw;
static void ss_configure(void* data, struct wl_proxy* ss, uint32_t edges, int32_t w, int32_t h) {
  (void)data, (void)ss, (void)edges;
  if (w > 0 && h > 0 && (w != C.w || h != C.h)) {
    C.w = w;
    C.h = h;
    char t[64];
    snprintf(t, sizeof t, "%d %d\n", w, h);
    write_file("size", t);
    LOG("lipstick asks for %dx%d\n", w, h);
    g_redraw = 1;
  }
}
static void ss_popup_done(void* data, struct wl_proxy* ss) { (void)data, (void)ss; }
static void (*ss_listener[])(void) = {(void (*)(void))ss_ping, (void (*)(void))ss_configure,
                                      (void (*)(void))ss_popup_done};

static void buf_release(void* data, struct wl_proxy* b) {
  (void)data;
  union wl_argument a[1];
  W.marshal(b, 0, NULL, W.get_version(b), 1 /* destroy */, a);
  if (C.buffer == b)
    C.buffer = NULL;
}
static void (*buf_listener[])(void) = {(void (*)(void))buf_release};

static void es_visibility(void* data, struct wl_proxy* es, int32_t v) {
  (void)data, (void)es;
  int vis = v != 0; /* QWindow::Hidden is 0 */
  if (vis != C.visible) {
    C.visible = vis;
    write_file("visible", vis ? "1\n" : "0\n");
  }
}
static void es_set_prop(void* data, struct wl_proxy* es, const char* n, struct wl_array* a) {
  (void)data, (void)es, (void)n, (void)a;
}
static void es_close(void* data, struct wl_proxy* es) { /* the cover's: noted only */
  (void)data, (void)es;
  fprintf(stderr, "[cover] lipstick closes the cover\n");
}
static void (*es_listener[])(void) = {(void (*)(void))es_visibility, (void (*)(void))es_set_prop,
                                      (void (*)(void))es_close};

static int memfd(size_t size) {
  int fd = (int)syscall(SYS_memfd_create, "sfe-cover", 1 /* MFD_CLOEXEC */);
  if (fd < 0)
    return -1;
  if (ftruncate(fd, (off_t)size)) {
    close(fd);
    return -1;
  }
  return fd;
}

/* Draws cover.bin (scaled to the asked size, nearest pixel, if it differs)
 * or a blank cover, attaches and commits. */
static void draw(void) {
  /* a cover is a few hundred pixels a side: sizes past COVER_MAX are refused */
  enum { COVER_MAX = 4096 };
  int w = C.w > 0 && C.w <= COVER_MAX ? C.w : 300, h = C.h > 0 && C.h <= COVER_MAX ? C.h : 480;
  size_t len = 0;
  unsigned char* src = (unsigned char*)read_file("cover.bin", &len);
  int sw = 0, sh = 0;
  if (src && len >= 12 && !memcmp(src, "MYCV", 4)) {
    memcpy(&sw, src + 4, 4);
    memcpy(&sh, src + 8, 4);
    if (sw <= 0 || sh <= 0 || sw > COVER_MAX || sh > COVER_MAX || (size_t)sw * sh * 4 + 12 > len)
      sw = sh = 0;
  }
  if (C.w <= 0 && sw > 0)
    w = sw, h = sh;
  size_t stride = (size_t)w * 4, size = stride * h;
  int fd = memfd(size);
  if (fd < 0) {
    free(src);
    return;
  }
  uint32_t* px = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (px == MAP_FAILED) {
    close(fd);
    free(src);
    return;
  }
  if (sw > 0) {
    const uint32_t* s = (const uint32_t*)(src + 12);
    for (int y = 0; y < h; y++) {
      const uint32_t* row = s + ((size_t)y * sh / h) * sw;
      for (int x = 0; x < w; x++)
        px[(size_t)y * w + x] = row[(size_t)x * sw / w];
    }
  } else {
    memset(px, 0, size); /* transparent: lipstick's cover background */
  }
  munmap(px, size);
  free(src);

  union wl_argument a[6];
  a[0].o = NULL;
  a[1].h = fd;
  a[2].i = (int32_t)size;
  struct wl_proxy* pool = W.marshal(C.shm, 0, W.shm_pool, 1, 0, a);
  close(fd);
  if (!pool)
    return;
  a[0].o = NULL;
  a[1].i = 0;
  a[2].i = w;
  a[3].i = h;
  a[4].i = (int32_t)stride;
  a[5].u = 0; /* WL_SHM_FORMAT_ARGB8888 */
  struct wl_proxy* b = W.marshal(pool, 0, W.buffer, 1, 0, a);
  W.marshal(pool, 1, NULL, 1, 1 /* destroy */, a);
  if (!b)
    return;
  W.add_listener(b, buf_listener, NULL);
  a[0].o = (struct wl_object*)b;
  a[1].i = 0;
  a[2].i = 0;
  W.marshal(C.surface, 1, NULL, W.get_version(C.surface), 0, a); /* attach */
  a[0].i = 0;
  a[1].i = 0;
  a[2].i = w;
  a[3].i = h;
  W.marshal(C.surface, 2, NULL, W.get_version(C.surface), 0, a); /* damage */
  W.marshal(C.surface, 6, NULL, W.get_version(C.surface), 0, a); /* commit */
  C.buffer = b; /* an older one goes when lipstick releases it */
  W.flush(C.d);
}

static int cover_connect(void) {
  C.d = W.connect(NULL);
  if (!C.d) {
    LOG("no Wayland connection of our own\n");
    return 0;
  }
  union wl_argument a[2];
  a[0].o = NULL;
  struct wl_proxy* reg = W.marshal((struct wl_proxy*)C.d, 1, W.registry, 1, 0, a);
  W.add_listener(reg, reg_listener, &C);
  W.roundtrip(C.d);
  if (!C.compositor || !C.shm || !C.shell || !C.ext) {
    LOG("lipstick lacks a global: compositor %d shm %d shell %d surface-extension %d\n",
        !!C.compositor, !!C.shm, !!C.shell, !!C.ext);
    return 0;
  }
  a[0].o = NULL;
  C.surface = W.marshal(C.compositor, 0, W.surface, W.get_version(C.compositor), 0, a);
  a[0].o = NULL;
  a[1].o = (struct wl_object*)C.surface;
  C.es = W.marshal(C.ext, 0, &qt_extended_surface, 1, 0, a);
  W.add_listener(C.es, es_listener, NULL);
  struct buf b = {.n = 0};
  var_string(&b, "cover");
  set_prop(C.es, "CATEGORY", &b);
  b.n = 0;
  var_uint(&b, COVER_WINID);
  set_prop(C.es, "WINID", &b);
  b.n = 0;
  var_bool(&b, 1);
  set_prop(C.es, "TRANSPARENT", &b);
  a[0].o = NULL;
  a[1].o = (struct wl_object*)C.surface;
  C.shell_surface = W.marshal(C.shell, 0, W.shell_surface, 1, 0, a);
  W.add_listener(C.shell_surface, ss_listener, NULL);
  W.marshal(C.shell_surface, 3, NULL, 1, 0, a); /* set_toplevel */
  draw();
  W.roundtrip(C.d);
  LOG("cover window mapped (WINID %d)\n", COVER_WINID);
  return 1;
}

/* ---- the app's own window, on its (Chromium's) connection */

/* Lipstick's onscreen_visibility for the app's own window (a QWindow
 * visibility: 0 hidden, 2 windowed, 3 minimized, 5 full screen ...): to
 * "app-visible", so the main process hides its pages in the background. */
static int g_app_vis = -1;
static void main_es_visibility(void* data, struct wl_proxy* es, int32_t v) {
  (void)data, (void)es;
  if (v == g_app_vis)
    return;
  g_app_vis = v;
  LOG("window visibility %d\n", v);
  char t[16];
  snprintf(t, sizeof t, "%d\n", v);
  write_file("app-visible", t);
}
/* Lipstick closes Qt windows with qt_extended_surface.close (the
 * switcher's close): the app quits ("close" file for the main process). */
static void main_es_close(void* data, struct wl_proxy* es) {
  (void)data, (void)es;
  LOG("lipstick closes the window\n");
  write_file("close", "1\n");
}
static void (*main_es_listener[])(void) = {(void (*)(void))main_es_visibility,
                                           (void (*)(void))es_set_prop, (void (*)(void))main_es_close};

/* libswapahead.so's: the window's surface, held while we name it */
static int (*with_main_surface)(void (*)(void*, void*), void*);
static void main_extend(void* surface, void* arg) {
  (void)arg;
  union wl_argument a[2];
  a[0].o = NULL;
  a[1].o = surface;
  M.es = W.marshal(M.ext, 0, &qt_extended_surface, 1, 0, a);
}

static int main_link(struct wl_display* d) {
  M.d = d;
  M.q = W.create_queue(d);
  void* wrap = W.create_wrapper(d);
  if (!M.q || !wrap)
    return 0;
  W.set_queue(wrap, M.q);
  union wl_argument a[2];
  a[0].o = NULL;
  struct wl_proxy* reg = W.marshal(wrap, 1, W.registry, 1, 0, a);
  W.add_listener(reg, reg_listener, &M.ext);
  W.roundtrip_queue(d, M.q);
  if (!M.ext) {
    LOG("no qt_surface_extension on the app's connection\n");
    return 0;
  }
  /* (between two EGL windows there is none: the next one's then) */
  for (int i = 0; i < 1000 && !with_main_surface(main_extend, NULL); i++)
    usleep(10 * 1000);
  if (!M.es) {
    LOG("the app's window went: not linked to its cover\n");
    return 0;
  }
  W.add_listener(M.es, main_es_listener, NULL);
  char ref[32];
  snprintf(ref, sizeof ref, "__winref:%d", COVER_WINID);
  struct buf b = {.n = 0};
  var_string(&b, ref);
  set_prop(M.es, "SAILFISH_COVER_WINDOW", &b);
  W.flush(d);
  LOG("window linked to its cover\n");
  return 1;
}

/* An address to lipstick, in pieces as qtwayland sends it (remaining = 1
 * while more follow); the main process gives only ASCII (percent-encoded). */
/* The schemes handed to other apps: the app's start script says which in
 * SFE_OPEN_SCHEMES (names, commas or spaces between: "mailto,tel"; empty:
 * none; read once at start, in g_schemes), or else this list (Myoni's:
 * app/main/lipstick.js OUTSIDE, kept in step; no web addresses, which a
 * browser keeps). Anything else written here is not sent. */
static const char* const default_schemes[] = {
  "mailto", "tel", "sms", "smsto", "mms", "geo", "maps", "sip", "callto", "xmpp", "matrix", "magnet",
  "webcal", "market", "spotify", "tg", "whatsapp", "signal", "sgnl", "zoommtg", "msteams", NULL};
static char g_schemes[1024];
static int g_schemes_set;

static int outside_scheme(const char* url) {
  const char* c = strchr(url, ':');
  if (!c || c == url || c - url > 16)
    return 0;
  size_t n = (size_t)(c - url);
  if (g_schemes_set) {
    for (const char* p = g_schemes; *p;) {
      while (*p == ',' || *p == ' ')
        p++;
      const char* q = p;
      while (*q && *q != ',' && *q != ' ')
        q++;
      if ((size_t)(q - p) == n && !strncasecmp(url, p, n))
        return 1;
      p = q;
    }
    return 0;
  }
  for (int i = 0; default_schemes[i]; i++)
    if (n == strlen(default_schemes[i]) && !strncasecmp(url, default_schemes[i], n))
      return 1;
  return 0;
}

static void open_url(const char* url) {
  if (!outside_scheme(url)) {
    LOG("not a scheme for other apps: not sent\n");
    return;
  }
  if (!C.wm) {
    LOG("lipstick has no qt_windowmanager: cannot open %.60s\n", url);
    return;
  }
  size_t n = strlen(url);
  char chunk[129];
  for (size_t i = 0; i < n; i += 128) {
    size_t k = n - i < 128 ? n - i : 128;
    memcpy(chunk, url + i, k);
    chunk[k] = 0;
    union wl_argument a[2];
    a[0].u = i + k < n;
    a[1].s = chunk;
    W.marshal(C.wm, 0, NULL, 1, 0, a);
  }
  W.flush(C.d);
  LOG("asked lipstick to open %.*s\n", (int)(strchr(url, ':') ? strchr(url, ':') - url : 0), url);
}

static void take_opens(void) {
  DIR* dir = opendir(g_dir);
  if (!dir)
    return;
  struct dirent* e;
  while ((e = readdir(dir))) {
    if (strncmp(e->d_name, "open-", 5) || strstr(e->d_name, ".tmp"))
      continue;
    char name[300];
    snprintf(name, sizeof name, "%s", e->d_name);
    size_t len = 0;
    char* u = read_file(name, &len);
    char p[600];
    snprintf(p, sizeof p, "%s/%s", g_dir, name);
    unlink(p);
    if (u && len > 0 && len < 16384) {
      while (len > 0 && (u[len - 1] == '\n' || u[len - 1] == '\r'))
        u[--len] = 0;
      int ok = 1;
      for (size_t i = 0; i < len; i++)
        if ((unsigned char)u[i] < 0x21 || (unsigned char)u[i] > 0x7e)
          ok = 0;
      if (ok)
        open_url(u);
    }
    free(u);
  }
  closedir(dir);
}

/* qt_extended_surface.raise on the app's window: lipstick brings it up
 * (a tapped notification) */
static void take_raise(void) {
  char p[300];
  snprintf(p, sizeof p, "%s/raise", g_dir);
  if (unlink(p) != 0 || !M.es)
    return;
  union wl_argument a[1];
  W.marshal(M.es, 3, NULL, 1, 0, a);
  W.flush(M.d);
  LOG("asked lipstick to raise the window\n");
}

/* _APP_COVER_ACTION from "actions", on both windows (lipstick reads the
 * app window's; Silica sets it on the cover's). */
static void update_actions(void) {
  size_t len = 0;
  char* t = read_file("actions", &len);
  const char* v = t ? t : "";
  if (len > 0 && v[len - 1] == '\n')
    t[--len] = 0;
  if (!strcmp(v, M.actions)) {
    free(t);
    return;
  }
  snprintf(M.actions, sizeof M.actions, "%s", v);
  free(t);
  struct buf b = {.n = 0};
  var_string(&b, M.actions);
  if (M.es) {
    set_prop(M.es, "_APP_COVER_ACTION", &b);
    W.flush(M.d);
  }
  if (C.es) {
    set_prop(C.es, "_APP_COVER_ACTION", &b);
    W.flush(C.d);
  }
}

static void* thread(void* arg) {
  (void)arg;
  void* (*main_display)(void) = NULL;
  struct wl_display* md = NULL;
  /* the window exists once hybris draws to it */
  for (int i = 0; i < 600 && !md; i++) {
    if (!main_display) {
      *(void**)&with_main_surface = dlsym(RTLD_DEFAULT, "sfe_with_main_surface");
      if (with_main_surface)
        *(void**)&main_display = dlsym(RTLD_DEFAULT, "sfe_main_display");
    }
    if (main_display)
      md = main_display();
    if (!md)
      usleep(100 * 1000);
  }
  if (!md) {
    LOG("the app's window not seen (libswapahead.so missing?): no cover\n");
    return NULL;
  }
  /* the folder shared with the main process: a real folder of this user's,
   * nobody else's to read or write (a link or anything else: no cover) */
  mkdir(g_dir, 0700);
  struct stat ds;
  if (lstat(g_dir, &ds) || !S_ISDIR(ds.st_mode) || ds.st_uid != getuid() || (ds.st_mode & 077)) {
    LOG("%s is not a private folder of ours: no cover\n", g_dir);
    return NULL;
  }
  if (!cover_connect())
    return NULL;
  if (!main_link(md))
    return NULL;
  write_file("ready", "1\n");
  take_opens(); /* any written before we were ready */

  int in = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
  if (in >= 0)
    inotify_add_watch(in, g_dir, IN_MOVED_TO | IN_CLOSE_WRITE);
  update_actions();
  for (;;) {
    W.dispatch_pending(C.d);
    W.flush(C.d);
    if (g_redraw) {
      g_redraw = 0;
      draw();
    }
    struct pollfd p[2] = {{W.get_fd(C.d), POLLIN, 0}, {in, POLLIN, 0}};
    /* The app's window's events reach our queue through Chromium's reading
     * of its connection: looked at 5 times a second */
    int r = poll(p, in >= 0 ? 2 : 1, 200);
    if (r < 0 && errno != EINTR)
      break;
    if (p[0].revents & (POLLERR | POLLHUP)) {
      LOG("lipstick closed the cover connection\n");
      break;
    }
    if (p[0].revents & POLLIN && W.dispatch(C.d) < 0)
      break;
    if (M.d && W.dispatch_queue_pending)
      W.dispatch_queue_pending(M.d, M.q);
    if (in >= 0 && (p[1].revents & POLLIN)) {
      char ev[4096];
      int pics = 0, acts = 0, opens = 0, raise = 0;
      ssize_t n;
      while ((n = read(in, ev, sizeof ev)) > 0) {
        for (char* q = ev; q < ev + n;) {
          struct inotify_event* e = (struct inotify_event*)q;
          if (e->len && !strcmp(e->name, "cover.bin"))
            pics = 1;
          if (e->len && !strcmp(e->name, "actions"))
            acts = 1;
          if (e->len && !strncmp(e->name, "open-", 5))
            opens = 1;
          if (e->len && !strcmp(e->name, "raise"))
            raise = 1;
          q += sizeof *e + e->len;
        }
      }
      if (acts)
        update_actions();
      if (pics)
        draw();
      if (opens)
        take_opens();
      if (raise)
        take_raise();
    }
  }
  return NULL;
}

__attribute__((constructor)) static void init(void) {
  const char* e = getenv("SFE_COVER");
  if (e && *e == '0')
    return;
  /* only the app's browser process: no --type= argument */
  char cmd[4096];
  int fd = open("/proc/self/cmdline", O_RDONLY | O_CLOEXEC);
  if (fd < 0)
    return;
  ssize_t n = read(fd, cmd, sizeof cmd - 1);
  close(fd);
  if (n <= 0)
    return;
  cmd[n] = 0;
  for (char* p = cmd; p < cmd + n; p += strlen(p) + 1)
    if (!strncmp(p, "--type=", 7))
      return;
  /* the app's Electron binary itself ($SFE_EXE from the runtime's start
   * script, or electron on a PC), not the other programs that inherit
   * LD_PRELOAD (sfoshelper, crashpad) */
  const char* base = strrchr(cmd, '/');
  base = base ? base + 1 : cmd;
  const char* exe = getenv("SFE_EXE");
  if (strcmp(base, exe && *exe ? exe : "electron") && strcmp(base, "electron"))
    return;
  const char* rt = getenv("XDG_RUNTIME_DIR");
  snprintf(g_dir, sizeof g_dir, "%s/sfe-cover-%d", rt && *rt ? rt : "/tmp", (int)getpid());
  /* here, before the app's threads (a getenv beside a setenv is unsafe) */
  const char* sch = getenv("SFE_OPEN_SCHEMES");
  if (sch) {
    g_schemes_set = 1;
    if (strlen(sch) < sizeof g_schemes)
      strcpy(g_schemes, sch);
    else
      LOG("SFE_OPEN_SCHEMES too long: no links to other apps\n");
  }
  if (!load()) {
    LOG("libwayland-client not usable: no cover\n");
    return;
  }
  ext_types[0] = &qt_extended_surface;
  ext_types[1] = W.surface;
  pthread_t t;
  pthread_attr_t at;
  pthread_attr_init(&at);
  pthread_attr_setdetachstate(&at, PTHREAD_CREATE_DETACHED);
  if (pthread_create(&t, &at, thread, NULL) == 0)
    pthread_setname_np(t, "cover");
  pthread_attr_destroy(&at);
}
