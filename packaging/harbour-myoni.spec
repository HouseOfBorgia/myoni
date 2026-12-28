# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# harbour-myoni.spec -- Myoni as one RPM: its own folder from tools/build.sh
# (app/: the browser; myoni-app.sh; icons/) in /usr/share/harbour-myoni, and
# the Sailfish Electron runtime it runs on in /usr/lib64/harbour-myoni:
# Electron (its prebuilt arm64 release, its fuses set) and what it needs on
# Sailfish OS (the EGL adapter to libhybris with its 90 Hz frame clock,
# stand-ins for GTK's libraries, the real ATK, sfoshelper for the keyboard,
# cover, notifications and Transfers, the preloaded libraries), sfe-run.sh
# (the start) and the loader, which starts the app folder myoni-app.sh names
# (SFE_APP_DIR). With /usr/bin/harbour-myoni, the App Grid entry, the icons.
# One package, not two (0.4.0 to 0.5.0 had the runtime as
# sailfish-electron<major>): the App Grid removes only the package an icon
# belongs to, so the runtime stayed behind, and Sailfish's own installer
# takes one file at a time, so Myoni came before what it needed. A second
# Electron app would be the reason to split them again (runtime/ is still
# apart from app/). Nothing is compiled here: tools/build.sh runs this in the
# Sailfish SDK's aarch64 target with
#   rpmbuild -bb --define 'myoni_bundle <Myoni's folder>'
#     --define 'myoni_packaging <this folder>' --define 'myoni_version <v>'
#     --define 'myoni_release <r>' --define 'myoni_launcher <native build's
#     harbour-myoni>' --define 'sfe_runtime <the runtime folder>'
#     --define 'sfe_version <Electron's version>'
#     --define 'sfe_bundled <sonames, |>'
# Sailjailed: the App Grid entry's [X-Sailjail] permissions plus
# /etc/sailjail/permissions/harbour-myoni.profile (Myoni's own files and
# D-Bus names, Chromium's sandbox).
# The data (the profile) stays the user's, as with the ~/myoni bundle:
# ~/.config/myoni; the log in ~/.cache/harbour-myoni.

Name:          harbour-myoni
Version:       %{myoni_version}
Release:       %{myoni_release}
Summary:       Web browser
# Myoni GPL-3.0-or-later; the ad blocker and autoconsent MPL-2.0; tldts MIT;
# Readability Apache-2.0; PDF.js Apache-2.0, its decoders BSD-2-Clause
# (OpenJPEG), BSD-3-Clause (PDFium's JBIG2, Foxit fonts), MIT (qcms),
# Liberation fonts GPL-2.0 with the font exception; Tabler's pin icon MIT.
# The runtime: Electron MIT; Chromium BSD-3-Clause and others
# (LICENSES.chromium.html); FFmpeg LGPL-2.1-or-later; ours GPL-3.0-or-later.
License:       GPL-3.0-or-later AND MIT AND BSD-3-Clause AND MPL-2.0 AND Apache-2.0 AND BSD-2-Clause AND LGPL-2.1-or-later AND GPL-2.0-only WITH Font-exception-2.0
URL:           https://github.com/HouseOfBorgia/myoni
ExclusiveArch: aarch64
# Myoni 0.4.0 to 0.5.0's runtime package: goes when this comes
Obsoletes:     sailfish-electron45 < 46

# Myoni's folder is its own (JavaScript, data), and so are the runtime's
# libraries (Electron's, our stand-ins and preloads, LD_LIBRARY_PATH): they
# provide nothing to the system, and a need for one of them is met inside.
%global __provides_exclude_from ^(%{_datadir}|%{_libdir})/%{name}/.*$
%global __requires_exclude ^(%{sfe_bundled})[(]
# Built and stripped already (stripping again would only take time); no
# debug packages.
%global __os_install_post %{nil}
%global __arch_install_post %{nil}
%global debug_package %{nil}
%global _build_id_links none

%description
Myoni is a web browser for Sailfish OS on the Jolla Phone 2026, built on
Electron %{sfe_version} (Chromium, included), with a Silica-style toolbar, tabs, an ad blocker,
reader view, a password manager and the phone's cameras.

%prep

%build

%install
mkdir -p %{buildroot}%{_datadir}/%{name}
cp -a %{myoni_bundle}/. %{buildroot}%{_datadir}/%{name}/
mkdir -p %{buildroot}%{_libdir}/%{name}
cp -a %{sfe_runtime}/. %{buildroot}%{_libdir}/%{name}/
# the measuring library of the ~/myoni test bundle (tools/myoni.sh)
rm -f %{buildroot}%{_libdir}/%{name}/libtouchtime.so
install -D -m 755 %{myoni_launcher} %{buildroot}%{_bindir}/harbour-myoni
install -D -m 644 %{myoni_packaging}/harbour-myoni.profile %{buildroot}%{_sysconfdir}/sailjail/permissions/harbour-myoni.profile
install -D -m 644 %{myoni_packaging}/harbour-myoni.desktop %{buildroot}%{_datadir}/applications/harbour-myoni.desktop
# links from other apps reach a running Myoni over D-Bus (the entry's
# X-Maemo-Service); D-Bus starts Myoni for the name when it isn't running
install -D -m 644 %{myoni_packaging}/org.myoni.browser.service %{buildroot}%{_datadir}/dbus-1/services/org.myoni.browser.service
for s in 86x86 108x108 128x128 172x172; do
  install -D -m 644 %{myoni_bundle}/icons/$s/harbour-myoni.png %{buildroot}%{_datadir}/icons/hicolor/$s/apps/harbour-myoni.png
done
install -D -m 644 %{myoni_packaging}/../LICENSE %{buildroot}%{_datadir}/licenses/%{name}/COPYING
chmod -R u+w,go-w %{buildroot}

# The entry handles http and https links (the "open with" chooser)
%post
[ -x /usr/bin/update-desktop-database ] && /usr/bin/update-desktop-database -q %{_datadir}/applications || :

%postun
[ -x /usr/bin/update-desktop-database ] && /usr/bin/update-desktop-database -q %{_datadir}/applications || :

%files
%defattr(-,root,root,-)
%{_bindir}/harbour-myoni
%{_datadir}/%{name}
%{_libdir}/%{name}
%{_datadir}/applications/harbour-myoni.desktop
%{_datadir}/dbus-1/services/org.myoni.browser.service
%{_sysconfdir}/sailjail/permissions/harbour-myoni.profile
%{_datadir}/icons/hicolor/*/apps/harbour-myoni.png
%{_datadir}/licenses/%{name}
