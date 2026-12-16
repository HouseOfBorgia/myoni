# SPDX-License-Identifier: GPL-3.0-or-later
# SPDX-FileCopyrightText: 2026 The Myoni authors
# Myoni's native parts, built inside the Sailfish SDK aarch64 target by
# tools/build.sh. Electron itself is the prebuilt linux-arm64 release; this
# builds what goes next to it:
#   - stand-ins for the libraries Electron needs that Sailfish lacks
#     (stubs.c from stubs/gen-stubs.py, one copy per soname), plus
#     libgdk_pixbuf-2.0.so.0 (stubs/pixbuf-stubs.c), which Electron loads at start;
#   - the EGL adapter between ANGLE and libhybris (eglshim/), with the 90 Hz
#     frame clock;
#   - sfoshelper, the Sailfish side (keyboard bridge, Transfers) (sfoshelper/);
#   - libcrashtrace.so, preloaded to print a stack on a crash (preload/);
#   - libgtkhide.so, preloaded so Chromium never loads GTK (preload/);
#   - libmyonicover.so, preloaded: Myoni's cover in the app switcher, with
#     cover buttons (preload/cover.c; needs libswapahead.so's window);
#   - libswapahead.so, preloaded (arm nsa leaves it out): swaps stop waiting
#     for the GPU, a helper thread hands the frame to lipstick (preload/).
#   - libtouchtime.so, preloaded by myoni.sh (test runs; arm nt leaves it
#     out): touch timing [touch] lines; arm tt gives Chromium lipstick's
#     touch times instead of their arrival (preload/touchtime.c).
#   - harbour-myoni, the package's /usr/bin launcher (launcher/launcher.c;
#     sailjail starts only ELF binaries);
#   - libmyonicam.so, preloaded: the phone's cameras as V4L2 devices for
#     Chromium's capture process (camera/camera.c), with
#     libmyonicam-gecko.so (camera/gecko.cpp: gecko-camera, loaded there
#     only) and myoni-camtest (camera/camtest.c: the cameras without the
#     browser).
# Copied from the Electron probe (baltic-engine commit bde08a9, baltic/eprobe
# and baltic/cefprobe).
cmake_minimum_required(VERSION 3.21)
project(myoni_native C CXX)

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
target_link_libraries(eglshim PRIVATE dl m)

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

add_library(myonicover SHARED preload/cover.c)
set_target_properties(myonicover PROPERTIES NO_SONAME TRUE)
target_compile_options(myonicover PRIVATE -O2 -Wall)
target_link_libraries(myonicover PRIVATE dl pthread)

add_library(myonicam SHARED camera/camera.c)
set_target_properties(myonicam PROPERTIES NO_SONAME TRUE C_VISIBILITY_PRESET hidden)
target_compile_options(myonicam PRIVATE -O2 -Wall)
target_link_libraries(myonicam PRIVATE dl pthread)

add_library(myonicam-gecko SHARED camera/gecko.cpp)
set_target_properties(myonicam-gecko PROPERTIES NO_SONAME TRUE CXX_VISIBILITY_PRESET hidden)
target_compile_options(myonicam-gecko PRIVATE -std=c++17 -O2 -Wall)
target_link_libraries(myonicam-gecko PRIVATE dl pthread)

add_executable(myoni-camtest camera/camtest.c)
target_compile_options(myoni-camtest PRIVATE -O2 -Wall)
target_link_libraries(myoni-camtest PRIVATE myonicam-gecko pthread)
set_target_properties(myoni-camtest PROPERTIES BUILD_RPATH "$ORIGIN" INSTALL_RPATH "$ORIGIN")

add_executable(sfoshelper sfoshelper/main.cpp sfoshelper/kbd.cpp sfoshelper/xfer.cpp sfoshelper/sfos.cpp)
target_compile_options(sfoshelper PRIVATE -std=c++17 -fPIC -O2 -Wall)
target_compile_definitions(sfoshelper PRIVATE QT_NO_KEYWORDS)
target_link_libraries(sfoshelper PRIVATE Qt5::DBus Qt5::Positioning Qt5::Core pthread)

add_executable(harbour-myoni launcher/launcher.c)
target_compile_options(harbour-myoni PRIVATE -O2 -Wall)
