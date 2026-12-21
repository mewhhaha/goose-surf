"""Insert assertion-only instrumentation in an untracked copy of the exact candidate."""
from pathlib import Path
import hashlib
def checked(path,digest):
    raw=Path(path).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==digest,path
    return raw.decode()
def edit(s,a,b):
    assert s.count(a)==1,a
    return s.replace(a,b)
assert Path('proof-scratch').exists()
checked('src/es_script_gc.goose','1d54d7f328bcef2982daff38914b41ec70064caa48705646a121a64dde03cbd1')
checked('test/playwright-features.mjs','3f8039bf5722e4b46729e6dbe08383e0174b9116a9ba739d37aa3566be661810')
checked('test/debugger-scripts.mjs','424d1678df0b149de9b278ec2e80acd93aef2ab90f710d462bb4a2908fa49e89')
src=checked('src/es_gc.goose','d9ab58fab454153426f79e161ae01c94e86781311e2193c205580df2d04b5a13')
audit=r"""
// No engine state or mark updates. Only referenced ranges are authoritative.
// Older packs may have attached a dead prefix to a surviving script mark.
fn check_scope_band(es: const Es&, lo: ScriptMark, hi: ScriptMark) -> i64 {
    let a = lo.debug_scopes;
    let b = lo.debug_binds;
    let z = hi.debug_scopes;
    let w = hi.debug_binds;
    if a < 0 || a > z || z > es.debug_scopes.len || b < 0 || b > w || w > es.debug_binds.len ||
        lo.tmpl < 0 || lo.tmpl > hi.tmpl || hi.tmpl > es.tmpls.len { abort("scope audit bounds"); }
    var seen: i64[>..] = [];
    var owner: i64[>..] = [];
    seen.resize(z-a, -1);
    owner.resize(w-b, -1);
    var first = z;
    var start = w;
    var last: i64 = -1;
    var flags: i64 = 0;
    for t in lo.tmpl..hi.tmpl {
        let v = dict_or(es.debug_tmpl_scopes, t, -1);
        if v < 0 { continue; }
        let s0 = v >> 20;
        let sn = v & 0xfffff;
        if sn == 0 || s0 < a || s0+sn > z { abort("scope audit lookup"); }
        if s0 < last { flags = flags | 1; }
        last = s0;
        first = min(first, s0);
        for i in s0..(s0+sn) {
            let r = es.debug_scopes[i];
            if seen[i-a] != -1 || r.tmpl != t { abort("scope audit owner"); }
            seen[i-a] = t;
            if r.parent != -1 {
                if r.parent < s0 || r.parent >= i { abort("scope audit parent"); }
                flags = flags | 2;
            }
            let p = r.b0 as i64;
            let n = r.bn as i64;
            if p < b || n < 0 || p+n > w { abort("scope audit binding span"); }
            start = min(start,p);
            for k in p..(p+n) {
                let prior = owner[k-b];
                if prior >= 0 {
                    let old = es.debug_scopes[prior];
                    if old.b0 != p || old.bn != n { abort("scope audit partial overlap"); }
                    if old.tmpl != t { flags = flags | 4; }
                } else { owner[k-b] = i; }
            }
        }
    }
    for i in first..z { if seen[i-a] < 0 { abort("scope audit interior gap"); } }
    for i in start..w { if owner[i-b] < 0 { abort("scope audit unclaimed binding"); } }
    if first > a || start > b { flags = flags | 8; }
    return flags;
}
fn check_scope_owners(es: const Es&, packed: bool) {
    if es.in_pause_loop || es.paused_scopes.len != 0 || es.paused_scope_handles.count != 0 { abort("scope audit pause"); }
    if es.gc_host || es.scripts.len == 0 { return; }
    let top = script_mark(es, es.src.len);
    var flags: i64 = 0;
    for i in es.scripts.len {
        let hi = if i+1 < es.scripts.len { es.scripts[i+1] } else { top };
        flags = flags | check_scope_band(es, es.scripts[i], hi);
    }
    if packed { write_stderr("D93 pack\n"); }
    if (flags & 1) != 0 { write_stderr("D93 order\n"); }
    if (flags & 2) != 0 { write_stderr("D93 parent\n"); }
    if (flags & 4) != 0 { write_stderr("D93 shared\n"); }
    if (flags & 8) != 0 { write_stderr("D93 prefix\n"); }
    for s in es.susp {
        if s.state != GEN_DONE {
            if s.frame.tmpl < 0 || s.frame.tmpl >= es.tmpls.len { abort("scope audit suspension"); }
            if packed && s.frame.tmpl >= es.scripts[0].tmpl { write_stderr("D93 suspended\n"); }
        }
    }
}
"""
src=edit(src,'fn gc_scripts(es: Es&) {',audit+'\nfn gc_scripts(es: Es&) {')
src=edit(src,'    gc_scripts(es);','    check_scope_owners(es, false);\n    gc_scripts(es);')
src=edit(src,'        gc_pack_scripts(es);','        gc_pack_scripts(es);\n        check_scope_owners(es, true);')
Path('src/es_gc.goose').write_text(src)
k=checked('src/ks_page.goose','8283332485fe8123a847edc850db6baaf56efba64a810ffa92d80c1e6a4cb4b1')
finish='    es.paused_scopes.clear();\n    es.paused_scope_handles.clear();\n    es.in_pause_loop = false;'
k=edit(k,finish,"""    for ps in es.paused_scopes {
        if ps.kind == 4 {
            if ps.scope_idx != -1 { abort("scope audit lexical sentinel"); }
            continue;
        }
        if ps.frame < 0 || ps.frame >= es.fp { abort("scope audit frame"); }
        let t = es.frames[ps.frame].tmpl;
        let v = dict_or(es.debug_tmpl_scopes, t, -1);
        if v < 0 || ps.scope_idx < (v >> 20) || ps.scope_idx >= (v >> 20)+(v & 0xfffff) { abort("scope audit paused range"); }
        if es.debug_scopes[ps.scope_idx].tmpl != t { abort("scope audit paused owner"); }
    }
"""+finish)
Path('src/ks_page.goose').write_text(k)
# Run only two unchanged correctness sections, excluding unrelated workloads.
gc=checked('test-engine-gc.py','fccbf9a70ff238a8e11af278a2500e01a316039fa0204f3351ccb385ae21ae62')
Path('scope-check.py').write_text(gc[:gc.index('setup = """')]+gc[gc.index('def exchange('):gc.index('# A script can touch')]+gc[gc.index('# Keep the middle unit alive'):gc.index('# Force large jumps')])
