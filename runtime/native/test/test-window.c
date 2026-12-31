// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// test-window.c -- the app's window and its cover (preload/swapahead.c's
// sfe_with_main_surface, preload/cover.c's main_link) while the EGL window is
// made anew all the time, as Chromium did on a phone it couldn't draw on
// (issue #3): hybris's wrapper of the surface is gone a moment later, and
// naming it ends the connection. One thread is hybris, another the cover's;
// the other end of the connection is a small lipstick (built from this file
// with -DLIPSTICK: the two sides' headers don't go together).
#ifdef LIPSTICK
#include <pthread.h>
#include <wayland-server.h>

static void surf_destroy(struct wl_client* c, struct wl_resource* r) { (void)c; wl_resource_destroy(r); }
static void surf_attach(struct wl_client* c, struct wl_resource* r, struct wl_resource* b, int32_t x, int32_t y) { (void)c, (void)r, (void)b, (void)x, (void)y; }
static const struct wl_surface_interface surf = {.destroy = surf_destroy, .attach = surf_attach};
static void comp_surface(struct wl_client* c, struct wl_resource* r, uint32_t id) {
  wl_resource_set_implementation(wl_resource_create(c, &wl_surface_interface, wl_resource_get_version(r), id), &surf, NULL, NULL);
}
static const struct wl_compositor_interface comp = {.create_surface = comp_surface};
static void comp_bind(struct wl_client* c, void* d, uint32_t v, uint32_t id) {
  (void)d;
  wl_resource_set_implementation(wl_resource_create(c, &wl_compositor_interface, (int)v, id), &comp, NULL, NULL);
}

int linked;   // get_extended_surface requests that named the app's surface
static const struct wl_message es_req[] = {{"update_generic_property", "sa", (const struct wl_interface*[]){NULL, NULL}}};
static const struct wl_interface es_if = {"qt_extended_surface", 1, 1, es_req, 0, NULL};
static void es_prop(struct wl_client* c, struct wl_resource* r, const char* n, struct wl_array* v) { (void)c, (void)r, (void)n, (void)v; }
static void (*const es_impl[])(void) = {(void (*)(void))es_prop};
static const struct wl_interface* ext_t[] = {&es_if, &wl_surface_interface};
static const struct wl_message ext_req[] = {{"get_extended_surface", "no", ext_t}};
static const struct wl_interface ext_if = {"qt_surface_extension", 1, 1, ext_req, 0, NULL};
static void ext_get(struct wl_client* c, struct wl_resource* r, uint32_t id, struct wl_resource* s) {
  (void)r;
  if (wl_resource_get_id(s))
    __atomic_add_fetch(&linked, 1, __ATOMIC_RELAXED);
  wl_resource_set_implementation(wl_resource_create(c, &es_if, 1, id), es_impl, NULL, NULL);
}
static void (*const ext_impl[])(void) = {(void (*)(void))ext_get};
static void ext_bind(struct wl_client* c, void* d, uint32_t v, uint32_t id) {
  (void)d, (void)v;
  wl_resource_set_implementation(wl_resource_create(c, &ext_if, 1, id), ext_impl, NULL, NULL);
}
static void* serve(void* d) { wl_display_run(d); return NULL; }
void lipstick(int fd) {
  struct wl_display* d = wl_display_create();
  wl_display_init_shm(d);
  wl_global_create(d, &wl_compositor_interface, 3, NULL, comp_bind);
  wl_global_create(d, &ext_if, 1, NULL, ext_bind);
  wl_client_create(d, fd);
  pthread_t t;
  pthread_create(&t, NULL, serve, d);
}
#else
#include "../preload/cover.c"
#include <sys/socket.h>

void lipstick(int fd);
extern int linked;
struct wl_proxy* wl_proxy_marshal_flags(struct wl_proxy*, uint32_t, const struct wl_interface*, uint32_t, uint32_t, ...);
void wl_proxy_wrapper_destroy(void*);
void* wl_proxy_create_wrapper(void*);
struct wl_display* wl_display_connect_to_fd(int);
int wl_display_get_error(struct wl_display*);
uint32_t wl_proxy_get_id(struct wl_proxy*);

static struct wl_proxy *surface, *other, *buffer;
static volatile int stop;
static long windows;
static void* hybris(void* arg) {
  (void)arg;
  unsigned seed = 7;
  while (!stop) {
    struct wl_proxy* w = wl_proxy_create_wrapper(surface);
    wl_proxy_marshal_flags(w, 1, NULL, 1, 0, buffer, 0, 0);
    if (rand_r(&seed) % 2)
      usleep(rand_r(&seed) % 300);
    wl_proxy_wrapper_destroy(w);
    wl_proxy_marshal_flags(other, 1, NULL, 1, 0, buffer, 0, 0);   // (not the app's window)
    windows++;
  }
  return NULL;
}
static void same(void* s, void* arg) { *(int*)arg = wl_proxy_get_id((struct wl_proxy*)s) == wl_proxy_get_id(surface); }

int main(void) {
  int sv[2];
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, sv))
    return 1;
  lipstick(sv[0]);
  if (!load())
    return 1;
  ext_types[0] = &qt_extended_surface;
  ext_types[1] = W.surface;
  *(void**)&with_main_surface = dlsym(RTLD_DEFAULT, "sfe_with_main_surface");
  struct wl_display* d = wl_display_connect_to_fd(sv[1]);
  C.d = d;
  union wl_argument a[6] = {{0}};
  struct wl_proxy* reg = W.marshal((struct wl_proxy*)d, 1, W.registry, 1, 0, a);
  W.add_listener(reg, reg_listener, &C);
  W.roundtrip(d);
  a[0].o = NULL;
  surface = W.marshal(C.compositor, 0, W.surface, 1, 0, a);
  a[0].o = NULL;
  other = W.marshal(C.compositor, 0, W.surface, 1, 0, a);
  int fd = memfd_create("b", MFD_CLOEXEC);
  if (ftruncate(fd, 64))
    return 1;
  a[0].o = NULL, a[1].h = fd, a[2].i = 64;
  struct wl_proxy* pool = W.marshal(C.shm, 0, W.shm_pool, 1, 0, a);
  a[0].o = NULL, a[1].i = 0, a[2].i = 4, a[3].i = 4, a[4].i = 16, a[5].u = 0;
  buffer = W.marshal(pool, 0, W.buffer, 1, 0, a);
  W.roundtrip(d);

  pthread_t t;
  pthread_create(&t, NULL, hybris, NULL);
  int n = 0, right = 1;
  for (; n < 1500; n++) {
    memset(&M, 0, sizeof M);
    if (!main_link(d) || W.roundtrip_queue(d, M.q) < 0 || wl_display_get_error(d))
      break;
    int ok = 1;
    with_main_surface(same, &ok);
    right &= ok;
  }
  stop = 1;
  pthread_join(t, NULL);
  int err = wl_display_get_error(d);
  printf("%s the window linked to its cover %d of 1500 times while it was made anew %ld times (lipstick saw %d; connection error %d; always the app's own surface: %s)\n",
         n == 1500 && linked == 1500 && !err && right ? "ok  " : "FAIL", n, windows, linked, err, right ? "yes" : "no");
  return !(n == 1500 && linked == 1500 && !err && right);
}
#endif
