// Drive a single local scene stream at a time. Measure the actual JSON messages
// in both directions, including frame acks, without counting unrelated CDP calls.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { colors } from '../tools/reference-png.mjs';
import { sceneCapabilities, startImageStream } from '../examples/scene-client.mjs';
import { scenePlayer, fields, missingImage } from './scene-stream.mjs';

const width = 1280, height = 720;
const scrolls = [0,1,9,33,81,177,153,145,144,48,0];
const labels = ['Available today','New','','Details again'];
const html = '<!doctype html><style>body{margin:0;font:14px Arial}div{height:24px;background:#eee;width:720px}' +
  'div:nth-child(odd){background:#ddd}span{display:inline-block;width:180px}b{color:#145}</style>' +
  Array.from({length:500},(_,i)=>'<div><span>Item '+i+'</span><b>Details</b></div>').join('');
const url = 'data:text/html,' + encodeURIComponent(html);
const toolbar = '<header style="position:fixed;top:0;left:0;width:100%;height:28px;background:#215784;color:white;z-index:5">Pinned toolbar</header>';
const pinned = 'data:text/html,' + encodeURIComponent(html.replace('</style>', '</style>'+toolbar));
const b64 = s => Buffer.from(s,'base64');
const median = a => {
  const sorted = [...a].sort((x,y)=>x-y), i = sorted.length >> 1;
  return sorted.length % 2 ? sorted[i] : (sorted[i-1]+sorted[i])/2;
};

