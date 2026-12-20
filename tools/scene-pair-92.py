"""One-off benchmark instrumentation, equal across both builds, excluded from the PR."""
from pathlib import Path
import sys
base = sys.argv[1]=='base'
def edit(path, *items):
    p=Path(path)
    s=p.read_text()
    for old,new in items:
        assert s.count(old)==1,old
        s=s.replace(old,new)
    p.write_text(s)
Path('scene_cpu.c').write_text('''#include <stdint.h>
#include <stdlib.h>
#include <time.h>
int64_t bench_scene_cpu_us(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t)) abort();
  return (int64_t)t.tv_sec * 1000000 + t.tv_nsec / 1000;
}
''')
edit('build.sh',('src/native/prelude.c "$@" -o out/ks-engine.new','src/native/prelude.c scene_cpu.c "$@" -o out/ks-engine.new'))
edit('src/ks_paint.goose',
 ('// A rectangle with corners:', 'extern fn bench_scene_cpu_us() -> i64;\n// A rectangle with corners:'),
 ('    let painted = if profile { page_ticks(es) } else { 0 };','    let painted = if profile { page_ticks(es) } else { 0 };\n    let cpu_at = if profile && ticket >= 0 { bench_scene_cpu_us() } else { 0 };'),
 ('    let encoded = if profile { page_ticks(es) } else { 0 };', '    let cpu_end = if profile && ticket >= 0 { bench_scene_cpu_us() } else { 0 };\n    let encoded = if profile { page_ticks(es) } else { 0 };'),
 ('out_int(es, encoded - painted);','out_int(es, encoded - painted);\n            if ticket >= 0 { out(es, ",\\"cpuUs\\":"); out_int(es, cpu_end-cpu_at); }'))
edit('host/scene.mjs',('result.encodeMs = raster.encodeTicks / 10;', 'result.encodeMs = {ms:raster.encodeTicks / 10,cpuUs:raster.cpuUs};'))
edit('test/scene-strips.mjs',
 ('type:packet[0],encodeMs:params.encodeMs','type:packet[0],encodeMs:params.encodeMs?.ms,encodeCpuUs:params.encodeMs?.cpuUs'),
 ('assert.equal(Number.isFinite(frame.encodeMs),profile);','assert.equal(Number.isFinite(frame.encodeMs),profile);\n      assert.equal(Number.isFinite(frame.encodeCpuUs),profile);'),
 ('resourceBytes:frame.batch.length,encodeMs:frame.encodeMs,','resourceBytes:frame.batch.length,encodeMs:frame.encodeMs,encodeCpuUs:frame.encodeCpuUs,'))
if base:
    edit('test/scene-strips.mjs',('  await scroll(96);\n  await ack(frame.seq);\n  frame = await receive(3);\n  replay(play,frame,null,await screenshot(width,240));',
        '  await scroll(96);\n  const shortBase=frame.seq;\n  await ack(shortBase);\n  frame=await receive(6);\n  replay(play,frame,shortBase,await screenshot(width,240),96);'))
