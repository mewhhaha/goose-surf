// Isolated #92 evidence only. Use one fresh browser and one client per sample.
// Same local document, WebSocket accounting and replay checks as scene-strips.mjs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { colors } from '../tools/reference-png.mjs';
import { scenePlayer, fields } from './scene-stream.mjs';

const width = 1280, height = 720;

const html = '<!doctype html><style>body{margin:0;font:14px Arial}div{height:24px;background:#eee;width:720px}' +
  'div:nth-child(odd){background:#ddd}span{display:inline-block;width:180px}b{color:#145}</style>' +
  Array.from({length:500},(_,i)=>'<div><span>Item '+i+'</span><b contenteditable>Details</b></div>').join('');
const url = 'data:text/html,' + encodeURIComponent(html);
const b64 = s => Buffer.from(s,'base64');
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

const native = process.env.KS_HOST;
const host = spawn(native || process.execPath,[...(native ? [] : ['host/ks-serve.mjs']),'--port','0'],
  {stdio:['ignore','pipe','inherit']});
let socket;
try {
  const [line] = await once(host.stdout,'data',{signal:AbortSignal.timeout(10000)});
  socket = new WebSocket(/ws:\S+/.exec(String(line))[0]);
  await once(socket,'open',{signal:AbortSignal.timeout(10000)});
  await check(socket);
} finally {
  socket?.close();
  host.kill();
}

