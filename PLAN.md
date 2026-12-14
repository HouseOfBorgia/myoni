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
  or loads straight away with the setting on.
- **Back button only when there's somewhere to go back to:** hidden (not greyed) otherwise.
  Decide whether the site's name moves into its place or the row keeps its spacing.
- **DNS over HTTPS** in Settings, with exceptions: Electron's `app.configureHostResolver`
  sets secure DNS app-wide (off / automatic, which falls back to the system's DNS / secure,
  with a chosen server). Per-site exceptions aren't in that API (to check: Chromium may
  already skip local names); otherwise they need another route.
- **Firefox Sync passwords** (Mozilla account): Electron has no password manager (Chromium's
  is Chrome's), so Myoni's own comes first: offer to save on a login, fill on the next
  visit, stored encrypted (Sailfish Secrets, or the profile). Then Sync: sign in to the
  Mozilla account, fetch the passwords collection from the Sync server, decrypt it on the
  phone (Mozilla's application-services, MPL-2.0, has the protocol). To check: whether a
  third-party client needs its own OAuth client ID from Mozilla.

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
