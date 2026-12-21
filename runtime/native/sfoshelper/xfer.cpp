// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// xfer.cpp -- see xfer.h. Written from the public org.nemo.transferengine
// D-Bus interface (TransferEngine-qt5/transferengineinterface.h).
#include "xfer.h"
#include "ident.h"

#include <QDBusConnection>
#include <QDBusConnectionInterface>
#include <QDBusMessage>
#include <QDBusPendingCallWatcher>
#include <QDBusPendingReply>
#include <QDBusVirtualObject>
#include <QStringList>

#include <cstdio>
#include <cstdlib>

namespace xfer {
namespace {

const QString kService = QStringLiteral("org.nemo.transferengine");
const QString kPath = QStringLiteral("/org/nemo/transferengine");
const QString kIface = QStringLiteral("org.nemo.transferengine");
const QString kOwnPath = QStringLiteral("/transfers");
const QString kOwnIface = ident::iface("Transfers");
QString g_ownName;  // ident.h: the app's bus name, or none
const QString kIcon = QStringLiteral("icon-m-cloud-download");

Put g_put;
bool g_haveName = false;

QDBusMessage call(const QString& method, const QVariantList& args) {
  QDBusMessage m = QDBusMessage::createMethodCall(kService, kPath, kIface, method);
  m.setArguments(args);
  return m;
}

void fire(const QString& method, const QVariantList& args) {
  QDBusConnection bus = QDBusConnection::sessionBus();
  auto* w = new QDBusPendingCallWatcher(bus.asyncCall(call(method, args)));
  QObject::connect(w, &QDBusPendingCallWatcher::finished, [method](QDBusPendingCallWatcher* w) {
    if (w->isError())
      fprintf(stderr, "[xfer] %s failed: %s\n", qPrintable(method), qPrintable(w->error().message()));
    w->deleteLater();
  });
}

// The cancel and restart buttons on the Transfers page call these. Only
// Transfer Engine itself may.
class Callbacks : public QDBusVirtualObject {
 public:
  QString introspect(const QString&) const override {
    return QStringLiteral("<interface name=\"") + kOwnIface + QStringLiteral("\">"
        "<method name=\"cancelTransfer\"><arg name=\"id\" type=\"i\" direction=\"in\"/></method>"
        "<method name=\"restartTransfer\"><arg name=\"id\" type=\"i\" direction=\"in\"/></method>"
        "</interface>");
  }

  bool handleMessage(const QDBusMessage& m, const QDBusConnection& bus) override {
    if (m.type() != QDBusMessage::MethodCallMessage || m.interface() != kOwnIface)
      return false;
    const QString what = m.member() == QLatin1String("cancelTransfer") ? QStringLiteral("xfer-cancel")
                       : m.member() == QLatin1String("restartTransfer") ? QStringLiteral("xfer-restart")
                       : QString();
    if (what.isEmpty() || m.arguments().size() != 1)
      return false;
    const QString owner = bus.interface() ? bus.interface()->serviceOwner(kService).value() : QString();
    if (owner.isEmpty() || owner != m.service()) {
      bus.send(m.createErrorReply(QDBusError::AccessDenied, QStringLiteral("Only Transfer Engine may")));
      return true;
    }
    g_put(QJsonObject{{"ev", what}, {"xfer", m.arguments().at(0).toInt()}});
    bus.send(m.createReply());
    return true;
  }
};

}  // namespace

void start(Put put) {
  g_put = std::move(put);
  QDBusConnection bus = QDBusConnection::sessionBus();
  static Callbacks cb;
  if (!bus.registerVirtualObject(kOwnPath, &cb))
    fprintf(stderr, "[xfer] could not register %s\n", qPrintable(kOwnPath));
  // only the instance the start script gave the app's name (ident.h): a
  // second one holding it would get the links from other apps (sfos.cpp
  // Opener) and keep the first from it
  g_ownName = ident::dbusName();
  if (g_ownName.isEmpty())
    return;
  g_haveName = bus.registerService(g_ownName);
  if (!g_haveName)
    fprintf(stderr, "[xfer] %s taken: Transfers' cancel/restart buttons go to the unique name\n",
            qPrintable(g_ownName));
}

void handle(const QString& op, const QJsonObject& o) {
  if (op == QLatin1String("xfer-new")) {
    const int dl = o.value("dl").toInt();
    QDBusConnection bus = QDBusConnection::sessionBus();
    const QString me = g_haveName ? g_ownName : bus.baseService();
    const QStringList callback{me, kOwnPath, kOwnIface};
    auto* w = new QDBusPendingCallWatcher(bus.asyncCall(call(QStringLiteral("createDownload"), {
        o.value("name").toString(), kIcon, kIcon, o.value("path").toString(),
        o.value("mime").toString(), QVariant::fromValue<qlonglong>(qlonglong(o.value("size").toDouble())),
        callback, QStringLiteral("cancelTransfer"), QStringLiteral("restartTransfer")})));
    QObject::connect(w, &QDBusPendingCallWatcher::finished, [dl](QDBusPendingCallWatcher* w) {
      const QDBusPendingReply<int> r = *w;
      int id = 0;
      if (r.isError())
        fprintf(stderr, "[xfer] createDownload failed: %s\n", qPrintable(r.error().message()));
      else
        id = r.value();
      if (id > 0)
        fire(QStringLiteral("startTransfer"), {id});
      g_put(QJsonObject{{"ev", "xfer-id"}, {"dl", dl}, {"xfer", id}});
      w->deleteLater();
    });
  } else if (op == QLatin1String("xfer-progress")) {
    fire(QStringLiteral("updateTransferProgress"), {o.value("xfer").toInt(), o.value("p").toDouble()});
  } else if (op == QLatin1String("xfer-start")) {
    fire(QStringLiteral("startTransfer"), {o.value("xfer").toInt()});
  } else if (op == QLatin1String("xfer-done")) {
    const int id = o.value("xfer").toInt();
    const int status = o.value("status").toInt();
    if (status == 4)
      fire(QStringLiteral("updateTransferProgress"), {id, 1.0});
    fire(QStringLiteral("finishTransfer"), {id, status, o.value("reason").toString()});
  }
}

}  // namespace xfer
