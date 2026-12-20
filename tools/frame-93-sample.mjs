// Observe the benchmark's own browser process tree. Never log paths, addresses or command lines.
import {readFileSync, readdirSync, appendFileSync} from 'node:fs';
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

export function sampler(root) {
  const mode=process.env.FRAME_HEAP_MODE;
  assert(['normal','forced'].includes(mode));
  const kind=process.env.INPUT_KIND;
  assert(['fixed','unique'].includes(kind));
  const filename='raw/'+kind+'-'+mode+'.jsonl';
  const start=performance.now();
  const save=point=>appendFileSync(filename,JSON.stringify(point)+'\n');
  function snap(detail=false) {
    const list=[],seen=new Set();
    function visit(pid,parent,depth) {
      if (seen.has(pid)) return;
      seen.add(pid);
      const dir='/proc/'+pid;
      try {
        const name=readFileSync(dir+'/comm','utf8').trim();
        const roll=readFileSync(dir+'/smaps_rollup','utf8');
        const fields={};
        for (const match of roll.matchAll(/^(Pss|Pss_Anon|Pss_File|Pss_Shmem|SwapPss|Private_Dirty):\s+(\d+)/gm))
          fields[match[1]]=Number(match[2]);
        assert(Number.isFinite(fields.Pss));
        const row={pid,parent,depth,comm:['ks-serve','ks-engine'].includes(name)?name:'other',...fields};
        if (detail===true || (detail===2 && depth===2)) row.maps=mappings(dir,depth===2);
        list.push(row);
        for(const tid of readdirSync(dir+'/task')){
          let ids;
          try { ids=readFileSync(dir+'/task/'+tid+'/children','utf8'); }
          catch(e) { if (['ESRCH','ENOENT'].includes(e.code)) continue; throw e; }
          for(const id of ids.trim().split(/\s+/)) if(id) visit(Number(id),pid,depth+1);
        }
      } catch(e) {
        if(pid===root||!['ESRCH','ENOENT'].includes(e.code)) throw e;
      }
    }
    visit(root,0,0);
    assert(list.length && list[0].pid===root && list[0].Pss>0);
    return {elapsedMs:Math.round(performance.now()-start),pss:list.reduce((n,r)=>n+r.Pss,0),
            host:list[0].Pss,processes:list};
  }
  return {save,snap};
}
