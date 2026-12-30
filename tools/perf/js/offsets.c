/* Prints layout.h as constants for recorder.goose. */
#include <stddef.h>
#include <stdio.h>
#include "layout.h"
#define P(name, v) printf("const " name ": i64 = %zu;\n", (size_t)(v))
#define A(name, f) P(name, offsetof(ProfArea, f))
#define F(name, f) P(name, offsetof(ProfFn, f))
int main(void) {
  P("PA_SIZE", sizeof(ProfArea)); P("PA_MAGIC", PROF_MAGIC); P("PA_MAXFNS", PROF_FNS); P("PA_MAXDEPTH", PROF_DEPTH); P("PA_FIRST", PROF_FIRST_FN);
  P("PA_MAXDOCS", PROF_DOCS); P("PA_MAXMARKS", PROF_MARKS);
  A("PA_PID", pid); A("PA_PPID", ppid); A("PA_NFNS", nfns); A("PA_NOINLINE", noinline_); A("PA_FORKED", forked); A("PA_NDOCS", ndocs);
  A("PA_LINES", lines_); A("PA_NMARKS", nmarks); A("PA_LOST", lost_marks); A("PA_DEPTH", depth); A("PA_STACK", stack); A("PA_FNS", fns); A("PA_AT", at);
  A("PA_DOCS", docs); A("PA_MARKS", marks);
  P("PF_SIZE", sizeof(ProfFn)); F("PF_JIT", calls_jit); F("PF_INT", calls_int); F("PF_LEAF", calls_leaf); F("PF_RESUMES", resumes); F("PF_OSR", osr);
  F("PF_MID", mid); F("PF_FROM_JS", from_js); F("PF_WHY", why); F("PF_COMPILED", compiled); F("PF_COMPILE_NS", compile_ns); F("PF_TMPL", tmpl);
  F("PF_KIND", kind); F("PF_LINE", line); F("PF_COL", col); F("PF_CODE_LEN", code_len); F("PF_FLAGS", flags); F("PF_PRELUDE", prelude);
  F("PF_POS", pos); F("PF_SRC_LEN", src_len); F("PF_NAME", name); F("PF_URL", url);
  P("PD_SIZE", sizeof(ProfDoc)); P("PD_URL", offsetof(ProfDoc, url)); P("PD_NAME", offsetof(ProfDoc, name));
  P("PW_INT", PROF_INT); P("PW_JIT", PROF_JIT); P("PW_NAT", PROF_NAT); P("PW_OSR", PROF_OSR); P("PW_WORK", PROF_WORK); P("PW_WASM", PROF_WASM);
  P("PK_FN", PROF_FN); P("PK_NATIVE", PROF_NATIVE); P("PK_WFUNC", PROF_WFUNC); P("PK_WIMPORT", PROF_WIMPORT); P("PK_WMODULE", PROF_WMODULE);
  P("PY_COLD", PROF_WHY_COLD); P("PY_REFUSED", PROF_WHY_REFUSED); P("PY_SHORTCUT", PROF_WHY_SHORTCUT);
  return 0;
}
