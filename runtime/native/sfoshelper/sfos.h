// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// sfos.h -- sfoshelper's smaller Sailfish jobs (sfos.cpp):
//   - cover buttons: the D-Bus service lipstick calls when a button under
//     the app's cover is tapped (Silica's scheme: a service
//     org.sailfishos.coveraction.<app>.pid<pid>.id1, the path from its name,
//     trigger(int32), callers other than lipstick refused). The window
//     property that lists the buttons is set by libsfecover.so from the
//     main process's "actions" file (app/main/cover.js);
//   - media: play/pause etc. on the app's own MPRIS player (Chromium's,
//     org.mpris.MediaPlayer2.chromium.instance<browser pid>), as the lock
//     screen does;
//   - notifications: lipstick's org.freedesktop.Notifications (Electron's
//     own need libnotify, which Sailfish lacks), for the page shim;
//   - location: Qt Positioning (the phone's GPS and network positioning),
//     for the page geolocation shim (app/main/geo.js).
#pragma once

#include <QJsonObject>
#include <functional>

namespace sfos {

using Put = std::function<void(const QJsonObject&)>;

// Registers the cover service; says {"ev":"cover-service","service":".."}.
void start(Put put);

// {"op":"mpris","cmd":"PlayPause"}           (Play, Pause, Next, Previous)
// {"op":"loc-start","high":1}  -> {"ev":"loc","lat":..,"lon":..,"acc":..,
//                                  "alt":..,"altacc":..,"heading":..,"speed":..,"t":ms}
//                                 {"ev":"loc-error","msg":".."}
// {"op":"loc-stop"}
// {"op":"notify","id":7,"title":"..","body":"..","replaces":6,"silent":false,"icon":"/path.png"}
//   -> {"ev":"notify-click","id":7}     (tapped: lipstick calls our
//                                        cover object's activate(7))
//      {"ev":"notify-closed","id":7}    (lipstick refused it)
// {"op":"notify-close","id":7}
// Cover taps come as {"ev":"cover","n":<button>}.
void handle(const QString& op, const QJsonObject& o);

// At the end: notifications being closed are closed (at most 0.6 s).
void stop();

}  // namespace sfos
