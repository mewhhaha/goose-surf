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
        'fix':'be5848b1f50bd12d01f8f9313b868053d4a787eb8fb8637e9d3f7de1a2261c91'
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
    probe=s.split('"Kitesurf.boaForceCollect"')[1].split('"Cannot collect while running script"')[0]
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
    pattern=r'G_FN g_t\d+ '+collect+r'\(int64_t g_base,(g_t\d+) g_l0\) \{'
    gc,t=unique_unit(pattern)
    signature=re.search(pattern,t)
    assert 'typedef GRef '+signature[1]+';' in t and heap!=gc
    hook=signature[0]
    a=t.index(hook)
    b=t.index('\nG_FN ',a+len(hook))
    body=t[a:b]
    assert 'GRef g_v122=g_v121+(uintptr_t)256;' in body and 'es\\137gc.goose' in body
    reclaim=re.search(r'g_v27=(g_fn_[a-f0-9]{12})\(g_base\+0,g_v26\);',body)[1]
    rm=re.search(r'G_FN g_t\d+ '+reclaim+r'\(int64_t g_base,g_t\d+ g_l0\) \{',t)
    target=t[rm.start():t.index('\nG_FN ',rm.end())]
    assert 'g_v203=g_v202+(uintptr_t)1959;' in target and 'g_v212=(g_t2)UINT64_C(128);' in target
    call=re.search(r'g_fn_[a-f0-9]{12}\(g_base\+0,g_v206\);',target)[0]
    # In the pinned compiler, ks_engine's ordinary gc_idle call inlines
    # gc_collect. Time from the first weight calculation to collections++.
    # The explicit CDP path is separate and never called by the keeper trial.
    enter='g_t4 g_v6403={0};\ng_t1 g_v6404=g_l70;'
    leave='g_store_nn_3(g_v6615,g_v6618);'
    local=s[s.index(enter):s.index(leave)]
    assert 'g_v6476='+reclaim+'(g_base+584,g_v6475);' in local and 'g_v6615=g_v6614+(uintptr_t)256;' in local
    assert 'g_v6609=g_fn_7ba0091e3eb5(g_base+584);' in local and 'g_fn_d66a1a17880c(g_base+584,g_v6613);' in local
    s=replace(s,enter,'extern int64_t owner_start(void); extern void owner_finish(int64_t); int64_t owner_t=owner_start();\n'+enter)
    s=replace(s,leave,leave+'\nowner_finish(owner_t);')
    heap.write_text(s)
    timed=replace(target,call,'extern int64_t owner_clock(void); extern void owner_packed(int64_t);\nint64_t pack_t=owner_clock();\n'+call+'\nowner_packed(pack_t);')
    gc.write_text(replace(t,target,timed))

if __name__=='__main__':
    if len(sys.argv)==1: prepare()
    else: observe(Path(sys.argv[1]),sys.argv[2])
