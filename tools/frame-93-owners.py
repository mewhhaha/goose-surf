"""Read the exact native array layout from a second, discarded compiler pass.
Only the normal engine's generated C gets the observer. Never link the layout pass.
"""
from pathlib import Path
import os, re, hashlib, json, sys, subprocess, tempfile

def checked(path, expected):
    raw=Path(path).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==expected,path
    return raw.decode()

def replace(src,a,b):
    assert src.count(a)==1,a
    return src.replace(a,b)

def prepare():
    src=checked('build.sh','c0ce2ad50a348acb88bbf87aa95a946d80ed27a6492c495eea1cfcef9c8ee6cb')
    check='  cd "$dir"'
    src=replace(src,check,'''  if [[ "$binary" == ks-engine ]]; then
    python3 -B tools/frame-93-owners.py "$dir" "toolchain/$goose/bin/goosew"
  fi
'''+check)
    Path('frame-owner-build.sh').write_text(src)

def layout(compiler):
    core=checked('src/es_core.goose',{
        'base':'ba4c78dcd310d7c85945b89aef55305f8dadd63f2fc08e6f9e4a69ef60651785',
        'fix':'ba4c78dcd310d7c85945b89aef55305f8dadd63f2fc08e6f9e4a69ef60651785'
    }[os.environ['REV']])
    src=checked('src/ks_engine.goose','90fbebfd8bd176d412a6a698e5961e245d52cd0296ac9fc7c74ad4e2d27f4c24')
    checked('src/es_gc.goose','d9ab58fab454153426f79e161ae01c94e86781311e2193c205580df2d04b5a13')
    core=core.split('root struct Es {')[1].split('\n}')[0]
    fields=re.findall(r'\b(\w+):\s*(dictionary|\w+\[>\.\.\])',re.sub(r'//[^\n]*','',core))
    assert len(set(x for x,y in fields))==len(fields)==580
    calls=['out_int(es, es.'+k+('.count' if t=='dictionary' else '.len')+');' for k,t in fields]
    key='out_int(es, es.css_slot.count);'
    fragment='out(es, "OWNER_BEGIN");\n'+'\n'.join(calls)+'\nout(es, "OWNER_END");'
    tmp=Path('src/frame-owner-layout.goose')
    with tempfile.TemporaryDirectory() as d:
        with tmp.open('x') as f: f.write(replace(src,key,key+'\n'+fragment))
        try:
            subprocess.run([compiler,str(tmp),'--target','native','-O2','--stack-reserve','64G',
                            '--c-split-dir',d,'--c-units','12','-o',d+'/ks-engine.c'],check=True)
        finally:
            tmp.unlink()
        unit,=[u for u in (p.read_text() for p in Path(d).glob('unit-*.c')) if r'OWNER\137BEGIN' in u]
    body=unit.split(r'OWNER\137BEGIN')[1].split(r'OWNER\137END')[0]
    chunks=re.findall(r'g_label\d+:;\n(.*?)\ng_fn_[0-9a-f]{12}\(',body,re.S)
    assert len(chunks)==len(fields),(len(chunks),len(fields))
    schema=[]
    last=0
    for (name,typ),c in zip(fields,chunks):
        offsets=re.findall(r'\+\(uintptr_t\)(\d+);',c)
        assert len(offsets)==(0 if name=='units' else 1)
        offset=int(offsets[0]) if offsets else 0
        assert last<=offset
        if typ=='dictionary':
            # Packed native dictionary has a signed count followed by a slot vector.
            t=re.search(r'const (g_t\d+)\*\)g_ptr\(g_v\d+\)\)->f0;',c)[1]
            i,a=re.search(r'typedef struct \{(g_t\d+) f0;(g_t\d+) f1;\} '+t+';',unit).groups()
            assert 'typedef GArray '+a+';' in unit and 'typedef int64_t '+i+';' in unit
            last=offset+32
        else:
            assert re.search(r'g_len_nn\(g_v\d+,3,-1,0\)',c)
            last=offset+24
        schema.append([name,typ,offset])
    offsets={n:o for n,t,o in schema}
    for n,o in dict(units=0,objs=176,nodes=4320,css_slot=6506,cssi=15605,ipix=16996).items():
        assert offsets[n]==o
    assert sum(t=='dictionary' for n,t,o in schema)==102
    print('Read',len(schema),'checked Es vector and dictionary layouts')
    return schema

