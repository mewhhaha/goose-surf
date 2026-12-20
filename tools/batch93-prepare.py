"""Copy verified local payloads from the exact browser and collector fixtures."""
from pathlib import Path
import hashlib,json
def source(f,h):
    s=Path(f).read_bytes()
    assert hashlib.sha256(s).hexdigest()==h,f
    return s.decode()
def once(s,a,b,n=1):
    assert s.count(a)==n,a
    return s.replace(a,b)
s=source('tools/bench-browser.mjs','fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3')
gc=source('test-engine-gc.py','fccbf9a70ff238a8e11af278a2500e01a316039fa0204f3351ccb385ae21ae62')
cyclic=gc.split('churn = """')[1].split('"""')[0]
retained=gc.split('# Module imports an i32')[1].split('"""')[1].strip()
assert 'items.set(1' in retained and '4000' in cyclic
pre=s[:s.index('// Measure callback cadence')]
pre=once(pre,"const session = await server.newBrowserCDPSession();","const session = refSession = await server.newBrowserCDPSession();")
pre=once(pre,'const dir = cmd.arguments.find',"assert(!cmd.arguments.includes('--no-sandbox'));\n    const dir = cmd.arguments.find")
heap=s[s.index('async function heapSampler'):s.index('// Four documents keep')]
heap=once(heap,"if (mode === 'forced') await session.send('Kitesurf.boaForceCollect',{targetId});","assert.equal(mode,'normal');")
chunk=s[s.index('async function measureChurn('):s.index('async function measureLifetime(')]
ready=chunk[chunk.index('        const ready ='):chunk.index('        if (!ready)')]
payload=chunk[chunk.index('        const result = workload'):chunk.index("        if (result === 'unavailable')")]
reuse=once(payload,'item = new WebAssembly.Instance(window.moduleUnderTest);','item = window.firstItem || new WebAssembly.Instance(window.moduleUnderTest);')
reuse=once(reuse,'const m = stage ===', 'const m = window.firstItem || (stage ===')
reuse=once(reuse,'{f(){}}}).exports.m;', '{f(){}}}).exports.m);')
reuse=once(reuse,"            root.replaceChildren();","            if(i) return root.childElementCount===300 && window.firstItem.textContent==='row 0';\n            root.replaceChildren();")
def body(p):
    return 'async (page,stage,i)=>{\n'+p+'\nreturn result;\n}'
driver=pre+heap+"""
import {run} from './batch93.mjs';
let refSession;
assert(['goose','chromium','kitesurf'].includes(target));
if(target==='goose')assert.equal(env.KS_HOST,'out/ks-serve');
if(target==='chromium')assert.equal(env.CHROMIUM_SANDBOX,'1');
assert(!env.HEAP_STATS&&!env.CPU_TIME);
const ready=async(page,stage)=>{
"""+ready+"""
return ready;
};
const operation="""+body(payload)+""";
const reused="""+body(reuse)+""";
try{
 const lane=await launch(target);
 await run({...lane,refSession,operation,reused,ready,heapSampler,cyclic:"""+json.dumps(cyclic)+""",retained:"""+json.dumps(retained)+"""});
} finally {await Promise.all(close.map(stop=>stop()));}
"""
Path('tools/batch93-run.mjs').write_text(driver)
# Keep the exact worker test and all original assertions. New samples identify the
# page before worker creation, in-service engines, and the no-client interval.
w=source('test/worker-lifetime.mjs','f7abf12d0fbc94aeb559abdd6bbd13c26eb7b8884fbe53988366d487f841a73e')
w="""import {startSeries} from './batch93-sample.mjs';
const kind=process.argv[2];
const blank=process.env.SERIES==='blank';
assert(['goose','chromium'].includes(kind));
assert.equal(process.env.ROUNDS,'80');
let series,session,rootPid;
"""+w
w=once(w,"if (!host) return;", """if (!host) {
    await series.check(name,0,false);
    return;
  }""")
w=once(w,"      console.log(name,stats);","""      await series.check(name,0,false);
      console.log(name,stats);""")
w=once(w,"browser = await chromium.launch({executablePath:process.env.CHROMIUM});","""assert.equal(process.env.CHROMIUM_SANDBOX,'1');
    browser=await chromium.launch({executablePath:process.env.CHROMIUM,chromiumSandbox:true,args:['--enable-automation']});
    session=await browser.newBrowserCDPSession();
    const cmd=await session.send('Browser.getBrowserCommandLine');
    assert(!cmd.arguments.includes('--no-sandbox'));
    const {processInfo}=await session.send('SystemInfo.getProcessInfo');
    rootPid=processInfo.find(p=>p.type==='browser').id;""")
w=once(w,"args,{stdio:['ignore','pipe','inherit']}","args,{env:{...process.env,KS_FIXTURE_ORIGINS:origin},stdio:['ignore','pipe','inherit']}")
w=once(w,'  const ctx = await browser.newContext();',"""  if(host)assert.equal(process.env.KS_MAX_ENGINES,'6');
  series=startSeries(host?.pid??rootPid,kind,session);
  const ctx = await browser.newContext();""")
w=once(w,'  const owner = await ctx.newPage();',"""  if(blank){
    for(let k=0;k<rounds*2;k++){
      const i=k<rounds?k:2*rounds-1-k;
      const page=await ctx.newPage();
      await page.goto(origin+'/page'+i+'/');
      assert.equal(await page.title(),'local');
      await checkpoint((k<rounds?'open ':'reopen ')+(i+1),baseline+1);
      await page.close();
      await checkpoint((k<rounds?'retained ':'removed ')+(i+1),baseline);
    }
  }else{
  const owner = await ctx.newPage();""")
w=once(w,"    const check = i === 0 || i === rounds-1;","    const check = true;")
w=once(w,"    await page.goto(url);", """    await page.goto(url);
    await checkpoint('before workers '+(i+1),baseline+1);""",2)
# A revisit can already have a service worker. Do not infer a page/worker split.
a,b=w.split('  for (let i=rounds-1;i>=0;i--) {')
b=once(b,"    await checkpoint('before workers '+(i+1),baseline+1);","    await series.check('reopen '+(i+1),0,false);")
w=a+'  for (let i=rounds-1;i>=0;i--) {'+b
w=once(w,"    assert.deepEqual(result,[url,'activated',true]);\n    await page.close();","""    assert.deepEqual(result,[url,'activated',true]);
    await page.close();
    await checkpoint('removed '+(i+1),baseline);""")
w=once(w,"  await checkpoint('unregistered',baseline);","""  }
  await checkpoint('unregistered',baseline);
  await delay(250);await series.check('lastClose250',0,false);
  await delay(1750);await series.check('lastClose2000',0,false);""")
w=once(w,"  console.log('Revisited and removed',rounds,'registrations');","""  await delay(250);await series.check('contextClose250',0,false);
  await delay(1750);await series.check('contextClose2000',0,false);
  console.log(blank?'Empty visit pairs':'Revisited and removed',rounds,blank?'complete':'registrations');""")
Path('tools/batch93-worker.mjs').write_text(w)
