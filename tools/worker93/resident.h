// This file is used only in a disposable second native host. Read counters at
// the existing idle boundary, without adding references to any guest object.
#include <sys/mman.h>
#include <unistd.h>
#include <malloc.h>
#include <fcntl.h>
const unsigned char *worker93_root;
static const struct {int off,dict;} worker93_fields[]={WORKER_LAYOUT};
_Static_assert(sizeof(GArray)==24,"expected native array layout");
int64_t check93(void) {
    int fd=open("out/mark93",O_RDONLY);
    if(fd<0)return 0;
    char c=0;
    if(read(fd,&c,1)!=1)c=0;
    close(fd);
    return c>='1' && c<='4'? c-'0':0;
}
void report93(int64_t marker,int64_t used,int64_t n,int64_t workers,int64_t regs,
              int64_t versions,int64_t shared,int64_t entries,int64_t alive,
              int64_t text,int64_t ok) {
    if(marker==4)ok=malloc_trim(0);
    struct mallinfo2 m=mallinfo2();
    int64_t collections;
    memcpy(&collections,worker93_root+256,8);
    FILE *f=fopen("out/report93","w");
    if(!f||sysconf(_SC_PAGESIZE)!=4096)g_panic("worker measurement unavailable");
    fprintf(f,"{\"marker\":%ld,\"ok\":%ld,\"seq\":%ld,\"heapUsed\":%ld,\"objects\":%ld,\"workers\":%ld,"
              "\"regs\":%ld,\"versions\":%ld,\"shared\":%ld,\"mapSizes\":%ld,\"liveTimers\":%ld,\"text\":%ld,"
              "\"mallocUsed\":%zu,\"mallocFree\":%zu,\"mmapBytes\":%zu,\"legacyBytes\":%lu,\"fields\":{",
            marker,ok,collections,used,n,workers,regs,versions,shared,entries,alive,text,
            m.uordblks,m.fordblks,m.hblkhd,g_legacy_bytes);
    int comma=0;
    for(size_t i=0;i<sizeof worker93_fields/sizeof worker93_fields[0];i++) {
        const unsigned char *base=worker93_root+worker93_fields[i].off;
        int64_t count=-1;
        if(worker93_fields[i].dict){memcpy(&count,base,8);base+=8;}
        GArray a;memcpy(&a,base,sizeof a);
        if(!a.region)continue;
        uintptr_t diff=(uintptr_t)a.region-(uintptr_t)g_regions;
        if(diff%sizeof(GRegion)||diff/sizeof(GRegion)>=(uint64_t)g_region_count)
            g_panic("unexpected VM vector");
        fprintf(f,"%s\"%zu\":[%zu,%ld,%ld,%ld]",comma?",":"",i,diff/sizeof(GRegion),a.len,a.region->width,count);
        comma=1;
    }
    fprintf(f,"},\"regions\":{");
    comma=0;
    for(int i=-1;i<g_region_count;i++){
        GRegion *r=i<0?&g_fixed_region:&g_regions[i];
        if(!r->base)continue;
        size_t top=r->stack.top?(size_t)(r->stack.top-r->base):0;
        size_t hi=top>r->high_water?top:r->high_water;
        static unsigned char resident[16384];
        // gs_reserve_region adds a per-stack 64-byte color inside the first page.
        // Include that padding for mincore and for the runtime's trim cutoff.
        size_t pad=(uintptr_t)r->base%4096;
        size_t pages=(hi+pad+4095)/4096,total=0,above=0;
        if(pages>sizeof resident)g_panic("unexpectedly large measured region");
        if(pages&&mincore((void*)((uintptr_t)r->base-pad),pages*4096,resident))
            g_panic("region counter unavailable");
        for(size_t k=0;k<pages;k++)if(resident[k]&1){total++;if(k*4096>=top+pad)above++;}
        if(!total&&!top)continue;
        fprintf(f,"%s\"%d\":[%zu,%zu,%zu,%zu]",comma?",":"",i,top,hi,total*4,above*4);
        comma=1;
    }
    fputs("}}\n",f);
    if(fclose(f)||unlink("out/mark93"))g_panic("counter write failed");
    worker93_root=NULL;
}
