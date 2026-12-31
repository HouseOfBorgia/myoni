// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* a stand-in for libwayland-client: frame callbacks "done" ~11 ms after the commit */
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
struct wl_interface { const char* name; };
const struct wl_interface wl_callback_interface = {"wl_callback"};
struct cb { void (**listener)(void); void* data; int committed; double due; struct cb* next; int live; };
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t cv = PTHREAD_COND_INITIALIZER;
static struct cb* pending;
int fake_frames_requested, fake_callbacks_done, fake_wrappers, fake_wrappers_destroyed;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
void* wl_display_create_queue(void* d) { (void)d; return malloc(8); }
int fake_roundtrips, fake_queues_gone;
int wl_display_roundtrip_queue(void* d, void* q) { (void)d; (void)q; fake_roundtrips++; return 0; }
void wl_event_queue_destroy(void* q) { fake_queues_gone++; free(q); }
void* wl_proxy_create_wrapper(void* p) { (void)p; fake_wrappers++; return malloc(8); }
void wl_proxy_wrapper_destroy(void* p) { fake_wrappers_destroyed++; free(p); }
void wl_proxy_set_queue(void* p, void* q) { (void)p; (void)q; }
void* wl_proxy_marshal_constructor(void* p, uint32_t op, const struct wl_interface* i, ...) {
  (void)p; if (op != 3 || i != &wl_callback_interface) { fprintf(stderr, "FAKEWL bad request %u\n", op); abort(); }
  struct cb* c = calloc(1, sizeof *c); c->live = 1;
  pthread_mutex_lock(&mu); c->next = pending; pending = c; fake_frames_requested++; pthread_mutex_unlock(&mu);
  return c;
}
int wl_proxy_add_listener(void* p, void (**l)(void), void* data) { struct cb* c = p; c->listener = l; c->data = data; return 0; }
void wl_proxy_destroy(void* p) { struct cb* c = p; c->live = 0; }
/* the real swap's commit: callbacks asked so far get due */
void fake_commit(void) {
  pthread_mutex_lock(&mu);
  for (struct cb* c = pending; c; c = c->next) if (!c->committed) { c->committed = 1; c->due = now() + 11.1; }
  pthread_cond_broadcast(&cv); pthread_mutex_unlock(&mu);
}
int wl_display_dispatch_queue(void* d, void* q) {
  (void)d; (void)q;
  for (;;) {
    pthread_mutex_lock(&mu);
    struct cb** pp = &pending; struct cb* fire = NULL;
    for (; *pp; pp = &(*pp)->next) if ((*pp)->committed && (*pp)->due <= now()) { fire = *pp; *pp = fire->next; break; }
    pthread_mutex_unlock(&mu);
    if (fire) {
      ((void (*)(void*, void*, uint32_t))fire->listener[0])(fire->data, fire, 0);
      __atomic_add_fetch(&fake_callbacks_done, 1, __ATOMIC_RELAXED);
      return 1;
    }
    usleep(500);
  }
}
