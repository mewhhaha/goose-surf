// Linked only into the disposable probe. The monotonic timestamps associate
// events with arrivals. Only the thread CPU clock is used to attribute cost.
#include <stdint.h>
#include <stdlib.h>
#include <time.h>
#include <string.h>
typedef int64_t I;
enum { N=26, FIELDS=6, LIMIT=4096, STACK=128 };
static I values[N][FIELDS], events[LIMIT], n, depth, errors, stride;
struct span { I id, start, child, slots, sampled; };
static struct span stack[STACK];
static I now(clockid_t which) {
    struct timespec t;
    if (clock_gettime(which,&t)) abort();
    return t.tv_sec*INT64_C(1000000000)+t.tv_nsec;
}
static I cpu(void) { return now(CLOCK_THREAD_CPUTIME_ID); }
static void event(I id) {
    if(n>=LIMIT-1) { ++errors; return; }
    events[n++]=id; events[n++]=now(CLOCK_MONOTONIC)/1000;
}
void res90_init(I seed) {
    memset(values,0,sizeof(values));
    n=depth=errors=0;
    stride=seed;
    values[0][0]=cpu();
}
void res90_capture(void) { event(3); }
void res90_edge(I id, I slots) {
    if(id>0) {
        if(id>=N || depth>=STACK) { ++errors; return; }
        I k=++values[id][0];
        // Stride is coprime with 48 targets. Rotate the offset for each
        // trial and category. Count every call and slot delta either way.
        I take=id<10 || id==25 || (k+7*id+stride*5)%31==0;
        struct span *p=&stack[depth++];
        *p=(struct span){id,0,0,slots,take};
        if(id==1) event(1);
        if(take) p->start=cpu();
        return;
    }
    id=-id;
    if(!depth || stack[depth-1].id!=id) { ++errors; return; }
    struct span p=stack[--depth];
    I dt=p.sampled ? cpu()-p.start : 0;
    if(id==1) event(-1);
    I *v=values[id];
    v[4]+=slots-p.slots;
    if(p.sampled) {
        ++v[1]; v[2]+=dt; v[3]+=dt-p.child;
        if(dt>v[5]) v[5]=dt;
    }
    if(depth) stack[depth-1].child+=p.sampled ? dt : p.child;
}
I res90_end(void) {
    values[0][0]=cpu()-values[0][0];
    values[0][1]=depth;
    values[0][2]=errors;
    // Pair cost calibration runs after the last measured frame and CPU sample.
    I start=cpu(),total=0;
    for(int i=0;i<10000;i++) { I t=cpu(); total+=cpu()-t; }
    values[0][3]=total;
    values[0][4]=cpu()-start;
    return n;
}
I res90_get(I i) {
    if(i<0 || i>=N*FIELDS+n) return -1;
    return i<N*FIELDS ? values[i/FIELDS][i%FIELDS] : events[i-N*FIELDS];
}
