# Myoni

A web browser for Sailfish OS, built on Electron (Chromium), for the Jolla
Phone 2026 (aarch64). Myoni is Finnish for muon.

It plays H.264, AAC, VP9 and AV1 video, and gets a Sailfish-style interface:
a floating toolbar, a tab view, the phone's theme, keyboard, notifications,
location and cameras, an ad blocker (Ghostery's), cookie-banner handling, a
password manager and page translation on the phone itself.

**Status:** ready for daily use, and in active development: expect frequent
updates, and a rough edge here and there. Myoni is made and tested on the Jolla
Phone 2026; other 64-bit phones may work but haven't been tried.

**Found a problem?** Open an
[issue](https://github.com/HouseOfBorgia/myoni/issues) with your phone, your
Sailfish version and Myoni's (Settings, About). For a security problem, please
use [private reporting](https://github.com/HouseOfBorgia/myoni/security/advisories/new)
instead.

## Installing

For 64-bit phones (aarch64) with Sailfish OS 5.1 or later. Myoni is one RPM,
`harbour-myoni`, with Electron inside: about 105 MB to download, some 320 MB
installed.

- With [Harpoon](https://github.com/JuhaniLehtimaeki/Harpoon): add
  `https://github.com/HouseOfBorgia/myoni`, and Harpoon keeps Myoni up to
  date. The packages are signed by this repository's release workflow (a
  GitHub build attestation): set Myoni's *Check build provenance* to "Refuse
  unless verified", the workflow to `release.yml` and the refs to
  `refs/tags/.*`, and Harpoon installs nothing else.
- From Myoni's RPM repository (on GitHub Releases): in a terminal on the phone, `devel-su`, then
  `zypper addrepo https://github.com/HouseOfBorgia/myoni/releases/download/repodata/myoni.repo`,
  `zypper refresh myoni` and `pkcon install harbour-myoni`; later versions
  with `pkcon refresh` and `pkcon update`. The packages and the repository
  are signed with the key in `packaging/RPM-GPG-KEY-myoni`.
- By hand: allow untrusted software (Settings, Untrusted software), download
  the RPM from the latest release and tap it, or in a terminal:
  `devel-su pkcon install-local harbour-myoni-*.aarch64.rpm`.

To remove Myoni, use the App Grid or Harpoon. Your bookmarks, tabs and
passwords stay in `~/.config/myoni`; delete that folder too if you don't want
them any more.

### Passwords

Off until you set them up in Settings, Passwords. Logins are kept on the
phone in one file, encrypted (AES-256-GCM) with a key only the master password
opens (scrypt); a forgotten master password can't be recovered. A key in the
toolbar shows where a page has a login form: Myoni fills only the login you
pick there, only on https and on the address it was saved for. Moving logins
to and from Firefox goes through its CSV files (Import and Export in the list);
those are not encrypted, so delete them afterwards. What it can't protect
against: a program running as your user while the passwords are unlocked, or a
site's own scripts once its password is in the form.

### How safe is it?

Web pages run in Chromium's own sandbox, without Node, and all of Myoni runs
in Sailfish's (Sailjail). Things to know:

- **Fixes come a little later than Chrome's.** They reach Myoni through
  Electron, which has lately followed Google's by 1 to 9 days; then a Myoni
  release follows. Install updates soon.
- **Graphics code runs outside Chromium's sandbox**, as it does in Chrome on
  Android, but still inside Sailjail.
- **No warnings about dangerous sites**: there is no Google Safe Browsing or
  anything in its place. Check the address before you type a password.
- Myoni is a small project, and nobody independent has reviewed its security.

For banking and your most important accounts, a second browser is a good idea
for now.

### The ad blocker's lists

Settings, Filter lists shows every list with its own switch, the project it
comes from and its date. The lists come with the package; those turned on are
fetched again from their projects when a week old.

### The log

Myoni writes a log to `~/.cache/harbour-myoni/logs`, at most some 8 MB. It
leaves out the sites you visit. To look into a problem, `touch
~/.config/myoni/debug` and start Myoni again: the log then names sites, and
Settings has a performance log. Remove the file afterwards; the next start
empties the log.

### The black strip at the bottom (Jolla Phone 2026)

Sailfish leaves 20 pixels black below Myoni, and below other apps with the
same kind of window: room for rounded corners. An app can't change that for
its own window, but a setting of the phone can. It is optional and affects
the whole phone: status bar, notifications and scroll bars may sit a little
closer to the corners. In a terminal on the phone, as the normal user (not
`devel-su`), see the value now, and keep a copy of it:

    dconf read /desktop/sailfish/silica/rounded_corners

Then say that the corners aren't rounded, and restart Myoni:

    dconf write /desktop/sailfish/silica/rounded_corners '[[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]'

To undo it, write the first value back. On the Jolla Phone 2026 that was:

    dconf write /desktop/sailfish/silica/rounded_corners '[[35, 35, 35], [-35, 35, 35], [40, -40, 40], [-40, -40, 40]]'

## Layout

- `app/` the Electron app: `main/` (main process), `preload/` (pages and
  the toolbar), `ui/` (the toolbar, tab view and settings), `vendor/`
  (Readability, autoconsent)
- `runtime/` the Sailfish Electron runtime, for any Electron app (Myoni is
  the first): `native/` built in the Sailfish SDK (stand-in libraries for
  what Electron expects from a desktop, the EGL adapter for the phone's
  graphics, the cover and camera bridges, `sfoshelper` for the keyboard and
  D-Bus, the `/usr/bin` launcher), `sfe-run.sh` (starts an app in lipstick;
  an app's own start script, Myoni's `tools/myoni-app.sh`, says who it is
  through `SFE_*` variables, its folder in `SFE_APP_DIR`), `loader/` (the
  runtime's own Electron app, which starts that folder), `js/` (the apps'
  `electron-sailfish` module) and `tools/fuses.py` (Electron's fuses)
- `packaging/` the RPM: `harbour-myoni.spec` (Myoni in
  `/usr/share/harbour-myoni`, the runtime in `/usr/lib64/harbour-myoni`), the
  App Grid entry and `/usr/bin/harbour-myoni`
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
script. It makes the RPM and the phone test bundle (`~/myoni`: the
runtime and Myoni in one folder) in `xbuild-work/myoni/`. The PC checks:
`node tools/m1test.mjs <x64 electron> <absolute path to app> <output dir>`; the
passwords: `node tools/vaulttest.mjs [firefox]` and `tools/pwtest.mjs` (as m1test).

A release: raise the version in `app/package.json` (and
`app/package-lock.json`), then on main push an annotated tag with the notes,
`git tag -a v0.2.0 -m 'What is new'`. `.github/workflows/release.yml` runs the
checks, builds `harbour-myoni-0.2.0-1.aarch64.rpm`,
signs it (the `release` environment's secret `MYONI_REPO_KEY`; the
environment waits for the owner's approval and takes only version tags), publishes
it as a GitHub release and updates the RPM repository's metadata in the
prerelease `repodata` (`tools/repo.sh`). Electron's
security releases need no tag: `electron-watch.yml` opens a pull request for
one, and merging it tags and releases it (`electron-release.yml`).

## Licence

GPL-3.0-or-later (`LICENSE`). Parts from others keep their licences:
Readability (Apache-2.0), PDF.js (Apache-2.0; its decoders and fonts under their
own, in `app/vendor/pdfjs`), autoconsent (MPL-2.0), gecko-camera's header
(LGPL-2.1-or-later), Atlantic's private-mode texture (MPL-2.0); see
`app/vendor/` and `app/ui/ASSETS.md`.
