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
const scrolls = [0,1,9,33,81,177,153,145,144,48,0];
const html = '<!doctype html><style>body{margin:0;font:14px Arial}div{height:24px;background:#eee;width:720px}' +
  'div:nth-child(odd){background:#ddd}span{display:inline-block;width:180px}b{color:#145}</style>' +
  Array.from({length:500},(_,i)=>'<div><span>Item '+i+'</span><b>Details</b></div>').join('');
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
      assert(type===3 || type===6);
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
  function replay(play,frame,base,expected,dy=0) {
    const {seq,type,packet,batch} = frame;
    const args = type === 6 ? fields(seq,base,0,dy,0,dy>0 ? expected.readUInt32LE(4)-dy : 0,1) :
      type === 5 ? fields(seq,base,packet.readInt32LE(11),packet.readInt32LE(15),1) : fields(seq,1);
    if (type===6) {
      assert.equal(packet.readInt32LE(15),dy);
      assert.equal(packet.readUInt16LE(9),Math.abs(dy));
    }
    if (type!==3) assert.equal(packet.readUInt32LE(type===6 ? 11 : 27),base);
    const sceneBytes = packet.subarray(type===6 ? 19 : type===5 ? 31 : 11);
    const cpu = process.threadCpuUsage();
    const begin = performance.now();
    play(1,batch);
    const pixels = play(type===6 ? 17 : type===5 ? 16 : 15,args,sceneBytes);
    const elapsed = performance.now()-begin;
    const {user,system} = process.threadCpuUsage(cpu);
    assert(pixels.equals(expected),'fresh screenshot mismatch on frame '+seq);
    return {ms:elapsed,cpuUs:user+system};
  }
  const scroll = async y => assert.equal(await evalPage('scrollTo(0,'+y+');scrollY'),y);
  const opt=process.argv[2]==='strips', pair=Number(process.argv[3]);
  assert(['image','strips'].includes(process.argv[2]) && pair>=0 && pair<6);
  const phase=[0,1,2,3,4,2][pair], period=100, updates=50;
  assert.deepEqual([manifest.abi,manifest.wireVersion,manifest.retainedFrames],[4,18,true]);
  assert(ref,'pinned reference player required');
  // Precompute fresh independent screenshots. Neither this preparation nor
  // decoding the timed screenshots can consume a ticket during the episode.
  const gold=new Map();
  await reset();
  for (const y of scrolls) {
    await scroll(y);
    const pixels=decode((await call('Page.captureScreenshot')).data);
    if (gold.has(y)) assert(gold.get(y).equals(pixels));
    gold.set(y,pixels);
  }
  await reset();
  const play=await scenePlayer(wasm);
  const metrics=[],shared=[],shots=[],cpu=new Map();
  const label=(native?'native':'node')+'-'+pair+'-'+process.argv[2];
  const report={label,host:native?'native':'node',pair,opt,phase,period,updates,
    commit:process.env.TESTED,workflow:process.env.GITHUB_SHA,manifest,referenceBytes:ref.length,metrics};
  const now=()=>performance.now();
  const pss=()=>treeKiB(host.pid);
  const snapshot=async y=>{
    const start=now();
    const {data}=await call('Page.captureScreenshot');
    const end=now();
    shots.push({data,y});
    return {start,end};
  };
  // The source runs on a 100 ms grid. Allow a 35 ms phase offset after
  // the initial paint, leaving time for a same-tab screenshot before polling.
  let origin,base,prev=0;
  report.pssStartKiB=pss();
  treeSample(host.pid,cpu);
  const clientBefore=process.cpuUsage();
  const episode=now();
  wire={stream:0,screenshots:0,input:0,other:0};
  const reply=await scene('startSceneStream',{width,height,fps:10,allowPartial:true,
    ...(opt ? {verticalScrollStrips:1} : {})});
  assert.deepEqual(reply,opt ? {heartbeatMs:1000,verticalScrollStrips:1} : {heartbeatMs:1000});
  for(let i=0;i<=updates;i++) {
    const y=i ? scrolls[1+(i-1)%10] : 0, dy=y-prev;
    const due=i ? origin+(i-1)*period : episode;
    if (i && due>now()) await sleep(due-now());
    const input=i ? now() : episode;
    if (i) await scroll(y);
    const shot=i && (i-1)%5===phase ? await snapshot(y) : null;
    const frame=await receive();
    assert.equal(frame.seq,(base??0)+1);
    assert.equal(frame.packet.readUInt16LE(7),width);
    assert.equal(frame.packet.readUInt16LE(9),frame.type===6 ? Math.abs(dy) : height);
    if (!opt || !i) assert.equal(frame.type,3);
    assert.equal(frame.packet[1],2);
    assert.equal(frame.packet[2],0);
    assert(frame.at>=input,'frame predates input');
    const sceneBytes=frame.packet.subarray(frame.type===6 ? 19 : 11);
    assert.equal(sceneBytes.subarray(0,4).toString(),'KSC0');
    assert.equal(sceneBytes.readUInt32LE(4),18);
    assert.equal(sceneBytes.readUInt32LE(8),width);
    assert.equal(sceneBytes.readUInt32LE(12),frame.packet.readUInt16LE(9));
    assert(batch===undefined && frame.batch.subarray(5,13).equals(sceneBytes.subarray(45,53)));
    const replayed=replay(play,frame,base,gold.get(y),dy);
    const painted=now();
    await scene('sceneFrameAck',{seq:frame.seq,painted:true});
    const credited=now();
    if (!i) origin=credited+35;
    if(frame.type===3) shared.push({frame,y});
    metrics.push({i,y,dy,seq:frame.seq,type:frame.type,resourceBytes:frame.batch.length,
      inputMs:input-episode,slipMs:input-due,arrivalMs:frame.at-input,paintedMs:painted-input,ackMs:credited-input,
      replayMs:replayed.ms,replayCpuUs:replayed.cpuUs,pssKiB:pss(),
      shotMs:shot ? shot.end-shot.start : null,shotEndMs:shot ? shot.end-input : null});
    base=frame.seq;
    prev=y;
  }
  await scene('stopSceneStream');
  report.wire=wire;
  wire=undefined;
  report.elapsedMs=now()-episode;
  const client=process.cpuUsage(clientBefore);
  report.clientCpuMs=(client.user+client.system)/1000;
  const breakdown={root:host.pid,hostMs:0};
  report.browserCpuMs=treeSample(host.pid,cpu,new Set(),breakdown);
  report.hostCpuMs=breakdown.hostMs;
  report.playerMemory=play.memory.buffer.byteLength;
  assert.equal(inbox.length+resets,0);
  assert(!batch && !pending.size);
  assert.equal(shots.length,updates/5);
  for(const {data,y} of shots) assert(decode(data).equals(gold.get(y)),'screenshot mismatch');
  // Reference replay is outside the timer and limited to shared full images.
  const reference=await scenePlayer(ref);
  for (const {frame,y} of shared) replay(reference,frame,null,gold.get(y));
  report.referenceFrames=shared.length;
  report.verifiedScreenshots=shots.length;
  report.scrollFull=shared.length-1;
  report.ticketExceptions=metrics.slice(1).filter(f=>opt && (f.type===3)!==(f.shotMs!==null)).map(f=>f.i);
  report.peakPssKiB=Math.max(report.pssStartKiB,...metrics.map(m=>m.pssKiB));
  mkdirSync('out/mixed',{recursive:true});
  writeFileSync('out/mixed/'+label+'.json',JSON.stringify(report,null,2));
  console.log(label,metrics.length,'painted ACKs',shots.length,'shots',report.scrollFull,'full updates',
    report.ticketExceptions,'ticket exceptions',report.wire,report.peakPssKiB,'KiB PSS');
  await send('Target.closeTarget',{targetId});
}
