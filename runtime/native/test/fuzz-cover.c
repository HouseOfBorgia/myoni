// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// fuzz-cover.c -- libsfecover (preload/cover.c): the files it reads (the
// cover picture, button actions, addresses for other apps, raise), filled
// with random and crafted bytes, with a stand-in for lipstick's Wayland
// calls. For ASan/UBSan. argv[1]: an empty folder.
#include "../preload/cover.c"
#include <time.h>

static unsigned seed = 4242;
static unsigned rnd(void) { return (unsigned)rand_r(&seed); }
static int sent;
static int other, wm;   // stand-ins for lipstick's objects
static struct wl_proxy* f_marshal(struct wl_proxy* p, uint32_t op, const struct wl_interface* i, uint32_t v, uint32_t f, union wl_argument* a) {
  (void)i, (void)v, (void)f;
  if (p == (struct wl_proxy*)&wm && op == 0) sent += (int)strlen(a[1].s);   // open_url's pieces: read them
  return (struct wl_proxy*)&other;
}
static int f_flush(struct wl_display* d) { (void)d; return 0; }
static int f_add(struct wl_proxy* p, void (**l)(void), void* d) { (void)p, (void)l, (void)d; return 0; }
static uint32_t f_ver(struct wl_proxy* p) { (void)p; return 1; }

static void put(const char* name, const void* d, size_t n) {
  char p[600];
  snprintf(p, sizeof p, "%s/%s", g_dir, name);
  FILE* f = fopen(p, "w");
  if (!f) { perror(p); exit(1); }
  fwrite(d, 1, n, f);
  fclose(f);
}

int main(int argc, char** argv) {
  snprintf(g_dir, sizeof g_dir, "%s", argv[1]);
  W.marshal = f_marshal, W.flush = f_flush, W.add_listener = f_add, W.get_version = f_ver;
  C.shm = C.surface = C.es = M.es = (struct wl_proxy*)&other;
  C.wm = (struct wl_proxy*)&wm;
  static unsigned char b[200000];
  const time_t end = time(NULL) + 30;
  long n = 0;
  if (!freopen("/dev/null", "w", stdout)) return 1;   // (the results go to stderr)
  for (; time(NULL) < end; n++) {
    size_t len = rnd() % 4 ? rnd() % 64 : rnd() % sizeof b;
    for (size_t i = 0; i < len; i++) b[i] = (unsigned char)(rnd() % 4 ? 32 + rnd() % 95 : rnd());
    switch (rnd() % 4) {
    case 0: {   // cover.bin: the right magic, sizes right and wrong
      if (len < 12) len = 12;
      memcpy(b, "MYCV", 4);
      int sw = rnd() % 2 ? (int)(rnd() % 300) : (int)rnd() * (rnd() % 2 ? 1 : -1);
      int sh = rnd() % 2 ? (int)(rnd() % 300) : (int)rnd();
      memcpy(b + 4, &sw, 4), memcpy(b + 8, &sh, 4);
      C.w = rnd() % 3 ? (int)(rnd() % 600) : (int)rnd() - (int)rnd();
      C.h = rnd() % 3 ? (int)(rnd() % 600) : (int)rnd();
      if (C.w > 700 && C.w <= 4096) C.w = 700;   // (big covers are slow, not interesting)
      if (C.h > 700 && C.h <= 4096) C.h = 700;
      put("cover.bin", b, len);
      draw();
      break;
    }
    case 1: put("actions", b, len); update_actions(); break;
    case 2: {   // an address for another app, sometimes of an allowed scheme
      if (rnd() % 2) { const char* s[] = {"mailto:", "tel:", "sms:", "geo:", "javascript:", "file:"}; const char* x = s[rnd() % 6]; size_t l = strlen(x); if (len < l) len = l; memcpy(b, x, l); for (size_t i = l; i < len; i++) if (b[i] < 0x21 || b[i] > 0x7e) b[i] = 'a'; }
      char name[64];
      snprintf(name, sizeof name, "open-%u%s", rnd(), rnd() % 20 ? "" : ".tmp");
      put(name, b, len);
      take_opens();
      break;
    }
    default: put("raise", b, len); take_raise(); break;
    }
  }
  fprintf(stderr, "ok   cover: %ld files, %d bytes of addresses sent on\n", n, sent);
  return 0;
}
