// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* gtkhide.c -- LD_PRELOAD for the Electron probe: hide GTK from Chromium.
 *
 * Electron 45 links GTK 3 directly (menus, dialogs, tray), so the bundle
 * carries a stand-in libgtk-3.so.0, loaded at start. Electron asks Chromium
 * for the GTK theme of every window (LinuxUiGetterImpl returns
 * SystemTheme::kGtk). On Wayland, Chromium's GTK loader (ui/gtk/gtk_compat.cc)
 * then sees libgtk-3 already loaded, goes on to open libgdk-3.so.0, which
 * Sailfish lacks, and CHECK-fails: the first phone runs died there, in
 * BrowserWindow creation. When dlopen() of the GTK libraries fails instead,
 * GtkUi::Initialize returns false and Chromium uses its built-in theme.
 * Every other dlopen() goes to the real one; the probe sets LD_LIBRARY_PATH
 * to its own folder, so bare library names still resolve there. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <string.h>

static int hidden(const char* file) {
  static const char* const kNames[] = {"libgtk-3.so", "libgtk-4.so", "libgdk-3.so"};
  const char* base;
  if (!file)
    return 0;
  base = strrchr(file, '/');
  base = base ? base + 1 : file;
  for (size_t i = 0; i < sizeof kNames / sizeof kNames[0]; i++)
    if (!strncmp(base, kNames[i], strlen(kNames[i])))
      return 1;
  return 0;
}

void* dlopen(const char* file, int mode) {
  static void* (*real)(const char*, int);
  if (!real)
    real = (void* (*)(const char*, int))dlsym(RTLD_NEXT, "dlopen");
  if (hidden(file))
    return NULL;
  return real(file, mode);
}
