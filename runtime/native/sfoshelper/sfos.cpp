// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// sfos.cpp -- see sfos.h.
#include "sfos.h"

#include <QDBusConnection>
#include <QDBusConnectionInterface>
#include <QDBusMessage>
#include <QDBusReply>
#include <QElapsedTimer>
#include <QCoreApplication>
#include <QHash>
#include <QSet>
#include <QStringList>
#include <QDBusPendingCallWatcher>
#include <QDBusPendingReply>
#include <QDBusVariant>
#include <QDBusVirtualObject>
#include <QDateTime>
#include <QGeoCoordinate>
#include <QGeoPositionInfo>
#include <QGeoPositionInfoSource>
#include <QObject>
#include <QtMath>

#include <unistd.h>

#include "ident.h"

#include <cstdio>
#include <cstdlib>

namespace sfos {
namespace {

Put g_put;
QString g_service, g_path;

uint pidOf(const QString& name) {
  QDBusConnectionInterface* i = QDBusConnection::sessionBus().interface();
  if (!i)
    return 0;
  QDBusReply<uint> r = i->servicePid(name);
  return r.isValid() ? r.value() : 0;
}

bool noteLive(int ours);  // a notification of ours that is out (below)

// The screen's lock and the display going off (mce, on the system bus): the
// app is told, and locks its passwords.
class Screen : public QObject {
  Q_OBJECT
 public Q_SLOTS:
  void lockMode(const QString& mode) {
    if (mode.startsWith(QLatin1String("locked")))
      g_put(QJsonObject{{"ev", "screen-locked"}});
  }
  void display(const QString& state) {
    if (state == QLatin1String("off"))
      g_put(QJsonObject{{"ev", "screen-locked"}});
  }
} g_screen;

void watchScreen() {
  QDBusConnection sys = QDBusConnection::systemBus();
  const QString mce = QStringLiteral("com.nokia.mce"), path = QStringLiteral("/com/nokia/mce/signal"),
                iface = QStringLiteral("com.nokia.mce.signal");
  sys.connect(mce, path, iface, QStringLiteral("tklock_mode_ind"), &g_screen, SLOT(lockMode(QString)));
  sys.connect(mce, path, iface, QStringLiteral("display_status_ind"), &g_screen, SLOT(display(QString)));
  // asked once, so the log says when the sandbox keeps mce from us
  auto* asked = new QDBusPendingCallWatcher(sys.asyncCall(QDBusMessage::createMethodCall(
      mce, "/com/nokia/mce/request", "com.nokia.mce.request", "get_tklock_mode")));
  QObject::connect(asked, &QDBusPendingCallWatcher::finished, [](QDBusPendingCallWatcher* done) {
    QDBusPendingReply<QString> r = *done;
    if (r.isError())
      fprintf(stderr, "[screen] can't hear the screen lock: %s\n", qPrintable(r.error().name()));
    else
      fprintf(stderr, "[screen] the screen lock is heard\n");
    done->deleteLater();
  });
}

class Cover : public QDBusVirtualObject {
 public:
  QString introspect(const QString&) const override {
    return QStringLiteral("<interface name=\"") + ident::iface("Cover") + QStringLiteral("\">"
        "<method name=\"trigger\"><arg name=\"id\" type=\"i\" direction=\"in\"/></method>"
        "<method name=\"activate\"><arg name=\"id\" type=\"i\" direction=\"in\"/></method>"
        "</interface>");
  }
  bool handleMessage(const QDBusMessage& m, const QDBusConnection& bus) override {
    const bool tap = m.member() == QLatin1String("activate");
    if (m.member() != QLatin1String("trigger") && !tap)
      return false;
    const int n = m.arguments().value(0).toInt();
    if (tap) {
      // A notification's tap comes from a process lipstick starts for it (a
      // new connection each time, not lipstick's own: phone log 2026-12-21),
      // so it can't be checked by name as the buttons are. Only a
      // notification of ours that is out, by its id instead: the app's ids
      // are random (runtime/js/notify.js), so nobody on the bus can
      // guess one.
      if (!noteLive(n)) {
        fprintf(stderr, "[notify] a tap for no notification of ours refused\n");
        bus.send(m.createErrorReply(QDBusError::InvalidArgs, QStringLiteral("no such notification")));
        return true;
      }
    } else {
      // only lipstick may press our cover buttons (as Silica checks): the
      // caller's connection is the one owning com.jolla.lipstick. By name,
      // not by process id: in sailjail the bus's ids are the host's and
      // ours the sandbox's, and lipstick's name is visible only by the
      // profile's dbus-user.see (packaging/harbour-myoni.profile).
      QDBusConnectionInterface* bi = bus.interface();
      const QString lipstick = bi ? bi->serviceOwner(QStringLiteral("com.jolla.lipstick")).value() : QString();
      if (lipstick.isEmpty() || m.service() != lipstick) {
        fprintf(stderr, "[cover] trigger from %s refused (lipstick is %s)\n", qPrintable(m.service()),
                lipstick.isEmpty() ? "not visible" : qPrintable(lipstick));
        bus.send(m.createErrorReply(QDBusError::AccessDenied, QStringLiteral("not lipstick")));
        return true;
      }
    }
    bus.send(m.createReply());
    if (g_put)
      g_put(tap ? QJsonObject{{"ev", "notify-click"}, {"id", n}} : QJsonObject{{"ev", "cover"}, {"n", n}});
    return true;
  }
};
Cover g_cover;

// Links from other apps while the app runs (Myoni's names here): lipstick only raises a running
// app's window for its entry's Exec line, so the entry names this method
// instead (X-Maemo-Service/-Object-Path/-Method, packaging/
// harbour-myoni.desktop), which contentaction calls with the addresses; on
// the name org.myoni.browser (xfer.cpp claims it; D-Bus starts Myoni for it
// when nobody has it: org.myoni.browser.service). Anyone on the bus may ask,
// as anyone may run the entry: http(s) only, one address, checked again in
// Myoni (main/index.js openLink).
class Opener : public QDBusVirtualObject {
 public:
  QString introspect(const QString&) const override {
    return QStringLiteral("<interface name=\"") + ident::dbusName() + QStringLiteral("\">"
        "<method name=\"openUrl\"><arg name=\"urls\" type=\"as\" direction=\"in\"/></method>"
        "</interface>");
  }
  bool handleMessage(const QDBusMessage& m, const QDBusConnection& bus) override {
    if (m.type() != QDBusMessage::MethodCallMessage || m.member() != QLatin1String("openUrl"))
      return false;
    QStringList urls;
    for (const QVariant& a : m.arguments()) {
      if (a.canConvert<QStringList>())
        urls << a.toStringList();
      else if (a.canConvert<QString>())
        urls << a.toString();
    }
    QString url;
    for (const QString& u : urls) {
      if (u.size() <= 8192 && (u.startsWith(QLatin1String("http://"), Qt::CaseInsensitive) ||
                               u.startsWith(QLatin1String("https://"), Qt::CaseInsensitive))) {
        url = u;
        break;
      }
    }
    // no address at all (a launch through the name): the app comes up
    if (url.isEmpty() && urls.isEmpty()) {
      bus.send(m.createReply());
      if (g_put)
        g_put(QJsonObject{{"ev", "open"}, {"url", QString()}});
      return true;
    }
    if (url.isEmpty()) {
      bus.send(m.createErrorReply(QDBusError::InvalidArgs, QStringLiteral("an http(s) address")));
      return true;
    }
    bus.send(m.createReply());
    fprintf(stderr, "[open] a link from another app\n");
    if (g_put)
      g_put(QJsonObject{{"ev", "open"}, {"url", url}});
    return true;
  }
};
Opener g_opener;

// Chromium's MPRIS name: org.mpris.MediaPlayer2.chromium.instance<n>,
// owned by the app's browser process (our parent).
QString mprisName() {
  QDBusConnectionInterface* i = QDBusConnection::sessionBus().interface();
  if (!i)
    return QString();
  const QStringList names = i->registeredServiceNames().value();
  // Chromium names it after its own process id, as it sees it: in sailjail
  // the sandbox's, as ours (the bus would say the host's)
  const QString own = QStringLiteral("org.mpris.MediaPlayer2.chromium.instance%1").arg(getppid());
  if (names.contains(own))
    return own;
  for (const QString& n : names)
    if (n.startsWith(QLatin1String("org.mpris.MediaPlayer2.chromium.")) && pidOf(n) == uint(getppid()))
      return n;
  return QString();
}

// Notifications: lipstick's org.freedesktop.Notifications (Electron's need
// libnotify, which Sailfish lacks). ours: the app's id; theirs: lipstick's.
const QString kNote = QStringLiteral("org.freedesktop.Notifications");
const QString kNotePath = QStringLiteral("/org/freedesktop/Notifications");
QHash<int, uint> g_noteTheirs; // ours -> theirs
QSet<int> g_notePending;       // sent, lipstick hasn't answered yet
QSet<int> g_noteGone;          // of those: closed or replaced meanwhile
bool g_noteClosed = false;     // any were (stop())

bool noteLive(int ours) {
  return ours != 0 && g_noteTheirs.contains(ours);
}

// A remote action argument as lipstick wants it: a QVariant in QDataStream
// form, base64 (here an int: type 2, not null, the value; big endian).
QString remoteInt(int v) {
  QByteArray b;
  for (uint x : {0u, 0u, 0u, 2u, 0u})
    b.append(char(x));
  for (int s = 24; s >= 0; s -= 8)
    b.append(char((uint(v) >> s) & 0xff));
  return QString::fromLatin1(b.toBase64());
}

void noteClose(uint theirs) {
  g_noteClosed = true;
  QDBusMessage m = QDBusMessage::createMethodCall(kNote, kNotePath, kNote, "CloseNotification");
  m << theirs;
  QDBusConnection::sessionBus().asyncCall(m);
}

void notifyClose(int ours) {
  if (g_notePending.contains(ours)) {   // its number isn't known yet: when it is
    g_noteGone.insert(ours);
    return;
  }
  const uint theirs = g_noteTheirs.take(ours);
  if (theirs)
    noteClose(theirs);
}

void notify(const QJsonObject& o) {
  const int ours = o.value("id").toInt();
  const QString title = o.value("title").toString().left(200);
  const QString body = o.value("body").toString().left(1000);
  const int before = o.value("replaces").toInt();
  const uint replaces = g_noteTheirs.take(before);
  if (!replaces)
    notifyClose(before);   // (still on its way: closed once it is there)
  QVariantMap hints;
  hints["x-nemo-preview-summary"] = title;
  hints["x-nemo-preview-body"] = body;
  hints["x-nemo-feedback"] = QStringLiteral("default");
  hints["category"] = QStringLiteral("x-nemo.general");
  // a tap calls activate(<id>) on our cover object (lipstick only)
  hints["x-nemo-remote-action-default"] =
      QString("%1 %2 %3 activate %4").arg(g_service, g_path, ident::iface("Cover"), remoteInt(ours));
  if (o.value("silent").toBool())
    hints["x-nemo-feedback"] = QString();
  QDBusMessage m = QDBusMessage::createMethodCall(kNote, kNotePath, kNote, "Notify");
  // the app's icon (a file of its own), else the theme's
  const QString icon = o.value("icon").toString();
  m << ident::appName() << replaces << (icon.isEmpty() ? QStringLiteral("icon-lock-information") : icon)
    << title << body << QStringList{QStringLiteral("default"), QStringLiteral("Open")}
    << hints << int(-1);
  g_notePending.insert(ours);
  QDBusPendingCallWatcher* w = new QDBusPendingCallWatcher(QDBusConnection::sessionBus().asyncCall(m));
  QObject::connect(w, &QDBusPendingCallWatcher::finished, [ours](QDBusPendingCallWatcher* w) {
    QDBusPendingReply<uint> r = *w;
    w->deleteLater();
    g_notePending.remove(ours);
    const bool gone = g_noteGone.remove(ours);
    if (r.isError()) {
      fprintf(stderr, "[notify] lipstick refused: %s\n", qPrintable(r.error().message()));
      g_put(QJsonObject{{"ev", "notify-closed"}, {"id", ours}});
      return;
    }
    if (gone)
      noteClose(r.value());
    else
      g_noteTheirs.insert(ours, r.value());
  });
}

QGeoPositionInfoSource* g_loc = nullptr;
bool g_locOn = false;

void locStart(bool high) {
  if (!g_loc) {
    g_loc = QGeoPositionInfoSource::createDefaultSource(nullptr);
    if (!g_loc) {
      g_put(QJsonObject{{"ev", "loc-error"}, {"msg", "no positioning on this phone"}});
      return;
    }
    fprintf(stderr, "[loc] source %s\n", qPrintable(g_loc->sourceName()));
    QObject::connect(g_loc, &QGeoPositionInfoSource::positionUpdated, [](const QGeoPositionInfo& p) {
      if (!g_locOn || !p.isValid())
        return;
      const QGeoCoordinate c = p.coordinate();
      QJsonObject o{{"ev", "loc"}, {"lat", c.latitude()}, {"lon", c.longitude()},
                    {"t", double(p.timestamp().toMSecsSinceEpoch())}};
      o["acc"] = p.hasAttribute(QGeoPositionInfo::HorizontalAccuracy)
                     ? p.attribute(QGeoPositionInfo::HorizontalAccuracy) : 1000.0;
      if (c.type() == QGeoCoordinate::Coordinate3D)
        o["alt"] = c.altitude();
      if (p.hasAttribute(QGeoPositionInfo::VerticalAccuracy))
        o["altacc"] = p.attribute(QGeoPositionInfo::VerticalAccuracy);
      if (p.hasAttribute(QGeoPositionInfo::Direction))
        o["heading"] = p.attribute(QGeoPositionInfo::Direction);
      if (p.hasAttribute(QGeoPositionInfo::GroundSpeed))
        o["speed"] = p.attribute(QGeoPositionInfo::GroundSpeed);
      g_put(o);
    });
    QObject::connect(g_loc, static_cast<void (QGeoPositionInfoSource::*)(QGeoPositionInfoSource::Error)>(
                                &QGeoPositionInfoSource::error),
                     [](QGeoPositionInfoSource::Error e) {
                       g_put(QJsonObject{{"ev", "loc-error"}, {"msg", QString("positioning error %1").arg(int(e))}});
                     });
  }
  g_loc->setPreferredPositioningMethods(high ? QGeoPositionInfoSource::AllPositioningMethods
                                             : QGeoPositionInfoSource::NonSatellitePositioningMethods);
  g_loc->setUpdateInterval(1000);
  g_locOn = true;
  // the last known position at once, if there is one
  const QGeoPositionInfo last = g_loc->lastKnownPosition();
  if (last.isValid())
    Q_EMIT g_loc->positionUpdated(last);
  g_loc->startUpdates();
}

void locStop() {
  g_locOn = false;
  if (g_loc)
    g_loc->stopUpdates();
}

}  // namespace

void start(Put put) {
  g_put = std::move(put);
  watchScreen();
  const int pid = int(getppid());  // the app's browser process started us
  QDBusConnection bus = QDBusConnection::sessionBus();
  // links from other apps: only the instance owning the app's name
  // (ident.h: not Myoni's web apps)
  const QString open = ident::openPath();
  if (!open.isEmpty() && !ident::dbusName().isEmpty() && !bus.registerVirtualObject(open, &g_opener))
    fprintf(stderr, "[open] could not register %s\n", qPrintable(open));
  if (ident::org().isEmpty()) {
    fprintf(stderr, "[cover] no SFE_ORG: no cover buttons\n");
    return;
  }
  g_service = QString("org.sailfishos.coveraction.%1.pid%2.id1").arg(ident::org()).arg(pid);
  g_path = "/" + QString(g_service).replace('.', '/');
  if (bus.registerVirtualObject(g_path, &g_cover) && bus.registerService(g_service)) {
    g_put(QJsonObject{{"ev", "cover-service"}, {"service", g_service}});
  } else {
    fprintf(stderr, "[cover] could not claim %s: %s\n", qPrintable(g_service),
            qPrintable(bus.lastError().message()));
  }
}

void handle(const QString& op, const QJsonObject& o) {
  if (op == "mpris") {
    const QString cmd = o.value("cmd").toString();
    if (cmd != "PlayPause" && cmd != "Play" && cmd != "Pause" && cmd != "Next" && cmd != "Previous")
      return;
    const QString name = mprisName();
    if (name.isEmpty()) {
      fprintf(stderr, "[cover] no media player of the app's on the bus\n");
      return;
    }
    QDBusMessage m = QDBusMessage::createMethodCall(name, "/org/mpris/MediaPlayer2",
                                                    "org.mpris.MediaPlayer2.Player", cmd);
    QDBusConnection::sessionBus().asyncCall(m);
  } else if (op == "mpris-status") {
    // The player's PlaybackStatus (Playing/Paused/Stopped), as the lock
    // screen shows it and PlayPause toggles it: the cover's button follows
    // it (a tab's media events alone can't tell which of several players
    // paused). "" = no player of the app's.
    const QString name = mprisName();
    if (name.isEmpty()) {
      g_put(QJsonObject{{"ev", "mpris-status"}, {"status", ""}});
      return;
    }
    QDBusMessage m = QDBusMessage::createMethodCall(name, "/org/mpris/MediaPlayer2",
                                                    "org.freedesktop.DBus.Properties", "Get");
    m << QStringLiteral("org.mpris.MediaPlayer2.Player") << QStringLiteral("PlaybackStatus");
    auto* w = new QDBusPendingCallWatcher(QDBusConnection::sessionBus().asyncCall(m));
    QObject::connect(w, &QDBusPendingCallWatcher::finished, [](QDBusPendingCallWatcher* w) {
      QDBusPendingReply<QDBusVariant> r = *w;
      g_put(QJsonObject{{"ev", "mpris-status"}, {"status", r.isValid() ? r.value().variant().toString() : QString()}});
      w->deleteLater();
    });
  } else if (op == "loc-start") {
    locStart(o.value("high").toInt() != 0);
  } else if (op == "loc-stop") {
    locStop();
  } else if (op == "notify") {
    notify(o);
  } else if (op == "notify-close") {
    notifyClose(o.value("id").toInt());
  } else if (op == "buzz") {
    // A short vibration by its event's name, as Silica's own (Nemo.Ngf's
    // NonGraphicalFeedback, QtFeedback's ThemeEffect: both are this call,
    // libngf-qt's clientprivate.cpp). ngfd knows the phone's motor and the
    // user's settings; not answered for, and not started if it isn't there.
    static const QStringList kEvents{"pulldown_highlight", "pulldown_lock", "feedback_press_weak", "close_app"};
    const QString event = o.value("event").toString();
    if (!kEvents.contains(event))
      return;
    QDBusMessage m = QDBusMessage::createMethodCall("com.nokia.NonGraphicFeedback1.Backend", "/com/nokia/NonGraphicFeedback1",
                                                    "com.nokia.NonGraphicFeedback1", "Play");
    m << event << QVariantMap();
    m.setAutoStartService(false);
    QDBusConnection::systemBus().send(m);
  } else if (op == "share") {
    // Sailfish's share sheet: sailfish-share's org.sailfishos.share
    // share(a{sv}), with the configuration Sailfish.Share's ShareAction
    // sends (toConfiguration): the text as one text/plain resource, or a
    // link as sailfish-components-webview's WebShareAction shares one
    // (text/x-url, its title and address).
    const QString url = o.value("url").toString().left(100000);
    const QString text = o.value("text").toString().left(100000);
    QVariantMap res;
    QVariantMap conf;
    if (!url.isEmpty()) {
      res["type"] = QStringLiteral("text/x-url");
      res["linkTitle"] = o.value("title").toString().left(1000);
      res["status"] = url;
      conf["mimeType"] = QStringLiteral("text/x-url");
    } else if (!text.isEmpty()) {
      res["name"] = QStringLiteral("text.txt");
      res["data"] = text;
      res["type"] = QStringLiteral("text/plain");
      conf["mimeType"] = QStringLiteral("text/plain");
    } else {
      return;
    }
    conf["resources"] = QVariantList{res};
    QDBusMessage m = QDBusMessage::createMethodCall("org.sailfishos.share", "/", "org.sailfishos.share", "share");
    m << conf;
    auto* w = new QDBusPendingCallWatcher(QDBusConnection::sessionBus().asyncCall(m));
    QObject::connect(w, &QDBusPendingCallWatcher::finished, [](QDBusPendingCallWatcher* w) {
      QDBusPendingReply<> r = *w;
      if (r.isError())
        fprintf(stderr, "[share] sailfish-share refused: %s\n", qPrintable(r.error().message()));
      w->deleteLater();
    });
  }
}

// Before the process ends: the notifications closed on the way out (a private
// tab's) are gone from the Events view, those lipstick is still answering
// for too. Half a second at most.
void stop() {
  QElapsedTimer t;
  t.start();
  while (!g_noteGone.isEmpty() && t.elapsed() < 400)
    QCoreApplication::processEvents(QEventLoop::WaitForMoreEvents, 50);
  if (!g_noteClosed)
    return;
  // an answer to this comes after everything sent before it
  QDBusConnection::sessionBus().call(
      QDBusMessage::createMethodCall(kNote, kNotePath, "org.freedesktop.DBus.Peer", "Ping"), QDBus::Block, 200);
}

}  // namespace sfos

#include "sfos.moc"
