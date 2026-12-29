/* Reads the stacks of running JavaScript functions out of the memory that
 * profiled processes share, see es_jit_prof.h. Each sample is worth the time
 * since the one before it.
 *   js-sampler DIR OUT.json [MICROSECONDS]
 * "reset" on stdin forgets what was seen so far. The end of stdin writes OUT. */
#define _GNU_SOURCE
#include <dirent.h>
#include <fcntl.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include "layout.h"

#define KEEP 256u
typedef struct { uint32_t parent, word; uint64_t ns, n; } Node;
typedef struct { uint32_t fn, pc; uint64_t self, total; } Place; /* time at a place of a function */
typedef struct {
    ProfArea *area; ino_t ino; int pid, dead;
    ProfFn *base; ProfSite *base_sites; /* counts at the last reset */
    Node *nodes; uint32_t nnodes, cap, *hash, hcap;
    Place *places; uint32_t nplaces, pcap; uint64_t *seen; /* the last sample that had a function */
    uint64_t idle_ns, js_ns, samples, js_samples, cpu0, cpu;
} Proc;
static Proc procs[256];
static int nprocs;

static uint64_t now(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}
static uint64_t cpu_of(int pid) {
    char path[64], buf[128];
    snprintf(path, sizeof path, "/proc/%d/schedstat", pid);
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return 0;
    ssize_t n = read(fd, buf, sizeof buf - 1);
    close(fd);
    buf[n > 0 ? n : 0] = 0;
    return strtoull(buf, NULL, 10);
}
static uint32_t slot(const Proc *p, uint32_t parent, uint32_t word) {
    uint32_t i = (uint32_t)((((uint64_t)parent << 32 | word) * 0x9E3779B97F4A7C15ull) >> 32) & (p->hcap - 1);
    while (p->hash[i] && (p->nodes[p->hash[i]].parent != parent || p->nodes[p->hash[i]].word != word)) i = (i + 1) & (p->hcap - 1);
    return i;
}
static uint32_t child(Proc *p, uint32_t parent, uint32_t word) {
    uint32_t i = slot(p, parent, word);
    if (p->hash[i]) return p->hash[i];
    if (p->nnodes == p->cap) {
        p->cap *= 2; p->hcap *= 2;
        p->nodes = realloc(p->nodes, p->cap * sizeof *p->nodes);
        free(p->hash);
        p->hash = calloc(p->hcap, sizeof *p->hash);
        for (uint32_t k = 1; k < p->nnodes; k++) p->hash[slot(p, p->nodes[k].parent, p->nodes[k].word)] = k;
        i = slot(p, parent, word);
    }
    p->nodes[p->nnodes] = (Node){ parent, word, 0, 0 };
    return p->hash[i] = p->nnodes++;
}
static Place *place(Proc *p, uint32_t fn, uint32_t pc) {
    if (p->nplaces * 2 >= p->pcap) {
        Place *old = p->places;
        uint32_t n = p->pcap;
        p->pcap = n ? n * 2 : 4096; p->nplaces = 0;
        p->places = calloc(p->pcap, sizeof *p->places);
        for (uint32_t i = 0; i < n; i++) if (old[i].fn) *place(p, old[i].fn, old[i].pc) = old[i];
        free(old);
    }
    uint32_t i = (uint32_t)((((uint64_t)fn << 32 | pc) * 0x9E3779B97F4A7C15ull) >> 32) & (p->pcap - 1);
    while (p->places[i].fn && (p->places[i].fn != fn || p->places[i].pc != pc)) i = (i + 1) & (p->pcap - 1);
    if (!p->places[i].fn) { p->places[i].fn = fn; p->places[i].pc = pc; p->nplaces++; }
    return &p->places[i];
}
static void fresh(Proc *p, int keep_counts) {
    if (!p->nodes) {
        p->cap = 4096; p->hcap = 16384;
        p->nodes = calloc(p->cap, sizeof *p->nodes);
        p->hash = calloc(p->hcap, sizeof *p->hash);
        p->seen = calloc(PROF_FNS, sizeof *p->seen);
        p->base = calloc(PROF_FNS, sizeof(ProfFn));
        p->base_sites = calloc(PROF_SITES, sizeof(ProfSite));
    }
    memset(p->hash, 0, p->hcap * sizeof *p->hash);
    p->nnodes = 1;
    free(p->places);
    memset(p->seen, 0, PROF_FNS * sizeof *p->seen);
    p->places = NULL; p->nplaces = p->pcap = 0;
    p->nodes[0] = (Node){ 0, 0, 0, 0 };
    p->idle_ns = p->js_ns = p->samples = p->js_samples = 0;
    p->cpu = p->cpu0 = keep_counts ? 0 : cpu_of(p->pid);
    if (!keep_counts) {
        memcpy(p->base, p->area->fns, p->area->nfns * sizeof(ProfFn));
        memcpy(p->base_sites, p->area->sites, sizeof p->area->sites);
    }
}
static void scan(const char *dir) {
    DIR *d = opendir(dir);
    if (!d) return;
    for (struct dirent *e; (e = readdir(d)); ) {
        size_t n = strlen(e->d_name);
        if (e->d_name[0] == '.' || n < 6 || strcmp(e->d_name + n - 5, ".prof")) continue;
        char path[1024];
        struct stat st;
        snprintf(path, sizeof path, "%s/%s", dir, e->d_name);
        if (stat(path, &st)) continue;
        int seen = 0;
        for (int i = 0; i < nprocs; i++) seen |= procs[i].ino == st.st_ino;
        if (seen || nprocs == 256) continue;
        int fd = open(path, O_RDONLY | O_CLOEXEC);
        ProfArea *a = fd < 0 ? MAP_FAILED : mmap(NULL, sizeof *a, PROT_READ, MAP_SHARED, fd, 0);
        if (fd >= 0) close(fd);
        if (a == MAP_FAILED) continue;
        Proc *p = &procs[nprocs++];
        p->area = a; p->ino = st.st_ino; p->pid = atoi(e->d_name);
        fresh(p, 1);
    }
    closedir(d);
}
static void sample(Proc *p, uint64_t dt) {
    static uint32_t a[KEEP], b[KEEP], at[KEEP];
    int lines = p->area->lines_;
    uint32_t d = 0, n = 0;
    for (int tries = 0; tries < 4; tries++) {
        d = __atomic_load_n(&p->area->depth, __ATOMIC_ACQUIRE);
        if (d > PROF_DEPTH) d = PROF_DEPTH;
        n = d < KEEP ? d : KEEP;
        /* Of a very deep stack, the outer half and the inner half */
        uint32_t half = n < KEEP ? n : KEEP / 2;
        for (uint32_t i = 0; i < n; i++) a[i] = p->area->stack[i < half ? i : d - n + i];
        if (lines) for (uint32_t i = 0; i < n; i++) at[i] = p->area->at[i < half ? i : d - n + i];
        __atomic_thread_fence(__ATOMIC_ACQUIRE);
        if (d == __atomic_load_n(&p->area->depth, __ATOMIC_ACQUIRE)) {
            for (uint32_t i = 0; i < n; i++) b[i] = p->area->stack[i < half ? i : d - n + i];
            if (!memcmp(a, b, n * sizeof *a)) break;
        }
    }
    p->samples++;
    if (!n) { p->idle_ns += dt; return; }
    p->js_ns += dt; p->js_samples++;
    uint32_t node = 0;
    for (uint32_t i = 0; i < n; i++) node = child(p, node, a[i]);
    p->nodes[node].ns += dt; p->nodes[node].n++;
    if (!lines) return;
    int inner = 1; /* what waits for the VM is still the function below it */
    for (uint32_t i = n; i-- > 0; ) {
        uint32_t mode = a[i] >> 24, id = a[i] & 0xFFFFFF;
        if (mode == PROF_SLOW) continue;
        if ((mode == PROF_INT || mode == PROF_JIT || mode == PROF_OSR) && id >= PROF_FIRST_FN && id < PROF_FNS && !p->area->fns[id].prelude) {
            Place *l = place(p, id, at[i]);
            /* Once a function, at its innermost place, so that its lines add up to its total. */
            if (p->seen[id] != p->samples) { p->seen[id] = p->samples; l->total += dt; }
            if (inner) l->self += dt;
        }
        inner = 0;
    }
}
static void text(FILE *f, const char *s) {
    fputc('"', f);
    for (; *s; s++) { if (*s == '"' || *s == '\\') fputc('\\', f); fputc(*s, f); }
    fputc('"', f);
}
static void write_out(const char *path, uint64_t wall) {
    FILE *f = fopen(path, "w");
    if (!f) { perror(path); exit(1); }
    fprintf(f, "{\"wall\":%llu,\"procs\":[", (unsigned long long)wall);
    for (int i = 0; i < nprocs; i++) {
        Proc *p = &procs[i];
        const ProfArea *a = p->area;
#define U(x) ((unsigned long long)(x))
        fprintf(f, "%s{\"pid\":%d,\"ppid\":%u,\"forked\":%u,\"js\":%llu,\"idle\":%llu,\"samples\":%llu,\"jsSamples\":%llu,\"cpu\":%llu,\"lines\":%u,\"lostMarks\":%u,\"depth\":%u,\"lostSites\":%llu,\"full\":%d,\"fns\":[",
            i ? "," : "", p->pid, a->ppid, a->forked, U(p->js_ns), U(p->idle_ns), U(p->samples), U(p->js_samples), U(p->cpu > p->cpu0 ? p->cpu - p->cpu0 : 0), a->lines_, a->lost_marks, a->depth, U(a->lost_sites), a->nfns >= PROF_FNS);
        int first = 1;
        for (uint32_t k = 1; k < a->nfns; k++) {
            const ProfFn *n = &a->fns[k], *o = &p->base[k];
            if (k >= PROF_FIRST_FN && !(n->calls_jit | n->calls_int | n->calls_leaf | n->resumes | n->compiled | n->compiled2)) continue;
            fprintf(f, "%s{\"id\":%u,\"kind\":%d,\"tmpl\":%d,\"jit\":%llu,\"int\":%llu,\"leaf\":%llu,\"resumes\":%llu,\"osr\":%llu,\"mid\":%llu,\"fromJs\":%llu,\"srcLen\":%lld,\"compiled\":%u,\"compiled2\":%u,\"compileNs\":%llu,\"line\":%d,\"col\":%d,\"pos\":%lld,\"ops\":%d,\"flags\":%d,\"prelude\":%d,\"badOp\":%d,\"why\":[",
                first ? "" : ",", k, n->kind, n->tmpl, U(n->calls_jit - o->calls_jit), U(n->calls_int - o->calls_int), U(n->calls_leaf - o->calls_leaf), U(n->resumes - o->resumes),
                U(n->osr - o->osr), U(n->mid - o->mid), U(n->from_js - o->from_js), (long long)n->src_len, n->compiled, n->compiled2, U(n->compile_ns - o->compile_ns), n->line, n->col, (long long)n->pos, n->code_len, n->flags, n->prelude, n->bad_op);
            for (int w = 0; w < PROF_WHYS; w++) fprintf(f, "%s%llu", w ? "," : "", U(n->why[w] - o->why[w]));
            fprintf(f, "],\"name\":"); text(f, n->name);
            fprintf(f, ",\"url\":"); text(f, n->url);
            fputc('}', f);
            first = 0;
        }
        fprintf(f, "],\"sites\":[");
        first = 1;
        for (uint32_t k = 0; k < PROF_SITES; k++) {
            const ProfSite *s = &a->sites[k];
            uint64_t n = s->n - (p->base_sites[k].key == s->key ? p->base_sites[k].n : 0);
            if (!s->key || !n) continue;
            fprintf(f, "%s[%llu,%llu,%llu,%d,%d,%llu]", first ? "" : ",", U(s->key >> 32), U(s->key & 0xFF), U(n), s->line, s->col, U(s->key >> 8 & 0xFFFFFF));
            first = 0;
        }
        fprintf(f, "],\"nodes\":[");
        for (uint32_t k = 1; k < p->nnodes; k++) fprintf(f, "%s[%u,%u,%llu,%llu]", k > 1 ? "," : "", p->nodes[k].parent, p->nodes[k].word, U(p->nodes[k].ns), U(p->nodes[k].n));
        fprintf(f, "],\"docs\":[");
        for (uint32_t k = 0; k < a->ndocs; k++) {
            fprintf(f, "%s[%d,%d,", k ? "," : "", a->docs[k].kind, a->docs[k].realm);
            text(f, a->docs[k].url); fputc(',', f); text(f, a->docs[k].name); fputc(']', f);
        }
        fprintf(f, "],\"places\":[");
        first = 1;
        for (uint32_t k = 0; k < p->pcap; k++) {
            const Place *l = &p->places[k];
            if (!l->fn) continue;
            fprintf(f, "%s[%u,%u,%llu,%llu]", first ? "" : ",", l->fn, l->pc, U(l->self), U(l->total));
            first = 0;
        }
        fprintf(f, "],\"marks\":[");
        for (uint32_t k = 0; k < a->nmarks; k++) fprintf(f, "%s[%u,%d,%d]", k ? "," : "", a->marks[k].fn, a->marks[k].pc, a->marks[k].line);
        fprintf(f, "]}");
    }
    fprintf(f, "]}\n");
    if (fclose(f)) { perror(path); exit(1); }
}
int main(int argc, char **argv) {
    if (argc < 3) { fprintf(stderr, "js-sampler DIR OUT.json [MICROSECONDS]\n"); return 2; }
    uint64_t every = (argc > 3 ? strtoull(argv[3], NULL, 10) : 20) * 1000;
    uint64_t last = now(), began = last, look = 0;
    struct pollfd in = { .fd = 0, .events = POLLIN };
    for (;;) {
        uint64_t t = now();
        if (t < last + every) { __builtin_ia32_pause(); continue; }
        if (t >= look) {
            look = t + 1000000;
            if (poll(&in, 1, 0) > 0) {
                char buf[256];
                ssize_t n = read(0, buf, sizeof buf);
                if (n <= 0) break;
                scan(argv[1]);
                for (int i = 0; i < nprocs; i++) fresh(&procs[i], 0);
                if (write(1, "ok\n", 3) != 3) break;
                began = last = now();
                continue;
            }
            scan(argv[1]);
            for (int i = 0; i < nprocs; i++) {
                Proc *p = &procs[i];
                if (p->dead) continue;
                uint64_t c = cpu_of(p->pid);
                if (c) p->cpu = c; else p->dead = 1;
            }
        }
        uint64_t dt = t - last;
        last = t;
        for (int i = 0; i < nprocs; i++) if (!procs[i].dead) sample(&procs[i], dt);
    }
    write_out(argv[2], now() - began);
    return 0;
}
