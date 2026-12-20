// Measurement-only branch. No stream encoding or recorder changes.
// The 500-row scene fixture is copied from tools/bench-browser.mjs at 46a4482.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { colors } from './reference-png.mjs';
const { chromium } = createRequire(import.meta.url)('../examples/node_modules/playwright-core');
const workload = 'scene';
const rows = 500;
const vars = Array.from({length: 250}, (_, i) => '--v' + i + ':' + (i + 1) + 'px;').join('');
const style = `<!doctype html><style>
  :root{${vars}}body{margin:0;font:14px Arial}
  main{width:720px}.row{height:var(--v23);background:#eee}
  .row:nth-child(odd){background:#ddd}
  .row span{display:inline-block;width:var(--v179)}
  .row b{color:#145} .row.selected{height:32px}
</style>`;
const html = ['script', 'startup', 'scene'].includes(workload) ? style + `<main></main><script>
  const list = document.querySelector('main');
  for (let i = 0; i < ${rows}; i++) {
    const row = document.createElement('div');
    row.className = 'row';
    const name = document.createElement('span');
    name.textContent = 'Item ' + i;
    const desc = document.createElement('b');
    desc.textContent = 'Details';
    row.append(name, desc);
    list.appendChild(row);
  }
</script>` : style + '<main>' + Array.from({length:rows}, (_, i) =>
  `<div class="row"><span>Item ${i}</span><b>Details</b></div>`).join('') + '</main>';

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

