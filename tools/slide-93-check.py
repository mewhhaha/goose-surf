from pathlib import Path
import hashlib
def checked(path,digest):
    raw=Path(path).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==digest,path
    return raw.decode()
# Include the existing disposable wide-constant loop for an actual suffix cut.
gc=checked('test-engine-gc.py','fccbf9a70ff238a8e11af278a2500e01a316039fa0204f3351ccb385ae21ae62')
Path('scope-check.py').write_text(gc[:gc.index('setup = """')]+gc[gc.index('def exchange('):gc.index('# A script can touch')]+gc[gc.index('# Keep the middle unit alive'):gc.index('    # Function length and argument binding')]+"    print('Suffix control complete')\n")
# Instrument a disposable archive only. In deferred mode select the existing
# fallback on valid inputs, without manufacturing invalid references.
import sys
mode=sys.argv[1]
assert mode in ('normal','deferred')
def edit(s,a,b):
    assert s.count(a)==1,a
    return s.replace(a,b)
checked('test/debugger-scripts.mjs','25166e91a29368d664a118b76dbba5d2a2737950ed997c1a5d8f6dcd56ac0a95')
s=checked('src/es_script_gc.goose','f0dd21ce6f966e6fbeb4f2fa942b97517fe0bcf6ce886f2f736963613e544c0b')
s=edit(s,'    var covered: i64 = 0;', '''    var covered: i64 = 0;
    var unscoped = false;
    var empty = false;
    var single = false;''')
s=edit(s,'        if packed < 0 { continue; }','        if packed < 0 { unscoped = true; continue; }')
s=edit(s,'            if r.tmpl != t { return false; }','''            if r.bn == 0 { empty = true; }
            if r.bn == 0 && r.b0 == end.debug_binds { single = true; }
            if r.tmpl != t { return false; }''')
guard='    if covered != end.debug_scopes - src.debug_scopes { move_debug = false; }'
s=edit(s,guard,r'''    if unscoped { write_stderr("G93 unscoped\n"); }
    if empty { write_stderr("G93 empty\n"); }
    if single { write_stderr("G93 onepast\n"); }
    if covered != end.debug_scopes - src.debug_scopes { write_stderr("G93 inherited\n"); }
'''+guard+ ('\n    move_debug = false;' if mode=='deferred' else ''))
s=edit(s,'    if count == es.scripts.len { return; }','''    if count == es.scripts.len { return; }
    let old_count = es.scripts.len;
    let pinned = es.scripts[0];
    let had_pin = es.cdp_scripts.count > 0;
    var pending = false;
    for v in es.susp { if v.state != GEN_DONE && v.frame.tmpl >= base { pending = true; } }''')
s=edit(s,'    truncate_scripts(es, n, dst);',r'''    truncate_scripts(es, n, dst);
    if n != count || n >= old_count || es.code.len != end.code - dead.code ||
       es.tmpls.len != end.tmpl - dead.tmpl { abort("pack audit totals"); }
    if n > 0 && (es.scripts[0].tmpl != pinned.tmpl || es.scripts[0].debug_scopes != pinned.debug_scopes ||
        es.scripts[0].debug_binds != pinned.debug_binds) { abort("pack audit pin"); }
    if dead.code > 0 { write_stderr("G93 code\n"); }
    if had_pin { write_stderr("G93 pinned\n"); }
    if pending { write_stderr("G93 suspended\n"); }
    if move_debug {
        if es.debug_scopes.len < end.debug_scopes { write_stderr("G93 slide\n"); }
    } else {
        if es.debug_scopes.len != end.debug_scopes || es.debug_binds.len != end.debug_binds { abort("pack audit offsets"); }
        write_stderr("G93 kept\n");
    }
    let top = script_mark(es, es.src.len);
    for j in es.scripts.len {
        let hi = if j+1 < es.scripts.len { es.scripts[j+1] } else { top };
        var allowed = true;
        if !gc_check_debug_unit(es, es.scripts[j], hi, allowed) || (move_debug && !allowed) { abort("pack audit ownership"); }
    }''')
s=edit(s,'if count != i && !gc_check_debug_unit(es, start, stop, move_debug) { return; }','if count != i && !gc_check_debug_unit(es, start, stop, move_debug) { abort("pack audit lookup"); }')
Path('src/es_script_gc.goose').write_text(s)
g=checked('src/es_gc.goose','d9ab58fab454153426f79e161ae01c94e86781311e2193c205580df2d04b5a13')
g=edit(g,'    truncate_scripts(es, n, cut);',r'''    let old = es.code.len;
    truncate_scripts(es, n, cut);
    if es.code.len != cut.code || es.scripts.len != n { abort("pack audit suffix"); }
    if es.code.len < old { write_stderr("G93 suffix\n"); }''')
Path('src/es_gc.goose').write_text(g)
k=checked('src/ks_page.goose','8283332485fe8123a847edc850db6baaf56efba64a810ffa92d80c1e6a4cb4b1')
finish='    es.paused_scopes.clear();\n    es.paused_scope_handles.clear();\n    es.in_pause_loop = false;'
k=edit(k,finish,r'''    for ps in es.paused_scopes {
        if ps.kind == 4 {
            if ps.scope_idx != -1 { abort("pack audit global"); }
            continue;
        }
        if ps.frame < 0 || ps.frame >= es.fp { abort("pack audit paused frame"); }
        let t = es.frames[ps.frame].tmpl;
        let v = dict_or(es.debug_tmpl_scopes, t, -1);
        if v < 0 || ps.scope_idx < (v >> 20) || ps.scope_idx >= (v >> 20)+(v & 0xfffff) { abort("pack audit scope"); }
        if es.debug_scopes[ps.scope_idx].tmpl != t { abort("pack audit owner"); }
    }
    if es.paused_scopes.len > 0 { write_stderr("G93 pause\n"); }
'''+finish)
Path('src/ks_page.goose').write_text(k)
