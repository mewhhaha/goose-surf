import assert from 'node:assert/strict';
import {crc32} from 'node:zlib';
import {controls} from './png93-proof.mjs';
import {readFileSync} from 'node:fs';
const {ARM,SERIES,MODE,ROUND}=process.env;
const observed=MODE==='observe';
const patterns={three:n=>n%3,four:n=>n%4,six:n=>n%6,distinct:n=>n%6,disabled:n=>n%6,
  unique:n=>n,pairs:n=>Math.floor(n/2)%6,blocks:n=>n%3+(n>=360?3:0),
  touch:n=>[0,1,2,0,3,0,1,2,3,2,0,1][n%12]};
const palette=[0x13579b,0x8a2047,0x28ac51,0xbc0642,0x3456a1,0x091828];
function fifo(lengths,events) {
  const q=[];let n=0,h=0,c=0,x=0,f=0,charge=0,high=0;
  const inactive=SERIES==='disabled';
  for(let i=0;i<720;i++){
    const key=patterns[SERIES](i),bytes=256000+2*(lengths[SERIES==='distinct'?key:0]+1+String(key).length);
    n++;
    if(q.some(e=>e.key===key))h++;
    else if(!inactive) {
      if(ARM==='copy' && SERIES!=='distinct' && q.length)c++;
      f++;q.push({key,bytes});charge+=bytes;
      while(q.length>64 || charge>1048576){charge-=q.shift().bytes;x++;}
    }
    high=Math.max(high,charge);
    if(n<=9 || n===360 || n===720)assert.deepEqual(events.shift(),{
      n,h,c,r:n-h-c,f,x,aliases:0,high,over:0,fifo:q.map(e=>e.key%10),charge,items:q.length,disabled:inactive
    });
  }
  assert.equal(events.length,0);
}
export async function measurePNG({kind,context,pid},treeSample,heapSampler) {
  assert.equal(kind,'goose');
  const page=await context.newPage();
  const events=[];
  if(observed)page.on('console',msg=>{
    const text=msg.text();
    if(text.startsWith('PNG93 ')) events.push(JSON.parse(text.slice(6)));
  });
  try {
    if(SERIES==='proof'){
      await controls(page,context);
      await ownership(page,context,events);
      return;
    }
    assert.equal(process.env.KS_HOST,'out/ks-serve');
    await page.goto('data:text/html,<main></main>');
    const session=await context.newCDPSession(page);
    if(SERIES==='disabled'){await session.send('Network.enable');await session.send('Network.setCacheDisabled',{cacheDisabled:true});}
    const lengths=await page.evaluate(palette=>{
      window.surfCtx=document.createElement('canvas').getContext('2d');
      const c=surfCtx.canvas;
      c.width=320;c.height=200;
      window.urlList=palette.map(v=>{
        surfCtx.fillStyle='#'+v.toString(16).padStart(6,'0');
        surfCtx.fillRect(0,0,320,200);return c.toDataURL();
      });
      window.loads=0;window.errors=0;
      if(new Set(urlList).size!==6)throw Error('missing distinct rasters');
      return urlList.map(s=>s.length);
    },palette);
    const cpu=new Map(),tree=new Set(),times=[],memory=[];
    // Navigation can leave an exited page until the next 100 ms factory
    // sweep. Settle before any image request or timing in both arms.
    await new Promise(resolve=>setTimeout(resolve,300));
    treeSample(pid,null,tree);
    const names=Array.from(tree,p=>readFileSync('/proc/'+p+'/comm','utf8').trim());
    console.log('TREE93',JSON.stringify([ARM,SERIES,ROUND,names]));
    assert.equal(names[0],'ks-serve');
    assert(names.length>=3 && names.slice(1).every(s=>s==='ks-engine'));
    const initial=new Set();
    treeSample(pid,cpu,initial);
    assert.deepEqual(initial,tree);
    const start=performance.now();
    for(let b=0;b<120;b++){
      const keys=Array.from({length:6},(_,j)=>patterns[SERIES](6*b+j));
      const tick=performance.now();
      const result=await page.evaluate(async ([keys,different,b])=>{
        for(let i=0;i<6;i++) {
          const item=new Image();
          const url=urlList[different?keys[i]:0]+'#'+keys[i];
          item.onload=()=>{loads++;};item.onerror=()=>{errors++;};
          item.src=url;await item.decode();
          if(!item.complete || item.currentSrc!==url || item.naturalWidth!==320 || item.naturalHeight!==200)return false;
          if(!b&&!i)window.firstItem=item;
          if(i===5)window.lastItem=item;
        }
        surfCtx.clearRect(0,0,320,200);surfCtx.drawImage(firstItem,0,0);
        return surfCtx.getImageData(22,31,1,1).data[0]===19;
      },[keys,SERIES==='distinct',b]);
      times.push(performance.now()-tick);
      assert.equal(result,true);
      const seen=new Set(),pss=treeSample(pid,null,seen);
      assert.deepEqual(seen,tree);
      assert(pss>0);memory.push(pss);
    }
    const elapsed=performance.now()-start;
    const split={root:pid,hostMs:0};
    const finalTree=new Set();
    const cpuMs=treeSample(pid,cpu,finalTree,split);
    assert.deepEqual(finalTree,tree);
    assert(cpuMs>0);
    await page.waitForFunction(()=>loads+errors===720);
    const tail=await page.evaluate(()=>{
      surfCtx.drawImage(lastItem,0,0);
      return [loads,errors,firstItem.currentSrc===urlList[0]+'#0',...surfCtx.getImageData(22,31,1,1).data];
    });
    const val=palette[SERIES==='distinct'?5:0];
    assert.deepEqual(tail,[720,0,true,val>>16,(val>>8)&255,val&255,255]);
    const probe=await heapSampler(context,page,'normal');
    const stats=await probe.read();await probe.close();await session.detach();
    assert.equal(stats.liveRealms,1);
    if(observed) {
      const last=events.at(-1);
      console.log('COUNTS93',JSON.stringify([ARM,SERIES,last]));
      fifo(lengths,events);
    } else {
      const sum=times.reduce((a,b)=>a+b,0);
      const p95=a=>[...a].sort((a,b)=>a-b)[Math.ceil(0.95*a.length)-1];
      const late=memory.slice(59),avg=late.reduce((a,b)=>a+b,0)/late.length;
      const slope=late.reduce((s,v,i)=>s+(i-30)*(v-avg),0)/(6*18910);
      console.log('TIME93',JSON.stringify([ARM,SERIES,ROUND,...[cpuMs,split.hostMs,sum,p95(times),p95(times.slice(60)),elapsed].map(v=>+v.toFixed(3)),
        memory[19],memory[59],memory.at(-1),Math.max(...memory),+slope.toFixed(3),stats.collections,stats.activeImages,stats.imageBytes]));
    }
  } finally {await page.close();}
}

