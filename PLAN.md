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
  The calendar and the port plan: Milestones, M3, "an update routine".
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
  translucent, but not blurred. (Wrong, found 2026-12-14: a `backdrop-filter` in the
  bar's view does blur the page view under it; the window's views are composited
  together. PC, software compositing: the page's stripes came out blurred in the band.
  Not tried on the phone's GPU yet; it costs a blur of the band every frame the page
  moves under it.)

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
  - RPM in the store layout (`/usr/share/harbour-myoni/...`, private libs, filtered
    Requires, `/usr/bin/harbour-myoni`)
  - sailjail profile (M3.4)
  - fuses
  - test a separate, sandboxed GPU process (the probes ran it inside the browser process)
  - crashpad off
  - anti-fingerprinting (user request 2026-12-10): a common phone-shaped profile (UA, client
    hints, screen, fonts, hardware concurrency), canvas/WebGL/audio readouts noised or
    limited, WebRTC local IPs hidden; all within what sailjail allows (no system changes)
  - an update routine: each Electron patch release, regenerate stubs and run the checks
    - DONE 2026-12-15: .github/workflows/electron-watch.yml, daily 05:23 UTC, runs
      tools/electron-watch.py. A newer 45.x: branch electron-<v> with tools/deps.json (sha256
      from SHASUMS256.txt, which must agree with GitHub's asset digests) and Myoni's patch
      version bumped, a pull request, ci.yml started on it (the PC checks on the new x64
      Electron + the phone build; the build regenerates the GTK stubs itself). Operator
      merges, tag v<version> -> release.yml -> Harpoon. Needs the repo setting "Allow GitHub
      Actions to create and approve pull requests" (else it pushes the branch + opens an
      issue). First use by hand: 45.6.2 -> 45.7.0 (Electron 2026-12-09, Chromium/V8/ANGLE/
      Skia/WebRTC backports), PC 83/83.
    - The major calendar (releases.electronjs.org/schedule.json, in every run's summary):
      issue "Electron N is stable: port Myoni" when a newer major is stable; issues at 60
      and 14 days before the pinned major's end of life. Dates as of 2026-12-15:

      | Electron | Chromium | stable | end of life | Myoni |
      |---|---|---|---|---|
      | 45 | 156 | 2026-10-20 | 2027-04-27 | now |
      | 46 | 160 | 2027-01-05 | 2027-06-22 | port at its release, ~2027-01-05/06 |
      | 47 | 164 | 2027-03-02 | 2027-08-17 | port at its release, ~2027-03-02 |

      Rhythm (operator 2026-12-20): each major ported near Electron's own stable date,
      every 8 weeks or so (46 about 5-6 January, 47 on 2 March, and so on), not kept one
      behind.
  - Progress (2026-12-14):
    - fuses (tools/fuses.py, set by build.sh on the bundle's binary): off: run as Node,
      NODE_OPTIONS, --inspect arguments, extra file:// rights; kept: cookie encryption
      off (no keyring on Sailfish: Chromium's fixed key, nothing gained; Sailfish
      Secrets later), asar integrity/asar-only off, WebAssembly trap handlers on. PC:
      75/75 with them; ELECTRON_RUN_AS_NODE now starts the app instead. The binary
      isn't in the update archive: the full bundle once
    - crash reports: none. Electron starts no crashpad handler unless the app calls
      crashReporter.start (Myoni doesn't); only a random Crashpad/client_id in the
      profile; libcrashtrace prints stack traces to the log
    - the RPM (M3.1, 2026-12-14): packaging/harbour-myoni.spec, made by tools/build.sh
      in the SDK target from the bundle (nothing compiled in rpmbuild):
      /usr/share/harbour-myoni (the bundle less myoni.sh and libtouchtime.so, the
      measuring tools), /usr/bin/harbour-myoni (runs myoni-app.sh there),
      /usr/share/applications/harbour-myoni.desktop ("Myoni", Exec ends with the
      myoni-browser marker, Sandboxing=Disabled until the sailjail profile), hicolor
      icons, the GPL text in /usr/share/licenses. Provides nothing (provides from
      /usr/share/harbour-myoni filtered out); Requires from the binaries minus the
      bundle's own sonames (build.sh lists them). Version from app/package.json,
      release 0.<UTC time> for local builds (MYONI_RELEASE for published ones, 1 up).
      Data stays where the ~/myoni bundle keeps it (~/.config/myoni, myoni-apps): one
      profile for both, one copy running at a time; the log of the package's runs in
      ~/.cache/harbour-myoni/logs (/usr/share is root's). Run from the package
      (main/index.js PACKAGED), Myoni writes no myoni.desktop and removes one whose
      ~/myoni is gone; the bundle's entry is "Myoni dev" while the package is in.
      Web app entries point at whichever copy ran last. Payload zstd 19 (SFOS's default)
    - CI (M3.2, 2026-12-14, pushed 6b9c2ff, green from 23e483d): .github/workflows/ci.yml on pushes to main and
      pull requests, read-only, no secrets: "test" (m1test.mjs, x64 Electron under
      Xvfb; Ubuntu 24.04's AppArmor userns limit lifted for Chromium's sandbox) and
      "build" (build.sh with MYONI_SDK_EXEC = docker exec into the Platform SDK
      container coderus/sailfishos-platform-sdk:5.1.0.11, same paths inside and out,
      sb2 -t SailfishOS-5.1.0.11-aarch64 -m sdk-build, as the image's user mersdk; the
      SDK's target comes without gcc-c++, make and ninja (the local one got them by hand
      2026-11-20), so the job installs them with zypper (sb2 -m sdk-install -R); the
      target's repos have signature checks off (Jolla's SDK default, gpgcheck=0), https
      only; the target's lib64, usr/lib64, lib and usr/lib tar'd out for gen-stubs (all it
      reads, ~500 MB, no absolute links); umask 000 as the SDK's user writes into the
      runner's folders; the RPM and update as 7-day artifacts). Tested 2026-12-14 against
      the installed SDK's engine container (docker exec -u mersdk + sb2, not sfdk, libs
      tar'd out as in ci.yml): same 11 stand-ins, same 1108 files and requires in the
      RPM as the sfdk build; the zypper step not tried locally, its packages being in).
      First run (6b9c2ff): build passed in 7.5 min (RPM: same 1108 root-owned files and
      requires); test 74/75: the turned-video check read the slider's box before the
      bar's view had grown (slow runner), now waits for it (reproduced with taskset -c
      0-1). Once on 2 cores Myoni's Electron died after the cover checks (cause unknown,
      no log then): cdp.mjs now fails fast on a closed connection, CI keeps myoni.log.
      Inputs pinned in tools/deps.json (Electron's zips and at-spi2-core by sha256, the
      image by digest), fetched and checked by tools/fetch.sh (no checksum file from the
      same server trusted); actions pinned by
      commit, Dependabot proposes new ones; CODEOWNERS on .github/, the pins, fetch,
      build, fuses and packaging/. Branch protection to switch on (operator)
    - releases for Harpoon (M3.3, 2026-12-15, operator: "wire it up to harpoon"):
      Harpoon (github.com/JuhaniLehtimaeki/Harpoon, GPL-3.0, SFOS 5.0+, Obtainium-like)
      tracks RPMs in GitHub releases: it compares the tag's version with the installed
      package's Version (equal is "up to date", whatever the release number), skips a
      release whose RPM file name isn't newer, ignores non-RPM files, installs through
      PackageKit, can auto-update, and can refuse a package without a GitHub build
      attestation from a given workflow and refs. So: .github/workflows/release.yml on a
      tag v<version> (= app/package.json's, the commit on main): ci.yml as a reusable
      workflow (workflow_call, input release -> MYONI_RELEASE=1), then publish (environment
      "release"; attest-build-provenance on the RPM; release notes from the annotated tag's
      message plus install notes; harbour-myoni-<v>-1.aarch64.rpm and SHA256SUMS; a re-run
      replaces them). Version raised to 0.2.0: the phone has 0.1.0-0.<time>, which
      Harpoon would count as up to date against a 0.1.0 release. Local builds after a
      release need the next version to install over it. Harpoon covers most of the
      in-app updater below (check, notify, download, verify, install, auto-update):
      whether that and the Ed25519 keys are still wanted is the operator's call
    - sailjail (M3.4, 2026-12-15, unbuilt): the App Grid entry asks for Internet, Audio,
      Microphone, Camera, Location, UserDirs, RemovableMedia (OrganizationName org.myoni,
      ApplicationName browser: sailjail grants the D-Bus name org.myoni.browser, which
      sfoshelper claims for Transfers); /etc/sailjail/permissions/harbour-myoni.profile adds
      the data where it already was (~/.config/myoni, myoni-apps, ~/.local/share/myoni,
      ~/.cache/myoni and harbour-myoni, ~/.pki), ~/.local/share/applications read-write (web
      apps, as sailfish-browser.profile), Transfers, `seccomp !chroot` (Chromium's sandbox,
      as The Browser's profile) and /etc/machine-id. From sailjail's source
      (daemon/sailjailclient.c): it starts only ELF binaries, so /usr/bin/harbour-myoni is
      now a small C launcher (native/launcher) that runs myoni-app.sh; a command line must
      match the entry's Exec or its ExecDBus, so ExecDBus = sailjail ... harbour-myoni %u
      lets the web apps' opener (myoni-url.desktop, written by the package's Myoni) start
      them jailed too. ExecDBus also makes sailjaild write a D-Bus service file for
      org.myoni.browser (a Transfers callback could start Myoni; myoni-app.sh takes the
      unexpanded %u as no address). The ~/myoni bundle ("Myoni dev") stays unjailed.
      Phone (0.3.0-0.202612150122): first "/bin/sh: No such file" (sailjail's
      --private-bin=harbour-myoni: a /bin of the app's binary only), then "Permission
      denied" (/bin/sh is busybox, and disable-common.inc blacklists ${PATH}/busybox): the
      profile now has private-bin sh, busybox and the script's tools plus dconf, and
      noblacklist ${PATH}/busybox (sailjail passes the app's profile before the
      permissions and Base, and noblacklist covers the blacklists after it). With
      both added by hand on the phone: Myoni opens jailed, tabs there
    - a separate GPU process: not possible here. Ozone/Wayland draws to a window
      (wl_egl_window) only in the browser process; out of process it needs GBM and
      dmabuf buffers, which hybris EGL lacks (CEF probe, 2026-12-08). The GPU stays in
      the browser process; the renderers' sandbox is untouched by it
- **M4, UI overhaul: Silica to a tee** (user's list 2026-12-13, more to come). Reference
  copied from the SDK target (SFOS 5.1.0.11) to xbuild-work/silica-ref: Silica QML 1.2.154
  (silica-qml, private/ has PageStackGlassIndicator, Slider, TabBar ...), the Home screen
  (home-qml, switcher/), Sailfish.Lipstick (lipstick-qml: SwitcherGrid.qml) and the theme
  images (theme-silica). Match these, not memory.
  - the bar: the floating iOS Safari-style bar again (the 2026-12-09 design above), collapsing
    or hiding while scrolling (the first floating bar was dropped for missed frames while
    folding). Done in M4.5 ahead of M3, at the operator's word; the setting keeps the fixed
    bar a tap away, and the phone's [raf]/[drag] lines compare the two
  - no oval/pill buttons anywhere: Silica uses menu items, list items and dialog headers
  - permission prompts the Sailfish way, at the top (check Sailfish Browser's, open source)
  - settings as a Silica page: PageHeader, section headers, Silica's TextSwitch (not
    phone-style toggles), combo boxes; the page stack's back dot at the top left, not an arrow
  - the private texture's dots at the phone's real pixel size (now scaled up by the 2.5 zoom)
  - M4.1 (2026-12-13, PC 60/60, not on the phone yet): settings as a Silica page (PageHeader
    below the notch, the back indicator's glass light half off the left edge, TextSwitch
    lights, ComboBoxes with their menu); no buttons in lists: press and hold opens a
    ContextMenu (rows with no tap action open it on a tap), deleting/clearing gives Silica's
    remorse banner ("Tap to undo", 4 s; done at once if the page closes); permission prompt
    as Sailfish's LocationDialog (Deny / Allow header, the question, "Remember for this
    site"; not remembered = until Myoni closes); the glass grain one texel per screen pixel.
  - M4.2 (2026-12-13, from phone screenshots of Myoni and Settings > Location): the glass
    lights are images measured from Silica's (tools/glass-png.py: core + lit grain per
    Silica unit; white, painted through as masks); horizontalPageMargin 30 units (45 px);
    the switch light's centre 39 units in; lipstick keeps Myoni's xdg window below the notch
    and off the corners (2186 of 2272 px, XdgWindowWrapper.qml), so no notch room inside it
    (the black band above stays: Silica apps get the whole screen, xdg windows don't);
    panels go back with a drag to the right, as Silica's page stack
  - M4.3 (2026-12-13, after a day on the phone; performance "good"):
    - the back indicator stays at the edge while a panel slides away
    - selecting text, Sailfish's way (preload/page.js): a hold selects the word (0.55 s),
      its line (1.3 s), paragraph (2.05 s), all (2.8 s); let go, copied; Silica's Notice
      "Copied to clipboard" and Sailfish Browser's selection toolbar (from
      sailfish-components-webview TextSelectionToolbar.qml: Call (icon-m-answer, phone
      numbers only), Share (sailfish-share over D-Bus, sfoshelper op "share"), Search,
      Clear (icon-m-input-remove), labels fontSizeTiny); a hold on the address copies it
      all; in the editor, a word then all
    - a turned fullscreen video: the site's controls can't turn (Chromium pins the
      fullscreen element to the window's size, above page and user styles: tested), so
      they hide while turned and Myoni's own turned controls show (play/pause, Silica-style
      slider and times, turn, leave). Real landscape: lipstick's
      /desktop/lipstick-jolla-home/xdg_window_rotation (off by default, phone-wide, needs
      the orientation lock off)
    - App Grid web apps can be removed: sailfish-installationhandler deletes a Type=Link
      entry's file and looks any other entry up as a package (ours: "Failed to
      uninstall"). Entries are Links now (M4.3's x-myoni-app: URL didn't launch: see
      M4.4; Exec kept for lipstick's window match); old entries convert at start; a
      removed app's icon goes, its profile stays
    - (tried and taken out after the phone: zooming pages wider than the screen out to
      fit; the operator prefers them at the usual zoom, scrolling sideways. Brave has the
      harpoon-store one too: a site bug, a link's HTML shown as one long word)
  - M4.4 (2026-12-13, M4.3 on the phone: handles missing or tiny, Chromium's "Copy ..."
    bubble, address copy did nothing, web apps removable but not launching, wide pages
    worse zoomed out):
    - web apps launch: lipstick opens a Link entry with QDesktopServices::openUrl, which
      goes anywhere only for http/https/mailto (LauncherItem::launchWithArguments;
      LipstickCompositor's URL handlers); lipstick-jolla-home's OpenFileAgent then
      launches the app whose MimeType has x-url-handler/<host> (hidden entries count:
      LauncherModel::itemsForMimeType also reads m_hiddenLaunchers). Entries:
      URL=https://myoni-app.invalid/<key>; opener myoni-url.desktop (a new name: lipstick
      caches an entry's MimeType list); M4.3's opener and mimeapps.list line removed
    - selection: Chromium's long press (500 ms on Aura) selected the word itself with its
      handles (tiny: drawn at device scale 1) and quick menu, which then followed Myoni's
      selection. A selectstart cancelled while a finger is down keeps it out (Blink:
      kCanceled, no caret either); Myoni's handles instead: the theme's
      icon-m-textselection-start/end (48 units, beside the ends, level with the line, as
      Sailfish Browser), dragged with Silica's zoom (TextBase.qml: the app scaled 2x in
      100 ms about a point a little under the text, following the finger sideways,
      stepping a line past the top or bottom); let go, copied again. The tap after a hold
      is eaten whole (its mousedown cleared the selection)
    - the address hold's copy went to the menu handler, which ignored it (fixed; touch
      events now, a hold that reached its stage copies however it ends)
    - zoom to fit taken out
    - Silica's own text fields: word at 0.8 s, line 0.6 s later, all 0.6 s after; their
      handles are small dots. Myoni keeps 0.55/1.3/2.05/2.8 s (word, line, paragraph,
      all), as asked
  - tab view like the Home screen's switcher (SwitcherGrid.qml): Theme.coverSizeLarge in
    largeColumns (2) while the tabs fit largeColumns x largeRows (4), then coverSizeSmall in
    smallColumns (3), filled row by row (5 tabs = 3 + 2); about 12 fill the screen, then it
    scrolls. Each tab drawn like Myoni's cover: part of the page and its title
  - M4.5 (2026-12-13, PC 71/71): the tab view as the Home screen's switcher (lipstick
    SwitcherGrid.qml, Switcher.qml, SwitcherItem.qml):
    - sizes as Silica computes them for the screen: coverSizeLarge (W - 3 paddingLarge) / 2
      wide, coverSizeSmall (W - 4 paddingLarge) / 3, both 1.6 times as high (phone: 462x739
      and 296x474 px); large while the tabs fit 2 x largeRows (the page less the status bar
      and 3 paddingLarge, over the large height: 2 on the phone), paddingLarge apart, centred
    - each tab as Myoni's cover: the top of the page over 62% of the height fading out,
      the title from 58% (3 lines; 4 from 12% without a picture), the site in the highlight
      colour; corners paddingMedium. The picture: the page's top 1.1 widths, 480 px wide
      (was the whole page at 240 px)
    - the current tab under highlightBackgroundColor at opacityLow (also while closing), a
      pressed one at highlightBackgroundOpacity
    - press and hold (0.8 s): close mode. Covers at 0.9 (200 ms), a close button on each
      one's bottom edge (iconSizeMedium circle in primaryColor, icon-close-app in
      highlightBackgroundColor); a closed cover fades and sinks a quarter of its height in
      200 ms; the pull-down menu's Close all (the last first, 100 ms apart); a tap beside
      the covers or Back ends close mode
    - the floating bar (setting "Floating toolbar", on by default; off = the fixed bar):
      the page fills the window, the bar floats over its bottom edge (paddingMedium from
      the edges, corners paddingLarge); scrolling down (16 CSS px) folds it to a strip
      with the site (itemSizeExtraSmall less paddingMedium high), up (32 px), the page's
      end or a tap on the strip bring it back. Lessons from M0's: the fold is an opacity
      cross-fade inside the bar's view (nothing painted again), the view shrinks to the
      strip once, after the page stopped (300 ms without a scroll), and grows back before
      the bar fades in; the page reports only changes (a few messages a gesture). Room at
      the page's end: a user stylesheet (html::after, the bar's height) put in by the
      preload before the first paint. Docked (the page ends above the bar): pages that
      won't scroll (overflow hidden: app-like pages) or with something at least 40% wide
      fixed along the bottom edge (3 hit tests, at DOMContentLoaded, load, +1.5 s, +5 s,
      after scrolling stops at most every 3 s); back to floating only before the first
      touch and 5 s after load; the answer kept per site for the next visit (this run).
      Docked for a while: a page field with the keyboard up, find in page, reader view
  - M4.6 (2026-12-14, M4.5 on the phone: the address bar works; sites' own bottom bars
    "are what they are"; the tab view "works beautifully"):
    - the bar 92 units (was 108), --bar-side paddingLarge from the sides; its row of
      buttons always in one place, docked or floating (docked = the same row over a
      full-width band of glass; the page ends above bar + paddingMedium)
    - folding as a morph (Sailfish Browser's toolbar: 250 ms InOutQuad; FadeAnimation
      200 ms InOutQuad): the glass narrows and lowers to a strip as wide as the site's name
      (+ paddingLarge each side, 46 units high, corners paddingMedium), the name slides to
      its middle and shrinks to fontSizeExtraSmall (transforms), the buttons fade out fast
      and shrink (ExpandingButton: width with opacity), back in once the glass is under
      them; folded, a tap anywhere on the bar's view brings it back
    - the tabs button left (first, as Sailfish Browser has it) or right (setting "Tabs
      button"); its icon turns forward for a new tab and back for a closed one
      (Sailfish Browser's TabButton RotationAnimator, 1.5 s)
    - the tab grid's edges fade (itemSizeMedium deep) where more covers are
  - M4.7 (2026-12-14, M4.6 on the phone): folded, the bar's view was still the window's
    width (a tap beside the strip unfolded the bar instead of reaching the page:
    Discourse's post counter, bottom right); it is now the strip's size (the bar reports
    the strip's width; the row keeps the window's width, centred, so nothing moves as the
    view narrows; the glass samples the wallpaper at the view's left too). A tap on the
    strip unfolded the bar for good: the page reports only changes and was still going
    down; anything but the page unfolding the bar now starts its report over. Loading,
    floating: a highlight dash goes round the bar's outline (the strip's, folded),
    a quarter of it, 1.6 s a lap, even pace (SVG rect, pathLength 100); docked keeps the
    sweep along the top edge. At the page's very end (the room for the bar in view) the
    bar is static: full width, in the room, under the last lines (it used to unfold
    where the page's own content ended, over its last lines); the strip stays while the
    room scrolls in; going up, it floats again. Over the page (floating, folded, static
    at the end) the glass is at 0.9 opacity; docked pages keep it solid
  - M4.8 (2026-12-14, M4.7 on the phone): opacity 0.95. outland.no's last footer link
    stayed under the static bar at the end: the page is laid out out of flow (the body
    0 high, everything placed absolutely), so the room (html::after) was at its top. Now,
    when the root element ends short of what scrolls, the room is an element of Myoni's
    (myoni-room, absolutely placed at the end of what scrolls), moved on as the page
    grows, never taken out to measure (a reader at the end would be pulled up).
    Blur behind the bar (setting "Blur behind the toolbar", off by default): a
    backdrop-filter on the bar's glass blurs the page view under it (the views are
    composited together; PC: works), the deep tint alone over it; cost on the phone's
    GPU unknown
  - M4.9 (2026-12-14, polish before M3): the menu's labels line up (each icon in a slot
    of a toolbar button's width: theme icons and drawn ones differ in size); Quit and
    Copy link gone (main/index.js still quits on 'quit'); the footer Reload (Stop while
    loading), Forward, Bookmark, Close tab (New tab gone); web apps: Reload, Forward.
    Reload is off the toolbar, which is a button's width narrower (--bar-side
    paddingLarge + half a button; the menu with it); a crashed page reloads with a tap on
    its name. The ad blocker's switch (icon-m-browser-permissions) heads the menu, with
    the page's blocked count; the menu stays to show it flipped; the page loads again.
    Ghostery's kinds of lists in Settings (Block ads: EasyList, Peter Lowe's, uBlock
    filters and fixes; Block trackers: EasyPrivacy, uBlock privacy; Hide annoyances:
    uBlock annoyances; cookie pop-ups stay consent.js's): one engine per kind built at
    build time (resources/app/adblock/), the kinds on merged in a worker (PC 267 ms)
    and kept in <userData>/adblock-3/; until then the ads engine alone; list set 2's
    single engine (adblock-2.bin, 7 MB) is deleted. Tab view: the page stack's back
    indicator at the top left (tap, or drag the grid right: panels.js stackSwipe,
    shared with the panels) back to the page; a small close button (40 units, hit area
    a button wide and the gap high) on every cover's bottom edge, always; hold still
    gives close mode (Close all)
  - M4.10 (2026-12-14, M4.8/M4.9 passed on the phone): Discourse's post counter, under
    the floating bar, made it act oddly (covered at the end; docked only after the
    timeline opened). It sits in a full-width sticky strip that ignores taps; the hit
    test found only the button, not fixed itself. The look now walks up from what it
    hits to a fixed container, or a sticky one stuck to the bottom (a sticky section
    header passing by isn't), and docks for any such control in the bar's band, any
    width: iOS Safari's way, the toolbar fixed and the control above it
  - M4.11 (2026-12-14, phone: the folded strip's hit area still the floating bar's
    width): the view went down to the strip only 300 ms after the page's last scroll
    event, and a fling's slow tail keeps scrolling for a second after the page looks
    still (PC flick: ~2.5 s), so taps beside the strip (or to stop the page) went to
    the bar and unfolded it. Now the view narrows as soon as the fold's animation is
    over (280 ms), scrolling or not: only the bar's small view changes size, the page
    keeps drawing in its own layer (to watch on the phone: a hiccup as the bar folds)
    Phone: works.
  - M4.12 (2026-12-14, operator: page controls above the floating bar, as iOS Safari puts
    a chat bubble well above its toolbar): the look sorts what it finds in the bar's band
    by what was hit in each fixed/bottom-sticky container (a strip that ignores taps
    counts as its controls). Wide (40%+: a bottom bar) or tall (half the window: an
    overlay) still docks the page; small ones (a chat bubble, a back-to-top button,
    Discourse's counter) are lifted by the bar's band and the bar floats on: fixed ones
    by a translate (user stylesheet, attribute myoni-lift="f": no layout), sticky ones by
    their bottom (myoni-lift="s", the old bottom kept in --myoni-b: they stick higher
    and are back in place where the page ends). A lifted one that grows half the window
    high (a bubble opening into a panel) goes down while it is (ResizeObserver). Docked
    pages: no lift (the stylesheet goes with the room). Real Discourse topic: floating,
    the counter strip 52 px up. Phone: Discourse good; outland.no's bubble still behind
    the bar: its chat widget (trymimir.com) keeps the bubble in an open shadow root under
    a 0-high static host, which the hit tests stopped at and no stylesheet of ours
    reaches. Now the hit tests go into open shadow roots (walking up across them) and
    lifts are inline styles (!important; the page's own value back when docked). PC: the
    bubble 50x50, 67 px from the bottom (15 + 52)
  - M4.12.1 (2026-12-14, operator: Reddit freezing since the outland build: long pauses
    before videos play, carousels slow, the page frozen): the shadow-root hit tests went
    into every root in a point's stack again from each root (depth 4): on Reddit's
    nested components thousands of elementsFromPoint per look. PC, Reddit, 24 scroll
    steps: 4.8 s of hit tests, 7.9 s of page script, frame gaps to 4.5 s (bar off: 0.2 s
    script). Now a root is searched only where its host's own box isn't at the point
    (outland's 0-high host), once per point, its own elements only, 120 tests per look
    at most: 21 ms of hit tests, page script 0.19 s, no gaps over 100 ms; the bubble
    checks pass. The scroll report also reads the page's height only near its end or
    twice a second (a forced layout per scroll event on a changing feed, 80 ms)
  - light ambience lights (operator 2026-12-14: the dots white, invisible on white):
    Silica colours GlassItem as TextSwitch.qml and PageStackGlassIndicator.qml say: lit
    in Theme.lightPrimaryColor with palette.backgroundGlowColor glowing behind it, unlit
    in the palette's primary colour (dark on a light ambience), no glow. Myoni had all
    white, no glow. Now so; the glow from dconf color/backgroundGlow, else none on a dark
    ambience and the highlight dimmer on a light one (Silica's Slider and ProgressBar
    glow so there; the library keeps the value in its theme data, default not read
    out). Dark ambience unchanged (PC pictures)
  - M4.13 (2026-12-15, operator testing the sailjailed 0.3.0): (1) "the menus are
    missing": a finger held on a link or a picture now opens Sailfish's link menu
    (sailfish-components-webview's ContextMenu.qml: the window under
    highlightDimmerColor, the link's text or address on top in highlightColor, the
    picture's address under it, the items at the bottom, MenuItems itemSizeExtraSmall,
    a tap off them closes; its words and order: Open link in a new tab, Share, Copy link,
    Copy text, Save link, Open image in a new tab, Save image, Share image, Copy image
    link; Write email / Call / Send message / Open link for other schemes) plus Search
    with Google Lens (lens.google.com/uploadbyurl, the picture's address goes to Google
    only on that choice). preload/page.js decides at the hold's first stage (550 ms): a
    link wins over its text; a picture only off text; overlays and shadow roots looked
    through within 24 hit tests (M4.12.1's lesson); the tap ending the hold is eaten.
    Share as WebShareAction shares (text/x-url, linkTitle + status; sfoshelper). New
    tabs from it have the page as opener (Back returns). Saving goes through
    downloadURL (Transfers). Sharing the picture itself (a file) rather than its
    address: later, if wanted. (2) the floating bar's loading ring: drawn inside the
    glass's 1px border with corners not concentric with the glass's, so the bar's edge
    showed outside the dash, worst at the corners ("chiselled"). Now its own box over the
    glass's border box, the stroke's outer edge on the glass's edge, rx = radius - inset
    (PC pictures at zoom 2.5: nothing outside the dash)
  - M3.4.1 (2026-12-15, phone, jailed 0.3.0): the cover's play/pause dead ("no media
    player of Myoni's on the bus"): sfoshelper matched process ids, but in sailjail the
    bus reports the host's and the helper sees the sandbox's (Chromium is pid 92 there).
    Now Chromium's MPRIS name by its own pid (instance<getppid()>), and lipstick
    recognised by owning com.jolla.lipstick (serviceOwner; the profile's dbus-user.see,
    tested by hand on the phone: accepted). Covers notification taps too. Share: Base
    brings Sharing, and the log had no [share] line: the only Share was the selection
    toolbar's; the menu gets Share (the page, text/x-url) as Sailfish Browser has it.
    Whether sailfish-share answers a jailed Myoni: yes (phone 2026-12-15: selection Share opens the sheet); sites' Share buttons
    found no navigator.share (Chromium has none on Linux): now Sailfish's sheet (page:share)
  - M3.5 anti-fingerprinting and hardening (2026-12-15; operator: Chromium on Android,
    noise and encrypted DNS as settings, off). PC readout before: user agent "Android 14;
    Mobile" with the full version; brands fine but no client-hint headers at all
    (Electron never sends them: a Chrome user agent without Sec-CH-UA is a spoofing
    tell); high-entropy values desktop/x86; five PDF plugins and pdfViewerEnabled (Chrome
    on Android: none, AndroidHandlePdfInIframe off by default); WebGL's chip in ANGLE's
    Linux form; navigator.languages "en-GB, en, en" (Electron from LANG alone); WebRTC
    gave pages every local address (Electron has no mDNS hiding). Bot checks flag
    readouts that contradict each other, so the aim is agreement: main/identity.js, per
    tab through its DevTools agent (Emulation.setUserAgentOverride: the only way to set
    the client-hint metadata in Electron; reaches frames, workers, renderer swaps):
    Chrome's reduced values ("Linux; Android 10; K", major.0.0.0; platform Android,
    platformVersion 15.0.0, architecture and bitness empty as Android's, form factor
    Mobile; Chromium's own greased brand list, no Google Chrome); privacy.js sends the
    three low-entropy hints on https; Accept-Language and navigator.languages agree
    (myoni-app.sh LANGUAGE); preload/page.js: no plugins, the chip as Android's drivers
    name it. Settings: Present as (Android / Linux: honest "X11; Linux x86_64" reduced,
    Mobile kept), Fingerprint noise (per site and session seed, canvas exports and
    getImageData, WebGL readPixels, audio; Brave's farbling), HTTPS first (on: http main
    frames to https, back to http for the session on failure or a redirect back or 3
    upgrades in 10 s; local names left), Encrypted DNS (Quad9 / Mullvad / Cloudflare,
    secure mode). Always: WebRTC default_public_interface_only, <a ping> off. Left as
    they are: navigator.platform (workers can't be given another, so the page keeps the
    engine's too; phone value to read), service workers' userAgentData (no agent there),
    speech voices (none), fonts, window.chrome bits. The model stays '' until the phone's
    screen and chip are read
- **Camera** (M5, 2026-12-14; Sailfish's browser won't use the rear camera, the operator
  wants bing.com/camera): Chromium's capture service runs unsandboxed
  (`--service-sandbox-type=none`, a utility process exec'd by the browser process), so
  a preload (native/camera/camera.c, libmyonicam.so; inert elsewhere) answers its V4L2
  calls for made-up /dev/video90 (Back camera) and /dev/video91 (Front camera): the
  /dev listing, stat (Electron calls __xstat64/__lxstat64), open (an eventfd: poll
  works as is), the ioctls (QUERYCAP, ENUM_FMT I420 only, frame sizes and rates, S_FMT,
  PARM, REQBUFS/QUERYBUF/QBUF/DQBUF, STREAMON/OFF; controls EINVAL), mmap of its
  buffers. Chromium's own /dev/video* (the phone's codecs) are hidden in that
  process. Frames from gecko-camera (Jolla's, LGPL-2.1+, what the Sailfish browser
  uses; loaded at run time by libmyonicam-gecko.so, native/camera/gecko.cpp, with its
  public header), turned upright by the mounting angle (Android's: clockwise) into
  I420; sizes up to 1920. PC: MYONI_CAM=pattern gives two test-pattern cameras (m1test
  builds the library with gcc). Chromium can't tell a Linux camera's facing, so the
  page preload takes facingMode out of getUserMedia and swaps in the right camera
  once names show (after the grant; no second question), and reports facingMode in
  settings/capabilities. Permission "camera" (and "cammic" for both, kept as two
  answers). myoni-camtest: the cameras without the browser (list, a few seconds
  each, a turned frame to ~/myoni-camera-<n>.ppm). gecko-camera also has droid H.264
  encode/decode (geckocamera-codec.h): a lead for hardware video
  - Phone (2026-12-14): three cameras (rear at 90, front at 270, a second rear at 90).
    First build: the droid plugin died on a symbol lookup (it uses libgeckocamera's
    symbols without linking it; the Sailfish browser links it): now loaded
    RTLD_GLOBAL. Then bing.com/camera works with the front and back cameras; the front
    frame upright with natural colours. Rerun held up: all three upright, natural
    colours; the second rear camera is an ultra-wide (kept as "Back camera 2";
    facingMode environment gets the main one)
- **Later:** hardware video decoding and camera, both tried without a rebuild first
  (below). NFC security keys (not needed yet).

## Next release: 0.4.0 (operator 2026-12-16)

Scope 2026-12-20 (operator): no 0.5.0; everything planned for it comes into 0.4.0, built in
before any release ("we don't have to release 0.4.0"): the Silica caret (below, Keyboard in
frames), the release flow (merging an Electron update PR publishes a release), Myoni's own
PDF viewer on PDF.js (Silica-style controls; Chromium's own viewer isn't on in Myoni, a PDF
was a download, so the fallback is Download PDF for Documents), and the
performance steps: 8 measure on the phone first (yle.fi, Reddit, hs.fi: ad blocker on/off,
autoplay off, CPU clocks, a trace of the busy thread), 9 CPU clocks with devel-su
(measurement only; then uclamp from inside sailjail, or a separate root helper), 10 the
ad-block request path (privacy.js hooks on the main thread: time them, fast paths, header
hook for documents only), 11 video (autoplay after a tap by default, site exceptions;
pause media in background tabs; optional h264ify-style), 12 background tabs really
hidden, then tab sleeping (never audio, form input, pinned), 13 the browser process's
~50 commits/s during a scroll, 14 Chromium switches A/B (raster threads, low-end mode,
tiles, MSAA), 15 preconnect on a suggestion tap, DNS/HTTP cache, 16 later: mobile
emulation instead of page zoom. Each performance change behind a setting, off until a
phone A/B wins. (From the 2026-12-18 plan; the notch stays out.)

- **Performance, step 8 (measuring)**: on PC 2026-12-20, not on the phone yet. Settings,
  Performance: "Performance log" (off by default; main/perf.js), "Videos start" (as the
  page wants / after a tap; step 11's first part, default unchanged), "Record a trace" (20 s
  of Chromium's trace, gzipped beside the log: /proc/self/fd/1's folder). The log, every
  2 s with work: [perf] cpu (Myoni's processes, % of one core, pages by site, frames as
  frame:<site>, helpers util:<name>; busy processes' top threads from /proc/<pid>/task:
  main, comp, tiles, viz, gpu, io, pool) and [perf] sys (cores' load by cluster, cpufreq
  mean/highest, the browser main thread's 100 ms timer lag, the request hooks' main-thread
  time: request/send/headers/cosmetic/scriptlets n/ms/max); the cpus once (max clock,
  capacity, governor); pages: [nav] once (ttfb, dcl, load, lcp, requests, kB, long tasks;
  main adds blocked= and adblock=), plus the MYONI_STATS lines ([raf], [loaf], [media],
  [drag], [fling]) for pages loaded while it's on. Settings changes log their value
  ("setting adblock changed to false"). tools/perfsum.mjs sums a log per site and setup.
  Videos after a tap: a play event with no tap in the last 5 s (userActivation) pauses the
  video, in the page and in every shadow root (attachShadow wrapped in the page's world:
  Reddit's player); one started by a tap goes on; MediaStreams (calls) never held. Only
  in pages loaded while the setting says so: the frame's start call (page:scriptlets, now
  {scripts, autoplay}) tells it, so with the default the page's attachShadow stays
  native. PC: perf.mjs 17/17 (lines, labels, hooks, nav, held muted + shadow video, call
  not held, tap plays on, trace 2.1 MB, off stops), scriptlets still run (sl.mjs),
  m1test 90/90, hostile, caret/keyboard/PDF probes.
  Phone run (operator): log on; yle.fi, reddit.com, hs.fi each loaded, scrolled ~20 s
  with flings; again with the ad blocker off; again with videos after a tap; one trace
  on Reddit while scrolling. Then perfsum, and the trace for steps 13/14.
  PHONE RESULTS 2026-12-20 (0.4.0-0.202612201338; log + trace in
  scratch/perf-1220; perfsum now leaves out time in the background, counts drags,
  flings and held videos):
  - Ad blocker: its hooks take 2-5 ms/s of the browser main thread while a page loads
    (calls at most 3.8-5.5 ms), ~0 while scrolling; on vs off: same CPU and frames
    (Reddit 255/228% of a core, 55/58 fps by rAF). Blocks 3-10 requests a page. Step 10:
    nothing to win now.
  - Videos after a tap: 30 held; yle.fi's media thread 40% of a core -> 0, hs.fi 16% ->
    3%. CPU (battery, heat) yes; smoothness not measurably (sessions differ).
  - Clocks: cpufreq readable in sailjail (governor not): cpus 0-3 A55 up to 2000 MHz,
    capacity 288; 4-7 A78 up to 2400, capacity 1024. Scrolling: both clusters ~1.6-2.0
    GHz, load spread evenly over little and big cores. Step 9 (devel-su) not needed.
  - Background tabs: 0.1% of a core (lazy loading, Chromium's throttling). Step 12 has
    no CPU to win (memory not measured yet).
  - Trace (Reddit, 21 s; Perfetto protobuf, not JSON: perf.js now names it .pftrace.gz;
    read with a small decoder, scratchpad): swaps in motion 82% within a 90 Hz vsync,
    14% 13-17 ms, 3% one missed, 2 longer. GPU thread busy 35%: eglSwapBuffers 2.7 ms
    mean (p90 5.2), 2.5 render passes a swap (viz 3.5 DrawRenderPass a frame),
    FinishPaintRenderPass 1.2 ms median. Reddit's main thread busy 43%: its custom
    elements (837 ms task adding posts), IntersectionObservers 0.6 s, a touch hit test
    forcing a 127 ms layout (non-blocking: Myoni's page-wide touch listeners are all
    passive). The page's own [drag]/[fling] late-frame numbers come from rAF on that
    main thread: worse than what reaches the screen.
  - Next to try (each a switch, A/B on the phone): the drawing threads (GPU, viz, page
    compositor) on the big cores (sched_setaffinity, own threads); the log to say which
    cluster each busy thread ran on (/proc stat field 39) and memory per process. (The
    bar blur: not a cause, measured 2026-12-15, late frames 2.2% off / 2.8% on; PC
    trace: 1.00 vs 1.01 render passes a frame. Reddit's extra passes are its own.)
- **Performance, step 14 A/B: big cores** (2026-12-20; tried on the phone, no win, REMOVED):
  Settings, Performance, "Big cores": As the system decides (off, default) / For drawing
  (the GPU thread and viz compositor: the browser process's, or a GPU process's own main
  thread and viz; the shown page's compositor) / For drawing and pages (also the browser
  main thread and the shown page's main thread). main/cores.js every 2 s and at a tab
  switch: new threads onto the big cluster (perf.js bigCpus: the highest cpu_capacity
  cluster; MYONI_BIG_CPUS for tests), threads that left the set (the last page's) back on
  every core, off: all back. sched_setaffinity through sfoshelper's new op "affinity"
  ([cores] on stderr), taskset on a PC. The performance log: busy threads now "gpu 49 w6
  b70" (w: % of the window runnable but waiting for a core, schedstat; b: % of 100 ms
  looks on a big core), and every 10 s of work "[perf] mem" (resident MB per part);
  perfsum splits by the setting and shows wait, big share, memory. PC: bc.mjs 10/10
  (log fields, draw/all/off affinity, tab switch release), perf.mjs, m1test 90/90.
  Phone run: Reddit and yle.fi scrolled ~20 s each with Big cores off, For drawing, For
  drawing and pages.
  PHONE RESULTS 2026-12-20 (0.4.0-0.202612201807; log in scratch/perf-1220b): the
  pinning works (sfoshelper "[cores] N threads set (4 cores)", the threads then 95-100% of
  looks on a big core) but wins nothing. Operator: Reddit the same in all three; yle.fi
  with drawing and pages "a teeny tiny bit smoother"; a few Reddit videos may have
  flickered as they started with drawing and pages ("could be anything").
  - Wait: every busy thread runnable but without a core 1-7% of the time, in all three.
    The drawing threads were not short of CPU.
  - Off already: the kernel ran yle.fi's main thread 99% and the GPU thread 94% on big
    cores; on Reddit 55% / 65%.
  - Frames (rAF, late >17 ms a second / fps / fling late frames): yle.fi off 10.0 / 71 /
    11%, drawing 4.9 / 70 / 11%, drawing and pages 11.0 / 65 / 15%. Reddit 5.0 / 77 /
    22%, 8.5 / 70 / 20%, 9.8 / 70 / 21%, but Reddit's later sessions played more video
    (media thread 4% of a core off, 18-23% after). No winner: noise and content.
  - So the late frames are not CPU scheduling: GPU work (eglSwapBuffers 2.7 ms, 2.5
    render passes a swap in the trace), the sites' own main-thread work, or the
    compositor. Points to steps 13/14 (raster, tiles, MSAA, commits).
  - Memory (resident, shared pages counted in each process, so the total is high):
    over the session total 1.8 -> 2.6 GB, pages 0.5 -> 0.9 GB, browser (with the
    in-process GPU's buffers) 0.76 -> 1.08 GB, with long Reddit/yle.fi scrolls. Step 12
    (tab sleeping) now has something to win; check it falls when tabs close.
  Removed (operator: "the big cores made no diff. gone."): main/cores.js, the setting,
  sfoshelper's affinity op. Kept: the log's w (wait for a core), b (share on big cores)
  and [perf] mem, perfsum's columns for them.
  Not tested by this: the clock. Pinning chose the cores, not their speed: while
  scrolling the big cores averaged 1.3-1.9 GHz of 2.4. A Sailfish porter (forum thread
  "Jolla Phone 2026 scrolling smoothness", 2026-12-20): micro-stutters on most ports,
  nobody knows why; the GPU stays near idle ("it's just not doing much to require higher
  clock and no increasing clock does not help. Locking cpu to max freq does help.");
  120 Hz devices (pipa, miami) as smooth as Android.
  Next A/B, by hand, no build: devel-su, each policy's scaling_min_freq set to its
  cpuinfo_max_freq (reboot restores), scroll with the log on (its clocks line shows the
  floor held), compare. If it wins: a boost while touching needs root (uclamp is refused
  from sailjail), so a small root service, later.
  PHONE RESULT 2026-12-20 (log scratch/perf-1220c; Big cores still "for drawing and pages"
  on that build, as in its baseline): operator "not a huge diff, if any". The floor held
  (82 windows at p0 2000/2000, p4 2400/2400). Reddit 132 s: 71.8 fps, late >17 ms 8.9 a
  second, >33 ms 1.3, flings late 18% (normal clocks: 70.1, 9.8, 1.2, 21%). yle.fi 18 s:
  58.6 fps, 11.0, 1.9, flings 16% (normal: 64.7, 11.0, 1.4, 15%). Wait for a core 0-6%.
  So on this phone neither which cores nor how fast changes Myoni's frames: not the CPU.
  Left: how frames reach the screen (the trace's 13-17 ms swap intervals at 90 Hz),
  the GPU work (step 14), the sites' own scripts.
- **Performance, step 14: Chromium's drawing switches** (2026-12-20; tried on the phone,
  no winner, REMOVED: the setting, DRAW_TESTS, perfsum's split; kept: the gpu status line): Settings, Performance, "Drawing test" (store drawTest, read at start;
  index.js DRAW_TESTS): Chromium's own (default) / No multisampling
  (--gpu-rasterization-msaa-sample-count=0: GPU raster without MSAA; myoni.sh arm m0,
  never run on the phone) / Raster on the CPU (--disable-gpu-rasterization: tiles drawn
  by raster workers and uploaded; arm cr, 2026-12-09 before swap-ahead: "hard to tell,
  maybe slightly smoother but content loads late") / Low-end mode
  (--enable-low-end-device-mode: Chromium's low-memory phone mode, smaller tile and
  image budgets; also touches memory, step 12). One at a time; the row says "Close and
  reopen Myoni to use it" until a restart. At ready: "drawing test: <name> (<switch>);
  raster <status>, compositing <status>" (app.getGPUFeatureStatus: the phone should say
  raster enabled with Chromium's own, so this also confirms GPU raster is on); perfsum
  splits by it (from each run's line; --all across restarts). Setting changes now log
  values with digits too ("to msaa0"). Left out: raster thread count and tile size
  (only CPU raster uses them: the phone's raster workers had no measurable work; with
  GPU raster Chromium sizes tiles from the viewport, not --default-tile-*); try them if
  CPU raster wins. PC: dt.mjs 20/20 (each choice survives a restart, the log line, MSAA
  and low-end switches in every page process, CPU raster's on the GPU side only, unknown
  value refused, pages draw), the Settings row and its note, perf.mjs 17/17, m1test
  90/90. (The PC has no GPU: raster/compositing "disabled_software" in every run.)
  Phone run: each choice, Myoni closed and reopened, Reddit and yle.fi ~20 s with
  flings, the log on.
  PHONE RESULTS 2026-12-20 (0.4.0-0.202612202037, scratch/perf-1220d): operator
  "1 bad on reddit 2 same as before 3 worse 4 worse". perfsum (late >17 ms a second,
  >33 ms a second, fling frames late), Reddit / yle.fi:
  Chromium's own 9.3, 1.9, 25% / 9.9, 1.0, 24%; no MSAA 6.9, 1.2, 19% / 18.5, 1.7, 13%;
  CPU raster 10.5, 2.3, 20% / 15.2, 1.5, 13% (GPU thread 51% of a core vs 24-33%:
  uploads); low-end 2.7, 1.3, 21% (34 s, 5 flings) / 9.5, 2.7, 20%, browser memory
  -230 MB. rAF numbers can't see what low-end trades (smaller tile budget: blank or
  soft patches in flings), so "worse" stands. No winner: Chromium's own stays.
  The ready-time status ("raster disabled_software" on the phone too) was wrong:
  Electron's getGPUFeatureStatus says disabled_software until the GPU thread's first
  gpu-info-update (PC: at ready disabled_software, after the event enabled, also with
  --in-process-gpu). The phone trace had DoRasterCHROMIUM and SkiaRenderer: GPU raster
  and GPU compositing. Now a separate "gpu status: raster <s>, compositing <s>" line
  after that event (10 s fallback); dt.mjs 20/20, the CPU choice logs raster
  disabled_software, the others enabled. perfsum: a new run resets "window in the
  background" (closing Myoni logs it; restarts were all left out before).
- **Performance, step 13: the browser's ui commits in flings** (2026-12-20, from the
  phone's Reddit trace of 17:24, 21 s; scratchpad fling2.py/clock.py/late.py/gpuwhat.py):
  NOTHING TO CHANGE. 291 ui commits (14/s), ~0.2 s of browser main in all; flings are the
  smoothest motion: swap intervals >13 ms 12.8% / >17 ms 0.3% in flings vs 21% / 5.4% in
  the rest. Fling steps follow the browser's BeginFrames (9-13 ms 87%). viz's clock
  (DelayBasedBeginFrameSource) 95% within 9-13 ms; swaps 77%: the late frames come after
  the tick. Viz draw -> GPU swap, median per frame: on time 4.7 ms (p90 6.7), late
  (13-17 ms) 6.8 (p90 10.8), >17 ms 8.2 (p90 14.9). In late frames, on the one GPU thread
  (in-process GPU: page raster, video and the screen's frame share it): render passes
  2.84 vs 1.77 ms, the frame 2.58 vs 2.11, page tile raster tasks run before the swap
  1.46 vs 0.53. So: heavier composition plus raster queued ahead of the frame. Chromium
  orders raster against display work inside its GPU scheduler; no switch for it in
  Electron 45 (Android's separate display-compositor thread, DrDc, isn't on Linux).
  The swap call blocks 2.5 ms median in on-time frames (lipstick's frame callback),
  0.7 in late ones.
- **Performance, step 12: background tabs hidden, then asleep** (coded 2026-12-20, PC-tested,
  not on the phone). Hidden: ALREADY (PC: a tab taken off the window is visibility hidden,
  rAF 0/s, a 100 ms timer 1/s; phone 0.1% of a core). Asleep: Settings, Performance, "Sleep
  background tabs": Never (default) / after 5 / 30 minutes / 2 hours (store sleepTabs).
  index.js sleepTick every minute: a tab out of sight that long (Tab.hiddenAt) has its
  page closed and a new empty one put in (Tab.sleep: navigationHistory.getAllEntries +
  getActiveIndex kept, makeView(), the old webContents closed; an empty page starts no
  renderer, PC); shown again, Tab.wake: navigationHistory.restore (entries carry each
  page's state: scroll position and form fields come back once Chromium has synced them,
  a few seconds after a change; PC: scrollY 1500 and a typed field back, history and
  Back kept). Never asleep (maySleep): the shown tab, pinned, playing (media-started-
  playing, WebAudio too) or audible, typed in (preload page:typed, the first trusted
  input event a document, any frame; reset on navigation), loading, crashed, lazy
  (never loaded), a PDF or translated page, a dialog or permission question waiting,
  notifications out (notify.hasWc), a position watch (geo.hasWc), a tab that opened one
  still open (sign-in popups post back). Muted videos sleep: Chromium pauses them out of
  sight anyway. Log: "tab N asleep after S s out of sight (its page's process had M MB,
  maybe shared)"; the tab list's info has asleep. MYONI_SLEEP_AFTER_S (setting on):
  seconds instead of minutes, for tests. PC: sleep.mjs 17/17, m1test 90/90, hostile,
  perf.mjs 17/17. Phone A/B (memory): ~8 tabs of busy sites, Never vs 5 minutes, the
  performance log's mem lines; and waking feels right (scroll position, Back).
- **Performance, step 15: connect early; DNS and HTTP cache** (coded 2026-12-20, PC-tested,
  not on the phone). Settings, Performance, "Connect early" (store earlyConnect, off by
  default): a finger on a suggestion (Go to, History, Bookmark, Search) or a speed dial tile
  (pointerdown, 100-300 ms before the tap ends) sends bar 'do' preconnect; the first key
  typed in the field, the search engine (most typing ends in a search). index.js
  preconnect(): http(s) origins only, once per origin in 10 s, session.preconnect one
  socket, a private tab's in the private session; "[perf] connect early <origin>" with the
  log on. Measuring: [nav] lines now have dns= and setup= (the page's own lookup and
  connection with TLS; 0 = reused), perfsum sums new loads (type navigate) by the
  setting: ttfb, dns and setup medians, loads with no lookup or connection of their own;
  "[perf] http cache N MB on disk" once with the log on (Chromium's own disk cache, its
  own size limit). DNS: measure first (dns= on the phone) before touching the resolver
  (the system's through connman unless encrypted DNS is on). PC: ec.mjs 9/9 (a counting
  server: the first key and a finger each open one connection, the page comes over the
  early one; off: none), m1test 90/90, perf.mjs, hostile, sleep.mjs.
  Phone A/B: the log on; with Connect early off, then on, open ~10 sites from
  suggestions and the speed dial (sites not opened in the last minutes); perfsum's
  page loads.
- **Performance, step 11, the rest** (2026-12-20). (a) Site exceptions: CODED, PC-tested,
  not on the phone: with "Videos start: After a tap", the page menu has a "Videos start
  here" switch (icon play) for the shown site in a normal tab; it stores the site
  permission autoplay (allowed), shown in Settings, Site permissions as "Videos start on
  their own" with Forget. privacy.js autoplayHere: the top page's origin decides for the
  page and its frames (an embedded player of another site starts too); private tabs read
  no stored answers (held); from the next load (toast). PC: vx.mjs 12/12. (b) Media in
  background tabs: NOTHING TO DO: Chromium pauses silent video when its tab leaves the
  screen (sleep.mjs: media paused 3 s after), sound goes on (music, as wanted). (c)
  h264ify: NOT NEEDED: every video stream in every phone log is H.264 (avc1, 957 [media]
  codec lines; audio mp4a), none VP9 or AV1: with the Android identity sites already
  serve H.264. m1test 90/90, perf.mjs 17/17, hostile.
- **Performance, step 16 (mobile mode instead of page zoom)**: PROBED 2026-12-20 on the PC,
  NO-GO. (a) DevTools mobile emulation (Emulation.setDeviceMetricsOverride: width/height in
  CSS px, deviceScaleFactor 2.5, mobile true, scale 2.5; Myoni's identity code already holds
  the debugger) gives Android's viewport: desktop-only pages lay out at 980 and fit (scale
  0.42), overlay scrollbars, sharp at full resolution (text crops equal to page zoom), input
  mapped right. BUT every cross-site frame (site isolation: embeds, captchas, payment forms)
  lays out at 1/2.5 of its box and draws 2.5x too big, with a desktop scrollbar, and gets no
  clicks (frame of 300 CSS px: innerWidth 120; screen.width not emulated); same at emulation
  scale 1: a Chromium bug, no switch around it. Text autosizing did not kick in either (13 px
  desktop text stays 13 px at 0.42). Electron's enableDeviceEmulation sets the scale but no
  mobile viewport (desktop pages still 900 wide). (b) Chromium's viewport switches with page
  zoom (--enable-viewport, blink-settings viewportStyle=1, viewportMetaEnabled,
  shrinksViewportContentToFit): no effect (blink-settings do reach pages: hideScrollbars
  works). (c) A real device scale (--force-device-scale-factor=2.5) is the only clean route
  and is what broke touch in the CEF probe (2026-12-08: Chromium sets the input region in
  DIPs, lipstick drops presses outside px/3; lipstick has no fractional scale): needs a
  Wayland shim for the input region and touch coordinates, plus a mobile viewport that (b)
  shows the switches don't give: not now. Left as a later idea: --enable-prefer-
  compositing-to-lcd-text (composited inner scrollers; only matters if the phone's fonts use
  subpixel text, else Chromium already prefers compositing). Probes: scratchpad emu.*,
  emu2.* (not in the repo).
- **Decisions 2026-12-21 (operator), for 2026-12-22 on**: phone round of steps 11/12/15
  (build 0.4.0-0.202612202254, log scratch/split-1221/myoni.log.old): Connect early
  "slightly faster, keep it on" (on: 13/19 new loads with no lookup or connection of their
  own, ttfb median 408 ms; off had 2 loads only) -> default ON; tab sleep "worked" (11
  tabs asleep, 127-264 MB each, none failed to come back); "Videos start here" not seen:
  Videos start was "As the page wants" all round (the switch shows only with "After a
  tap"). Next, in order: the notification-tap fix (coded) and the operator's bug list (pin
  icon Tabler, w3schools caret zoom + teardrop, choppy zoom-drag; the cover's playing tab
  needs more testing) and the smaller leftovers (PDF text layer/find/outline/password/
  forms, email/number thin caret, Chromium's menu on its caret handle, Stripe frame
  handles 4x, w3schools Try-it long press, close skips "leave page?") all into 0.4.0; the
  eglshim one-more-frame-in-flight A/B; then the runtime split stages (2) and (3) BEFORE the
  release, packaged so that installing Myoni installs the runtime (Electron) too, "like in
  Atlantic" (a dependency pulled in on install); then the release machinery (release flow,
  CI models, push).
- **Done 2026-12-21 (PC, unbuilt)** after the decisions above:
  - Tab sleep "When memory runs low" (operator: as Android's browsers; the default now):
    MemAvailable under 12% of MemTotal (/proc/meminfo, every 10 s) -> the tab out of
    sight longest (at least 60 s) sleeps, one a check; the timed choices sleep on low
    memory too; "memory low/fine again" logged. Connect early on by default. "Videos
    start" says the page menu gets "Videos start here" with "After a tap". PC: lowmem.mjs
    (forced low: a, b, c asleep in that order, d shown awake; fine: none), sleep.mjs 17/17.
  - Pin icon: the theme's icon-m-pin is Sailfish's SIM PIN card; Tabler's pin (MIT,
    app/ui/ASSETS.md) drawn as the theme's icons are (svg.th: the drawing 3/4 of icon-m,
    the line 2 px of 64, measured from icon-m-share/history); Reader view, Translate and
    Add to App Grid (Myoni's own drawings among theme icons) the same way.
  - w3schools caret: (1) the Try it editor (CodeMirror, contenteditable) puts its caret
    between elements ((span, 0): no box), so Myoni left Chromium's caret and teardrop:
    caretBox now reads the next/previous character (pointBox); (2) the result frame is a
    written about:blank frame, where Electron runs no preload (ShouldNotifyClient): the
    selection code moved to shared/select.js (with shared/keep.js, shared/dom.js), built
    also as preload/written.js, which the parent's preload runs into such frames
    (webFrame children, executeJavaScriptInIsolatedWorld 999; messages through the
    parent's ipcRenderer, a few channels: __myoniKit); keep.js kept no bare
    addEventListener calls (strict code: this undefined), so a rewritten frame lost them:
    fixed. Found on the way: a hold on page text while a field had the focus selected
    nothing (plainSelection set the field's selection again): fixed. PC: wf.mjs 8/8
    (page can't see the kit, caret, zoomed drag, hold + copy, rewrite, nested), the real
    w3schools page (editor and result: caret drawn, drag zooms).
  - Choppy zoom drag: every move repainted and rerastered the page at 2x (PC, 60 moves:
    97 paints, 580 raster jobs); <html> now gets will-change: transform once zoomed (120
    ms: made at 2x, as sharp as before: edge energy 35.75 both), the origin following the
    finger then moves a layer: 266 raster jobs, 7.8 ms against 15.2.
  - Cover (operator 2026-12-21: it showed the playing tab, not the one being read; my
    suggestion taken): the shown tab is the cover (where a tap on it goes back to);
    another tab's media is a "now playing" line above the button row (a note, its title,
    artist or site; nothing of a private tab's), the button still plays/pauses it; the
    playing tab shown: its artwork and title as before. PC: cov.mjs pictures checked.
  - "leave page?" on closing a tab (the audit's gap): the page menu's Close tab and
    Back closing a tab to its opener run the page's beforeunload first (close() with
    waitForBeforeUnload): a page that objects gets Myoni's Stay/Leave; the tab view's
    close buttons close at once (as Chrome on Android's tab switcher). PC: lv.mjs 7/7
    (asked, Stay keeps it, asked again, Leave closes, a plain page at once, the tab view
    at once).
  - Stripe's frame handles 4x: RESOLVED (the 2026-12-19 constructed sheet): the phone
    logs since say "[handles] frame: drawn 28.8 css px for 28.8 asked" (35 times).
    w3schools Try it long press: Myoni's own now (written frames, above).
  - Left of the smaller ones: email/number fields keep Chromium's thin caret (no
    selectionStart there to place Myoni's).
  - PDF viewer, the rest (PC 2026-12-21): text layer (PDF.js TextLayer, its CSS taken
    into ui/pdf.css) selected Sailfish's way (preload/pdf.js is generated now:
    shared/keep.js, dom.js, kbdfield.js, select.js; main takes page:copy and page:kbd
    from the PDF view too, activePdf); Find in page in the PDF menu (the document's
    text, any case, every page; count to the bar; CSS highlights, the current stronger);
    Contents in the PDF menu when it has an outline (a list over the pages); a password
    in Myoni's dialog (a password field; wrong: asked again; Cancel: the message and
    Download PDF; kept in memory for the tab's load, so a tab switch doesn't ask
    again); forms: drawn with the values (ENABLE_STORAGE), a text field an input over
    it with the Sailfish keyboard, check box/radio a tap, a choice a list; values kept in
    main for the load (the view made again after a tab switch has them); the menu's
    "Save filled PDF" writes PDF.js's saveDocument() to Downloads (downloads.js
    saveBytes, listed as done; not in Sailfish Transfers). No form scripts. The viewer
    no longer redraws all pages when only the height changes (the keyboard). PC:
    pdfx.mjs 17/17, pdfform.mjs 12/12 (keyboard asked for "in the PDF" with
    MYONI_KBD=1), pdfv 11/11, pdfsec, pdfdl 5/5 (its menu check now expects Find);
    regression after all of it: m1test 90/90, hostile all, wf 8/8, tp, lv 7/7, lowmem 7/7,
    sleep 17/17, ct 11/11, gr/tn/rv as before.
- **One frame ahead (eglshim A/B)**: CODED 2026-12-21, unbuilt (compiled and linked in the
  SDK target, only the two old unused-parameter warnings). hybris's swap waits for
  lipstick's frame callback of the previous commit (one frame in flight); a frame a little
  late then waits a whole frame and the GPU thread (page raster too) with it. The arm:
  hybris's swap interval 0 (its swap then waits only for a wl_display_sync round trip),
  the shim's own wl_surface.frame on each commit (a wrapper of Chromium's wl_surface on a
  queue of the shim's own, read by a thread "eglshim-ahead"; libwayland-client looked up,
  no headers), a swap waits (40 ms at most, then the callbacks awaited count as lost)
  only while n commits are unshown; the phase lock takes the callbacks' arrival then.
  Lipstick shows the newest commit (no FIFO): two callbacks at one composite count as
  "replaced". eglSwapInterval/eglDestroySurface now overridden (Chromium's interval kept for
  off; the wrapper dropped before the surface). n from EGLSHIM_AHEAD or the file
  EGLSHIM_AHEAD_FILE (re-read every 2 s): Settings > Performance "One frame ahead" (store
  frameAhead, default off; index.js writeAhead: <userData>/frame-ahead "2"/"1"; PC 3/3).
  Logs "[eglshim] one frame ahead: on/off for surface", "[ahead]" every 2 s (frames, waits,
  wait_avg/max, timeouts, replaced, pending, lock_n, lock_err). Phone A/B: off vs on, the
  same pages (feel; [eglswap] gaps, [ahead] replaced/waits).
  PHONE 2026-12-21 (build 0.4.0-0.202612211808, the split's first): would not launch. The GPU
  thread jumped to 0 in eglSwapBuffers on the first frame: Chromium calls eglSwapInterval(0)
  on its window (logged now, the first 8 calls), the override noted that as the window's
  interval, and "interval 0" was the code's sign for ahead ON, so with the setting off it
  went on to libwayland calls never looked up. Also off: the frame clock's phase lock was
  skipped (count_swap's !ahead_on). FIXED: an explicit per-surface ahead flag, set only
  after the setup; off passes Chromium's interval on untouched and runs nothing of ours.
  runtime/native/eglshim/test (fake hybris libEGL, fake libwayland with 11 ms callbacks,
  run.sh in the SDK target under qemu): off, off without libwayland, on + switching off/on
  through the file + the wrapper gone with the surface, 20 checks; the crashing build's
  libeglshim.so segfaults there exactly as on the phone. Open question for the A/B: older
  runs show [swapahead] syncs=0 (hybris throttling on frame callbacks, interval 1) although
  Chromium asks for 0; the new log line says what it asks and for which surface.
  PHONE 2026-12-21 build 0.4.0-0.202612212151: from a terminal (outside sailjail) it runs;
  Chromium asks eglSwapInterval(0) and then (1) for its window, so hybris did wait on frame
  callbacks before (syncs=0). One frame ahead on, sandboxed too: ~85 fps, [ahead] waits few
  (2-5 ms), timeouts 0, replaced ~7-9% of frames, [swapahead] syncs = swaps (hybris at 0
  syncs each swap). App Grid starts HUNG after the 21:43 crash: two Myoni firejail
  processes (11391, 18654) and invoker --single-instance (18645), nothing inside them (no
  start script, no electron, no sfoshelper), no journal lines, no [run] line; killing the
  three let the next tap start normally (22:08). Gone before /proc could be read. Not
  known whether a crash in sailjail always leaves this (an xdg-dbus-proxy still holding
  org.myoni.browser would fit; ps was grepped without it). TO CHECK: kill -SEGV the
  browser process of a sandboxed run, then ps for firejail/invoker/xdg-dbus-proxy and tap
  again; a crash must not leave Myoni unstartable after release.
  REPRODUCED 2026-12-21 22:1x: kill -SEGV of the browser process of a sandboxed run: the
  trace printed in full, then the cover stayed, taps did nothing, the App Grid start hung.
  First guess (core dump wait: core_pattern |/bin/false, ulimit -c unlimited) WRONG: build
  2238 made crashes not dumpable (kept: no dump to throw away, plus alarm(5) in the
  handler) and the hang stayed. Root's view of the sandbox (stuck2.txt): no thread of
  ours in D or Z; the sandbox init's only child was `dconf watch /desktop/jolla/` (theme.js).
  CAUSE: theme.stop() ends it on a normal quit, but after a crash (or an out-of-memory
  kill) it lives on, firejail keeps the sandbox while any process runs, invoker
  --single-instance waits, App Grid taps go nowhere. (The PC had 249 such leftovers from
  test runs.) FIX (theme.js, unbuilt): dconf watch runs under `sh -c '... & read; kill'`
  with a stdin pipe nothing writes to; the kernel closes it however the browser ends, the
  shell then ends dconf; stop() closes stdin. PC: plain Node parent SIGKILLed and stop(),
  real dconf and a fake one (change events still arrive); the real browser via the
  loader, kill -SEGV and kill -9: shell and dconf gone. sfoshelper already ends on stdin
  EOF; Chromium's own children end with the browser; no other child processes. PHONE
  (build 2259): kill -SEGV, then the App Grid / the cover starts Myoni again: FIXED. The
  cover staying after a crash is lipstick's own: the switcher keeps a dimmed cover for an
  app that ended without being closed (SwitcherItem running=false -> opacityHigh,
  findInactiveCover reuses it on the next launch), as for any app.
  A/B VERDICT (phone, build 2259, 2026-12-21): "better off"; it doesn't cure the
  microstutters either. Default stays off.
- **Phone test list on build 0.4.0-0.202612212259 (2026-12-21)**: notification tap opens
  its tab OK; pin icon OK; w3schools caret OK; zoom drag OK; cover now-playing strip OK
  (the user's verdict on the suggested UX); leave-page prompt works; PDF (select/copy,
  Find, Contents, password, Save filled PDF) works; crash relaunch fixed (above). One
  frame ahead: better off. Runtime split installs as two RPMs in one pkcon command.
  After it: the "One frame ahead" switch REMOVED from Settings (store key gone; the shim
  code stays, off; MYONI_FRAME_AHEAD=1 for experiments; the frame-ahead file is still
  written, "1", so the phone's "2" from the switch is overwritten). Word prediction
  "still won't turn on": all the typing in the logs was in the address bar (0 preedits),
  which asked for the url keyboard (inputmode url -> no prediction). Now (unbuilt): with
  the setting on, the address field reports im '' (text keyboard, prediction allowed);
  fields with autocapitalize="off"/"none" send ac:0 and sfoshelper adds
  ImhNoAutoUppercase (no capital at the start: the address bar, find, user names). PC with
  a stand-in sfoshelper recording its input: on: address field {kind text, im '', pred 1,
  ac 0}, autocapitalize=off page field ac 0, plain field none, url field kind url (still
  no prediction); off: address field im url, pred 0. sfoshelper compiles in the SDK, no
  warnings. Settings text: "in text fields and the address bar; never in password, email
  or number fields, or a page's web address fields".
  Phone 2026-12-22: prediction works in Reddit's search box, but the Settings switch showed
  off and a tap did nothing: settingsView() never sent kbdPredict (since the switch came in,
  5b97eef), so the panel drew undefined as off and a tap set true, which it was. Fixed
  (PC: Settings reads true, off, on through the switch's own messages).
  PHONE (build 0.4.0-0.202612220001, df94db0, 2026-12-22): switch, address-bar prediction
  on/off and the removed "One frame ahead" all OK.
- **Caret moving, round 2 (operator 2026-12-22)**: "on search.brave.com it doesn't work, in
  reddit's search box it jumps to results when I try to move it; in the address bar it doesn't
  work but highlights the words, a tap on the selection gives Chromium's mini handles and menu,
  a single tap Chromium's caret". Causes found on the PC (scratch caret probe, real sites):
  (1) Brave's search box is in a modal dialog, the top layer, drawn over Myoni's caret and its
  touch area: they now go inside the nearest top-layer or fixed element the field is in
  (zoomBoxOf), placed from its padding box (hostOrigin), and the drag's 2x zoom goes on that
  element; (2) touches on Myoni's touch area reached the page, and Brave closed its dialog on
  one (a touch "outside" its box): touches, pointer and mouse events on Myoni's handles and
  caret area now stop at the window (the preload's listener comes first) and are routed to
  the handle or area from there (sh.route), as an app never sees Silica's; (3) Reddit's box
  is a textarea in shadow roots: caretPositionFromPoint now gets the open shadow roots around
  the focused element and under the point; (4) Reddit's search is a full-screen fixed layer
  inside a shadow root (its box slotted in): zooming <html> made <html> (52 px tall) its
  containing block, the centred layer went 411 px up and the finger was never over the text:
  the fixed layer is found up the drawn tree (assignedSlot) and zoomed itself; (5) the bar had
  none of this: preload/bar.js is now generated from bar.src.js with shared/dom.js and
  shared/select.js in a block (selFieldsOnly: holds only in fields, no link menu; a copy goes
  as 'copytext'; handle pictures through page:image), ui/bar.js's own address hold removed.
  PC: Brave caret 19 -> 11 with the dialog open; Reddit 19 -> 10, the page not zoomed; the
  address field: Myoni's caret drawn, drag 19 -> 10, hold selects "world" and copies it, a tap
  in the selection puts the caret there; gr (grip probe) the same as before, ct 11/11, CSP
  probes, sl, hs, pdfx 17/17, pdfform 12/12, pdfformk 12/12, m1test 90/90. PHONE (build
  0.4.0-0.202612220118, 7bd00b5, 2026-12-22): "everything works now, there will be more for
  sure".
- **Release flow**: written 2026-12-20, not run on GitHub yet. Merging electron-watch.yml's
  pull request (github-actions[bot], branch electron-*, this repository, into main, only
  tools/deps.json and app/package*.json changed) releases it: electron-release.yml tags
  the merge commit v<version> (annotated: the notes say which Electron) and starts
  release.yml on the tag (workflow_dispatch, now also accepted on a tag only: a token's
  tag push starts no workflow); the release environment's approval still applies. A tag
  already there is left. Tested locally against a fake gh (three files: tag + run;
  another file: refused; tag there: nothing).
- **PDF viewer**: PHONE OK 2026-12-20 (test RPM 0.4.0-0.202612200203, sha256 31e50d06...). A tab's PDF (main frame, GET, 200,
  application/pdf, not an attachment) is stopped at its headers (privacy.js; -20 isn't an
  https failure) and shown in a view over the tab (main/pdf.js), drawn by PDF.js 6.5.438
  (app/vendor/pdfjs, Apache-2.0, npm integrity checked): pages to fit the width, drawn
  near the screen only (far ones let go), sharper after a pinch zoom (6e6 px a page at
  most), Silica's page counter pill, links (web: the tab goes; in the document: its
  page), the page come back to after Back/Forward or a tab switch, the bar's title the
  document's. The viewer's page comes from myoni-pdf://viewer in a session of its own
  (in memory, no network: only its files and the document); the document is fetched
  again with the tab's session (cookies), at most 200 MB; sandboxed, CSP own scripts +
  wasm. Menu on a PDF: Ad blocker, Download PDF, Share, Pin tab (no reader, translate,
  find, desktop site: they'd act on the blocked page under it). One it can't show
  (password, broken): a message and Download PDF (for Documents). Tab pictures and the
  cover from the view. PC: pdfv.mjs 11/11 (cookie, title, internal and web links,
  Back/Forward page kept, tab switch, attachment still a download), pdfsec.mjs (pinch
  sharper; a page can't fetch, frame or open myoni-pdf:), pdfdl.mjs 5/5. Text layer,
  find, outline, password, forms: done 2026-12-21 (above); PDFs in frames stay downloads.
- **Pinned tabs**: DONE on PC 2026-12-16 (88/88), PHONE OK 2026-12-16 (test RPM 0.4.0-0.202612161308). Page menu "Pin tab" /
  "Unpin tab" (normal tabs; private ones aren't kept); pinned tabs first in the list
  (main/tabs.js pin, in pinning order; new tabs go after them), small square covers in a
  row of three above the rest with a pin mark (ui/bar.js #pins), "pinned" in session.json,
  Close all leaves them (a cover's own close button still closes one). Tab groups: not done.
- **Speed dial**: DONE on PC 2026-12-16 (89/89), PHONE OK 2026-12-16. In the address editor
  (operator's choice: Sailfish Browser's way, the editor still opens), above the field while
  nothing is typed or the field is empty: tiles four a row, sites pinned to the dial first,
  then bookmarks (8 at most), then the most visited (one address a site), 16 in all
  (main/dial.js). Press and hold a tile: Pin to speed dial / Unpin, and Remove from speed
  dial for most-visited ones (store table dial: pin/hide). Site icons: the page's own
  (page-favicon-updated, normal tabs), fetched in the default session, 64 px PNG per origin
  (store table icons, again after a week); ICO/SVG don't decode in nativeImage, so those
  sites get a letter tile (to improve: decode them in a page, or apple-touch-icon.png).
  Typing shows the suggestions as before. Note: opening the editor on a page no longer
  lists suggestions for its own address until you type (the dial shows instead).
- **Translations: Bergamot** (Firefox's, MPL-2.0, WebAssembly on the phone, a model per
  language pair; speed on the phone to check first). Options (2026-12-16):
  - npm `@browsermt/bergamot-translator` 0.4.9 (2022, WASM, ~5 MB): a quick speed test only.
  - Mozilla's current engine, github.com/mozilla/translations `inference/` (active; Firefox
    Translations is built from it): no npm package, build it ourselves. In Chromium its
    WASM does the big matrix products itself (Firefox gives it a native one), so on the
    phone a native arm64 build in a helper process is likely the fast route.
  - Models: mozilla/firefox-translations-models archived 2025-12; Firefox fetches them
    from its Remote Settings now: where Myoni may get them, and their licence, to check.
  - Language detection (to offer "translate this page"): the operator's LiteRT port,
    github.com/HouseOfBorgia/harbour-fogelit/tree/main/litert-sailfish-kit (LiteRT 2.3.2,
    aarch64, CPU/XNNPACK, private 11 MB lib, kit 1.0.0, libLiteRt.so sha256 48473d7a...) with
    MediaPipe's language detector (.tflite, Apache-2.0, ~300 KB, ~110 languages); the
    kit's one-input/one-output wrapper fits a classifier. Not for the translation itself
    (encoder-decoder loop + SentencePiece; or a small LLM via LiteRT-LM, hundreds of MB).
  - Transformers.js (Opus-MT ONNX): larger, slower on CPU; a fallback.
  - Speed test 2026-12-16 (scratch berg/: bench.html + server.mjs, results POSTed back;
    package in scratch/dl-bergamot.*, models in scratch/dl-bergamot-models.*): models from
    Remote Settings (firefox.settings.services.mozilla.com .../translations-models/records,
    attachments at firefox-settings-attachments.cdn.mozilla.net, raw files, sha256 OK):
    fi->en 1.0 (17 MB model + 5 MB lex + 0.8 MB vocab), fi->en 2.0 (31.5 MB model),
    en->fi 1.0. npm 0.4.9 WASM loads both 1.0 and 2.0. PC, Electron 45 (x64, 12 cores,
    SIMD), 185-word Finnish news sample: fi->en 1.0 one worker ~1020 words/s (good English),
    2.0 ~440 words/s (a bit better), en->fi 1.0 ~1550 words/s (rougher Finnish: "lunta
    lunta"), fi->en 1.0 four workers ~3500 words/s warm; start + model load + first sentence
    ~0.2 s. PHONE (Myoni, 8 cores, SIMD yes, not cross-origin isolated): fi->en 1.0 one
    worker 182 words/s (5.6x slower than the PC), 2.0 76 words/s, en->fi 1.0 279 words/s,
    fi->en 1.0 four workers 460 words/s warm (1.1 s cold, workers starting); start + model
    load + first sentence 0.85-1.05 s; model download over USB 0.7-1.2 s. So a first screen
    (~150 words) in about 1 s, a 1000-word article in ~2-5 s with 2-4 workers, visible part
    first: usable with the 1.0 models and the WASM engine. 2.0 models (2.4x slower) or more
    speed: a native arm64 build (A78 has the int8 dot product; WASM's fallback gemm doesn't
    use it) in a helper process, later.
  - BUILT 2026-12-16 (unbuilt as RPM; PC m1test 96/96 with models, 90/90 without):
    - engine: vendor/bergamot (npm 0.4.9, translator.js -> translator.mjs; one fix marked
      "Myoni:" in notify(): a worker started while another took the last batch stayed busy
      for good) in main/translate-host.js, an Electron utilityProcess with 2 worker threads at
      nice 10; ended after 60 s idle (~250-290 MB a thread while up; PC: 1 worker +290 MB,
      2 workers +500 MB). Past 3 models the threads are recycled (9 models in one thread on
      the PC: "Failed to allocate memory", thread dead); an engine abort ends the process.
    - page side: shared/trdom.js in the page preload (top frame): runs of inline content per
      block, sent as Bergamot HTML (<span x=n> for inline elements, <wbr|br x=n> for kept
      ones: img, code, inputs, translate=no, .notranslate, other-lang); answers applied in
      place when the shape matches (React keeps its text nodes), else the run's nodes
      replaced (elements reused); undo log for Show original; visible runs first (3 requests
      in flight, ~150 words each), MutationObserver for added text; title too.
    - main/index.js: menu row Translate page / Show original (note: From Finnish, Downloading
      n%, n%, Finnish -> English); "Translate from Finnish" offer above the toolbar for 6 s
      (declared lang != target, once per site per session, not for Settings' "Languages
      you read"); a tab keeps translating pages in the language the user translated from;
      no declared language: a "Translate from" list (choices panel). Settings: Translation
      (Translate into: Automatic = system language if there are models, else English;
      Offer to translate; Languages you read; Downloaded language models + Delete).
    - MODELS: Mozilla's CDN (firefox-settings-attachments.cdn.mozilla.net) answers any UA
      with "Chrome/" HTTP 406 (Firefox, generic UAs: 200): a deliberate block on Chromium
      browsers, so Myoni doesn't use it (operator 2026-12-16: host our own). Mozilla's
      archived MPL-2.0 repo mozilla/firefox-translations-models has only LFS pointers now
      (batch API: 410 "Object does not exist"). tools/models-mirror.mjs (run once on the PC,
      UA "myoni-models-mirror"): repo metadata.json model hashes matched to Remote Settings
      records (135 of 137 matched) -> tiny where there is one, else base-memory; files
      fetched, sha256-checked, gzipped -> 93 pairs (84 tiny, 9 base-memory: ar ja ko zh-Hans
      and en->is), 1478 MB, app/main/models.json (sha256 of each file, unpacked and gzipped).
      Release planned: HouseOfBorgia/myoni-models, tag models-1 (staged in
      scratch/myoni-models-repo.*, assets in scratch/dl-models-mirror.46taaO/assets);
      main/translate.js downloads RELEASE + asset (MYONI_TR_RELEASE overrides: m1test serves
      them), gunzips, checks size + sha256, keeps in <userData>/translations/models.
      All 13 sampled models translate in the 0.4.9 engine (ja/zh/ko/ar base-memory 280-420
      ms a sentence on the PC; tiny ~210 ms).
    - PHONE OK 2026-12-16 (test RPM 0.4.0-0.202612161445, sha256 22cd06d1...; first try
      failed only because release models-1 was still a draft: 404). Release
      HouseOfBorgia/myoni-models models-1 published (283 assets, checked against
      models.json). Operator: no offer above the toolbar: the menu's Translate page lights
      up (highlight colour, "From Finnish") on pages in another language with models, is
      off where there is nothing to translate (the page in the language translated into, no
      models), on but not lit where the page doesn't say (the "Translate from" list).
      Removed: the offer, its settings (Offer to translate, Languages you read). m1test 97/97.
    - Open: CI could fetch the fi-en assets from the release for the m1test translation checks.
- **Pentest, own part (2026-12-18)**: THREAT-MODEL.md (draft for the operator and the
  Cloudflare security-audit skill, run separately in OpenCode). Electron checklist: every
  renderer sandboxed, context isolation, no Node, no webSecurity/insecure-content/blink
  switches, webviews refused, toolbar and reader can't navigate or open windows, fuses off
  (Node mode, NODE_OPTIONS, --inspect, file:// extras). tools/hostile.mjs (PC, a hostile
  site + an IPC fuzz from the main process's side as a hijacked renderer) found and the
  fixes pass (19/19; m1test 97/97):
  - CRASH: one alert() took Myoni down (SIGTRAP: Electron's dialogs are GTK's). Tabs,
    reader and toolbar: disableDialogs; the preload routes alert/confirm/prompt to the
    toolbar's Silica Dialog (sync IPC page:dialog, the page waits); a 5th in 10 s or the
    user's "Block more dialogs from this page" (from the 2nd) gives the quiet answers;
    frames without the preload get them too.
  - navigator.share's tap check ran in the page's world (fakeable by a getter): now in the
    preload's world, and the main side takes the top frame or same-origin frames only.
  - window.open('whatsapp:...') opened another app with no tap: links for other apps from
    a page need a tap in its tab within 5 s (wc 'input-event', browser side), the tap
    forgotten when a new page shows (did-navigate).
  - a "leave page?" handler trapped the tab (every later navigation silently cancelled,
    the address bar showing the new address): will-prevent-unload asks Leave/Stay in the
    same dialog for Myoni's own steps (address bar, Back, Forward, Reload; Tab.nav keeps
    the step to take again), lets the page's own navigations through.
  - a page saved 5 of 6 downloads with no tap: without a tap, the first download of a page
    goes, the rest are refused with a toast.
  - App Grid Exec: the address's " ` $ \ percent-encoded (the spec's double escaping is
    read differently by parsers; not exploitable: no shell sees it).
  Held: markup in titles, lang, options, tab view, speed dial, suggestions stays text;
  popups 1/s; download names cleaned by Chromium, all in Downloads; App Grid name
  injection collapses to one line; 46 IPC channels x 25 junk x 3 senders: no exception,
  no setting changed, no prototype pollution.
  Not done here (left to the audit or later): closing a tab skips "leave page?" (Electron's
  close(); Chrome asks).
- **Compositor issues left**: the browser's ui compositor committing ~50/s while a page
  scrolls: EXPLAINED 2026-12-16 (PC probe tools/uicommits.mjs): only flings commit. 6 drags
  with flings: 101-125 commits (15-18/s over the run), each after SetNeedsAnimate +
  TickAnimations; the same drags stopped still before the lift (no fling): 3 (0.4/s, as
  idle); the floating bar off: no change. Chromium flings touch scrolls in the browser
  (FlingController, ticked by the ui compositor's frames through an animation observer), so
  each fling frame is an empty ui commit + composite. Chromium's design, in the prebuilt
  Electron: not removable without a fling of Myoni's own. Cost on the phone ~0.5 s of
  browser main in 12 s of scrolling. Whatever else turns up on more sites (cefview parked).
- **Fullscreen video turn button**: DONE on PC 2026-12-16 (87/87), PHONE OK 2026-12-16.
  - one turn only: a tap turns the picture a quarter clockwise, the next tap turns it back
    (main/index.js `case 'turn'`: 0 <-> 90; was 0 -> 90 -> 270 -> 0, upside down on the
    second tap). No animation either way, as before.
  - the glyph: Silica's icon-m-rotate (was icon-m-rotate-right).
  - setting "Video turn button" (Browsing, store turnButton, default on): off, fullscreen
    shows no button (for a landscape mode of Myoni's own, some day). m1test checks it.
- (Not needed now: YouTube's own controls worked again on the phone, 2026-12-16; probably
  a glitch. Reopen if seen again.)
- **Audit fixes** (OpenCode audit finished 2026-12-19; report private, outside the repo):
  DONE on PC 2026-12-19 (m1test 90/90, hostile, notchtest 25/25), unbuilt.
  - main/safefetch.js: favicons, web app manifest and icons, cover artwork fetched only from
    public addresses (each redirect re-checked, resolved first), at most their cap read.
    MYONI_TEST_LOCAL=1 (m1test) lets loopback through.
  - pickers and dropdowns: the shown tab only, one request at a time (another frame's gets
    nothing instead of taking the answer).
  - keyboard: typing goes only to the frame Chromium says has focus (webContents.focusedFrame).
    PHONE: check text fields inside iframes still get the keyboard.
  - permissions: private tabs keep normal tabs' blocks, never their allows; their answers go
    when the last private tab closes, with the private session's data (cleared then, not at
    quit); "Clear cookies and site data" also clears this run's answers.
  - cover folder: a private folder of ours or no cover, files never read or written through
    links; cover.c: scaling index in size_t, sizes capped, only the other-apps schemes sent.
  - camera.c: devices reference-counted, close waits for ioctl/mmap in flight (the UAF).
  - sfoshelper: input lines capped at 2 MB; keyboard text sent as at most 64 K chars around
    the cursor. Link menu: open/share/save only http(s) links; data: pictures only.
    Model downloads stop past their pinned size. Reader: a stale open is dropped.
  - Left open: alert() in frames sandboxed without allow-modals (no way to see the flag);
    the share sheet from same-site frames (Web Share allows it).
- **Audit round 2** (opencode, report 2026-12-20; it read 935029fd, before round 1's
  fixes): 29 findings: 25 already fixed by round 1 (the cover folder: ours and private; a
  process of the user's own outside sailjail could still write there, as it could do much
  more); #4's share part fixed, its copy/link-menu part refuted by its own second check;
  the 3 round 1 left open, fixed now: identity / fingerprint noise: hidden loaded tabs reload
  when next shown (once; lazy tabs load fresh anyway); Settings' Delete of the language
  models stops translating tabs, aborts downloads in flight and writes nothing after
  (generation count); model downloads also stop past the gzipped size (+64 K); CODEOWNERS
  covers gen-preload.py, electron-watch.py, myoni(-app).sh, app/package(-lock).json.
  Owner facts: main has no branch protection (CODEOWNERS advice only; the owner merges);
  at-spi2-core 2.60.8 is the 2.60 line's last, later fixes are in atk-bridge / libatspi /
  X11 (we ship only libatk), no advisories; third-party cookies and service workers: PC
  test (two HTTPS sites, a worker's own fetch and a page fetch it passes on) sends no
  cookie with the setting off (Chromium's blocking), and does with it on. PC: m1test
  97/97 with the models, hostile, trdel.mjs 6/6, fpr.mjs 7/7, swc.mjs.
- **Bing camera search** (operator 2026-12-19: result page bounced to Images): Bing's bot
  check (BotD) took Myoni for headless: Chrome, no plugins (emptied for the Android
  identity) and not Android by its test (needs 2 of window.orientation, onorientationchange,
  no SharedWorker) -> SRCHHPGUSR B=Q, and the result page 302s to /images. Fixed in
  preload/page.src.js: window.orientation + onorientationchange from screen.orientation
  (Android identity). PC: upload and Take photo reach the results. PHONE: to check.
- **Myoni in the "open with" chooser** (operator 2026-12-19): the package entry gets
  MimeType=x-scheme-handler/http;https, Exec ... myoni-browser %u; myoni-app.sh passes the
  address as myoni-open:<address> (only http(s)); main opens it in a new tab at start or in
  the running copy (second-instance). %post runs update-desktop-database. PHONE: chooser
  and cold start OK; a running Myoni only came up (log: no [run] line: lipstick raises a
  running app for its Exec line and drops the address). Then: the entry names
  X-Maemo-Service org.myoni.browser /browser org.myoni.browser.openUrl (as), which
  sfoshelper answers (sfos.cpp Opener: http(s) only; an empty call just raises); the
  package's org.myoni.browser.service starts Myoni through sailjail when nobody has the
  name. Web apps no longer take org.myoni.browser. PHONE: to check (contentaction's call
  format is from memory of its source: if links stop opening at all, this is why).
- **Keyboard in frames** (operator 2026-12-19, after the audit's focusedFrame check):
  w3schools' Try it (a frame the page writes: Electron runs no preload there, nor in
  TinyMCE/CKEditor classic frames) got no keyboard; Stripe/MDN (cross-site frames, their
  own process) got text but no Backspace (webContents key events reach the top page's
  process only). Now the parent's kbdfield follows the focus into written frames (and
  main accepts a frame holding the focused frame in its process), keys for cross-process
  frames go through the frame's preload (kbd:key: untrusted key events, then execCommand
  or the caret moved), and the preload's window/document listeners come back after a
  document.open(). PC: all four kinds pass (scratch kbd probe). Also: word prediction
  setting (default on; per focus "pred"), password values never sent to the keyboard,
  frames get the theme ratio for handles. LEFT: Stripe's frame drew Myoni's handles ~4x
  too big on the phone (not reproduced on the PC; vv.scale left out in frames and a
  [handles] frame: log line added); Chromium's own tiny handles and Cut/Copy/Paste menu
  in ordinary fields too (phone, old build: double/triple tap always; long press always in
  email/password, sometimes in text fields; taps after Myoni's selection). Blink (source
  read 2026-12-19): a field's selectstart stays in its UA shadow tree, so Myoni can't
  cancel it; any touch-made selection or caret in an editable gets is_handle_visible, and
  Chromium's quick menu comes with the handles (Electron takes every context-menu request,
  Myoni ignores them); a selection set from script has no handles, and setting the same
  one again clears them. Now: double/triple tap's mousedown cancelled in fields; and while
  a finger is down or 800 ms after, every selectionchange in a field sets the selection
  again (text: same range; password: caret at the end; email/number: collapseToEnd;
  editable: same anchor/focus). PC: the extra selectionchange shows the flag cleared after
  taps, taps on the caret, email taps, password long press. PC has no Chromium long press
  (CDP touches): the phone must show the long-press case. Email/number fields: no Myoni
  selection there (caret only).
  PHONE (build 202612192258, operator 2026-12-19): odeon.co.uk's email field took no text
  (PC: reproduced; collapseToEnd put the caret outside the field), the caret could no
  longer be dragged (that was CHROMIUM's insertion handle with its magnifier, which the
  cleanup hid), two taps on the caret still gave Chromium's menu (INSERTION_HANDLE_TAPPED:
  browser side, never reaches the page), backspace after a finished word typed it twice on
  MDN/w3schools and Stripe's address fields crawled (prediction on: sfoshelper dropped
  updatePreedit's replaceStart/Length, and the preedit was redone with one delete per
  character: n+1 input events a key), frame handles bigger still, a link opened from
  another app hid behind an open tab grid. Fixed on the PC: the cleanup only resets
  touch-made RANGES in text fields/textareas (password: caret), never carets, never
  email/number; preedit replacements passed through and applied as one select-and-type
  edit (PC: "hellohell" before, "hell" now; 5 input events for 5 keys, 15 before); a
  trusted keydown resets the preedit count; vv back in the frame handle size (numbers
  from the phone's [handles] lines next); the grid/menu/editor/panel close for a link
  from another app (ui:open 'page'). Phone log 23:52: Stripe's frame ASKED for the right
  size (dpr=2.5 vv=1 ratio=1.5 size=28.8 css px) yet drew ~94; the PC draws a 28.8 px box
  there at 28.8 (no zoom/transform): handles now measure themselves once drawn, put
  themselves right if 20 % off, and log "[handles] frame: drawn R css px for S asked".
  The D-Bus link route works on the phone ([open] lines).
  PHONE (build 202612192359, 2026-12-20): tab grid, odeon email, backspace, Stripe speed,
  long press OK; handles still enormous in Stripe ("drawn 28.8 for 28.8 asked": the BOX
  was right): Stripe's CSP (style-src, no 'unsafe-inline') blocks Myoni's shadow-root
  <style>, so the theme picture (canvas) drew at its own pixel size and the handles
  lost position/opacity/pointer-events (inherited none from the host: not grabbable,
  so no drag and no 2x zoom there). Now constructed sheets (adoptedStyleSheets: no CSP
  applies; PC strict-CSP page: 200 px canvas -> 20 px) for the handles and the swipe
  arrow, the canvas sized by its style property too. odeon/MDN/w3schools/Wikipedia
  have no such CSP. A second tap inside a field's selection gave Chromium's handles and
  menu (Blink HandleTapInsideSelection: SetShouldShowHandle + menu): that mousedown is
  cancelled and the caret put at the tap from the preload (input, textarea,
  contenteditable; PC: [6,11] -> [9,9]; the phone build kept the selection). Found on
  the PC: with prediction, a tap elsewhere in the field mid-word made the keyboard go on
  with its word there, deleting the text before the tap ("abc xyz" + "he", tap after
  "abc", "l" -> "ahel xyzhe"): a trusted pointerup with a word being typed now sends
  rs:1 (sfoshelper resets the keyboard, the page's count goes to 0; PC "abchel xyzhe"
  with the stand-in keyboard, which doesn't drop its word). Chromium's magnifier is
  TouchTextEditingRedesign only (ChromeOS), so the "zoom effect" is Myoni's 2x handle
  drag. w3schools Try it (preload-less written frame): Chromium's long press only;
  Myoni's selection would have to run from the parent (later). Operator: cursor drag
  works on odeon/MDN but with no magnifier, hard to place: Chromium's
  TouchTextEditingRedesign is built into Linux too, only off by default (ui_base_features:
  enabled on ChromeOS); MYONI_MAGNIFIER=1 (terminal) turns it on for a phone test (its
  magnifier on handle drags; also long-press drag and swipe-to-move-cursor, which may
  meet Myoni's swipe arrow). If good: on by default, else Myoni's own caret handle with
  the 2x zoom. PHONE (build 202612200042, 2026-12-20): Stripe handles, second tap, mid-word
  tap, odeon/backspace all OK; MYONI_MAGNIFIER=1: NO magnifier (switch removed again), no
  swipe clash; Chromium's caret handle drags, but taps on a word sometimes put the caret
  back at the end, sometimes did nothing, sometimes gave Chromium's menu (its handle's
  tap area). Silica (silica-ref TextBase.qml/Cursor.qml): no caret handle at all, a 2dp
  blinking line; press within itemSizeExtraSmall of the caret and move past paddingMedium
  -> the window scales 2x (same origin maths as the selection handles) and the caret
  follows the finger (touchOffset); a tap beside the caret steps one character, a tap on
  the space after a word goes to the word's end; Qt.inputMethod.commit() on tap/drag.
  Next: that, with Chromium's caret handle taken away (caret set again from script) where
  Myoni can set the caret (not email/number). Operator 2026-12-20: no 0.5.0, the cursor
  goes in 0.4.0. DONE (PC): plainSelection sets touch-made carets again (text, search,
  url, tel, password, textarea; contenteditable via collapse to the same place), so no
  Chromium caret handle; a transparent touch area (.g in the handles' root, touch-action
  none, its own non-passive listeners: the page's scrolling elsewhere untouched) over
  the caret, itemSizeExtraSmall wide, from the caret's top at least as tall, clipped to
  the field; moved past paddingMedium -> sh.drag {caret} with the selection handles' 2x
  zoom and grabMove/grabEnd; a tap -> Silica's onReleased (a character back/on within
  itemSizeSmall/2 on the caret's line, else the tap, the space after a word -> its end),
  or the click of a page element over the field (a password "eye"); a hold -> holdBegin,
  selects as anywhere. Passwords measured as dots (fieldBox never reads the text). PC
  (gr.mjs): input, textarea, contenteditable, password: caret 3 -> 7 by drag with
  scale(2), tap beside 7 -> 8, hold -> [6,11], eye click 1; all earlier probes, 90/90,
  hostile OK. LEFT: Chromium's menu when its caret handle is tapped
  (keeps the magnifier drag); Chromium's touch UI is tiny because Myoni zooms pages (2.5)
  at device scale 1: a device scale factor instead would size it (big change, later).
  Phone, build 202612200120 (2026-12-20): 1 no Chromium caret handle OK; 2 drag with the
  2x zoom works, but "the cursor is very thin and hard to grab"; 3 taps beside OK; 4
  repeated taps OK, but a tap on selected page text (not a field) brought Chromium's
  handles and at times its menu; 5 hold OK; 6 password OK; 7 typing/prediction OK; 8 on
  Stripe the focused field stayed under the keyboard. Causes and fixes (PC):
  2: at the page zoom (2.5, device scale 1) Chromium's caret is 1 device px (PC measure,
  cw.mjs: 3 px at a device scale of 2.5, 1 px at page zoom 2.5). Myoni now draws
  Silica's own (Cursor.qml: floor(Theme.dp(2)) px, 3 on the phone; 800 ms blink, reset
  on a move or text change) in the field's caret colour (its text colour for auto) and
  makes Chromium's transparent in that field (inline !important, put back with the style
  attribute as it was when focus leaves); not where the page hid the caret itself (an
  editor drawing its own) or the field can't be seen (opacity 0: editors' hidden
  textareas); Chromium's back where there is no place for it (an empty editable line).
  The touch area: centred on the caret's line (as high as itemSizeExtraSmall), not from
  its top down. ct.mjs 11/11 (position, colour, follows typing, transparent field,
  style put back, own-caret editor and see-through field left alone).
  4: Blink's tap inside a selection again, for page text: the tap's mousedown is
  cancelled when on the selection, and the selection let go of (as a tap beside it; the
  click still goes to a link). tn.mjs: before "world" kept and contextmenu sent, now ""
  and none.
  8: Stripe's demo checkout has its fields in a cross-site frame (js.stripe.com, log
  "a frame of another site"); the frame's window doesn't resize with the keyboard, so
  its scrollIntoViewIfNeeded never ran. Main now asks the focused frame (kbd:reveal) when
  the page's viewport shrinks with the keyboard up; scrolling into view goes up through
  the frames. rv.mjs: frame field at 804 on a 481 px screen before, in sight now.
  PHONE OK 2026-12-20 (test RPM 0.4.0-0.202612200203): caret, tap on a selection, Stripe,
  typing, passwords, the PDF viewer ("everything seems to hold up and work").

## Roadmap (operator 2026-12-24)

1. **0.5.0**: passwords (vault, generator, CSV both ways with Firefox, filling and saving;
   off by default), with all of 0.4.2 (keyboard, animations, links with spaces) and the new
   icon. 0.4.2 isn't released on its own. **Web apps parked** (operator 2026-12-24: unsure
   what they give, and Sailfish has at least three apps for them): "Add to App Grid" gone
   and with it the package's write access to ~/.local/share/applications, where a hacked
   Myoni could have planted an entry that starts outside the sandbox. The code stays
   (main/webapps.js, MYONI_WEBAPPS=1 for development and the tests).
   **Also in 0.5.0** (operator 2026-12-24), coded, PC only:
   - *Filter lists*: Settings, Filter lists: 12 lists, a switch each, where each comes from
     and its date. One engine per list, merged in the worker (LIST_SET 7); fetched from the
     projects themselves: Ghostery's copies were of August 2026 (Peter Lowe's of 2024) and
     had no uBlock filters-2025/2026. "!#if" lines decided for Chromium on a phone.
   - *Settings gone over*: sections Privacy, Passwords, Appearance, Browsing, Translation,
     Site permissions, Data, About; shorter texts. The performance log and trace only with
     the file ~/.config/myoni/debug.
   - *The log names no sites* (0.4.x's did, private tabs' too, up to 8 MB kept): addresses
     and host names left out unless that debug file is there; older logs emptied once.
   - *Passwords and the keyboard*: a password the page shows as text ("show password") was
     sent to the keyboard as ordinary text, with prediction on. Such fields now stay
     passwords for it (kbdfield.js hidden(); tools/kbdtest.mjs). Same kind of report as
     Atlantic's of 2026-12-01 (baltic-engine BACKLOG). Operator checks Sailfish Browser.
   - *Login forms*: fields in web components (Reddit), a name page that doesn't say it is
     one (Netflix). 24 real login pages tried on the PC, nothing typed.
   **Security check before 0.5.0** (operator 2026-12-24: all of it first): threat model,
   leaks, network, what we change around Electron, a hijacked page, native code, files from
   outside, passwords, the sandbox on the phone, build and release, the Cloudflare audit
   again. Leaks (2026-12-24, tools/privacytest.mjs): "Clear history" left visits in the
   database file, the download list and the icons; Chromium's DIPS journal kept names;
   private tabs' fields were learnable by the keyboard; their notifications stayed. Fixed.
   Network (tools/nettest.mjs, a sealed network with a made-up DNS): a dictionary fetched from
   Google (redirector.gvt1.com) though no page is spell-checked; with encrypted DNS on, the
   list servers' names asked in the clear. Fixed. Run nettest before each release.
   Around Electron (the built package): as meant (fuses, sandbox, nothing listening, pages see
   no Node); the log leaked pages' addresses through Chromium's own console lines
   (--enable-logging), fixed with --log-level=3 unless the debug file is there. Known limit:
   in-process GPU (needed for Wayland) runs unsandboxed in the main process.
   Hijacked page (tools/hostile.mjs, now in CI): the PDF view could write and download files with
   no tap; a page could fill the log; a background tab's permission question showed over the
   current page. Fixed.
   Native code (tools/nativetest.sh): analyzer, then camera, cover and sfoshelper under
   ASan/UBSan with broken input (some 500,000 requests, files and lines): nothing found. Not
   covered: gecko.cpp (needs the phone's cameras), the keyboard server's replies, the small
   preloads (analyzer only); eglshim's own test passed in the SDK, no sanitizer there.
   Files from outside (tools/filetest.mjs, in CI): a 214 kB site icon claiming 15000x15000 made
   the main process take 800 MB more; sizes are read from the header first now. Damaged PDFs
   and garbage filter lists: fine. Bundled pdf.js, Readability, Bergamot, autoconsent: no known
   holes (npm audit, pdf.js advisories), unchanged from npm but for Bergamot's marked fix;
   autoconsent has a newer 19.x (not a security fix that we know of).
   Passwords: the vault stayed open when the phone locked (now locked when the screen locks or
   goes off: sfoshelper hears mce, new runtime needed; to try on the phone); a shown password
   stayed on show after leaving Myoni; a copied password's 45 s stood still while the phone
   slept. Fixed. Lookalike addresses and other hosts of a site: as meant. Known limit: a page
   can draw a false Myoni panel, also over the whole screen in fullscreen; the master password
   alone opens nothing without the phone's file.
   Build and release: v0.4.1's packages carry this workflow's attestation for the tag, their
   JavaScript is the tag's and the generated preloads regenerate alike, and Electron is the
   official one but 4 fuse bytes. The signing key is only in the "release" environment, behind
   the operator's approval. Fixed: the blocker's page scripts were fetched unpinned from
   Ghostery's master (pinned in tools/deps.json now: bump it before a release); repo.sh left
   the imported key in a keyring. CodeQL's 29 alerts read: none a real hole. Known limits:
   the lists at build time are the day's; the SDK's packages come unsigned over https. main
   and the tags are not protected on GitHub (done 2026-12-26: rulesets against force-push and
   deletion on main and moving or deleting v* tags; private vulnerability reporting and
   Dependabot alerts on).
   Sandbox on the phone (tools/sandboxprobe.sh, 2026-12-26): writes reach only Myoni's own
   folders and what UserDirs, RemovableMedia and Audio grant; the App Grid folder is
   read-only; no way out on the session bus (no systemd, sailjaild or lipstick calls). Set by
   Sailfish for every app: dconf writable (Base), ofono and connman reachable (Internet),
   other apps' cover actions callable, the phone's among them (Base: owns coveraction.*).
2. **Electron 46**, about 5-6 January (47 on 2 March): its date doesn't wait for 0.5.0.
   A security deadline, not only a port (looked up 2026-12-27): Electron 45 is on Chromium
   156, which Google patches as Chrome's Extended Stable; Electron took nine of those
   updates over in 1-9 days, mostly 2. About 5 January that branch looks to move to 160
   (Electron 46's); from then on 45 has only what Electron picks itself (end of life 27 April).
   Aim: Myoni on 46 within two weeks of its release. Likewise 47 (Chromium 164).
3. Smoothness: stutters (Reddit), the first minutes after a fresh install.
   **0.6.0: strict mode** (operator 2026-12-24), see "Strict mode" below.
4. Tabs and everyday use: tab view as a list too (a choice beside the grid) and the sites'
   icons on the tabs (both operator 2026-12-24), inactive tabs, page for sites without HTTPS, encrypted DNS
   exceptions, WhatsApp links. Names and addresses in the vault. Filter lists: your own (by
   address, and own filters) and per country, as uBlock Origin has (operator 2026-12-24);
   a new list is one entry in adblock-worker.js LISTS, those not shipped need a first fetch.
5. Bigger or uncertain: landscape video, hardware video, DRM, a real 2.5x scale, the notch
   toolbar. Parked: web apps from the App Grid.
6. Ideas from Min.

## Strict mode (0.6.0; design 2026-12-24, nothing built)

For those who count permissions. A small extra RPM, **harbour-myoni-strict**, needing
harbour-myoni: installed = strict, removed = normal; one Myoni to build and test.
- **Sandbox:** the RPM owns /etc/sailjail/applications/harbour-myoni.desktop with
  `[X-Sailjail] Permissions=Internet;Downloads`; sailjaild merges it over the package's own
  entry (daemon/appinfo.c appinfo_parse_desktop, master; NOT tried on a phone). Microphone
  is only Audio under another name, so no Audio should mean no microphone. Camera.permission
  opens sensors and D-Bus names, not the camera devices: strict also sets SFE_CAM=off.
- **Settings, locked and shown as "set by strict mode":** http blocked unless allowed;
  content from other sites blocked and JavaScript off, both allowed per site; WebRTC off; no
  early connections; no translation downloads, no Google Lens; history and cookies gone when
  Myoni closes. Needs a per-site switch for scripts and other sites' content.
- **First:** record an idle Myoni's traffic. By the code its own connections are the
  ad blocker's lists (those turned on, fetched again once a week old, each from its own
  project: easylist.to, ublockorigin.github.io, pgl.yoyo.org, adtidy.org, fanboy.co.nz), translation downloads (asked for) and early connections. Strict: the lists that
  came with the package, no fetching.
- **Say plainly:** not anonymous (sites see the IP address), and many sites look broken until
  allowed. The normal package keeps its permissions (Internet, Audio, Microphone, Camera,
  Location, UserDirs, RemovableMedia).

## Backlog (keep an eye on)

- **Is Electron the right base?** (operator's question 2026-12-27.) Yes, for want of a better
  one: no engine builds, and pages have Chromium's sandbox and no Node. What that leaves:
  - Electron 46 in time (roadmap, point 2).
  - The GPU runs in the main process, outside Chromium's sandbox: a known limit, accepted.
    Chrome on Android doesn't sandbox its GPU process either (Chromium's
    docs/security/android-sandbox.md: "no privilege separation" from the browser), though
    it is a process of its own there. Strict mode: WebGL off, allowed per site. Try a
    separate GPU process again with each Electron major.
  - No Safe Browsing or anything like it. Perhaps a phishing filter list, off or on in
    Settings, Filter lists.
  - **Gone over 2026-12-27** (coded, PC only): the fuses are right (Electron 45 has no others
    of use here). The network process had no sandbox (Chromium's default on Linux): now on
    (NetworkServiceSandbox; MYONI_NET_SANDBOX=0 to compare), **to try on the phone**. Off for
    pages: WebUSB, WebHID, serial, WebXR, WebGPU, the advertising APIs, Chrome's built-in AI's.
    In CI: tools/surfacetest.mjs (the running browser's processes and pages) and
    tools/pkgcheck.py (the RPMs' fuses, switches, permissions, file modes).
    Kept, a choice: UserDirs and RemovableMedia (uploads from any folder or memory card; the
    whole main process can read them), Camera, Microphone, Location. Strict mode drops them;
    it could also turn off JavaScript's compiler (V8 --jitless: slower, no WebAssembly).
  - Node stays in the main process (Electron runs on it); the ad blocker's npm packages run
    there with all of Myoni's rights: read their changes before raising the versions.
  The README says these in short.

- **0.5.2** (operator 2026-12-29):
  - What sites are told, now per site (main/identity.js kindOf): "Desktop site", else the
    choice for the site (page menu, **Seen as**: Auto, Android, Linux; kept by registered
    domain in the table sites, a private tab's in memory), else the setting, whose new
    default is Automatic: Android, and Linux for LINUX_SITES (web.whatsapp.com, the only one
    seen to need it). Android stays the default: on 19 sites compared, Linux gave worse
    layouts on four (Amazon, Facebook, eBay, Google Maps), a real 2.5x scale doesn't change
    that. Decided as a navigation starts and at each redirect: the DevTools override for
    pages, and main/privacy.js writes User-Agent in every request (wc.setUserAgent in the
    middle of a load makes Chromium load the old page again). Service workers ask main by
    their scope (sw:sees). A stored "android" from before stays Android, not Automatic.
  - A site that refuses (403, or Cloudflare's check still there after 8 s): Linux offered,
    once a site and session, never by itself; refused as Linux too, back to Automatic.
  - Client hints a site asks for (Accept-CH) are sent, as Chrome does (identity.js Hints).
    eBay asks for three and never got them. Its search works on the phone with them
    (2026-12-29).
  - Page menu as high as its rows. Tab view: back left, Private right; site icons (ICO read
    by main/ico.js; SVG not). Speed dial: the window's height, 20 tiles, the pinned sites
    under a line next to the field.
  - Corners rounded by 16 units (main/corners.js: four small pictures over the views, not a
    clip). Not to be seen in the first build (phone 2026-12-29): a view without a layer of
    its own is painted under every page; setBackgroundBlur(0) gives it one.
    tools/cornertest.mjs looks at the composed frames.
  - Cover and tab view text about 15-20% larger. Tab view sharp on the phone, the cover
    not: lipstick multiplies a cover's colours by their alpha itself, and Myoni sent them
    premultiplied, so every soft edge came out twice as clear (measured on the phone's
    screenshot along the page picture's fade). Straight alpha now (runtime/js/cover.js).
  - Phone 2026-12-29, build 0.202612290125: Automatic, WhatsApp Web, eBay search, menu, tab
    view, speed dial, camera, scrolling OK.
  - The 13 findings left from the audit: fixed (fingerprint noise, PDF forms and links, the
    filter styles' sender, translation requests and downloads, dialogs, artwork, the address
    really connected to, the camera's start and stop, the release watcher, web app entries).
    The noise still doesn't reach workers, or a blank frame taken as window[0]; the camera
    fix is compiled and the fuzz tests pass, but gecko.cpp itself only runs on the phone.
  - Tests: tools/sitetest.mjs, tools/fptest.mjs, tools/cornertest.mjs (all in CI).
- **0.5.4** (operator 2026-12-31; tested on the PC only so far):
  - Back held: the tab's pages in the menu's place, the tab a link opened it from last. Back
    isn't there when there is nowhere to go; the site's name takes its place.
  - Tab view: a closed cover fades and the others glide into its place (each cover stays the
    same element, so nothing is drawn anew); they used to jump. The pull-down menu is always
    there: Recently closed tabs (20, in memory, with their pages and place; never private
    ones; Clear history forgets them), Close all behind it.
  - Settings, Site permissions: "Sites may ask to send notifications" (on); off, refused
    without a question, the sites allowed before keep it.
  - The reader view from myoni-reader://view/ instead of file:// (as the PDF viewer).
  - The installed Myoni drops Chromium's debugging switches (DevTools port or pipe, js-flags,
    ...) unless the file "debug" is in the profile; MYONI_DEBUG_PORT needs it too.
  - Site icons that came while the tab view showed were never drawn (the bar's preload
    didn't let the message through): fixed.
  - Test: tools/tabviewtest.mjs (in CI).
  - Second round (operator 2026-12-31, after the first phone test):
    - Page zoom: every site's in Settings, a site's own in the page menu (in Private tab's
      place; private tabs from the tab view). Reset settings at the bottom of Settings.
    - New defaults: Ecosia, cookie pop-ups not answered, third-party cookies allowed, tabs
      button left. A profile from before keeps the old ones (store.js BEFORE_054). Qwant
      added; the blur setting gone, the floating bar always blurs.
    - Settings and the glass show the wallpaper again: Sailjail hid it since 0.3.0. The
      profile lets Myoni read ~/.cache/ambienced/com/jolla/components/bgimages.
    - Back held: an icon on the first page only. No Back to a new tab's empty page.
    - Discourse: its loading screen no longer docks the bar; a topic opened from the list has
      its counter lifted at once. The bar's outline even all the way round.
    - Test: tools/settingstest.mjs (in CI).
    - The bar jumped for a few frames as it folded and unfolded (phone, 0.5.4's test build;
      so since M4.11): its view was resized to the strip, and showed its last picture at the
      new place until it had drawn again. Now the view keeps its size, in a frame (a plain
      View) that is as big as the strip: what shows and what takes taps. On the PC: every
      frame looked at (tools/cornertest.mjs), taps beside the strip tried with a real pointer.
    - Third round (operator 2027-01-01): folding, Back fades with the other buttons and all go
      down with the glass; no low rounded corners while the keyboard is up (corners.js);
      a page is told of fullscreen by a resize event when none comes by itself (under the
      floating bar it has the whole window already; some players centre only then), and the
      look for bars at the bottom leaves fullscreen pages alone.
    - Haptics (operator 2027-01-01), where Silica has them and nowhere else: onto an item of
      the tab view's pull-down menu (pulldown_highlight), its fully open point
      (pulldown_lock), each time a hold selects more text (feedback_press_weak), a cover
      closed with its x (close_app). sfoshelper asks ngfd on the system bus ("Play", as
      libngf-qt); Base.permission allows it already; the user's vibration settings hold.
      Silica has none for buttons, switches, list menus or going back.
    - Fourth round (operator 2027-01-01; first five of that round's phone tests OK): the docked
      toolbar has the floating one's tint over the page's own colour at its lower edge, no
      wallpaper. Docked by something that goes away again, it floats again: opened or closed by
      a tap (Discourse's post scrubber; not kept for the site's next visit), or hidden or taken
      out of the page (a cookie banner Myoni answers). preload/page.js: a quick look after each
      tap, and every 0.4 s while it is open. A navigation that hides with scrolling stays docked.
    - YouTube's fullscreen video upright was at the top, the floating toolbar on or off: only
      when presented with Linux (centred as Android, seen on the PC in one visit, and in the
      phone's log). Its player measures itself as the resize comes, 3 to 24 ms before the page
      is told it is fullscreen, and nothing tells it after. So the page gets a resize message
      at 30 to 1300 ms while the picture isn't in the middle. outerWidth/outerHeight are never
      less than the page's size (its player on Android centres in them).
    - tools/settingstest.mjs covers these with local pages, in two halves.
    - Fewer bot checks (operator 2027-01-01). Checks compare one readout with another; a probe of
      what a page can learn found contradictions of our own. Fixed: the request headers' order
      (rewritten ones came last: main/privacy.js inOrder); the values Myoni gives (screen size,
      plugins, graphics chip, orientation, noise) go through a Proxy of Chromium's own function,
      no source of ours to print, and a page's traps get nothing; the ad blocker stopped
      DataDome's and part of PerimeterX's scripts: the setting "Let bot checks through"
      (botChecks, on; BOT_CHECKS), fingerprinting services stay blocked; document
      picture-in-picture and the font list off. Left: device-width media queries and the page's
      styles see device pixels (needs a real 2.5x scale); desktop-only keyboard and window
      controls APIs; permissions not asked yet read "denied", not "prompt" (Electron's check
      knows yes or no only). Not done on purpose: the Google Chrome brand, made-up Android
      APIs. The user agent should not change during a visit (Cloudflare): "Seen as" does.
      tools/sitetest.mjs. Whether real sites ask less: phone.
  - Issue #3 (Xperia 1 IV, Adreno 730), from the reporter's log of 0.5.3, two faults:
    - No picture: ANGLE hides BGRA on Qualcomm (bgraTexImageFormatsBroken), Chromium asks for
      it all the same for the tiles the GPU draws. Same on the PC with
      --enable-angle-features=bgraTexImageFormatsBroken. On Adreno the processor draws the
      tiles now (sfe-run.sh, SFE_ADRENO); SFE_ADRENO=bgra is for the reporter to try.
    - The crash at start: the cover named a window surface that was gone
      (swapahead.c sfe_with_main_surface; runtime/native/test/test-window.c).
    - Reporter, 2027-01-01 (test-0.5.4-1): the flicker is gone, with and without
      SFE_ADRENO=bgra; less CPU with it, no errors in its log. So bgra is the default on Adreno
      now and "cpu" the way out (one phone seen).
    - That phone composites 60 times a second and the frame clock said 90 (sfe-run.sh): the
      clock now finds the screen's rate from the moments lipstick asks for a frame
      (eglshim/ratefind.h; test/test-rate.c, eglshim/test "rate"). Starts at 90; 60, 90, 120.
    - Left: no glide after the finger lifts on that phone? Asked for a log with [drag]/[fling].
    - chrome://gpu opens when typed, with the debug file only.
    - Firefish's patch 0010 (Firefox, same phone), pointed to by the reporter: its flicker came
      from redrawing only the changed part, which Chromium doesn't do here. Taken from it:
      lipstick's globals are all asked for before the first window (eglshim/globals.h), as
      hybris looks for them only once (test-globals.c).
- **After testing 0.5.0** (operator 2026-12-27), left:
  - Tab view thumbnails: only tabs loaded in this session have one. Either save the
    thumbnails, or show the tabs not active in this session in a compact list, as Firefox
    on Android does.

- **A Sailfish Electron runtime, apart from the browser** (operator 2026-12-20, after a
  chat about it): Electron and our platform parts as a runtime any arm64 Electron app can
  use (an app.asar and a .desktop file), Myoni one app on it. After 0.4.0, in this order:
  (1) the repo split: runtime/ (Electron, fuses, eglshim, libgtkhide, libatk, camera.c,
  cover library, sfoshelper, the launcher) and app/ (the browser), the launcher passing
  the app's id, D-Bus name, cover folder name, window marker and log folder (now fixed
  to Myoni: libmyonicover's myoni-cover-<pid>, WINID / myoni-browser, sfoshelper's MPRIS
  identity and org.myoni.browser, myoni-app.sh's log paths); the JS glue from app/main
  (theme, notifications, lipstick and cover, Transfers, keyboard) as a module, maybe on
  npm (electron-sailfish). (2) a second app on it (Electron's hello world, then a real
  asar) to find what still assumes Myoni. (3) only then two RPMs: sailfish-electron<major>
  (the major in the name, so two can be installed side by side and each app depends on
  the one it was tested with) and a small harbour-myoni needing it; for Chum, OpenRepos
  and Harpoon (no Jolla Store anyway). Already apart: build.sh's myoni-update.tar.gz is
  everything but Electron's own files (10 MB of 135). Fuses are the runtime's, for every
  app (fine as policy). Each app keeps its own sailjail profile. Runtime majors at
  Electron's own dates (above: 46 about 2027-01-05, 47 2027-03-02).
  STARTED 2026-12-21, before the release (operator: "then the split"): stage (1) done on the
  PC, not on the phone yet. Part 1 (85f1601): runtime/ = native/ (moved), tools/fuses.py,
  sfe-run.sh (the generic start: Sailfish environment, graphics, preloads, log; Myoni's
  myoni-app.sh keeps Myoni/web apps/links and passes SFE_EXE, SFE_LOG, SFE_RUN_LINE,
  SFE_APP_NAME, SFE_ORG, SFE_DBUS_NAME (only Myoni itself, not web apps), SFE_OPEN_PATH);
  sfoshelper reads those (ident.h), so Myoni keeps org.myoni.browser, /browser and
  org.sailfishos.coveraction.org.myoni.pid<n>.id1; the helper's own interfaces are
  io.github.HouseOfBorgia.SailfishElectron.Cover/.Transfers; libsfecover.so,
  libsfecam(-gecko).so, sfe-camtest, $XDG_RUNTIME_DIR/sfe-cover-<pid>, SFE_COVER, SFE_CAM,
  SFE_TOUCH_TIME, SFE_SWAP_AHEAD, SFE_KBD(_PREDICT), SFE_DEBUG_PORT (MYONI_DEBUG_PORT still
  works); the preloads find the browser process by SFE_EXE (myoni); the launcher is built
  per app (CMake SFE_APP_ID, SFE_START_SCRIPT). Part 2: runtime/js = electron-sailfish
  (Helper: sfoshelper + keyboard bridge, was app/main/kbd.js; Theme: was app/main/theme.js,
  SFE_THEME_*, forUi(iconNames) with Myoni's list in index.js; Cover: lipstick's cover
  protocol, buttons (setActions), links (open), raise, background, from app/main/
  lipstick.js, which keeps what Myoni's cover shows, its play/pause and OUTSIDE; setLog);
  app/package.json "electron-sailfish": "file:../runtime/js" (npm links it; build.sh copies
  it into the bundle). PC: m1test 90/90, perf.mjs 17/17, hostile, sleep.mjs 17/17, vx.mjs
  12/12 also with the module copied as in the bundle. LEFT for stage (2) (a second app will
  show): the page half of the keyboard bridge (app/shared/kbdfield.js, inlined by
  gen-preload.py) belongs with runtime/js; cover.c's scheme list for other apps is Myoni's
  (to be the app's: SFE_OPEN_SCHEMES?; a generic app wants https: to the browser); web
  notifications (app/main/notify.js) stay Myoni's, a generic notify() for apps later; the
  binary is still named myoni (SFE_EXE) until stage (3) names the runtime's; ~25 comments in
  runtime/native still say Myoni.
  PHONE 2026-12-21 (build 0.4.0-0.202612210107, 358e8095…): split works (start, cover, links,
  camera, keyboard, Transfers). Word prediction: on in page fields (Stripe's name field 20
  preedits), never in the address bar (inputmode url; as before the split). Notification
  taps never reached the tab, before the split too: lipstick's tap calls activate from a new
  connection each time (:1.189..:1.192, lipstick is :1.21), which the lipstick-only check
  refused. FIX coded (unbuilt): activate is taken from any caller but only for a
  notification of ours that is out (sfos.cpp noteLive), the ids random 31-bit
  (app/main/notify.js), so nobody on the bus can guess one; cover buttons stay lipstick-only.
  PC m1test 90/90.
  STAGES (2) AND (3) DONE ON THE PC 2026-12-21 (operator: before the release; "installing
  the browser installs Electron too, like in Atlantic": atlantic-browser Requires its engine
  packages, unversioned, from the same repository). Two RPMs from one build.sh:
  sailfish-electron45-45.8.2-<rel> (packaging/sailfish-electron.spec) installs the runtime in
  /usr/lib64/sailfish-electron45 (sailjail whitelists /usr/share entry by entry but leaves
  /usr/lib64 alone, so every app's jail sees it): Electron's files with the binary named
  electron (fuses set), stand-ins, ATK, libEGL.so.1, sfoshelper, preloads, sfe-run.sh, and as
  its resources/app the loader (runtime/loader: SFE_APP_DIR, else the first argument that is
  an app folder; sets name, version, app path; hands require('electron-sailfish') the
  runtime's own copy, resources/app/node_modules; runs the app's main). harbour-myoni
  (Requires sailfish-electron45 >= 45.8.2-<the same build's release>) is only Myoni's folder
  in /usr/share/harbour-myoni: app/, myoni-app.sh (the runtime's folder written in at build,
  @SFE_RUNTIME@; a sfe-run.sh beside it wins, the ~/myoni bundle), icons/; Myoni finds them
  from __dirname (index.js HOME), not execPath. Releases: Myoni's MYONI_RELEASE n, the
  runtime's n.<Myoni's version> (1.0.4.0), as its files change between Myoni's releases;
  local builds the same 0.<time> for both. release.yml publishes both with attestations and
  one SHA256SUMS; the notes install both. The ~/myoni bundle = runtime + Myoni in one
  folder (myoni.sh: EXE electron, SFE_APP_DIR=$D/app; unpack into a fresh ~/myoni, the old
  one's binary is myoni). Stage (2), the leftovers: kbdfield.js moved to runtime/js
  (globals sfeKbdField, sfeKbdHere; app/shared/kbdfield.js is a link to it, build.sh copies
  with -L; electron-sailfish exports kbdFieldScript); cover.c's schemes are the app's to say,
  SFE_OPEN_SCHEMES (comma list, read once at start; unset: the old list); runtime/js/notify.js
  Notifications (random ids, show, close, onClick, onClosed, event) under Myoni's notify.js,
  which keeps sites, permissions, tabs; runtime comments say "the app" where they meant the
  runtime. CI made only page.js of the three generated preloads: now all *.src.js. PC: a
  hello app on the runtime (name 1.2.3, its own userData, the runtime's electron-sailfish);
  Myoni through the loader: m1test 90/90, hostile 18 ok, pdfx 17/17, pdfform 12/12, pdfformk
  (keyboard in the PDF and the address field), wf 8/8, lv 7/7, ct 11/11, lowmem 4+7, sleep
  17/17; myoni-app.sh hands both layouts the right folders; a notify unit test 10/10;
  rpmbuild of both specs on stand-in folders: paths, Requires, Provides right. Not built for
  the phone yet. LEFT for release machinery: an RPM repository (Atlantic: gh-pages, signed)
  so that installing harbour-myoni alone pulls the runtime in; until then both files by hand.
  Whether Harpoon installs two RPMs of one release: unknown, to check.

- **One package again (0.5.1, 2026-12-28; operator's OK).** harbour-myoni holds the runtime
  too, in /usr/lib64/harbour-myoni; it obsoletes sailfish-electron45. Why: the App Grid
  removes only the package that owns the icon (sailfish-installationhandler,
  removePackageByDesktopFile), so 290 MB stayed behind; and Harpoon set to "System
  installer" failed on a clean phone (error 13, nothing provides sailfish-electron45):
  that helper installs one file at a time, Myoni first. Nothing lost in download size:
  each Myoni release asked for its own runtime build anyway. runtime/ stays apart in the
  source; the two-package specs are in git at cdab90c, for the day a second Electron app
  wants the runtime.

- **RPM repository (release machinery, 2026-12-22)**: on GitHub Releases (operator: "the github
  pages will not work. It has to be on github releases"; a first version deployed to Pages,
  55c2ecc, was replaced the same day). Release files have no folders (<base>/<tag>/<name>,
  base https://github.com/HouseOfBorgia/myoni/releases/download), so <base> is the baseurl:
  libzypp's <baseurl>/repodata/repomd.xml is file repomd.xml of a prerelease tagged
  "repodata" (metadata only; Harpoon skips prereleases, and it has no RPM), and the packages'
  locations are <tag>/<name>, the files of the version's own release: no copies, and
  GitHub's limit for a release file is 2 GiB (not git's 100 MB). GitHub answers a file with
  one redirect (to release-assets.githubusercontent.com) and takes range requests; libzypp
  follows redirects. tools/repo.sh signs the two RPMs (rpmsign, version 4 RSA/SHA-256,
  checked with only packaging/RPM-GPG-KEY-myoni) and writes that layout (createrepo_c on
  <site> with the RPMs in <site>/<tag>/, gzip metadata for any libzypp; repomd.xml signed,
  the key beside it as repomd.xml.key; myoni.repo and RPM-GPG-KEY-myoni in repodata/ too;
  every location checked). release.yml: the publish job signs with the release
  environment's secret MYONI_REPO_KEY (refuses without it) and makes the metadata before
  anything is published; checksums and attestations are of the signed RPMs; after the
  release it makes the "repodata" prerelease the first time and replaces its files: new
  names first, repomd.xml and .asc last, then the old files go (a client refreshing in
  those seconds can see a mismatch and must refresh again). The repository holds the
  latest release only. ci.yml makes the layout from each build with a throwaway key
  (artifact repo-check, two days). Found: Sailfish ships GnuPG 2.0.4 as gpg2 only (the
  last GPLv2 one; libzypp checks with it), which signs version 3 with SHA-1 unless told:
  hence an RSA key, --digest-algo sha256 and --no-force-v3-sigs. Harpoon (source read):
  installs a release's other RPM with the app when the app requires it and the vendor
  matches (both empty), one transaction; only the app's own same version is refused. Each
  Myoni release also re-ships the runtime with release 1.<Myoni version>, so every update
  downloads it again (98 MB): a runtime release number that changes only with the runtime
  would need Harpoon to skip an already installed companion (later). Done on GitHub
  (operator's OK, 2026-12-22): the repository key (RSA 4096, no expiry, no passphrase,
  fingerprint 27F84E992678B47B08AEA9FC8ECFB9D34C2BCEF2; public half packaging/RPM-GPG-KEY-myoni,
  private half the release environment's secret MYONI_REPO_KEY, a copy and the revocation
  certificate kept off the repo by the operator); the release environment needs the
  owner's approval and takes v* tags only. Pages, turned on for the first version, is off
  again and its github-pages environment deleted. PHONE (2026-12-22, throwaway key,
  dir: repo of this layout, build 0118): rpm --import of the key, zypper addrepo (GPG check
  on), zypper refresh verified and read the metadata; after removing both, pkcon install
  harbour-myoni listed sailfish-electron45 too ("The following packages have to be
  installed: harbour-myoni..., sailfish-electron45..."): installing Myoni pulls in the
  runtime. v0.4.0 PUBLISHED 2026-12-22 (owner approved the publish job): both RPMs signed
  by the repo key, attestations from release.yml at the tag, the "repodata" prerelease's
  metadata pointing at v0.4.0/<name>; a fresh install through Harpoon works (operator).

- **0.4.1 (2026-12-22): two caret bugs, and the first run of the release machinery on a
  fix** (operator: "push it to github. I want to test the pipeline works", no phone build
  first). (1) A backspace after a caret drag put a word from elsewhere in the field at the
  caret ("meteor shower", caret dragged into "meteor": "metshoweor shower"): caret round
  2's window router (touches on the handles and the caret's touch area stop before the
  page) also kept the pointerup from shared/kbdfield.js, so the keyboard was never told
  the caret had moved, and with prediction its backspace took back the word at the old
  place. select.js's kbdTell() now tells the bridge after a handle drag, a caret drag and a
  tap on the caret (selCaretMoved: page.js/pdf.js kf.moved(), written.js through the
  parent's kit, the bar through a 'myoni-caret-moved' event to ui/bar.js's bridge). (2) A
  caret drag whose finger slipped above or below the field jumped to the text's start or
  end (address bar, GitHub's search; not Google's padding-less textarea): the point was
  kept inside the field's border box, whose padding above/below the text answers start/end.
  intoField(): a one-line field's line middle, a textarea's padding box less padding and at
  most the last line's middle. PC: probes (bar + padded input + padded and tight
  textareas + a three-line textarea) all keep the caret, the stand-in helper sees the new
  cursor after each drag; ct 11/11, pdfx 17/17, pdfform 12/12, pdfformk 12/12, m1test
  90/90. Phone check after the release (it installs over 0.4.0-1). Local test builds after a
  release need the version bumped first (0.4.0-0.<time> is older than 0.4.0-1), and their
  runtime (release 0.<time>) is older than the published one: install only harbour-myoni.
- **0.4.2 (2026-12-23): the keyboard's stale word, and ways in and out for the UI.**
  The backspace bug went on after 0.4.1 ("caret" typed, deleted, "c" typed: the word was
  back). Sailfish forum 1468, 14046, 34928: the same in Android apps, whose text also
  reaches the keyboard through a bridge. In maliit's source (InputMethodQuick::update) a
  state without surroundingText reads as an empty field with the cursor at -1, and
  kbdfield.js left the text out while a word was being typed, and always in rich-text
  editors. A Qt field never does. Now: the text without the word while composing, the
  caret's line in editors, a 1500-character window of long fields, and a report whenever
  the caret moves (selectionchange). If the keyboard still brings back a word that isn't at
  the caret, apply() keeps it out of the field (ghost). Whether this cures the phone's
  case isn't known: main/kbdtrace.js writes what the keyboard was told and sent while the
  file ~/.config/myoni/kbd-trace exists (kbd-trace.log beside the log, user-only,
  passwords left out). UI: panels slide in from the right, dialogs from below, the tab view
  grows, the menu and address editor rise, list menus unfold; closing goes the way back
  (bar.css "ways in and out", bar.js leaving). Not web pages themselves: a page's own
  transition would mean holding the old page back. PC: m1test 90/90, hostile, keyboard
  probe 19/19, caret probes. All in harbour-myoni; the runtime package needn't change.
  Phone 2026-12-23 (0.202612230154): seems to work, animations there. The 20 px black at
  the bottom is lipstick's cornerAvoidance (half of the 40 px radius): gone with dconf
  /desktop/sailfish/silica/rounded_corners all zeros. Phone-wide, so a tweak in the
  README, not something Myoni sets.
  A Google Maps link from another app opened no tab, a GitHub one did (operator
  2026-12-23): openLink refused an address with a space in it, silently, and Sailfish may
  hand %20 over as a space. Now taken and encoded again; control characters still refused,
  and a refusal is logged. The phone's log agrees: three links reached Myoni, one
  tab. A line break after the address is taken too.

- **A real 2.5x device scale instead of page zoom** (2026-12-22, after the caret round 2: with
  it Chromium's own caret and handles would be the right size, and the page-side caret with
  its site cases could go): a post-release probe. Blocker from the CEF probe (2026-12-08):
  Chromium sends its input region in DIPs, lipstick (no fractional scale) takes it as pixels,
  so only about a third of the screen took presses. A Wayland shim in the browser process
  (as cover.c and swapahead.c rewrite requests) would scale the input region and check the
  touch coordinates; Myoni's own sizes (bar, keyboard area, theme units) assume page zoom
  and would need going over. Not Silica's look either way (no drag zoom on Linux, Chromium's
  Cut/Copy/Paste bubble). First step: one test build, does touch work at a real 2.5x.
- **Translate in the text selection toolbar** (operator 2026-12-16): a Translate button for
  the selected words, as the page menu's. Needs the selection's language, which a page's
  lang attribute doesn't give (a quote, a comment in another language): language detection
  first, the operator's LiteRT kit with MediaPipe's language detector (see the Bergamot
  entry in 0.4.0), then the words through main/translate.js and the answer in a notice or
  a small panel.
- **Rendering around the notch** (operator 2026-12-18: in 0.5.0; 2026-12-19: out of 0.5.0,
  far down the backlog, Jolla to be asked for a fix). Known since
  2026-12-09: lipstick-jolla-home's XdgWindowWrapper.qml (Jolla, closed) sizes every
  xdg-shell window to the screen minus topAvoidance = max(corner/2, cutout) and
  bottomAvoidance = corner/2 (plus the keyboard), at y = topAvoidance over a black
  Rectangle. Measured from the M4.1 screenshot: 66 px black at the top, 20 px at the bottom
  (1032x2272 screen; Myoni gets 2186), about 26 + 8 CSS px at zoom 2.5. Silica apps (wl_shell
  + qt_extended_surface, WindowWrapper.qml) get the whole screen and pad their headers by
  Screen.topCutout (dconf /desktop/sailfish/silica/cutouts, rounded_corners).
  Investigated again 2026-12-18 in lipstick's source (github sailfishos/lipstick, Dec 2026)
  and Sailfish's qtwayland (mer-5.6):
  - nothing a client sends gets past it: xdg_toplevel set_fullscreen/set_maximized are not
    implemented (also why fullscreen video keeps the band), set_window_geometry uses the
    size only, wl_surface.attach offsets go nowhere (y is a QML binding), a bigger buffer
    only hangs off the bottom;
  - subsurfaces (a coloured strip above the window, on Myoni's own connection as cover.c
    does): qtwayland makes them child items, but SubSurface never maps its surface and
    QWaylandSurfaceItem draws only mapped surfaces: never drawn;
  - a second role on Chromium's surface: lipstick reads "xdgSurface" when it makes the
    window; the xdg wrapper is chosen for good;
  - alien_manager (Android windows) is open to any client: spoofing Android, no.
  Routes left:
  1. Jolla: honour xdg_toplevel.set_fullscreen (lipstick C++, open source, PR possible)
     and/or a window property in XdgWindowWrapper.qml (QML only, Jolla's). Helps every
     xdg app (Firefox, Flatpak) and fullscreen video. Forum post + PR, timing theirs.
  2. Patchmanager patch (root, opt-in, community route): XdgWindowWrapper.qml drops the
     cutout/corner avoidance for windows carrying a window property Myoni sets on its
     main surface (cover.c already sets SAILFISH_COVER_WINDOW there and lipstick reads
     it). Patchmanager's last release 3.2.12 (2025-03): check it runs on the phone's OS.
  3. Myoni side, needed by 1 and 2: when the window comes back full height, read the
     cutout and corners from dconf, start the page below the cutout with the band in the
     page's theme-color (else its top colour), Myoni's own panels under it with headers
     padded as Silica's PageHeader, the bottom bar padded for the corners. Testable on
     the PC with a faked window size.
  Built 2026-12-19 (uncommitted, for 0.5.0; operator: 2 and 3 now, 1 later; the 0.4.0 tree
  before it saved in scratch/040-before-notch): extras/patchmanager/xdg-cutout-fullscreen
  (patch made against the phone's own XdgWindowWrapper.qml with diff; WindowProperty for
  CUTOUT_MODE, so it takes effect after the window maps; patch.json "compatible" waits for
  the phone's release number); cover.c sets CUTOUT_MODE = "FullScreen" (MYONI_NOTCH=0: not);
  index.js notchDip (latched the first time the window is taller than screen - notch),
  pages/reader/fullscreen video at y = notch, the bar at the bottom as before, panels over
  the whole window with --cutout-top headers; the band = window background (setBand): the
  page's top colour from the preload (elementFromPoint at the top edge, walking up; the
  canvas by CSS propagation; theme-color behind a picture; resampled when a scroll settles;
  only while pcfg.band), the reader's background, black in fullscreen; "darken all pages"
  darkens a light colour. tools/notchtest.mjs 15/15 (MYONI_THEME_CUTOUTS, new theme.js
  override), m1test 97/97, hostile 19/19 unchanged.
  Phone, 2026-12-19 (RPM 0.4.0-0.202612191212, patched file copied in by hand, no
  Patchmanager; dconf cutouts [[310,0,414,66]], rounded_corners 35 top / 40 bottom):
  failed both ways. Stock: a deeper strip, because lipstick's XdgToplevel first configures
  every new window to the whole compositor (1032x2272) before the wrapper's requestSize
  (2186), and the latch took that moment. Patched: the window went to 2272 only after the
  keyboard's next show/hide (log t=10.73); until then 2186 with the false band, which
  looked like stock. So: notchDip decided at each size, never latched (short by <= notch/2:
  under; <= 2 x notch: lipstick's room, not under; more: the keyboard, as before), band back
  to black when not under, "band #rrggbb" log lines (first 20); the patch also sends the
  size itself when CUTOUT_MODE arrives (onCutoutFullScreenChanged -> 0 ms Timer ->
  requestSize(maxSize)), since onMaxSizeChanged sent nothing then; QML parsed with Qt 6.10
  qmlformat (from a Flatpak's PySide6). notchtest now replays the phone's sizes with a faked
  screen: 22/22. Not yet seen on the phone: whether the band shows the page's colour (the
  test reads the window's background colour, not painted pixels).
  Phone, 2026-12-19 second run (RPM 0.4.0-0.202612191242, patched file v2): the patch works
  (whole screen at t=1.24, right after the cover link; screenshots lit to row 2271, stock
  stops at 2251), pages below the notch, tab view under it with its grain, keyboard fine.
  But the band stayed black (0,0,0) while the log had the page's colour (The Guardian
  #041f4a = the pixels at row 70): BaseWindow.setBackgroundColor never reaches the screen
  on the phone (the PC paints it: headless --ozone-dump-file frames, software and
  SwiftShader alike), while web content shows there (the tab view's grain under the
  notch). So the band is now web content: a popup of the bar (window.open('about:blank',
  'myoni-band') from the bar, allowed only then, adopted by a WebContentsView under the
  others: in the bar's process, no renderer of its own), opened the first time the window
  is under the notch (stock phones never open it), coloured by executeJavaScript,
  reopened after a bar crash (3 tries). notchtest checks the view's painted colour, place,
  process and stacking: 25/25.
  Phone, third run (RPM 0.4.0-0.202612191306): the band takes each page's colour exactly
  (The Guardian #041f4a, Google's dark grey, black in fullscreen video). Not what the
  operator wants: content should go on under the notch as it scrolls (iOS, Silica's
  flickables), not stop at a band. Not possible as it should be with Electron's prebuilt
  Chromium: iOS keeps fixed and sticky headers below the notch while the scrolled content
  shows above them (WebKit's obscured insets); Chromium has that only on Android (its
  browser controls, display cutout safe areas), nothing a Linux build or Electron can set.
  Putting the page under the notch and padding it instead would leave every top:0 header
  (and centred logos) half behind the camera. Possible later: a Chromium/Electron of our own
  with obscured insets, or CDP Emulation.setSafeAreaInsetsOverride for the few sites that
  use env(safe-area-inset-top) (not checked in Electron 45). The code (routes 2 and 3) stays
  out of main: operator 2026-12-19, it goes on a branch of its own (`notch`) once commits are
  allowed, out of 0.4.0 and 0.5.0 (the tree before it is in scratch/040-before-notch). The
  phone's hand-copied file goes back to Jolla's (/home/defaultuser/XdgWindowWrapper.qml.orig).
  Jolla report drafted for the operator to post (forum-bug-xdg-notch.md, outside the repo):
  it asks only for the window part, an opt-in for xdg windows to get the whole screen.
  4. Last resort: a Wayland proxy thread in the browser process that turns Chromium's
     xdg_toplevel into wl_shell (+ qt_extended_surface for visibility/close), so lipstick
     gives the plain wrapper. No root; but every message (frames, touches) takes one more
     hop, popups and configure need emulating, the keyboard no longer shrinks the window
     (Myoni would resize from kbd.cpp's updateInputMethodArea). Days of work and a risk to
     the smoothness.
- **The notch as Myoni's toolbar** (operator 2026-12-23; later: it needs the patch or Jolla's
  fix, routes 1-2 above). The strip in the page's colour: the lock on the left, the address
  on the right (about 103 CSS px, 15 letters). An address that doesn't fit scrolls past once
  when the page loads, then rests on the site's own name, cut at its end
  ("saaristomeri.ex…"), a cut subdomain before it ("…m.sailfishos.…"). A small toolbar
  bottom right: back (only when there is somewhere to go), search, tabs, menu at the far
  right (used least, hardest to reach); it shrinks on scrolling down. Fullscreen video hides
  all. Without the patch: today's bar. Clickable mock-up: scratch/notch-mock.w2sZ/index.html.
- **Web apps from the App Grid** (M4.4 route: Link + x-url-handler opener): the operator
  will look at them again once the app is nearly done (2026-12-13).

- **cefview.github.io/QCefView/ scrolls awfully** (operator 2026-12-16, build …2354): still
  bad after the autoconsent cap; the only site so far. Parked: if more sites scroll like
  this, look for what they share. Known from the phone trace ("To investigate", 2026-12-15):
  Doxygen layout (content in an inner scroller #doc-content, transparent), its interactive
  TOC changing classes on every scroll (a main frame per frame; commits wait on a busy
  compositor thread), 1920x1080 screenshots shown at 100 px; 74 draws/s of 90.
- **Start-of-drag jump** (2026-12-12): a drag stands still, then the page catches up ~30-45 px in
  one frame. Chromium starts the scroll ~3 ms after it hears the finger past its 15 px slop
  and the page moves the next frame, but the first move it hears of is already ~45 px from
  the touch-down point (myoni.sh "start, step by step"). Felt in Sailfish Browser on yle.fi
  too, not in other Sailfish apps: probably the site (yle.fi's header bar). No page touch
  listener was blocking (0 of 15 drags). Watch other sites.
- **Kick at the lift** with the default scrolling: the first fling step ~1.2-1.3x the finger's
  last one (Chromium's fling resampling); mild, may be part of the natural feel.
- **Desktop-only layouts** (palemoon.org): Chromium desktop ignores the meta viewport; at page
  zoom 2.5 pages with an ~800 px minimum width scroll sideways. Zooming them out to fit
  (M4.3) was worse on the phone (small text) and is out. The full fix = device scale 2.5 +
  Blink's mobile viewport settings (bigger change); not wanted now.
- **WhatsApp links** (wa.me, api.whatsapp.com): open the WhatsApp app instead of its web page,
  if Android App Support gives the app a link handler on Sailfish (to check on the phone).
- **date/time/color inputs**: date and time inputs work on the phone (operator 2026-12-22);
  colour unchecked.

### Features to add (operator, 2026-12-14)

- **Tab view pull-down menu, always there:** at the top of the tab view whenever it's
  scrolled to the top (Silica's PullDownMenu), no press and hold first. Items: Close all,
  and recently closed tabs.
- **Recently closed tabs** (this session only, in memory): reopen from the pull-down menu.
  Electron's `navigationHistory` may restore a tab's back/forward list too (to check);
  else the address alone. **Both done in 0.5.4.**
- **Inactive tabs:** tabs not used for 14 days go into a collapsed section at the end of the
  tab view (a dropdown). Needs each tab's last-use time kept with the saved tabs.
- **Translations:** Chromium's page translation belongs to Chrome, not Electron. The
  candidate is Firefox's own (Bergamot, MPL-2.0): runs on the phone in WebAssembly, no
  page text leaves it, a model downloaded per language pair. Speed on the phone to check.
  (If this meant Myoni's own UI in other languages: a separate, smaller item.)
- **Allow notifications** (Settings switch): off, sites can't ask (refused without a prompt).
  **Done in 0.5.4.**
- **HTTPS preferred; HTTP off by default** (Settings "Allow HTTP sites"): Chromium's
  HTTPS-First mode is Chrome's too, so Myoni's own: an http:// page is asked for over https
  first; a site without HTTPS gets Myoni's page with "Load over HTTP" (remembered per site),
  or loads straight away with the setting on. **Partly done in M3.5 (2026-12-15):** the
  setting "HTTPS first" (on) tries https and falls back to http silently for the session;
  still to do: the warning page with "Load over HTTP" and the per-site memory.
- **Back button only when there's somewhere to go back to:** hidden (not greyed) otherwise.
  Decide whether the site's name moves into its place or the row keeps its spacing.
  **Done in 0.5.4:** the name moves.
- **DNS over HTTPS** in Settings, with exceptions: Electron's `app.configureHostResolver`
  sets secure DNS app-wide (off / automatic, which falls back to the system's DNS / secure,
  with a chosen server). Per-site exceptions aren't in that API (to check: Chromium may
  already skip local names); otherwise they need another route. **Done in M3.5
  (2026-12-15)** without exceptions: "Encrypted DNS" off / Quad9 / Mullvad / Cloudflare,
  secure mode; exceptions still open.
- **Pinned tabs** (operator 2026-12-15): tabs kept first in the tab view, small, not closed
  by Close all, reopened at start; possibly **tab groups** too (named, collapsible sets
  in the tab view, as Chrome on Android has them). Needs the saved-tab format extended.
- **Speed dial on the new tab** (operator 2026-12-15): a new tab shows bookmarks (and
  maybe most-visited sites) as a grid of tiles with icons, instead of the address editor
  alone. Fits the tab view's tile look; decide whether the editor still opens with it.
- **Passwords, form filling and moving to and from Firefox** (operator 2026-12-23: "watertight and
  secure"; design 2026-12-24). **P1 and P2 built 2026-12-24 for 0.5.0**: main/vault.js (file,
  matching, CSV), vault-host.js (its process; locking ends it), passwords.js, shared/logins.js,
  ui/passwords.js; tests tools/vaulttest.mjs (with a real Firefox 162: import, re-import,
  changed, older and exported passwords) and pwtest.mjs. As built: scrypt N=2^17 r=8 p=1
  (128 MB); master password at least 10 characters; "off by default" = no vault until it is
  set up; a frame must be of the tab's site, every frame above it too; not in web apps
  (own profiles). Not built: names and addresses, Sailfish Secrets, lookalike warning beyond
  showing punycode. **Audited 2026-12-24** (own second pass, THREAT-MODEL S9; nobody outside
  has): fixed a failed master password change that took effect with the next save (a full
  disk; the old password then opened nothing), forms that send to plain http (no key), forms
  whose fields hide their properties. Tests: tools/vaultfuzz.mjs (each file operation failing,
  a full disk, killed while saving, damaged files, random CSV; in CI), tools/pwmem.mjs (what
  stays in memory after locking: some copies of the master password in the toolbar's process).
  To check on the phone: the clipboard cleared from another app, the keyboard's suggestions,
  the app switcher. Wanted: lock when the phone locks. Replaces the earlier Sync and
  password manager entries; Min 1.35.8's source (Apache-2.0) was read as a model, not copied.
  What it protects against: hostile sites, frames and scripts; a page's renderer taken over
  (it gets the login filled there, no other); a copied or stolen profile or backup;
  passwords leaking to logs, the clipboard, the keyboard. What it can't: a program running
  as the user, outside a sandbox, while the vault is open (it can read Myoni's memory), root,
  or a site's own injected scripts once its password is in the field.
  - Vault: one file in the profile, mode 600, written whole (temporary file, fsync, rename,
    the previous one kept). A random 256-bit vault key encrypts it as one AES-256-GCM blob,
    fresh nonce each write, the header authenticated, so neither sites nor the number of
    logins shows. The vault key is wrapped by a key from the master password (scrypt,
    parameters in the header, tuned on the phone to about 1 s, at least 64 MiB). Node's own
    crypto, no crypto of ours. No recovery of a forgotten master password: said when it is set.
    An old copy put back can't be prevented, only noticed at best.
  - Not Electron's safeStorage (Min's way): without a desktop keyring Chromium's key is a
    fixed one. Sailfish Secrets as an optional unlock later: its daemon tells apps apart by
    itself (the separate access control isn't there, says its README), its API is C++, and
    Secrets.permission is one more sandbox opening. Fingerprint only through it.
  - Lock: at start, after 5 min (1/5/15/60 min) unused, when Myoni has been in the background that
    long, on "Lock now" and on exit. Wrong tries wait longer each time. Buffers holding keys
    are zeroed; JavaScript strings can't be, so passwords are decrypted one at a time.
  - Where: a vault process of its own (utilityProcess), which alone holds the key. Main asks
    it for logins by origin; the toolbar gets site and user name, a password only for Show
    or Copy; a page never gets a list. The master password is typed in Myoni's own dialog
    in the toolbar's view, never in a page: kind "password", so no text to the keyboard.
    The keyboard still sees the keys pressed, as in every app.
  - Matching: scheme, host and port of the frame, taken by main from senderFrame.origin.
    Exact host; www. aside. Another subdomain only if the user links it to that login. http
    never filled. No opaque origins, sandboxed frames, PDF viewer, reader. A frame of
    another site than the tab's: not filled at first. Punycode shown for lookalike hosts.
  - Filling: a key symbol in the toolbar when the page has a login form (its preload tells
    only "a login form is here"). The user taps it and picks the login in Myoni's own UI,
    which no page can cover or fake a tap in. Main then checks that the tab, the frame, its
    document and its origin are still the same, sends the login to that one frame, and the
    preload (isolated world) fills visible fields only. Never on load, never submitted.
  - Saving: asked after a submit that seems to have worked, in the toolbar, with host and
    user name; never in private tabs; "never for this site" kept. Updates ask too. New
    passwords from crypto.randomInt, offered for autocomplete=new-password.
  - One-time codes: autocomplete=one-time-code left to the user. TOTP secrets not kept
    beside the passwords.
  - Addresses and names: the same vault, picked the same way; shows which fields it will
    fill and fills no hidden ones. Card numbers: only if asked for, never the CVC.
  - Copy: cleared after 45 s if the clipboard is still ours.
  - Never in the log, the crash report, the keyboard trace, page:* messages, the saved
    session. Core dumps off for the vault process (to check in sailjail).
  - Firefox: CSV files moved by hand, both ways (operator 2026-12-24). No Mozilla account
    Sync (needs a client ID registered by Mozilla), no extension (Firefox gives extensions no
    access to its logins, bug 1324919; it would have to replace Firefox's own manager).
    - In: Firefox's export (url, username, password, httpRealm, formActionOrigin, guid,
      timeCreated, timeLastUsed, timePasswordChanged). Matched by guid, then by site and
      user name; the newer timePasswordChanged wins. A summary first (new, changed, same),
      nothing written before the user agrees, a copy of the vault kept. HTTP-auth logins
      (httpRealm) are kept but not filled in forms.
    - Out: the same columns, but guid left empty. Firefox's import (LoginHelper.sys.mjs,
      read 2026-12-24) takes a row whose guid it knows as it is, older password or not;
      without one it matches site, form address and user name and the newer
      timePasswordChanged wins. So formActionOrigin and the times go back as they came. A
      changed user name becomes a second login in Firefox. To test with a real Firefox.
    - Deletions don't travel in a CSV: delete on both sides. Myoni lists what is missing
      from a full Firefox export, and never deletes by itself.
    - The file is plain text: master password again before an export, mode 600, and Myoni
      offers to delete it after an import or once it has been moved. (Deleting on flash
      storage doesn't surely erase.) Never opened from a web page or a link.
  - Bitwarden's CLI (linux-arm64 builds): the master password through its environment or a
    pipe, never on the command line (Min does that); the session key in memory only.
    1Password's CLI: not checked on the phone. Both behind the same interface as the vault.
  - Order: P1 vault, unlock, list, generator, CSV both ways. P2 filling and saving. P3
    addresses. P1 and P2 ship together, off by default
    until the operator has used them.
  - Tests before release: a hostile page set (hidden and covered fields, a frame swapped or
    navigated between pick and fill, lookalike and subdomain hosts, sandboxed and opaque
    frames, fake taps, prototype tampering, a compromised renderer calling every IPC),
    damaged and rolled-back vault files, a marker password searched for in the log, trace,
    session, profile and backups. Then an outside review if one can be had: "watertight" is
    a goal, not something our own tests can prove.
- **More from Min** (2026-12-23, ideas, not promised): always open chosen sites in the reader
  view; search the text of visited pages (off by default, never private tabs; the text is
  stored on the phone); `!` search shortcuts in the address bar. Smaller: a calculator in the
  address bar, user scripts.

### To investigate or debug (operator 2026-12-15)
- **Frame drops and text ghosting** (operator 2026-12-16: occasional drops, first load jerky;
  white text on black (outland.no) "loses antialiasing" and trails a slight ghost while
  scrolling, "like 60 Hz or lower"; not on a 60 Hz or a 120 Hz Android). Phone traces through
  MYONI_DEBUG_PORT (tools/phonetrace.mjs, 20 s first load in a private tab + 20 s loaded):
  display 80-84 swaps/s; while scrolling viz drew 97-98% of 90 Hz frames (skipped 2.8% / 1.7%,
  nearly all "Swap throttled": the swap blocks in hybris until lipstick's frame callback; draw
  start -> swap done p50 8.3-8.9 ms of 11.1). eglswap log agrees: 1.6% gaps > 17.5 ms (79
  ours, 47 lipstick's, 0 GPU). 99.3-99.7% of displayed frames carry a new page frame, none
  dropped; fling ticks, touch forwarding and page scroll updates on time (< 1% late).
  Chromium's ScrollJankV4 says 16-19% janky, but from presentation times the shim's frame
  lock makes up (first grid point after the swap): an artefact. First load: GPU thread busy
  67% (raster + compositing on one thread, in-process GPU), raster tasks of 18-30 ms there,
  page scripts up to 430 ms. Not causes: the bar's fold animations (late 2.2% with, 2.0%
  without), outland's per-frame JS/commits (no link to janky frames), the bar blur.
  Text in Chromium's output (tools/phonesharp.mjs on the phone): scroll offsets snap to whole
  device pixels at rest, sharpness the same at every offset (0.1%) and the same moving as
  still at the same place (screencast of 459 frames while scrolling). So Chromium hands
  lipstick sharp frames, a new step each ~90 Hz frame; the ghosting happens after that
  (lipstick's presentation or the panel). Next: slow-motion video of the screen.
  Slow-motion video (operator, Pixel 9a 240 fps, outland.no, 15 s; block matching per
  capture frame, sub-pixel steps between clean frames, phone motion taken out through the
  sticky header): the panel changes picture on a steady 90 Hz rhythm (2-3-3 capture frames);
  4 repeated refreshes in ~11 s of motion (~0.4%, the occasional hitch, as in the trace);
  each picture is clean, no trailing copy (dark levels x5) and no softer text than when
  still; doubled text only in capture frames that straddle a switch (camera, any screen); no
  flicker banding. After lift (fling) steps are even (within ~5% measuring noise). With the
  finger down steps are uneven, e.g. 13.7, 8.0, 15.3 video px: 8-19% of refreshes > 25% off
  their neighbours = the likely "ghost, like 60 Hz" (eye follows the text, uneven steps
  double its edges). Trace agrees: Chromium's steps are rougher than the finger's own
  (original deltas median 7-11%, p90 24-28% -> provided median 14-15%, p90 37-38%). Cause:
  LinearResampling samples the finger at frame_time - 5 ms and extrapolates past the newest
  touch, capped at min(8 ms, dt/2); touches ~85 Hz against 90 Hz frames, reaching the
  renderer with ~3 ms jitter (12% of drag frames get no touch, 4% two), so the cap bites:
  short step, then a long one. Chromium 156 feature ResampleScrollEventsLatency
  (mode/fixed_ms/value/<ms>, default -5; overrides the experimental prediction latency).
  Simulation of the phone's timing (scratch rsim.py): -5 ms -> p90 45%, 19% > 25% off;
  -12 ms -> 0.3%; -14 -> 0%; cost ~7 ms more lag behind the finger. Test without a build:
  tools/myoni-try.sh <ms> (copy of the installed launcher + the switch + MYONI_STATS=1,
  [drag] lines): 12 vs 5. Open: does the ghost also show while coasting (then: panel; try
  max vs low brightness, and black lifted to ~#060606).
  Phone 12 vs 5 (operator: "very minor difference"; [drag] page-side jitter median 34% vs
  46%, stalls 11.0/9.9%, doubles 16.9/17.5%): not what the operator sees. Their words: moving
  text loses brightness and turns purple ("halation"), full again when scrolling stops.
  Second video (closer, 240 fps, 4955 frames; scratch vcolor.mjs): the camera sees it. Lit
  text while moving vs still within 1 s: brightest pixels -7% in clean hold frames (-12% in
  switch frames), green against red/blue -4% / -6% (G/avg(R,B) 0.948 still -> 0.893 in fast
  scrolling); it comes back gradually over ~6 refreshes as a fling slows (steps shrinking
  below the stroke width). Camera exposure can't shift hue that fast: the light itself
  changes. Fits OLED pixels starting from fully off (#000) being slow to light, green
  slowest: text moving more than its stroke width each frame lands on black pixels every
  frame. Test: tools/smear.html (left #000, right lifted, tap to step #030303..#1c1c1c),
  served from the PC at http://192.168.2.6:8000/smear.html (USB network), in Myoni and in
  Sailfish Browser. If the left dims in both and the lifted side doesn't: the panel (driver
  without pre-charge/overdrive); Myoni could lift black a few levels (e.g. the eglshim
  blending one full-screen quad before each swap) and Jolla should hear of it.
  Operator: left dims in Myoni AND Sailfish Browser (and, less, in Brave): the panel.
  Black lift CODED (unbuilt, PC 90/90): eglshim draws one full-screen triangle before each
  swap, blend equation MAX with (k, k, k, 0), so every channel >= k/255 (idempotent: buffer
  age / partial redraws stay right; alpha untouched; mid-tones unchanged), in the swapping
  ES3 context with all touched GL state read and put back (program, VAO, draw FBO, viewport,
  colour mask, blend enable/equations, scissor/depth/stencil/cull/discard/coverage);
  compiled clean in the SDK (-Wall -Wextra). Level from EGLSHIM_LIFT or the file
  EGLSHIM_LIFT_FILE (re-read every 2 s); index.js sets the env to <userData>/black-lift and
  writes the setting there (atomic rename). Test RPM 0.4.0-0.202612161308 (levels 0/3/6/10
  to choose from): operator "best with lifted more", the others unnecessary -> one switch
  "Black/white OLED fix" (Browsing, store oledFix, default on) = level 10 (#0a0a0a), off = 0
  (PC 90/90, unbuilt). Forum bug report drafted (baltic/forum-bug-oled-smear.md). Still to
  see on the phone: near-black mura. GPU cost (phone log, 0.4.0 test RPM, busy 2-s windows):
  [swapahead] GPU wait per frame 0.47-0.56 ms without the lift (this run off + two 0.3.0
  runs, ~11k swaps) -> 1.31-1.56 ms with it (level 6/10, ~8k swaps): ~+0.9 ms of 11.1, likely
  the full-screen pass reloading the frame from memory (Chromium flushes before the swap).
  Gaps > 17.5 ms 2.2% off / 2.8-2.9% on (small sample, noise level). Acceptable; a lead if
  power matters (draw only where needed would need Chromium's redraw region).
- Performance, phone trace of cefview.github.io/QCefView/ (Doxygen, operator 2026-12-15, 12 s
  of scrolling through MYONI_DEBUG_PORT): 73.6 draws/s of 90; scrolling all on the compositor.
  (1) FIXED: autoconsent's leftover detection passes (detectRetries 20, each waiting for a DOM
  change) ran during scrolling, 22-36 ms each, ~16 in 12 s, on any page without a pop-up;
  consent.js caps detection at 10 s into a page (PC: 9 passes during a late scroll -> 0).
  (2) the browser's ui compositor commits ~50/s while a page scrolls (631 commits in 12 s,
  0.5 s of browser main), the same with barBlur off (608): not the blur; minor, a lead for
  later (Wayland frame callbacks / EGLSHIM timing). Browser main's other 3.8 s: Wayland
  input dispatch, mojo IPC, spread out. (An early count of "18 real commits" was wrong.)
  (3) site's own: interactive TOC changes
  classes every scroll (a main frame each frame; commit waits on a busy compositor thread,
  WaitForCommitCompletion 0.5 s), 1920x1080 screenshots shown at 100 px.
- Reddit (operator 2026-12-15, build 0.3.0-…1358): (1) picture carousels in the feed didn't
  swipe (arrows worked): FIXED, cause Fanboy's Mobile Notifications
  `reddit.com##+js(prevent-addEventListener, touchmove)` (added in 0.3.0 for the app sheet)
  took every touchmove listener, the carousel's too; adblock-worker.js DROP leaves that line
  out (AdGuard's `touchmove, .preventDefault()` keeps the scroll lock away), LIST_SET 5;
  m1test checks the shipped engines; PC: post and feed swipe, feed still scrolls after 40 s.
  Found by A/B against v0.2.0 + the carousel's listeners (touchmove missing) + the scriptlet
  list. (2) some feed videos don't play but do on their post page: on the PC v0.2.0 does it
  too (VaapiVideoDecoder DecoderStatus 5 -> PIPELINE_ERROR_DISCONNECTED, several players at
  once); the phone's cause unknown: Myoni now logs "media error" lines (the tab's DevTools
  agent, Media domain: error, decoder, size, players) for the operator's next try.
  Phone (build …2143): no media errors; the play button of some feed videos takes no taps
  (seek, mute, settings work). PC (touch emulated, software decoding like the phone): all
  feed videos play, blocker on or off; not reproduced. Added "tap on player" log lines (what
  was under the finger, click or not, the video before / 1.5 s / 6 s after); operator to try
  with "Hide annoyances" off, then the ad blocker off (operator suspects a list).
  SOLVED 2026-12-15 (live through DevTools on the phone, MYONI_DEBUG_PORT + ssh -L): Reddit's
  blocking "use the app" sheet (configured-xpromo-modal, "global_feeds_30_sec") opens after
  some 7-8 videos; the lists hide it, but open it marks its portal container
  data-blocks-background-playback and every feed video is held (play() itself works). Fix:
  adblock-worker.js ADD `reddit.com##+js(remove-attr, data-blocks-background-playback,
  [data-blocks-background-playback], stay)` (LIST_SET 6); proven on the phone's live page.

- **castlabs Electron (ECS)**, github.com/castlabs/electron-releases: Electron builds with
  Widevine DRM (Netflix, Spotify, Disney+, ...), from castlabs. To find out: whether
  there are Linux arm64 builds and a Widevine CDM that runs on arm64 Linux (Google ships
  Widevine for Linux x64, and for ARM only in ChromeOS); their licence and the
  VMP-signing rules for apps; how far behind upstream Electron they are; and whether our
  patches and stubs (GTK, EGL shim, preload libraries) apply unchanged.
- **Landscape video**: problems with videos in landscape (turned fullscreen) to debug on
  the phone; collect what goes wrong (sizing, controls, rotation back).
- **YouTube's own player controls**: some didn't work right; fine again on the phone
  2026-12-16 (probably a glitch). Reopen if seen again.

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

## Updates (M3, proposed 2026-12-14; operator: "the updates should not be tardy")

Read with Doyensec's "Building a Secure Electron Auto-Updater" (2026-02-16, SafeUpdater:
Ed25519 over sha256+version, SHA-512 in a signed manifest, owner-only temp files; threats:
downgrade, integrity, race between check and install, untested builds on the stable
channel). Electron's autoUpdater has no Linux support and electron-updater checks no
signatures on Linux, so Myoni's own, small.

- **What is installed:** the harbour-myoni RPM only (root-owned /usr/share/harbour-myoni,
  /usr/bin/harbour-myoni). Nothing Myoni runs is in a user-writable place (the ~/myoni
  tarball is for development only). Root installs go through Sailfish's own package
  installer (PackageKit), which asks the user; an app can't install by itself.
- **Signing (publisher):** an Ed25519 release key per channel (stable, test): the
  stable app trusts only the stable key, so a test build can't be served as stable. Each
  release: a manifest {channel, version, electron, chromium, minVersion, security, notes,
  files [{name, size, sha512}], issued, expires}, signed over its exact bytes, and each
  RPM signed over `sha256(file)|version|channel` (Doyensec's message, the channel added).
  The RPM also GPG-signed (rpmsign) for a repo. The keys are GitHub environment secrets,
  given only to the approved publish job (below). The manifest can name the next public
  key (rotation).
- **On the phone:** check 30 s after start and every 6 h (a few kB over HTTPS, Chromium's
  network stack). Accept only if: the signature verifies with the built-in key; channel is
  the app's; version > installed and >= minVersion and >= the highest version seen before
  (an old signed manifest replayed is refused: rollback of the metadata itself); not
  expired. Download the RPM into Myoni's own data dir (mode 0700; inside sailjail only
  Myoni writes there), hash while downloading, then verify SHA-512 and the signature on
  the finished file, read-only, right before handing it over. Then the bar shows "Myoni
  <version> is ready (security fixes)" with Install: Sailfish's installer takes the
  verified RPM, the user confirms, Myoni restarts. rpm itself refuses downgrades.
- **Not tardy:** the manifest expires (14 days) and is re-signed on every release and by a
  weekly heartbeat; past that, Myoni says it can't confirm it's up to date (someone
  withholding updates: the attack the article leaves out). Security releases: the notice
  stays (a dot on the menu) and comes back daily until installed.
- **Publisher pipeline: GitHub Actions** (operator 2026-12-14: everything on GitHub, the
  updating via Actions). The phone downloads without logging in, so releases are public.
  Required reviewers on an environment (an approval before a job gets its secrets) exist
  on Free/Pro/Team plans only in public repos, and public repos run Actions for free.
  The source repo is public since 2026-12-14 (below), so it holds the workflows, the
  signing keys (environment secrets) and the GitHub Releases itself (a separate
  releases repo, proposed while the source was private, isn't needed).
  - watch (cron every 3 h): Electron's releases for the major in use; a new patch
    release starts a build with it
  - build: the community Sailfish Platform SDK image (coderus/sailfishos-platform-sdk,
    5.1.0.11, pinned by digest; used by github-sfos-build) for the native parts, the
    stubs from its target's libraries; Electron's zips and at-spi2-core pinned by sha256
    in tools/deps.json (tools/fetch.sh); the RPM (ci.yml, M3.2)
  - test: the PC checks (tools/m1test.mjs, x64 Electron under Xvfb); no publish on a fail
  - sign + publish: environment "release" with the operator as required reviewer (a push
    notification, approve in GitHub Mobile), branch/tag restricted; signs the RPM and
    the manifest, uploads the GitHub Release (stable.json at releases/latest/download)
  - heartbeat (weekly, no approval): re-signs only the freshness record (latest manifest's
    hash + expiry) with a separate timestamp key, which can't sign releases: its theft
    could only make an old release look current, which the highest-seen check and
    expiry still bound (TUF's timestamp role, small)
  - actions pinned by commit SHA, workflow permissions minimal, no third-party actions
    holding secrets
  - Trust: GitHub (the operator's account) is the root of trust; the approval is by the
    same account, so its 2FA (a hardware key) is what guards the releases
  Target: a build with Electron's new patch release ready for approval within ~2 h of it;
  on phones within 6 h of the approval.
- **Residual risk:** a process of the same user outside sailjail could swap the verified RPM
  before the installer reads it (no file descriptor can be handed to it). That process
  could already rewrite the user's desktop entries; out of scope, as the article's
  "race condition" needs local access too.
- **Decided (operator 2026-12-14):** distribution through GitHub Releases (main), Chum
  and OpenRepos; not the Jolla Store for now (far behind on updates). The source repo
  goes public (people should be able to take part): one repo then holds the source, the
  workflows and the releases. Public doesn't weaken the signing: the keys are environment
  secrets, never in the repo; workflows from fork pull requests get no secrets; the
  release environment takes only main and release tags; workflow changes need the
  owner's review (CODEOWNERS, branch protection); outside contributors' workflow runs
  need approval. Publish after one approval (proposed; the operator can switch it to
  automatic later). Chum builds from the public source on OBS; OpenRepos takes uploaded
  RPMs. The in-app updater offers the GitHub release whichever way Myoni came.
- **Before going public** (audit 2026-12-14: 28 commits, author "Baltic <baltic@localhost>",
  no keys, tokens or e-mail addresses in the files or the history):
  - licence: GPL-3.0-or-later (operator: GPL-3; "or later" as the GNU project advises):
    LICENSE (gnu.org's text), SPDX tags in our 66 source files, package.json, README.md.
    The parts from others keep theirs: autoconsent and Atlantic's private texture
    MPL-2.0, Readability Apache-2.0, gecko-camera's header LGPL-2.1+ (all fit GPL-3.0;
    The Browser's GPL code can come in later)
  - app/ui/gi-*.png (made by tools/glass-png.py from Silica's graphic-shader-texture.png,
    Jolla's theme, not open): now made at start by theme.js glass() from the phone's own
    texture (identical pixels with the SDK's copy); the images and the script are out of
    the tree. They were in one commit, b0b8415 (the tip on GitHub then)
  - tools/build.sh: the PC's paths are settings now (MYONI_WORK, MYONI_DOWNLOADS,
    ELECTRON_VERSION, SFDK, SFDK_WORKSPACE, SFOS_TARGET), defaults as before
  - route (operator 2026-12-14, "A"): the private repo is renamed myoni-private and kept
    as the archive of the old history; a new public HouseOfBorgia/myoni gets the history
    rewritten without the images and the script, and with the PC's home path in the old
    build.sh versions written as $HOME. Every commit id differs from the archive's

## Jolla Store, to ask Jolla before submitting

- chroot inside sailjail (Chromium's sandbox)
- bundling NSS and other libraries outside the allowlist
- package size (~100+ MB)
- H.264/AAC patents
- the FAQ is from 2023 and names only armv7hl/i486

Until then, distribute through our own signed repo or Chum, using the store layout from
day one.

## Open questions

- **License:** decided 2026-12-14: GPL-3.0-or-later (see "Before going public").
  - Min (Apache-2.0) and Ghostery (MPL-2.0) fit it.
  - Code from The Browser (GPL-2.0+, LGPL-3.0) can come in.
