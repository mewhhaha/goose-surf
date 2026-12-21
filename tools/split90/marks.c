// Linked only in disposable measurement builds. No I/O, allocation or payload
// copies in the loop. The page and host each own a fixed array of tuples.
#include <stdint.h>
#include <stdio.h>
#include <time.h>
#include <stdlib.h>
typedef int64_t Int90;
enum { Capacity90 = 8192, Width90 = 4 };
static Int90 marks90[Capacity90 * Width90], count90;
static Int90 mono90(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC, &t)) abort();
    return t.tv_sec * INT64_C(1000000) + t.tv_nsec / 1000;
}
void edge90(Int90 stage, Int90 a, Int90 b) {
    if (count90 >= Capacity90) abort();
    Int90 *p = &marks90[Width90 * count90++];
    p[0] = stage; p[1] = mono90(); p[2] = a; p[3] = b;
}
Int90 size90(void) { return count90 * Width90; }
Int90 read90(Int90 i) { return i >= 0 && i < size90() ? marks90[i] : -1; }
// Bound timestamp cost after capture with a second identical batch. Include
// the same check for both code layouts. Never touch page or host state.
Int90 overhead90(void) {
    Int90 n = count90;
    count90 = 0;
    Int90 start = mono90();
    for (Int90 i = 0; i < n; ++i) edge90(0, i, n);
    return mono90() - start;
}
#ifdef HOST90
static void drain90(void) {
    fprintf(stderr, "HOST90 [");
    for (Int90 i = 0; i < size90(); ++i)
        fprintf(stderr,"%s%lld", i ? "," : "", (long long)read90(i));
    fprintf(stderr,"]\nCOST90 %lld\n",(long long)overhead90());
    fflush(stderr);
}
#endif
