# Myoni — plan (2026-12-08)

Myoni (Finnish for muon) is a new browser for the Jolla Phone 2026, built on
prebuilt Electron instead of a Chromium build of our own. It grew out of the
Electron probe (baltic-engine `baltic/eprobe`, `baltic/cefprobe`). On a
video-free page it scrolled like CEF (89 vs 88 fps median) using less memory,
and it plays H.264/AAC/VP9/AV1 with sound.

## Starting points

- **Rule (operator, 2026-12-08):** avoid an engine rebuild for as long as we can. Features
  that seem to need Chromium changes first get a no-build attempt: a preload library, a
  fake system service, or eglshim. Camera is a nice-to-have. If it can't be done without
  a rebuild, we rethink once the basics are in place.
- **Repo:** HouseOfBorgia/myoni on GitHub, private, SSH alias `github-sfos`.

- **Engine:** Electron 45 (Chromium 156, Node 24), downloaded as-is, with codecs.
  Supported until about 2027-04-27. Electron 46 (Chromium 160) is due about 2027-01-05.
- **Kept from the probe:**
  - Chromium draws its own Wayland window.
  - The eglshim frame clock (`hz90+pl`), ANGLE on GLES, `--ui-toolkit=fallback`.
  - Generated stand-ins for GTK and the other missing libraries, plus the GTK dlopen hide.
  - The Maliit keyboard bridge (`kbd.cpp`).
  - The crash tracer.
  - The frame-stats report. Every build gets a phone run with numbers, as in the probes.
- **Security baseline:**
  - Every web page sandboxed (userns + seccomp, verified on the phone). Site isolation
    is forced on by Electron (`ShouldEnableStrictSiteIsolation() → true`).
  - `contextIsolation` on, no Node in pages, no `<webview>`.
  - Permission requests denied unless the user allows them.
  - Electron fuses: run-as-Node, `NODE_OPTIONS` and inspect off; app loaded only from an
    integrity-checked asar.
  - IPC from the UI is validated in the main process.

## Architecture

```
myoni (Electron browser process, Node)      sfoshelper (Qt5, no UI)
  tabs, history/bookmarks (node:sqlite),       Maliit keyboard bridge (kbd.cpp)
  ad blocker, downloads, permissions,    <->   Sailfish Transfers (org.nemo.transferengine)
  settings, IPC to views         JSON lines    ambience colours, file picker (portal-style),
                                               location (Qt Positioning), app grid entries
 ├─ page views: one WebContentsView per tab, sandboxed; preload = keyboard + bottom inset
 └─ bar view: one transparent WebContentsView over the page (HTML/CSS/JS), sandboxed;
    preload exposes a small, typed API (navigate, tab ops, menu actions)
```

- **One frameless window.**
  - The page view fills it. The bar view overlays the bottom edge.
  - When the keyboard is up, the window shrinks, as in the probe.
- **sfoshelper** is today's `kbdhelper` grown into the Sailfish side. It does everything
  that needs Qt or Sailfish D-Bus, so the Electron process stays free of Qt.
- **Repo layout:**
  - `app/` (main/, ui/, preload/)
  - `native/` (eglshim, stubs, crashtrace, sfoshelper)
  - `packaging/` (rpm, sailjail, desktop file)
  - `tools/` (build.sh, myoni.sh launcher and report)
  - `docs/`
  - The native parts are copied from the probes, with the source commit noted.

## The floating bar (Safari-like, Atlantic's controls) -- dropped 2026-12-09

The phone runs showed content under the bar on first loads and app-like pages, and extra
missed frames while it folded; Myoni now has Atlantic's fixed bar (52 CSS px strip). The
notes below are kept for a later UI pass.

- **Bar:**
  - back (long-press: history list)
  - site field (padlock + domain; tap to edit the address or search, with history and
    bookmark suggestions)
  - reload/stop
  - tabs (with count)
  - menu
- **Menu sheet:**
  - from Atlantic's footer: new tab, close tab, forward, bookmark
  - then: private tab, bookmarks & history, find in page, share/copy link, desktop site,
    reader view, add to app grid, downloads, site settings (permissions, blocking off for
    this site), settings
- **Collapse:** scrolling down shrinks the bar to a small pill with the domain. Scrolling
  up, tapping, or reaching the page end restores it.
