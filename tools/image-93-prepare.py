"""Add sampling and repeated fragment controls to the exact resource workload."""
from pathlib import Path
import hashlib
src=Path('tools/bench-browser.mjs').read_text()
assert hashlib.sha256(src.encode()).hexdigest()=='fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3'
def edit(a,b):
    global src
    assert src.count(a)==1,a
    src=src.replace(a,b)
src="""import { startSeries } from './image-93-sample.mjs';
import { inlineImageLifetime } from '../test/inline-image-lifetime.mjs';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
"""+src
edit("const rows = 500;", """const rows = 500;
assert(!env.HEAP_STATS && !env.CPU_TIME && workload==='resources' && env.STAGE==='image');
assert(['goose','chromium','kitesurf'].includes(target));
if(target==='chromium')assert.equal(env.CHROMIUM_SANDBOX,'1');
if(target==='goose')assert.equal(env.KS_HOST,'out/ks-serve');
assert(['unique','six','three','proof'].includes(env.SERIES));""")
edit("if (mode === 'forced') await session.send('Kitesurf.boaForceCollect',{targetId});","assert.equal(mode,'normal');")
edit("const dir = cmd.arguments.find","assert(!cmd.arguments.includes('--no-sandbox'));\n    const dir = cmd.arguments.find")
lo=src.index('async function measureChurn(')
hi=src.index('async function measureLifetime(')
before,src,after=src[:lo],src[lo:hi],src[hi:]
edit('const page = await context.newPage();',"""const series=startSeries(pid,kind);
  const page = await context.newPage();
  if(kind==='goose')series.attach(await heapSampler(context,page,'normal'));
  if(env.SERIES==='proof'){
    try {
      await inlineImageLifetime({page,context,reference:true});
      const state=await page.evaluate(()=>[loads, first.currentSrc===blue, saved.currentSrc===blue,
        copy.currentSrc===blue, tile.currentSrc===green+'#95',first.naturalWidth,first.naturalHeight]);
      assert.deepEqual(state,[99,true,true,true,true,320,200]);
      const rgb=colors(await page.screenshot(),96,32);
      const sha256=createHash('sha256').update(rgb).digest('hex');
      writeFileSync('raw/proof.rgb',rgb);
      await series.check('proof',99);
      console.log(JSON.stringify({kind,state,sha256}));
    } finally { await series.close(page); }
    return;
  }""")
edit('} finally { await page.close(); }','} finally { await series.close(page); }')
edit('page.evaluate(async ([stage,i]) => {','page.evaluate(async ([stage,i,repeat]) => {')
edit("window.imageURL + '#' + (6*i+j)", "window.imageURL + '#' + (repeat ? (6*i+j)%repeat : 6*i+j)")
edit('}, [stage,i]) : await page.evaluate', "}, [stage,i,env.SERIES==='six'?6:env.SERIES==='three'?3:0]) : await page.evaluate")
edit('if (!i || (i+1)%10 === 0 || i+1 === batches) {',"""const detail=!i || (i+1)%10 === 0 || i+1 === batches;
        const shot=await series.check(stage,(i+1)*6,detail);
        if(detail){""")
edit("const pss = treeKiB(pid);","const {pss} = shot;")
edit("console.log(JSON.stringify({kind, workload, stage, unavailable:true}));","assert.fail('Unavailable '+stage);")
edit("if (result === 'unavailable') break;","assert.notEqual(result,'unavailable');")
edit("console.log(JSON.stringify({kind, workload, stage, unit:'KiB', data}));","assert.equal(data.at(-1).batch,120);\n      console.log(JSON.stringify({kind, workload, stage, unit:'KiB', data}));")
Path('tools/image-93-run.mjs').write_text(before+src+after)
