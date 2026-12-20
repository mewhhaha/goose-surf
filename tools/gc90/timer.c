// Linked only in the disposable engine. One CPU clock per boundary.
#include <stdint.h>
#include <time.h>
#include <stdlib.h>

int64_t gc90_now(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)) abort();
    return t.tv_sec * INT64_C(1000000000) + t.tv_nsec;
}

// Run after the measured CPU and frame intervals on the same thread.
int64_t gc90_calibration(void) {
    int64_t t = gc90_now();
    for (int i = 1; i < 10000; ++i) (void)gc90_now();
    return gc90_now() - t;
}
