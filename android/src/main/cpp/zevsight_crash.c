// Native (NDK) crashes on Android: a handler for the fatal signals writes a
// small text report into the app's files, then hands the signal on to the
// handler that was there before (the system's, so the app still dies with
// its tombstone, or another crash reporter's). The next launch turns the
// report into JSON (CrashStore.kt) and the JS side sends it.
//
// Everything that runs inside the handler is async-signal-safe except
// _Unwind_Backtrace and dladdr, which every NDK crash reporter relies on;
// a second fault while writing goes straight to the previous handler.

#include <dlfcn.h>
#include <fcntl.h>
#include <jni.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>
#include <unwind.h>

#define MAX_FRAMES 64
#define SCOPE_MAX (64 * 1024)
#define DIR_MAX 400

static const int kSignals[] = {SIGSEGV, SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGTRAP};
#define NSIGNALS ((int)(sizeof(kSignals) / sizeof(kSignals[0])))

static struct sigaction g_old[NSIGNALS];
static char g_dir[DIR_MAX];
static int g_installed = 0;
static atomic_int g_handling = 0;

// The scope (release, user, breadcrumbs) from the JS side, double-buffered
// so the handler always reads a complete one.
static char g_scope[2][SCOPE_MAX];
static size_t g_scope_len[2];
static atomic_int g_scope_cur = 0;
static pthread_mutex_t g_scope_lock = PTHREAD_MUTEX_INITIALIZER;

// ---- async-signal-safe writing

static void put(int fd, const char *s) {
  size_t n = strlen(s);
  while (n > 0) {
    ssize_t w = write(fd, s, n);
    if (w <= 0) return;
    s += w;
    n -= (size_t)w;
  }
}

static void put_hex(int fd, uintptr_t v) {
  char b[2 + sizeof(uintptr_t) * 2 + 1];
  char *p = b + sizeof(b) - 1;
  *p = 0;
  do {
    *--p = "0123456789abcdef"[v & 15];
    v >>= 4;
  } while (v);
  *--p = 'x';
  *--p = '0';
  put(fd, p);
}

static void put_dec(int fd, long v) {
  char b[24];
  char *p = b + sizeof(b) - 1;
  int neg = v < 0;
  unsigned long u = neg ? (unsigned long)(-v) : (unsigned long)v;
  *p = 0;
  do {
    *--p = (char)('0' + u % 10);
    u /= 10;
  } while (u);
  if (neg) *--p = '-';
  put(fd, p);
}

// Tabs and newlines would break the line format.
static void put_field(int fd, const char *s) {
  char b[256];
  size_t i = 0;
  for (; s && *s && i < sizeof(b) - 1; s++) b[i++] = (*s == '\t' || *s == '\n') ? ' ' : *s;
  b[i] = 0;
  put(fd, b);
}

static const char *signal_name(int sig) {
  switch (sig) {
    case SIGSEGV: return "SIGSEGV";
    case SIGABRT: return "SIGABRT";
    case SIGBUS: return "SIGBUS";
    case SIGFPE: return "SIGFPE";
    case SIGILL: return "SIGILL";
    case SIGTRAP: return "SIGTRAP";
    default: return "SIGNAL";
  }
}

// ---- the stack

struct unwind_state {
  uintptr_t pcs[MAX_FRAMES];
  int n;
};

static _Unwind_Reason_Code on_frame(struct _Unwind_Context *ctx, void *arg) {
  struct unwind_state *s = (struct unwind_state *)arg;
  uintptr_t pc = _Unwind_GetIP(ctx);
  if (pc) {
    if (s->n >= MAX_FRAMES) return _URC_END_OF_STACK;
    s->pcs[s->n++] = pc;
  }
  return _URC_NO_REASON;
}

static void context_pc_lr(void *uc, uintptr_t *pc, uintptr_t *lr) {
  ucontext_t *u = (ucontext_t *)uc;
  *pc = 0;
  *lr = 0;
  if (!u) return;
#if defined(__aarch64__)
  *pc = (uintptr_t)u->uc_mcontext.pc;
  *lr = (uintptr_t)u->uc_mcontext.regs[30];
#elif defined(__arm__)
  *pc = (uintptr_t)u->uc_mcontext.arm_pc;
  *lr = (uintptr_t)u->uc_mcontext.arm_lr;
#elif defined(__x86_64__)
  *pc = (uintptr_t)u->uc_mcontext.gregs[REG_RIP];
#elif defined(__i386__)
  *pc = (uintptr_t)u->uc_mcontext.gregs[REG_EIP];
#endif
}

static void put_frame(int fd, uintptr_t pc) {
  Dl_info info;
  memset(&info, 0, sizeof(info));
  put(fd, "frame ");
  put_hex(fd, pc);
  put(fd, "\t");
  if (dladdr((void *)pc, &info)) {
    put_field(fd, info.dli_fname);
    put(fd, "\t");
    put_field(fd, info.dli_sname);
  } else {
    put(fd, "\t");
  }
  put(fd, "\n");
}

// ---- the report

