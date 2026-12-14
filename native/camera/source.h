// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* source.h -- a camera source for libmyonicam.so (camera.c): the phone's
 * cameras through gecko-camera (gecko.cpp, libmyonicam-gecko.so), or a test
 * pattern on the PC (camera.c). Plain C, so the C++ side stays in its own
 * library, loaded only where Chromium captures. */
#ifndef MYONICAM_SOURCE_H
#define MYONICAM_SOURCE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum { CAM_FRONT = 0, CAM_REAR = 1 };

struct cam_cap { int w, h, fps; };          /* as the sensor gives them (landscape) */

/* A frame: Y, Cb and Cr planes; chroma at half size, step 1 (planar) or
 * 2 (interleaved, NV12/NV21). Valid only during the callback. */
struct cam_frame {
  const uint8_t *y, *cb, *cr;
  int ystride, cstride, step;
  int w, h;
};

typedef void (*cam_frame_cb)(void *ctx, const struct cam_frame *f);

struct cam_source {
  const char *name;
  int (*count)(void);
  /* facing CAM_FRONT/CAM_REAR; angle: turn the picture this far clockwise to stand it up */
  int (*info)(int i, int *facing, int *angle);
  int (*caps)(int i, struct cam_cap *caps, int max);
  int (*start)(int i, const struct cam_cap *cap, cam_frame_cb cb, void *ctx);
  void (*stop)(int i);   /* returns once no callback runs any more */
};

/* libmyonicam-gecko.so's entry point */
const struct cam_source *myonicam_gecko(void);

#ifdef __cplusplus
}
#endif

/* Turn a plane (step: bytes between pixels across the source) clockwise by
 * angle into dst (dw x dh, packed); 16x16 tiles keep the source in cache. */
static inline void cam_turn_plane(const uint8_t *s, int ss, int step, int sw, int sh,
                                  uint8_t *d, int dw, int dh, int angle)
{
  for (int by = 0; by < dh; by += 16) {
    const int ey = by + 16 < dh ? by + 16 : dh;
    for (int bx = 0; bx < dw; bx += 16) {
      const int ex = bx + 16 < dw ? bx + 16 : dw;
      for (int r = by; r < ey; r++) {
        long x, y, delta;
        switch (angle) {
        case 90:  x = r;          y = sh - 1 - bx; delta = -(long)ss;  break;
        case 270: x = sw - 1 - r; y = bx;          delta = ss;         break;
        case 180: x = sw - 1 - bx; y = sh - 1 - r; delta = -(long)step; break;
        default:  x = bx;         y = r;           delta = step;       break;
        }
        const uint8_t *p = s + y * ss + x * step;
        uint8_t *o = d + (long)r * dw;
        for (int c = bx; c < ex; c++, p += delta)
          o[c] = *p;
      }
    }
  }
}

/* A frame turned into I420 (dw x dh: the frame's size, swapped for 90/270). */
static inline void cam_to_i420(const struct cam_frame *f, int angle, uint8_t *dst, int dw, int dh)
{
  uint8_t *u = dst + (long)dw * dh, *v = u + (long)(dw / 2) * (dh / 2);
  cam_turn_plane(f->y, f->ystride, 1, f->w, f->h, dst, dw, dh, angle);
  cam_turn_plane(f->cb, f->cstride, f->step, f->w / 2, f->h / 2, u, dw / 2, dh / 2, angle);
  cam_turn_plane(f->cr, f->cstride, f->step, f->w / 2, f->h / 2, v, dw / 2, dh / 2, angle);
}

#endif
