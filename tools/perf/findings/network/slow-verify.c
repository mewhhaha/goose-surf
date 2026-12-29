/* LD_PRELOAD for https-hang.mjs, next to tools/perf/host/trust.c. Makes the
   certificate check take HANG_VERIFY_MS longer, as a slow machine would, and
   says on standard error in which thread it ran. Nothing else changes. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int gnutls_certificate_verify_peers3(void *session, const char *host, unsigned *status) {
    int (*real)(void *, const char *, unsigned *) = (int (*)(void *, const char *, unsigned *))dlsym(dlopen("libgnutls.so.30", RTLD_LAZY | RTLD_NOLOAD), "gnutls_certificate_verify_peers3");
    fprintf(stderr, "certificate checked in %s thread\n", gettid() == getpid() ? "the main" : "a helper");
    usleep((useconds_t)atoi(getenv("HANG_VERIFY_MS")) * 1000);
    return real(session, host, status);
}
