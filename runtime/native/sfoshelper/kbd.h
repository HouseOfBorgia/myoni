// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// kbd.h -- Sailfish keyboard for Chromium's own Wayland window (see kbd.cpp).
#pragma once

#include <functional>
#include <string>

namespace kbd {

// The focused text field, as the page script reports it.
struct Field {
  std::string kind;       // text search url email tel number password textarea editable
  std::string inputMode;  // the inputmode attribute, lower case
  bool hasText = false;   // text, cursor and anchor are valid
  std::string text;       // the field's value (UTF-8), only for short fields
  int cursor = -1;        // UTF-16 offsets, as in the page and in Qt
  int anchor = -1;
  int predict = -1;       // word prediction: 1 on, 0 off, -1 as at start
  int autocap = -1;       // capital at the start: 0 never (autocapitalize="off"),
                          // -1 as the field's kind says
  bool reset = false;     // the same field, but the word being typed is over
                          // (a tap moved the cursor): the keyboard drops it
};

// What the keyboard asks for. Called on the kbd thread; the receiver moves
// the work to its own thread.
struct Sink {
  // Commit |text|, replacing the word being typed (preedit) if any. A
  // replacement of |replaceLength| characters starting |replaceStart|
  // characters from the cursor comes with autocorrection.
  std::function<void(const std::string& text, int replaceStart,
                     int replaceLength)> commit;
  // Show |text| as the word being typed, replacing the previous one, and
  // with a replacement (as commit's) the text before it: the keyboard takes
  // a finished word back for editing so (a backspace into it), sending the
  // word with replaceStart -n, replaceLength n.
  std::function<void(const std::string& text, int replaceStart,
                     int replaceLength)> preedit;
  // A key sent as a key: Qt key code, press or release, and its text.
  std::function<void(int qtKey, bool press, const std::string& text)> key;
  // The keyboard was closed from its own side (swipe down).
  std::function<void()> closed;
};

// From the browser process main thread, before any other call. Creates a
// QCoreApplication if there is none.
void start(Sink sink, bool prediction);
// A text field has focus; |focusChanged| when it is a new field (or the same
// one tapped again after the keyboard was closed).
void focus(const Field& field, bool focusChanged);
// No text field has focus any more.
void blur();
// Before exit: hides the keyboard and resets it if a field had it, waits for
// the server to take that, then disconnects.
void stop();

}  // namespace kbd
