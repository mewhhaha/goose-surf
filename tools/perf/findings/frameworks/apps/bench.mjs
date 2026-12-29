// Drives the apps with real clicks and keys in the ordinary build and in Chromium, and times each step.
//   cd tools/perf/findings/frameworks/apps && npm install --legacy-peer-deps && npm run build
//   node bench.mjs antd svelte         (no name: all apps)
// RUNS=5  ONLY=goose|chromium  STEPS=check,dialog  BUILD=dir  JSON_OUT=file. "shot" is a screenshot right after the step.
import{start}from'./server.mjs';import{apps}from'./steps.mjs';import{step,wait,settle}from'./drive.mjs';import{spawn}from'node:child_process';import{createRequire}from'node:module';import{readdirSync,readFileSync,writeFileSync}from'node:fs';import{join,resolve}from'node:path';
const root=resolve(import.meta.dirname,'../../../../..'),{chromium}=createRequire(root+'/examples/package.json')('playwright-core');
const names=process.argv.slice(2).length?process.argv.slice(2):Object.keys(apps),runs=+(process.env.RUNS??3),build=resolve(process.env.BUILD??root+'/out');
const{s,origin}=await start();const med=a=>a.toSorted((x,y)=>x-y)[a.length>>1];const res={};
for(const kind of process.env.ONLY?[process.env.ONLY]:['goose','chromium']){let host,b;
 if(kind==='chromium')b=await chromium.launch({executablePath:process.env.CHROMIUM??'/opt/pw-browsers/chromium'});else{host=spawn(join(build,'ks-serve'),['--port','0','--engine',join(build,'ks-engine'),'--assets',join(build,'assets')],{stdio:['ignore','pipe','inherit'],env:{...process.env,KS_FIXTURE_ORIGINS:origin}});let t='';b=await chromium.connectOverCDP(await new Promise(ok=>host.stdout.on('data',d=>{const m=/ws:\/\/\S+(?=\s)/.exec(t+=d);if(m)ok(m[0])})))}
 for(const n of names){const a=apps[n],r=res[n]??={};
  for(let i=0;i<runs;i++){const ctx=await b.newContext({viewport:{width:1280,height:800}}),page=await ctx.newPage();const errs=[];page.on('pageerror',e=>errs.push(e.message));const cdp=await ctx.newCDPSession(page);
   const put=(k,v)=>((r[k]??={})[kind]??=[]).push(v);
   try{const t=performance.now();await page.goto(origin+(a.path??'/'+n),{waitUntil:'commit'});await wait(cdp,a.ready);put('load',performance.now()-t);const t2=performance.now();await page.screenshot({animations:'allow',caret:'initial'});put('load shot',performance.now()-t2);await settle(page);
    for(const st of a.steps){if(process.env.STEPS&&!process.env.STEPS.split(',').includes(st.name))continue;try{const x=await step(page,cdp,st);put(x.name,x.ms);put(x.name+' shot',x.shot)}catch(e){if(!i)console.log('FAIL',kind,n,st.name,e.message.slice(0,200));if(/closed|crash/i.test(e.message))break}}
   }catch(e){if(!i)console.log('FAIL',kind,n,'load',e.message.slice(0,200))}
   if(errs.length&&!i)console.log('ERR',kind,n,errs.slice(0,3));await ctx.close().catch(()=>{})}}
 await b.close();host?.kill()}
for(const n of names){console.log('\n## '+n+'   goose / chromium, ms (screenshot after)');for(const k of Object.keys(res[n]))if(!k.endsWith(' shot')){const f=(o,q)=>o?.[q]?med(o[q]).toFixed(0):'-';const x=res[n][k],y=res[n][k+' shot'];console.log(k.padEnd(14),(f(x,'goose')+' / '+f(x,'chromium')).padEnd(14),'x'+(med(x.goose??[0])/med(x.chromium??[NaN])).toFixed(1).padEnd(7),'shot',f(y,'goose')+' / '+f(y,'chromium'))}}
if(process.env.JSON_OUT)writeFileSync(process.env.JSON_OUT,JSON.stringify(res));s.close();s.closeAllConnections();
