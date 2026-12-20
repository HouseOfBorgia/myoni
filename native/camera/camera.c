// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* camera.c -- libmyonicam.so: the phone's cameras for Chromium, preloaded
 * (myoni.sh), active only in Chromium's video capture service process
 * (unsandboxed: --service-sandbox-type=none).
 *
 * Chromium on Linux captures through V4L2: it lists /dev/video*, opens one,
 * asks it a fixed set of ioctls, maps its buffers and polls it for frames
 * (media/capture/video/linux). The phone's cameras are only reachable
 * through droidmedia, so this library answers those calls itself for made-up
 * devices: /dev/video90 the back camera, /dev/video91 the front one (Chromium
 * lists them in that order; their names say which). A device is an eventfd:
 * poll() works as is, readable while frames wait. Frames come from a
 * source.h source -- gecko-camera (libmyonicam-gecko.so) on the phone, a
 * test pattern on the PC (MYONI_CAM=pattern) -- turned upright (the
 * sensor's mounting angle) into I420. Chromium's own /dev/video* nodes
 * (the phone's video codecs) are hidden from it here.
 *
 * MYONI_CAM: unset = gecko-camera, "pattern" = the test pattern, "off". */
#define _GNU_SOURCE
#include <dirent.h>
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/videodev2.h>
#include <pthread.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/sysmacros.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

#include "source.h"

#define EXPORT __attribute__((visibility("default")))
#define MAXCAM 4
#define MAXCAPS 24
#define NBUF_MAX 8
#define MAXDEV 16

static int active;                   /* this is the capture service, cameras on */
static const struct cam_source *src;
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t unused = PTHREAD_COND_INITIALIZER;  /* a closing device's last user left */
/* finding the cameras: its own lock, re-entrant (loading gecko-camera and
 * droidmedia may come back through these hooks on the same thread) */
static pthread_mutex_t find_mu = PTHREAD_RECURSIVE_MUTEX_INITIALIZER_NP;

struct cam {
  char path[24], name[32];
  int si;                            /* the source's index */
  int facing, angle;
  int ncaps;
  struct cam_cap caps[MAXCAPS];      /* the source's, sensor-oriented */
};
static struct cam cams[MAXCAM];
static int ncams = -1;               /* -1: not looked yet */

enum { B_APP, B_QUEUED, B_FILLING, B_DONE };
struct buf {
  uint8_t *p;
  int state, mapped;
  uint32_t used, seq;
  struct timeval ts;
};
struct dev {
  int fd, cam;
  int w, h, fps, capi;               /* the format set: turned size, the source cap used */
  int nbuf;
  size_t len;                        /* each buffer, page-rounded */
  struct buf b[NBUF_MAX];
  int done[NBUF_MAX], ndone;
  int streaming;
  uint32_t seq;
  unsigned long dropped;
  int refs, closing;                 /* calls using it now (under mu); close() waits for them */
};
static struct dev *devs[MAXDEV];

/* buffers still mapped by Chromium when their device closed */
static struct { uint8_t *p; size_t len; } orphans[MAXDEV * NBUF_MAX];

#define REAL(ret, name, args) \
  static ret (*real_##name) args; \
  if (!real_##name) real_##name = (ret (*) args)dlsym(RTLD_NEXT, #name)

static void say(const char *fmt, ...)
{
  char line[256];
  va_list ap;
  va_start(ap, fmt);
  vsnprintf(line, sizeof line, fmt, ap);
  va_end(ap);
  fprintf(stderr, "[cam] %s\n", line);
}

/* ------------------------------------------------------------- pattern */

static struct {
  pthread_t th;
  int run, cam;
  struct cam_cap cap;
  cam_frame_cb cb;
  void *ctx;
} pat[2];

static int pat_count(void) { return 2; }
static int pat_info(int i, int *facing, int *angle)
{
  *facing = i == 0 ? CAM_REAR : CAM_FRONT;
  *angle = i == 0 ? 90 : 270;
  return 0;
}
static int pat_caps(int i, struct cam_cap *c, int max)
{
  (void)i;
  const struct cam_cap all[] = { { 640, 480, 30 }, { 1280, 720, 30 } };
  int n = 0;
  for (; n < 2 && n < max; n++)
    c[n] = all[n];
  return n;
}
/* Landscape, as a sensor: a grey ramp moving along x, a white block in the
 * scene's top left corner, so a turned frame shows which way is up. Android's
 * mounting angle: turn the sensor's picture this far clockwise to stand it
 * up; the scene's top left is then the sensor's bottom left at 90 (back
 * cameras), its top right at 270 (front ones). */
static void *pat_run(void *arg)
{
  const int i = (int)(long)arg;
  const int w = pat[i].cap.w, h = pat[i].cap.h;
  uint8_t *y = malloc((size_t)w * h), *c = malloc((size_t)w * h / 2);
  for (unsigned t = 0; __atomic_load_n(&pat[i].run, __ATOMIC_ACQUIRE); t++) {
    for (int r = 0; r < h; r++)
      for (int x = 0; x < w; x++)
        y[(size_t)r * w + x] = (uint8_t)((x + t * 4) & 0xff) / 2 + 32;
    const int bx = i == 0 ? 0 : w - w / 5, by = i == 0 ? h - h / 5 : 0;
    for (int r = by; r < by + h / 5; r++)
      memset(y + (size_t)r * w + bx, 235, (size_t)w / 5);
    memset(c, 128, (size_t)w * h / 2);
    struct cam_frame f = { y, c, c + 1, w, w, 2, w, h };
    pat[i].cb(pat[i].ctx, &f);
    usleep(1000000 / (pat[i].cap.fps > 0 ? pat[i].cap.fps : 30));
  }
  free(y);
  free(c);
  return NULL;
}
static int pat_start(int i, const struct cam_cap *cap, cam_frame_cb cb, void *ctx)
{
  if (pat[i].run)
    return -1;
  pat[i].cap = *cap;
  pat[i].cb = cb;
  pat[i].ctx = ctx;
  pat[i].run = 1;
  return pthread_create(&pat[i].th, NULL, pat_run, (void *)(long)i) ? -1 : 0;
}
static void pat_stop(int i)
{
  if (!pat[i].run)
    return;
  __atomic_store_n(&pat[i].run, 0, __ATOMIC_RELEASE);
  pthread_join(pat[i].th, NULL);
}
static const struct cam_source pattern = { "pattern", pat_count, pat_info, pat_caps, pat_start, pat_stop };

/* ------------------------------------------------------------- cameras */

static const struct cam_source *load_gecko(void)
{
  Dl_info di;
  char path[512];
  if (!dladdr((void *)load_gecko, &di) || !di.dli_fname)
    return NULL;
  snprintf(path, sizeof path, "%s", di.dli_fname);
  char *slash = strrchr(path, '/');
  if (!slash)
    return NULL;
  snprintf(slash + 1, sizeof path - (size_t)(slash + 1 - path), "libmyonicam-gecko.so");
  void *h = dlopen(path, RTLD_NOW | RTLD_LOCAL);
  if (!h) {
    say("no camera source: %s", dlerror());
    return NULL;
  }
  const struct cam_source *(*get)(void) = (const struct cam_source *(*)(void))dlsym(h, "myonicam_gecko");
  return get ? get() : NULL;
}

static void find_locked(void);

/* The cameras, looked up once (when Chromium first lists /dev): the back
 * one first, then the front one. */
static void find_cameras(void)
{
  if (__atomic_load_n(&ncams, __ATOMIC_ACQUIRE) >= 0)
    return;
  pthread_mutex_lock(&find_mu);
  if (ncams < 0)
    find_locked();
  pthread_mutex_unlock(&find_mu);
}

static void find_locked(void)
{
  struct cam found[MAXCAM];
  int nfound = 0;
  __atomic_store_n(&ncams, 0, __ATOMIC_RELEASE);   /* a call from inside the lookup sees none yet */
  const char *mode = getenv("MYONI_CAM");
  src = mode && !strcmp(mode, "pattern") ? &pattern : load_gecko();
  if (!src)
    return;
  const int n = src->count();
  for (int pass = 0; pass < 2; pass++) {
    for (int i = 0; i < n && nfound < MAXCAM; i++) {
      struct cam c = { 0 };
      if (src->info(i, &c.facing, &c.angle) < 0)
        continue;
      if ((pass == 0) != (c.facing == CAM_REAR))
        continue;
      /* sizes Chromium can use: even, up to 1920 wide */
      struct cam_cap all[64];
      const int m = src->caps(i, all, 64);
      for (int k = 0; k < m && c.ncaps < MAXCAPS; k++)
        if (all[k].w > 0 && all[k].h > 0 && all[k].w <= 1920 && all[k].h <= 1920 &&
            !(all[k].w & 1) && !(all[k].h & 1) && all[k].fps > 0)
          c.caps[c.ncaps++] = all[k];
      if (!c.ncaps)
        continue;
      c.si = i;
      c.angle = ((c.angle % 360) + 360) % 360 / 90 * 90;
      snprintf(c.path, sizeof c.path, "/dev/video%d", 90 + nfound);
      /* the phone has a second back camera: "Back camera 2" */
      int same = 1;
      for (int k = 0; k < nfound; k++)
        same += found[k].facing == c.facing;
      if (same > 1)
        snprintf(c.name, sizeof c.name, "%s %d", c.facing == CAM_REAR ? "Back camera" : "Front camera", same);
      else
        snprintf(c.name, sizeof c.name, "%s", c.facing == CAM_REAR ? "Back camera" : "Front camera");
      found[nfound++] = c;
      say("%s: %s, mounted at %d, %d size(s) from %s", c.path, c.name, c.angle, c.ncaps, src->name);
    }
  }
  memcpy(cams, found, sizeof found[0] * (size_t)nfound);
  __atomic_store_n(&ncams, nfound, __ATOMIC_RELEASE);
}

static int cam_of_path(const char *path)
{
  if (!active || !path || strncmp(path, "/dev/video9", 11))
    return -1;
  find_cameras();
  pthread_mutex_lock(&mu);
  int r = -1;
  for (int i = 0; i < ncams; i++)
    if (!strcmp(path, cams[i].path))
      r = i;
  pthread_mutex_unlock(&mu);
  return r;
}

static int turned(int angle) { return angle == 90 || angle == 270; }
static void out_size(const struct cam *c, int k, int *w, int *h)
{
  *w = turned(c->angle) ? c->caps[k].h : c->caps[k].w;
  *h = turned(c->angle) ? c->caps[k].w : c->caps[k].h;
}

/* ------------------------------------------------------------- devices */

/* The device of an fd, held until dev_put: a close() on another thread
 * waits for it before freeing the device. A closing one is not found. */
static struct dev *dev_get(int fd)
{
  if (!active || fd < 0)
    return NULL;
  struct dev *d = NULL;
  pthread_mutex_lock(&mu);
  for (int i = 0; i < MAXDEV; i++)
    if (devs[i] && devs[i]->fd == fd && !devs[i]->closing) {
      d = devs[i];
      d->refs++;
      break;
    }
  pthread_mutex_unlock(&mu);
  return d;
}

static void dev_put(struct dev *d)
{
  pthread_mutex_lock(&mu);
  if (--d->refs == 0 && d->closing)
    pthread_cond_broadcast(&unused);
  pthread_mutex_unlock(&mu);
}

static void on_frame(void *ctx, const struct cam_frame *f)
{
  struct dev *d = ctx;
  const struct cam *c = &cams[d->cam];
  const int fw = turned(c->angle) ? f->h : f->w, fh = turned(c->angle) ? f->w : f->h;
  pthread_mutex_lock(&mu);
  if (!d->streaming) {
    pthread_mutex_unlock(&mu);
    return;
  }
  if (fw != d->w || fh != d->h) {
    if (d->dropped++ == 0)
      say("%s: frames are %dx%d, not %dx%d: dropped", c->path, f->w, f->h, d->w, d->h);
    pthread_mutex_unlock(&mu);
    return;
  }
  int bi = -1;
  for (int i = 0; i < d->nbuf; i++)
    if (d->b[i].state == B_QUEUED) {
      bi = i;
      break;
    }
  if (bi < 0) {
    d->dropped++;
    pthread_mutex_unlock(&mu);
    return;
  }
  d->b[bi].state = B_FILLING;
  pthread_mutex_unlock(&mu);

  cam_to_i420(f, c->angle, d->b[bi].p, d->w, d->h);

  pthread_mutex_lock(&mu);
  if (d->streaming && d->b[bi].state == B_FILLING) {
    d->b[bi].state = B_DONE;
    d->b[bi].used = (uint32_t)((size_t)d->w * d->h * 3 / 2);
    d->b[bi].seq = d->seq++;
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    d->b[bi].ts.tv_sec = ts.tv_sec;
    d->b[bi].ts.tv_usec = ts.tv_nsec / 1000;
    d->done[d->ndone++] = bi;
    uint64_t one = 1;
    if (write(d->fd, &one, sizeof one) < 0) { /* full: can't be */ }
  } else if (d->b[bi].state == B_FILLING) {
    d->b[bi].state = B_APP;
  }
  pthread_mutex_unlock(&mu);
}

static int fake_open(int cam)
{
  const int fd = eventfd(0, EFD_CLOEXEC | EFD_NONBLOCK | EFD_SEMAPHORE);
  if (fd < 0)
    return -1;
  struct dev *d = calloc(1, sizeof *d);
  if (!d) {
    close(fd);
    errno = ENOMEM;
    return -1;
  }
  d->fd = fd;
  d->cam = cam;
  /* the first size until S_FMT */
  out_size(&cams[cam], 0, &d->w, &d->h);
  d->fps = cams[cam].caps[0].fps;
  pthread_mutex_lock(&mu);
  int slot = -1;
  for (int i = 0; i < MAXDEV; i++)
    if (!devs[i]) {
      slot = i;
      break;
    }
  if (slot >= 0)
    devs[slot] = d;
  pthread_mutex_unlock(&mu);
  if (slot < 0) {
    close(fd);
    free(d);
    errno = EBUSY;
    return -1;
  }
  return fd;
}

static void stop_stream(struct dev *d)
{
  pthread_mutex_lock(&mu);
  const int was = d->streaming;
  d->streaming = 0;
  pthread_mutex_unlock(&mu);
  if (was) {
    src->stop(cams[d->cam].si);
    say("%s: stopped (%u frames, %lu dropped)", cams[d->cam].path, d->seq, d->dropped);
  }
  pthread_mutex_lock(&mu);
  /* STREAMOFF: every buffer leaves the queues */
  for (int i = 0; i < d->nbuf; i++)
    d->b[i].state = B_APP;
  d->ndone = 0;
  uint64_t v;
  while (read(d->fd, &v, sizeof v) > 0) {}
  pthread_mutex_unlock(&mu);
}

static void free_buffers(struct dev *d)
{
  REAL(int, munmap, (void *, size_t));
  for (int i = 0; i < d->nbuf; i++) {
    if (!d->b[i].p)
      continue;
    if (d->b[i].mapped) {
      for (size_t k = 0; k < sizeof orphans / sizeof orphans[0]; k++)
        if (!orphans[k].p) {
          orphans[k].p = d->b[i].p;
          orphans[k].len = d->len;
          break;
        }
    } else {
      real_munmap(d->b[i].p, d->len);
    }
    d->b[i].p = NULL;
  }
  d->nbuf = 0;
}

/* the closest size (by area, then fps) of the camera's, in output orientation */
static int pick_cap(const struct cam *c, int w, int h)
{
  int best = 0;
  long bd = -1;
  for (int k = 0; k < c->ncaps; k++) {
    int ow, oh;
    out_size(c, k, &ow, &oh);
    const long dd = labs((long)ow * oh - (long)w * h) + labs(ow - w) + labs(oh - h);
    if (bd < 0 || dd < bd || (dd == bd && c->caps[k].fps > c->caps[best].fps)) {
      bd = dd;
      best = k;
    }
  }
  return best;
}

static void fill_pix(struct v4l2_pix_format *p, int w, int h)
{
  memset(p, 0, sizeof *p);
  p->width = (uint32_t)w;
  p->height = (uint32_t)h;
  p->pixelformat = V4L2_PIX_FMT_YUV420;
  p->field = V4L2_FIELD_NONE;
  p->bytesperline = (uint32_t)w;
  p->sizeimage = (uint32_t)((size_t)w * h * 3 / 2);
  p->colorspace = V4L2_COLORSPACE_JPEG;
}

static int fail(int e)
{
  errno = e;
  return -1;
}

static int fake_ioctl(struct dev *d, unsigned int req, void *arg)
{
  struct cam *c = &cams[d->cam];
  switch (req) {
  case VIDIOC_QUERYCAP: {
    struct v4l2_capability *q = arg;
    memset(q, 0, sizeof *q);
    snprintf((char *)q->driver, sizeof q->driver, "myoni");
    snprintf((char *)q->card, sizeof q->card, "%s", c->name);
    snprintf((char *)q->bus_info, sizeof q->bus_info, "platform:myoni-camera-%d", d->cam);
    q->version = 0x050a00;
    q->device_caps = V4L2_CAP_VIDEO_CAPTURE | V4L2_CAP_STREAMING;
    q->capabilities = q->device_caps | V4L2_CAP_DEVICE_CAPS;
    return 0;
  }
  case VIDIOC_ENUM_FMT: {
    struct v4l2_fmtdesc *f = arg;
    if (f->type != V4L2_BUF_TYPE_VIDEO_CAPTURE || f->index != 0)
      return fail(EINVAL);
    const uint32_t idx = f->index, type = f->type;
    memset(f, 0, sizeof *f);
    f->index = idx;
    f->type = type;
    f->pixelformat = V4L2_PIX_FMT_YUV420;
    snprintf((char *)f->description, sizeof f->description, "Planar YUV 4:2:0");
    return 0;
  }
  case VIDIOC_ENUM_FRAMESIZES: {
    struct v4l2_frmsizeenum *s = arg;
    if (s->pixel_format != V4L2_PIX_FMT_YUV420 || s->index >= (uint32_t)c->ncaps)
      return fail(EINVAL);
    /* each size once (the caps may repeat a size at several rates) */
    int n = -1;
    for (int k = 0; k < c->ncaps; k++) {
      int dup = 0;
      for (int j = 0; j < k; j++)
        if (c->caps[j].w == c->caps[k].w && c->caps[j].h == c->caps[k].h)
          dup = 1;
      if (!dup && ++n == (int)s->index) {
        int w, h;
        out_size(c, k, &w, &h);
        s->type = V4L2_FRMSIZE_TYPE_DISCRETE;
        s->discrete.width = (uint32_t)w;
        s->discrete.height = (uint32_t)h;
        return 0;
      }
    }
    return fail(EINVAL);
  }
  case VIDIOC_ENUM_FRAMEINTERVALS: {
    struct v4l2_frmivalenum *iv = arg;
    if (iv->pixel_format != V4L2_PIX_FMT_YUV420)
      return fail(EINVAL);
    int n = -1;
    for (int k = 0; k < c->ncaps; k++) {
      int w, h;
      out_size(c, k, &w, &h);
      if ((uint32_t)w != iv->width || (uint32_t)h != iv->height)
        continue;
      if (++n == (int)iv->index) {
        iv->type = V4L2_FRMIVAL_TYPE_DISCRETE;
        iv->discrete.numerator = 1;
        iv->discrete.denominator = (uint32_t)c->caps[k].fps;
        return 0;
      }
    }
    return fail(EINVAL);
  }
  case VIDIOC_G_FMT: {
    struct v4l2_format *f = arg;
    if (f->type != V4L2_BUF_TYPE_VIDEO_CAPTURE)
      return fail(EINVAL);
    fill_pix(&f->fmt.pix, d->w, d->h);
    return 0;
  }
  case VIDIOC_TRY_FMT:
  case VIDIOC_S_FMT: {
    struct v4l2_format *f = arg;
    if (f->type != V4L2_BUF_TYPE_VIDEO_CAPTURE)
      return fail(EINVAL);
    if (req == VIDIOC_S_FMT && (d->streaming || d->nbuf))
      return fail(EBUSY);
    const int k = pick_cap(c, (int)f->fmt.pix.width, (int)f->fmt.pix.height);
    int w, h;
    out_size(c, k, &w, &h);
    fill_pix(&f->fmt.pix, w, h);
    if (req == VIDIOC_S_FMT) {
      d->w = w;
      d->h = h;
      d->capi = k;
      d->fps = c->caps[k].fps;
      say("%s: %dx%d (the camera's %dx%d@%d)", c->path, w, h, c->caps[k].w, c->caps[k].h, c->caps[k].fps);
    }
    return 0;
  }
  case VIDIOC_G_PARM:
  case VIDIOC_S_PARM: {
    struct v4l2_streamparm *p = arg;
    if (p->type != V4L2_BUF_TYPE_VIDEO_CAPTURE)
      return fail(EINVAL);
    if (req == VIDIOC_S_PARM && p->parm.capture.timeperframe.numerator && p->parm.capture.timeperframe.denominator) {
      /* the same size at the nearest rate */
      const int want = (int)(p->parm.capture.timeperframe.denominator / p->parm.capture.timeperframe.numerator);
      int best = d->capi;
      for (int k = 0; k < c->ncaps; k++)
        if (c->caps[k].w == c->caps[d->capi].w && c->caps[k].h == c->caps[d->capi].h &&
            abs(c->caps[k].fps - want) < abs(c->caps[best].fps - want))
          best = k;
      d->capi = best;
      d->fps = c->caps[best].fps;
    }
    memset(&p->parm.capture, 0, sizeof p->parm.capture);
    p->parm.capture.capability = V4L2_CAP_TIMEPERFRAME;
    p->parm.capture.timeperframe.numerator = 1;
    p->parm.capture.timeperframe.denominator = (uint32_t)d->fps;
    p->parm.capture.readbuffers = 0;
    return 0;
  }
  case VIDIOC_REQBUFS: {
    struct v4l2_requestbuffers *r = arg;
    if (r->type != V4L2_BUF_TYPE_VIDEO_CAPTURE || r->memory != V4L2_MEMORY_MMAP)
      return fail(EINVAL);
    if (d->streaming)
      return fail(EBUSY);
    pthread_mutex_lock(&mu);
    free_buffers(d);
    pthread_mutex_unlock(&mu);
    if (r->count == 0)
      return 0;
    REAL(void *, mmap, (void *, size_t, int, int, int, off_t));
    const long page = sysconf(_SC_PAGESIZE);
    const size_t size = (size_t)d->w * d->h * 3 / 2;
    d->len = (size + (size_t)page - 1) / (size_t)page * (size_t)page;
    int n = r->count < 2 ? 2 : r->count > NBUF_MAX ? NBUF_MAX : (int)r->count;
    for (int i = 0; i < n; i++) {
      void *p = real_mmap(NULL, d->len, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
      if (p == MAP_FAILED) {
        n = i;
        break;
      }
      memset(&d->b[i], 0, sizeof d->b[i]);
      d->b[i].p = p;
      d->b[i].state = B_APP;
    }
    d->nbuf = n;
    r->count = (uint32_t)n;
#ifdef V4L2_BUF_CAP_SUPPORTS_MMAP
    r->capabilities = V4L2_BUF_CAP_SUPPORTS_MMAP;
#endif
    return n ? 0 : fail(ENOMEM);
  }
  case VIDIOC_QUERYBUF:
  case VIDIOC_QBUF:
  case VIDIOC_DQBUF: {
    struct v4l2_buffer *b = arg;
    if (b->type != V4L2_BUF_TYPE_VIDEO_CAPTURE || b->memory != V4L2_MEMORY_MMAP)
      return fail(EINVAL);
    pthread_mutex_lock(&mu);
    int i = (int)b->index;
    if (req == VIDIOC_DQBUF) {
      if (!d->ndone) {
        pthread_mutex_unlock(&mu);
        return fail(d->streaming ? EAGAIN : EINVAL);
      }
      i = d->done[0];
      memmove(d->done, d->done + 1, sizeof d->done[0] * (size_t)--d->ndone);
      uint64_t v;
      if (read(d->fd, &v, sizeof v) < 0) { /* counted with done: can't be */ }
      d->b[i].state = B_APP;
    } else if (i < 0 || i >= d->nbuf) {
      pthread_mutex_unlock(&mu);
      return fail(EINVAL);
    } else if (req == VIDIOC_QBUF) {
      if (d->b[i].state != B_APP) {
        pthread_mutex_unlock(&mu);
        return fail(EINVAL);
      }
      d->b[i].state = B_QUEUED;
    }
    const struct buf *x = &d->b[i];
    memset(b, 0, sizeof *b);
    b->index = (uint32_t)i;
    b->type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
    b->memory = V4L2_MEMORY_MMAP;
    b->length = (uint32_t)d->len;
    b->m.offset = (uint32_t)((size_t)i * d->len);
    b->field = V4L2_FIELD_NONE;
    b->flags = V4L2_BUF_FLAG_TIMESTAMP_MONOTONIC | (x->mapped ? V4L2_BUF_FLAG_MAPPED : 0) |
               (x->state == B_QUEUED || x->state == B_FILLING ? V4L2_BUF_FLAG_QUEUED : 0) |
               (x->state == B_DONE ? V4L2_BUF_FLAG_DONE : 0);
    if (req == VIDIOC_DQBUF) {
      b->bytesused = x->used;
      b->sequence = x->seq;
      b->timestamp = x->ts;
    }
    pthread_mutex_unlock(&mu);
    return 0;
  }
  case VIDIOC_STREAMON: {
    if (*(int *)arg != V4L2_BUF_TYPE_VIDEO_CAPTURE)
      return fail(EINVAL);
    if (d->streaming)
      return 0;
    if (!d->nbuf)
      return fail(EINVAL);
    d->seq = 0;
    d->dropped = 0;
    pthread_mutex_lock(&mu);
    d->streaming = 1;
    pthread_mutex_unlock(&mu);
    struct cam_cap cap = c->caps[d->capi];
    if (src->start(cams[d->cam].si, &cap, on_frame, d) < 0) {
      pthread_mutex_lock(&mu);
      d->streaming = 0;
      pthread_mutex_unlock(&mu);
      say("%s: the camera didn't start", c->path);
      return fail(EIO);
    }
    say("%s: streaming %dx%d@%d, turned %d", c->path, d->w, d->h, d->fps, c->angle);
    return 0;
  }
  case VIDIOC_STREAMOFF:
    if (*(int *)arg != V4L2_BUF_TYPE_VIDEO_CAPTURE)
      return fail(EINVAL);
    stop_stream(d);
    return 0;
  case VIDIOC_G_INPUT:
    *(int *)arg = 0;
    return 0;
  case VIDIOC_S_INPUT:
    return *(int *)arg == 0 ? 0 : fail(EINVAL);
  case VIDIOC_ENUMINPUT: {
    struct v4l2_input *in = arg;
    if (in->index != 0)
      return fail(EINVAL);
    memset(in, 0, sizeof *in);
    snprintf((char *)in->name, sizeof in->name, "Camera");
    in->type = V4L2_INPUT_TYPE_CAMERA;
    return 0;
  }
  default:
    /* controls (focus, exposure, zoom...), events, crop: none */
    return fail(EINVAL);
  }
}

/* ------------------------------------------------------------- hooks */

EXPORT int ioctl(int fd, unsigned long req, ...)
{
  va_list ap;
  va_start(ap, req);
  void *arg = va_arg(ap, void *);
  va_end(ap);
  struct dev *d = dev_get(fd);
  if (d) {
    const int r = fake_ioctl(d, (unsigned int)req, arg);   /* Chromium passes an int: sign-extended */
    const int e = errno;
    dev_put(d);
    errno = e;
    return r;
  }
  REAL(int, ioctl, (int, unsigned long, ...));
  return real_ioctl(fd, req, arg);
}

static int open_common(const char *path, int *fd)
{
  const int cam = cam_of_path(path);
  if (cam < 0)
    return 0;
  *fd = fake_open(cam);
  return 1;
}

#define MODE_ARG(flags) \
  mode_t mode = 0; \
  if ((flags) & (O_CREAT | O_TMPFILE)) { \
    va_list ap; \
    va_start(ap, flags); \
    mode = va_arg(ap, mode_t); \
    va_end(ap); \
  }

EXPORT int open(const char *path, int flags, ...)
{
  MODE_ARG(flags);
  int fd;
  if (open_common(path, &fd))
    return fd;
  REAL(int, open, (const char *, int, ...));
  return real_open(path, flags, mode);
}
EXPORT int open64(const char *path, int flags, ...)
{
  MODE_ARG(flags);
  int fd;
  if (open_common(path, &fd))
    return fd;
  REAL(int, open64, (const char *, int, ...));
  return real_open64(path, flags, mode);
}
EXPORT int __open_2(const char *path, int flags)
{
  int fd;
  if (open_common(path, &fd))
    return fd;
  REAL(int, __open_2, (const char *, int));
  return real___open_2(path, flags);
}
EXPORT int __open64_2(const char *path, int flags)
{
  int fd;
  if (open_common(path, &fd))
    return fd;
  REAL(int, __open64_2, (const char *, int));
  return real___open64_2(path, flags);
}
EXPORT int openat(int dirfd, const char *path, int flags, ...)
{
  MODE_ARG(flags);
  int fd;
  if (path[0] == '/' && open_common(path, &fd))
    return fd;
  REAL(int, openat, (int, const char *, int, ...));
  return real_openat(dirfd, path, flags, mode);
}
EXPORT int openat64(int dirfd, const char *path, int flags, ...)
{
  MODE_ARG(flags);
  int fd;
  if (path[0] == '/' && open_common(path, &fd))
    return fd;
  REAL(int, openat64, (int, const char *, int, ...));
  return real_openat64(dirfd, path, flags, mode);
}

EXPORT int close(int fd)
{
  struct dev *d = dev_get(fd);
  if (d) {
    /* no new users from here; the ones in an ioctl or mmap finish first */
    pthread_mutex_lock(&mu);
    d->closing = 1;
    d->refs--;
    while (d->refs > 0)
      pthread_cond_wait(&unused, &mu);
    pthread_mutex_unlock(&mu);
    stop_stream(d);
    pthread_mutex_lock(&mu);
    for (int i = 0; i < MAXDEV; i++)
      if (devs[i] == d)
        devs[i] = NULL;
    free_buffers(d);
    pthread_mutex_unlock(&mu);
    free(d);
  }
  REAL(int, close, (int));
  return real_close(fd);
}

static void *map_common(int fd, off_t off, int *mine)
{
  struct dev *d = dev_get(fd);
  *mine = !!d;
  if (!d)
    return NULL;
  void *r = MAP_FAILED;
  pthread_mutex_lock(&mu);
  if (d->len) {
    const size_t i = (size_t)off / d->len;
    if ((size_t)off % d->len == 0 && i < (size_t)d->nbuf && d->b[i].p) {
      d->b[i].mapped++;
      r = d->b[i].p;
    }
  }
  if (r == MAP_FAILED)
    errno = EINVAL;
  if (--d->refs == 0 && d->closing)
    pthread_cond_broadcast(&unused);
  pthread_mutex_unlock(&mu);
  return r;
}
EXPORT void *mmap(void *addr, size_t len, int prot, int flags, int fd, off_t off)
{
  int mine;
  void *r = map_common(fd, off, &mine);
  if (mine)
    return r;
  REAL(void *, mmap, (void *, size_t, int, int, int, off_t));
  return real_mmap(addr, len, prot, flags, fd, off);
}
EXPORT void *mmap64(void *addr, size_t len, int prot, int flags, int fd, off_t off)
{
  int mine;
  void *r = map_common(fd, off, &mine);
  if (mine)
    return r;
  REAL(void *, mmap64, (void *, size_t, int, int, int, off_t));
  return real_mmap64(addr, len, prot, flags, fd, off);
}
EXPORT int munmap(void *addr, size_t len)
{
  REAL(int, munmap, (void *, size_t));
  if (active && addr) {
    pthread_mutex_lock(&mu);
    for (int k = 0; k < MAXDEV; k++)
      for (int i = 0; devs[k] && i < devs[k]->nbuf; i++)
        if (devs[k]->b[i].p == addr) {
          if (devs[k]->b[i].mapped > 0)
            devs[k]->b[i].mapped--;
          pthread_mutex_unlock(&mu);
          return 0;
        }
    for (size_t k = 0; k < sizeof orphans / sizeof orphans[0]; k++)
      if (orphans[k].p == addr) {
        const size_t l = orphans[k].len;
        orphans[k].p = NULL;
        pthread_mutex_unlock(&mu);
        return real_munmap(addr, l);
      }
    pthread_mutex_unlock(&mu);
  }
  return real_munmap(addr, len);
}

/* ---- /dev listed: the cameras added, Chromium's own video nodes left out */

static struct { DIR *d; int next; struct dirent64 e; } lists[4];

EXPORT DIR *opendir(const char *name)
{
  REAL(DIR *, opendir, (const char *));
  DIR *d = real_opendir(name);
  if (d && active && (!strcmp(name, "/dev") || !strcmp(name, "/dev/"))) {
    find_cameras();
    pthread_mutex_lock(&mu);
    for (int i = 0; i < 4; i++)
      if (!lists[i].d) {
        lists[i].d = d;
        lists[i].next = 0;
        break;
      }
    pthread_mutex_unlock(&mu);
  }
  return d;
}

static int list_of(DIR *d)
{
  if (!active)
    return -1;
  for (int i = 0; i < 4; i++)
    if (lists[i].d == d)
      return i;
  return -1;
}

EXPORT struct dirent64 *readdir64(DIR *d)
{
  REAL(struct dirent64 *, readdir64, (DIR *));
  const int l = list_of(d);
  if (l < 0)
    return real_readdir64(d);
  for (;;) {
    struct dirent64 *e = real_readdir64(d);
    if (!e)
      break;
    if (strncmp(e->d_name, "video", 5))
      return e;
  }
  if (lists[l].next >= ncams)
    return NULL;
  struct dirent64 *e = &lists[l].e;
  memset(e, 0, sizeof *e);
  e->d_ino = 900000 + (unsigned)lists[l].next;
  e->d_type = DT_CHR;
  e->d_reclen = sizeof *e;
  snprintf(e->d_name, sizeof e->d_name, "%s", cams[lists[l].next].path + 5);
  lists[l].next++;
  errno = 0;
  return e;
}
EXPORT struct dirent *readdir(DIR *d)
{
  if (list_of(d) < 0) {
    REAL(struct dirent *, readdir, (DIR *));
    return real_readdir(d);
  }
  return (struct dirent *)readdir64(d);   /* the same layout on 64-bit */
}
EXPORT int closedir(DIR *d)
{
  const int l = list_of(d);
  if (l >= 0)
    lists[l].d = NULL;
  REAL(int, closedir, (DIR *));
  return real_closedir(d);
}

/* ---- stat: the cameras are character devices */

static int fake_stat(const char *path, struct stat64 *st)
{
  const int cam = cam_of_path(path);
  if (cam < 0)
    return 0;
  memset(st, 0, sizeof *st);
  st->st_mode = S_IFCHR | 0660;
  st->st_rdev = makedev(81, 90 + cam);
  st->st_ino = 900000 + (unsigned)cam;
  st->st_nlink = 1;
  st->st_uid = getuid();
  st->st_gid = getgid();
  st->st_blksize = 4096;
  return 1;
}

EXPORT int stat64(const char *path, struct stat64 *st)
{
  if (fake_stat(path, st))
    return 0;
  REAL(int, stat64, (const char *, struct stat64 *));
  return real_stat64(path, st);
}
EXPORT int lstat64(const char *path, struct stat64 *st)
{
  if (fake_stat(path, st))
    return 0;
  REAL(int, lstat64, (const char *, struct stat64 *));
  return real_lstat64(path, st);
}
EXPORT int stat(const char *path, struct stat *st)
{
  return stat64(path, (struct stat64 *)st);
}
EXPORT int lstat(const char *path, struct stat *st)
{
  return lstat64(path, (struct stat64 *)st);
}
EXPORT int fstatat64(int dirfd, const char *path, struct stat64 *st, int flags)
{
  if (path && path[0] == '/' && fake_stat(path, st))
    return 0;
  REAL(int, fstatat64, (int, const char *, struct stat64 *, int));
  return real_fstatat64(dirfd, path, st, flags);
}
EXPORT int fstatat(int dirfd, const char *path, struct stat *st, int flags)
{
  return fstatat64(dirfd, path, (struct stat64 *)st, flags);
}
/* Electron is built against an older glibc: these are what it calls */
EXPORT int __xstat64(int ver, const char *path, struct stat64 *st)
{
  (void)ver;
  return stat64(path, st);
}
EXPORT int __lxstat64(int ver, const char *path, struct stat64 *st)
{
  (void)ver;
  return lstat64(path, st);
}
EXPORT int __fxstatat64(int ver, int dirfd, const char *path, struct stat64 *st, int flags)
{
  (void)ver;
  return fstatat64(dirfd, path, st, flags);
}
EXPORT int statx(int dirfd, const char *path, int flags, unsigned int mask, struct statx *sx)
{
  struct stat64 st;
  if (path && path[0] == '/' && fake_stat(path, &st)) {
    memset(sx, 0, sizeof *sx);
    sx->stx_mask = STATX_BASIC_STATS;
    sx->stx_mode = (uint16_t)st.st_mode;
    sx->stx_nlink = 1;
    sx->stx_uid = st.st_uid;
    sx->stx_gid = st.st_gid;
    sx->stx_ino = st.st_ino;
    sx->stx_blksize = 4096;
    sx->stx_rdev_major = major(st.st_rdev);
    sx->stx_rdev_minor = minor(st.st_rdev);
    return 0;
  }
  REAL(int, statx, (int, const char *, int, unsigned int, struct statx *));
  return real_statx(dirfd, path, flags, mask, sx);
}

/* ------------------------------------------------------------- start */

__attribute__((constructor)) static void init(void)
{
  const char *mode = getenv("MYONI_CAM");
  if (mode && !strcmp(mode, "off"))
    return;
  char cmd[4096];
  REAL(int, open, (const char *, int, ...));
  const int fd = real_open("/proc/self/cmdline", O_RDONLY | O_CLOEXEC);
  if (fd < 0)
    return;
  ssize_t n = read(fd, cmd, sizeof cmd - 1);
  REAL(int, close, (int));
  real_close(fd);
  if (n <= 0)
    return;
  cmd[n] = 0;
  for (ssize_t i = 0; i < n; i++)
    if (!cmd[i])
      cmd[i] = ' ';
  if (strstr(cmd, "--utility-sub-type=video_capture.mojom.VideoCaptureService"))
    active = 1;
}
