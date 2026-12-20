// Snapshot only descendants of the local benchmark host. Never request elevated access.
import {appendFileSync,readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=(dir,name)=>readFileSync(dir+'/'+name,'utf8');
const gone=e=>['ESRCH','ENOENT'].includes(e.code);
const denied=e=>['EACCES','EPERM'].includes(e.code);
const wait=ms=>new Promise(ok=>setTimeout(ok,ms));
const file='raw/'+process.env.SERIES+'.jsonl';
const start=performance.now();
let rows;
function sample(pid, depth=0, parent=0, seen=new Set()) {
  if(!depth) rows=[];
  if(seen.has(pid))return;
  seen.add(pid);
  const dir='/proc/'+pid;
  try {
    const comm=read(dir,'comm').trim();
    let role;
    if(process.argv[2]==='goose') role=['ks-serve','ks-engine'].includes(comm)?comm:'other';
    else if(process.argv[2]==='chromium') {
      const type=/\0--type=([a-z-]+)/.exec(read(dir,'cmdline'))?.[1];
      role=depth===0?'browser':type||'other';
    } else role=comm==='workerd'?comm:'other';
    const r={pid,parent,depth,role};
    const status=read(dir,'status');
    r.hwm=Number(/^VmHWM:\s+(\d+)/m.exec(status)?.[1]??0);
    r.rss=Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1]??0);
    try {
      for(const m of read(dir,'smaps_rollup').matchAll(/^(Pss|Pss_Anon|Pss_File|Pss_Shmem|SwapPss|Private_Dirty):\s+(\d+)/gm))
        r[m[1]]=Number(m[2]);
      assert(Number.isFinite(r.Pss));
    } catch(e) {
      if(!denied(e)||process.argv[2]==='goose') throw e;
      r.denied=e.code;
    }
    rows.push(r);
    for(const tid of readdirSync(dir+'/task')) {
      let children;
      try {children=read(dir,'task/'+tid+'/children');}
      catch(e){if(gone(e))continue;throw e;}
      for(const id of children.trim().split(/\s+/)) if(id)sample(Number(id),depth+1,pid,seen);
    }
  }catch(e){if(!depth||!gone(e))throw e;}
}
function snap(pid){
  sample(pid);
  assert.equal(rows[0].pid,pid);
  const denied=rows.filter(r=>r.denied).length;
  const readable=rows.reduce((s,r)=>s+(r.Pss??0),0);
  return {timeMs:Math.round(performance.now()-start),processes:rows,
    host:rows[0].Pss??null,pss:denied?null:readable,denied,readable:rows.length===denied?null:readable};
}
export function startSeries(pid,kind,session){
  async function classify(shot) {
    if(kind==='chromium'){
      const {processInfo}=await session.send('SystemInfo.getProcessInfo');
      const ids=new Map(processInfo.map(p=>[p.id,p.type.toLowerCase()]));
      for(const p of shot.processes)p.role=ids.get(p.pid)??'other';
      assert.equal(shot.processes[0].role,'browser');
      shot.missing=processInfo.filter(p=>p.type.toLowerCase()==='renderer'&&!shot.processes.some(row=>row.pid===p.id)).length;
    }
    return shot;
  }
  const save=p=>appendFileSync(file,JSON.stringify(p)+'\n');
  const before=snap(pid);
  save({point:'before',...before});
  let probe;
  return {
    attach(p){probe=p;},
    instant(stage,count) {save({point:'instant',stage,count,...snap(pid)});},
    async check(stage,count,detail=true,extra={}){
      const shot=await classify(snap(pid));
      const heap=detail&&probe?await probe.read():undefined;
      if(heap){assert(!heap.error);assert(Number.isFinite(heap.usedSize));}
      save({point:'sample',stage,count,...shot,heap,...extra});
      if(shot.pss===null)assert(kind!=='goose' && shot.denied>0);
      else assert(shot.pss>0);
      if(shot.host===null)assert(kind!=='goose' && shot.processes[0].denied);
      else assert(shot.host>0);
      return shot;
    },
    async close(page){
      if(probe && !page.isClosed())await probe.close();
      if(!page.isClosed())await page.close();
      await wait(250);
      save({point:'closed250',...await classify(snap(pid))});
      await wait(1750);
      save({point:'closed2000',...await classify(snap(pid))});
    }
  };
}
