// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* test-rate.c -- the screen's rate found from its beat (eglshim/ratefind.h):
 * beats of a pretend screen, each heard a little late, some missed. */
#include <stdio.h>
#include <stdlib.h>
#include "../eglshim/ratefind.h"

static int bad;
static double u(void) { return rand() / (RAND_MAX + 1.0); }

/* Myoni's clock at start_hz on a screen of hz; a new picture every `every`
 * beats, `miss` of them late by one; secs seconds, a pause every pause_s.
 * late: each heard up to so many ms after its beat, more near the beat. */
static double run(double hz, double start_hz, int every, double miss, double late, double secs, double pause_s, int* changes, double* when) {
  struct RateFind r = {0};
  double iv = 1000 / start_hz, beat = 1000 / hz, t0 = 5000, next = pause_s * 1000;
  long b = 0;
  *changes = 0;
  *when = 0;
  while (b * beat < secs * 1000) {
    b += every + (u() < miss);
    if (pause_s && b * beat > next) {
      b += (long)((200 + 900 * u()) / beat);
      next = b * beat + pause_s * 1000;
    }
    double v = rate_moment(&r, iv, t0 + b * beat + late * u() * u());
    if (v) {
      iv = v;
      ++*changes;
      *when = b * beat / 1000;
    }
  }
  return 1000 / iv;
}

static void want(const char* name, double hz, double start, int every, double miss, double late, double pause_s, double end, int n) {
  int right = 0;
  double slowest = 0, got = 0;
  for (int i = 0; i < 200; i++) {
    int c;
    double w, g = run(hz, start, every, miss, late, 60, pause_s, &c, &w);
    if (fabs(g - end) < 0.5 && c == n)
      right++;
    else
      got = g;
    if (w > slowest)
      slowest = w;
  }
  bad += right != 200;
  printf("%s %s: %d of 200 end at %.0f Hz", right == 200 ? "ok  " : "FAIL", name, right, end);
  if (n)
    printf(", the slowest after %.1f s", slowest);
  if (right != 200)
    printf(" (one at %.0f)", got);
  printf("\n");
}

int main(void) {
  srand(7);
  want("the Jolla Phone, scrolling", 90, 90, 1, 0.1, 5, 0, 90, 0);
  want("... with pauses", 90, 90, 1, 0.1, 5, 1.5, 90, 0);
  want("... every third beat missed", 90, 90, 1, 0.33, 5, 2, 90, 0);
  want("... a 30 fps video", 90, 90, 3, 0.02, 5, 0, 90, 0);
  want("... a 45 fps page", 90, 90, 2, 0.05, 5, 0, 90, 0);
  want("... heard later than it ever was", 90, 90, 1, 0.1, 8, 0, 90, 0);
  want("... a clock a little off (90.3)", 90.3, 90, 1, 0.1, 5, 0, 90, 0);
  want("a 60 Hz screen", 60, 90, 1, 0.1, 5, 0, 60, 1);
  want("... with pauses", 59.94, 90, 1, 0.1, 5, 1.5, 60, 1);
  want("... a 30 fps video: nothing to tell by", 60, 90, 2, 0, 5, 0, 90, 0);
  want("a 120 Hz screen", 120, 90, 1, 0.1, 4, 0, 120, 1);
  want("60 Hz moments on a 120 Hz clock: they fit, left alone", 60, 120, 1, 0.1, 5, 0, 120, 0);
  want("90 found from 60", 90, 60, 1, 0.1, 5, 0, 90, 1);
  return bad != 0;
}
