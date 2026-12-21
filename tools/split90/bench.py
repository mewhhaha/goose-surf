"""Keep the benchmark, CDP path and checks verbatim, export timestamps after capture."""
from pathlib import Path
s=Path('tools/bench-browser.mjs').read_text()
pin=s[s.index('async function measureStream'):s.index('function verifyStream(')]
def replace(old,new):
    global s
    assert s.count(old)==1,old
    s=s.replace(old,new)
replace('        events, send:call,',"""        events, send:call,
        memory90:()=>send('Kitesurf.getMemoryStats',{targetId}),""")
replace('function verifyStream(samples, timeline, count) {',"""let stamps90;
function sync90() {
  let best=Infinity,offset;
  for (let i=0;i<32;i++) {
    const a=performance.now(),m=Number(process.hrtime.bigint())/1e6,b=performance.now();
    if (b-a<best) {best=b-a; offset=m-(a+b)/2;}
  }
  return {best,offset};
}
function verifyStream(samples, timeline, count) {""")
replace('  return {callbacks:count, repeatedTime, distinct:arrivals.length, deliveredFps:(arrivals.length-1)*1000/span,',
        '''  stamps90={arrivals, samples:samples.map(([t])=>t), animation:timeline.map(row=>row[0])};
  return {callbacks:count, repeatedTime, distinct:arrivals.length, deliveredFps:(arrivals.length-1)*1000/span,''')
replace("    if (cpu && workload !== 'startup') treeSample(pid, cpu);",
        """    const sync=sync90();
    if (cpu && workload !== 'startup') treeSample(pid, cpu);""")
replace('    if (i && i <= runs) data.push(result);',"""    const check=sync90();
    const {marks90,cost90}=await page.memory90();
    console.log(JSON.stringify({i,pid,arm:lane.arm,sync,check,result,...stamps90,marks90,cost90}));
    assert.equal(!!marks90,lane.arm===lane.arm.toUpperCase());
    assert.equal(result.callbacks,180);
    assert(result.cpuMs>0);
    assert.equal(result.repeatedTime,0);
    assert(Math.abs(sync.offset-check.offset)<0.05);
    if (i && i <= runs) data.push(result);""")
replace('  } else await runWarm(kinds);',"""  } else {
    assert.equal(workload,'stream'); assert.equal(target,'paired'); assert.equal(runs,8);
    // Four treatments, balanced first-order carryover. New host and page
    // processes in every slot. Capitals carry the probes.
    const order=['aABb','AbaB','bBAa','BabA'];
    for(let i=1;i<=runs;i++) {
      for(const arm of order[(i-1)%4]) {
        try {
          const root='.'+(arm===arm.toUpperCase()?'marked':'inline')+
            (arm.toLowerCase()==='a'?'-base':'-candidate');
          env.KS_HOST=root+'/out/ks-serve';
          env.KS_ENGINE=root+'/out/ks-engine';
          env.KS_ASSETS=root+'/out/assets';
          const lane=await launch('goose');
          lane.arm=arm;
          console.error('BEGIN90',i,arm,lane.pid);
          await measure(lane,i);
        } finally { await close.pop()(); }
      }
    }
  }""")
assert pin in s
Path('tools/timeline90.mjs').write_text(s)
