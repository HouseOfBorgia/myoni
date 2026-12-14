# Myoni

A web browser for Sailfish OS, built on Electron (Chromium), for the Jolla
Phone 2026 (aarch64). Myoni is Finnish for muon.

It plays H.264, AAC, VP9 and AV1 video, and gets a Sailfish-style interface:
a floating toolbar, a tab view, the phone's theme, keyboard, notifications,
location and cameras, an ad blocker (Ghostery's) and cookie-banner handling.

**Status:** in development, used daily on one phone. Not packaged yet; the
RPM (`harbour-myoni`) and signed in-app updates come next (see `PLAN.md`).

## Layout

- `app/` the Electron app: `main/` (main process), `preload/` (pages and
  the toolbar), `ui/` (the toolbar, tab view and settings), `vendor/`
  (Readability, autoconsent)
- `native/` built in the Sailfish SDK: stand-in libraries for what Electron
  expects from a desktop, the EGL adapter for the phone's graphics, the
  camera bridge, `sfoshelper` (keyboard, D-Bus)
- `tools/` the build (`build.sh`), the phone launch scripts, the PC test
  suite (`m1test.mjs`)
- `PLAN.md` milestones, decisions and what was learned on the way

## Building

`tools/build.sh` needs the Sailfish SDK (`sfdk`, target
SailfishOS-5.1.0.11-aarch64), Electron's linux-arm64 release zip and
at-spi2-core's source; its settings are at the top of the script. The PC
checks: `node tools/m1test.mjs <x64 electron> app <output dir>`.

## Licence

GPL-3.0-or-later (`LICENSE`). Parts from others keep their licences:
Readability (Apache-2.0), autoconsent (MPL-2.0), gecko-camera's header
(LGPL-2.1-or-later), Atlantic's private-mode texture (MPL-2.0); see
`app/vendor/` and `app/ui/ASSETS.md`.
