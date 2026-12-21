import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync,readdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {colors} from './reference-png.mjs';
const env=process.env;
const {chromium}=createRequire(join(env.KITESURF_TEST_DEPS,'package.json'))('playwright-core');

function processKiB(dir) {
  return Number(/^Pss:\s+(\d+)/m.exec(readFileSync(dir + '/smaps_rollup', 'utf8'))[1]);
}

// Linux proportional set size counts shared pages only once across processes.
const treeKiB = pid => treeSample(pid, null);

// With a CPU snapshot, total the runtime deltas of surviving threads.
// A prior page may exit during this iteration. Subtracting tree totals
// would incorrectly subtract all the work done by that earlier page.
function treeSample(pid, cpu, seen = new Set(), breakdown) {
  if (seen.has(pid)) return 0;
  seen.add(pid);
  const dir = '/proc/' + pid;
  let sum = 0;
  try {
    if (!cpu) sum = processKiB(dir);
    for (const tid of readdirSync(dir + '/task')) {
      let children;
      try {
        const task = dir + '/task/' + tid;
        if (cpu) {
          const ms = Number(readFileSync(task + '/schedstat', 'utf8').split(' ')[0]) / 1e6;
          const delta = ms - (cpu.get(tid) ?? 0);
          sum += delta;
          if (breakdown?.root === pid) breakdown.hostMs += delta;
          cpu.set(tid, ms);
        }
        children = readFileSync(task + '/children', 'utf8');
      }
      catch (e) { if (e.code === 'ENOENT' || e.code === 'ESRCH') continue; throw e; }
      for (const child of children.trim().split(/\s+/)) if (child) sum += treeSample(Number(child), cpu, seen, breakdown);
    }
  } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e; }
  return sum;
}

async function browserEndpoint(host, stream) {
  let output = '';
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Endpoint timeout ' + output)), 15000);
      host.once('error', reject);
      host.once('exit', () => reject(new Error('Browser exited ' + output)));
      stream.on('data', function read(data) {
        output += data;
        const match = /ws:\/\/\S+(?=\s)/.exec(output);
        if (!match) return;
        stream.off('data', read);
        resolve(match[0]);
      });
    });
  } finally { clearTimeout(timer); }
}


async function withPage(kind,fn) {
  let host,browser;
  try {
    if (kind==='chromium') {
      browser=await chromium.launch({executablePath:env.CHROMIUM,chromiumSandbox:true});
      const page=await browser.newPage({viewport:{width:48,height:16},deviceScaleFactor:1});
      return await fn(page);
    }
    const dir=join(env.RUNNER_TEMP,kind);
    host=spawn(join(dir,'out/ks-serve'),['--port','0','--engine',join(dir,'out/ks-engine'),'--assets',join(dir,'out/assets')],{cwd:dir,stdio:['ignore','pipe','inherit']});
    browser=await chromium.connectOverCDP(await browserEndpoint(host,host.stdout));
    const page=await browser.contexts()[0].newPage();
    await page.setViewportSize({width:48,height:16});
    return await fn(page,host.pid);
  } finally {
    await browser?.close();
    if (host?.pid && host.exitCode===null && host.signalCode===null) {
      const ended=once(host,'exit');
      host.kill();
      await ended;
    }
  }
}

// Both patterns write the same multisets. Each assignment goes to a fresh
// element and the final longhand is the only difference between A and B.
function batch({grouped,size}) {
  const a='top: 1px; left: 2px; width: 3px; height: 4px;';
  const b='top: 1px; left: 2px; width: 3px; height: 5px;';
  let correct=0;
  for(let i=0;i<size;i++) {
    const style=document.createElement('div').style;
    const value=(grouped ? i<size/2 : i%2===0) ? a : b;
    style.cssText=value;
    if(style.cssText===value) correct++;
  }
  return correct;
}

async function compare(kind,round,grouped) {
  await withPage(kind,async (page,pid)=>{
    await page.setContent('<!doctype html><body></body>');
    const session=await page.context().newCDPSession(page);
    const {targetInfo:{targetId}}=await session.send('Target.getTargetInfo');
    const sample=()=>session.send('Kitesurf.getMemoryStats',{targetId});
    assert.equal(await page.evaluate(batch,{grouped,size:80}),80);
    const before=await sample();
    const cpu=new Map();
    treeSample(pid,cpu);
    const start=performance.now();
    let correct=0;
    for(let i=0;i<4;i++)correct+=await page.evaluate(batch,{grouped,size:200});
    const ms=performance.now()-start;
    const cpuMs=treeSample(pid,cpu);
    const after=await sample(),pssKiB=treeKiB(pid);
    assert.equal(correct,800);
    for (const report of [before,after]) {
      for (const key of ['collections','usedSize','totalSize','peakSize'])assert(Number.isFinite(report[key]),key);
    }
    console.log('CSS sample', JSON.stringify({kind,round,grouped,correct,ms,cpuMs,pssKiB,
      collections:after.collections-before.collections,usedDelta:after.usedSize-before.usedSize,
      usedSize:after.usedSize,totalSize:after.totalSize,peakSize:after.peakSize}));
    await session.detach();
  });
}

if(process.argv[2]==='pixels') {
const server=createServer((req,res)=>{
  const legacy=req.url==='/legacy';
  res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
  res.end((legacy?'':'<!doctype html>')+'<body style="margin:0;background:white"><div id="tile" style="width:32px;height:16px;position:absolute;top:0;left:0;background-color:'+(legacy?'336699':'#336699')+'"></div></body>');
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
try {
  for (const kind of ['chromium','stock','reuse']) {
    await withPage(kind,async page=>{
      for(const path of ['/standard','/legacy']) {
        await page.goto(base+path,{waitUntil:'load'});
        const read=()=>page.evaluate(()=>getComputedStyle(document.getElementById('tile')).backgroundColor);
        for (const edit of [false,true]) {
          if(edit)await page.evaluate(()=>document.getElementById('tile').style.setProperty('background-color','#cc8844','important'));
          const color=await read();
          assert.equal(color,edit?'rgb(204, 136, 68)':'rgb(51, 102, 153)');
          const pixels=colors(await page.screenshot(),48,16);
          for(let y=0;y<16;y++)for(let x=0;x<48;x++){
            const expected=x>=32 ? 0xffffff : edit ? 0xcc8844 : 0x336699;
            assert.equal(pixels.readUIntBE(3*(48*y+x),3),expected);
          }
          console.log('CSS pixels',kind,path,edit,color,'768/768');
        }
      }
    });
  }
} finally {server.close()}
} else {
assert.equal(process.argv[2],'cost');
for(let round=0;round<4;round++) {
  const seq=round%2 ? [false,true] : [true,false];
  for(const grouped of seq) {
    const order=(round===1||round===2) ? ['reuse','stock'] : ['stock','reuse'];
    for(const kind of order)await compare(kind,round,grouped);
  }
}
}
