"""Run only in the disposable Actions checkout of the pinned capture benchmark."""
from pathlib import Path
import shutil

def patch(file, old, new):
    p = Path(file)
    s = p.read_text()
    assert s.count(old) == 1, (file, old, s.count(old))
    p.write_text(s.replace(old, new))

shutil.copy(Path(__file__).with_name('timer.c'), 'out/gc90-clock.c')
patch('build.sh', 'src/native/prelude.c "$@" -o out/ks-engine.new',
      'src/native/prelude.c out/gc90-clock.c "$@" -o out/ks-engine.new')
# Both arms use the common original host and identical original web assets.
patch('build.sh', '# Use the system HTTP/WebSocket implementation',
      'exit 0\n# Use the system HTTP/WebSocket implementation')
gc = 'src/es_gc.goose'
patch(gc, 'import es_lib;','''import es_lib;

extern fn gc90_now() -> i64;
extern fn gc90_calibration() -> i64;
var gc90_detail: bool = false;
var gc90_seen: bool = false;
var gc90_data: i64[12] = [0; 12];
var gc90_count: i64[1024] = [0; 1024];
var gc90_ns: i64[1024] = [0; 1024];
var gc90_pending: i64 = 0;

// Record simultaneous reasons only after the existing idle checks decide
// to collect. gc_reclaim consumes the mask after its own guard succeeds.
fn gc90_causes(es: const Es&, used: i64, text_limit: i64) -> i64 {
    var m: i64 = 0;
    if es.gc_finish { m += 1; }
    if es.inline_next <= 0 { m += 2; }
    if gc_frames_due(es) { m += 4; }
    if es.gc_text_size >= text_limit { m += 8; }
    if !es.gc_host && es.units.len >= es.gc_units_at + 1048576 { m += 16; }
    if es.bytes.len >= es.gc_byte_next { m += 32; }
    if es.ipix.len >= es.gc_pixel_next { m += 64; }
    if es.scripts.len >= es.gc_script_next { m += 128; }
    if es.nodes.len >= es.gc_node_next { m += 256; }
    if used >= es.gc_next && (es.gc_bytes_min <= 0 || gc_slot_bytes(es) >= es.gc_bytes_min) { m += 512; }
    return m;
}''')
patch(gc, '    let _collected = gc_collect(es);', '''    if gc90_detail { gc90_pending = gc90_causes(es, used, text_limit); }
    let _collected = gc_collect(es);
    if gc90_detail { gc90_pending = 0; }''')
# Same successful gc_reclaim region as the prior motion profile. The
# aggregate arm makes exactly two clock reads and no per-effect calls.
patch(gc, '    es.exc = v_undef();\n    gc_trace(es, v_undef());', '''    if gc90_detail {
        gc90_data[9] += es.gc_text_size;
        gc90_data[10] += es.gc_candidates.len;
        gc90_data[11] += es.units.len;
    }
    let gc90_start = gc90_now();
    es.exc = v_undef();
    gc_trace(es, v_undef());
    if gc90_detail { gc90_data[2] += gc90_now() - gc90_start; }''')
patch(gc, '    gc_declarations(es);\n    gc_text(es);', '''    gc_declarations(es);
    if gc90_detail { gc90_data[3] += gc90_now() - gc90_start; }
    gc_text(es);
    if gc90_detail { gc90_data[4] += gc90_now() - gc90_start; }''')
patch(gc, '    gc_scopes(es);\n    gc_sweep(es);\n    gc_dom(es);\n    return true;', '''    gc_scopes(es);
    if gc90_detail { gc90_data[5] += gc90_now() - gc90_start; }
    gc_sweep(es);
    if gc90_detail { gc90_data[6] += gc90_now() - gc90_start; }
    gc_dom(es);
    let gc90_elapsed = gc90_now() - gc90_start;
    gc90_data[0] += 1;
    gc90_data[1] += gc90_elapsed;
    if gc90_detail {
        gc90_count[gc90_pending] += 1;
        gc90_ns[gc90_pending] += gc90_elapsed;
    }
    return true;''')
