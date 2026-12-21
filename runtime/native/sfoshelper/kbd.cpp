// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// kbd.cpp -- Sailfish keyboard (maliit-server) for Chromium's own Wayland
// window.
//
// Lipstick offers no Wayland text-input protocol, the only way Chromium's
// window asks for an on-screen keyboard. Sailfish apps reach the keyboard
// through the Maliit Qt input-context plugin instead, which speaks D-Bus to
// maliit-server (maliit-framework: input-context/minputcontext.cpp,
// connection/dbusserverconnection.cpp, dbus_interfaces/*.xml). This file is
// that plugin's client half without Qt widgets:
//   - the server's peer-to-peer address is the "address" property of
//     org.maliit.Server.Address at /org/maliit/server/address on the session
//     bus (MALIIT_SERVER_ADDRESS overrides it);
//   - on that connection the server is /com/meego/inputmethod/uiserver1
//     (com.meego.inputmethod.uiserver1) and calls us back at
//     /com/meego/inputmethod/inputcontext (com.meego.inputmethod.inputcontext1);
//   - focus on a field: activateContext (once), updateWidgetInformation(state,
//     true), showInputMethod; text changes: updateWidgetInformation(state,
//     false); focus gone: updateWidgetInformation({focusState: false}, true),
//     hideInputMethod. The state keys are the plugin's getStateInformation().
//   - reset whenever a field loses focus (the plugin's commit()/reset()), so
//     the keyboard drops the word it was building and its prediction context.
//     The keyboard may answer with that word as a commit; the page already
//     has it, so commits right after a reset, or with no field, are dropped.
//   - on exit the same hide and reset, sent synchronously, then disconnect,
//     so the keyboard is left as other apps expect it.
// Incoming calls are taken by a QDBusVirtualObject, so no moc and no
// metatypes for a(iii) are needed. Everything runs on a "kbd" QThread with its
// own event loop (written for the CEF probe, whose UI thread ran CEF's loop;
// sfoshelper runs Qt's loop on its main thread and this one beside it).
// Typed text is never logged.

#include "kbd.h"

#include <QCoreApplication>
#include <QDBusConnection>
#include <QDBusError>
#include <QDBusMessage>
#include <QDBusVariant>
#include <QDBusVirtualObject>
#include <QElapsedTimer>
#include <QEvent>
#include <QThread>
#include <QTimer>
#include <QVariantMap>

#include <cstdarg>
#include <cstdio>

namespace kbd {
namespace {

const char kConn[] = "sfe-maliit";
const char kServerPath[] = "/com/meego/inputmethod/uiserver1";
const char kServerIface[] = "com.meego.inputmethod.uiserver1";
const char kContextPath[] = "/com/meego/inputmethod/inputcontext";

// Maliit::TextContentType (maliit/namespace.h).
enum { kFreeText = 0, kNumber = 1, kPhoneNumber = 2, kEmail = 3, kUrl = 4 };
// Maliit::EventRequestType: a key meant only as a signal, not an event.
const unsigned kEventRequestSignalOnly = 1;

const char kIntrospect[] =
    "  <interface name=\"com.meego.inputmethod.inputcontext1\">\n"
    "    <method name=\"activationLostEvent\"/>\n"
    "    <method name=\"imInitiatedHide\"/>\n"
    "    <method name=\"commitString\"><arg type=\"s\"/><arg type=\"i\"/>"
    "<arg type=\"i\"/><arg type=\"i\"/></method>\n"
    "    <method name=\"updatePreedit\"><arg type=\"s\"/><arg type=\"a(iii)\"/>"
    "<arg type=\"i\"/><arg type=\"i\"/><arg type=\"i\"/></method>\n"
    "    <method name=\"updateInputMethodArea\"><arg type=\"i\"/>"
    "<arg type=\"i\"/><arg type=\"i\"/><arg type=\"i\"/></method>\n"
    "    <method name=\"keyEvent\"><arg type=\"i\"/><arg type=\"i\"/>"
    "<arg type=\"i\"/><arg type=\"s\"/><arg type=\"b\"/><arg type=\"i\"/>"
    "<arg type=\"y\"/></method>\n"
    "  </interface>\n";

void klog(const char* fmt, ...) {
  va_list ap;
  va_start(ap, fmt);
  fputs("[kbd] ", stderr);
  vfprintf(stderr, fmt, ap);
  fputc('\n', stderr);
  fflush(stderr);
  va_end(ap);
}

// A closure delivered to an object's thread (postEvent is thread-safe; Qt 5.6
// has no functor invokeMethod).
struct CallEvent : QEvent {
  static QEvent::Type kind() {
    static int t = QEvent::registerEventType();
    return QEvent::Type(t);
  }
  explicit CallEvent(std::function<void()> f)
      : QEvent(kind()), fn(std::move(f)) {}
  std::function<void()> fn;
};

class Client : public QDBusVirtualObject {
 public:
  Client(Sink sink, bool prediction)
      : sink_(std::move(sink)), prediction_(prediction) {
    clock_.start();
  }

