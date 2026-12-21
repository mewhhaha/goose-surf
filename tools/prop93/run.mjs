// Reuse the pinned worker fixture's loopback-only server, process guard,
// unregister sequence and assertions. No changes to checked-in tests.
import {readFileSync as read, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const s=read('test/worker-lifetime.mjs','utf8');
assert(['0c760e503cccebe4c60e8be544255af8eee1d4c44c8319db8bc6ab0b6ee5d281','f7abf12d0fbc94aeb559abdd6bbd13c26eb7b8884fbe53988366d487f841a73e'].includes(createHash('sha256').update(s).digest('hex')));
const first=s.indexOf('  const owner = await ctx.newPage();');
const start=s.indexOf('  for (let i=0;i<rounds;i++) {');
const end=s.indexOf("  await checkpoint('unregistered',baseline);");
assert(first>0&&start>first&&end>start);
const head=s.slice(0,first)
 .replace('  const ctx = await browser.newContext();', '  for(cycle=1;cycle<=cycles;cycle++){\n  const ctx = await browser.newContext();')
 .replace('async function checkpoint(name,expected) {','async function checkpoint(name,expected) {\n  const waited=performance.now();')
 .replace('      return stats.children;', '      if(trial)trial.waitMs+=performance.now()-waited;\n      return stats.children;')
 .replace("if (req.url === '/probe')",`if (req.url === '/echo.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end('onmessage=e=>postMessage(e.data)');
  if (req.url === '/probe')`)
 .replace("args,{stdio:",'args,{env:{...process.env,KS_FIXTURE_ORIGINS:origin},stdio:')
 .replace('console.log(name,stats);','await measure93(name,stats);');
const loops=s.slice(start,end)
 .replaceAll('    const url =', '    trial.opNs.push(process.hrtime.bigint().toString()); const startOp=performance.now();\n    const url =')
 .replaceAll('    await page.goto(url);', '    const loadStart=performance.now(); await page.goto(url); trial.loads.push(performance.now()-loadStart);')
 .replace('const result = await page.evaluate(async () => {',`if (control) assert.equal(await page.title(),'local');
    else {
    const result = await page.evaluate(async () => {`)
 .replace("    const check = i === 0 || i === rounds-1;", "    }\n    trial.open.push(performance.now()-startOp);\n    const check = true;")
 .replace("baseline+3","baseline+(control?1:3)")
 .replace("    const result = await page.evaluate(async () => {\n      const sw = navigator.serviceWorker;",`    if (control) assert.equal(await page.title(),'local');
    else {
    const result = await page.evaluate(async () => {
      const sw = navigator.serviceWorker;`)
 .replace("    assert.deepEqual(result,[url,'activated',true]);\n    await page.close();",`    assert.deepEqual(result,[url,'activated',true]);
    }
    await page.close();
    trial.remove.push(performance.now()-startOp);
    await checkpoint('removed '+(i+1),baseline);`);
const lib=`import {appendFileSync,existsSync,renameSync,writeFileSync} from 'node:fs';
const [mode,arm,series]=process.argv.slice(2);
const cycles=arm==='workers'?2:1;
let cycle,trial,session;
const threads=new Map();
function cpu(includeTree=true){
  // Per-thread host CPU and inclusive clock ticks of host + surviving
  // engine parent, including child time folded in by waitpid.
  const dir='/proc/'+host.pid+'/task/';
  let hostMs=0;
  const procs=new Set([host.pid]);
  for(const tid of readdirSync(dir)){
    try{
      const now=Number(readFileSync(dir+tid+'/schedstat','utf8').split(' ')[0])/1e6;
      hostMs+=now-(threads.get(tid)??0);
      threads.set(tid,now);
      for(const p of readFileSync(dir+tid+'/children','utf8').trim().split(/ +/))if(p)procs.add(Number(p));
    }catch(e){if(!['ENOENT','ESRCH'].includes(e.code))throw e;}
  }
  let ticks=0;
  for(const pid of includeTree?procs:[]){
    const data=readFileSync('/proc/'+pid+'/stat','utf8');
    ticks+=data.slice(data.lastIndexOf(')')+2).split(' ').slice(11,15).map(Number).reduce((a,b)=>a+b,0);
  }
  return {hostMs,ticks,procs:procs.size};
}
assert(['stock','observed','timed'].includes(mode)&&['workers','blank'].includes(arm));
const control=arm==='blank';
assert.equal(process.env.KS_MAX_ENGINES,'6');
assert.equal(process.env.ROUNDS,'80');
const filename='raw/'+mode+'-'+arm+'-'+series+'.jsonl';
async function measure93(stage,stats){
  const rollup=()=>Object.fromEntries([...readFileSync('/proc/'+host.pid+'/smaps_rollup','utf8')
    .matchAll(/^(Pss|Pss_Anon|Private_Dirty|SwapPss):\\s+(\\d+)/gm)].map(m=>[m[1],+m[2]]));
  const before=rollup();
  const row={stage,cycle,timeNs:process.hrtime.bigint().toString(),...stats,before};
  if (!/^(open|retained|removed|nav) /.test(stage)||/ (1|8|20|40|60|80)$/.test(stage)) {
    session??=await browser.newBrowserCDPSession();
    const {targetInfos}=await session.send('Target.getTargets');
    row.targets=targetInfos.map(x=>x.type).sort();
    if(stats.children===baseline)assert.equal(row.targets.filter(x=>x.endsWith('worker')).length,0);
    const marker=1;
    if(mode==='observed'){
      assert(!existsSync('out/mark93'));
      writeFileSync('out/next93',String(marker));
      renameSync('out/next93','out/mark93');
    }
    await session.send('Browser.getVersion');
    if(mode==='observed'){
      for(let i=0;i<200&&existsSync('out/mark93');i++)await delay(5);
      assert(!existsSync('out/mark93'));
      row.snapshot=JSON.parse(readFileSync('out/report93','utf8'));
      if(['navIdle','reloaded'].includes(stage)){
        const m=row.snapshot;
        assert.deepEqual([m.workers,m.regs,m.shared,m.versions,m.liveTimers],[0,0,0,0,0]);
      }
    }
    await delay(10);
    row.after=rollup();
    if(['warm','retained 80','closedIdle','navIdle','reloaded'].includes(stage))
      console.log(mode,arm,series,cycle,stage,row.before.Pss_Anon,row.snapshot?.slots,row.snapshot?.occupied);
  }
  appendFileSync(filename,JSON.stringify(row)+'\\n');
}
`;
const pre=`
  assert.equal(baseline,1);
  const owner=await ctx.newPage();
  await owner.goto(origin+'/start/');
  // Warm both arms with identical dedicated messaging and explicit stop.
  for(let i=1;i<=8;i++){
    assert.equal(await owner.evaluate(k=>new Promise((resolve,reject)=>{
      const w=window.echo93=new Worker('/echo.js');
      w.onerror=e=>reject(new Error(e.message));
      w.onmessage=e=>resolve(e.data);
      w.postMessage(k);
    }),i),i);
    if(i===1||i===8)await checkpoint('dedicated active '+i,baseline+2);
    await owner.evaluate(()=>{window.echo93.terminate();delete window.echo93;});
    await checkpoint('dedicated stopped '+i,baseline+1);
  }
  await owner.goto(origin+'/after/');
  assert.equal(await owner.title(),'local');
  await owner.close();
  await checkpoint('warm',baseline);
  const start=cpu(),begin=performance.now();
  assert.equal(start.procs,2);
  trial={cycle,waitMs:0,loads:[],reloads:[],open:[],remove:[],opNs:[]};
`;
const post=`
  await checkpoint('unregistered',baseline);
  await delay(250);
  await checkpoint('unregisteredIdle',baseline);
  const verify=await ctx.newPage();
  await verify.goto(origin+'/page0/');
  assert.deepEqual(await verify.evaluate(async()=>[(await navigator.serviceWorker.getRegistrations()).length,!!navigator.serviceWorker.controller]),[0,false]);
  await verify.close();
  await ctx.close();
  await checkpoint('closed',baseline);
  await delay(2000);
  await checkpoint('closedIdle',baseline);
  const next=await browser.newContext();
  for(let i=1;i<=24;i++){
    const p=await next.newPage();
    await p.goto(origin+'/plain'+i+'/');
    assert.equal(await p.title(),'local');
    await p.close();
    await checkpoint('nav '+i,baseline);
  }
  await next.close();
  await delay(2000);
  await checkpoint('navIdle',baseline);
  const stop=cpu();
  assert.equal(stop.procs,2);
  trial.elapsedMs=performance.now()-begin;
  trial.activeMs=trial.elapsedMs-trial.waitMs-4250;
  trial.hostMs=stop.hostMs;
  trial.treeMs=(stop.ticks-start.ticks)*1000/Number(process.env.CLOCK_TICKS);
  assert(trial.activeMs>0 && trial.treeMs>0);
  // Standalone reload controls are outside the timed worker interval.
  const reloadCtx=await browser.newContext(),reload=await reloadCtx.newPage();
  await reload.goto(origin+'/plain/');
  const beforeReload=cpu(false);
  for(let n=0;n<40;n++){
    const t=performance.now();
    await reload.reload();
    trial.reloads.push(performance.now()-t);
    assert.equal(await reload.title(),'local');
  }
  const afterReload=cpu(false);
  trial.reloadHostMs=afterReload.hostMs;
  assert.deepEqual(await reload.evaluate(async()=>{
    const obj={owner:document.body};Object.defineProperty(obj,'alias',{get(){return this.owner}});
    const alias=obj.alias;
    await new Promise(r=>setTimeout(r,10));
    return [obj.owner===obj.alias,alias===document.body,(await navigator.serviceWorker.getRegistrations()).length];
  }),[true,true,0]);
  await reloadCtx.close();
  await checkpoint('reloaded',baseline);
  assert.equal(trial.open.length,80);
  assert.equal(trial.remove.length,80);
  assert.equal(trial.loads.length,160);
  appendFileSync(filename,JSON.stringify({cycle,stage:'trial',trial})+'\\n');
  console.log('PASS',mode,arm,series,cycle,trial.activeMs,trial.hostMs,trial.treeMs);
  trial=null;
  }
`;
writeFileSync('out/run93.mjs',lib+head+pre+loops+post+s.slice(s.lastIndexOf('} finally {')));
