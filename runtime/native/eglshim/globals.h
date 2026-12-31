// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* globals.h -- all of lipstick's globals before hybris makes a window.
 * hybris asks for them in eglInitialize, on a queue of its own, and looks
 * for android_wlegl in the first eglCreateWindowSurface after dispatching
 * that queue ONCE. Chromium's UI thread reads the same connection: when it
 * has read only the first of them by then, hybris goes on without
 * android_wlegl and crashes at the first buffer (found by Firefish, its
 * patch 0010). After a roundtrip, even on another queue, everything asked
 * for before it is in hybris's queue. */
#ifndef EGLSHIM_GLOBALS_H
#define EGLSHIM_GLOBALS_H
#include <dlfcn.h>

/* 1: done; 0: no libwayland-client or the connection failed (hybris then
 * finds out for itself, as before) */
static int wayland_globals(void* display) {
  void* lib = display ? dlopen("libwayland-client.so.0", RTLD_NOW | RTLD_NOLOAD) : NULL;
  if (!lib)
    return 0;
  void* (*create)(void*);
  int (*roundtrip)(void*, void*);
  void (*destroy)(void*);
  *(void**)&create = dlsym(lib, "wl_display_create_queue");
  *(void**)&roundtrip = dlsym(lib, "wl_display_roundtrip_queue");
  *(void**)&destroy = dlsym(lib, "wl_event_queue_destroy");
  int ok = 0;
  void* q = create && roundtrip && destroy ? create(display) : NULL;
  if (q) {
    ok = roundtrip(display, q) >= 0;
    destroy(q);
  }
  dlclose(lib); /* only the reference NOLOAD took */
  return ok;
}
#endif
