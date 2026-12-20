"""Read the exact native array layout from a second, discarded compiler pass.
Only the normal engine's generated C gets the observer. Never link the layout pass.
"""
from pathlib import Path
import re, hashlib, json, sys, subprocess, tempfile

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
    core=checked('src/es_core.goose','dfeb18dbadac6035c6897fa573fd9640feeb87c8804e708caf5bc791df0033ed')
    src=checked('src/ks_engine.goose','90fbebfd8bd176d412a6a698e5961e245d52cd0296ac9fc7c74ad4e2d27f4c24')
    checked('src/es_gc.goose','d9ab58fab454153426f79e161ae01c94e86781311e2193c205580df2d04b5a13')
    core=core.split('root struct Es {')[1].split('\n}')[0]
    fields=re.findall(r'\b(\w+):\s*(dictionary|\w+\[>\.\.\])',re.sub(r'//[^\n]*','',core))
    assert len(set(x for x,y in fields))==len(fields)==579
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
    chunks=re.findall(r'g_label\d+:;\n(.*?)\ng_fn_d7f084e0221f\(',body,re.S)
    assert len(chunks)==len(fields)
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
            a=re.search(r'typedef struct \{g_t0 f0;(g_t\d+) f1;\} '+t+';',unit)[1]
            assert 'typedef GArray '+a+';' in unit and 'typedef int64_t g_t0;' in unit
            last=offset+32
        else:
            assert re.search(r'g_len_nn\(g_v\d+,3,-1,0\)',c)
            last=offset+24
        schema.append([name,typ,offset])
    offsets={n:o for n,t,o in schema}
    for n,o in dict(units=0,objs=176,nodes=4320,css_slot=6506,cssi=15581,ipix=16972).items():
        assert offsets[n]==o
    assert sum(t=='dictionary' for n,t,o in schema)==102
    print('Read',len(schema),'checked Es vector and dictionary layouts')
    return schema

def observe(d,compiler):
    schema=layout(compiler)
    Path('raw/fields.json').write_text(json.dumps(schema))
    table=','.join('{%d,%d}'%(o,t=='dictionary') for n,t,o in schema)
    heap=d/'unit-02.c'
    gc=d/'unit-08.c'
    s=heap.read_text()
    assert 'typedef GRef g_t1;' in s and 'typedef GRef g_t4;' in s
    assert r'g_v419=(GSlice){g_ref((void*)",\"cssSlotCount\":"),16};' in s
    assert 'GRef g_v422=g_v421+(uintptr_t)5636;' in s
    assert 'g_v186=g_fn_783fc7890571(g_base+0,g_v185);' in s
    assert 'g_v188=g_fn_458aeeca440e(g_base+0,g_v187);' in s
    hook='G_FN g_t5 g_fn_61b3616a2891(int64_t g_base,g_t1 g_l0,g_t0 g_l1,g_t3 g_l2,g_t3 g_l3) {'
    template=Path('tools/frame-93-counters.h').read_text()
    s=replace(s,hook,replace(template,'OWNER_LAYOUT',table)+'\n'+hook)
    s=replace(s,'g_label428:;\n}\n}else{\n{\ng_t1 g_v432=g_l0;', 'g_label428:;\nowner_emit(g_base,g_l0);\n}\n}else{\n{\ng_t1 g_v432=g_l0;')
    heap.write_text(s)
    t=gc.read_text()
    assert 'typedef GRef g_t1;' in t
    hook='G_FN g_t4 g_fn_458aeeca440e(int64_t g_base,g_t1 g_l0) {'
    a=t.index(hook)
    b=t.index('\nG_FN ',a+len(hook))
    body=t[a:b]
    assert 'GRef g_v122=g_v121+(uintptr_t)256;' in body and 'es\\137gc.goose' in body
    body=replace(body,hook,'extern int owner_begin(int64_t,GRef);\nextern void owner_end(int64_t,GRef,int);\n'+hook+'\nint owner_capture=owner_begin(g_base,g_l0);')
    body=replace(body,'return g_result;','if(owner_capture) owner_end(g_base,g_l0,g_result);\nreturn g_result;')
    gc.write_text(t[:a]+body+t[b:])

if __name__=='__main__':
    if len(sys.argv)==1: prepare()
    else: observe(Path(sys.argv[1]),sys.argv[2])
