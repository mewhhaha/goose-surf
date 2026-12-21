"""Read the exact native array layout from a second, discarded compiler pass.
The observer is linked in a separate throwaway host. The stock host, engine and host assets are unchanged.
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

def layout(compiler):
    core=checked('src/es_core.goose','ba4c78dcd310d7c85945b89aef55305f8dadd63f2fc08e6f9e4a69ef60651785')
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
    assert sum(t=="dictionary" for n,t,o in schema)==102
    print('Read',len(schema),'checked Es vector and dictionary layouts')
    return schema

here=Path(__file__).resolve().parent
def prepare():
    s=checked('build.sh','c0ce2ad50a348acb88bbf87aa95a946d80ed27a6492c495eea1cfcef9c8ee6cb')
    h=checked('src/ks_host.goose','92892749cdce734f18100251d5fd02e19894c4b1c944a4580bffecb43ffcbb6c')
    e=checked('src/ks_engine.goose','90fbebfd8bd176d412a6a698e5961e245d52cd0296ac9fc7c74ad4e2d27f4c24')
    aux=e[e.index('fn heap_slots'):e.index('fn heap_report')]+(here/'idle.inc').read_text()
    tmp=replace(h,'fn main() {',aux+'\nfn main() {')
    tmp=replace(tmp,'        gc_idle(es);','''        gc_idle(es);
        let marker = check93();
        if marker > 0 { sample93(es, marker); }''')
    with Path('src/observe_worker.goose').open('x') as f: f.write(tmp)
    s=replace(s,'  cd "$dir"','''  if [[ "$source" == observe_worker ]]; then
    python3 ../tools/worker93/observe.py "$dir" "toolchain/$goose/bin/goosew"
  fi
  cd "$dir"''')
    # Reuse embedded controller, engine and assets. Leave stock host as ks-serve.
    s=replace(s,'rm -f "out/$binary.o" out/ks-prelude.h out/ks-prelude.raw','rm -f "out/$binary.o" out/ks-prelude.raw')
    a='    embed_program ks-serve host --record-host --embed-host link_host'
    s=replace(s,a,a+'''
    test -s out/ks-prelude.h
    sha256sum out/ks-engine out/ks-serve out/assets/host.seal > raw/production.sha256
    compile_native observe_worker ks-serve "${host_cc[@]}"
    link_host -DKS_PRELUDE_EMBEDDED -Iout
    mv out/ks-serve.new out/ks-observed
    sha256sum -c raw/production.sha256''')
    Path('worker-build.sh').write_text(s)

def insert(d,compiler):
    schema=layout(compiler)
    Path('raw/fields.json').write_text(json.dumps(schema))
    table=','.join('{%d,%d}'%(o,t=='dictionary') for n,t,o in schema)
    p,=[p for p in d.glob('unit-*.c') if 'G_ASM_SYM("report93")' in p.read_text()]
    src=p.read_text()
    assert 'typedef GRef g_t8;' in src
    assert len(re.findall(r'g_fn_bdf913aadc75\(g_base\+',src))==2
    # es.gc_text_size is the last field read on both the inlined and ordinary paths.
    for val,ref in [(271,272),(6759,6760)]:
        key=f'GRef g_v{ref}=g_v{val}+(uintptr_t)362;'
        assert f'g_t8 g_v{val}=' in src
        src=replace(src,key,key+f'\nworker93_root=g_ptr(g_v{val});')
    hook='#define g_ext_3c90f9f261d5 check93'
    hdr=replace((here/'resident.h').read_text(),'WORKER_LAYOUT',table)
    src=replace(src,'#ifdef GOOSE_C_HEADERS\n'+hook,hdr+'\n#ifdef GOOSE_C_HEADERS\n'+hook)
    p.write_text(src)
if len(sys.argv)==1:prepare()
else:insert(Path(sys.argv[1]),sys.argv[2])
