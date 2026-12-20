"""Generate a throwaway instrumented engine and paired stream driver, pinned to 46a4482."""
from pathlib import Path
import shutil, json

def patch(file, old, new, n=1):
    p = Path(file)
    s = p.read_text()
    assert s.count(old) == n, (file, old, s.count(old))
    p.write_text(s.replace(old, new))

names = 'motion dispatch timing sample assemble bridge activate emptyJS native invalidate style overlay parse layout gc pausedGC number concat concatNum partial'.split()
# Build the same engine and prelude with private counters. Both runs use
# the *same* unmodified host executable from the baseline worktree.
shutil.copy(Path(__file__).with_name('timer.c'), 'out/diag90.c')
patch('build.sh', 'src/native/prelude.c "$@" -o out/ks-engine.new',
      'src/native/prelude.c out/diag90.c "$@" -o out/ks-engine.new')
patch('build.sh', '# Use the system HTTP/WebSocket implementation', 'exit 0\n# Use the system HTTP/WebSocket implementation')
core = 'src/es_core.goose'
patch(core, '// Value kinds.', '''extern fn diag_mark(code: i64);
extern fn diag_sampling() -> i64;
extern fn diag_units(code: i64, n: i64);
extern fn diag_value(i: i64) -> i64;
extern fn diag_reset();
// Value kinds.''')
# The private version primitive normally receives a boolean or no argument.
patch('src/ks_web.goose', '    if id == 1480 {', '''    if id == 1480 {
        if a0.k == VK_NUM { diag_mark(a0.n as! i64); return v_undef(), true; }''')
js = 'src/web/8-motion.js'
def js_time(k, line, count=1):
    patch(js, line, f'$.version({k}); {line} $.version(-{k});', count)
patch(js, 'K.motion = fresh => {\n  if (moving || !G.document) return;',
      'K.motion = fresh => {\n  if (moving || !G.document) return;\n  $.version(1);')
patch(js, 'finally { scopeMatches = null; moving = false; }',
      'finally { scopeMatches = null; moving = false; $.version(-1); }')
patch(js, 'K.motionNow = () => {', 'K.motionNow = () => {\n  $.version(2); $.version(8); $.version(-8);')
patch(js, '  K.motionSoon();\n};\n// Wake up when', '  K.motionSoon(); $.version(-2);\n};\n// Wake up when')
js_time(3, 'animSettle(a, st);\n      const sample = s && effectNow(s);\n      passPhase(a, sample);', 2)
js_time(4, 'const text = sampleInto(a, null, sample);', 2)
js_time(4, 'sampleInto(a, m, sample);')
js_time(5, """if (out) out.set(k, value);
    else text += (text ? ';' : '') + k + ':' + value +
      (a[MOTION].kind === 'transition' && transitionInset(k) ? ' !important' : '');""")
js_time(6, 'if (Array.isArray(box)) $.animate(box[0], text, box[1]);\n  else $.animate(box, text);')
js_time(7, 'let found = $.motion(fresh);')

# Scope 9 is the native part of $.animate, 10 its mutation notification.
place = 'src/ks_place.goose'
patch(place, '    if id == 1477 {', '''    if id == 1477 {
        diag_mark(9);
        if a1.k == VK_STR { diag_units(9, es.strs[a1.r].len); }''')
patch(place, '''        es.css_motion = true;
        if touch_node(es, n) { style_mark(es, n); }
        if reuse { es.raster_ver = es.dom_ver; }''', '''        es.css_motion = true;
        diag_mark(10);
        if touch_node(es, n) { style_mark(es, n); }
        diag_mark(-10);
        if reuse { es.raster_ver = es.dom_ver; }
        diag_mark(-9);''')
css = 'src/ks_css.goose'
patch(css, 'fn style_update(es: Es&) {\n    if es.style_ver == es.dom_ver { return; }',
      'fn style_update(es: Es&) {\n    if es.style_ver == es.dom_ver { return; }\n    diag_mark(11);')
