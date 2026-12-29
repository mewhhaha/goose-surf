/* LD_PRELOAD recorder for ks-serve, its engine factory and the page engines.
   It wraps the calls where these processes talk or wait and writes one fixed
   size record for each to a file they all map. It changes no browser code.
   hostprof.mjs builds it, loads it and reads the records.

   KSTRACE_FILE=path of the preallocated ring (one header page, then records)
   KSTRACE_SAMPLE_US=n also samples the program counter every n us of CPU time
   KSTRACE_PLANT_TLS=n, KSTRACE_PLANT_HOST=n sleep n us in each TLS handshake, or
   after each read in ks-serve, to test that the delay shows in the right part
   Compile with -DCOPIES to also count memcpy/memmove calls of 1 KiB or more. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <link.h>
#include <netinet/in.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <sys/un.h>
#include <time.h>
#include <ucontext.h>
#include <unistd.h>

enum { DATA = 72, HEAD = 4096 };
/* Keep in step with OPS in hostprof.mjs. */
enum { T_POLL = 1, T_READ, T_WRITE, T_CONNECT, T_ACCEPT, T_CLOSE, T_FORK, T_EXEC, T_DLOPEN, T_START, T_FFLUSH, T_MODULE, T_SAMPLE, T_TLS };

typedef struct {
    uint64_t t0, t1;   /* CLOCK_MONOTONIC nanoseconds */
    uint64_t cpu;      /* CPU time of the thread when the call began */
    int64_t ret;
    uint64_t copied;   /* bytes in large copies so far */
    int32_t pid, fd, arg;
    uint16_t op, len;
    char data[DATA];
} Rec;
_Static_assert(sizeof(Rec) == 128, "record size");

typedef struct { uint64_t next, cap; } Ring;
static Ring *ring;
static Rec *recs;
static int self_pid;
static __thread int other_thread = -1;
static uint64_t copied;
static char file[256], preload[512], sample[64];
static long sample_us, plant_tls, plant_host;

