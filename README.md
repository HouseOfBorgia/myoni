# Myoni

A web browser for Sailfish OS, built on Electron (Chromium), for the Jolla
Phone 2026 (aarch64). Myoni is Finnish for muon.

It plays H.264, AAC, VP9 and AV1 video, and gets a Sailfish-style interface:
a floating toolbar, a tab view, the phone's theme, keyboard, notifications,
location and cameras, an ad blocker (Ghostery's) and cookie-banner handling.

**Status:** in development, used daily on one phone. The RPM
(`harbour-myoni`) is being tried out; signed in-app updates come next (see
`PLAN.md`).

## Layout

- `app/` the Electron app: `main/` (main process), `preload/` (pages and
  the toolbar), `ui/` (the toolbar, tab view and settings), `vendor/`
  (Readability, autoconsent)
- `native/` built in the Sailfish SDK: stand-in libraries for what Electron
  expects from a desktop, the EGL adapter for the phone's graphics, the
  camera bridge, `sfoshelper` (keyboard, D-Bus)
- `packaging/` the RPM: `harbour-myoni.spec`, the App Grid entry and
  `/usr/bin/harbour-myoni`
- `icons/` the app icon: `icon.svg` and the App Grid sizes drawn from it
  by `tools/icons.js` (run with the x64 Electron)
- `tools/` the build (`build.sh`), the phone launch scripts, the PC test
  suite (`m1test.mjs`)
- `PLAN.md` milestones, decisions and what was learned on the way

## Building

`tools/fetch.sh` downloads Electron's release zips and at-spi2-core's
source as `tools/deps.json` pins them (checked by sha256). `tools/build.sh`
then needs the Sailfish SDK (`sfdk`, target SailfishOS-5.1.0.11-aarch64, or
the Platform SDK container as in `.github/workflows/ci.yml`), with gcc-c++,
make and ninja installed in the target; its settings are at the top of the
script. It makes
the phone bundle and the `harbour-myoni` RPM in `xbuild-work/myoni/`. The PC
checks: `node tools/m1test.mjs <x64 electron> app <output dir>`.

## Licence

GPL-3.0-or-later (`LICENSE`). Parts from others keep their licences:
Readability (Apache-2.0), autoconsent (MPL-2.0), gecko-camera's header
(LGPL-2.1-or-later), Atlantic's private-mode texture (MPL-2.0); see
`app/vendor/` and `app/ui/ASSETS.md`.