patch(css, '            style_partial(es);\n            return;', '            diag_mark(20); style_partial(es); diag_mark(-20);\n            diag_mark(-11); return;')
patch(css, '\n}\n// Styles that may depend on the sizes of containers.', '\n    diag_mark(-11);\n}\n// Styles that may depend on the sizes of containers.')
patch(css, '''        let t = es.strs[over];
        css_decl_list(es, t.start, t.start + t.len);
        let dn = es.decls.len - m;''', '''        diag_mark(12);
        let t = es.strs[over];
        diag_mark(13);
        css_decl_list(es, t.start, t.start + t.len);
        diag_mark(-13);
        let dn = es.decls.len - m;
        diag_units(13, dn);''')
patch(css, '        es.over_dn = 0;\n        es.decls.resize(m);\n        style_fix(es, st, n);',
      '        es.over_dn = 0;\n        es.decls.resize(m);\n        style_fix(es, st, n);\n        diag_mark(-12);')
layout = 'src/ks_layout.goose'
patch(layout, '    let limit = es.realms[es.shown].layout_limit;', '    diag_mark(14);\n    let limit = es.realms[es.shown].layout_limit;')
patch(layout, '    if watching { damage_sample(es, false); }\n}\n// Retain the box tree', '    if watching { damage_sample(es, false); }\n    diag_mark(-14);\n}\n// Retain the box tree')
gc = 'src/es_gc.goose'
patch(gc, '    es.exc = v_undef();\n    gc_trace(es, v_undef());', '    diag_mark(15);\n    es.exc = v_undef();\n    gc_trace(es, v_undef());')
patch(gc, '    gc_dom(es);\n    return true;', '    gc_dom(es);\n    diag_mark(-15);\n    return true;')
patch(gc, 'fn gc_paused(es: Es&, request: Val) {', 'fn gc_paused(es: Es&, request: Val) {\n    diag_mark(16);')
patch(gc, '    es.collections += 1;\n}', '    es.collections += 1;\n    diag_mark(-16);\n}')
# Measure formatting and concatenation only inside sampleInto. Keep call
# counts and lengths of returned strings (UTF-16 units, not allocation bytes).
for k, fn, args, call in [(17,'number_text','n: f64, js: bool','n, js'),
                          (18,'str_concat','a: i64, b: i64','a, b'),
                          (19,'str_concat_num','a: i64, n: f64','a, n')]:
    sig = f'fn {fn}(es: Es&, {args}) -> i64 {{'
    patch(core, sig, sig + f'''
    if diag_sampling() == 0 {{ return timed_{fn}(es, {call}); }}
    diag_mark({k});
    let v = timed_{fn}(es, {call});
    diag_units({k}, es.strs[v].len);
    diag_mark(-{k});
    return v;
}}
fn timed_{fn}(es: Es&, {args}) -> i64 {{''')

# Snapshot only through an existing diagnostic reply, before and after
# the benchmark CPU interval. No additional command during the cast.
line = r'        out(es, ",\"embedderHeapUsedSize\":0,\"backingStorageSize\":"); out_int(es, buffers);'
patch('src/ks_engine.goose', line, line + r'''
        out(es, ",\"stage90\":[");
        for i in 103 {
            if i != 0 { out(es, ","); }
            out_int(es, diag_value(i));
        }
        out(es, "]");
        diag_reset();''')
bench = 'tools/bench-browser.mjs'
s = Path(bench).read_text()
pin = s[s.index('async function measureStream'):s.index('async function measureRows', s.index('async function measureStream'))]
line = "    if (cpu && workload !== 'startup') treeSample(pid, cpu);"
patch(bench, line, "    const warm = await page.send('Runtime.getHeapUsage');\n" + line)
line = '    const times = lane.stream ? measured() : measured;'
patch(bench, line, "    const end = await page.send('Runtime.getHeapUsage');\n" + line)
line = '    if (i && i <= runs) data.push(result);'
patch(bench, line, '''    assert.equal(result.callbacks, 180);
    assert(result.distinct >= 170 && result.cpuMs > 0);
    if (lane.kind === 'goose') {
      assert.equal(warm.stage90?.length, 103);
      assert.equal(end.stage90?.length, 103);
      assert.equal(end.stage90[0], 0, 'Unbalanced timer stack');
    }
    if (i && i <= runs) console.log('TRIAL90 ' + JSON.stringify({i,kind:lane.kind,...result,profile:end.stage90}));
''' + line)
assert pin in Path(bench).read_text()
Path('out/stages.json').write_text(json.dumps(names))
