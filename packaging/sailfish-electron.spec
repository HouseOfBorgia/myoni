# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# sailfish-electron.spec -- the Sailfish Electron runtime as one RPM: Electron
# (its prebuilt arm64 release, its fuses set) and what any Electron app needs
# on Sailfish OS beside it (the EGL adapter to libhybris with its 90 Hz frame
# clock, stand-ins for GTK's libraries, the real ATK, sfoshelper for the
# keyboard, cover, notifications and Transfers, the preloaded libraries:
# cover, cameras, swap-ahead, crash traces), sfe-run.sh (the start), and its
# own app, the loader, which starts the app folder an app's start script
# names (SFE_APP_DIR), with the runtime's JS (electron-sailfish) beside it.
# In /usr/lib64/sailfish-electron<major>: the major in the name, so two can be
# installed side by side and each app needs the one it was tested with
# (Myoni: packaging/harbour-myoni.spec). Nothing is compiled here:
# tools/build.sh runs this in the Sailfish SDK's aarch64 target with
#   rpmbuild -bb --define 'sfe_runtime <the runtime folder>'
#     --define 'sfe_packaging <this folder>' --define 'sfe_major <n>'
#     --define 'sfe_version <Electron's version>' --define 'sfe_release <r>'
#     --define 'sfe_bundled <sonames, |>'
# Not an app: no App Grid entry, no sailjail profile (each app has its own;
# /usr/lib64 is there in every app's jail).

Name:          sailfish-electron%{sfe_major}
Version:       %{sfe_version}
Release:       %{sfe_release}
Summary:       Electron runtime for Sailfish OS apps
# Electron MIT; Chromium BSD-3-Clause and others (LICENSES.chromium.html);
# FFmpeg LGPL-2.1-or-later; the Sailfish parts (runtime/) GPL-3.0-or-later
License:       MIT AND BSD-3-Clause AND LGPL-2.1-or-later AND GPL-3.0-or-later
URL:           https://github.com/HouseOfBorgia/myoni
ExclusiveArch: aarch64

# The runtime's libraries (Electron's, our stand-ins and preloads) are its
# own (LD_LIBRARY_PATH): they provide nothing to the system, and a need for
# one of them is met inside the runtime.
%global __provides_exclude_from ^%{_libdir}/%{name}/.*$
%global __requires_exclude ^(%{sfe_bundled})[(]
# Built and stripped already (stripping again would only take time); no
# debug packages.
%global __os_install_post %{nil}
%global __arch_install_post %{nil}
%global debug_package %{nil}
%global _build_id_links none

%description
Electron %{sfe_version} (Chromium) for Sailfish OS on arm64, with what its
apps need on the phone: graphics through libhybris, the Sailfish keyboard,
the app's cover, notifications, Transfers, the cameras. Apps built for it
start their own folder with it (sfe-run.sh, SFE_APP_DIR).

%prep

%build

%install
mkdir -p %{buildroot}%{_libdir}/%{name}
cp -a %{sfe_runtime}/. %{buildroot}%{_libdir}/%{name}/
# the measuring library of the ~/myoni test bundle (tools/myoni.sh)
rm -f %{buildroot}%{_libdir}/%{name}/libtouchtime.so
install -D -m 644 %{sfe_packaging}/../LICENSE %{buildroot}%{_datadir}/licenses/%{name}/COPYING
chmod -R u+w,go-w %{buildroot}

%files
%defattr(-,root,root,-)
%{_libdir}/%{name}
%{_datadir}/licenses/%{name}
