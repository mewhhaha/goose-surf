"""Generate disposable probe engine and post-capture arrival export."""
from pathlib import Path
import json, shutil
here=Path(__file__).parent
stages=json.loads((here/'stages.json').read_text())
def patch(f,old,new):
    p=Path(f); s=p.read_text()
    assert s.count(old)==1,(f,old,s.count(old))
    p.write_text(s.replace(old,new))
def before(f,key,line): patch(f,key,line+'\n'+key)
def after(f,key,line): patch(f,key,key+'\n'+line)
def mark(i): return f'    if residual_detail {{ residual_edge(es, {i}); }}'
Path('out').mkdir(exist_ok=True)
shutil.copy(here/'timing.c','out/residual.c')
patch('build.sh','src/native/prelude.c "$@" -o out/ks-engine.new',
      'src/native/prelude.c out/residual.c "$@" -o out/ks-engine.new')
before('build.sh','# Use the system HTTP/WebSocket implementation','exit 0')
core,vm,gc,engine,paint,css,layout,place=[f'src/{s}.goose' for s in
    ('es_core','es_vm','es_gc','ks_engine','ks_paint','ks_css','ks_layout','ks_place')]
before(core,'// Objects and properties','''extern fn res90_init(seed: i64);
extern fn res90_capture();
extern fn res90_end() -> i64;
extern fn res90_edge(id: i64, slots: i64);
extern fn res90_get(i: i64) -> i64;
var residual_on: bool = false;
var residual_detail: bool = false;
var residual_requested: bool = false;
var residual_seed: i64 = 0;
var residual_id: i64[9000] = [0; 9000];
fn residual_edge(es: const Es&, id: i64) {
    res90_edge(id, es.objs.len + es.props.len + es.els.len + es.env_vals.len + es.mapents.len + es.maptabs.len);
}
''')
# Entry before environment creation. Selected prelude functions return normally.
# Check their exact byte offsets and names from the new build before use.
before(vm,'    let env = env_new(es, outer_env, es.tmpls[t].nslots);',
       '    if residual_detail && t >= 0 && t < 9000 && residual_id[t] != 0 { residual_edge(es, residual_id[t]); }')
before(vm,'    es.fp -= 1;\n    return true, f_stop;',
       '    if residual_detail && f_tmpl >= 0 && f_tmpl < 9000 && residual_id[f_tmpl] != 0 { residual_edge(es, -residual_id[f_tmpl]); }')
before(gc,'    es.exc = v_undef();\n    gc_trace(es, v_undef());',
       '    if residual_on { residual_edge(es, 1); }')
after(gc,'    es.gc_started = true;\n    gc_budget(es);\n    es.collections += 1;',
      '    if residual_on { residual_edge(es, -1); }')
before(paint,'    es.profile_canvas_paint = repaint_profile;',mark(2))
before(paint,'    let painted = if profile { page_ticks(es) } else { 0 };',mark(-2)+'\n'+mark(3))
before(paint,'    let encoded = if profile { page_ticks(es) } else { 0 };',
       mark(-3)+'\n    if residual_on { res90_capture(); }')
after(css,'fn style_update(es: Es&) {\n    if es.style_ver == es.dom_ver { return; }',mark(4))
patch(css,'            style_partial(es);\n            return;',
      mark(5)+'\n            style_partial(es);\n'+mark(-5)+'\n'+mark(-4)+'\n            return;')
before(css,'}\n// Styles that may depend on the sizes of containers.',mark(-4))
before(layout,'    let limit = es.realms[es.shown].layout_limit;',mark(6))
after(layout,'    if watching { damage_sample(es, false); }',mark(-6))
after(place,'    if id == 1477 {',mark(21))
after(place,'        if touch_node(es, n) { style_mark(es, n); }\n        if reuse { es.raster_ver = es.dom_ver; }',mark(-21))
patch(css,'''        let t = es.strs[over];
        css_decl_list(es, t.start, t.start + t.len);
        let dn = es.decls.len - m;''',mark(22)+'''
        let t = es.strs[over];
'''+mark(23)+'''
        css_decl_list(es, t.start, t.start + t.len);
'''+mark(-23)+'''
        let dn = es.decls.len - m;''')