// Sample the host and its page processes separately from the player in this client.
function pss(pid, seen = new Set()) {
  if (seen.has(pid)) return 0;
  seen.add(pid);
  const dir = '/proc/' + pid;
  let total = 0;
  const gone = e => e.code === 'ENOENT' || e.code === 'ESRCH';
  try {
    total = Number(/^Pss:\s+(\d+)/m.exec(readFileSync(dir+'/smaps_rollup','utf8'))[1]);
    for (const tid of readdirSync(dir+'/task')) {
      let children;
      try { children = readFileSync(dir+'/task/'+tid+'/children','utf8'); }
      catch (e) { if (gone(e)) continue; throw e; }
      for (const n of children.trim().split(/\s+/)) if (n) total += pss(Number(n),seen);
    }
  } catch (e) {
    // Navigation retires the old page while /proc is being sampled.
    if (pid === host.pid || !gone(e)) throw e;
  }
  return total;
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
  const pending = new Map(), frames = [];
  let next = 0, session, batch, resets = 0, wire, packets;
  function count(data, outgoing) {
    if (!wire) return;
    const n = Buffer.byteLength(data);
    wire.jsonBytes += n;
    // Both adapters send uncompressed text. Include the client mask.
    wire.wsBytes += n + (n < 126 ? 2 : n < 65536 ? 4 : 10) + (outgoing ? 4 : 0);
  }
  const send = (method,params={},sessionId) => new Promise((resolve,reject)=>{
    const id = ++next, scene = method.startsWith('Kitesurf.');
    const message = JSON.stringify({id,method,params,sessionId});
    if (scene) count(message,true);
    pending.set(id,{resolve,reject,scene});
    ws.send(message);
  });
  ws.onmessage = ({data}) => {
    const {id,method,params,sessionId,result,error} = JSON.parse(data);
    const call = pending.get(id);
    if (call) {
      pending.delete(id);
      if (call.scene) count(data,false);
      return error ? call.reject(Error(error.message)) : call.resolve(result);
    }
    if (sessionId !== session || method !== 'Kitesurf.sceneFrame') return;
    count(data,false);
    const packet = b64(params.data);
    if (packet[0] !== 2) packets?.push(packet);
    if (packet[0] === 2) {
      if (JSON.parse(packet.subarray(11)).t === 'sceneReset') resets++;
    } else if (packet[0] === 4) {
      assert(!batch);
      batch = packet.subarray(11);
    } else {
      assert(batch);
      frames.push({packet,batch,seq:packet.readUInt32LE(3),type:packet[0],encodeMs:params.encodeMs});
      batch = undefined;
    }
  };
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
  const reset = async (target=url) => {
    await call('Page.navigate',{url:target});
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
  const report = {host:native?'native':'node',commit:process.env.GITHUB_SHA,manifest,
    referenceBytes:ref?.length, runs:[]};
  const start = async (opt,profile=false,h=height,w=width) => {
    const r = await scene('startSceneStream',{width:w,height:h,fps:60,allowPartial:true,
      ...(opt ? {verticalScrollStrips:1} : {}),...(profile ? {profileStages:true} : {})});
    assert.deepEqual(r,opt ? {heartbeatMs:1000,verticalScrollStrips:1} : {heartbeatMs:1000});
  };
  const ack = (seq,painted=true) => scene('sceneFrameAck',{seq,painted});
  const receive = async type => {
    for (let i=0;i<500 && !frames.length;i++) await sleep(10);
    assert.equal(frames.length,1,'one outstanding frame');
    const frame = frames.shift();
    assert.equal(frame.type,type,'unexpected scene frame for seq '+frame.seq);
    return frame;
  };
  const screenshot = async (w=width,h=height) => {
    const rgb = colors(b64((await call('Page.captureScreenshot')).data),w,h);
    const expected = Buffer.alloc(w*h*4+8,255);
    fields(w,h).copy(expected);
    for (let i=0,j=8;i<rgb.length;i+=3,j+=4) {
      expected[j]=rgb[i]; expected[j+1]=rgb[i+1]; expected[j+2]=rgb[i+2];
    }
    return expected;
  };
  function replay(play,frame,base,expected,dy=0) {
    const {seq,type,packet,batch} = frame;
    let op = 15, offset = 11, args = fields(seq,1);
    if (type === 5) {
      op = 16;
      offset = 31;
      assert.equal(packet.readUInt32LE(27),base);
      args = fields(seq,base,packet.readInt32LE(11),packet.readInt32LE(15),1);
    } else if (type === 6 || type === 7) {
      assert.equal(packet.readUInt32LE(11),base);
      assert.equal(packet.readInt32LE(15),dy);
      assert.equal(packet.readUInt16LE(7),expected.readUInt32LE(0));
      const rows = packet.readUInt16LE(9) - Math.abs(dy);
      assert(Math.abs(dy)>0 && Math.abs(dy)<=96);
      if (type === 6) {
        op = 17;
        offset = 19;
        assert.equal(rows,0);
        let edge = 0;
        if (dy>0) edge = expected.readUInt32LE(4)-dy;
        args = fields(seq,base,0,dy,0,edge,1);
      } else {
        op = 19;
        offset = 23;
        const top = packet.readUInt32LE(19);
        assert(rows>0 && rows<=128 && top>=Math.max(0,-dy));
        assert(top+rows<=expected.readUInt32LE(4)-Math.max(0,dy));
        args = fields(seq,base,dy,top,1);
      }
    } else assert.equal(type,3);
    const sceneBytes = packet.subarray(offset);
    const cpu = process.threadCpuUsage();
    const begin = performance.now();
    play(1,batch);
    const pixels = play(op,args,sceneBytes);
    const elapsed = performance.now()-begin;
    const {user,system} = process.threadCpuUsage(cpu);
    assert(pixels.equals(expected),'fresh screenshot mismatch on frame '+seq);
    return {ms:elapsed,cpuUs:user+system};
  }
  const scroll = async y => assert.equal(await evalPage('scrollTo(0,'+y+');scrollY'),y);
  const edit = text => evalPage('document.querySelectorAll("b")[4].textContent='+JSON.stringify(text));
  const step = i => i<scrolls.length ? scroll(scrolls[i]) : edit(labels[i-scrolls.length]);
  // A screenshot consumes the renderer ticket. Collect fresh reference pixels
  // first so screenshots cannot silently force full frames in the measurement.
  async function screenshots(target) {
    await reset(target);
    const gold = [];
    for (let i=0;i<scrolls.length+labels.length;i++) { await step(i); gold.push(await screenshot()); }
    return gold;
  }
  const gold = await screenshots(url);
  const fixed = await screenshots(pinned);
  assert(!fixed[0].equals(gold[0]));
  const repairOptions = {width,height,fps:60,allowPartial:true,verticalScrollStrips:1,inkPatches:1,scrollRepairs:1};
  async function measure(target,expected,opt,profile=false) {
    const overlay = target === pinned;
    await reset(target);
    const play = await scenePlayer(wasm);
    let reference;
    if (ref && (!opt || overlay)) reference = await scenePlayer(ref);
    const stats = {opt,profile,overlay,jsonBytes:0,wsBytes:0,frames:[]};
    wire = stats;
    if (overlay) {
      const params = {...repairOptions};
      if (!opt) delete params.scrollRepairs;
      const result = await startImageStream(call,manifest,params);
      assert.equal(result.scrollRepairs === true,opt);
    } else await start(opt,profile);
    let base;
    for (let i=0;i<expected.length;i++) {
      if (i) { await step(i); await ack(base); }
      let type = 3, dy = 0;
      if (i>=scrolls.length) type = 5;
      else if (i && opt) {
        type = 6;
        if (overlay) type = 7;
        dy = scrolls[i]-scrolls[i-1];
      }
      const frame = await receive(type);
      assert.equal(Number.isFinite(frame.encodeMs),profile);
      if (overlay && type===5) assert(frame.packet.readUInt32LE(19)<=384);
      const {ms:replayMs,cpuUs:replayCpuUs} = replay(play,frame,base,expected[i],dy);
      let referenceMs;
      if (reference && !opt) referenceMs = replay(reference,frame,base,expected[i]).ms;
      if (reference && type===7) {
        // ABI 4 understands the packed image. Independently compose its
        // rows with the previous screenshot, without using operation 19.
        reference(1,frame.batch);
        const tile = reference(15,fields(frame.seq,1),frame.packet.subarray(23));
        const stride = 4*width, exposed = Math.abs(dy)*stride;
        const check = Buffer.from(expected[i-1]);
        check.copyWithin(8+Math.max(0,-dy)*stride,8+Math.max(0,dy)*stride);
        let edge = 8;
        if (dy>0) edge = check.length-exposed;
        tile.copy(check,edge,8,8+exposed);
        tile.copy(check,8+frame.packet.readUInt32LE(19)*stride,8+exposed);
        assert(check.equals(expected[i]),'reference reconstruction');
      }
      stats.frames.push({type,dy,seq:frame.seq,resourceBytes:frame.batch.length,encodeMs:frame.encodeMs,
        replayMs,replayCpuUs,referenceMs,pssKiB:pss(host.pid),cumulativeWire:stats.wsBytes});
      base = frame.seq;
    }
    await ack(base);
    await scene('stopSceneStream');
    wire = undefined;
    stats.linearBytes = play.memory.buffer.byteLength;
    stats.referenceLinearBytes = reference?.memory.buffer.byteLength;
    report.runs.push(stats);
    const deltas = stats.frames.slice(1,scrolls.length);
    console.log(report.host,{opt,profile,overlay,wire:stats.wsBytes,
      scrollMedianEncodeMs:profile ? median(deltas.map(f=>f.encodeMs)) : undefined,
      scrollMedianReplayMs:median(deltas.map(f=>f.replayMs)),pssKiB:Math.max(...stats.frames.map(f=>f.pssKiB))});
  }
  for (const profile of [false,true]) for (const opt of [false,true]) await measure(url,gold,opt,profile);
  for (const opt of [false,true]) await measure(pinned,fixed,opt);
  assert(report.runs[5].wsBytes < report.runs[4].wsBytes,'repairs must save wire bytes');
  assert(report.runs[1].wsBytes < report.runs[0].wsBytes,'negotiated replay must save wire bytes');

  // Reject malformed repairs before touching the retained pixels. A
  // negative ACK after losing the base must replace the entire viewport.
  const play = await scenePlayer(wasm);
  await reset(pinned);
  await startImageStream(call,manifest,repairOptions);
  const original = await receive(3);
  replay(play,original,null,fixed[0]);
  await scroll(9);
  await ack(original.seq);
  const repaired = await receive(7);
  const tile = repaired.packet.subarray(23);
  const repairTop = repaired.packet.readUInt32LE(19);
  const missing = play(2,tile).toString('base64');
  const recovered = await scene('getSceneResources',{missingB64:missing});
  assert.equal(recovered.batchB64,repaired.batch.toString('base64'));
  play(1,b64(recovered.batchB64));
  for (const [base,dy,top] of [[original.seq+1,9,repairTop],[original.seq,0,0],[original.seq,9,height-9]]) {
    assert.equal(play(19,fields(repaired.seq,base,dy,top,1),tile).length,0);
  }
  replay(play,repaired,original.seq,fixed[2],9);
  assert.deepEqual(play(2,tile),fields(0));
  assert.equal(play(19,fields(repaired.seq,original.seq,9,repairTop,1),tile).length,0);
  await ack(repaired.seq,false);
  const full = await receive(3);
  replay(play,full,null,fixed[2]);
  await scroll(33);
  await ack(full.seq);
  const pendingRepair = await receive(7);
  replay(play,pendingRepair,full.seq,fixed[3],24);
  const prior = resets;
  const replacement = await receive(3); // deliberately drop the repair ACK
  assert.equal(resets,prior+1);
  replay(play,replacement,null,fixed[3]);
  // Damage both near the toolbar and far below it. The bounding range
  // exceeds the repair budget even though the displacement is small.
  await scroll(42);
  await evalPage('document.querySelectorAll("b")[20].textContent="changed"');
  await ack(replacement.seq);
  replay(play,await receive(3),null,await screenshot());
  await scene('stopSceneStream');

  // A sticky toolbar participates in layout and stays pinned on scroll.
  const sticky = pinned.replace('fixed','sticky');
  await reset(sticky);
  await scroll(9);
  const stuck = await screenshot();
  assert.deepEqual([...stuck.subarray(8+1000*4,12+1000*4)],[33,87,132,255]);
  await reset(sticky);
  const startPixels = await screenshot();
  await startImageStream(call,manifest,repairOptions);
  const firstSticky = await receive(3);
  replay(play,firstSticky,null,startPixels);
  await scroll(9);
  await ack(firstSticky.seq);
  replay(play,await receive(7),firstSticky.seq,stuck,9);
  await scene('stopSceneStream');

  // A v1 strip client with an unknown repair version must still get
  // a complete image on changed overlap.
  await reset(pinned);
  const oldClient = await scene('startSceneStream',{...repairOptions,scrollRepairs:2});
  assert.deepEqual(oldClient,{heartbeatMs:1000,verticalScrollStrips:1,inkPatches:1});
  const oldBase = await receive(3);
  await scroll(9);
  await ack(oldBase.seq);
  replay(play,await receive(3),null,fixed[2]);
  await scene('stopSceneStream');

  await reset();
  await start(true);
  let frame = await receive(3);
  replay(play,frame,null,gold[0]);
  // Coalesce two scrolls behind one frame. Neither stale credit nor an
  // acknowledgment from another attached session releases that frame.
  await scroll(1);
  await scroll(9);
  await ack(frame.seq+10);
  const other = await send('Target.attachToTarget',{targetId,flatten:true});
  await send('Kitesurf.sceneFrameAck',{seq:frame.seq,painted:true},other.sessionId);
  await sleep(100);
  assert.equal(frames.length,0);
  await ack(frame.seq);
  const strip = await receive(6);
  const key = missingImage(strip.batch.subarray(5,13));
  assert.equal((await scene('getSceneResources',{missingB64:key})).batchB64,strip.batch.toString('base64'));
  play(1,strip.batch);
  assert.equal(play(17,fields(strip.seq,frame.seq+10,0,9,0,height-9,1),strip.packet.subarray(19)).length,0);
  replay(play,strip,frame.seq,gold[2],9);
  await ack(strip.seq,false);
  frame = await receive(3);
  replay(play,frame,null,gold[2]);

  // An intervening capture invalidates the saved ticket even when the
  // pixels happen to agree. A different overlapping row also forces full.
  assert((await screenshot()).equals(gold[2]));
  await scroll(33);
  await ack(frame.seq);
  frame = await receive(3);
  replay(play,frame,null,gold[3]);
  await scroll(81);
  await edit('Repaint');
  await ack(frame.seq);
  frame = await receive(3);
  const edited = await screenshot();
  replay(play,frame,null,edited);
  await ack(frame.seq,false);
  frame = await receive(3);
  replay(play,frame,null,edited);
  await scroll(178);
  await ack(frame.seq);
  frame = await receive(3);
  replay(play,frame,null,await screenshot());
  const before = resets;
  // Lose this ack. The single recovery frame has its own sequence, and
  // delayed credit for the old frame must not apply to it.
  const lost = frame.seq;
  frame = await receive(3);
  assert.equal(resets,before+1);
  assert.notEqual(frame.seq,lost);
  replay(play,frame,null,await screenshot());
  await scroll(177);
  await ack(lost);
  await sleep(100);
  assert.equal(frames.length,0);
  await viewport(1200);
  await ack(frame.seq);
  frame = await receive(3);
  assert.equal(frame.packet.readUInt16LE(7),1200);
  replay(play,frame,null,await screenshot(1200));
  await call('Page.navigate',{url:'about:blank'});
  frame = await receive(3);
  assert.equal(resets,before+2);
  replay(play,frame,null,await screenshot(1200));
  assert.equal((await scene('getSceneResources',{missingB64:key})).batchB64,'AAAAAA==');
  await send('Target.detachFromTarget',{sessionId:session});
  session = other.sessionId;
  await assert.rejects(scene('getSceneResources',{missingB64:key}),/not running/);
  await viewport(width);
  await reset();
  await start(true);
  frame = await receive(3);
  replay(play,frame,null,gold[0]);
  // A complete screenshot immediately after a strip must not use the
  // old compressed rows. It also consumes the ticket for the next scroll.
  const restoredSeq = frame.seq;
  await scroll(9);
  await ack(restoredSeq);
  frame = await receive(6);
  replay(play,frame,restoredSeq,gold[2],9);
  assert((await screenshot()).equals(gold[2]));
  await scroll(33);
  await ack(frame.seq);
  frame = await receive(3);
  replay(play,frame,null,gold[3]);
  await scene('stopSceneStream');

  // Four rows of text on a short viewport exceed the conservative
  // strip budget. Even with an exact overlap the sender must use full.
  await viewport(width,240);
  await reset();
  const initial = await screenshot(width,240);
  await start(true,false,240);
  frame = await receive(3);
  replay(play,frame,null,initial);
  await scroll(96);
  await ack(frame.seq);
  frame = await receive(3);
  replay(play,frame,null,await screenshot(width,240));
  await scene('stopSceneStream');
  // Negotiation is opportunistic. A 1080p RGB base exceeds 4 MiB.
  await viewport(1920,1080);
  await reset();
  const large = await screenshot(1920,1080);
  await start(true,false,1080,1920);
  frame = await receive(3);
  replay(play,frame,null,large);
  await scroll(9);
  await ack(frame.seq);
  frame = await receive(3);
  replay(play,frame,null,await screenshot(1920,1080));
  await scene('stopSceneStream');
  // Reuse ABI 4's ordinary retained patch with a nonzero x coordinate.
  // The reference player receives exactly the same resource and frame.
  await viewport(width);
  await reset();
  const inkRef = ref && await scenePlayer(ref);
  const checkInk = (f,base,expected) => {
    replay(play,f,base,expected);
    if (inkRef) replay(inkRef,f,base,expected);
  };
  const inkOptions = {width,height,fps:60,allowPartial:true,inkPatches:1};
  for (const echo of [undefined,2,1]) {
    const result = await startImageStream(async (_,params)=>{
      assert.deepEqual(params,inkOptions);
      return {heartbeatMs:1000,inkPatches:echo};
    },manifest,inkOptions);
    assert.equal(result.inkPatches,echo===1);
  }
  const inkStart = await startImageStream(call,manifest,inkOptions);
  assert.equal(inkStart.inkPatches,true);
  const complete = await receive(3);
  checkInk(complete,null,gold[0]);
  await edit(labels[0]);
  await ack(complete.seq);
  const patch = await receive(5);
  const x = patch.packet.readUInt32LE(11), y = patch.packet.readUInt32LE(15);
  const w = patch.packet.readUInt32LE(19), h = patch.packet.readUInt32LE(23);
  assert(x>0 && x+w<=width && w>0 && w<=384 && y+h<=height && h>0 && h<=24);
  assert.equal(patch.packet.readUInt16LE(7),w);
  assert.equal(patch.packet.readUInt16LE(9),h);
  const inkKey = missingImage(patch.batch.subarray(5,13));
  assert.equal((await scene('getSceneResources',{missingB64:inkKey})).batchB64,patch.batch.toString('base64'));
  play(1,patch.batch);
  assert.equal(play(16,fields(patch.seq,complete.seq+9,x,y,1),patch.packet.subarray(31)).length,0);
  checkInk(patch,complete.seq,gold[scrolls.length]);
  await ack(patch.seq,false);
  const resync = await receive(3);
  checkInk(resync,null,gold[scrolls.length]);
  // A screenshot consumes the ticket. A new base is required before
  // deletion can produce a patch covering the old ink.
  assert((await screenshot()).equals(gold[scrolls.length]));
  await edit(labels[1]);
  await ack(resync.seq);
  const newBase = await receive(3);
  checkInk(newBase,null,gold[scrolls.length+1]);
  await edit(labels[2]);
  await ack(newBase.seq);
  const erased = await receive(5);
  checkInk(erased,newBase.seq,gold[scrolls.length+2]);
  const checkpoint = resets;
  const retry = await receive(3); // withhold the patch acknowledgment
  assert.equal(resets,checkpoint+1);
  checkInk(retry,null,gold[scrolls.length+2]);
  await reset();
  const navigated = await receive(3);
  checkInk(navigated,null,gold[0]);
  assert.equal(resets,checkpoint+2);
  assert.equal((await scene('getSceneResources',{missingB64:inkKey})).batchB64,'AAAAAA==');
  // A focused editor with an independently painted caret cannot rely
  // on the glyph spans. Exercise the full-image fallback with real input.
  await evalPage(`{
    const b=document.querySelectorAll('b')[4];
    b.contentEditable='true';
    b.style.caretAnimation='manual';
    b.focus();
    getSelection().collapse(b.firstChild,b.firstChild.length);
  }`);
  await call('Input.insertText',{text:'!'});
  assert.equal(await evalPage('document.querySelectorAll("b")[4].textContent'),'Details!');
  await ack(navigated.seq);
  const typed = await receive(3);
  checkInk(typed,null,await screenshot());
  report.inkPatch = {x,y,w,h,resourceBytes:patch.batch.length};
  await send('Target.detachFromTarget',{sessionId:session});
  await attach();
  await assert.rejects(scene('getSceneResources',{missingB64:inkKey}),/not running/);
  await send('Target.closeTarget',{targetId});
  report.recovery = 'passed';
  // Compare entire resource and frame payloads. Fresh targets give each
  // recorder the same sequence numbers without rewriting any wire bytes.
  const {abi,wireVersion} = manifest;
  const basic = {abi,wireVersion};
  const unknown = {...basic,retainedFrames:1,scrollDeltas:'yes',future:true};
  assert.deepEqual(manifest.representations,['image']);
  assert.deepEqual(sceneCapabilities(manifest),{representations:['image'],retainedFrames:true,scrollDeltas:true,scrollRepairs:true});
  assert.throws(()=>sceneCapabilities({...manifest,representations:['vector']}),/image/);
  for (const version of [undefined,2,true,1]) {
    const caps = {...manifest,scrollRepairs:version};
    const reply = await startImageStream(async (_,p)=>{
      assert.equal(p.scrollRepairs===1,version===1);
      return {verticalScrollStrips:1,scrollRepairs:1};
    },caps,repairOptions);
    assert.equal(reply.scrollRepairs,version===1);
    const old = await startImageStream(async ()=>({verticalScrollStrips:1,scrollRepairs:version}),manifest,repairOptions);
    assert.equal(old.scrollRepairs,version===1);
  }
  assert.throws(()=>sceneCapabilities({...manifest,wireVersion:19}),/version 18/);
  assert.throws(()=>sceneCapabilities({...manifest,abi:5}),/ABI 4/);
  const options = {width,height,fps:60,allowPartial:true};
  const request = {...options,verticalScrollStrips:1};
  for (const echo of [undefined,2,1]) {
    const reply = await startImageStream(async (method,p)=>{
      assert.equal(method,'Kitesurf.startSceneStream');
      assert.deepEqual(p,request);
      return {heartbeatMs:1000,verticalScrollStrips:echo};
    },manifest,request);
    assert.equal(reply.verticalScrollStrips,echo===1);
  }

  const reference = ref && await scenePlayer(ref);
  let legacy;
  report.fallback = [];
  for (const [name,direct,caps=manifest,prefer] of [
    ['unknown ink version',{...options,inkPatches:2}],['text with ink',{...inkOptions,text:true}],
    ...['vector','glyph','terminal','unknown'].map(representation=>['direct '+representation,{...repairOptions,representation}]),
    ['unpaired repairs',{...options,scrollRepairs:1}],
    ['legacy',options],['legacy terminal',{...request,terminal:true}],
    ['legacy text',{...request,text:true}],['unknown strip version',{...request,verticalScrollStrips:2}],
    ['absent capabilities',null,basic],['unknown capabilities',null,unknown],
    ['retained only',null,{...basic,retainedFrames:true}],
    ...['vector','glyph','terminal','unknown'].map(mode=>[mode,null,manifest,mode]),
  ]) {
    const target = await send('Target.createTarget',{url:'about:blank'});
    session = (await send('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
    await call('Page.enable');
    await call('Runtime.enable');
    await viewport(width);
    await reset();
    packets = [];
    if (direct) {
      const expected = {heartbeatMs:1000};
      if (direct.representation) expected.representation = 'image';
      assert.deepEqual(await scene('startSceneStream',direct),expected);
    } else {
      const result = await startImageStream((method,p)=>{
        assert.equal(method,'Kitesurf.startSceneStream');
        assert.deepEqual(p,caps.retainedFrames===true ? options : {width,height,fps:60});
        return call(method,p);
      },caps,{...request,prefer});
      assert.deepEqual(result,{representation:'image',fallback:!!prefer,heartbeatMs:1000,verticalScrollStrips:false});
    }
    const initial = await receive(3);
    const missingB64 = missingImage(initial.batch.subarray(5,13));
    assert.equal((await scene('getSceneResources',{missingB64})).batchB64,initial.batch.toString('base64'));
    replay(play,initial,null,gold[0]);
    if (reference) replay(reference,initial,null,gold[0]);
    await scroll(9);
    await ack(initial.seq);
    const moved = await receive(3);
    replay(play,moved,null,gold[2]);
    if (reference) replay(reference,moved,null,gold[2]);
    assert.equal(packets.length,4);
    legacy ??= packets;
    assert(packets.every((p,i)=>p.equals(legacy[i])),name+' changed image stream bytes');
    report.fallback.push({name,sha256:createHash('sha256').update(Buffer.concat(packets)).digest('hex')});
    packets = undefined;
    if (direct?.representation || name==='absent capabilities') {
      await edit('Fallback');
      await ack(moved.seq);
      let type = 3;
      if (direct?.allowPartial) type = 5;
      const change = await receive(type);
      assert.equal(change.packet.readUInt16LE(7),width);
      const edited = await screenshot();
      replay(play,change,moved.seq,edited);
      if (reference) replay(reference,change,moved.seq,edited);
    }
    await send('Target.detachFromTarget',{sessionId:session});
    await send('Target.closeTarget',{targetId:target.targetId});
  }

  mkdirSync('out/pr-wpt',{recursive:true});
  writeFileSync('out/pr-wpt/scene-strips-'+report.host+'.json',JSON.stringify(report,null,2)+'\n');
  console.log('PASS scene strips, exact pixels and recovery',report.host);
}
