"""Add timing to a disposable host after saving the normal and reference-check builds."""
from pathlib import Path
from hashlib import sha256
def get(file,digest):
    f=Path('src')/file
    assert sha256(f.read_bytes()).hexdigest()==digest
    Path('out',f.name+'.orig').write_bytes(f.read_bytes())
    return f
def once(f,old,new):
    s=f.read_text()
    assert s.count(old)==1,old
    f.write_text(s.replace(old,new))
core=get('es_core.goose','7226892c01ea59280caa99c61fc7091e2a1c5b3ae8a469defff7f11845a4d84f')
gc=get('es_gc.goose',sha256(Path('out/original.gc').read_bytes()).hexdigest())
host=get('native/host.c','c60292961e2a013e93598d0d1cbf1a455e916ea0c4919f4513065638aad54771')
k='fn pmap_grow(es: Es&, cap: i64) {\n    let old = es.pmap_slots.len;'
once(core,k,'extern fn phase93(op: i64, a: i64, b: i64, n: i64);\n'+k+'''
    let measure = es.gc_host && old >= 16384;
    if measure { phase93(1, old, cap, es.pmap_count); }''')
k='    es.pmap_slots.append(tmp[..]);'
once(core,k,k+'\n    if measure { phase93(0, old, cap, es.pmap_count); }')
k='        gc_scratch(es);\n        let _trimmed = trim_memory();'
once(gc,k,'''        phase93(2, 0, 0, 0);
        gc_scratch(es);
        phase93(0, es.collections+1, es.pmap_slots.len, es.pmap_count);
        phase93(3, 0, 0, 0);
        let _trimmed = trim_memory();
        phase93(0, es.collections+1, es.pmap_slots.len, es.pmap_count);''')
k='static int poll_event(int64_t due) {'
once(host,k,Path(__file__).with_name('phases.inc').read_text()+'\n'+k+'''
    int count93=g_hash_table_size(pages), queued93=g_queue_get_length(&queue);
    int64_t started93=ns93(CLOCK_MONOTONIC);''')
k='    Event *e = g_queue_pop_head(&queue);'
once(host,k,k+'\n    wait93(started93,count93,queued93,due,e?e->kind:0);')
