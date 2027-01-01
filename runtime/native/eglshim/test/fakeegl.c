// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* a stand-in for hybris's libEGL: records swaps and intervals */
#include <EGL/egl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
static EGLSurface cur;
int fake_interval = 1, fake_interval_calls, fake_swaps;
EGLDisplay eglGetDisplay(EGLNativeDisplayType n) { (void)n; return (EGLDisplay)0x1000; }
EGLBoolean eglInitialize(EGLDisplay d, EGLint* a, EGLint* b) { (void)d; if (a) *a = 1; if (b) *b = 5; return EGL_TRUE; }
const char* eglQueryString(EGLDisplay d, EGLint n) { (void)d; (void)n; return ""; }
__eglMustCastToProperFunctionPointerType eglGetProcAddress(const char* n) { (void)n; return NULL; }
EGLContext eglCreateContext(EGLDisplay d, EGLConfig c, EGLContext s, const EGLint* a) { (void)d; (void)c; (void)s; (void)a; return (EGLContext)0x2000; }
extern int fake_roundtrips __attribute__((weak));
int fake_first_window = -1; /* roundtrips done by the first window */
EGLSurface eglCreateWindowSurface(EGLDisplay d, EGLConfig c, EGLNativeWindowType w, const EGLint* a) { (void)d; (void)c; (void)w; (void)a; static long n = 0x3000; if (fake_first_window < 0) fake_first_window = &fake_roundtrips ? fake_roundtrips : 0; return (EGLSurface)(n += 0x100); }
EGLBoolean eglMakeCurrent(EGLDisplay d, EGLSurface dr, EGLSurface rd, EGLContext c) { (void)d; (void)rd; (void)c; cur = dr; return EGL_TRUE; }
EGLSurface eglGetCurrentSurface(EGLint w) { (void)w; return cur; }
EGLint eglGetError(void) { return EGL_SUCCESS; }
EGLBoolean eglSwapInterval(EGLDisplay d, EGLint i) { (void)d; fake_interval = i; fake_interval_calls++; return EGL_TRUE; }
EGLBoolean eglSwapBuffers(EGLDisplay d, EGLSurface s) {
  (void)d; (void)s; fake_swaps++;
  struct timespec ts = {0, 2000000};
  if (getenv("FAKE_HZ")) { /* as hybris: back at the screen's next beat */
    double beat = 1e9 / atof(getenv("FAKE_HZ"));
    clock_gettime(CLOCK_MONOTONIC, &ts);
    double t = (ceil((ts.tv_sec * 1e9 + ts.tv_nsec + 2e6) / beat)) * beat;
    ts.tv_sec = (time_t)(t / 1e9); ts.tv_nsec = (long)(t - ts.tv_sec * 1e9);
    clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, NULL);
  } else {
    nanosleep(&ts, NULL);
  }
  extern void fake_commit(void) __attribute__((weak));
  if (fake_commit) fake_commit();
  return EGL_TRUE;
}
EGLBoolean eglDestroySurface(EGLDisplay d, EGLSurface s) { (void)d; (void)s; return EGL_TRUE; }
EGLBoolean eglSurfaceAttrib(EGLDisplay d, EGLSurface s, EGLint a, EGLint v) { (void)d; (void)s; (void)a; (void)v; return EGL_TRUE; }
