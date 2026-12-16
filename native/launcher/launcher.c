// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
// launcher.c -- /usr/bin/harbour-myoni, the harbour-myoni package's
// launcher: runs /usr/share/harbour-myoni/myoni-app.sh with the same
// arguments (no argument or myoni-browser: Myoni; an address: that site as
// a web app; see there). A program rather than a script because sailjail
// starts only ELF binaries ("is not elf binary").
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

#define SCRIPT "/usr/share/harbour-myoni/myoni-app.sh"

int main(int argc, char **argv)
{
  char **args = calloc((size_t)argc + 2, sizeof *args);
  if (!args)
    return 127;
  args[0] = "sh";
  args[1] = SCRIPT;
  for (int i = 1; i < argc; i++)
    args[i + 1] = argv[i];
  execv("/bin/sh", args);
  perror("harbour-myoni: /bin/sh " SCRIPT);
  return 127;
}
