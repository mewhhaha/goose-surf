"""Reuse the live-frame documents, screenshots, normal sampler and bytes stage."""
from pathlib import Path
import hashlib
src=Path('tools/bench-browser.mjs').read_text()
assert hashlib.sha256(src.encode()).hexdigest()=='fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3'
def edit(a,b):
    global src
    assert src.count(a)==1,(a,src.count(a))
    src=src.replace(a,b)
src="""import {startSeries} from './resource-93-sample.mjs';
import {measureKeepers} from './keeper-93.mjs';
"""+src
edit("const rows = 500;", """const rows = 500;
assert.equal(target,'goose');
assert.equal(workload,'live');
assert(['fixed','rotating'].includes(env.CASE));
assert(!env.CPU_TIME && !env.HEAP_STATS);
assert.equal(env.KS_HOST,'out/ks-serve');
assert.equal(env.KS_FIXTURE_ORIGINS,'http://127.0.0.1:37693');""")
edit("if (mode === 'forced') await session.send('Kitesurf.boaForceCollect',{targetId});","assert.equal(mode,'normal');")
# Use the original 20-buffer work and retained-value check unmodified.
bl=src.index('          const keep = (j,obj)')
bh=src.index("          if (stage === 'dom')",bl)
byte_stage=src[bl:bh]
lo=src.index('async function measureLiveFrames(')
hi=src.index('async function measureFrames(',lo)
first,src,last=src[:lo],src[lo:hi],src[hi:]
edit("const batches = Number(env.BATCHES ?? 6);","const batches = 0;")
edit("batches > 0","batches === 0")
edit("server.listen(0, '127.0.0.1');","server.listen(37693, '127.0.0.1');")
edit('const page = await context.newPage(), data = [];', 'const series=await startSeries(pid,kind);\n  const page = await context.newPage();')
edit('const heap = await heapSampler(context, page);',"series.attach(await heapSampler(context, page,'normal'));")
lo=src.index('      const sample = {replaced:')
hi=src.index('  } finally {',lo)
src=src[:lo]+"""    }
    const bytes = i=>page.evaluate(([stage,i])=>{
      let count=0;
"""+byte_stage+"""    },['bytes',i]);
    await measureKeepers(page,series,bytes,colors);
"""+src[hi:]
edit('await page.close();','await series.close(page);')
Path('tools/keeper-93-run.mjs').write_text(first+src+last)
