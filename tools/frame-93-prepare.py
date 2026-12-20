"""Build an instrumented local copy without changing the checked-in benchmark or its page operations."""
from pathlib import Path
import hashlib
src=Path('tools/bench-browser.mjs').read_text()
assert hashlib.sha256(src.encode()).hexdigest()=='fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3'
lo=src.index('async function measureFrames(')
hi=src.index('// Exercise transport, decoding',lo)
fragment=src[lo:hi]
def edit(a,b):
    global fragment
    assert fragment.count(a)==1,a
    fragment=fragment.replace(a,b)
edit("server.listen(0, '127.0.0.1');","server.listen(37693, '127.0.0.1');")
edit('const beforeOpenPss = treeKiB(pid);',"""assert.equal(env.KS_FIXTURE_ORIGINS, 'http://127.0.0.1:37693');
  assert.equal(kind,'goose');
  assert(varied && batches===10000);
  const {save,snap}=sampler(pid);
  const before=snap(true);
  const beforeOpenPss=before.pss;
  save({point:'before',...before});""")
edit("if (heap) data.push({removed:0,pss:treeKiB(pid),host:processKiB('/proc/' + pid),heap:await heap.read()});",
     """assert(heap && heapEvery===100);
    const opened={point:'opened',removed:0,...snap(true),heap:await heap.read(),afterProbe:snap(2)};
    assert(!opened.heap.error);
    save(opened);
    const begun=performance.now();""")
edit("""const pss = treeKiB(pid);
      assert(pss > 0);
      const sample = {removed:(batch+1)*6,ms,pss,host:processKiB('/proc/' + pid)};
      if (heap && ((batch + 1) % heapEvery === 0 || batch + 1 === batches))
        sample.heap = await heap.read();
      data.push(sample);""",
     """const milestone=(batch+1)%heapEvery===0;
      const sample={point:'batch',removed:(batch+1)*6,ms,...snap(milestone)};
      if (milestone) {
        sample.heap=await heap.read();
        assert(!sample.heap.error);
        sample.afterProbe=snap(2);
      }
      save(sample);
      data.push(sample.removed);
      if ((batch+1)%1000===0) console.log('progress',env.FRAME_HEAP_MODE,sample.removed,sample.elapsedMs,sample.pss);
      if (performance.now()-begun>445000) break;""")
edit("const afterClosePss = treeKiB(pid);", """const closed=snap(true);
    const afterClosePss=closed.pss;
    save({point:'closed250',...closed});
    await new Promise(resolve=>setTimeout(resolve,1750));
    save({point:'closed2000',...snap(true)});""")
edit("console.log(JSON.stringify({kind,workload:varied?'variedFrames':'frames',unit:'KiB',beforeOpenPss,afterClosePss,data}));",
     """console.log('checked',env.FRAME_HEAP_MODE,data.at(-1),beforeOpenPss,afterClosePss);
    assert.equal(data.length,batches,'partial prefix only');""")
original=src[src.index('const names = await page.evaluate',lo):src.index('const pss = treeKiB(pid);',lo)]
assert original in fragment
# Change only the batch number supplied to the original page and its
# expected results. Every control batch has the same six distinct documents.
edit('const server = createServer((request, response) => {', '''let served=0;
  assert(['fixed','unique'].includes(env.INPUT_KIND));
  const server = createServer((request, response) => {''')
edit('const id = match[1];','const id = match[1]; served++;')
edit('const start = performance.now();', '''const inputBatch=env.INPUT_KIND==='fixed'?0:batch;
      const start = performance.now();''')
edit(')),[batch,varied]);',')),[inputBatch,varied]);')
edit("[20+(batch*6+i)%50+'px','frame '+(batch*6+i)]","[20+(inputBatch*6+i)%50+'px','frame '+(inputBatch*6+i)]")
edit("save({point:'closed2000',...snap(true)});", "save({point:'closed2000',served,...snap(true)});")
edit('save(opened);', '''assert.equal(opened.heap.owner.now.v.length,579);
    console.log('opened',env.INPUT_KIND,env.FRAME_HEAP_MODE,opened.heap.owner.regions.length,'mapped regions',
                opened.afterProbe.processes.find(p=>p.depth===2)?.maps.guarded.length,'guarded stacks');
    save(opened);''')
orig="if (mode === 'forced') await session.send('Kitesurf.boaForceCollect',{targetId});\n      return session.send('Kitesurf.getMemoryStats',{targetId});"
repl='''const forced=mode==='forced'?await session.send('Kitesurf.boaForceCollect',{targetId}):undefined;
      return {...await session.send('Kitesurf.getMemoryStats',{targetId}),forced};'''

out="import {sampler} from './frame-93-sample.mjs';\n"+src[:lo]+fragment+src[hi:]
assert out.count(orig)==1
Path('tools/frame-93-run.mjs').write_text(out.replace(orig,repl))
