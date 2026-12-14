// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* camtest.c -- myoni-camtest: the phone's cameras through
 * libmyonicam-gecko.so, without the browser. Lists them, captures a few
 * seconds from each at the size nearest 1280x720, and writes one frame per
 * camera, turned upright and in colour at half size, to
 * ~/myoni-camera-<n>.ppm (to check which way up it is and its colours).
 *   myoni-camtest [seconds] */
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include "source.h"

static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static int frames, want_shot, angle;
static uint8_t *shot;
static int shot_w, shot_h;

static double now(void)
{
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec + t.tv_nsec / 1e9;
}

static void on_frame(void *ctx, const struct cam_frame *f)
{
  (void)ctx;
  pthread_mutex_lock(&mu);
  frames++;
  const int take = want_shot && frames == 10;
  pthread_mutex_unlock(&mu);
  if (!take)
    return;
  const int t = angle == 90 || angle == 270;
  const int w = t ? f->h : f->w, h = t ? f->w : f->h;
  uint8_t *i420 = malloc((size_t)w * h * 3 / 2);
  const double t0 = now();
  cam_to_i420(f, angle, i420, w, h);
  printf("  frame %dx%d, ystride %d, cstride %d, chroma step %d, Cb %s Cr; turned in %.1f ms\n",
         f->w, f->h, f->ystride, f->cstride, f->step, f->cb < f->cr ? "before" : "after", (now() - t0) * 1000);
  pthread_mutex_lock(&mu);
  shot = i420;
  shot_w = w;
  shot_h = h;
  pthread_mutex_unlock(&mu);
}

static void write_ppm(const char *path, const uint8_t *i420, int w, int h)
{
  FILE *o = fopen(path, "wb");
  if (!o) {
    perror(path);
    return;
  }
  const int ow = w / 2, oh = h / 2;
  const uint8_t *u = i420 + (size_t)w * h, *v = u + (size_t)(w / 2) * (h / 2);
  fprintf(o, "P6\n%d %d\n255\n", ow, oh);
  for (int r = 0; r < oh; r++)
    for (int c = 0; c < ow; c++) {
      const int Y = i420[(size_t)r * 2 * w + c * 2] - 16, U = u[(size_t)r * (w / 2) + c] - 128,
                V = v[(size_t)r * (w / 2) + c] - 128;
      int rgb[3] = { (298 * Y + 409 * V + 128) >> 8, (298 * Y - 100 * U - 208 * V + 128) >> 8,
                     (298 * Y + 516 * U + 128) >> 8 };
      unsigned char px[3];
      for (int k = 0; k < 3; k++)
        px[k] = (unsigned char)(rgb[k] < 0 ? 0 : rgb[k] > 255 ? 255 : rgb[k]);
      fwrite(px, 1, 3, o);
    }
  fclose(o);
}

int main(int argc, char **argv)
{
  const int secs = argc > 1 ? atoi(argv[1]) : 3;
  const struct cam_source *s = myonicam_gecko();
  const int n = s->count();
  printf("%d camera(s)\n", n);
  for (int i = 0; i < n; i++) {
    int facing = 0;
    if (s->info(i, &facing, &angle) < 0)
      continue;
    struct cam_cap caps[64];
    const int m = s->caps(i, caps, 64);
    printf("camera %d: %s, mounted at %d, %d size(s):", i, facing == CAM_REAR ? "back" : "front", angle, m);
    int best = -1;
    for (int k = 0; k < m; k++) {
      printf(" %dx%d@%d", caps[k].w, caps[k].h, caps[k].fps);
      const long d = labs((long)caps[k].w * caps[k].h - 1280L * 720);
      if (best < 0 || d < labs((long)caps[best].w * caps[best].h - 1280L * 720) ||
          (d == labs((long)caps[best].w * caps[best].h - 1280L * 720) && caps[k].fps > caps[best].fps))
        best = k;
    }
    printf("\n");
    if (best < 0)
      continue;
    frames = 0;
    want_shot = 1;
    shot = NULL;
    const double t0 = now();
    if (s->start(i, &caps[best], on_frame, NULL) < 0) {
      printf("  can't start at %dx%d@%d\n", caps[best].w, caps[best].h, caps[best].fps);
      continue;
    }
    sleep((unsigned)secs);
    s->stop(i);
    const double dt = now() - t0;
    printf("  %d frames in %.1f s at %dx%d@%d: %.1f fps\n", frames, dt, caps[best].w, caps[best].h,
           caps[best].fps, frames / dt);
    if (shot) {
      char path[512];
      snprintf(path, sizeof path, "%s/myoni-camera-%d.ppm", getenv("HOME") ? getenv("HOME") : ".", i);
      write_ppm(path, shot, shot_w, shot_h);
      printf("  turned frame: %s (%dx%d at half size)\n", path, shot_w, shot_h);
      free(shot);
    }
  }
  return 0;
}
