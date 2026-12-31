# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# harbour-myoni.profile -- what Myoni needs in sailjail beyond the
# permissions its App Grid entry asks for (Internet, Audio, Microphone,
# Camera, Location, UserDirs, RemovableMedia; Base brings notifications,
# the share sheet, the keyboard, the cover actions). Sailjail adds
# /usr/share/harbour-myoni and the D-Bus name org.myoni.browser (the
# entry's OrganizationName.ApplicationName: Transfers' callbacks). The
# Electron runtime (/usr/lib64/harbour-myoni) needs nothing here:
# sailjail's profiles whitelist /usr/share entry by entry but leave
# /usr/lib64 as it is.

# The launch script (myoni-app.sh) and the tools it and Myoni run: sailjail
# gives a private /bin with the app's binary only. Sailfish's shell and basic
# tools are busybox, which Base blacklists (disable-common.inc); this
# profile comes before Base, so its noblacklist holds. (busybox isn't
# setuid here, and nonewprivs holds in the jail anyway.)
private-bin sh,busybox,dirname,sed,head,sha256sum,cut,mkdir,wc,mv,date,id,dconf
noblacklist ${PATH}/busybox

# Myoni's own files, where they were before the sandbox: the profile, the
# logs
mkdir ${HOME}/.config/myoni
whitelist ${HOME}/.config/myoni
mkdir ${HOME}/.cache/myoni
whitelist ${HOME}/.cache/myoni
mkdir ${HOME}/.cache/harbour-myoni
whitelist ${HOME}/.cache/harbour-myoni

# The ambience's background as apps show it (a small texture Sailfish makes
# from the wallpaper), behind the toolbar and Myoni's own pages. This folder
# only, to read; without it they were plain black in the sandbox.
whitelist ${HOME}/.cache/ambienced/com/jolla/components/bgimages
read-only ${HOME}/.cache/ambienced

# No write access to ~/.local/share/applications (read-only from Base): an
# entry written there could start a program outside the sandbox. Web apps
# needed it and are parked (PLAN.md, 2026-12-24).

# downloads in Transfers
dbus-user.talk org.nemo.transferengine
dbus-user.broadcast org.nemo.transferengine=org.nemo.transferengine.*@/*
whitelist /usr/share/nemo-transferengine
mkdir ${HOME}/.local/nemo-transferengine
whitelist ${HOME}/.local/nemo-transferengine

# the cover's buttons and notification taps: only lipstick may press them
# (sfoshelper checks the caller owns lipstick's name; seeing the name
# allows no calls to it)
dbus-user.see com.jolla.lipstick

# Chromium's own sandbox for the pages: user namespaces and chroot (left
# out of firejail's default seccomp list here)
seccomp !chroot

# Chromium reads the machine id (D-Bus)
private-etc machine-id