- **Gestures:** swipe along the bar to change tab; swipe up from the bar for the tab grid.
- **Tab grid:** page thumbnails (`capturePage`). Private tabs live in a separate
  in-memory session.
- **Look:** Sailfish ambience colours come from the helper. The bar background is
  translucent, but not blurred: CSS `backdrop-filter` in the bar view can't see the page
  view beneath it.

### Content must end above the bar: day-1 spike

Measure three ways on Wikipedia, Reddit, YouTube, yle.fi and hs.fi, with the frame
report and by eye:

- **A. Inset:**
  - A user-origin stylesheet adds bar-height scroll room at the end of the root scroller.
    That costs nothing while scrolling.
  - It fails on app-shell pages (100vh layouts with inner scrollers) and leaves
    fixed-to-bottom page elements (bottom nav bars, cookie banners) under the bar.
- **B. Shrink at the end:** the page view loses the bar's height when the page is
  scrolled to its end or doesn't scroll. That's one relayout at the end, then robust.
- **C. Docked:** the page always ends above the bar, and the strip behind the bar takes
  the page's `theme-color`. Always correct, less "floating".

Likely result: A by default, switching to C per page when the preload finds an app shell
or a fixed bottom element. Chromium's Android "browser controls" solve this properly
(fixed elements move with the bar, no relayout). The code is in the binary, but Electron
doesn't expose it, so it would need our own Electron build later.

## Milestones

- **M0, skeleton (tomorrow):**
  - repo; build pipeline reusing the eprobe one; launcher + report
  - window, tab manager, bar view v0 with all controls wired (menu entries may be stubs)
  - multiple tabs; tab grid v0
  - keyboard in both the page and the bar's address field
  - the inset spike
  - phone run: scrolling must match eprobe
