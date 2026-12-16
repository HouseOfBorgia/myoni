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
      | 46 | 160 | 2027-01-05 | 2027-06-22 | port Jan-Feb 2027 (after its first patches), release by March |
      | 47 | 164 | 2027-03-02 | 2027-08-17 | port by June 2027 |

      Rhythm that follows: one major port every 8 weeks or so, each done before the one
      it replaces reaches end of life; staying one major behind the newest is fine (three
      are supported), two behind gives under 2 months of fixes.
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

## Backlog (keep an eye on)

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
- **date/time/color inputs** probably open the same untouchable desktop popup the dropdowns did
  (unchecked).

### Features to add (operator, 2026-12-14)

- **Tab view pull-down menu, always there:** at the top of the tab view whenever it's
  scrolled to the top (Silica's PullDownMenu), no press and hold first. Items: Close all,
  and recently closed tabs.
- **Recently closed tabs** (this session only, in memory): reopen from the pull-down menu.
  Electron's `navigationHistory` may restore a tab's back/forward list too (to check);
  else the address alone.
- **Inactive tabs:** tabs not used for 14 days go into a collapsed section at the end of the
  tab view (a dropdown). Needs each tab's last-use time kept with the saved tabs.
- **Translations:** Chromium's page translation belongs to Chrome, not Electron. The
  candidate is Firefox's own (Bergamot, MPL-2.0): runs on the phone in WebAssembly, no
  page text leaves it, a model downloaded per language pair. Speed on the phone to check.
  (If this meant Myoni's own UI in other languages: a separate, smaller item.)
- **Allow notifications** (Settings switch): off, sites can't ask (refused without a prompt).
- **HTTPS preferred; HTTP off by default** (Settings "Allow HTTP sites"): Chromium's
  HTTPS-First mode is Chrome's too, so Myoni's own: an http:// page is asked for over https
  first; a site without HTTPS gets Myoni's page with "Load over HTTP" (remembered per site),
  or loads straight away with the setting on. **Partly done in M3.5 (2026-12-15):** the
  setting "HTTPS first" (on) tries https and falls back to http silently for the session;
  still to do: the warning page with "Load over HTTP" and the per-site memory.
- **Back button only when there's somewhere to go back to:** hidden (not greyed) otherwise.
  Decide whether the site's name moves into its place or the row keeps its spacing.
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
- **Firefox Sync passwords** (Mozilla account): Electron has no password manager (Chromium's
  is Chrome's), so Myoni's own comes first: offer to save on a login, fill on the next
  visit, stored encrypted (Sailfish Secrets, or the profile). Then Sync: sign in to the
  Mozilla account, fetch the passwords collection from the Sync server, decrypt it on the
  phone (Mozilla's application-services, MPL-2.0, has the protocol). To check: whether a
  third-party client needs its own OAuth client ID from Mozilla.

### To investigate or debug (operator 2026-12-15)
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
- **YouTube's own player controls**: some don't work right in Myoni; to debug on the
  phone (which controls, fullscreen or not).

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
