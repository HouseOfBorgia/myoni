// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// xfer.h -- the app's downloads in Sailfish Transfers (Settings > Transfers and
// the notification), through org.nemo.transferengine on the session bus.
// The main process (app/main/downloads.js) drives it with JSON lines; the
// Transfers page's cancel and restart buttons come back as events.
#pragma once

#include <QJsonObject>
#include <functional>

namespace xfer {

// Sends one event line to the main process.
using Put = std::function<void(const QJsonObject&)>;

// Claims the app's bus name (SFE_DBUS_NAME, ident.h; Myoni's
// org.myoni.browser) for the cancel/restart callbacks.
void start(Put put);

// {"op":"xfer-new","dl":7,"name":"..","path":"..","mime":"..","size":123}
//   -> {"ev":"xfer-id","dl":7,"xfer":42} (or "xfer":0 if Transfers refused)
// {"op":"xfer-progress","xfer":42,"p":0.5}
// {"op":"xfer-start","xfer":42}       (again after a restart)
// {"op":"xfer-done","xfer":42,"status":4,"reason":".."}
//   status: 3 canceled, 4 finished, 5 interrupted
// Events from Transfers: {"ev":"xfer-cancel","xfer":42}, {"ev":"xfer-restart","xfer":42}
void handle(const QString& op, const QJsonObject& o);

}  // namespace xfer
