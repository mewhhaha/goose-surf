"""Copy es_jit.c with two additions for the profiler.

Usage: patch-jit.py FROM TO

1. Log every published piece of code on standard error. The page's sandbox does
   not let it write the usual /tmp/perf-PID.map.
2. Let the first frame of a JIT fiber point at the frame that entered it, so a
   stack walk by frame pointers goes on into the engine.
"""
import sys

LOG = r'''
#include <stdio.h>
#include <time.h>
#include <unistd.h>
static void ks_perf_jit(JitCtx *ctx, int64_t tmpl, const void *code, size_t len, int tier) {
    char name[64] = "", line[256];
    long at = -1;
    int lib = 0, n = 0;
    if (!code) return;
    if (tmpl >= 0 && ctx->tmpls && tmpl < ctx->tmpls_len) {
        const GsTmpl *t = &ctx->tmpls[tmpl];
        at = t->src_start;
        lib = tmpl < ctx->quiet_tmpls;
        if (t->name >= 0 && t->name < ctx->strs_cap) {
            const GsStr *s = &ctx->strs[t->name];
            for (int64_t i = 0; i < s->len && n < 60; i++) {
                uint16_t c = ctx->units[s->start + i];
                name[n++] = c > 32 && c < 127 && c != ';' ? (char)c : '_';
            }
        }
    }
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    int k = snprintf(line, sizeof line, "KSJIT %lld%09ld %d %llx %zu %d %d %ld %s\n",
        (long long)now.tv_sec, now.tv_nsec, (int)getpid(), (unsigned long long)(uintptr_t)code, len, tier, lib, at,
        n ? name : tmpl < 0 ? "[call-stub]" : "(anonymous)");
    ssize_t w = write(2, line, (size_t)k);
    (void)w;
}
'''


def swap(text, old, new):
    if text.count(old) != 1:
        sys.exit(f'patch-jit.py: es_jit.c changed, found {text.count(old)} copies of: {old}')
    return text.replace(old, new)


text = open(sys.argv[1], encoding='utf-8').read()
start = 'static void *jit_ensure_mega_stub(JitCtx *ctx) {'
text = swap(text, start, 'static void ks_perf_jit(JitCtx *, int64_t, const void *, size_t, int);\n' + start)
line = 'void *code = (!mb.oom) ? jit_publish_code(ctx, mb.buf, mb.len) : NULL;'
text = swap(text, line, line + ' ks_perf_jit(ctx, -1, code, mb.len, 0);')
line = 'if (!ab.oom) code = jit_publish_code(ctx, ab.buf, ab.len);'
text = swap(text, line, line + ' ks_perf_jit(ctx, tmpl, code, ab.len, is_tier2 ? 2 : 1);')
line = 'for (int i = 0; i < 6; i++) *--sp = 0; /* rbp, rbx, r12, r13, r14, r15 */'
text = swap(text, line, '*--sp = (uint64_t)(uintptr_t)__builtin_frame_address(0); for (int i = 0; i < 5; i++) *--sp = 0;')
line = 'static void es_jit_fiber_main(JitFiber *f) {'
text = swap(text, line, LOG + line)
open(sys.argv[2], 'w', encoding='utf-8').write(text)
