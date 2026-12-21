"""Generate transient boundary probes in detached main and #170 checkouts."""
from pathlib import Path
import shutil,sys
here=Path(__file__).resolve().parent
root=Path(sys.argv[1])
def patch(name,old,new):
    file=root/name
    src=file.read_text()
    assert src.count(old)==1, (name,old,src.count(old))
    file.write_text(src.replace(old,new))
def before(name,key,line):
    patch(name,key,line+'\n'+key)
def after(name,key,line):
    patch(name,key,key+'\n'+line)
core,lib,run,engine,paint=[f'src/{s}.goose' for s in ('es_core','es_lib2','es_run','ks_engine','ks_paint')]
(root/'out').mkdir(exist_ok=True)
shutil.copy(here/'marks.c',root/'out/marks.c')
patch('build.sh','src/native/prelude.c "$@" -o out/ks-engine.new','src/native/prelude.c out/marks.c "$@" -o out/ks-engine.new')
before(core,'// Objects and properties','''extern fn edge90(stage: i64, a: i64, b: i64);
extern fn size90() -> i64;
extern fn read90(i: i64) -> i64;
extern fn overhead90() -> i64;''')
# 1 timer scheduled (due, delay), 2 entered (due, id), 3 returned.
after(lib,'            es.timers.push(HostTimer { id: tid, due: base + delay, fn_v: fv, interval: interval, live: !es.no_timers, trace: trace, realm: realm_now(es) });',
      '            edge90(1, base + delay, delay);')
before(run,'        let started = host_timer_start(es);','        edge90(2, tm.due, tm.id);')
before(run,'        if started >= 0 { host_timer_done(es, started, tm.interval >= 0); }','        edge90(3, tm.due, tm.id);')
# 4 report idle before send, 5 frame ready after settled and eligible.
before(engine,r'    out(es, "{\"idle\":");','    edge90(4, due, es.now_ms);')
before(engine,'        cdp_call(es, es.cast_id, atom(es, "Page.captureScreenshot"), options);','        edge90(5, es.cast_id, es.start_ticks);')
# 6 screenshot entry, 7 paint complete, 8 encoded (before serialization).
after(paint,'recursive fn cdp_screenshot(es: Es&, id: i64, p: Val, caret: Val) {','    edge90(6, id, es.start_ticks);')
before(paint,'    let painted = if profile { page_ticks(es) } else { 0 };','    edge90(7, id, frame);')
before(paint,'    let encoded = if profile { page_ticks(es) } else { 0 };','    edge90(8, id, frame);')
before(engine,'        let armed = es.cast_params >= 0;','        edge90(9, es.cast_params, es.start_ticks);')
after(engine,'        es.cast_due = es.now_ms + 40;','        edge90(10, id, after);')
# No extra round trip until after decode, CPU and PSS samples.
after(engine,r'        out(es, ",\"collections\":"); out_int(es, es.collections);',r'''        let n90 = size90();
        out(es, ",\"marks90\":[");
        for ix90 in n90 {
            if ix90 != 0 { out(es, ","); }
            out_int(es, read90(ix90));
        }
        out(es, "],\"cost90\":"); out_int(es, overhead90());''')
host='src/native/host.c'
after(host,'#include <dlfcn.h>','''#define HOST90
#include "../../out/marks.c"
static int method90(const void *buf, size_t n, const char *s) {
    return g_strstr_len((const char *)buf, MIN(n, 160), s) != NULL;
}''')
after(host,'    int64_t delay = due < 0 ? -1 : MAX(0, due - monotonic_ms());',
      '    if (delay > 0) edge90(20, due, delay);')
before(host,'    if (!e) return 0;','    if (!e) edge90(21, due, delay);')
after(host,'    if (op == 6) {',r'        if (data.len == 12 && !memcmp(data.data, "{\"t\":\"tick\"}", 12)) edge90(22, id, 0);')
after(host,'static void message(SoupWebsocketConnection *ws, int type, GBytes *data, gpointer key) {',r'''    gsize n90;
    const void *p90 = g_bytes_get_data(data,&n90);
    if (method90(p90,n90,"\"Page.screencastFrameAck\"")) edge90(23,0,0);
    if (method90(p90,n90,"\"Target.closeTarget\"")) drain90();''')
before(host,'                soup_websocket_connection_send_message(ws, SOUP_WEBSOCKET_DATA_TEXT, b);',
       r'                if (method90(data.data,data.len,"\"Page.screencastFrame\"")) edge90(24,data.len,0);')

# Keep declarations, ACK timing and page delivery unchanged. Sample only sizes,
# path choices and boundaries in the fixed process-local buffers.
after(paint,'    else if height > 0 { out_png_base64(es, height); }',
      '    edge90(11, id, es.zout.len);')
after(paint,'    let bucket_spans = es.span_ready && keep && !prev && count <= 128;',
      '    edge90(12, count, if prev { 1 } else { 0 });')
before(paint,'        if prev && !rows_changed(es, start, end) {', '        var band90: i64 = 0;')
before(paint,'            if direct >= 0 {', '            band90 = if direct < 0 { 4 } else if es.span_ready { 1 } else if prev { 2 } else { 3 };')
before(paint,'        sum = png_sum(sum, local, n);',
       '        edge90(13, i, band90);')
after(host,'                page->reply = g_bytes_new(data, n);',
      '                edge90(25, n, text);')
before(host,'        if (op == 15) return -2;','        if (op == 15) edge90(26, payload_size(), 0);')
after('src/ks_host.goose','    let data = arg(es, ab, argc, 2);',
      '    if op == 3 && data.k == VK_STR && es.strs[data.r].len > 1024 { edge90(27, es.strs[data.r].len, 0); }')
after('src/ks_host.goose','            let msg = incoming(es);',
      '            if kind == 8 { edge90(28, event_id(), 0); }')
before('src/ks_host.goose','    if result == -2 { return incoming(es), true; }',
       '    if op == 15 && result == -2 { let value = incoming(es); edge90(29, es.strs[value.r].len, 0); return value, true; }')
