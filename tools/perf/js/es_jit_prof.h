/* What the JavaScript profiler keeps, included by es_jit.c with -DKS_JS_PROFILE.
 *
 * Every process that runs JavaScript has a stack of the functions running, in
 * a file that it shares with sampler.c. The interpreter pushes and pops through
 * es_prof.goose, compiled code by itself, so the stack lies at a fixed address
 * below 2 GiB. The sampler reads it from outside: no signals, no system calls
 * in the page, nothing that its sandbox would have to allow. */
#include <fcntl.h>
#include <pthread.h>
#include <sys/stat.h>
#include "layout.h"

#define PROF_AT 0x10000000u
#define PROF ((ProfArea *)(uintptr_t)PROF_AT)

static char prof_dir[512];
static uint32_t *prof_map;        /* template -> id, 0 when not known yet */
static size_t prof_map_cap;
static uint32_t prof_natives[8192];
static uint32_t prof_fp_base[1 << 16];
static uint32_t prof_queue[4096];  /* ids without a name, sites (high bit) without a line */
static uint32_t prof_nqueue;

static void prof_open(int fresh) {
    int fd = -1;
    if (prof_dir[0]) {
        char tmp[600], path[600];
        snprintf(tmp, sizeof tmp, "%s/.%d.tmp", prof_dir, (int)getpid());
        snprintf(path, sizeof path, "%s/%d.prof", prof_dir, (int)getpid());
        fd = open(tmp, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
        if (fd >= 0 && ftruncate(fd, sizeof(ProfArea))) { close(fd); fd = -1; }
        if (fd >= 0) {
            /* A page starts with the functions its factory knew, not with its counts. */
            ProfArea *n = mmap(NULL, sizeof(ProfArea), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
            if (n != MAP_FAILED) {
                if (!fresh) {
                    n->nfns = PROF->nfns; n->noinline_ = PROF->noinline_; n->lines_ = PROF->lines_;
                    memcpy(n->fns, PROF->fns, (size_t)PROF->nfns * sizeof(ProfFn));
                    for (uint32_t i = 0; i < n->nfns; i++) memset(&n->fns[i], 0, offsetof(ProfFn, compiled));
                }
                n->magic = PROF_MAGIC; n->pid = getpid(); n->ppid = getppid(); n->forked = !fresh;
                if (fresh) n->nfns = PROF_FIRST_FN;
                munmap(n, sizeof(ProfArea));
            }
        }
        if (fd >= 0) rename(tmp, path);
    }
    void *at = mmap((void *)(uintptr_t)PROF_AT, sizeof(ProfArea), PROT_READ | PROT_WRITE,
                    MAP_FIXED | (fd >= 0 ? MAP_SHARED : MAP_PRIVATE | MAP_ANONYMOUS), fd, 0);
    if (at == MAP_FAILED) { perror("js profile"); _exit(70); }
    if (fd >= 0) close(fd);
    if (PROF->nfns < PROF_FIRST_FN) PROF->nfns = PROF_FIRST_FN;
}
static void prof_child(void) { if (prof_dir[0]) prof_open(0); }

/* ks-serve starts the engine with an environment of its own, so look at the parent's too. */
static int prof_env(const char *key, char *out, size_t cap) {
    const char *v = getenv(key);
    if (v) { snprintf(out, cap, "%s", v); return 1; }
    char path[64];
    snprintf(path, sizeof path, "/proc/%d/environ", (int)getppid());
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) return 0;
    static char buf[1 << 17];
    ssize_t n = 0, r;
    while (n < (ssize_t)sizeof buf - 1 && (r = read(fd, buf + n, sizeof buf - 1 - (size_t)n)) > 0) n += r;
    close(fd);
    buf[n] = 0;
    size_t kl = strlen(key);
    for (char *p = buf; p < buf + n; p += strlen(p) + 1) {
        if (!strncmp(p, key, kl) && p[kl] == '=') { snprintf(out, cap, "%s", p + kl + 1); return 1; }
    }
    return 0;
}
__attribute__((constructor(101))) static void prof_begin(void) {
    char off[8] = "";
    prof_env("KS_JS_PROFILE", prof_dir, sizeof prof_dir);
    prof_open(1);
    if (prof_env("KS_JS_PROFILE_NOINLINE", off, sizeof off) && off[0] == '1') PROF->noinline_ = 1;
    if (prof_env("KS_JS_PROFILE_LINES", off, sizeof off) && off[0] == '1') PROF->lines_ = 1;
    pthread_atfork(NULL, NULL, prof_child);
}

static void prof_put(uint32_t what) { if (prof_nqueue < 4096) prof_queue[prof_nqueue++] = what; }
static uint32_t prof_new_fn(int32_t tmpl, int32_t kind) {
    if (PROF->nfns >= PROF_FNS) return 0;
    uint32_t id = PROF->nfns;
    PROF->fns[id].tmpl = tmpl; PROF->fns[id].kind = kind;
    __atomic_store_n(&PROF->nfns, id + 1, __ATOMIC_RELEASE);
    return id;
}
/* Entry i of a table that grows as needed, or NULL */
static uint32_t *prof_entry(uint32_t **map, size_t *cap, int64_t i) {
    if (i < 0 || i >= (1 << 24)) return NULL;
    if ((size_t)i >= *cap) {
        size_t n = ((size_t)i + 65536) & ~(size_t)65535;
        uint32_t *m = realloc(*map, n * sizeof *m);
        if (!m) return NULL;
        memset(m + *cap, 0, (n - *cap) * sizeof *m);
        *map = m; *cap = n;
    }
    return *map + i;
}
static uint32_t prof_fn(int64_t t) {
    if (!prof_entry(&prof_map, &prof_map_cap, t)) return 0;
    if (!prof_map[t]) {
        prof_map[t] = prof_new_fn((int32_t)t, PROF_FN);
        if (prof_map[t]) prof_put(prof_map[t]);
    }
    return prof_map[t];
}
static inline void prof_push(uint32_t word) {
    uint32_t d = PROF->depth;
    if (d < PROF_DEPTH) { PROF->stack[d] = word; PROF->at[d] = 0; }
    __atomic_store_n(&PROF->depth, d + 1, __ATOMIC_RELEASE);
}
static inline void prof_set(uint32_t d) { __atomic_store_n(&PROF->depth, d, __ATOMIC_RELEASE); }
static uint64_t prof_ns(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}

static int op_is_supported(uint16_t op);
static int op_arity(uint16_t op);

/* Why a call of `t` was interpreted, judged by what the compiler knows of it now */
static int prof_why(int64_t t, ProfFn *fn) {
    JitCtx *ctx = &g_jit;
    if (ctx->disabled) return PROF_WHY_OFF;
    if (t < 0 || t >= ctx->tmpls_len) return PROF_WHY_COLD;
    const GsTmpl *tm = &ctx->tmpls[t];
    const JitFunc *jf = t < ctx->funcs_cap && ctx->funcs ? &ctx->funcs[t] : NULL;
    if (tm->code_len > 16384) return PROF_WHY_LONG;
    if (jf && jf->status == -1) {
        if (!fn->bad_op) {
            fn->bad_op = -1;
            for (int32_t pc = 0; pc < tm->code_len; ) {
                uint16_t op = ctx->code[tm->code_start + pc];
                if (!op_is_supported(op)) { fn->bad_op = op; break; }
                pc += 1 + op_arity(op);
            }
        }
        return PROF_WHY_UNSUPPORTED;
    }
    if (jf && jf->status == 1) return PROF_WHY_REFUSED;
    /* As in jit_should_compile */
    if (t < ctx->tmpl_tier_len && ctx->tmpl_tier[t] < -1 && ctx->tmpl_tier[t] > -21) return PROF_WHY_SHORTCUT;
    return PROF_WHY_COLD;
}

void ks_prof_enter(int64_t tmpl, int64_t fp, int64_t why) {
    uint32_t id = prof_fn(tmpl);
    ProfFn *fn = &PROF->fns[id];
    fn->calls_int++;
    fn->why[why ? why : prof_why(tmpl, fn)]++;
    prof_fp_base[fp & 0xFFFF] = PROF->depth;
    prof_push(PROF_INT << 24 | id);
}
void ks_prof_resume(int64_t tmpl, int64_t fp) {
    uint32_t id = prof_fn(tmpl);
    PROF->fns[id].resumes++;
    prof_fp_base[fp & 0xFFFF] = PROF->depth;
    prof_push(PROF_INT << 24 | id);
}
void ks_prof_fp(int64_t fp, int64_t keep) { prof_set(prof_fp_base[fp & 0xFFFF] + (uint32_t)keep); }
int64_t ks_prof_mark(void) { return PROF->depth; }
void ks_prof_back(int64_t mark) { prof_set((uint32_t)mark); }
int64_t ks_prof_leaf_in(int64_t tmpl) {
    uint32_t mark = PROF->depth;
    prof_push(PROF_INT << 24 | prof_fn(tmpl));
    return mark;
}
void ks_prof_leaf_out(int64_t mark, int64_t ran) {
    if (ran && mark < PROF_DEPTH) PROF->fns[PROF->stack[mark] & 0xFFFFFF].calls_leaf++;
    prof_set((uint32_t)mark);
}
void ks_prof_work(int64_t kind) { PROF->fns[kind].calls_int++; prof_push(PROF_WORK << 24 | (uint32_t)kind); }
/* Answers the id if this is the first call, so that it gets a name */
int64_t ks_prof_native(int64_t nid) {
    uint32_t *at = &prof_natives[nid & 8191], fresh = 0;
    if (!*at) { *at = fresh = prof_new_fn((int32_t)nid, PROF_NATIVE); }
    PROF->fns[*at].calls_int++;
    prof_push(PROF_NAT << 24 | *at);
    return fresh;
}
void ks_prof_forget(int64_t cut) {
    if (cut < 0) cut = g_jit.quiet_tmpls;
    if (prof_map && (size_t)cut < prof_map_cap) memset(prof_map + cut, 0, (prof_map_cap - (size_t)cut) * sizeof *prof_map);
    prof_nqueue = 0;
}
int64_t ks_prof_pending(void) { return prof_nqueue; }
int64_t ks_prof_next(SliceI64 out) {
    if (!prof_nqueue) return 0;
    uint32_t what = prof_queue[--prof_nqueue];
    int64_t *o = (int64_t *)out.data;
    if (what & 0x80000000u) {
        uint32_t at = what & 0x7FFFFFFFu;
        o[0] = at;
        o[1] = PROF->fns[PROF->sites[at].key >> 32].tmpl;
        o[2] = (PROF->sites[at].key >> 8) & 0xFFFFFF;
        return 2;
    }
    o[0] = what; o[1] = PROF->fns[what].tmpl;
    return 1;
}
static void prof_text(char *to, size_t cap, SliceU8 s) {
    size_t n = s.len < (int64_t)cap - 1 ? (size_t)s.len : cap - 1;
    memcpy(to, s.data + s.len - n, n);
    to[n] = 0;
}
void ks_prof_meta(int64_t id, SliceI64 nums, SliceU8 name, SliceU8 url) {
    ProfFn *f = &PROF->fns[id];
    const int64_t *m = nums.data;
    f->line = (int32_t)m[0]; f->col = (int32_t)m[1]; f->pos = m[2]; f->code_len = (int32_t)m[3];
    f->flags = (int32_t)m[4]; f->prelude = (int32_t)m[6]; f->src_len = m[7];
    prof_text(f->url, sizeof f->url, url);
    prof_text(f->name, sizeof f->name, name);
}
void ks_prof_site(int64_t at, int64_t line, int64_t col) {
    PROF->sites[at].line = (int32_t)line; PROF->sites[at].col = (int32_t)col;
}

/* What a process is */
void ks_prof_document(int64_t kind, int64_t realm, SliceU8 url, SliceU8 name) {
    uint32_t n = PROF->ndocs;
    if (n >= PROF_DOCS) return;
    ProfDoc *d = &PROF->docs[n];
    d->kind = (int32_t)kind; d->realm = (int32_t)realm;
    prof_text(d->url, sizeof d->url, url);
    prof_text(d->name, sizeof d->name, name);
    __atomic_store_n(&PROF->ndocs, n + 1, __ATOMIC_RELEASE);
}

/* ------------------------------------------------------------ WebAssembly
 * Its functions run in an interpreter (src/es_wasm_run.goose). One is known by
 * its number in es.w_codes, which only grows, and an import by its number in
 * es.w_fns. Names come from the module: its name section, or else its exports. */
typedef struct { int64_t codes, ncodes, ifuncs; const char **names; } ProfModule;
static ProfModule *prof_modules;
static size_t prof_nmodules;
static uint32_t *prof_codes, *prof_imports;
static size_t prof_codes_cap, prof_imports_cap;
static uint32_t prof_wfp_base[1 << 14]; /* frames are at most W_FRAMES = 12000 */

typedef struct { const uint8_t *p, *end; } ProfBytes;
static uint32_t prof_leb(ProfBytes *b) {
    uint32_t v = 0;
    for (int s = 0; b->p < b->end; s += 7) { uint8_t x = *b->p++; if (s < 32) v |= (uint32_t)(x & 127) << s; if (!(x & 128)) break; }
    return v;
}
static ProfBytes prof_part(ProfBytes *b) { /* a length and that many bytes */
    uint32_t n = prof_leb(b);
    if (n > (size_t)(b->end - b->p)) n = (uint32_t)(b->end - b->p);
    ProfBytes part = { b->p, b->p + n };
    b->p += n;
    return part;
}
static void prof_wname(ProfModule *m, uint32_t i, ProfBytes s, int better) {
    if ((int64_t)i >= m->ifuncs + m->ncodes || (m->names[i] && !better)) return;
    size_t n = (size_t)(s.end - s.p);
    if (n > 95) n = 95;
    char *t = malloc(n + 1);
    if (!t) return;
    for (size_t k = 0; k < n; k++) t[k] = s.p[k] >= 32 && s.p[k] < 127 ? (char)s.p[k] : '?';
    t[n] = 0;
    free((void *)m->names[i]);
    m->names[i] = t;
}
static void prof_wnames(ProfModule *m, ProfBytes b) {
    b.p += 8;
    while (b.p < b.end) {
        uint8_t id = *b.p++;
        ProfBytes sec = prof_part(&b);
        if (id == 7) for (uint32_t n = prof_leb(&sec); n-- && sec.p < sec.end; ) {
            ProfBytes name = prof_part(&sec);
            uint8_t kind = sec.p < sec.end ? *sec.p++ : 1;
            uint32_t i = prof_leb(&sec);
            if (!kind) prof_wname(m, i, name, 0);
        }
        if (id) continue;
        ProfBytes title = prof_part(&sec);
        if (title.end - title.p != 4 || memcmp(title.p, "name", 4)) continue;
        while (sec.p < sec.end) {
            uint8_t sub = *sec.p++;
            ProfBytes list = prof_part(&sec);
            if (sub == 1) for (uint32_t n = prof_leb(&list); n-- && list.p < list.end; ) {
                uint32_t i = prof_leb(&list);
                prof_wname(m, i, prof_part(&list), 1);
            }
        }
    }
}
/* A module is read: a row of its own, so that each has its time and size */
int64_t ks_prof_wasm_read(void) {
    uint32_t mark = PROF->depth, id = prof_new_fn(0, PROF_WMODULE);
    PROF->fns[id].calls_int++;
    PROF->fns[id].pos = (int64_t)prof_ns();
    prof_push(PROF_WORK << 24 | id);
    return mark;
}
void ks_prof_wasm_module(int64_t mark, int64_t codes, int64_t ncodes, int64_t ifuncs, SliceU8 bytes) {
    ProfFn *f = &PROF->fns[PROF->stack[mark] & 0xFFFFFF];
    f->compile_ns = prof_ns() - (uint64_t)f->pos;
    f->pos = 0;
    f->tmpl = -1; /* only validated, or not valid */
    if (codes >= 0) {
        ProfModule *l = realloc(prof_modules, (prof_nmodules + 1) * sizeof *l);
        if (l) {
            prof_modules = l;
            ProfModule *m = &l[prof_nmodules];
            *m = (ProfModule){ codes, ncodes, ifuncs, calloc((size_t)(ifuncs + ncodes) + 1, sizeof(char *)) };
            if (m->names) prof_wnames(m, (ProfBytes){ bytes.data, bytes.data + bytes.len });
            f->tmpl = (int32_t)prof_nmodules++;
            f->line = (int32_t)ncodes; f->src_len = bytes.len;
        }
    }
    prof_set((uint32_t)mark);
}
static uint32_t prof_wfunc(int64_t code) { /* code -1 is the start value of a global and the like */
    uint32_t *at = prof_entry(&prof_codes, &prof_codes_cap, code + 1);
    if (!at) return 0;
    if (!*at && (*at = prof_new_fn(-1, PROF_WFUNC))) {
        ProfFn *f = &PROF->fns[*at];
        f->line = -1;
        for (size_t k = prof_nmodules; code >= 0 && k-- > 0; ) {
            const ProfModule *m = &prof_modules[k];
            if (code < m->codes || code >= m->codes + m->ncodes) continue;
            f->tmpl = (int32_t)k;
            f->line = (int32_t)(m->ifuncs + code - m->codes);
            if (m->names && m->names[f->line]) snprintf(f->name, sizeof f->name, "%s", m->names[f->line]);
            break;
        }
    }
    return *at;
}
void ks_prof_wasm_in(int64_t code, int64_t fp) {
    uint32_t id = prof_wfunc(code);
    PROF->fns[id].calls_int++;
    prof_wfp_base[fp & 0x3FFF] = PROF->depth;
    prof_push(PROF_WASM << 24 | id);
}
void ks_prof_wasm_out(int64_t fp) { prof_set(prof_wfp_base[fp & 0x3FFF]); }
/* The frame just added was there before a promise suspended it */
void ks_prof_wasm_again(int64_t code) { ProfFn *f = &PROF->fns[prof_wfunc(code)]; f->calls_int--; f->resumes++; }
void ks_prof_wasm_called(int64_t code) { PROF->fns[prof_wfunc(code)].from_js++; }
/* Answers the id if this is the first call, so that it gets a name */
int64_t ks_prof_wasm_host(int64_t fid) {
    uint32_t *at = prof_entry(&prof_imports, &prof_imports_cap, fid), fresh = 0, id = 0;
    if (at) { if (!*at) *at = fresh = prof_new_fn((int32_t)fid, PROF_WIMPORT); id = *at; }
    PROF->fns[id].calls_int++;
    prof_push(PROF_WASM << 24 | id);
    return fresh;
}

/* ------------------------------------------------------------------- lines */
int64_t ks_prof_lines(void) { return PROF->lines_; }
void ks_prof_at(int64_t pc) { uint32_t d = PROF->depth; if (d && d <= PROF_DEPTH) PROF->at[d - 1] = (uint32_t)pc; }
void ks_prof_line(int64_t id, int64_t pc, int64_t line) {
    uint32_t n = PROF->nmarks;
    if (n >= PROF_MARKS) { PROF->lost_marks++; return; }
    PROF->marks[n] = (ProfMark){ (uint32_t)id, (int32_t)pc, (int32_t)line };
    __atomic_store_n(&PROF->nmarks, n + 1, __ATOMIC_RELEASE);
}
/* The places in code where statements begin (es.mark_pc), for the compiler to look at */
static const int64_t *prof_mark_pc;
static int64_t prof_nmark_pc;
void ks_prof_marks(SliceI64 pcs) { prof_mark_pc = (const int64_t *)pcs.data; prof_nmark_pc = pcs.len; }

/* Positions of the browser's own functions, on stderr with KS_JS_PROFILE_MAP=1 */
int64_t ks_prof_wants_map(void) {
    const char *v = getenv("KS_JS_PROFILE_MAP");
    return v && v[0] == '1';
}
void ks_prof_map(int64_t kind, SliceI64 row) {
    const long long *r = (const long long *)row.data;
    if (kind) fprintf(stderr, "M %lld %lld\n", r[0], r[1]);
    else fprintf(stderr, "T %lld %lld %lld %lld\n", r[0], r[1], r[2], r[3]);
}

/* Compiled code asked the VM for something: note where and what */
static void prof_note_site(JitCtx *ctx, int64_t tmpl, int64_t abs_pc, uint32_t kind) {
    if (tmpl < 0 || tmpl >= ctx->tmpls_len) return;
    uint32_t id = prof_fn(tmpl);
    int64_t pc = abs_pc - ctx->tmpls[tmpl].code_start;
    int known = abs_pc >= 0 && pc >= 0 && pc < ctx->tmpls[tmpl].code_len;
    uint64_t key = (uint64_t)id << 32 | (uint64_t)(known ? pc : 0xFFFFFF) << 8 | kind;
    uint32_t i = (uint32_t)((key * 0x9E3779B97F4A7C15ull) >> 48) & (PROF_SITES - 1);
    for (int n = 0; n < 64; n++, i = (i + 1) & (PROF_SITES - 1)) {
        ProfSite *s = &PROF->sites[i];
        if (s->key == key) { s->n++; return; }
        if (!s->key) {
            s->key = key; s->n = 1;
            if (known) prof_put(0x80000000u | i);
            return;
        }
    }
    PROF->lost_sites++;
}
static uint32_t prof_ask(JitCtx *ctx, int64_t kind, int64_t pc) {
    uint32_t mark = PROF->depth;
    prof_note_site(ctx, ctx->cur_tmpl, pc, (uint32_t)kind);
    prof_push(PROF_SLOW << 24 | (uint32_t)kind);
    return mark;
}

/* Code for the hooks. The addresses fit in 32 bits, so no register holds them. */
typedef struct AsmBuf AsmBufFwd;
#define PROF_ADDR(field_) ((uint32_t)(PROF_AT + offsetof(ProfArea, field_)))
#define PROF_CALLS(id_, field_) (PROF_ADDR(fns) + (uint32_t)(id_) * (uint32_t)sizeof(ProfFn) + (uint32_t)offsetof(ProfFn, field_))
#define X_PROF_COUNT(a, addr_) do { \
    e8(a, 0x48); e8(a, 0x83); e8(a, 0x04); e8(a, 0x25); e32(a, (addr_)); e8(a, 1); } while (0)          /* add qword [addr], 1 */
