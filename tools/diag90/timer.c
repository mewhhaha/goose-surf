// Linked only into the profiling engine, never ks-serve. One interpreter
// thread per engine process. No output or allocations on the sample path.
#include <stdint.h>
#include <string.h>
#include <time.h>

enum { N = 24, MAX_DEPTH = 64 };
static struct { int64_t calls, ns, native_edges, js_edges, units; } totals[N];
static int active, error, depth, stack[MAX_DEPTH], sampling;
static int64_t last, calibration, start;
static int64_t now(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)) { error = 1; return 0; }
    return t.tv_sec * INT64_C(1000000000) + t.tv_nsec;
}

// A start and stop are each two half boundaries. Charge one pair to
// the interval, and another to the enclosing interval. Store raw values
// separately, including a back-to-back timer and JS marker calibration.
void diag_mark(int64_t code) {
    if (!active || error) return;
    int64_t t = now();
    int parent = stack[depth];
    if (parent) totals[parent].ns += t - last;
    last = t;
    if (code > 0) {
        if (code >= N || depth + 1 >= MAX_DEPTH) { error = 1; return; }
        stack[++depth] = code;
        if (code == 4) ++sampling;
        ++totals[code].calls;
        if (code <= 8) {
            ++totals[code].js_edges;
            ++totals[parent].js_edges;
        } else {
            ++totals[code].native_edges;
            ++totals[parent].native_edges;
        }
    } else {
        if (!depth || parent != -code) { error = 1; return; }
        if (parent == 4) --sampling;
        --depth;
    }
}
int64_t diag_sampling(void) { return sampling; }
void diag_units(int64_t code, int64_t n) {
    if (active && code > 0 && code < N) totals[code].units += n;
}

int64_t diag_value(int64_t i) {
    if (i == 0) return error || depth || sampling;
    if (i == 1) return calibration;
    if (i == 2) return active ? now() - start : 0;
    int k = (i - 3) / 5 + 1;
    if (k < 1 || k >= N) return -1;
    switch ((i - 3) % 5) {
        case 0: return totals[k].calls;
        case 1: return totals[k].ns;
        case 2: return totals[k].native_edges;
        case 3: return totals[k].js_edges;
        default: return totals[k].units;
    }
}

void diag_reset(void) {
    if (active) { active = 0; return; }
    active = 1;
    if (error || depth || sampling) { error = 1; return; }
    for (int i = 0; i < 10000; ++i) { diag_mark(23); diag_mark(-23); }
    calibration = totals[23].ns;
    memset(totals, 0, sizeof totals);
    start = now();
}
