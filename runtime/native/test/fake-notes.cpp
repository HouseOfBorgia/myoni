// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// fake-notes.cpp -- lipstick's notifications on the test's bus, slow to
// answer (250 ms), for fuzz-helper.py: prints "shown <n>" and "closed <n>".
#include <QCoreApplication>
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusVirtualObject>
#include <QTimer>
#include <cstdio>

struct Notes : QDBusVirtualObject {
  uint next = 100;
  QString introspect(const QString&) const override { return QString(); }
  bool handleMessage(const QDBusMessage& m, const QDBusConnection& c) override {
    if (m.member() == QLatin1String("Notify")) {
      const uint replaces = m.arguments().value(1).toUInt();
      const uint id = replaces ? replaces : next++;
      printf("shown %u\n", id);
      fflush(stdout);
      m.setDelayedReply(true);
      QTimer::singleShot(250, this, [m, c, id] { c.send(m.createReply(id)); });
      return true;
    }
    if (m.member() == QLatin1String("CloseNotification")) {
      printf("closed %u\n", m.arguments().value(0).toUInt());
      fflush(stdout);
      c.send(m.createReply());
      return true;
    }
    return false;
  }
};

int main(int argc, char** argv) {
  QCoreApplication app(argc, argv);
  QDBusConnection bus = QDBusConnection::sessionBus();
  Notes notes;
  if (!bus.registerVirtualObject("/org/freedesktop/Notifications", &notes) || !bus.registerService("org.freedesktop.Notifications"))
    return 1;
  printf("ready\n");
  fflush(stdout);
  return app.exec();
}
