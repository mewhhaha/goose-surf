"""Install counters only in a disposable checkout of the pinned engine."""
from pathlib import Path
here = Path(__file__).parent
def patch(file, old, new):
    p=Path(file)
    s=p.read_text()
    assert s.count(old)==1, (file,old,s.count(old))
    p.write_text(s.replace(old,new))

# Keep one unmodified ks-serve across all arms.
patch('build.sh', '# Use the system HTTP/WebSocket implementation',
      'exit 0\n# Use the system HTTP/WebSocket implementation')
core,vm,gc,engine = [f'src/{s}.goose' for s in ['es_core','es_vm','es_gc','ks_engine']]
patch(core,'// Objects and properties','// Objects and properties\n'+(here/'probes.txt').read_text())
for fresh, line in [(False, '        es.objs[id] = Obj { proto: proto as i32, cls: cls as! i8, owner_realm: owner };'),
                    (True,'    es.objs.push(Obj { proto: proto as i32, cls: cls as! i8, owner_realm: owner });')]:
    patch(core,line,line+f'\n    if slot90_sites {{ slot90_obj(es, id, cls, {str(fresh).lower()}); }}')
line='    es.props.push(Prop { key: key as i32, v: val_pack(v), flags: flags as u8 });'
patch(core,line,line+'\n    if slot90_sites { slot90_sources[slot90_current(es)*12+10] += 1; }')
for file,line,ident,t,kind in [
        (vm,'let env = env_new(es, outer_env, es.tmpls[t].nslots);','env','t',0),
        (vm,'env = env_new(es, env, code_operand(es, pc));','env','es.frames[fi].tmpl',1),
        (vm,'env = env_copy(es, env);','env','es.frames[fi].tmpl',2),
        (vm,'es.envs.push(Env { parent: (-2 - gk) as i32, start: slot as i32, len: 1 });','es.envs.len-1','-1',0),
        (core,'es.envs.push(Env { parent: parent as i32, start: start as i32, len: se.len });','id','-1',0)]:
    patch(file,line,line+f'\n    if slot90_sites {{ slot90_scope(es, {ident}, {t}, {kind}); }}')
patch(gc,'    es.exc = v_undef();\n    gc_trace(es, v_undef());','''    if slot90_on {
        slot90_snapshot(es, 20, 1);
        slot90_counters[30] += 1;
        slot90_counters[31] += gc_slots(es) - es.gc_next;
    }
    es.exc = v_undef();
    gc_trace(es, v_undef());
    if slot90_sites { slot90_liveness(es); }''')
patch(gc,'    gc_dom(es);\n    return true;', '''    gc_dom(es);
    if slot90_on { slot90_snapshot(es, 20, -1); slot90_env_base = es.envs.len; }
    return true;''')
# Map prelude template IDs to exact byte offsets at build time. The release
# snapshot intentionally elides those offsets. Never change the snapshot.
patch(engine,'        es.quiet_tmpls = es.tmpls.len;',r'''        es.quiet_tmpls = es.tmpls.len;
        if record_prelude {
            for t90 in es.quiet_tmpls {
                let v90 = es.tmpls[t90];
                out(es, "SITE90 "); out_int(es, t90 + 2); out(es, " ");
                out_int(es, v90.src_start - start); out(es, " ");
                out_int(es, v90.nslots); out(es, " "); out_int(es, v90.flags); out(es, "\n");
            }
            write_stderr(es.out[..]); es.out.clear();
        }''')
patch(engine,'if str_eq_ascii(es, m, "Runtime.getHeapUsage") { heap_report(es, id, false, false); return false; }',
      '''if str_eq_ascii(es, m, "Runtime.getHeapUsage") {
            slot90_request = param_true(es, param(es, msg, "params"), "detail90");
            heap_report(es, id, false, false); return false;
        }''')
line=r'        out(es, ",\"collections\":"); out_int(es, es.collections);'
patch(engine,line,line+r'''
        if !slot90_on {
            slot90_snapshot(es, 0, 1);
            slot90_env_base = es.envs.len;
            slot90_new = 0;
            slot90_sites = slot90_request;
            slot90_on = true;
        } else {
            slot90_snapshot(es, 10, 1);
            slot90_counters[48] = slot90_new;
            if slot90_sites {
                for j90 in slot90_env_base..es.envs.len { slot90_counters[49] += es.envs[j90].len; }
            }
            out(es, ",\"arenas90\":[");
            for i90 in 64 {
                if i90 > 0 { out(es, ","); }
                out_int(es, slot90_counters[i90]);
            }
            out(es, "],\"sites90\":[");
            var sep90 = false;
            if slot90_sites {
                for s90 in min(16384, es.quiet_tmpls+2) {
                    var any90: i64 = 0;
                    for j90 in 12 { any90 += slot90_sources[s90*12+j90]; }
                    if any90 == 0 { continue; }
                    if sep90 { out(es, ","); }
                    sep90 = true; out(es, "["); out_int(es, s90);
                    for j90 in 12 { out(es, ","); out_int(es, slot90_sources[s90*12+j90]); }
                    out(es, "]");
                }
            }
            out(es, "]");
            slot90_on = false;
            slot90_sites = false;
        }''')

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
patch(bench, line, """    console.log('SLOT90 ' + JSON.stringify({i,pid,arm:lane.arm,...result,before,after}));
    assert.equal(result.callbacks,180);
    assert(result.distinct >= 170 && result.cpuMs > 0 && after.collections > before.collections);
    if (lane.arm === 'control') assert.equal(after.arenas90,undefined);
    else {
      assert.equal(after.sites90.length > 0,lane.arm === 'detail');
      assert.equal(after.arenas90[63],0);
      assert.equal(after.arenas90[30],after.collections-before.collections);
    }
""" + line)
# Use each ordering once across six blocks, a single browser active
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