  void post(std::function<void()> f) {
    QCoreApplication::postEvent(this, new CallEvent(std::move(f)));
  }

  bool event(QEvent* e) override {
    if (e->type() == CallEvent::kind()) {
      static_cast<CallEvent*>(e)->fn();
      return true;
    }
    return QDBusVirtualObject::event(e);
  }

  // ---- kbd thread

  void tryConnect() {
    if (connected_ && QDBusConnection(kConn).isConnected())
      return;
    if (connected_) {
      klog("connection to maliit-server lost");
      QDBusConnection::disconnectFromPeer(kConn);
      connected_ = contextActive_ = false;
    }
    QString addr = QString::fromLocal8Bit(qgetenv("MALIIT_SERVER_ADDRESS"));
    if (addr.isEmpty()) {
      QDBusMessage m = QDBusMessage::createMethodCall(
          "org.maliit.server", "/org/maliit/server/address",
          "org.freedesktop.DBus.Properties", "Get");
      m << QString("org.maliit.Server.Address") << QString("address");
      QDBusMessage r = QDBusConnection::sessionBus().call(m, QDBus::Block, 2000);
      if (r.type() == QDBusMessage::ReplyMessage && !r.arguments().isEmpty())
        addr = r.arguments().at(0).value<QDBusVariant>().variant().toString();
      else if (fails_ < 3)
        klog("no maliit-server address on the session bus: %s",
             qPrintable(r.errorMessage()));
    }
    if (!addr.isEmpty()) {
      QDBusConnection c = QDBusConnection::connectToPeer(addr, kConn);
      if (c.isConnected() && c.registerVirtualObject(kContextPath, this)) {
        connected_ = true;
        fails_ = 0;
        klog("connected to maliit-server");
        if (shown_ && haveLast_) {  // reconnected while a field had focus
          send("activateContext");
          contextActive_ = true;
          send("updateWidgetInformation",
               QVariantList() << QVariant(state(last_)) << QVariant(true));
          send("showInputMethod");
        }
        return;
      }
      if (fails_ < 3)
        klog("cannot connect to maliit-server: %s",
             qPrintable(c.lastError().message()));
      QDBusConnection::disconnectFromPeer(kConn);
    }
    fails_++;
    if (!retry_) {
      retry_ = new QTimer(this);
      retry_->setSingleShot(true);
      QObject::connect(retry_, &QTimer::timeout, [this] { tryConnect(); });
    }
    retry_->start(5000);
  }

  void focus(const Field& f, bool changed) {
    last_ = f;
    haveLast_ = true;
    if (!connected_) {
      shown_ = true;  // tryConnect shows it once connected
      tryConnect();
      return;
    }
    if (!contextActive_) {
      send("activateContext");
      contextActive_ = true;
    } else if (changed || f.reset) {
      resetKeyboard();  // the previous field lost focus, or the word is over
    }
    send("updateWidgetInformation",
         QVariantList() << QVariant(state(f)) << QVariant(changed));
    if (changed || !shown_)
      send("showInputMethod");
    shown_ = true;
  }

