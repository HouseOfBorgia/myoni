# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# The Sailfish Electron runtime's native parts, built inside the Sailfish SDK
# aarch64 target by tools/build.sh. Electron itself is the prebuilt
# linux-arm64 release; this builds what goes next to it, for any app on it
# (Myoni is the first):
#   - stand-ins for the libraries Electron needs that Sailfish lacks
#     (stubs.c from stubs/gen-stubs.py, one copy per soname), plus
#     libgdk_pixbuf-2.0.so.0 (stubs/pixbuf-stubs.c), which Electron loads at start;
#   - the EGL adapter between ANGLE and libhybris (eglshim/), with the 90 Hz
#     frame clock;
#   - sfoshelper, the Sailfish side (keyboard bridge, Transfers) (sfoshelper/);
#   - libcrashtrace.so, preloaded to print a stack on a crash (preload/);
#   - libgtkhide.so, preloaded so Chromium never loads GTK (preload/);
#   - libsfecover.so, preloaded: the app's cover in the app switcher, with
#     cover buttons (preload/cover.c; needs libswapahead.so's window);
#   - libswapahead.so, preloaded (arm nsa leaves it out): swaps stop waiting
#     for the GPU, a helper thread hands the frame to lipstick (preload/).
#   - libtouchtime.so, preloaded by Myoni's myoni.sh (test runs; arm nt leaves it
#     out): touch timing [touch] lines; arm tt gives Chromium lipstick's
#     touch times instead of their arrival (preload/touchtime.c).
#   - <SFE_APP_ID>, an app's /usr/bin launcher (launcher/launcher.c;
#     sailjail starts only ELF binaries), when SFE_APP_ID and
#     SFE_START_SCRIPT are given;
#   - libsfecam.so, preloaded: the phone's cameras as V4L2 devices for
#     Chromium's capture process (camera/camera.c), with
#     libsfecam-gecko.so (camera/gecko.cpp: gecko-camera, loaded there
#     only) and sfe-camtest (camera/camtest.c: the cameras without the
#     browser).
# Copied from the Electron probe (baltic-engine commit bde08a9, baltic/eprobe
# and baltic/cefprobe).
cmake_minimum_required(VERSION 3.21)
project(sfe_native C CXX)

if(NOT STUBS_DIR)
  message(FATAL_ERROR "pass -DSTUBS_DIR=<gen-stubs output>")
endif()

find_package(Qt5 REQUIRED COMPONENTS Core DBus Positioning)

file(STRINGS "${STUBS_DIR}/stubs.list" STUB_SONAMES)
foreach(soname IN LISTS STUB_SONAMES)
  string(MAKE_C_IDENTIFIER "${soname}" tgt)
  add_library(stub_${tgt} SHARED "${STUBS_DIR}/stubs.c")
  set_target_properties(stub_${tgt} PROPERTIES
    OUTPUT_NAME "stub_${tgt}"
    NO_SONAME TRUE
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/stubs/${tgt}")
  target_link_options(stub_${tgt} PRIVATE "-Wl,-soname,${soname}")
endforeach()

add_library(pixbufstub SHARED stubs/pixbuf-stubs.c)
set_target_properties(pixbufstub PROPERTIES NO_SONAME TRUE)
target_link_options(pixbufstub PRIVATE "-Wl,-soname,libgdk_pixbuf-2.0.so.0")

add_library(eglshim SHARED eglshim/eglshim.c)
set_target_properties(eglshim PROPERTIES NO_SONAME TRUE C_VISIBILITY_PRESET default)
target_compile_options(eglshim PRIVATE -O2 -Wall)
target_link_options(eglshim PRIVATE "-Wl,-soname,libEGL.so.1" -Wl,-z,now)
target_link_libraries(eglshim PRIVATE dl m pthread)

add_library(crashtrace SHARED preload/crashtrace.c)
set_target_properties(crashtrace PROPERTIES NO_SONAME TRUE)
target_compile_options(crashtrace PRIVATE -O1 -Wall -fno-omit-frame-pointer)
target_link_libraries(crashtrace PRIVATE dl)

add_library(gtkhide SHARED preload/gtkhide.c)
set_target_properties(gtkhide PROPERTIES NO_SONAME TRUE)
target_compile_options(gtkhide PRIVATE -O2 -Wall)
target_link_libraries(gtkhide PRIVATE dl)

add_library(swapahead SHARED preload/swapahead.c)
set_target_properties(swapahead PROPERTIES NO_SONAME TRUE)
target_compile_options(swapahead PRIVATE -O2 -Wall)
target_link_libraries(swapahead PRIVATE dl pthread)

add_library(touchtime SHARED preload/touchtime.c)
set_target_properties(touchtime PROPERTIES NO_SONAME TRUE)
target_compile_options(touchtime PRIVATE -O2 -Wall)
target_link_libraries(touchtime PRIVATE dl pthread)

add_library(sfecover SHARED preload/cover.c)
set_target_properties(sfecover PROPERTIES NO_SONAME TRUE)
target_compile_options(sfecover PRIVATE -O2 -Wall)
target_link_libraries(sfecover PRIVATE dl pthread)

add_library(sfecam SHARED camera/camera.c)
set_target_properties(sfecam PROPERTIES NO_SONAME TRUE C_VISIBILITY_PRESET hidden)
target_compile_options(sfecam PRIVATE -O2 -Wall)
target_link_libraries(sfecam PRIVATE dl pthread)

add_library(sfecam-gecko SHARED camera/gecko.cpp)
set_target_properties(sfecam-gecko PROPERTIES NO_SONAME TRUE CXX_VISIBILITY_PRESET hidden)
target_compile_options(sfecam-gecko PRIVATE -std=c++17 -O2 -Wall)
target_link_libraries(sfecam-gecko PRIVATE dl pthread)

add_executable(sfe-camtest camera/camtest.c)
target_compile_options(sfe-camtest PRIVATE -O2 -Wall)
target_link_libraries(sfe-camtest PRIVATE sfecam-gecko pthread)
set_target_properties(sfe-camtest PROPERTIES BUILD_RPATH "$ORIGIN" INSTALL_RPATH "$ORIGIN")

add_executable(sfoshelper sfoshelper/main.cpp sfoshelper/kbd.cpp sfoshelper/xfer.cpp sfoshelper/sfos.cpp)
set_target_properties(sfoshelper PROPERTIES AUTOMOC ON)
target_compile_options(sfoshelper PRIVATE -std=c++17 -fPIC -O2 -Wall)
target_compile_definitions(sfoshelper PRIVATE QT_NO_KEYWORDS)
target_link_libraries(sfoshelper PRIVATE Qt5::DBus Qt5::Positioning Qt5::Core pthread)

# an app's /usr/bin/<app id>: -DSFE_APP_ID=harbour-myoni
# -DSFE_START_SCRIPT=/usr/share/harbour-myoni/myoni-app.sh (tools/build.sh)
if(SFE_APP_ID AND SFE_START_SCRIPT)
  add_executable(${SFE_APP_ID} launcher/launcher.c)
  target_compile_options(${SFE_APP_ID} PRIVATE -O2 -Wall)
  target_compile_definitions(${SFE_APP_ID} PRIVATE SFE_APP_ID="${SFE_APP_ID}" SFE_START_SCRIPT="${SFE_START_SCRIPT}")
endif()
