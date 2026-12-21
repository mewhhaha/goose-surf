// Compiled only into the throwaway engine's existing detailed stats path.
// All outputs are lengths, byte counts or logical slot numbers. No addresses.
#include <malloc.h>
#include <stdio.h>
#include <stdarg.h>
static const struct {int off, dict;} owner_fields[]={OWNER_LAYOUT};
enum {OWNER_N=sizeof(owner_fields)/sizeof(*owner_fields)};
_Static_assert(sizeof(GArray)==24, "expected pinned native array layout");
typedef struct {int64_t len,cap,width,slot,count;} OwnerVector;
typedef struct {int64_t used,seq; OwnerVector v[OWNER_N];} OwnerSnap;
static OwnerSnap owner_now;
#include <time.h>
// The common gc_reclaim body is present even when gc_collect is inlined.
// Time successful calls only, plus the outer pause when separately identified.
static int64_t owner_times[128][4],owner_pack,owner_outer;
static int owner_n,owner_enabled,owner_before;
#include <time.h>
int64_t owner_clock(void) {
    struct timespec t;
    if (clock_gettime(CLOCK_MONOTONIC,&t)) g_panic("clock failed");
    return (int64_t)t.tv_sec*1000000000+t.tv_nsec;
}
static int64_t phase[1024][3];
static int phase_n;
void owner_stamp(int step) {
    if(!owner_enabled) return;
    if(phase_n==1024) g_panic("unexpected phase count");
    struct timespec cpu;
    int64_t wall=owner_clock();
    if(clock_gettime(CLOCK_THREAD_CPUTIME_ID,&cpu)) g_panic("cpu time");
    phase[phase_n][0]=step;
    phase[phase_n][1]=wall/1000;
    phase[phase_n++][2]=(int64_t)cpu.tv_sec*1000000+cpu.tv_nsec/1000;
}
int64_t owner_start(void) { owner_pack=0; return owner_clock(); }
void owner_packed(int64_t start) { owner_pack=owner_clock()-start; }
void owner_finish(int64_t start) {
    if (!owner_enabled) return;
    int64_t elapsed=owner_clock()-start;
    if (owner_n >= 128) g_panic("too many collections per sample");
    owner_times[owner_n][0]=elapsed;
    owner_times[owner_n][1]=owner_pack;
    owner_times[owner_n][3]=0;owner_times[owner_n++][2]=0;
}
void owner_outer_begin(void) { owner_before=owner_n;owner_outer=owner_clock(); }
void owner_outer_end(void) {
    if (owner_enabled && owner_n==owner_before+1) {
        owner_times[owner_before][2]=owner_clock()-owner_outer;
        owner_times[owner_before][3]=owner_outer/1000;
    }
}
static void owner_read(OwnerSnap *s,int64_t base,GRef root) {
    // Existing read-only heap_used, identical to the forced-GC report.
    s->used=OWNER_USED(base,root);
    memcpy(&s->seq,g_ptr(root)+256,8);
    for(int i=0;i<OWNER_N;i++) {
        const unsigned char *p=g_ptr(root)+owner_fields[i].off;
        int64_t count=-1;
        if(owner_fields[i].dict) {memcpy(&count,p,8);p+=8;}
        GArray a;memcpy(&a,p,sizeof a);
        GRegion *r=a.region;
        int64_t slot=-1;
        if(r) {
            uintptr_t offset=(uintptr_t)r-(uintptr_t)g_regions;
            if(offset%sizeof(*r) || offset/sizeof(*r)>=(uint64_t)g_region_count)
                g_panic("unexpected owner slot");
            slot=(int64_t)(offset/sizeof(*r));
        }
        s->v[i]=(OwnerVector){a.len,r?r->capacity:0,r?r->width:0,slot,count};
    }
}
static char owner_buf[256*1024];
static size_t owner_pos;
static void owner_put(const char *fmt,...) {
    va_list args;va_start(args,fmt);
    int n=vsnprintf(owner_buf+owner_pos,sizeof owner_buf-owner_pos,fmt,args);
    va_end(args);
    if(n<0 || (size_t)n>=sizeof owner_buf-owner_pos)g_panic("owner report too long");
    owner_pos+=(size_t)n;
}
static void owner_write_snap(const OwnerSnap *s) {
    owner_put("{\"used\":%ld,\"seq\":%ld,\"v\":[",s->used,s->seq);
    for(int i=0;i<OWNER_N;i++) {
        const OwnerVector *a=&s->v[i];
        owner_put("%s[%ld,%ld,%ld,%ld,%ld]",i?",":"",a->len,a->cap,a->width,a->slot,a->count);
    }
    owner_put("]}");
}
static void owner_emit(int64_t base,GRef root) {
    owner_read(&owner_now,base,root);
    struct mallinfo2 info=mallinfo2();
    owner_pos=0;
    owner_put(",\"owner\":{\"legacy\":%lu,\"arena\":%zu,\"mallocUsed\":%zu,\"mallocFree\":%zu,\"mmapBytes\":%zu,\"now\":",
              g_legacy_bytes,info.arena,info.uordblks,info.fordblks,info.hblkhd);
    owner_write_snap(&owner_now);
    owner_put(",\"gcNs\":[");
    for(int i=0;i<owner_n;i++)
        owner_put("%s[%ld,%ld,%ld,%ld]",i?",":"",owner_times[i][0],owner_times[i][1],owner_times[i][2],owner_times[i][3]);
    owner_put("]");
    owner_put(",\"phases\":[");
    for(int i=0;i<phase_n;i++) owner_put("%s[%ld,%ld,%ld]",i?",":"",phase[i][0],phase[i][1],phase[i][2]);
    owner_put("]");
    phase_n=0;owner_n=0;owner_enabled=1;
    // Serialize by mapping order, for a rank-only join to the guarded
    // 64 GiB stacks observed by the benchmark. Include the fixed stack.
    if(g_region_count!=799)g_panic("different native region plan");
    int order[800],n=0;
    for(int i=0;i<=799;i++) {
        GRegion *r=i==799?&g_fixed_region:&g_regions[i];
        if(!r->base)continue;
        int pos=n++;
        while(pos>0 && (uintptr_t)g_regions[order[pos-1]].base>(uintptr_t)r->base) {
            order[pos]=order[pos-1];pos--;
        }
        order[pos]=i;
    }
    owner_put(",\"regions\":[");
    for(int j=0;j<n;j++) {
        int i=order[j];
        GRegion *r=i==799?&g_fixed_region:&g_regions[i];
        owner_put("%s[%d,%ld,%lu,%zu]",j?",":"",i,r->stack.top?(long)(r->stack.top-r->base):0L,r->high_water,r->usable);
    }
    owner_put("]}");
    g_append_slice_nn(root+5636,3,1,(GSlice){g_ref(owner_buf),(int64_t)owner_pos});
}