  void blur() {
    haveLast_ = false;
    if (!shown_)
      return;
    shown_ = false;
    if (!connected_)
      return;
    resetKeyboard();
    QVariantMap st;
    st["focusState"] = false;
    send("updateWidgetInformation", QVariantList() << QVariant(st) << QVariant(true));
    send("hideInputMethod");
  }

  // Before exit: leave the keyboard as the Qt plugin would. Synchronous, so
  // the messages reach the server before the process ends.
  void shutdown() {
    if (retry_)
      retry_->stop();
    if (connected_ && QDBusConnection(kConn).isConnected()) {
      if (shown_) {
        shown_ = false;
        QVariantMap st;
        st["focusState"] = false;
        callSync("reset");
        callSync("updateWidgetInformation", QVariantList() << QVariant(st) << QVariant(true));
        callSync("hideInputMethod");
      }
      klog("disconnected from maliit-server");
    }
    if (connected_)
      QDBusConnection::disconnectFromPeer(kConn);
    connected_ = contextActive_ = false;
  }

  // ---- incoming calls (Qt delivers them on this object's thread; state
  // changes still go through post() to keep the order with queued calls)

  QString introspect(const QString&) const override { return kIntrospect; }

  bool handleMessage(const QDBusMessage& m, const QDBusConnection& c) override {
    const QString name = m.member();
    const QVariantList a = m.arguments();
    QVariantList out;
    // Text for a field that no longer has focus is dropped (see the top).
    const bool forField = shown_ && clock_.elapsed() >= quietUntil_;
    if (name == "commitString" && a.size() >= 3) {
      if (forField)
        sink_.commit(a[0].toString().toStdString(), a[1].toInt(), a[2].toInt());
    } else if (name == "updatePreedit" && !a.isEmpty()) {
      // updatePreedit(text, formatting, replaceStart, replaceLength, cursor)
      if (forField)
        sink_.preedit(a[0].toString().toStdString(), a.size() >= 4 ? a[2].toInt() : 0,
                      a.size() >= 4 ? a[3].toInt() : 0);
    } else if (name == "keyEvent" && a.size() >= 7) {
      if (a[6].toUInt() != kEventRequestSignalOnly &&
          (a[0].toInt() == QEvent::KeyPress || a[0].toInt() == QEvent::KeyRelease))
        sink_.key(a[1].toInt(), a[0].toInt() == QEvent::KeyPress,
                  a[3].toString().toStdString());
    } else if (name == "imInitiatedHide") {
      post([this] { shown_ = false; });
      klog("keyboard closed on its own side");
      sink_.closed();
    } else if (name == "activationLostEvent") {
      post([this] { contextActive_ = false; });
      klog("context taken by another app");
    } else if (name == "updateInputMethodArea" && a.size() >= 4) {
      klog("keyboard area x=%d y=%d w=%d h=%d", a[0].toInt(), a[1].toInt(),
           a[2].toInt(), a[3].toInt());
    } else if (name == "preeditRectangle") {
      out << false << 0 << 0 << 0 << 0;
    } else if (name == "selection") {
      out << false << QString();
    }
    // setLanguage, setRedirectKeys, setDetectableAutoRepeat, ... need nothing.
    if (!m.isReplyRequired())
      return true;
    QDBusMessage reply = m.createReply(out);
    c.send(reply);
    return true;
  }

 private:
  void send(const char* method, const QVariantList& args = QVariantList()) {
    QDBusConnection c(kConn);
    if (!c.isConnected()) {
      tryConnect();
      return;
    }
    QDBusMessage m = QDBusMessage::createMethodCall(QString(), kServerPath,
                                                    kServerIface, method);
    m.setArguments(args);
    c.send(m);
  }

  void callSync(const char* method, const QVariantList& args = QVariantList()) {
    QDBusMessage m = QDBusMessage::createMethodCall(QString(), kServerPath,
                                                    kServerIface, method);
    m.setArguments(args);
    QDBusConnection(kConn).call(m, QDBus::Block, 500);
  }

