// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// fuzz-camera.c -- libsfecam (camera/camera.c) with the test pattern camera:
// random V4L2 requests with random contents, half of them shaped to get far,
// mapped buffers read, devices closed while others use them. For ASan/UBSan.
#include "../camera/camera.c"

static unsigned rnd(unsigned *s) { return (unsigned)rand_r(s); }

static const unsigned REQS[] = { VIDIOC_QUERYCAP, VIDIOC_ENUM_FMT, VIDIOC_ENUM_FRAMESIZES, VIDIOC_ENUM_FRAMEINTERVALS,
  VIDIOC_G_FMT, VIDIOC_TRY_FMT, VIDIOC_S_FMT, VIDIOC_G_PARM, VIDIOC_S_PARM, VIDIOC_REQBUFS, VIDIOC_QUERYBUF, VIDIOC_QBUF,
  VIDIOC_DQBUF, VIDIOC_STREAMON, VIDIOC_STREAMOFF, VIDIOC_G_INPUT, VIDIOC_S_INPUT, VIDIOC_ENUMINPUT, VIDIOC_QUERYCTRL };

static void request(struct dev *d, unsigned *s) {
  union { uint32_t w[128]; struct v4l2_format f; struct v4l2_buffer b; struct v4l2_requestbuffers r;
          struct v4l2_frmsizeenum z; struct v4l2_frmivalenum iv; struct v4l2_streamparm p; int i; } a;
  const unsigned req = REQS[rnd(s) % (sizeof REQS / sizeof REQS[0])];
  const int shaped = rnd(s) % 4;
  for (int i = 0; i < 128; i++)
    a.w[i] = rnd(s) % 3 ? rnd(s) % 5 : rnd(s) * (rnd(s) % 2 ? 1u : 0xffffffffu);
  if (shaped) {
    if (req == VIDIOC_REQBUFS) { a.r.type = V4L2_BUF_TYPE_VIDEO_CAPTURE; a.r.memory = V4L2_MEMORY_MMAP; a.r.count = rnd(s) % 3 ? rnd(s) % 10 : rnd(s); }
    else if (req == VIDIOC_S_FMT || req == VIDIOC_TRY_FMT) { a.f.type = V4L2_BUF_TYPE_VIDEO_CAPTURE; a.f.fmt.pix.width = rnd(s) % 2 ? rnd(s) % 2000 : rnd(s) * 3u; a.f.fmt.pix.height = rnd(s) % 2 ? rnd(s) % 2000 : rnd(s) * 3u; }
    else if (req == VIDIOC_QBUF || req == VIDIOC_QUERYBUF || req == VIDIOC_DQBUF) { a.b.type = V4L2_BUF_TYPE_VIDEO_CAPTURE; a.b.memory = V4L2_MEMORY_MMAP; a.b.index = rnd(s) % 3 ? rnd(s) % 8 : rnd(s); }
    else if (req == VIDIOC_STREAMON || req == VIDIOC_STREAMOFF) a.i = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    else if (req == VIDIOC_S_PARM || req == VIDIOC_G_PARM) { a.p.type = V4L2_BUF_TYPE_VIDEO_CAPTURE; a.p.parm.capture.timeperframe.numerator = rnd(s) % 3; a.p.parm.capture.timeperframe.denominator = rnd(s); }
    else if (req == VIDIOC_ENUM_FRAMESIZES) a.z.pixel_format = V4L2_PIX_FMT_YUV420;
    else if (req == VIDIOC_ENUM_FRAMEINTERVALS) { a.iv.pixel_format = V4L2_PIX_FMT_YUV420; a.iv.width = rnd(s) % 2 ? 640 : 480; a.iv.height = rnd(s) % 2 ? 480 : 640; }
  }
  const int r = fake_ioctl(d, req, &a);
  // what a caller does with a buffer it is told of: maps it and reads it all
  if (!r && (req == VIDIOC_QUERYBUF || req == VIDIOC_DQBUF) && rnd(s) % 4 == 0) {
    int mine;
    void *p = map_common(d->fd, a.b.m.offset, &mine);
    if (mine && p != MAP_FAILED) {
      unsigned char sum = 0;
      for (size_t i = 0; i < a.b.length; i += 97) sum ^= ((unsigned char *)p)[i];
      if (sum == 1) putchar(0);
      if (rnd(s) % 2) munmap(p, a.b.length);
    }
  }
}

int main(void) {
  setenv("SFE_CAM", "pattern", 1);
  active = 1;
  find_cameras();
  if (ncams != 2) { puts("FAIL no pattern cameras"); return 1; }
  unsigned s = 12345;
  time_t end = time(NULL) + 40;
  int fds[MAXDEV] = {0}, n = 0, opens = 0;
  long ops = 0, streamed = 0;
  for (int i = 0; i < MAXDEV; i++) fds[i] = -1;
  while (time(NULL) < end) {
    const int k = rnd(&s) % MAXDEV;
    if (fds[k] < 0) { fds[k] = fake_open((int)(rnd(&s) % 2)); if (fds[k] >= 0) opens++; continue; }
    if (rnd(&s) % 3000 == 0) { close(fds[k]); fds[k] = -1; continue; }
    struct dev *d = dev_get(fds[k]);
    if (!d) { printf("FAIL device lost\n"); return 1; }
    request(d, &s);
    streamed += d->streaming;
    dev_put(d);
    if (++ops % 500 == 0) usleep(20000);   // frames arrive meanwhile
  }
  for (int i = 0; i < MAXDEV; i++) if (fds[i] >= 0) close(fds[i]);
  printf("ok   camera: %ld requests, %d opens, %ld while streaming\n", ops, opens, streamed);
  return n;
}
