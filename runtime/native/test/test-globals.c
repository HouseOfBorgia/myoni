// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// test-globals.c -- eglshim's globals.h: hybris's way of finding
// android_wlegl (its eglInitialize and CreateWindow, copied) while another
// thread reads the connection and lipstick's globals come one by one.
// "without": the same without our roundtrip, which has to miss it.
#define _GNU_SOURCE
#include <poll.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
#include <wayland-client.h>
#include "../eglshim/globals.h"

// ---- lipstick: get_registry and sync, answered by hand, a message at a time
static uint32_t put(uint32_t* b, uint32_t obj, uint32_t op, const uint32_t* a, int n) {
  b[0] = obj, b[1] = (uint32_t)(8 + n * 4) << 16 | op;
  memcpy(b + 2, a, (size_t)n * 4);
  return (uint32_t)(8 + n * 4);
}
static void slow(int fd, const uint32_t* b, uint32_t n) {
  usleep(300);
  if (send(fd, b, n, MSG_NOSIGNAL) != (ssize_t)n) return;
}
static void* lipstick(void* p) {
  int fd = *(int*)p;
  static const char* names[] = {"wl_compositor", "wl_shm", "wl_seat", "wl_output", "android_wlegl"};
  uint32_t in[1024], b[64], a[32];
  for (;;) {
    ssize_t n = read(fd, in, sizeof in);
    if (n <= 0) break;
    for (uint32_t* m = in; (char*)m < (char*)in + n; m += (m[1] >> 16) / 4) {
      uint32_t op = m[1] & 0xffff, id = m[2];
      if (m[0] != 1) continue;
      if (op == 1)   // get_registry
        for (uint32_t i = 0; i < 5; i++) {
          uint32_t l = (uint32_t)strlen(names[i]) + 1, w = (l + 3) / 4;
          memset(a, 0, sizeof a);
          a[0] = i + 1, a[1] = l, memcpy(a + 2, names[i], l), a[2 + w] = 1;
          slow(fd, b, put(b, id, 0, a, (int)(3 + w)));
        }
      else if (op == 0) {   // sync: done, delete_id
        a[0] = 1; slow(fd, b, put(b, id, 0, a, 1));
        a[0] = id; slow(fd, b, put(b, 1, 1, a, 1));
      }
    }
  }
  return NULL;
}

// ---- Chromium's UI thread: reads the connection
static volatile int stop;
static void* ui(void* p) {
  struct wl_display* d = p;
  while (!stop) {
    while (wl_display_prepare_read(d)) wl_display_dispatch_pending(d);
    wl_display_flush(d);
    struct pollfd f = {wl_display_get_fd(d), POLLIN, 0};
    if (poll(&f, 1, 5) > 0) wl_display_read_events(d); else wl_display_cancel_read(d);
  }
  return NULL;
}

// ---- hybris
static int wlegl;
static void global(void* d, struct wl_registry* r, uint32_t n, const char* i, uint32_t v) {
  (void)d, (void)r, (void)n, (void)v;
  if (!strcmp(i, "android_wlegl")) wlegl = 1;
}
static void gone(void* d, struct wl_registry* r, uint32_t n) { (void)d, (void)r, (void)n; }
static const struct wl_registry_listener rl = {global, gone};
static int found(int ours) {
  int sv[2], got = 0;
  if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, sv)) return -1;
  pthread_t l, u;
  pthread_create(&l, NULL, lipstick, &sv[0]);
  struct wl_display* d = wl_display_connect_to_fd(sv[1]);
  stop = 0, wlegl = 0;
  pthread_create(&u, NULL, ui, d);
  struct wl_event_queue* q = wl_display_create_queue(d);   // eglInitialize
  struct wl_display* w = wl_proxy_create_wrapper(d);
  wl_proxy_set_queue((struct wl_proxy*)w, q);
  struct wl_registry* r = wl_display_get_registry(w);
  wl_registry_add_listener(r, &rl, NULL);
  int ok = !ours || wayland_globals(d);
  wl_display_dispatch_queue(d, q);                         // CreateWindow, once
  got = ok && wlegl;
  stop = 1;
  pthread_join(u, NULL);
  wl_registry_destroy(r);
  wl_proxy_wrapper_destroy(w);
  wl_event_queue_destroy(q);
  wl_display_disconnect(d);
  shutdown(sv[0], SHUT_RDWR);
  pthread_join(l, NULL);
  close(sv[0]);
  return got;
}
int main(void) {
  int with = 0, without = 0;
  for (int i = 0; i < 300; i++) with += found(1), without += found(0);
  int ok = with == 300 && without < 300;
  printf("%s android_wlegl there for hybris in %d of 300 starts (%d without the roundtrip)\n", ok ? "ok  " : "FAIL", with, without);
  return !ok;
}