async function check(ws) {

  const pending = new Map(), inbox = [];
  let next = 0, session, batch, wake, resets = 0, wire;
  function count(kind, data, outgoing) {
    if (!wire) return;
    const n = Buffer.byteLength(data);
    wire[kind] += n + (n < 126 ? 2 : n < 65536 ? 4 : 10) + (outgoing ? 4 : 0);
  }
  const send = (method,params={},sessionId) => new Promise((resolve,reject)=>{
    const id = ++next;
    const kind = method.startsWith('Kitesurf.') ? 'stream' :
      method==='Page.captureScreenshot' ? 'screenshots' : 'input';
    const message = JSON.stringify({id,method,params,sessionId});
    count(kind,message,true);
    pending.set(id,{resolve,reject,kind});
    ws.send(message);
  });
  ws.onmessage = ({data}) => {
    const at = performance.now();
    const {id,method,params,sessionId,result,error} = JSON.parse(data);
    const call = pending.get(id);
    if (call) {
      pending.delete(id);
      count(call.kind,data,false);
      return error ? call.reject(Error(error.message)) : call.resolve(result);
    }
    if (sessionId!==session || method!=='Kitesurf.sceneFrame') return count('other',data,false);
    count('stream',data,false);
    const packet = b64(params.data);
    const type = packet[0];
    if (type===2) {
      const {t} = JSON.parse(packet.subarray(11));
      if (t==='sceneReset') resets++;
      else assert.equal(t,'sceneAlive');
    } else if (type===4) {
      assert(!batch);
      batch = packet.subarray(11);
      assert.equal(batch.readUInt32LE(0),1);
      assert.equal(batch[4],2);
      assert.equal(batch.readUInt32LE(13),batch.length-17);
    } else {
      assert(batch && !inbox.length);
      assert(type===3 || type===5);
      assert.equal(params.encodeMs,undefined);
      inbox.push({packet,batch,seq:packet.readUInt32LE(3),type,at});
      batch=undefined;
      wake?.();
    }
  };
  async function receive() {
    if (!inbox.length) await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('missing scene frame')),5000);
      wake=()=>{clearTimeout(timer);wake=undefined;resolve();};
    });
    assert.equal(inbox.length,1);
    return inbox.shift();
  }
  const {targetId} = await send('Target.createTarget',{url:'about:blank'});
  const attach = async () => { session = (await send('Target.attachToTarget',{targetId,flatten:true})).sessionId; };
  await attach();
  const call = (method,params) => send(method,params,session);
  const scene = (m,p) => call('Kitesurf.'+m,p);
  const viewport = (w,h=height) => call('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:1,mobile:false});
  const evalPage = async expression => {
    const r = await call('Runtime.evaluate',{expression,returnByValue:true});
    assert(!r.exceptionDetails,expression);
    return r.result.value;
  };
  const reset = async () => {
    await call('Page.navigate',{url});
    for (let i=0;i<100 && await evalPage('document.querySelectorAll("div").length')!==500;i++) await sleep(10);
    assert.equal(await evalPage('document.querySelectorAll("div").length'),500);
    await evalPage('scrollTo(0,0)');
  };
  await call('Page.enable');
  await call('Runtime.enable');
  await viewport(width);
  const manifest = await scene('getSceneHostManifest');
  const wasm = readFileSync('out/assets/scene_host.wasm');
  assert.equal(createHash('sha256').update(wasm).digest('hex'),manifest.sha256);
  assert.equal(manifest.scrollDeltas,true);
  const ref = process.env.SCENE_REFERENCE && readFileSync(process.env.SCENE_REFERENCE);
  if (ref) assert.equal(createHash('sha256').update(ref).digest('hex'),
    'e161ff9282f88b15b2f510776557f054c67a3a094bb38389a5429f7c32225c02');
  function decode(data) {
    const w=width,h=height;
    const rgb = colors(b64(data),w,h);
    const expected = Buffer.alloc(w*h*4+8,255);
    fields(w,h).copy(expected);
    for (let i=0,j=8;i<rgb.length;i+=3,j+=4) {
      expected[j]=rgb[i]; expected[j+1]=rgb[i+1]; expected[j+2]=rgb[i+2];
    }
    return expected;
  };
  function replay(play,frame,base,expected) {
    const {seq,type,packet,batch} = frame;
    const x=type===5?packet.readUInt32LE(11):0,y=type===5?packet.readUInt32LE(15):0;
    if(type===5)assert.equal(packet.readUInt32LE(27),base);
    const args=type===5?fields(seq,base,x,y,1):fields(seq,1);
    const sceneBytes=packet.subarray(type===5?31:11);
    const cpu = process.threadCpuUsage();
    const begin = performance.now();
    play(1,batch);
    const pixels = play(type===5 ? 16 : 15,args,sceneBytes);
    const elapsed = performance.now()-begin;
    const {user,system} = process.threadCpuUsage(cpu);
    assert(pixels.equals(expected),'fresh screenshot mismatch on frame '+seq);
    return {ms:elapsed,cpuUs:user+system};
  }
  const opt=process.argv[2]==='ink',pair=Number(process.argv[3]);
  assert(['image','ink'].includes(process.argv[2])&&pair>=0&&pair<6);
  assert.deepEqual([manifest.abi,manifest.wireVersion,manifest.retainedFrames],[4,18,true]);
  assert(ref);
  const edit=t=>evalPage('document.querySelectorAll("b")[4].textContent='+JSON.stringify(t));
  const texts=['Details','Details!','Details','Detail','Detai','Draft','Draft 1','Draft 12','Draft 123','Draft 13','Available today','New','','Details again'];
  const gold=[];
  for(const t of texts) {
    // Each reference is the first capture from a separate fresh document.
    await reset();
    assert.equal(await edit(t),t);
    gold.push(decode((await call('Page.captureScreenshot')).data));
  }
  await reset();
  const metrics=[],shared=[],cpu=new Map(),play=await scenePlayer(wasm);
  const label=(native?'native':'node')+'-'+pair+'-'+process.argv[2];
  const report={label,host:native?'native':'node',pair,opt,commit:process.env.TESTED,
    workflow:process.env.GITHUB_SHA,manifest,referenceBytes:ref.length,metrics};
  const ack=seq=>scene('sceneFrameAck',{seq,painted:true});
  report.pssStartKiB=treeKiB(host.pid);
  treeSample(host.pid,cpu);
  const clientBefore=process.cpuUsage();
  wire={stream:0,screenshots:0,input:0,other:0};
  const episode=performance.now();
  const reply=await scene('startSceneStream',{width,height,fps:30,allowPartial:true,...(opt?{inkPatches:1}:{})});
  assert.deepEqual(reply,opt?{heartbeatMs:1000,inkPatches:1}:{heartbeatMs:1000});
  let base;
  for(let i=0;i<=42;i++){
    const j=i%texts.length;
    const begin=performance.now();
    if(i){
      assert.equal(await edit(texts[j]),texts[j]);
      await ack(base);
    }
    const frame=await receive();
    const {seq,packet,batch,type}=frame;
    if(!i)assert.equal(type,3);
    const {ms,cpuUs}=replay(play,frame,base,gold[j]);
    const latencyMs=performance.now()-begin;
    shared.push({frame,base,j});
    const w=packet.readUInt16LE(7),h=packet.readUInt16LE(9);
    const x=type===5?packet.readUInt32LE(11):0,y=type===5?packet.readUInt32LE(15):0;
    if(w<width)assert(opt&&w<=384&&h<=24&&type===5&&x+w<=width&&y+h<=height);
    assert.equal(batch.readUInt32LE(17),w);
    assert.equal(batch.readUInt32LE(21),h);
    metrics.push({i,j,seq,type,x,y,w,h,replayMs:ms,replayCpuUs:cpuUs,latencyMs,resourceBytes:batch.length,pssKiB:treeKiB(host.pid)});
    base=seq;
  }
  await ack(base);
  await scene('stopSceneStream');
  report.wire=wire;wire=undefined;
  report.elapsedMs=performance.now()-episode;
  const client=process.cpuUsage(clientBefore);
  report.clientCpuMs=(client.user+client.system)/1000;
  const breakdown={root:host.pid,hostMs:0};
  report.browserCpuMs=treeSample(host.pid,cpu,new Set(),breakdown);
  report.hostCpuMs=breakdown.hostMs;
  report.playerMemory=play.memory.buffer.byteLength;
  report.peakPssKiB=Math.max(report.pssStartKiB,...metrics.map(m=>m.pssKiB));
  const reference=await scenePlayer(ref);
  for(const {frame,base,j} of shared)replay(reference,frame,base,gold[j]);
  report.referenceFrames=shared.length;
  report.partial=metrics.filter(x=>x.type===5).length;
  report.crops=metrics.filter(x=>x.w<width).length;
  writeFileSync('out/ink/'+label+'.json',JSON.stringify(report,null,2));
  console.log(label,metrics.length,'verified frames',report.partial,'patches',report.crops,'ink',report.wire.stream,'stream bytes',report.browserCpuMs,'CPU',report.peakPssKiB,'peak PSS');
  await send('Target.closeTarget',{targetId});
}
