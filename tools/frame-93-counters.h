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
static OwnerSnap owner_pre,owner_post,owner_now;
static int owner_armed,owner_pair;

static void owner_read(OwnerSnap *s,int64_t base,GRef root) {
    // Existing read-only heap_used, identical to the forced-GC report.
    s->used=g_fn_783fc7890571(base,root);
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
int owner_begin(int64_t base,GRef root) {
    if(!owner_armed)return 0;
    owner_armed=0;
    owner_read(&owner_pre,base,root);
    return 1;
}
void owner_end(int64_t base,GRef root,int ok) {
    if(!ok) {owner_armed=1;return;}
    owner_read(&owner_post,base,root);
    owner_pair=1;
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
    if(owner_pair) {
        owner_put(",\"pre\":");owner_write_snap(&owner_pre);
        owner_put(",\"post\":");owner_write_snap(&owner_post);
    }
    // Serialize by mapping order, for a rank-only join to the guarded
    // 64 GiB stacks observed by the benchmark. Include the fixed stack.
    if(g_region_count!=798)g_panic("different native region plan");
    int order[799],n=0;
    for(int i=0;i<=798;i++) {
        GRegion *r=i==798?&g_fixed_region:&g_regions[i];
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
        GRegion *r=i==798?&g_fixed_region:&g_regions[i];
        owner_put("%s[%d,%ld,%lu,%zu]",j?",":"",i,r->stack.top?(long)(r->stack.top-r->base):0L,r->high_water,r->usable);
    }
    owner_put("]}");
    g_append_slice_nn(root+5636,3,1,(GSlice){g_ref(owner_buf),(int64_t)owner_pos});
    owner_pair=0;
    owner_armed=1;
}