def observe(d,compiler):
    schema=layout(compiler)
    Path('raw/fields.json').write_text(json.dumps(schema))
    table=','.join('{%d,%d}'%(o,t=='dictionary') for n,t,o in schema)
    def unique_unit(pattern):
        candidates=[(p,t) for p in d.glob('unit-*.c') if re.search(pattern,t:=p.read_text())]
        assert len(candidates)==1,pattern
        return candidates[0]
    heap,s=unique_unit('cssSlotCount')
    assert r'g_v419=(GSlice){g_ref((void*)",\"cssSlotCount\":"),16};' in s
    assert 'GRef g_v422=g_v421+(uintptr_t)5636;' in s
    _,handle=unique_unit('Kitesurf.boaForceCollect')
    probe=handle.split('"Kitesurf.boaForceCollect"')[1].split('"Cannot collect while running script"')[0]
    used=re.search(r'g_v186=(g_fn_[a-f0-9]{12})\(g_base\+0,g_v185\);',probe)[1]
    collect=re.search(r'g_v188=(g_fn_[a-f0-9]{12})\(g_base\+0,g_v187\);',probe)[1]
    usedsig=re.search(r'G_FN (g_t\d+) '+used+r'\(int64_t g_base,(g_t\d+) g_l0\);',s)
    assert 'typedef int64_t '+usedsig[1]+';' in s and 'typedef GRef '+usedsig[2]+';' in s
    hook=s[:s.index('cssSlotCount')].rsplit('\nG_FN ',1)[1].split('\n')[0]
    root=re.fullmatch(r'g_t\d+ g_fn_[a-f0-9]{12}\(int64_t g_base,(g_t\d+) g_l0,g_t\d+ g_l1,g_t\d+ g_l2,g_t\d+ g_l3\) \{',hook)[1]
    assert 'typedef GRef '+root+';' in s
    hook='G_FN '+hook
    template=replace(Path('tools/frame-93-counters.h').read_text(),'OWNER_USED',used)
    s=replace(s,hook,replace(template,'OWNER_LAYOUT',table)+'\n'+hook)
    end='g_label428:;\n}\n}else{\n{\n'+root+' g_v432=g_l0;'
    s=replace(s,end,end.replace('g_label428:;', 'g_label428:;\nowner_emit(g_base,g_l0);'))
    heap.write_text(s)
    pattern=r'G_FN g_t\d+ '+collect+r'\(int64_t g_base,(g_t\d+) g_l0\) \{'
    gc,t=unique_unit(pattern)
    signature=re.search(pattern,t)
    assert 'typedef GRef '+signature[1]+';' in t
    hook=signature[0]
    a=t.index(hook)
    b=t.index('\nG_FN ',a+len(hook))
    body=t[a:b]
    assert 'GRef g_v122=g_v121+(uintptr_t)256;' in body and 'es\\137gc.goose' in body
    reclaim=re.search(r'g_v27=(g_fn_[a-f0-9]{12})\(g_base\+0,g_v26\);',body)[1]
    # A generated unit may hold both functions or only one, depending on
    # source path. Resolve by the exact target of the gc_collect call.
    rp=r'G_FN (g_t\d+) '+reclaim+r'\(int64_t g_base,(g_t\d+) g_l0\) \{'
    unit,u=unique_unit(rp)
    rm=re.search(rp,u)
    assert 'typedef GRef '+rm[2]+';' in u and 'typedef uint8_t '+rm[1]+';' in u
    assert 'typedef uint8_t '+re.search(r'G_FN (g_t\d+)',body)[1]+';' in t
    target=u[rm.start():u.index('\nG_FN ',rm.end())]
    print('Collector units',heap.name,gc.name,unit.name)
    assert 'g_v203=g_v202+(uintptr_t)1959;' in target
    limit=re.search(r'(g_t\d+) g_v212=\(\1\)UINT64_C\(128\);',target)[1]
    assert 'typedef int64_t '+limit+';' in u
    call=re.search(r'g_fn_[a-f0-9]{12}\(g_base\+0,g_v206\);',target)[0]
    # Time the shared gc_reclaim implementation. Bracket the ordinary
    # gc_collect caller separately, including weight, trim and budget.
    timed=replace(target,call,'extern int64_t owner_clock(void); extern void owner_packed(int64_t);\nint64_t pack_t=owner_clock();\n'+call+'\nowner_packed(pack_t);')
    timed=replace(timed,rm[0],rm[0]+'\nextern int64_t owner_start(void); extern void owner_finish(int64_t);\nint64_t owner_t=owner_start();')
    timed=replace(timed,'return g_result;','if(g_result) owner_finish(owner_t);\nreturn g_result;')
    unit.write_text(replace(u,target,timed))
    begin='extern void owner_outer_begin(void); extern void owner_outer_end(void); owner_outer_begin();\n'
    end='\nowner_outer_end();'
    framed=replace(body,hook,hook+'\n'+begin)
    framed=replace(framed,'return g_result;',end+'\nreturn g_result;')
    gc.write_text(replace(gc.read_text(),body,framed))
    # Identify the gc_idle inline site in any split unit via the initial
    # budget increase, call to gc_reclaim, scratch reset and collections++.
    sites=0
    for p in d.glob('unit-*.c'):
        u=p.read_text()
        for m in re.finditer(r'g_v\d+='+reclaim+r'\(g_base\+\d+,g_v\d+\);',u):
            start=u.rindex('G_FN ',0,m.start())
            pre=u[start:m.start()]
            post=u[m.end():u.index('\nG_FN ',m.end())]
            if 'UINT64_C(8192);' not in pre or 'es\\137gc.goose",1663);' not in post:continue
            prefix=pre.rsplit('UINT64_C(8192);',1)[1]
            enter=re.search(r'\n}\n}else\{\n}\n(g_t\d+ g_v\d+=\{0\};\ng_t\d+ g_v\d+=g_l\d+;)',prefix)
            leave=re.search(r'GRef (g_v\d+)=g_v\d+\+\(uintptr_t\)256;\n[^\n]+\n[^\n]+UINT64_C\(1\);\n[^\n]+\n(g_store_nn_\d+\(\1,g_v\d+\);)',post)
            if not enter or not leave: continue
            assert sites==0
            f=u[start:m.end()]+post
            out=replace(f,enter[1],begin+enter[1])
            out=replace(out,leave[2],leave[2]+end)
            p.write_text(replace(u,f,out))
            sites+=1
    print('Ordinary inline outer timers',sites)
    import runpy
    runpy.run_path('tools/phase-93.py')['instrument_engine'](d)

if __name__=='__main__':
    if len(sys.argv)==1: prepare()
    else: observe(Path(sys.argv[1]),sys.argv[2])
