// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// launcher.c -- an app's /usr/bin/<app id> (Myoni: /usr/bin/harbour-myoni):
// runs the app's start script (SFE_START_SCRIPT, given at build time:
// CMake's SFE_APP_ID and SFE_START_SCRIPT) with the same arguments; the
// start script sets the app's identity and runs the runtime's sfe-run.sh.
// A program rather than a script because sailjail starts only ELF binaries
// ("is not elf binary").
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#ifndef SFE_START_SCRIPT
#error "build with -DSFE_START_SCRIPT=\"/usr/share/<app id>/<script>\""
#endif

int main(int argc, char **argv)
{
  char **args = calloc((size_t)argc + 2, sizeof *args);
  if (!args)
    return 127;
  args[0] = "sh";
  args[1] = SFE_START_SCRIPT;
  for (int i = 1; i < argc; i++)
    args[i + 1] = argv[i];
  execv("/bin/sh", args);
  perror(SFE_APP_ID ": /bin/sh " SFE_START_SCRIPT);
  return 127;
}
