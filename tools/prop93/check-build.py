"""Add lookup checks to a second native host only. Use the normal toolchain and assets."""
from pathlib import Path
import sys,hashlib
here=Path(__file__).resolve().parent
def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()
def replace(s,old,new):
    assert s.count(old)==1,old
    return s.replace(old,new)
path=Path('src/es_gc.goose')
version=sha(path)
old='d9ab58fab454153426f79e161ae01c94e86781311e2193c205580df2d04b5a13'
new='93050451aa6835e3b68e75b9e182e717e925c066a1cfc0bb3ff6456e705f772c'
assert version in (old,new)
if sys.argv[1]=='prepare':
    f=Path('build.sh')
    assert sha(f)=='c0ce2ad50a348acb88bbf87aa95a946d80ed27a6492c495eea1cfcef9c8ee6cb'
    s=replace(f.read_text(),'rm -f "out/$binary.o" out/ks-prelude.h out/ks-prelude.raw','rm -f "out/$binary.o" out/ks-prelude.raw')
    k='    embed_program ks-serve host --record-host --embed-host link_host'
    s=replace(s,k,k+'''
    test -s out/ks-prelude.h
    sha256sum out/ks-engine out/ks-serve out/assets/host.seal > raw/sha256
    python3 ../tools/prop93/check-build.py checks
    compile_native observe_worker ks-serve "${host_cc[@]}"
    link_host -DKS_PRELUDE_EMBEDDED -Iout ../tools/prop93/count.c
    mv out/ks-serve.new out/ks-observed
    cp out/original.gc src/es_gc.goose
    python3 ../tools/prop93/time.py
    compile_native ks_host ks-serve "${host_cc[@]}"
    link_host -DKS_PRELUDE_EMBEDDED -Iout
    mv out/ks-serve.new out/ks-timed
    cp out/es_core.goose.orig src/es_core.goose
    cp out/es_gc.goose.orig src/es_gc.goose
    cp out/host.c.orig src/native/host.c
    sha256sum -c raw/sha256''')
    Path('prop-build.sh').write_text(s)
elif sys.argv[1]=='checks':
    h=Path('src/ks_host.goose')
    assert sha(h)=='92892749cdce734f18100251d5fd02e19894c4b1c944a4580bffecb43ffcbb6c'
    s=replace(h.read_text(),'fn main() {',(here/'idle.inc').read_text()+'\nfn main() {')
    s=replace(s,'        gc_idle(es);','        gc_idle(es);\n        if check93() > 0 { sample93(es); }')
    with Path('src/observe_worker.goose').open('x') as f:f.write(s)
    src=path.read_text()
    Path('out/original.gc').write_text(src)
    key='fn gc_collect(es: Es&) -> bool {'
    src=replace(src,key,(here/'checks.inc').read_text()+'\n'+key)
    if version==new:
        src=replace(src, 'if shrink { pmap_grow(es, 16384); }','if es.gc_host { check93_resize(es, shrink); }')
    else:
        k='    if !gc_reclaim(es) { return false; }'
        src=replace(src,k,k+'\n    if es.gc_host { check93_resize(es, false); }')
    path.write_text(src)
else:raise ValueError()
