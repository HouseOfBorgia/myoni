// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// fake-ngf.cpp -- takes the feedback service's name on the test's bus, for
// fuzz-helper.py: prints "play <event> <signature>" for each call.
#include <QCoreApplication>
#include <QDBusConnection>
#include <QDBusMessage>
#include <QDBusVirtualObject>
#include <cstdio>

struct Ngf : QDBusVirtualObject {
  QString introspect(const QString&) const override { return QString(); }
  bool handleMessage(const QDBusMessage& m, const QDBusConnection& c) override {
    if (m.interface() != "com.nokia.NonGraphicFeedback1" || m.member() != "Play")
      return false;
    printf("play %s %s\n", qPrintable(m.arguments().value(0).toString()), qPrintable(m.signature()));
    fflush(stdout);
    c.send(m.createReply(quint32(1)));
    return true;
  }
};

int main(int argc, char** argv) {
  QCoreApplication app(argc, argv);
  Ngf ngf;
  QDBusConnection bus = QDBusConnection::systemBus();
  if (!bus.registerVirtualObject("/com/nokia/NonGraphicFeedback1", &ngf) || !bus.registerService("com.nokia.NonGraphicFeedback1.Backend"))
    return 1;
  puts("ready");
  fflush(stdout);
  return app.exec();
}