// A separate correctness fixture. No forced collection in the timing series.
async function ownership(page,context,events) {
  await page.goto('data:text/html,<!doctype html><body></body>');
  events.length=0;
  const session=await context.newCDPSession(page);
  await session.send('Network.enable');
  const init=await page.evaluate(async ()=>{
    const c=document.createElement('canvas');
    c.width=320;c.height=200;
    const ctx=window.pen=c.getContext('2d');
    ctx.fillStyle='#13579b';ctx.fillRect(0,0,c.width,c.height);
    window.png=c.toDataURL();window.loads=0;
    window.assign=async (url,policy=false)=>{
      const img=new Image();
      if(policy)img.setAttribute('referrerpolicy','no-referrer');
      const ready=new Promise((resolve,reject)=>{
        img.onload=()=>{loads++;resolve();};img.onerror=()=>reject(Error('failed load'));
      });
      img.src=url;
      const immediate=img.complete;
      await Promise.all([img.decode(),ready]);
      if(!img.complete||img.currentSrc!==url)throw Error('response identity');
      return {img,immediate};
    };
    const a=await assign(png+'#0'), b=await assign(png+'#1'), hit=await assign(png+'#0'), pol=await assign(png+'#2',true);
    window.saved=b.img;
    window.pattern=pen.createPattern(a.img,'repeat');
    window.bitmap=await createImageBitmap(b.img);
    return [a.immediate,b.immediate,hit.immediate,pol.immediate,loads];
  });
  assert.deepEqual(init,[false,false,true,false,4]);
  await session.send('Network.clearBrowserCache');
  const load=key=>page.evaluate(async n=>(await assign(png+'#'+n)).immediate,key);
  assert.equal(await load(0),false);
  await session.send('Network.setCacheDisabled',{cacheDisabled:true});
  assert.equal(await load(0),false);
  assert.equal(await load(0),false);
  await session.send('Network.setCacheDisabled',{cacheDisabled:false});
  assert.equal(await load(0),false);
  assert.equal(await load(1),false);
  if(observed){
    assert.equal(events.length,9);
    assert.deepEqual(events.map(e=>e.c),ARM==='copy'?[0,1,1,1,1,1,1,1,2]:Array(9).fill(0));
    assert.deepEqual(events.map(e=>e.disabled),[false,false,false,false,false,true,true,false,false]);
    assert.equal(events.at(-1).h,1);assert.equal(events.at(-1).aliases,0);
  }
  await page.evaluate(async()=>{for(let i=10;i<22;i++)await assign(png+'#'+i);});
  await session.send('Network.clearBrowserCache');
  await session.send('HeapProfiler.collectGarbage');
  const verify=()=>page.evaluate(async()=>{
    const seen=[];
    await saved.decode();
    for(const img of [saved,bitmap,null]){
      pen.clearRect(0,0,320,200);
      if(img)pen.drawImage(img,0,0);else{pen.fillStyle=pattern;pen.fillRect(0,0,320,200);}
      seen.push(...pen.getImageData(19,22,1,1).data);
    }
    return [loads,saved.currentSrc===png+'#1',...seen];
  });
  const px=[19,87,155,255];
  assert.deepEqual(await verify(),[21,true,...px,...px,...px]);
  await page.evaluate(async()=>{
    pen.fillStyle='#8a2047';pen.fillRect(0,0,320,200);
    const other=pen.canvas.toDataURL();
    for(let i=0;i<6;i++)await assign(other+'#'+i);
  });
  await session.send('HeapProfiler.collectGarbage');
  assert.deepEqual(await verify(),[27,true,...px,...px,...px]);
  await session.detach();
  // Two valid non-eligible PNGs. One contains an upright-to-rotated
  // EXIF transform. The other is a single-frame APNG.
  const png=Buffer.from(await page.evaluate(()=>png.split(',')[1]),'base64');
  function chunk(name,payload){
    const block=Buffer.alloc(12+payload.length);
    block.writeUInt32BE(payload.length);block.write(name,4);payload.copy(block,8);
    block.writeUInt32BE(crc32(block.subarray(4,-4)),block.length-4);
    return block;
  }
  const ac=Buffer.alloc(8);ac.writeUInt32BE(1);
  const frame=Buffer.alloc(26);frame.writeUInt32BE(320,4);frame.writeUInt32BE(200,8);frame.writeUInt16BE(1,20);frame.writeUInt16BE(10,22);
  const exif=Buffer.from('4d4d002a00000008000101120003000000010006000000000000','hex');
  const urls=[[chunk('eXIf',exif)],[chunk('acTL',ac),chunk('fcTL',frame)]].map(chunks=>
    'data:image/png;base64,'+Buffer.concat([png.subarray(0,33),...chunks,png.subarray(33)]).toString('base64'));
  const sub=await context.newPage();
  try{
    const records=[];
    if(observed)sub.on('console',msg=>{const t=msg.text();if(t.startsWith('PNG93 '))records.push(JSON.parse(t.slice(6)));});
    await sub.goto('data:text/html,<body></body>');
    assert.deepEqual(await sub.evaluate(async urls=>{
      const shapes=[];
      for(const src of urls)for(let j=0;j<2;j++){
        const i=new Image();i.src=src+'#'+j;await i.decode();
        shapes.push([i.naturalWidth,i.naturalHeight,i.currentSrc===src+'#'+j]);
      }
      return shapes;
    },urls),[[200,320,true],[200,320,true],[320,200,true],[320,200,true]]);
    if(observed){assert.equal(records.length,4);assert.equal(records.at(-1).c,0);assert.equal(records.at(-1).r,4);}
  }finally{await sub.close();}
  console.log('PROOF93 cached, cleared, disabled, request policy, detached, bitmap, pattern, GC, orientation and APNG passed');
}