static void write_report(int sig, siginfo_t *info, void *uc) {
  char path[DIR_MAX + 48];
  struct timespec ts;
  clock_gettime(CLOCK_REALTIME, &ts);

  // <dir>/sig-<seconds>.sig
  size_t n = strlen(g_dir);
  memcpy(path, g_dir, n);
  memcpy(path + n, "sig-", 4);
  n += 4;
  char num[24];
  char *p = num + sizeof(num) - 1;
  *p = 0;
  long secs = (long)ts.tv_sec;
  do { *--p = (char)('0' + secs % 10); secs /= 10; } while (secs);
  size_t len = strlen(p);
  memcpy(path + n, p, len);
  n += len;
  memcpy(path + n, ".sig", 5);

  int fd = open(path, O_CREAT | O_WRONLY | O_TRUNC | O_CLOEXEC, 0600);
  if (fd < 0) return;

  char thread[17] = {0};
  prctl(PR_GET_NAME, thread, 0, 0, 0);

  put(fd, "zevsight-signal 1\n");
  put(fd, "signal ");
  put_dec(fd, sig);
  put(fd, "\nname ");
  put(fd, signal_name(sig));
  put(fd, "\ncode ");
  put_dec(fd, info ? info->si_code : 0);
  put(fd, "\naddr ");
  put_hex(fd, info ? (uintptr_t)info->si_addr : 0);
  put(fd, "\ntime ");
  put_dec(fd, (long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
  put(fd, "\nthread ");
  put_field(fd, thread);
  put(fd, "\n");

  uintptr_t pc, lr;
  context_pc_lr(uc, &pc, &lr);
  struct unwind_state st;
  st.n = 0;
  _Unwind_Backtrace(on_frame, &st);
  // The unwinder starts inside this handler: the crash is where the
  // interrupted pc is. Without it, the pc and the return address are what
  // can be trusted.
  int from = -1;
  for (int i = 0; i < st.n && pc; i++) {
    if (st.pcs[i] == pc || st.pcs[i] == pc + 1) {
      from = i;
      break;
    }
  }
  if (from >= 0) {
    for (int i = from; i < st.n; i++) put_frame(fd, st.pcs[i]);
    // The unwinder could not get past the crashing function (no unwind info
    // for its caller): the return address is still where it was called from.
    if (st.n - from == 1 && lr && lr != pc) put_frame(fd, lr);
  } else {
    if (pc) put_frame(fd, pc);
    if (lr) put_frame(fd, lr);
  }

  int cur = atomic_load(&g_scope_cur);
  put(fd, "scope\n");
  if (g_scope_len[cur] > 0) {
    const char *s = g_scope[cur];
    size_t left = g_scope_len[cur];
    while (left > 0) {
      ssize_t w = write(fd, s, left);
      if (w <= 0) break;
      s += w;
      left -= (size_t)w;
    }
  }
  close(fd);
}

static void restore_old(void) {
  for (int i = 0; i < NSIGNALS; i++) sigaction(kSignals[i], &g_old[i], NULL);
}

static void handler(int sig, siginfo_t *info, void *uc) {
  int expected = 0;
  if (atomic_compare_exchange_strong(&g_handling, &expected, 1)) write_report(sig, info, uc);
  restore_old();
  // A fault runs again on return and reaches the previous handler; a signal
  // that was sent (abort, kill) has to be sent again.
  if (!info || info->si_code <= 0) syscall(SYS_tgkill, getpid(), gettid(), sig);
}

// ---- JNI (com.zevsight.reactnative.NativeCrashes)

JNIEXPORT void JNICALL Java_com_zevsight_reactnative_NativeCrashes_install(JNIEnv *env, jclass cls, jstring dir) {
  (void)cls;
  if (g_installed) return;
  const char *d = (*env)->GetStringUTFChars(env, dir, NULL);
  if (!d) return;
  size_t n = strlen(d);
  if (n == 0 || n >= DIR_MAX) {
    (*env)->ReleaseStringUTFChars(env, dir, d);
    return;
  }
  memcpy(g_dir, d, n + 1);
  (*env)->ReleaseStringUTFChars(env, dir, d);

  // A stack to run on when the crash is a stack overflow (this thread).
  stack_t ss;
  memset(&ss, 0, sizeof(ss));
  ss.ss_size = 64 * 1024;
  ss.ss_sp = malloc(ss.ss_size);
  if (ss.ss_sp) sigaltstack(&ss, NULL);

  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sigemptyset(&sa.sa_mask);
  sa.sa_sigaction = handler;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  for (int i = 0; i < NSIGNALS; i++) sigaction(kSignals[i], &sa, &g_old[i]);
  g_installed = 1;
}

JNIEXPORT void JNICALL Java_com_zevsight_reactnative_NativeCrashes_setScope(JNIEnv *env, jclass cls, jstring scope) {
  (void)cls;
  const char *s = (*env)->GetStringUTFChars(env, scope, NULL);
  if (!s) return;
  size_t n = strlen(s);
  if (n > SCOPE_MAX) n = 0;  // too big to keep whole: keep none
  pthread_mutex_lock(&g_scope_lock);
  int next = 1 - atomic_load(&g_scope_cur);
  memcpy(g_scope[next], s, n);
  g_scope_len[next] = n;
  atomic_store(&g_scope_cur, next);
  pthread_mutex_unlock(&g_scope_lock);
  (*env)->ReleaseStringUTFChars(env, scope, s);
}

static volatile int *volatile g_null = NULL;

// The test crash goes two native calls deep, so a test shows the stack is
// walked through native code, as in a real crash inside a library.
__attribute__((noinline, visibility("default"))) void zevsight_test_crash_inner(int v) {
  *g_null = v;  // SIGSEGV
}

__attribute__((noinline, visibility("default"))) void zevsight_test_crash(int v) {
  zevsight_test_crash_inner(v + 1);
  __asm__ volatile("" ::: "memory");  // keep this frame (no tail call)
}

JNIEXPORT void JNICALL Java_com_zevsight_reactnative_NativeCrashes_crash(JNIEnv *env, jclass cls) {
  (void)env;
  (void)cls;
  zevsight_test_crash(41);
  __asm__ volatile("" ::: "memory");
}
