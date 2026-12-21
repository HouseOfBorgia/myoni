// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// ident.h -- the app sfoshelper works for, as the runtime's start script
// (sfe-run.sh) passes it from the app's own start script:
//   SFE_APP_NAME   the name its notifications show (Myoni)
//   SFE_ORG        sailjail's OrganizationName of its entry (org.myoni):
//                  the cover service is org.sailfishos.coveraction.<org>.
//                  pid<pid>.id1, as Silica names it
//   SFE_DBUS_NAME  the bus name this instance owns (org.myoni.browser):
//                  links from other apps (openUrl, the entry's
//                  X-Maemo-Method) and Transfers' cancel/restart callbacks.
//                  Empty: none (an app's second instance, Myoni's web apps)
//   SFE_OPEN_PATH  the object openUrl answers on (/browser); empty: no
//                  links from other apps
// The helper's own objects use the runtime's interface names below.
#pragma once

#include <QString>
#include <cstdlib>

namespace ident {

inline QString env(const char* k) {
  const char* v = getenv(k);
  return QString::fromUtf8(v ? v : "");
}
inline QString appName() {
  const QString n = env("SFE_APP_NAME");
  return n.isEmpty() ? QStringLiteral("Electron") : n;
}
inline QString org() { return env("SFE_ORG"); }
inline QString dbusName() { return env("SFE_DBUS_NAME"); }
inline QString openPath() { return env("SFE_OPEN_PATH"); }
inline QString iface(const char* name) {
  return QStringLiteral("io.github.HouseOfBorgia.SailfishElectron.") + QLatin1String(name);
}

}  // namespace ident
