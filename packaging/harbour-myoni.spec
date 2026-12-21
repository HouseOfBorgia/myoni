# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# harbour-myoni.spec -- Myoni as an RPM: its own folder from tools/build.sh
# (app/: the browser; myoni-app.sh; icons/), installed as root's in
# /usr/share/harbour-myoni, with /usr/bin/harbour-myoni, the App Grid entry
# and the icons. Electron and the Sailfish parts are the runtime's
# (packaging/sailfish-electron.spec, /usr/lib64/sailfish-electron<major>),
# which this needs: from this build on, so installing Myoni from a repository
# pulls it in (as Atlantic's browser pulls in its engine). Nothing is
# compiled here: tools/build.sh runs this in the Sailfish SDK's aarch64 target
# with
#   rpmbuild -bb --define 'myoni_bundle <Myoni's folder>'
#     --define 'myoni_packaging <this folder>' --define 'myoni_version <v>'
#     --define 'myoni_release <r>' --define 'myoni_launcher <native build's
#     harbour-myoni>' --define 'sfe_major <n>' --define 'sfe_version <v>'
#     --define 'sfe_release <r>' (the runtime it was built with)
# Sailjailed: the App Grid entry's [X-Sailjail] permissions plus
# /etc/sailjail/permissions/harbour-myoni.profile (Myoni's own files and
# D-Bus names, Chromium's sandbox).
# The data (profile, web apps) stays the user's, as with the ~/myoni bundle:
# ~/.config/myoni, ~/.config/myoni-apps; the log in ~/.cache/harbour-myoni.

Name:          harbour-myoni
Version:       %{myoni_version}
Release:       %{myoni_release}
Summary:       Web browser
# Myoni GPL-3.0-or-later; the ad blocker and autoconsent MPL-2.0; tldts MIT;
# Readability Apache-2.0; PDF.js Apache-2.0, its decoders BSD-2-Clause
# (OpenJPEG), BSD-3-Clause (PDFium's JBIG2, Foxit fonts), MIT (qcms),
# Liberation fonts GPL-2.0 with the font exception; Tabler's pin icon MIT.
# Electron's and Chromium's licenses are the runtime's.
License:       GPL-3.0-or-later AND MIT AND BSD-3-Clause AND MPL-2.0 AND Apache-2.0 AND BSD-2-Clause AND GPL-2.0-only WITH Font-exception-2.0
URL:           https://github.com/HouseOfBorgia/myoni
ExclusiveArch: aarch64
Requires:      sailfish-electron%{sfe_major} >= %{sfe_version}-%{sfe_release}

# Myoni's folder is its own (JavaScript, data): it provides nothing to the
# system.
%global __provides_exclude_from ^%{_datadir}/%{name}/.*$
# Built and stripped already (stripping again would only take time); no
# debug packages.
%global __os_install_post %{nil}
%global __arch_install_post %{nil}
%global debug_package %{nil}
%global _build_id_links none

%description
Myoni is a web browser for Sailfish OS on the Jolla Phone 2026, built on
Electron (Chromium), with a Silica-style toolbar, tabs, an ad blocker,
reader view, web apps in the App Grid and the phone's cameras.

%prep

%build

%install
mkdir -p %{buildroot}%{_datadir}/%{name}
cp -a %{myoni_bundle}/. %{buildroot}%{_datadir}/%{name}/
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
%{_datadir}/applications/harbour-myoni.desktop
%{_datadir}/dbus-1/services/org.myoni.browser.service
%{_sysconfdir}/sailjail/permissions/harbour-myoni.profile
%{_datadir}/icons/hicolor/*/apps/harbour-myoni.png
%{_datadir}/licenses/%{name}
