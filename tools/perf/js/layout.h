/* The memory that a profiled process shares with sampler.c */
#include <stdint.h>

#define PROF_MAGIC 0x4A535052u
#define PROF_FNS 32768u
#define PROF_SITES 65536u
#define PROF_DEPTH (1u << 20)

/* A stack word is one of these in the high byte and an id below */
enum { PROF_INT = 1, PROF_JIT, PROF_NAT, PROF_SLOW, PROF_OSR, PROF_WORK, PROF_WASM };
/* The first ids are work of the VM itself */
enum { PROF_GC = 1, PROF_PARSE, PROF_COMPILE, PROF_LINE, PROF_FIRST_FN = 8 };
/* Kinds of ProfFn. The last three are WebAssembly: a function, an imported one, a module read. */
enum { PROF_FN, PROF_NATIVE, PROF_WFUNC, PROF_WIMPORT, PROF_WMODULE };
enum { PROF_WHY_NEW = 1, PROF_WHY_SPECIAL, PROF_WHY_NOT_NOW, PROF_WHY_COLD, PROF_WHY_LONG,
       PROF_WHY_UNSUPPORTED, PROF_WHY_REFUSED, PROF_WHY_OFF, PROF_WHY_SHORTCUT, PROF_WHYS = 10 };
#define PROF_INLINED 127 /* a site's kind: the compiler put another function's body there */

typedef struct {
    uint64_t calls_jit, calls_int, calls_leaf, resumes, osr, mid, from_js, why[PROF_WHYS];
    uint32_t compiled, compiled2;  /* times, by the first and the second tier */
    uint64_t compile_ns;
    int32_t tmpl, kind, line, col, code_len, flags, prelude, bad_op;
    int64_t pos, src_len;
    char name[96], url[200];
} ProfFn;
typedef struct { uint64_t key, n; int32_t line, col; } ProfSite; /* key: id, pc, kind */
/* A document or a worker that the process ran: 1 page, 2 frame, 3 dedicated, 4 shared, 5 service worker */
typedef struct { int32_t kind, realm; char url[200], name[96]; } ProfDoc;
typedef struct { uint32_t fn; int32_t pc, line; } ProfMark; /* from this pc of a function on, code is from this line */
#define PROF_DOCS 64u
#define PROF_MARKS (1u << 20)

typedef struct {
    uint32_t magic, pid, ppid, nfns, noinline_, forked;
    uint64_t lost_sites;
    uint32_t ndocs, lines_, nmarks, lost_marks, pad0[20];
    uint32_t depth, pad1[31];
    uint32_t stack[PROF_DEPTH];
    ProfFn fns[PROF_FNS];
    ProfSite sites[PROF_SITES];
    uint32_t at[PROF_DEPTH]; /* with --lines: where each function on the stack is, as a pc */
    ProfDoc docs[PROF_DOCS];
    ProfMark marks[PROF_MARKS];
} ProfArea;
