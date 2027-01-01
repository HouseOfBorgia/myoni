// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* ratefind.h -- how often the screen really composites. Nothing says so here
 * (no wp_presentation), so the frame clock starts at the rate it is given
 * (the Jolla Phone's 90 Hz) and listens: the moments lipstick asks for the
 * next frame fall on the screen's own beat. Each rate below has a grid that
 * follows them; on the right one they land within about a millisecond (1.1
 * ms on the Jolla Phone), on a wrong one anywhere, a quarter of the interval
 * off on average (issue #3: a 60 Hz Xperia 1 IV on the 90 Hz clock).
 *
 * The rate changes only when the one in use plainly doesn't fit and another
 * does, twice in a row. A 30 fps video on a 90 Hz screen fits 60 as well: it
 * fits 90 too, so nothing changes. Of several that fit, the slowest: 60 Hz
 * moments all fall on a 120 Hz grid, not the other way round. */
#ifndef EGLSHIM_RATEFIND_H
#define EGLSHIM_RATEFIND_H
#include <math.h>

static const double RATES[] = {60, 90, 120};
#define NRATES 3
#define RATE_WINDOW 120   /* moments judged at a time, 1.3 s of motion */
#define RATE_GAIN 0.1     /* as the frame clock's own lock */
#define RATE_PAUSE 100.0  /* ms; a grid doesn't carry over a longer one */

struct RateFind {
  double tb[NRATES + 1], sum[NRATES + 1];   /* the last: the rate in use */
  double last;
  int n, cand, agreed;
};

/* One moment (ms). The new interval in ms, or 0: as it is (iv, in use). */
static double rate_moment(struct RateFind* r, double iv, double t) {
  int fresh = !r->last || t - r->last > RATE_PAUSE || t < r->last;
  r->last = t;
  for (int i = 0; i <= NRATES; i++) {
    double v = i < NRATES ? 1000 / RATES[i] : iv;
    if (fresh) {
      r->tb[i] = t;
      continue;
    }
    double k = floor((t - r->tb[i]) / v + 0.5);
    double e = t - (r->tb[i] + k * v);
    r->tb[i] += k * v + RATE_GAIN * e;
    r->sum[i] += fabs(e) / (v / 4);   /* 1: as good as chance */
  }
  if (fresh || ++r->n < RATE_WINDOW)
    return 0;
  int best = -1;
  if (r->sum[NRATES] / r->n > 0.85)
    for (int i = 0; i < NRATES && best < 0; i++)
      if (fabs(1000 / RATES[i] - iv) > 0.5 && r->sum[i] / r->n < 0.6)
        best = i;
  r->agreed = best >= 0 && (best == r->cand || !r->agreed) ? r->agreed + 1 : best >= 0;
  r->cand = best;
  r->n = 0;
  for (int i = 0; i <= NRATES; i++)
    r->sum[i] = 0;
  if (r->agreed < 2)
    return 0;
  r->agreed = 0;
  r->tb[NRATES] = r->tb[best];
  return 1000 / RATES[best];
}
#endif