# Nested part of gc_text after candidate checks and storage sharing.
patch(gc, '    // Compaction closes all growable strings, even without a sharing',
      '    let gc90_begin = if gc90_detail { gc90_now() } else { 0 };\n    // Compaction closes all growable strings, even without a sharing')
patch(gc, '    es.gc_candidates.resize(keep);\n    es.gc_text_size = 0;', '''    es.gc_candidates.resize(keep);
    es.gc_text_size = 0;
    if gc90_detail {
        gc90_data[7] += gc90_now() - gc90_begin;
        gc90_data[8] += 1;
    }''')

engine = 'src/ks_engine.goose'
patch(engine, 'if str_eq_ascii(es, m, "Runtime.getHeapUsage") { heap_report(es, id, false, false); return false; }',
      '''if str_eq_ascii(es, m, "Runtime.getHeapUsage") {
            gc90_detail = param_true(es, param(es, msg, "params"), "detail90");
            heap_report(es, id, false, false); return false;
        }''')
line = r'        out(es, ",\"collections\":"); out_int(es, es.collections);'
patch(engine, line, line + r'''
        out(es, ",\"gc90\":[");
        for i in 12 {
            if i > 0 { out(es, ","); }
            out_int(es, gc90_data[i]);
        }
        out(es, "],\"detail90\":"); out_int(es, if gc90_detail { 1 } else { 0 });
        out(es, ",\"reasons90\":[");
        var sep90 = false;
        if gc90_detail {
            for m90 in 1024 {
                if gc90_count[m90] == 0 { continue; }
                if sep90 { out(es, ","); }
                sep90 = true;
                out(es, "["); out_int(es, m90);
                out(es, ","); out_int(es, gc90_count[m90]);
                out(es, ","); out_int(es, gc90_ns[m90]); out(es, "]");
            }
        }
        out(es, "],\"clock90\":"); out_int(es, if gc90_seen { gc90_calibration() } else { 0 });
        gc90_seen = true;''')

bench = 'tools/bench-browser.mjs'
s = Path(bench).read_text()
pin = s[s.index('async function measureStream'):s.index('async function measureRows', s.index('async function measureStream'))]
patch(bench, '        events, send:call,', '''        events, send:call,
        memory:()=>send('Kitesurf.getMemoryStats',{targetId}),''')
line = "    if (cpu && workload !== 'startup') treeSample(pid, cpu);"
patch(bench, line, """    await page.send('Runtime.getHeapUsage', {detail90:lane.arm === 'detail'});
    const before = await page.memory();
""" + line)
line = '    const times = lane.stream ? measured() : measured;'
patch(bench, line, '    const after = await page.memory();\n' + line)
line = '    if (i && i <= runs) data.push(result);'
patch(bench, line, """    console.log('GC90 ' + JSON.stringify({i,pid,arm:lane.arm,...result,before,after}));
    assert.equal(result.callbacks,180);
    assert(result.distinct >= 170 && result.cpuMs > 0 && after.collections > before.collections);
    if (lane.arm === 'control') assert.equal(after.gc90,undefined);
    else {
      assert.equal(after.detail90,Number(lane.arm === 'detail'));
      assert.equal(after.gc90[0]-before.gc90[0],after.collections-before.collections);
    }
""" + line)
# Use every ordering twice across twelve pairs, a single browser active
# at once, and a fresh host, engine, page and CDP session per sample.
patch(bench, '  } else await runWarm(kinds);', """  } else {
    assert.equal(workload,'stream');
    assert.equal(target,'paired');
    const orders = ['cad','adc','dca','dac','acd','cda'];
    const arms = {c:'control',a:'aggregate',d:'detail'};
    for (let i = 0; i <= runs; i++) {
      const order = i ? orders[(i - 1) % orders.length] : 'cad';
      for (const key of order) {
        try {
          const lane = await launch(key === 'c' ? 'baseline' : 'goose');
          lane.arm = arms[key];
          await measure(lane,i);
        } finally { await close.pop()(); }
      }
    }
  }""")
assert pin in Path(bench).read_text()
