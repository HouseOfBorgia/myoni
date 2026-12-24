// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// fake-mce.cpp -- takes mce's name on the test's bus and sends the signal
// named on the command line (fuzz-helper.py): sfoshelper must hear it.
#include <QCoreApplication>
#include <QDBusConnection>
#include <QDBusMessage>
#include <unistd.h>
#include <cstdio>

int main(int argc, char** argv) {
  QCoreApplication app(argc, argv);
  QDBusConnection bus = QDBusConnection::systemBus();
  if (argc < 3 || !bus.registerService("com.nokia.mce"))
    return 1;
  QDBusMessage m = QDBusMessage::createSignal("/com/nokia/mce/signal", "com.nokia.mce.signal", argv[1]);
  m << QString::fromUtf8(argv[2]);
  if (!bus.send(m))
    return 1;
  bus.call(QDBusMessage::createMethodCall("org.freedesktop.DBus", "/", "org.freedesktop.DBus", "GetId"));
  sleep(1);
  return 0;
}
