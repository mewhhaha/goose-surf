// Local measurement files only, no application data.
#include <stdio.h>
#include <unistd.h>
#include <stdlib.h>
#include <stdint.h>
void unexpected93(int64_t code){
    fprintf(stderr,"host property accounting failure %ld\n",code);
    exit(1);
}
void observation93(int64_t seq,int64_t old,int64_t slots,int64_t count,int64_t verified){
    FILE *f=fopen("out/reclaim93","a");
    if(!f)unexpected93(7);
    fprintf(f,"{\"gc\":%ld,\"before\":%ld,\"after\":%ld,\"entries\":%ld,\"preserved\":%ld}\n",seq,old,slots,count,verified);
    if(fclose(f))unexpected93(8);
}
int64_t check93(void){return access("out/mark93",F_OK)==0;}
void report93(int64_t seq,int64_t slots,int64_t occupied,int64_t n,int64_t workers,int64_t regs,
              int64_t versions,int64_t shared,int64_t entries,int64_t alive){
    FILE *f=fopen("out/report93","w");
    if(!f)unexpected93(9);
    fprintf(f,"{\"seq\":%ld,\"slots\":%ld,\"occupied\":%ld,\"objects\":%ld,\"workers\":%ld,"
              "\"regs\":%ld,\"versions\":%ld,\"shared\":%ld,\"mapSizes\":%ld,\"liveTimers\":%ld}\n",
            seq,slots,occupied,n,workers,regs,versions,shared,entries,alive);
    if(fclose(f)||unlink("out/mark93"))unexpected93(10);
}
