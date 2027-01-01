// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// sfoshelper -- the runtime's Sailfish side, for the app that starts it: a
// Qt process with no UI that does what needs Qt or Sailfish D-Bus, so the
// Electron process stays free of Qt: the keyboard bridge (kbd.cpp, from the
// CEF probe, engine commit bde08a9),
// downloads in Sailfish Transfers (xfer.cpp), and cover buttons, media
// commands and location (sfos.cpp). Started by runtime/js/helper.js.
// SFE_KBD=0 leaves the keyboard out.
//
// stdin, one JSON object per line, from the app's main process
// (runtime/js/helper.js):
//   {"op":"focus","kind":"text","im":"","fc":1,"pred":1[,"rs":1][,"ac":0][,"text":"..","cur":3,"anc":3]}
//   {"op":"blur"}
// stdout, one JSON object per line:
//   {"ev":"commit","text":"..","rs":0,"rl":0}
//   {"ev":"preedit","text":"..","rs":0,"rl":0}
//   {"ev":"key","qt":16777219,"press":1,"text":""}
//   {"ev":"closed"}
//   plus the xfer-* lines in xfer.h.
// "[kbd]" and "[xfer]" log lines go to stderr. Exits when stdin closes or on SIGTERM/SIGINT,
// in both cases through kbd::stop(), which hides and resets the keyboard if a
// field had it. Word prediction follows each focus's "pred" (the app's setting),
// else SFE_KBD_PREDICT=1.

#include "kbd.h"
#include "sfos.h"
#include "xfer.h"

#include <QCoreApplication>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSocketNotifier>

#include <fcntl.h>
#include <signal.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>

static std::mutex g_outLock;
static int g_sigPipe[2] = {-1, -1};

static void onSignal(int) {
  const char c = 1;
  (void)!write(g_sigPipe[1], &c, 1);
}

static void put(const QJsonObject& o) {
  const QByteArray b = QJsonDocument(o).toJson(QJsonDocument::Compact);
  std::lock_guard<std::mutex> lock(g_outLock);
  fwrite(b.constData(), 1, size_t(b.size()), stdout);
  fputc('\n', stdout);
  fflush(stdout);
}

static QString qs(const std::string& s) {
  return QString::fromUtf8(s.data(), int(s.size()));
}

static void handle(const QByteArray& line) {
  const QJsonObject o = QJsonDocument::fromJson(line).object();
  const QString op = o.value("op").toString();
  if (op == "focus") {
    kbd::Field f;
    f.kind = o.value("kind").toString().toStdString();
    f.inputMode = o.value("im").toString().toStdString();
    if (o.contains("pred"))
      f.predict = o.value("pred").toInt() != 0 ? 1 : 0;
    if (o.contains("ac") && o.value("ac").toInt() == 0)
      f.autocap = 0;
    f.reset = o.value("rs").toInt() != 0;
    if (o.contains("text")) {
      f.hasText = true;
      f.text = o.value("text").toString().toStdString();
      f.cursor = o.value("cur").toInt(-1);
      f.anchor = o.value("anc").toInt(-1);
    }
    kbd::focus(f, o.value("fc").toInt() != 0);
  } else if (op == "blur") {
    kbd::blur();
  } else if (op.startsWith("xfer-")) {
    xfer::handle(op, o);
  } else if (op.startsWith("mpris") || op.startsWith("loc-") || op.startsWith("notify") || op == "share" || op == "buzz") {
    sfos::handle(op, o);
  }
}

int main(int argc, char* argv[]) {
  setenv("QT_NO_GLIB", "1", 1);
  signal(SIGPIPE, SIG_IGN);  // Electron may be gone before our last output
  QCoreApplication app(argc, argv);
  // SIGTERM/SIGINT end the event loop, so kbd::stop() still runs.
  QSocketNotifier* sigs = nullptr;
  if (pipe2(g_sigPipe, O_CLOEXEC | O_NONBLOCK) == 0) {
    struct sigaction sa = {};
    sa.sa_handler = onSignal;
    sigemptyset(&sa.sa_mask);
    sigaction(SIGTERM, &sa, nullptr);
    sigaction(SIGINT, &sa, nullptr);
    sigs = new QSocketNotifier(g_sigPipe[0], QSocketNotifier::Read, &app);
    QObject::connect(sigs, &QSocketNotifier::activated, [](int) { QCoreApplication::quit(); });
  }
  const char* k = getenv("SFE_KBD");
  const bool useKbd = !(k && (!strcmp(k, "0") || !strcmp(k, "false")));
  const char* p = getenv("SFE_KBD_PREDICT");
  const bool predict = p && (!strcmp(p, "1") || !strcmp(p, "true"));

  kbd::Sink s;
  s.commit = [](const std::string& t, int rs, int rl) {
    put(QJsonObject{{"ev", "commit"}, {"text", qs(t)}, {"rs", rs}, {"rl", rl}});
  };
  s.preedit = [](const std::string& t, int rs, int rl) {
    put(QJsonObject{{"ev", "preedit"}, {"text", qs(t)}, {"rs", rs}, {"rl", rl}});
  };
  s.key = [](int k, bool press, const std::string& t) {
    put(QJsonObject{{"ev", "key"}, {"qt", k}, {"press", press ? 1 : 0},
                    {"text", qs(t)}});
  };
  s.closed = [] { put(QJsonObject{{"ev", "closed"}}); };
  if (useKbd)
    kbd::start(std::move(s), predict);
  xfer::start(put);
  sfos::start(put);

  QByteArray buf;
  bool skipping = false;
  constexpr int kLineMax = 2 * 1024 * 1024;
  QSocketNotifier in(STDIN_FILENO, QSocketNotifier::Read);
  QObject::connect(&in, &QSocketNotifier::activated, [&](int) {
    char tmp[8192];
    const ssize_t n = read(STDIN_FILENO, tmp, sizeof tmp);
    if (n <= 0) {
      in.setEnabled(false);
      QCoreApplication::quit();
      return;
    }
    buf.append(tmp, int(n));
    int i;
    while ((i = buf.indexOf('\n')) >= 0) {
      if (skipping)
        skipping = false;   // the end of a line too long: dropped
      else
        handle(buf.left(i));
      buf.remove(0, i + 1);
    }
    // A line past kLineMax (the main process sends far less) is dropped
    // rather than held: memory stays bounded whatever arrives.
    if (buf.size() > kLineMax) {
      if (!skipping)
        fprintf(stderr, "[sfoshelper] an input line over %d bytes: dropped\n", kLineMax);
      skipping = true;
      buf.clear();
    }
  });
  const int rc = app.exec();
  sfos::stop();
  if (useKbd)
    kbd::stop();
  return rc;
}