const host = process.env.KS_HOST ? 'native' : 'node';
const width = 1280, height = 720, moves = [0, 1, 9, 33, 81, 177, 153, 145, 144, 48, 0];
const b64 = s => Buffer.from(s, 'base64');
const words = (...xs) => Buffer.from(new Uint32Array(xs).buffer);
const hash = buf => createHash('sha256').update(buf).digest('hex');
const median = a => {
  const s = a.slice().sort((a,b) => a-b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const output = {host, width, height, moves, base: '46a4482526174afeaf45aa19ba489dcb5365e8e0',
  run: process.env.GITHUB_SHA, actors: {}, series: {}};
const save = () => writeFileSync('out/scene92/' + host + '.json', JSON.stringify(output, null, 2) + '\n');
const child = spawn(process.env.KS_HOST || process.execPath,
  [...(process.env.KS_HOST ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
let browser;
try {
  const line = await Promise.race([once(child.stdout,'data').then(([b]) => String(b)),
    once(child, 'exit').then(()=>{throw Error('host failed to start')})]);
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(line)[0]);
  const context = browser.contexts()[0];
  const page = await context.newPage();
  await page.setViewportSize({width,height});
  const c = await context.newCDPSession(page);
  const manifest = await c.send('Kitesurf.getSceneHostManifest');
  const player = readFileSync('out/assets/scene_host.wasm');
  assert.equal(manifest.bytes, player.length);
  assert.equal(manifest.sha256, hash(player));
  assert.deepEqual([manifest.abi,manifest.wireVersion,manifest.retainedFrames,manifest.scrollDeltas],[4,18,true,true]);
  const programs = {goose:player};
  output.actors.goose = manifest;
  if (existsSync('out/reference/scene_host.wasm')) {
    const file = readFileSync('out/reference/scene_host.wasm');
    const m = JSON.parse(readFileSync('out/reference/scene_host.json'));
    assert.deepEqual([m.abi,m.wireVersion,m.sha256,m.bytes],[4,18,hash(file),file.length]);
    assert.equal(m.retainedFrames,true);
    output.actors.kitesurf = m;
    programs.kitesurf = file;
  }
  for (const [key, file] of Object.entries(programs)) {
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(file)),[]);
    console.log(key, file.length, 'bytes',hash(file));
  }
  const scenarios = [
    {kind:'scroll', steps:moves.length, apply:async i => {
      const actual = await page.evaluate(y => { window.scrollTo(0,y); return scrollY; }, moves[i]);
      assert.equal(actual, moves[i]);
    }},
    {kind:'text', steps:60, apply:async i => {
      await page.evaluate(x => document.querySelectorAll('b')[x%24].textContent='Updated '+x, i);
    }},
  ];
  const reset = async () => {
    await page.goto('about:blank');
    await page.setContent(html);
    await page.evaluate(() => window.scrollTo(0,0));
    assert.equal(await page.evaluate(()=>document.querySelectorAll('.row').length),500);
  };
  for (const {kind,steps,apply} of scenarios) {
    // Fresh full captures on a separate serial pass avoid consuming the recorder's saved base.
    const expected = [];
    await reset();
    for (let i=0;i<steps;i++) {
      await apply(i);
      const rgb = colors(b64((await c.send('Page.captureScreenshot',{format:'png'})).data), width,height);
      const raw = Buffer.alloc(8+width*height*4,255);
      words(width,height).copy(raw);
      for (let src=0,dst=8;src<rgb.length;src+=3,dst+=4) {
        raw[dst]=rgb[src]; raw[dst+1]=rgb[src+1]; raw[dst+2]=rgb[src+2];
      }
      if (kind==='text') assert.equal(await page.evaluate(x=>document.querySelectorAll('b')[x%24].textContent,i),'Updated '+i);
      expected.push(raw);
    }
    const modes = kind==='scroll' ? ['current','strip'] : ['current','forcedFull'];
    for (const mode of modes) {
      await reset();
      const label = kind+'-'+mode;
      let prev;
      const sequence = [];
      const report = output.series[label] = {frames:[], replay:{}, pssStartKiB:treeKiB(child.pid)};
      for (let i=0;i<steps;i++) {
        await apply(i);
        const dy = kind==='scroll' && i ? moves[i]-moves[i-1] : 0;
        const strip = mode==='strip' && i>0, top = dy>0 ? height-dy : 0;
        const options = strip ? {clip:{x:0,y:moves[i]+top,width,height:Math.abs(dy),scale:1}} :
          i && mode==='current' ? {allowPartial:true,sinceSeq:prev.seq,baseSeq:prev.seq} : {};
        const start = performance.now();
        const f = await c.send('Kitesurf.recordScene', {inlineResources:true,...options});
        const captureMs = performance.now()-start;
        assert(!f.error && !f.unchanged && f.sceneB64 && f.resourceBatchB64, f.error);
        const batch=b64(f.resourceBatchB64), scene=b64(f.sceneB64);
        assert.equal(scene.readUInt32LE(4),18);
        assert.equal(scene.readUInt32LE(8),width);
        assert.equal(scene.readUInt32LE(12),strip ? Math.abs(dy) : f.partial ? f.clip.h : height);
        assert.equal(f.scrollY,kind==='scroll'?moves[i]:0);
        if (f.partial) assert.equal(f.baseSeq,prev.seq);
        if (i && kind==='scroll') assert.equal(f.scrollDeltaY,dy);
        const op = strip ? 17 : f.partial ? 16 : 15;
        const header = strip ? words(f.seq,prev.seq,0,dy,0,top,1) :
          f.partial ? words(f.seq,f.baseSeq,0,f.clip.y-f.scrollY,1) : words(f.seq,1);
        const frame = {i,seq:f.seq,op,dy,rows:scene.readUInt32LE(12),captureMs,resource:batch.length,
          scene:scene.length,encoded:f.sceneB64.length+f.resourceBatchB64.length,playerArgs:header.length,
          pssKiB:treeKiB(child.pid),pixelHash:hash(expected[i])};
        if(strip) {
          const stride=4*width;
          frame.overlap = expected[i-1].subarray(8+stride*Math.max(0,dy),8+stride*(height+Math.min(0,dy)))
            .equals(expected[i].subarray(8+stride*Math.max(0,-dy),8+stride*(height-Math.max(0,dy))));
        }
        report.frames.push(frame);
        sequence.push({op,batch,input:Buffer.concat([header,scene])});
        prev = f;
      }
      const updates=report.frames.slice(1);
      const sum = key => updates.reduce((s,x)=>s+x[key],0);
      report.updates={n:updates.length,resource:sum('resource'),scene:sum('scene'),encoded:sum('encoded'),
        args:sum('playerArgs'), captureMs:median(updates.map(x=>x.captureMs)),
        maxPssKiB:Math.max(...updates.map(x=>x.pssKiB)), overlaps:updates.filter(x=>x.overlap).length,
        partials:updates.filter(x=>x.op===16).length};
      console.log(host,label,report.updates);
      save();
      for (const [name, wasm] of Object.entries(programs)) {
        if (mode==='strip' && name!=='goose') continue; // op 17 isn't a shared ABI operation.
        const {instance:{exports:e}}=await WebAssembly.instantiate(wasm);
        const call = (op,buf) => {
          const ptr=e.ks_alloc(buf.length);
          assert(ptr);
          new Uint8Array(e.memory.buffer,ptr,buf.length).set(buf);
          const span=e.ks_call(op,ptr,buf.length);
          e.ks_free(ptr,buf.length);
          const off=Number(span&0xffffffffn),len=Number(span>>32n);
          const view=Buffer.from(e.memory.buffer,off,len);
          const answer=Buffer.from(view);
          e.ks_free(off,len);
          return answer;
        };
        const r = report.replay[name] = {initialWasm:e.memory.buffer.byteLength,rounds:[],checks:0};
        // One warmup sequence, then five complete serial replays with exact pixel checks.
        for(let pass=0;pass<6;pass++) {
          const times=[];
          for(let i=0;i<steps;i++) {
            const {op,batch,input}=sequence[i];
            const start=performance.now();
            const loaded=call(1,batch);
            const out=call(op,input);
            const elapsed=performance.now()-start;
            assert.equal(loaded.length,4);
            if(!out.equals(expected[i])) {
              r.failure={pass,i,op,outBytes:out.length,expectedBytes:expected[i].length,
                firstMismatch:out.findIndex((x,j)=>x!==expected[i][j])};
              save(); throw Error('Pixel mismatch '+label+' '+name+' '+JSON.stringify(r.failure));
            }
            r.checks++;
            if (i) times.push(elapsed);
          }
          if (pass) r.rounds.push({medianMs:median(times),totalMs:times.reduce((a,b)=>a+b,0)});
        }
        r.peakWasm=e.memory.buffer.byteLength;
        r.medianMs=median(r.rounds.map(x=>x.medianMs));
        console.log(label,name,r.checks,'frames checked, ms',r.medianMs,'linear memory',r.peakWasm);
        save();
      }
    }
  }
  await c.detach();
  await page.close();
} finally {
  save();
  if (browser) await browser.close();
  child.kill();
}