  void resetKeyboard() {
    send("reset");
    quietUntil_ = clock_.elapsed() + 200;
  }

  // MInputContext::getStateInformation for an HTML field.
  QVariantMap state(const Field& f) const {
    const std::string& k = f.kind;
    const std::string& im = f.inputMode;
    int type = kFreeText;
    qint64 hints = 0;
    bool hidden = false;
    if (k == "password") {
      hidden = true;
      hints |= Qt::ImhHiddenText | Qt::ImhSensitiveData | Qt::ImhNoAutoUppercase |
               Qt::ImhNoPredictiveText;
    } else if (k == "number" || im == "decimal") {
      type = kNumber;
      hints |= Qt::ImhFormattedNumbersOnly;
    } else if (im == "numeric") {
      type = kNumber;
      hints |= Qt::ImhDigitsOnly;
    } else if (k == "tel" || im == "tel") {
      type = kPhoneNumber;
      hints |= Qt::ImhDialableCharactersOnly;
    } else if (k == "email" || im == "email") {
      type = kEmail;
      hints |= Qt::ImhEmailCharactersOnly;
    } else if (k == "url" || im == "url") {
      type = kUrl;
      hints |= Qt::ImhUrlCharactersOnly;
    }
    if (type != kFreeText)
      hints |= Qt::ImhNoAutoUppercase | Qt::ImhNoPredictiveText;
    if (k == "textarea" || k == "editable")
      hints |= Qt::ImhMultiLine;
    if (f.autocap == 0)
      hints |= Qt::ImhNoAutoUppercase;
    if (f.predict == 0 || (f.predict < 0 && !prediction_))
      hints |= Qt::ImhNoPredictiveText;

    QVariantMap s;
    s["focusState"] = true;
    s["contentType"] = type;
    s["autocapitalizationEnabled"] = !(hints & Qt::ImhNoAutoUppercase);
    s["hiddenText"] = hidden;
    s["predictionEnabled"] = !(hints & Qt::ImhNoPredictiveText);
    s["maliit-inputmethod-hints"] = QVariant(hints);
    if (f.hasText) {
      s["surroundingText"] = QString::fromStdString(f.text);
      s["cursorPosition"] = f.cursor;
      s["anchorPosition"] = f.anchor;
      s["hasSelection"] = f.cursor != f.anchor;
    }
    s["toolbarId"] = 0;
    return s;
  }

  Sink sink_;
  bool prediction_;
  bool connected_ = false;
  bool contextActive_ = false;
  bool shown_ = false;
  bool haveLast_ = false;
  Field last_;
  QTimer* retry_ = nullptr;
  int fails_ = 0;
  QElapsedTimer clock_;
  qint64 quietUntil_ = 0;
};

Client* g_client = nullptr;
QThread* g_thread = nullptr;

}  // namespace

void start(Sink sink, bool prediction) {
  if (g_client)
    return;
  if (!QCoreApplication::instance()) {
    // Never exec'd; Qt only needs it to exist. main() sets QT_NO_GLIB so Qt
    // keeps out of the glib main context CEF's loop runs.
    static int argc = 1;
    static char arg0[] = "sfoshelper";
    static char* argv[] = {arg0, nullptr};
    new QCoreApplication(argc, argv);
  }
  g_thread = new QThread;
  g_thread->setObjectName("kbd");
  g_client = new Client(std::move(sink), prediction);
  g_client->moveToThread(g_thread);
  g_thread->start();
  g_client->post([] { g_client->tryConnect(); });
  klog("bridge started (word prediction %s)", prediction ? "on" : "off");
}

void focus(const Field& field, bool focusChanged) {
  if (!g_client)
    return;
  Field f = field;
  g_client->post([f, focusChanged] { g_client->focus(f, focusChanged); });
}

void blur() {
  if (g_client)
    g_client->post([] { g_client->blur(); });
}

void stop() {
  if (!g_thread)
    return;
  g_client->post([] {
    g_client->shutdown();
    QThread::currentThread()->quit();
  });
  g_thread->wait(3000);
}

}  // namespace kbd
