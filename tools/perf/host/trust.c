/* LD_PRELOAD library that makes ks-serve also trust the throwaway certificate
   in HOSTPROF_CA. GnuTLS has no setting for that. The system's certificates are
   still loaded, so the first connection costs what it normally does. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <stdlib.h>

int gnutls_x509_trust_list_add_system_trust(void *list, unsigned flags, unsigned verify) {
    void *tls = dlopen("libgnutls.so.30", RTLD_LAZY | RTLD_NOLOAD);
    int (*system)(void *, unsigned, unsigned) = (int (*)(void *, unsigned, unsigned))dlsym(tls, "gnutls_x509_trust_list_add_system_trust");
    int (*add)(void *, const char *, const char *, int, unsigned, unsigned) =
        (int (*)(void *, const char *, const char *, int, unsigned, unsigned))dlsym(tls, "gnutls_x509_trust_list_add_trust_file");
    int found = system(list, flags, verify), more = add(list, getenv("HOSTPROF_CA"), NULL, 1 /* PEM */, flags, verify);
    return found < 0 ? more : more < 0 ? found : found + more;
}