after(css,'        es.over_dn = 0;\n        es.decls.resize(m);\n        style_fix(es, st, n);',mark(-22))
src=Path(place).read_text()
part=src[src.index('        // motion():'):src.index('    if id == 1478 {')]
assert part.count('return ')==3
patch(place,part,mark(25)+'\n'+part.replace('return ',mark(-25).strip()+' return '))
after(engine,'        es.quiet_tmpls = es.tmpls.len;',r'''        if record_prelude {
            for tr in es.quiet_tmpls {
                out(es, "RESITE "); out_int(es, tr); out(es, " ");
                out_int(es, es.tmpls[tr].src_start - start); out(es, "\n");
            }
            write_stderr(es.out[..]); es.out.clear();
        }''')
patch(engine,'if str_eq_ascii(es, m, "Runtime.getHeapUsage") { heap_report(es, id, false, false); return false; }',
      '''if str_eq_ascii(es, m, "Runtime.getHeapUsage") {
            residual_requested = param_true(es, param(es, msg, "params"), "detail90");
            residual_seed = param_num(es, param(es, msg, "params"), "seed90", 0.0) as! i64;
            heap_report(es, id, false, false); return false;
        }''')
table='\n'.join(f'            residual_id[{t}] = {i};' for i,(label,t) in stages.items() if t)
after(engine,r'        out(es, ",\"collections\":"); out_int(es, es.collections);',r'''        if !residual_on {
'''+table+r'''
            residual_detail = residual_requested;
            residual_on = true;
            res90_init(residual_seed);
        } else {
            residual_on = false;
            residual_detail = false;
            let count90 = res90_end() + 156;
            out(es, ",\"trace90\":[");
            for j90 in count90 {
                if j90 != 0 { out(es, ","); }
                out_int(es, res90_get(j90));
            }
            out(es, "]");
        }''')
bench='tools/bench-browser.mjs'
s=Path(bench).read_text()
pin=s[s.index('async function measureStream'):s.index('function verifyStream(')]
after(bench,'        events, send:call,',"        memory:()=>send('Kitesurf.getMemoryStats',{targetId}),")
# Only export existing validated arrival timestamps after decoding completes.
before(bench,'  return {callbacks:count, repeatedTime, distinct:arrivals.length, deliveredFps:(arrivals.length-1)*1000/span,',
       '  captured90=arrivals;')
before(bench,'function verifyStream(samples, timeline, count) {','''let captured90;
function sync90() {
  let best=Infinity,offset;
  for(let k=0;k<16;k++) {
    const a=performance.now(),mono=Number(process.hrtime.bigint())/1e6,b=performance.now();
    if(b-a<best){best=b-a;offset=mono-(a+b)/2;}
  }
  return {best,offset};
}''')
before(bench,"    if (cpu && workload !== 'startup') treeSample(pid, cpu);","""    await page.send('Runtime.getHeapUsage', {detail90:lane.arm==='detail',seed90:i});
    const before=await page.memory(), sync=sync90();""")
before(bench,'    const times = lane.stream ? measured() : measured;',"""    const check=sync90(),after=await page.memory();""")
before(bench,'    if (i && i <= runs) data.push(result);',"""    console.log('RES90 '+JSON.stringify({i,pid,arm:lane.arm,sync,check,...result,before,after,arrivals:captured90}));
    assert.equal(result.callbacks,180);
    assert(result.distinct>=170 && result.distinct<=180 && result.cpuMs>0);
    assert.equal(captured90.length,result.distinct);
    assert(Math.abs(sync.offset-check.offset)<0.05);
    if(lane.arm==='control') assert.equal(after.trace90,undefined);
    else {
      const a=after.trace90;
      assert.equal(a[1],0,'unbalanced probe');
      assert.equal(a[2],0,'counter overflow');
      assert.equal(a[6],after.collections-before.collections,'collection outside trace');
      assert.equal(a[8*6]>0,lane.arm==='detail');
    }""")
patch(bench,'  } else await runWarm(kinds);',"""  } else {
    assert.equal(workload,'stream'); assert.equal(target,'paired');
    const orders=['cad','adc','dca','dac','acd','cda'];
    for(let i=0;i<=runs;i++) {
      for(const key of orders[i?(i-1)%6:0]) {
        try {
          const lane=await launch(key==='c'?'baseline':'goose');
          lane.arm=({c:'control',a:'events',d:'detail'})[key];
          await measure(lane,i);
        } finally { await close.pop()(); }
      }
    }
  }""")
assert pin in Path(bench).read_text()
