// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
static int fails;
#define CHECK(name, c, ...) do { int ok_ = (c); printf("%s %s", ok_ ? "ok  " : "FAIL", name); printf(" (" __VA_ARGS__); printf(")\n"); if (!ok_) fails++; } while (0)
int main(int argc, char** argv) {
  const char* mode = argc > 1 ? argv[1] : "off";
  void* wl = NULL;
  if (strcmp(mode, "nowl")) {
    wl = dlopen(getenv("FAKEWL"), RTLD_NOW | RTLD_GLOBAL);
    if (!wl) { printf("FAIL fake wayland: %s\n", dlerror()); return 1; }
  }
  void* fe = dlopen(getenv("EGLSHIM_REAL"), RTLD_NOW | RTLD_GLOBAL);   /* the same handle the shim gets */
  void* sh = dlopen(getenv("SHIM"), RTLD_NOW | RTLD_LOCAL);
  if (!fe || !sh) { printf("FAIL load: %s\n", dlerror()); return 1; }
  int* interval = dlsym(fe, "fake_interval"); int* icalls = dlsym(fe, "fake_interval_calls"); int* swaps = dlsym(fe, "fake_swaps");
  int* frames = wl ? dlsym(wl, "fake_frames_requested") : NULL; int* dones = wl ? dlsym(wl, "fake_callbacks_done") : NULL;
  int* wraps = wl ? dlsym(wl, "fake_wrappers") : NULL; int* unwraps = wl ? dlsym(wl, "fake_wrappers_destroyed") : NULL;
  EGLDisplay (*getDisplay)(EGLNativeDisplayType) = dlsym(sh, "eglGetDisplay");
  EGLSurface (*createWin)(EGLDisplay, EGLConfig, EGLNativeWindowType, const EGLint*) = dlsym(sh, "eglCreateWindowSurface");
  EGLBoolean (*makeCurrent)(EGLDisplay, EGLSurface, EGLSurface, EGLContext) = dlsym(sh, "eglMakeCurrent");
  EGLBoolean (*swapInterval)(EGLDisplay, EGLint) = dlsym(sh, "eglSwapInterval");
  EGLBoolean (*swap)(EGLDisplay, EGLSurface) = dlsym(sh, "eglSwapBuffers");
  EGLBoolean (*destroy)(EGLDisplay, EGLSurface) = dlsym(sh, "eglDestroySurface");
  static char native_display[64];
  EGLDisplay d = getDisplay((EGLNativeDisplayType)native_display);
  struct { intptr_t version; int w, h, dx, dy, aw, ah; void* priv; void* rc; void* dc; void* surface; } win = {3, 1032, 2272};
  static char wl_surface[64]; win.surface = wl_surface;
  EGLSurface s = createWin(d, NULL, (EGLNativeWindowType)&win, NULL);
  makeCurrent(d, s, s, (EGLContext)0x2000);
  swapInterval(d, 0);   /* what Chromium does */
  CHECK("Chromium's interval 0 reaches the driver", *interval == 0, "interval %d", *interval);
  for (int i = 0; i < 30; i++) swap(d, s);
  if (wl) {
    int* trips = dlsym(wl, "fake_roundtrips"); int* gone = dlsym(wl, "fake_queues_gone"); int* first = dlsym(fe, "fake_first_window");
    createWin((EGLDisplay)0x1000, NULL, (EGLNativeWindowType)0, NULL);
    CHECK("lipstick's globals asked for once, before the first window", *first == 1 && *trips == 1 && *gone == 1, "%d by the first window, %d by the second, queues gone %d", *first, *trips, *gone);
  }
  if (!strcmp(mode, "rate")) {
    /* the interval Chromium is told, before and after 5 s on the screen of FAKE_HZ */
    void* (*proc)(const char*) = dlsym(sh, "eglGetProcAddress");
    EGLBoolean (*timing)(EGLDisplay, EGLSurface, EGLint, const EGLint*, int64_t*) = proc("eglGetCompositorTimingANDROID");
    const EGLint what = EGL_COMPOSITE_INTERVAL_ANDROID;
    int64_t first = 0, then = 0, want = (int64_t)(1e9 / atof(getenv("FAKE_HZ")));
    timing(d, s, 1, &what, &first);
    for (int i = 0; i < 400; i++) swap(d, s);
    timing(d, s, 1, &what, &then);
    CHECK("the clock starts at 90 Hz", first == 11111111, "%lld ns", (long long)first);
    CHECK("... and follows the screen", llabs(then - want) < 20000, "%s Hz: %lld ns", getenv("FAKE_HZ"), (long long)then);
    printf(fails ? "SOME FAILED\n" : "ALL OK\n");
    return fails != 0;
  }
  CHECK("30 swaps done, no crash", *swaps == 30, "swaps %d", *swaps);
  if (!strcmp(mode, "off") || !strcmp(mode, "nowl")) {
    CHECK("off: interval still Chromium's 0", *interval == 0, "interval %d calls %d", *interval, *icalls);
    CHECK("off: no frame callbacks of ours", !frames || *frames == 0, "frames %d", frames ? *frames : -1);
    swapInterval(d, 1);
    for (int i = 0; i < 5; i++) swap(d, s);
    CHECK("off: Chromium's 1 passes too", *interval == 1, "interval %d", *interval);
  }
  if (!strcmp(mode, "on")) {
    CHECK("on: hybris at 0", *interval == 0, "interval %d", *interval);
    CHECK("on: a callback per swap", *frames >= 29 && *frames <= 30, "frames %d", *frames);
    usleep(50000);
    CHECK("on: callbacks came back", *dones >= 28, "done %d", *dones);
    swapInterval(d, 1);   /* Chromium changes its mind while ahead is on */
    swap(d, s);
    CHECK("on: Chromium's 1 kept back (0 stays)", *interval == 0, "interval %d", *interval);
    /* switch off through the file */
    int fd = open(getenv("EGLSHIM_AHEAD_FILE"), O_WRONLY | O_TRUNC); write(fd, "1\n", 2); close(fd);
    usleep(2100000);
    int before = *frames;
    for (int i = 0; i < 10; i++) swap(d, s);
    CHECK("switched off: Chromium's 1 back", *interval == 1, "interval %d", *interval);
    CHECK("switched off: no more callbacks of ours", *frames == before, "frames %d -> %d", before, *frames);
    fd = open(getenv("EGLSHIM_AHEAD_FILE"), O_WRONLY | O_TRUNC); write(fd, "2\n", 2); close(fd);
    usleep(2100000);
    for (int i = 0; i < 10; i++) swap(d, s);
    CHECK("switched on again: 0", *interval == 0 && *frames > before, "interval %d frames %d", *interval, *frames);
    destroy(d, s);
    CHECK("surface gone: wrapper destroyed", *unwraps == *wraps && *wraps == 1, "wrappers %d destroyed %d", *wraps, *unwraps);
  }
  printf(fails ? "SOME FAILED\n" : "ALL OK\n");
  return fails != 0;
}