#define REAL(ret, name, args) static ret (*real_##name) args; \
    static inline ret (*get_##name(void)) args { \
        if (!real_##name) real_##name = (ret (*) args)dlsym(RTLD_NEXT, #name); return real_##name; }
REAL(int, poll, (struct pollfd *, nfds_t, int))
REAL(ssize_t, read, (int, void *, size_t))
REAL(ssize_t, recv, (int, void *, size_t, int))
REAL(ssize_t, write, (int, const void *, size_t))
REAL(ssize_t, send, (int, const void *, size_t, int))
REAL(ssize_t, writev, (int, const struct iovec *, int))
REAL(int, connect, (int, const struct sockaddr *, socklen_t))
REAL(int, accept, (int, struct sockaddr *, socklen_t *))
REAL(int, accept4, (int, struct sockaddr *, socklen_t *, int))
REAL(int, close, (int))
REAL(pid_t, fork, (void))
REAL(int, execve, (const char *, char *const[], char *const[]))
REAL(void *, dlopen, (const char *, int))
REAL(size_t, fwrite, (const void *, size_t, size_t, FILE *))
REAL(int, fflush, (FILE *))

static uint64_t clock_ns(clockid_t c) {
    struct timespec t;
    clock_gettime(c, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}
#define NOW() clock_ns(CLOCK_MONOTONIC)
#define CPU() clock_ns(CLOCK_THREAD_CPUTIME_ID)

/* Helper threads do slow crypto. Records follow the main thread only. */
static int on(void) {
    if (!ring) return 0;
    if (other_thread < 0) other_thread = gettid() != getpid();
    return !other_thread;
}
static void put(int op, int fd, int arg, int64_t ret, uint64_t t0, uint64_t t1, uint64_t cpu, const void *data, size_t n) {
    uint64_t i = __atomic_fetch_add(&ring->next, 1, __ATOMIC_RELAXED);
    if (i >= ring->cap) return;
    Rec *r = recs + i;
    r->t0 = t0; r->t1 = t1; r->cpu = cpu; r->ret = ret; r->copied = copied;
    r->pid = self_pid; r->fd = fd; r->arg = arg;
    r->len = n > DATA ? DATA : (uint16_t)n;
    for (int k = 0; k < r->len; k++) r->data[k] = ((const char *)data)[k];
    __atomic_store_n(&r->op, (uint16_t)op, __ATOMIC_RELEASE);
}

/* Calls that wait publish their record first, with t1 = 0. A process killed
   while it waits then reads as waiting, not as busy. */
static Rec *begin(int op, int fd, int arg) {
    uint64_t i = __atomic_fetch_add(&ring->next, 1, __ATOMIC_RELAXED);
    if (i >= ring->cap) return NULL;
    Rec *r = recs + i;
    r->pid = self_pid; r->fd = fd; r->arg = arg; r->copied = copied;
    r->cpu = CPU();
    r->t0 = NOW();
    __atomic_store_n(&r->op, (uint16_t)op, __ATOMIC_RELEASE);
    return r;
}
static void end(Rec *r, int64_t ret, const char *data, size_t n) {
    if (!r) return;
    r->ret = ret;
    r->len = n > DATA ? DATA : (uint16_t)n;
    for (int k = 0; k < r->len; k++) r->data[k] = data[k];
    __atomic_store_n(&r->t1, NOW(), __ATOMIC_RELEASE);
}

/* A sample keeps the program counter and the word on top of the stack, which
   inside memcpy and other small libc functions is their caller. */
static void on_sample(int sig, siginfo_t *info, void *context) {
    (void)sig; (void)info;
#ifdef __x86_64__
    int e = errno;
    greg_t *g = ((ucontext_t *)context)->uc_mcontext.gregs;
    uint64_t pc = (uint64_t)g[REG_RIP], top = *(uint64_t *)g[REG_RSP], t = NOW();
    if (ring) put(T_SAMPLE, -1, 0, (int64_t)pc, t, t, top, NULL, 0);
    errno = e;
#endif
}
static int module(struct dl_phdr_info *info, size_t size, void *data) {
    (void)size; (void)data;
    uint64_t end = 0, t = NOW();
    for (int i = 0; i < info->dlpi_phnum; i++) {
        const ElfW(Phdr) *h = &info->dlpi_phdr[i];
        if (h->p_type == PT_LOAD && h->p_vaddr + h->p_memsz > end) end = h->p_vaddr + h->p_memsz;
    }
    const char *slash = strrchr(info->dlpi_name, '/'), *name = slash ? slash + 1 : info->dlpi_name;
    put(T_MODULE, -1, 0, (int64_t)info->dlpi_addr, t, t, info->dlpi_addr + end, name, strlen(name));
    return 0;
}
static void sample_start(void) { /* a fork does not inherit timers */
    timer_t id;
    struct sigevent ev = { .sigev_notify = SIGEV_SIGNAL, .sigev_signo = SIGPROF };
    struct itimerspec every = { { sample_us / 1000000, sample_us % 1000000 * 1000 }, { 0, sample_us * 1000 } };
    if (timer_create(CLOCK_THREAD_CPUTIME_ID, &ev, &id) == 0) timer_settime(id, 0, &every, NULL);
}

__attribute__((constructor)) static void trace_start(void) {
    const char *path = getenv("KSTRACE_FILE"), *lib = getenv("LD_PRELOAD");
    if (!path || !lib) return;
    snprintf(file, sizeof file, "KSTRACE_FILE=%s", path);
    snprintf(preload, sizeof preload, "LD_PRELOAD=%s", lib);
    int fd = open(path, O_RDWR | O_CLOEXEC);
    struct stat st;
    if (fd < 0 || fstat(fd, &st)) return;
    void *p = mmap(NULL, (size_t)st.st_size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    get_close()(fd);
    if (p == MAP_FAILED) return;
    self_pid = getpid();
    recs = (Rec *)((char *)p + HEAD);
    ring = p;
    /* The factory gets neither variable, so only ks-serve sleeps. */
    const char *plant = getenv("KSTRACE_PLANT_TLS");
    if (plant) plant_tls = atol(plant);
    if ((plant = getenv("KSTRACE_PLANT_HOST"))) plant_host = atol(plant);
    uint64_t t = NOW();
    put(T_START, -1, 0, getppid(), t, t, CPU(), program_invocation_short_name, strlen(program_invocation_short_name));
    const char *us = getenv("KSTRACE_SAMPLE_US");
    if (us && (sample_us = atol(us)) > 0) {
        snprintf(sample, sizeof sample, "KSTRACE_SAMPLE_US=%ld", sample_us);
        struct sigaction act = { .sa_sigaction = on_sample, .sa_flags = SA_SIGINFO | SA_RESTART | SA_ONSTACK };
        sigaction(SIGPROF, &act, NULL);
        dl_iterate_phdr(module, NULL);
        sample_start();
    }
}

static void nap(long us) {
    struct timespec t = { us / 1000000, us % 1000000 * 1000 };
    if (us) nanosleep(&t, NULL);
}

/* ------------------------------------------------------------------- TLS
   net.so reaches GnuTLS through libsoup and GIO. GIO runs handshakes in a
   thread of their own, so these records come from any thread: fd is the
   helper thread's id or 0, cpu is what the call used, arg says "resumed" for a finished
   handshake. "wait" is a poll inside a handshake. Nested calls count once, so
   checking the certificate is part of the handshake. */
static __thread int tls_depth;
static int tls_thread(void) { int id = gettid(); return id == self_pid ? 0 : id; }
static void *tls_real(const char *name) {
    /* First what trust.c put in front, then the library, which was loaded
       with RTLD_LOCAL and so is not on RTLD_NEXT's list. */
    void *f = dlsym(RTLD_NEXT, name);
    if (!f) f = dlsym(get_dlopen()("libgnutls.so.30", RTLD_LAZY | RTLD_NOLOAD), name);
    if (!f) _exit(70);
    return f;
}
static int tls_resumed(void *session, int64_t rc) {
    static int (*f)(void *);
    if (rc) return 0;
    if (!f) f = (int (*)(void *))tls_real("gnutls_session_is_resumed");
    return f(session) != 0;
}
#define TLS(ret, name, args, call, more, nap_us) \
    ret name args { \
        static ret (*real) args; \
        if (!real) real = (ret (*) args)tls_real(#name); \
        if (!ring || tls_depth) return real call; \
        uint64_t used = CPU(), t = NOW(); \
        tls_depth++; \
        nap(nap_us); \
        ret rc = real call; \
        int e = errno; \
        tls_depth--; \
        put(T_TLS, tls_thread(), more, rc, t, NOW(), CPU() - used, #name + 7, sizeof #name - 8); \
        errno = e; \
        return rc; \
    }
TLS(int, gnutls_handshake, (void *s), (s), tls_resumed(s, rc), plant_tls)
TLS(ssize_t, gnutls_record_send, (void *s, const void *b, size_t n), (s, b, n), 0, 0)
TLS(ssize_t, gnutls_record_recv, (void *s, void *b, size_t n), (s, b, n), 0, 0)
TLS(int, gnutls_bye, (void *s, int how), (s, how), 0, 0)
TLS(int, gnutls_x509_trust_list_add_system_trust, (void *l, unsigned a, unsigned b), (l, a, b), 0, 0)
TLS(int, gnutls_session_get_data2, (void *s, void *d), (s, d), 0, 0)
TLS(int, gnutls_init, (void **s, unsigned f), (s, f), 0, 0)

int poll(struct pollfd *fds, nfds_t n, int timeout) {
    if (tls_depth) {
        uint64_t t = NOW();
        int rc = get_poll()(fds, n, timeout), e = errno;
        put(T_TLS, tls_thread(), 0, rc, t, NOW(), 0, "wait", 4);
        errno = e;
        return rc;
    }
    if (!on()) return get_poll()(fds, n, timeout);
    Rec *r = begin(T_POLL, (int)n, timeout);
    int rc = get_poll()(fds, n, timeout), e = errno;
    end(r, rc, NULL, 0);
    errno = e;
    return rc;
}
/* A page engine's only wait is its read of descriptor 0. */
ssize_t read(int fd, void *buf, size_t n) {
    if (!on()) return get_read()(fd, buf, n);
    Rec *r = begin(T_READ, fd, 0);
    ssize_t rc = get_read()(fd, buf, n);
    int e = errno;
    if (rc > 0) nap(plant_host);
    end(r, rc, buf, rc > 0 ? (size_t)rc : 0);
    errno = e;
    return rc;
}
ssize_t recv(int fd, void *buf, size_t n, int flags) {
    if (!on()) return get_recv()(fd, buf, n, flags);
    uint64_t t = NOW();
    ssize_t rc = get_recv()(fd, buf, n, flags);
    int e = errno;
    if (rc > 0) nap(plant_host);
    put(T_READ, fd, flags, rc, t, NOW(), 0, buf, rc > 0 ? (size_t)rc : 0);
    errno = e;
    return rc;
}
#define WRITES(name, sig, call, buf, n) \
    ssize_t name sig { \
        if (!on()) return get_##name() call; \
        uint64_t t = NOW(); \
        ssize_t rc = get_##name() call; \
        int e = errno; \
        put(T_WRITE, fd, 0, rc, t, NOW(), 0, buf, n); \
        errno = e; \
        return rc; \
    }
WRITES(write, (int fd, const void *b, size_t n), (fd, b, n), b, n)
WRITES(send, (int fd, const void *b, size_t n, int flags), (fd, b, n, flags), b, n)
ssize_t writev(int fd, const struct iovec *v, int count) {
    if (!on()) return get_writev()(fd, v, count);
    char head[DATA];
    size_t have = 0;
    for (int i = 0; i < count && have < DATA; i++)
        for (size_t k = 0; k < v[i].iov_len && have < DATA; k++) head[have++] = ((const char *)v[i].iov_base)[k];
    uint64_t t = NOW();
    ssize_t rc = get_writev()(fd, v, count);
    int e = errno;
    put(T_WRITE, fd, count, rc, t, NOW(), 0, head, have);
    errno = e;
    return rc;
}
/* The engine writes its answers through stdout. */
static size_t stdout_bytes;
static char stdout_head[DATA];
size_t fwrite(const void *b, size_t size, size_t n, FILE *f) {
    if (f != stdout || !on()) return get_fwrite()(b, size, n, f);
    size_t len = size * n;
    for (size_t k = stdout_bytes; k < DATA && k - stdout_bytes < len; k++) stdout_head[k] = ((const char *)b)[k - stdout_bytes];
    uint64_t t = NOW();
    size_t rc = get_fwrite()(b, size, n, f);
    stdout_bytes += len;
    if (len >= 4096) put(T_FFLUSH, 1, 1, 0, t, NOW(), 0, NULL, 0); /* part of the write below */
    return rc;
}
int fflush(FILE *f) {
    if (f != stdout || !on() || !stdout_bytes) return get_fflush()(f);
    uint64_t t = NOW();
    int rc = get_fflush()(f);
    put(T_WRITE, 1, 0, (int64_t)stdout_bytes, t, NOW(), 0, stdout_head, stdout_bytes);
    stdout_bytes = 0;
    return rc;
}
int connect(int fd, const struct sockaddr *a, socklen_t n) {
    if (!on()) return get_connect()(fd, a, n);
    uint64_t t = NOW();
    int rc = get_connect()(fd, a, n), e = errno;
    int port = a->sa_family == AF_INET ? ntohs(((const struct sockaddr_in *)a)->sin_port)
             : a->sa_family == AF_INET6 ? ntohs(((const struct sockaddr_in6 *)a)->sin6_port) : 0;
    put(T_CONNECT, fd, port, rc, t, NOW(), 0, NULL, 0);
    errno = e;
    return rc;
}
int accept4(int fd, struct sockaddr *a, socklen_t *n, int flags) {
    if (!on()) return get_accept4()(fd, a, n, flags);
    uint64_t t = NOW();
    int rc = get_accept4()(fd, a, n, flags), e = errno;
    put(T_ACCEPT, fd, 0, rc, t, NOW(), 0, NULL, 0);
    errno = e;
    return rc;
}
int accept(int fd, struct sockaddr *a, socklen_t *n) {
    if (!on()) return get_accept()(fd, a, n);
    uint64_t t = NOW();
    int rc = get_accept()(fd, a, n), e = errno;
    put(T_ACCEPT, fd, 0, rc, t, NOW(), 0, NULL, 0);
    errno = e;
    return rc;
}
int close(int fd) {
    if (!on()) return get_close()(fd);
    uint64_t t = NOW();
    int rc = get_close()(fd), e = errno;
    put(T_CLOSE, fd, 0, rc, t, NOW(), 0, NULL, 0);
    errno = e;
    return rc;
}
pid_t fork(void) {
    if (!on()) return get_fork()();
    uint64_t t = NOW();
    pid_t rc = get_fork()();
    int e = errno;
    if (rc == 0) {
        int parent = self_pid;
        self_pid = getpid();
        t = NOW();
        put(T_START, -1, 1, parent, t, t, CPU(), "page", 4);
        if (sample_us) sample_start();
    } else put(T_FORK, -1, 0, rc, t, NOW(), 0, NULL, 0);
    errno = e;
    return rc;
}
/* ks-serve gives the factory a fresh environment, so add ours to it. */
int execve(const char *path, char *const argv[], char *const envp[]) {
    if (!ring) return get_execve()(path, argv, envp);
    char *env[64];
    int n = 0;
    for (; envp && envp[n] && n < 60; n++) env[n] = envp[n];
    env[n++] = file;
    env[n++] = preload;
    if (sample_us) env[n++] = sample;
    env[n] = NULL;
    uint64_t t = NOW();
    put(T_EXEC, -1, 0, 0, t, t, 0, path, strlen(path));
    return get_execve()(path, argv, env);
}
void *dlopen(const char *path, int flags) {
    if (!on()) return get_dlopen()(path, flags);
    uint64_t t = NOW();
    void *rc = get_dlopen()(path, flags);
    const char *name = path ? strrchr(path, '/') : NULL;
    name = name ? name + 1 : path ? path : "";
    put(T_DLOPEN, -1, 0, rc != NULL, t, NOW(), 0, name, strlen(name));
    if (sample_us) dl_iterate_phdr(module, NULL);
    return rc;
}

#ifdef COPIES
/* Counts what the programs copy by calling libc. Copies the compiler inlined
   and loops written in Goose (UTF-8 to UTF-16, for one) are not in here. */
static void *(*real_memcpy)(void *, const void *, size_t);
static void *(*real_memmove)(void *, const void *, size_t);
__attribute__((constructor(101))) static void copies_start(void) {
    real_memcpy = (void *(*)(void *, const void *, size_t))dlsym(RTLD_NEXT, "memcpy");
    real_memmove = (void *(*)(void *, const void *, size_t))dlsym(RTLD_NEXT, "memmove");
}
void *memcpy(void *restrict d, const void *restrict s, size_t n) {
    if (n >= 1024) copied += n;
    if (real_memcpy) return real_memcpy(d, s, n);
    void *to = d;
    __asm__ volatile("rep movsb" : "+D"(to), "+S"(s), "+c"(n) : : "memory");
    return d;
}
void *memmove(void *d, const void *s, size_t n) {
    if (n >= 1024) copied += n;
    if (real_memmove) return real_memmove(d, s, n);
    volatile char *a = d; const char *b = s;
    if (a < b) for (size_t i = 0; i < n; i++) a[i] = b[i];
    else while (n--) a[n] = b[n];
    return d;
}
#endif
