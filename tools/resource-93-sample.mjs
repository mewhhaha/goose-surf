// Snapshot only descendants of the local benchmark host. Never request elevated access.
import {appendFileSync,readFileSync,readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
function mappings(dir,join=false) {
  // Native Goose reserves a 64 GiB stack followed by a 1 MiB guard.
  // Linux may split the writable part at the madvise boundary. Walk
  // contiguous unnamed writable extents only. Emit no addresses.
  const parts=[];
  const groups = {};
  let kind;
  for (const line of readFileSync(dir+'/smaps','utf8').split('\n')) {
    if (/^[0-9a-f]+-[0-9a-f]+ /.test(line)) {
      const name = line.trim().split(/\s+/).slice(5).join(' ');
      if (join) {
        const [,lo,hi,flags]=/^([0-9a-f]+)-([0-9a-f]+) (....)/.exec(line);
        parts.push({lo:parseInt(lo,16),hi:parseInt(hi,16),flags,anon:!name,pss:0});
      }
      kind = !name ? 'unnamed' : name==='[heap]' ? 'brk' :
        name.startsWith('/') ? 'file' : 'other';
    } else if (line.startsWith('Pss:')) {
      const value=Number(line.split(/\s+/)[1]);
      if(join) parts.at(-1).pss=value;
      groups[kind]=(groups[kind]??0)+value;
    }
  }
  if (join) {
    groups.guarded=[];
    for(let i=0;i<parts.length;i++) {
      const guard=parts[i];
      if(!guard.anon || guard.flags!=='---p' || guard.hi-guard.lo!==1048576) continue;
      let end=guard.lo,pss=0;
      for(let j=i-1;j>=0;j--) {
        const v=parts[j];
        if(v.hi!==end || !v.anon || v.flags!=='rw-p') break;
        end=v.lo;pss+=v.pss;
        if(guard.lo-end>=2**36) break;
      }
      if(guard.lo-end>=2**30) groups.guarded.push([guard.lo-end,pss]);
    }
  }
  return groups;
}

const read=(dir,name)=>readFileSync(dir+'/'+name,'utf8');
const gone=e=>['ESRCH','ENOENT'].includes(e.code);
const denied=e=>['EACCES','EPERM'].includes(e.code);
const wait=ms=>new Promise(ok=>setTimeout(ok,ms));
const file='raw/'+process.env.CASE+'.jsonl';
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
export async function startSeries(pid,kind,session){
  async function classify(shot){
    if(kind==='chromium'){
      const {processInfo}=await session.send('SystemInfo.getProcessInfo');
      const ids=new Map(processInfo.map(p=>[p.id,p.type.toLowerCase()]));
      for(const p of shot.processes)p.role=ids.get(p.pid)??'other';
      assert.equal(shot.processes[0].role,'browser');
      shot.unmatchedRenderers=processInfo.filter(p=>p.type.toLowerCase()==='renderer' && !shot.processes.some(row=>row.pid===p.id)).length;
    }
    return shot;
  }
  const save=p=>appendFileSync(file,JSON.stringify(p)+'\n');
  const before=await classify(snap(pid));
  save({point:'before',...before});
  let probe;
  return {
    attach(p){probe=p;},
    async check(stage,count,detail=true){
      const shot=await classify(snap(pid));
      const heap=detail&&probe?await probe.read():undefined;
      if(heap){assert(!heap.error);assert(Number.isFinite(heap.usedSize));}
      let pageMaps;
      if(heap && ['image','live','background'].includes(stage)){
        if (process.env.DETAIL==='trace') assert.equal(heap.owner.now.v.length,580);
        else assert.equal(heap.owner,undefined);
        const pages=shot.processes.filter(p=>p.depth===2);
        assert.equal(pages.length,1);
        pageMaps=mappings('/proc/'+pages[0].pid,true);
      }
      save({point:'sample',stage,count,...shot,heap,pageMaps});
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