- **M1, daily use** (built 2026-12-09; PC test tools/m1test.mjs, 17 checks):
  - done: history and bookmarks (`node:sqlite`, main/store.js) with suggestions; session
    restore; downloads with Transfers and resume, also after a restart; Ghostery with the
    "full" lists, compiled at build time and refreshed weekly in a worker; third-party
    cookies off (headers + Chromium's phase-out switch); permission prompts; find in page;
    settings; RooTitanium's swipe for back/forward (user request).
  - M1.8: cookie pop-ups answered "reject" by autoconsent (vendored, main/consent.js), the
    two cookie-banner lists dropped (hidden-but-unanswered pop-ups locked pages); every
    site's zoom seeded as Chromium's default (Preferences) against the desktop-layout flash.
  - open: location needs the M2 shim
    (Chromium has no provider here); notifications unverified on lipstick.
  - the original list:
  - history and bookmarks in `node:sqlite`, with suggestions
  - session restore
  - downloads, with resume via `createInterruptedDownload` and entries in Sailfish
    Transfers
  - ad blocking, third-party cookie blocking, cookie banners (next section)
  - per-site permissions: microphone, location, notifications; camera comes later
  - find in page, desktop site, private tabs, settings page
- **M2, Sailfish integration** (done 2026-12-13):
  - lock-screen media controls: Electron's own MPRIS works on the PC (identity "myoni",
    metadata from navigator.mediaSession, Pause from D-Bus pauses); WORKS on the phone's lock
    screen (2026-12-10, no code needed).
  - cover tile (M2 build, to test on the phone): libmyonicover.so (native/preload/cover.c,
    preloaded) does what Silica does, learned from Silica's cover log and dbus-monitor
    (2026-12-10): a second Wayland window of the same process (CATEGORY=cover, WINID=1, wl_shell,
    shm picture), the app window's SAILFISH_COVER_WINDOW="__winref:1", and _APP_COVER_ACTION =
    per button "<service>\ntrigger\n<n>\n<icon url>\n" then the last index. Lipstick calls
    <service> trigger(int32) (path = service with / for .); sfoshelper owns
    org.sailfishos.coveraction.org.myoni.pid<pid>.id1, accepts lipstick only, sends PlayPause to
    Myoni's MPRIS player. The picture (main/lipstick.js, drawn by ui/cover.js): the page snapshot,
    title, site; or what plays (artwork, title, artist); private tabs show nothing
  - external links (mailto:, tel:, sms:, geo:, ...): qt_windowmanager.open_url on the cover
    library's own lipstick connection (what Qt.openUrlExternally does; lipstick links
    libcontentaction and picks the app for x-scheme-handler/<scheme>); no
    org.sailfishos.fileservice on this release. Only from the shown tab, one a second
  - notifications: Electron needs libnotify, which Sailfish lacks (Electron's were silently off).
    The page's Notification is replaced (preload) and sent to lipstick by sfoshelper
    (org.freedesktop.Notifications, x-nemo-preview hints); a tap = remote action to the
    helper's cover object -> Myoni raised (qt_extended_surface.raise), its tab shown, click event.
    Service-worker (push) notifications not covered
  - location: navigator.geolocation answered by the preload (Chromium has no provider here);
    Qt Positioning in sfoshelper, after the site's permission prompt; GPS only while a page
    asks or watches (off 15 s after); https and same-origin frames only
  - reader view: Mozilla Readability 0.6.0 (vendored) in an isolated world of the tab; the
    article in its own sandboxed view (no page scripts: removed, CSP), ambience colours
  - web apps: menu "Add to App Grid" writes ~/.local/share/applications/myoni-app-<key>.desktop
    (Exec myoni-app.sh <url>, no-invoker, Sandboxing=Disabled while Myoni isn't jailed) and a
    256 px icon from the site's manifest/apple-touch/favicon; each app its own profile
    (~/.config/myoni-apps/<key>), window and cover; one copy running (a second tap raises it).
    The bar stays (Back), without tabs or address editing
  - file uploads (M1.9, main/files.js): the preload catches file inputs (and showPicker),
    the bar shows Myoni's picker (Recent + Places: Downloads, Documents, Pictures, Camera,
    Screenshots, Videos, Music, memory cards = what sailjail can grant; real paths checked),
    files go back as bytes into File objects; 256 MB per pick
  - scrolling (M2.9-M2.11, 2026-12-12): fixed page backgrounds scroll with the page (user CSS
    background-attachment: scroll, as iOS Safari; palemoon.org repainted every frame); Chromium's
    WaitForLateScrollEvents mode UseScrollPredictorForEmptyQueue + ResampleScrollEventsForFling
    on by default (main/index.js): lipstick sends ~80 touches/s to the 90 Hz screen, so about one
    frame in ten stood still. Phone, yle.fi: drag jitter 41% -> 17%, fling 16% -> 9%. Measured
    by myoni.sh ([touch] libtouchtime.so, [drag], [fling]; arms cs eq eqx ed eqr eqf ...)
  - phone status 2026-12-12: confirmed: lock-screen controls, cover tile, App Grid entry and
    single instance (M2.8), web apps, file uploads, scrolling, location, notifications, tel:
    and mailto: links, the cover's play/pause button.
    M2.12 fixes: the reader view showed only a grey line (build.sh copied bar.js alone, the
    reader's preload was missing; the build now copies every preload and fails on a missing
    one); the cover's button said play while a yle.fi video played (a second player's pause
    event), now it follows the MPRIS player's PlaybackStatus (sfoshelper mpris-status).
  - **M2 done 2026-12-13:** dropdowns, the reader view and the cover button confirmed on the
    phone too (the first M2.12 unpack had stopped early: unpack with Myoni closed, and
    check `&& echo unpacked OK`; the log's first lines now say which build runs)
- **M3, packaging & hardening:**
  - RPM in the store layout (`/usr/share/myoni/...`, private libs, filtered Requires,
    `/usr/bin/myoni`)
  - sailjail profile
  - fuses
  - test a separate, sandboxed GPU process (the probes ran it inside the browser process)
  - crashpad off
  - anti-fingerprinting (user request 2026-12-10): a common phone-shaped profile (UA, client
    hints, screen, fonts, hardware concurrency), canvas/WebGL/audio readouts noised or
    limited, WebRTC local IPs hidden; all within what sailjail allows (no system changes)
  - an update routine: each Electron patch release, regenerate stubs and run the checks
- **Later:** hardware video decoding and camera, both tried without a rebuild first
  (below). NFC security keys (not needed yet).

## Backlog (keep an eye on)

- **Start-of-drag jump** (2026-12-12): a drag stands still, then the page catches up ~30-45 px in
  one frame. Chromium starts the scroll ~3 ms after it hears the finger past its 15 px slop
  and the page moves the next frame, but the first move it hears of is already ~45 px from
  the touch-down point (myoni.sh "start, step by step"). Felt in Sailfish Browser on yle.fi
  too, not in other Sailfish apps: probably the site (yle.fi's header bar). No page touch
  listener was blocking (0 of 15 drags). Watch other sites.
- **Kick at the lift** with the default scrolling: the first fling step ~1.2-1.3x the finger's
  last one (Chromium's fling resampling); mild, may be part of the natural feel.
- **Desktop-only layouts** (palemoon.org): Chromium desktop ignores the meta viewport; at page
  zoom 2.5 pages with an ~800 px minimum width scroll sideways. A real fix = device scale 2.5
  + Blink's mobile viewport settings (bigger change).
- **WhatsApp links** (wa.me, api.whatsapp.com): open the WhatsApp app instead of its web page,
  if Android App Support gives the app a link handler on Sailfish (to check on the phone).
- **date/time/color inputs** probably open the same untouchable desktop popup the dropdowns did
  (unchecked).

## Ad blocking, cookies, banners

- **Extensions are out.**
  - Electron loads only unpacked extensions, with a subset of APIs: no
    `declarativeNetRequest`, no `contextMenus`, partial `tabs`.
  - uBlock Origin (MV2) and uBO Lite (MV3, needs declarativeNetRequest) won't run.
- **Engine: Ghostery `@ghostery/adblocker-electron`** 2.20.3 (MPL-2.0, 2026-10-28).
  - Pure JS, made for Electron.
  - Network blocking via `session.webRequest`; cosmetic filters and scriptlets via its
    own preload (`registerPreloadScript`) plus IPC.
  - Claims to handle 99% of EasyList/uBO filters.
  - Lists: EasyList, EasyPrivacy, uBlock filters, Fanboy's Annoyance (The Browser's set
    plus EasyPrivacy). The compiled engine is cached on disk and refreshed every few days.
- **Fallback: Brave's adblock-rust** (MPL-2.0; Node binding `adblock-rs`, built with
  neon). Needs Rust cross-compiled for arm64. Used only if Ghostery's memory, startup or
  per-request cost is too high on the phone.
- **Third-party cookies:** first try Chromium's `--test-third-party-cookie-phaseout`
  (present in the binary). The fallback strips cookies on third-party requests in
  webRequest.
- **Cookie banners:** answered with DuckDuckGo's `autoconsent` (MPL-2.0, M1.8), which
  clicks "reject" in consent dialogs. The annoyance lists' cookie parts are left out: hiding
  without answering left pages scroll-locked or behind consent walls. Unknown pop-ups stay
  visible for the reader.

## From Min (Apache-2.0; Electron 45.3.2; release 1.35.8, maintained)

- **Candidates:**
  - history full-text search (`js/places/`: dexie + quick-score + stemmer)
  - reader view (`js/readerDecision.js`, Readability)
  - bookmark import/export (`js/bookmarkConverter.js`)
  - public-suffix and HTTPS-upgrade data
  - local translation (Bergamot), later
- **How:** check each module for DOM/Electron coupling before copying, and keep the
  notices.
- **Not reused:** Min's desktop UI and its ad blocker (an older ABP parser).

## What The Browser does

harbour-the-browser 1.2.0 is a fork of KDE Angelfish on a patched QtWebEngine. The app
is GPL-2.0+; its decoder is LGPL-3.0/GPL.

- **Hardware video** (`qtwebengine/src/core/sailfish_video_decoder.cpp`, 1008 lines):
  - A `media::VideoDecoder` in Chromium's GPU process, hooked in through
    `GpuMojoMediaClient`.
  - Uses droidmedia (Android MediaCodec through libhybris): `droid_media_codec_create_decoder`
    with a buffer queue.
  - Codec size limits are read from Android's media_codecs XML, hardware codecs only.
  - Codecs: H.264, HEVC, VP8, VP9 (profiles 0 and 2).
  - Each decoded gralloc buffer becomes `eglCreateImageKHR(EGL_NATIVE_BUFFER_ANDROID)`,
    then a `GL_TEXTURE_EXTERNAL_OES` texture. The GPU draws it (YUV to RGB) into a
    SharedImage, which becomes a `VideoFrame`. No CPU copy.
  - Requires Chromium source changes.
- **Camera:** `sailfish_camera.cpp`, droidmedia camera as a Chromium VideoCaptureDevice
  (also a Chromium change).
- **Ad blocking:** a network filter compiled into their engine (`QWebEngineNetworkFilter`).
  Lists: EasyList, Fanboy's Annoyance, uBlock filters; refreshed every 4 days.
- **Third-party cookies:** blocked by default (a setting).
- **Downloads:** go to Transfers over D-Bus (`org.nemo.transferengine`). They own
  `com.xiaoka.thebrowser.Downloads` for Transfers' cancel/restart callbacks, through a
  relay systemd service.
- **Web apps:** `~/.local/share/applications/harbour-the-browser-app-<key>.desktop`, with
  `Exec=sailjail -p harbour-the-browser -- ... webapp:<url>`.
- **Lock screen:** MPRIS from QML (`BrowserMediaPlayer.qml`).
- **Sailjail:** they install their own profile.
  - `seccomp !chroot` (Chromium's namespace sandbox calls chroot)
  - D-Bus talk to transferengine; own a D-Bus name
  - read-write access to the applications folder
  - These are system files, which the Jolla Store doesn't allow, so The Browser isn't a
    store app. Myoni needs the same chroot exception, so a store release needs Jolla's
    agreement.

## Hardware video decoding for Myoni: two routes

1. **Own Electron build** with a droidmedia decoder like The Browser's, either ported
   (license permitting) or reimplemented.
   - Proven to work.
   - Costs Chromium build infrastructure: ~100 GB of disk and hours per build, repeated
     for every security release.
2. **No Chromium build (to spike):**
   - **What's already there:** Electron arm64 already contains Chromium's VA-API decoder.
     The binary has `VaapiWrapper`, `VaapiVideoDecoder`, `vaInitialize`, the
     libva.so/libva-drm.so loading, `AcceleratedVideoDecodeLinuxZeroCopyGL` and
     `VaapiIgnoreDriverChecks`.
   - **What we'd add:**
     - our own libva (a VA-API implementation backed by droidmedia)
     - eglshim support for `EGL_EXT_image_dma_buf_import` (dmabuf to gralloc buffer via
       libhybris, then `EGL_NATIVE_BUFFER_ANDROID`)
   - **The hard part:** VA-API is stateless (Chromium parses the stream and sends
     per-frame parameters), while MediaCodec is stateful.
     - VP9 maps well: whole frames, no reordering.
     - H.264 needs its SPS/PPS rebuilt and the output order handled.
     - Chromium also opens a `/dev/dri` render node, which the phone lacks; we'd intercept
       that call.
   - **Spike (1–2 days):** a logging fake libva on the phone, to see whether Chromium
     takes it. Then a VP9-only prototype (YouTube's main codec).

   Recommendation: spike route 2 after M1, and fall back to route 1 if it stalls.

## Camera without a rebuild (nice to have)

The Electron binary has Chromium's Linux camera code: V4L2 capture
(`V4L2CaptureDelegate`, `/dev/video*`) and the PipeWire camera through the
`org.freedesktop.portal.Camera` portal (`WebRtcPipeWireCamera`). The phone's camera is
only reachable through droidmedia, so two no-build routes:

1. **Fake V4L2 device (preferred spike).** A preload library in the process that runs
   Chromium's video capture service answers the device calls for a made-up `/dev/video0`
   with droidmedia camera frames: `open`, the directory listing, `ioctl`
   (QUERYCAP/ENUM_FMT/S_FMT/REQBUFS/QBUF/DQBUF/STREAMON) and `mmap`.
   - The camera can be driven from the helper over a socket if that process may not talk
     to the camera service itself.
   - First check whether the capture service is sandboxed and what it may open.
2. **Portal + PipeWire.** The helper implements the Camera portal and feeds a private
   PipeWire node. Heavier: it needs PipeWire, which Sailfish doesn't run.

Chromium's fake capture device, fed from a file, isn't an option: its switch also
replaces the microphone.

## Jolla Store, to ask Jolla before submitting

- chroot inside sailjail (Chromium's sandbox)
- bundling NSS and other libraries outside the allowlist
- package size (~100+ MB)
- H.264/AAC patents
- the FAQ is from 2023 and names only armv7hl/i486

Until then, distribute through our own signed repo or Chum, using the store layout from
day one.

## Open questions

- **License:** decide before the repo goes public (MPL-2.0 or GPL-3.0).
  - Min (Apache-2.0) and Ghostery (MPL-2.0) fit either.
  - Copying code from The Browser would make those parts GPL/LGPL.
