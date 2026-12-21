// Reuse the pinned worker fixture's loopback-only server, process guard,
// unregister sequence and assertions. No changes to checked-in tests.
import {readFileSync as read, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const s=read('test/worker-lifetime.mjs','utf8');
assert.equal(createHash('sha256').update(s).digest('hex'),'f7abf12d0fbc94aeb559abdd6bbd13c26eb7b8884fbe53988366d487f841a73e');
const first=s.indexOf('  const owner = await ctx.newPage();');
const start=s.indexOf('  for (let i=0;i<rounds;i++) {');
const end=s.indexOf("  await checkpoint('unregistered',baseline);");
assert(first>0&&start>first&&end>start);
const head=s.slice(0,first)
 .replace("if (req.url === '/probe')",`if (req.url === '/echo.js') return res.writeHead(200,{'Content-Type':'text/javascript'}).end('onmessage=e=>postMessage(e.data)');
  if (req.url === '/probe')`)
 .replace("args,{stdio:",'args,{env:{...process.env,KS_FIXTURE_ORIGINS:origin},stdio:')
 .replace('console.log(name,stats);','await measure93(name,stats);');
const loops=s.slice(start,end)
 .replace('const result = await page.evaluate(async () => {',`if (control) assert.equal(await page.title(),'local');
    else {
    const result = await page.evaluate(async () => {`)
 .replace("    const check = i === 0 || i === rounds-1;", "    }\n    const check = true;")
 .replace("baseline+3","baseline+(control?1:3)")
 .replace("    const result = await page.evaluate(async () => {\n      const sw = navigator.serviceWorker;",`    if (control) assert.equal(await page.title(),'local');
    else {
    const result = await page.evaluate(async () => {
      const sw = navigator.serviceWorker;`)
 .replace("    assert.deepEqual(result,[url,'activated',true]);\n    await page.close();",`    assert.deepEqual(result,[url,'activated',true]);
    }
    await page.close();
    await checkpoint('removed '+(i+1),baseline);`);
const lib=`import {appendFileSync,existsSync,renameSync,writeFileSync} from 'node:fs';
const [mode,arm]=process.argv.slice(2);
assert(['stock','observed'].includes(mode)&&['workers','blank'].includes(arm));
const control=arm==='blank';
assert.equal(process.env.KS_MAX_ENGINES,'6');
assert.equal(process.env.ROUNDS,'80');
const filename='raw/'+mode+'-'+arm+'.jsonl';
let session;
async function measure93(stage,stats){
  const rollup=()=>Object.fromEntries([...readFileSync('/proc/'+host.pid+'/smaps_rollup','utf8')
    .matchAll(/^(Pss|Pss_Anon|Private_Dirty|SwapPss):\\s+(\\d+)/gm)].map(m=>[m[1],+m[2]]));
  const before=rollup();
  const row={stage,...stats,before};
  if (!/^(open|retained|removed|nav) /.test(stage)||/ (1|8|20|40|60|80)$/.test(stage)) {
    session??=await browser.newBrowserCDPSession();
    const {targetInfos}=await session.send('Target.getTargets');
    row.targets=targetInfos.map(x=>x.type).sort();
    if(stats.children===baseline)assert.equal(row.targets.filter(x=>x.endsWith('worker')).length,0);
    const marker=({collect:2,trimVM:3,trimAllocator:4})[stage]??1;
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
      assert.equal(row.snapshot.marker,marker);
      if(marker===2||marker===3)assert.equal(row.snapshot.ok,1);
    }
    await delay(10);
    row.after=rollup();
    console.log(mode,arm,stage,stats.children,row.before.Pss_Anon,row.after.Pss_Anon,
                ...(row.snapshot?[row.snapshot.seq,row.snapshot.workers,row.snapshot.regs]:[]));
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
  if(mode==='observed'){
    // All interventions are after the end of the ordinary controls.
    for(const op of ['collect','trimVM','trimAllocator'])await checkpoint(op,baseline);
  }
  console.log('PASS',mode,arm);
`;
writeFileSync('out/run93.mjs',lib+head+pre+loops+post+s.slice(s.lastIndexOf('} finally {')));
