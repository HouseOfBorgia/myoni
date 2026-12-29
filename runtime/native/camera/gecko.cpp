// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// gecko.cpp -- libsfecam-gecko.so: the phone's cameras for camera.c, through
// Jolla's gecko-camera (libgeckocamera.so.0, LGPL-2.1+, the library the
// Sailfish browser uses for WebRTC; its droid plugin drives droidmedia). The
// library is loaded at run time; geckocamera.h is its public header
// (sailfishos/gecko-camera 3c0cc92). Loaded only in Chromium's video capture
// process, or by sfe-camtest.
#include "geckocamera.h"
#include "source.h"

#include <dlfcn.h>
#include <stdio.h>

#include <condition_variable>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

using namespace gecko::camera;

namespace {

CameraManager *mgr;
std::vector<CameraInfo> infos;

struct Running : CameraListener {
  std::shared_ptr<Camera> cam;
  cam_frame_cb cb = nullptr;
  void *ctx = nullptr;
  std::mutex mu;
  std::condition_variable idle;
  int busy = 0;
  bool stopping = false;
  unsigned long frames = 0;

  void onCameraFrame(std::shared_ptr<GraphicBuffer> buffer) override
  {
    {
      std::lock_guard<std::mutex> g(mu);
      if (stopping || !cb)
        return;
      busy++;
    }
    std::shared_ptr<const YCbCrFrame> f = buffer ? buffer->mapYCbCr() : nullptr;
    if (f && f->y && f->cb && f->cr) {
      cam_frame cf = { f->y, f->cb, f->cr, f->yStride, f->cStride, f->chromaStep ? f->chromaStep : 1,
                       f->width, f->height };
      if (frames++ == 0)
        fprintf(stderr, "[cam] gecko: first frame %dx%d ystride %d cstride %d step %d\n",
                cf.w, cf.h, cf.ystride, cf.cstride, cf.step);
      cb(ctx, &cf);
    }
    std::lock_guard<std::mutex> g(mu);
    if (--busy == 0)
      idle.notify_all();
  }

  void onCameraError(std::string e) override
  {
    fprintf(stderr, "[cam] gecko: camera error %s\n", e.c_str());
  }
};

// start() and stop() come from any thread of the app's; list guards running
// and retired (never held while waiting for a callback to end)
std::mutex list;
std::vector<std::unique_ptr<Running>> running;
// stopped ones are kept: a frame callback just starting on the camera's
// thread may still reach its listener (a few hundred bytes each)
std::vector<std::unique_ptr<Running>> retired;

bool load()
{
  if (mgr)
    return true;
  // global: its plugins (libgeckocamera-droid.so) don't link to it but use
  // its symbols (operator<< for LogLevel), as in the Sailfish browser, which
  // links it
  void *h = dlopen("libgeckocamera.so.0", RTLD_NOW | RTLD_GLOBAL);
  if (!h)
    h = dlopen("libgeckocamera.so", RTLD_NOW | RTLD_GLOBAL);
  if (!h) {
    fprintf(stderr, "[cam] gecko: %s\n", dlerror());
    return false;
  }
  auto get = reinterpret_cast<CameraManager *(*)()>(dlsym(h, "gecko_camera_manager"));
  mgr = get ? get() : nullptr;
  if (!mgr) {
    fprintf(stderr, "[cam] gecko: no camera manager\n");
    return false;
  }
  const int n = mgr->getNumberOfCameras();
  for (int i = 0; i < n; i++) {
    CameraInfo info;
    if (mgr->getCameraInfo(i, info))
      infos.push_back(info);
  }
  running.resize(infos.size());
  fprintf(stderr, "[cam] gecko: %zu camera(s)\n", infos.size());
  for (const CameraInfo &i : infos)
    fprintf(stderr, "[cam] gecko:   %s \"%s\" (%s) %s, mounted at %u\n", i.id.c_str(), i.name.c_str(),
            i.provider.c_str(), i.facing == GECKO_CAMERA_FACING_FRONT ? "front" : "rear", i.mountAngle);
  return true;
}

int count()
{
  return load() ? (int)infos.size() : 0;
}

int info(int i, int *facing, int *angle)
{
  if (!load() || i < 0 || i >= (int)infos.size())
    return -1;
  *facing = infos[i].facing == GECKO_CAMERA_FACING_FRONT ? CAM_FRONT : CAM_REAR;
  *angle = (int)(infos[i].mountAngle % 360);
  return 0;
}

int caps(int i, cam_cap *out, int max)
{
  if (!load() || i < 0 || i >= (int)infos.size())
    return 0;
  std::vector<CameraCapability> cs;
  if (!mgr->queryCapabilities(infos[i].id, cs))
    return 0;
  int n = 0;
  for (const CameraCapability &c : cs) {
    if (n == max)
      break;
    out[n++] = { (int)c.width, (int)c.height, (int)c.fps };
  }
  return n;
}

// No more frames to the callback, and none in it any more.
void finish(Running &r)
{
  std::unique_lock<std::mutex> g(r.mu);
  r.stopping = true;
  r.idle.wait(g, [&] { return r.busy == 0; });
}

int start(int i, const cam_cap *cap, cam_frame_cb cb, void *ctx)
{
  if (!load() || i < 0 || i >= (int)infos.size())
    return -1;
  std::lock_guard<std::mutex> l(list);
  if (running[i])
    return -1;
  std::unique_ptr<Running> r(new Running);
  if (!mgr->openCamera(infos[i].id, r->cam) || !r->cam) {
    fprintf(stderr, "[cam] gecko: can't open %s\n", infos[i].id.c_str());
    return -1;
  }
  r->cb = cb;
  r->ctx = ctx;
  r->cam->setListener(r.get());
  CameraCapability c;
  c.width = cap->w;
  c.height = cap->h;
  c.fps = cap->fps;
  if (!r->cam->startCapture(c)) {
    fprintf(stderr, "[cam] gecko: can't start %s at %dx%d@%d\n", infos[i].id.c_str(), cap->w, cap->h, cap->fps);
    // a frame may be on its way all the same: as in stop()
    finish(*r);
    r->cam->setListener(nullptr);
    r->cam.reset();
    retired.push_back(std::move(r));
    return -1;
  }
  fprintf(stderr, "[cam] gecko: %s started at %dx%d@%d\n", infos[i].id.c_str(), cap->w, cap->h, cap->fps);
  running[i] = std::move(r);
  return 0;
}

void stop(int i)
{
  std::unique_ptr<Running> r;
  {
    std::lock_guard<std::mutex> l(list);
    if (i < 0 || i >= (int)running.size() || !running[i])
      return;
    r = std::move(running[i]);
  }
  finish(*r);
  r->cam->stopCapture();
  r->cam->setListener(nullptr);
  fprintf(stderr, "[cam] gecko: %s stopped after %lu frames\n", infos[i].id.c_str(), r->frames);
  r->cam.reset();
  std::lock_guard<std::mutex> l(list);
  retired.push_back(std::move(r));
}

const cam_source source = { "gecko-camera", count, info, caps, start, stop };

}  // namespace

extern "C" __attribute__((visibility("default"))) const cam_source *sfecam_gecko(void)
{
  return &source;
}
