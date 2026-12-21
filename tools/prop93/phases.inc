// Timing-only host, distinct from both the stock runs and reference checks.
// Numeric capacity, page count and time only. No event contents.
#include <time.h>
#include <sys/resource.h>
static int64_t ns93(clockid_t id) {
    struct timespec s;
    if (clock_gettime(id,&s)) abort();
    return (int64_t)s.tv_sec * 1000000000 + s.tv_nsec;
}
static FILE *file93(void) {
    static FILE *out;
    if (!out) { out=fopen("out/phases.csv","w"); if (!out) abort(); }
    return out;
}
static int64_t start93, cpu93, faults93, code93;
static int64_t misses93(void) {
    struct rusage r;
    if (getrusage(RUSAGE_SELF, &r)) abort();
    return r.ru_minflt;
}
void phase93(int64_t op,int64_t a,int64_t b,int64_t n) {
    if (op) {
        if (code93) abort();
        code93=op;
        faults93=misses93();
        start93=ns93(CLOCK_MONOTONIC);
        cpu93=ns93(CLOCK_THREAD_CPUTIME_ID);
    } else {
        int64_t cpu=ns93(CLOCK_THREAD_CPUTIME_ID)-cpu93;
        int64_t dt=ns93(CLOCK_MONOTONIC)-start93;
        if (!code93) abort();
        FILE *out=file93();
        fprintf(out,"%ld,%ld,%ld,%ld,%ld,%ld,%ld,%ld\n",start93,code93,a,b,n,dt,cpu,misses93()-faults93);
        fflush(out);
        code93=0;
    }
}
static void wait93(int64_t start,int count,int queued,int64_t due,int kind) {
    int64_t end=ns93(CLOCK_MONOTONIC);
    if (!count && !queued && due<0) {
        FILE *out=file93();
        fprintf(out,"%ld,4,%d,%d,%d,%ld,0,0\n",start,count,queued,kind,end-start);
        fflush(out);
    }
}
