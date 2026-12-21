import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
if(process.env.DETAIL==='trace')globalThis.__surf93Clock=()=>{}; // Initial fixture screenshot before the timed sequence.

export async function measureKeepers(page,series,bytes,colors) {
  const which=process.env.CASE;
  assert.equal(which,'rotating');
  const traced=process.env.DETAIL==='trace';
  let stamps=[];
  const now=()=>Number(process.hrtime.bigint()/1000n);
  if(traced)globalThis.__surf93Clock=n=>{stamps[n]=now();};
  const rotating=which==='rotating';
  const batches=[4,12,...Array(16).fill(144)];
  const end=batches.length;
  const log=row=>appendFileSync('raw/'+which+'-checks.jsonl', JSON.stringify(row)+'\n');
  // Every source string comes solely from these literals and bounded counters.
  // Use ordinary script elements on the local fixture, without caller bindings.
  const run=async(stage,b,start,n)=>{
    const observed=await page.evaluate(({stage,b,start,n,rotating})=>{
      const compile=source=>{
        const el=document.createElement('script');
        el.textContent=source;
        document.head.appendChild(el);
        el.remove();
      };
      let previous=window.testKeeper;
      const oldValue=previous?previous(0):-1;
      window.scriptTotal=0;
      for(let j=0;j<n;j++) {
        const seed=100000+start+j;
        compile('window.scriptTotal += ((seed)=>{const delta=seed%7;const advance=step=>seed+delta+step;return advance(3);})('+seed+');');
      }
      let staged=-1;
      if(stage==='open'||stage==='keep'){
        compile('window.testCandidate=((token)=>{let calls=0;return bump=>token*1000+(calls+=bump);})('+(1000+b)+');');
        staged=window.testCandidate(0);
        if(stage==='open'||rotating) window.testKeeper=window.testCandidate;
        window.testCandidate=null;
      }
      if(stage==='drop')window.testKeeper=null;
      const previousAfter=previous?previous(0):-1;
      previous=null;
      const current=window.testKeeper?window.testKeeper(1):-1;
      return [window.scriptTotal,oldValue,staged,previousAfter,current,window.testCandidate===null,
        document.head.querySelectorAll('script').length];
    },{stage,b,start,n,rotating});
    let total=0;
    for(let j=0;j<n;j++){const seed=100000+start+j;total+=seed+seed%7+3;}
    const active=stage==='open'||stage==='keep';
    const value=active?(rotating?(1000+b)*1000+1:1000000+b+1):-1;
    assert.deepEqual(observed,[total,last,active?(1000+b)*1000:-1,last,value,true,0]);
    last=value;
    return observed;
  };
  let last=-1, count=0, tick=1, byteBatch=0;
  async function point(stage,b,n,ordinary) {
    const observed=await run(stage,b,count,n);
    count+=n;
    const mid=await page.evaluate(()=>window.testKeeper?window.testKeeper(0):-1);
    assert.equal(mid,last);
    // Same 4 ordinary byte batches in both arms, even after release.
    // Never invoke collection or adapt work to a heap reading.
    if(ordinary)for(let j=0;j<4;j++)assert.equal(await bytes(byteBatch++),true);
    const state=await page.evaluate(()=>{
      const names=Array.from(document.body.children,frame=>{
        const doc=frame.contentDocument;
        doc.dispatchEvent(new Event('tick'));
        return [doc.querySelector('output').textContent,doc.querySelector('div').offsetWidth];
      });
      return [window.testKeeper?window.testKeeper(0):-1,window.testCandidate===null,names];
    });
    tick++;
    assert.deepEqual(state,[last,true,Array.from({length:8},(_,i)=>[i+'#'+tick,20+i])]);
    if (traced) stamps=[now()];
    const start=performance.now();
    const png=await page.screenshot();
    const captureMs=performance.now()-start;
    if (traced) stamps[10]=now();
    const rgb=colors(png,800,64);
    for(let i=0;i<8;i++) {
      const p=(800*5+i*100+20+i)*3;
      assert.deepEqual([...rgb.subarray(p-3,p+3)],[17,i,119,255,255,255]);
    }
    const shot=await series.check('live',count);
    assert.equal(shot.processes.length,3);
    log({stage,b,n,count,observed,mid,state,edges:8,tick,byteBatch,captureMs,stamps});
  }
  await point('open',0,0,true);
  for(let i=0;i<end;i++)await point('keep',i+1,batches[i],true);
  await point('drop',end+1,0,false);
  for(let r=0;r<4;r++)await point('released',end+2+r,144,true);
  console.log(JSON.stringify({which,held:batches.reduce((a,b)=>a+b,0),count,tick,byteBatch,last}));
}