#define X_PROF_PUSH(a, word_) do { \
    e8(a, 0x44); e8(a, 0x8B); e8(a, 0x1C); e8(a, 0x25); e32(a, PROF_ADDR(depth));                       /* mov r11d, [depth] */ \
    e8(a, 0x42); e8(a, 0xC7); e8(a, 0x04); e8(a, 0x9D); e32(a, PROF_ADDR(stack)); e32(a, (word_));      /* mov dword [stack + r11*4], word */ \
    if (PROF->lines_) { e8(a, 0x42); e8(a, 0xC7); e8(a, 0x04); e8(a, 0x9D); e32(a, PROF_ADDR(at)); e32(a, 0); } /* and [at + r11*4], 0 */ \
    e8(a, 0xFF); e8(a, 0x04); e8(a, 0x25); e32(a, PROF_ADDR(depth)); } while (0)                        /* inc dword [depth] */
#define X_PROF_POP(a) do { e8(a, 0xFF); e8(a, 0x0C); e8(a, 0x25); e32(a, PROF_ADDR(depth)); } while (0) /* dec dword [depth] */
/* With --lines, at the start of a statement: say so. Any register can be in use, so r11 is saved. */
#define prof_emit_at(a, tmpl_, pc_) do { \
    if (!PROF->lines_) break; \
    int64_t abs_ = g_jit.tmpls[tmpl_].code_start + (pc_), lo_ = 0, hi_ = prof_nmark_pc; \
    while (lo_ < hi_) { int64_t m_ = (lo_ + hi_) / 2; if (prof_mark_pc[m_] < abs_) lo_ = m_ + 1; else hi_ = m_; } \
    if (lo_ >= prof_nmark_pc || prof_mark_pc[lo_] != abs_) break; \
    e8(a, 0x41); e8(a, 0x53);                                                                               /* push r11 */ \
    e8(a, 0x44); e8(a, 0x8B); e8(a, 0x1C); e8(a, 0x25); e32(a, PROF_ADDR(depth));                           /* mov r11d, [depth] */ \
    e8(a, 0x42); e8(a, 0xC7); e8(a, 0x04); e8(a, 0x9D); e32(a, PROF_ADDR(at) - 4); e32(a, (uint32_t)(pc_)); /* mov dword [at + r11*4 - 4], pc */ \
    e8(a, 0x41); e8(a, 0x5B); } while (0)                                                                   /* pop r11 */
