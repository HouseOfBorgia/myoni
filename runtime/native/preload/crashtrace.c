// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The Myoni authors
/* crashtrace.c -- LD_PRELOAD crash reporter for the Electron probe.
 *
 * Release Chromium dies on a failed CHECK with a bare SIGTRAP ("brk #0") and
 * prints nothing. This prints the crashing process, thread name and frames
 * as "[crash] #NN lib+0xoffset" to stderr, then lets the signal end the
 * process as before (same exit status), without a core dump (see the
 * handler's end). Frames come from the signal context:
 * pc, the link register, then the frame-pointer chain (Chromium keeps frame
 * pointers on arm64), so no unwind tables are needed. Memory is checked
 * through a pipe before each read, so a broken chain ends the walk instead of
 * faulting. Chromium resets every crash signal to its default at start-up
 * (content's SetupSignalHandlers); the sigaction() wrapper below ignores
 * those resets for our signals, while real handlers set later still win.
 * Offsets are ELF addresses: symbolise them with Electron's
 * breakpad symbols (electron-<v>-linux-arm64-symbols.zip, FUNC lines);
 * return addresses point one instruction past the call. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <ucontext.h>
#include <unistd.h>

static int g_pipe[2] = {-1, -1};
static int g_installed;
static const int kSigs[] = {SIGTRAP, SIGSEGV, SIGBUS, SIGILL, SIGABRT, SIGFPE};

typedef int (*sigaction_fn)(int, const struct sigaction*, struct sigaction*);

static sigaction_fn real_sigaction(void) {
  static sigaction_fn fn;
  if (!fn)
    fn = (sigaction_fn)dlsym(RTLD_NEXT, "sigaction");
  return fn;
}

static int ours(int sig) {
  for (size_t i = 0; i < sizeof kSigs / sizeof kSigs[0]; i++)
    if (kSigs[i] == sig)
      return 1;
  return 0;
}

int sigaction(int sig, const struct sigaction* act, struct sigaction* old) {
  if (g_installed && act && ours(sig) && !(act->sa_flags & SA_SIGINFO) &&
      act->sa_handler == SIG_DFL)
    return real_sigaction()(sig, NULL, old);  /* keep ours; report it as old */
  return real_sigaction()(sig, act, old);
}

static void say(const char* s, int n) {
  if (n > 0)
    (void)!write(2, s, (size_t)n);
}

/* Can |n| bytes at |p| be read? write() reports EFAULT instead of faulting. */
static int readable(uintptr_t p, size_t n) {
  char drain[64];
  if (g_pipe[1] < 0 || n > sizeof drain)
    return 0;
  if (write(g_pipe[1], (const void*)p, n) != (ssize_t)n)
    return 0;
  (void)!read(g_pipe[0], drain, n);
  return 1;
}

/* Return addresses may carry a pointer-authentication code (arm64
 * -mbranch-protection); xpaclri strips it, and is a no-op without PAC. */
static uintptr_t strip_pac(uintptr_t p) {
#if defined(__aarch64__)
  uintptr_t r;
  __asm__ volatile("mov x30, %1\n\thint #7\n\tmov %0, x30" : "=r"(r) : "r"(p) : "x30");
  return r;
#else
  return p;
#endif
}

static void frame(int i, uintptr_t pc, const char* note) {
  char line[400];
  Dl_info info;
  const char* lib = "?";
  const char* sym = "";
  int len = 1;
  uintptr_t off;
  pc = strip_pac(pc);
  off = pc;
  if (dladdr((void*)pc, &info) && info.dli_fname) {
    lib = strrchr(info.dli_fname, '/') ? strrchr(info.dli_fname, '/') + 1
                                       : info.dli_fname;
    /* The executable's name is argv[0], which Chromium overwrites with its
     * process title: keep the part before the first space. */
    len = (int)strcspn(lib, " ");
    off = pc - (uintptr_t)info.dli_fbase;
    if (info.dli_sname)
      sym = info.dli_sname;
  }
  say(line, snprintf(line, sizeof line, "[crash] #%02d %.*s+0x%lx %s%s\n", i,
                     len ? len : 1, lib, (unsigned long)off, sym, note));
}

static void handler(int sig, siginfo_t* si, void* ctx) {
  char line[300];
  char name[17] = "?";
  /* If writing the trace hangs (dladdr's lock held by the thread this
   * signal interrupted), SIGALRM's default action ends the process anyway. */
  struct sigaction al;
  memset(&al, 0, sizeof al);
  al.sa_handler = SIG_DFL;
  real_sigaction()(SIGALRM, &al, NULL);
  alarm(5);
  prctl(PR_GET_NAME, name, 0, 0, 0);
  say(line, snprintf(line, sizeof line,
                     "[crash] pid %d tid %ld thread \"%s\": signal %d (%s) addr=%p\n",
                     (int)getpid(), (long)syscall(SYS_gettid), name, sig,
                     strsignal(sig), si->si_addr));
#if defined(__aarch64__)
  const ucontext_t* uc = (const ucontext_t*)ctx;
  uintptr_t fp = uc->uc_mcontext.regs[29], prev = 0;
  frame(0, uc->uc_mcontext.pc, " (pc)");
  frame(1, uc->uc_mcontext.regs[30], " (lr)");
  for (int i = 2; i < 64 && fp && !(fp & 7) && fp > prev && readable(fp, 16); i++) {
    uintptr_t rec[2];
    memcpy(rec, (const void*)fp, sizeof rec);
    if (!rec[1])
      break;
    frame(i, rec[1], "");
    prev = fp;
    fp = rec[0];
  }
#else
  (void)ctx;
#endif
  /* Then the signal ends the process as before (the same status), but with
   * no core dump: the phone throws dumps away (core_pattern |/bin/false), so
   * writing one only delays the end of a process this size, its window and
   * cover still up. Not dumpable, the kernel skips the dump and ends the
   * threads as for any kill. */
  prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
  signal(sig, SIG_DFL);
  raise(sig);
}

__attribute__((constructor)) static void crashtrace_init(void) {
  static char altstack[64 * 1024];
  Dl_info warm;
  if (pipe2(g_pipe, O_CLOEXEC | O_NONBLOCK))
    g_pipe[0] = g_pipe[1] = -1;
  dladdr((void*)crashtrace_init, &warm);  /* resolve dladdr now, not in the handler */
  stack_t ss;
  memset(&ss, 0, sizeof ss);
  ss.ss_sp = altstack;
  ss.ss_size = sizeof altstack;
  sigaltstack(&ss, NULL);
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_sigaction = handler;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK | SA_RESETHAND;
  sigemptyset(&sa.sa_mask);
  for (size_t i = 0; i < sizeof kSigs / sizeof kSigs[0]; i++)
    real_sigaction()(kSigs[i], &sa, NULL);
  g_installed = 1;
}
