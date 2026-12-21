// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* Stand-in libgdk_pixbuf-2.0.so.0 for the Electron probe. Electron 45 aborts
 * at start-up unless it can load these functions ("Failed to initialize
 * libgdk_pixbuf-2.0.so.0", ElectronBrowserMainParts::ToolkitInitialized), but
 * only uses them for tray, menu and dialog icons, which the probe never shows.
 * Sailfish has no gdk-pixbuf. Every function returns 0 (NULL). */
#define STUB(name) \
  __attribute__((visibility("default"))) long name(void) { return 0; }
STUB(gdk_pixbuf_calculate_rowstride)
STUB(gdk_pixbuf_get_has_alpha)
STUB(gdk_pixbuf_get_height)
STUB(gdk_pixbuf_get_pixels)
STUB(gdk_pixbuf_get_rowstride)
STUB(gdk_pixbuf_get_width)
STUB(gdk_pixbuf_new)
STUB(gdk_pixbuf_new_from_bytes)
STUB(gdk_pixbuf_new_from_file_at_size)
STUB(gdk_pixbuf_scale_simple)
