# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# Real libatk-1.0.so.0 for the CEF probe, from at-spi2-core's atk/ directory
# (upstream builds it with meson, which the Sailfish SDK target lacks).
# Chromium's own-window (views) mode registers GObject types derived from
# ATK's; with the all-zero stand-in library those types come back as 0 and the
# browser dies at window creation. Only ATK is built: the D-Bus bridge
# (libatk-bridge-2.0) and libatspi stay stand-ins, which Chromium only calls
# when a screen reader asks for accessibility.
#   cmake -S baltic/cefprobe/atk -B <dir> -DATSPI_SRC=<at-spi2-core-X.Y.Z>
cmake_minimum_required(VERSION 3.21)
project(cefprobe_atk C)

if(NOT ATSPI_SRC)
  message(FATAL_ERROR "pass -DATSPI_SRC=<unpacked at-spi2-core source>")
endif()
file(STRINGS "${ATSPI_SRC}/meson.build" _ver REGEX "^ *version: '[0-9.]+'" LIMIT_COUNT 1)
string(REGEX MATCH "([0-9]+)\\.([0-9]+)\\.([0-9]+)" ATK_VERSION "${_ver}")
set(ATK_MAJOR_VERSION ${CMAKE_MATCH_1})
set(ATK_MINOR_VERSION ${CMAKE_MATCH_2})
set(ATK_MICRO_VERSION ${CMAKE_MATCH_3})
# As at-spi2-core's meson.build computes them.
set(ATK_INTERFACE_AGE 1)
math(EXPR ATK_BINARY_AGE "10000 * ${ATK_MAJOR_VERSION} + 100 * ${ATK_MINOR_VERSION} + 10 + ${ATK_MICRO_VERSION}")
math(EXPR _current "${ATK_BINARY_AGE} - ${ATK_INTERFACE_AGE}")
set(LT_CURRENT_MINUS_AGE 0)

find_package(PkgConfig REQUIRED)
pkg_check_modules(GOBJECT REQUIRED IMPORTED_TARGET gobject-2.0 glib-2.0)
find_program(GLIB_MKENUMS glib-mkenums REQUIRED)
find_program(GLIB_GENMARSHAL glib-genmarshal REQUIRED)

set(S "${ATSPI_SRC}/atk")
set(G "${CMAKE_BINARY_DIR}/gen")
file(MAKE_DIRECTORY "${G}/atk")

file(WRITE "${G}/config.h"
"#define ATK_VERSION \"${ATK_VERSION}\"
#define GETTEXT_PACKAGE \"at-spi2-core\"
#define LIBDIR \"/usr/lib64\"
#define _ATK_EXTERN __attribute__((visibility(\"default\"))) extern
")
configure_file("${S}/atkversion.h.in" "${G}/atk/atkversion.h" @ONLY)

set(ATK_HEADERS atkaction.h atkcomponent.h atkdocument.h atkeditabletext.h
  atkgobjectaccessible.h atkhyperlink.h atkhyperlinkimpl.h atkhypertext.h
  atkimage.h atkmisc.h atknoopobject.h atknoopobjectfactory.h atkobject.h
  atkobjectfactory.h atkplug.h atkrange.h atkregistry.h atkrelation.h
  atkrelationtype.h atkrelationset.h atkselection.h atksocket.h atkstate.h
  atkstateset.h atkstreamablecontent.h atktable.h atktablecell.h atktext.h
  atkutil.h atkvalue.h atkwindow.h atk-autocleanups.h)
set(ATK_SOURCES atkaction.c atkcomponent.c atkdocument.c atkeditabletext.c
  atkgobjectaccessible.c atkhyperlink.c atkhyperlinkimpl.c atkhypertext.c
  atkimage.c atknoopobject.c atknoopobjectfactory.c atkobject.c
  atkobjectfactory.c atkplug.c atkprivate.c atkrange.c atkregistry.c
  atkrelation.c atkrelationset.c atkselection.c atksocket.c atkstate.c
  atkstateset.c atkstreamablecontent.c atktable.c atktablecell.c atktext.c
  atkutil.c atkmisc.c atkvalue.c atkversion.c atkwindow.c)
list(TRANSFORM ATK_HEADERS PREPEND "${S}/" OUTPUT_VARIABLE _hdr_paths)
list(TRANSFORM ATK_SOURCES PREPEND "${S}/")

add_custom_command(OUTPUT "${G}/atk/atk-enum-types.h"
  COMMAND ${GLIB_MKENUMS} --template "${S}/atk-enum-types.h.template"
          --output "${G}/atk/atk-enum-types.h" ${_hdr_paths}
  DEPENDS "${S}/atk-enum-types.h.template" ${_hdr_paths})
add_custom_command(OUTPUT "${G}/atk/atk-enum-types.c"
  COMMAND ${GLIB_MKENUMS} --template "${S}/atk-enum-types.c.template"
          --output "${G}/atk/atk-enum-types.c" ${_hdr_paths}
  DEPENDS "${S}/atk-enum-types.c.template" ${_hdr_paths})
add_custom_command(OUTPUT "${G}/atk/atkmarshal.h"
  COMMAND ${GLIB_GENMARSHAL} --prefix=atk_marshal --header
          --output="${G}/atk/atkmarshal.h" "${S}/atkmarshal.list"
  DEPENDS "${S}/atkmarshal.list")
add_custom_command(OUTPUT "${G}/atk/atkmarshal.c"
  COMMAND ${GLIB_GENMARSHAL} --prefix=atk_marshal --body
          --include-header=atkmarshal.h
          --output="${G}/atk/atkmarshal.c" "${S}/atkmarshal.list"
  DEPENDS "${S}/atkmarshal.list")

add_library(atk SHARED ${ATK_SOURCES}
  "${G}/atk/atk-enum-types.c" "${G}/atk/atkmarshal.c"
  "${G}/atk/atk-enum-types.h" "${G}/atk/atkmarshal.h")
set_target_properties(atk PROPERTIES
  OUTPUT_NAME "atk-1.0" VERSION "0.${_current}.${ATK_INTERFACE_AGE}" SOVERSION 0
  C_VISIBILITY_PRESET hidden)
target_include_directories(atk PRIVATE "${G}" "${G}/atk" "${ATSPI_SRC}" "${S}")
target_compile_definitions(atk PRIVATE G_LOG_DOMAIN="Atk" G_LOG_USE_STRUCTURED=1
  GLIB_DISABLE_DEPRECATION_WARNINGS ATK_DISABLE_DEPRECATION_WARNINGS
  ATK_COMPILATION G_DISABLE_SINGLE_INCLUDES ATK_DISABLE_SINGLE_INCLUDES)
target_compile_options(atk PRIVATE -O2)
target_link_options(atk PRIVATE -Wl,-Bsymbolic -Wl,-z,relro -Wl,-z,now)
target_link_libraries(atk PRIVATE PkgConfig::GOBJECT)
