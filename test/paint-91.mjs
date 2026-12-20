// Opt-in #91 diagnostic, using only the pinned local benchmark and page engine.
// Run after bash build.sh --browser, from the root of the diagnostic checkout.
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync, appendFileSync} from 'node:fs';
import {Process} from '../host/process.mjs';
import {Engine} from '../host/engine.mjs';
import {colors} from '../tools/reference-png.mjs';

const dir = 'out/paint-91';
assert(process.env.BASE_ENGINE && process.env.BASE_ASSETS);
let baseline = false;
mkdirSync(dir, {recursive:true});
// Load just the existing paused-card scene, checks and lossless PNG comparison.
// The normal browser benchmark and retained test still run unchanged.
function section(file, start, end) {
  const text = readFileSync(file,'utf8');
  const a = text.indexOf(start), b = text.indexOf(end,a);
  assert(a >= 0 && b > a && text.indexOf(start,a+1) < 0, file);
  return text.slice(a,b);
}
writeFileSync(dir+'/fixtures.mjs', `
  import assert from 'node:assert/strict';
  import {colors} from '../../tools/reference-png.mjs';
  import {createHash} from 'node:crypto';
  import {crc32,inflateSync} from 'node:zlib';
  ${section('test/retained.mjs','function frameDigest(', 'const changes =')}
  export {frameDigest};
  export function fixture(workload){
    ${section('tools/bench-browser.mjs','const nestedCards =', 'async function measureRows(')}
    return measurePaint;
  }`);
const {fixture,frameDigest} = await import('../out/paint-91/fixtures.mjs');
const now = () => performance.now();
const log = (tag,obj) => console.log(tag,JSON.stringify(obj,(_,x)=>typeof x==='number'?+x.toFixed(3):x));
const median = values => {
  const a = values.slice().sort((a,b)=>a-b);
  return (a[(a.length-1)>>1]+a[a.length>>1])/2;
};

// Single outstanding command. Timestamp chunks on arrival, before JSON parsing.
// The engine emits one raster report immediately before its PNG response.
// drainMs measures the observed first-to-last response chunk interval. It is
// included in deliveryMs, which also covers dispatch, base64 and JSON handling.
async function replay(width,height,dpr,full,run,navigation=false) {
  // A top-level navigation must renew the engine. Use the host's actual
  // commit queue for this untimed control, preserving raw timed calls.
  const args=baseline?[process.env.BASE_ENGINE,process.env.BASE_ASSETS]:['out/ks-engine','out/assets'];
  const host=navigation?new Engine(...args):null;
  const child = host?null:new Process(...args);
  let seq=0, pending, tail='', raster, first;
  const rows=[], images=[];
  child?.on('exit',()=>pending?.reject(new Error('page engine exited')));
  child?.on('data',chunk=>{
    const arrived=now();
    const lines=(tail+chunk.toString('utf8')).split('\n');
    tail=lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const m=JSON.parse(line);
      assert(!m.error && !m.result?.exceptionDetails && m.event!=='Runtime.exceptionThrown',line.slice(0,350));
      if (m.raster) { assert.equal(m.raster,seq); raster=m; first=arrived; }
      if (m.id) { assert.equal(m.id,seq); pending.resolve({result:m.result,arrived}); pending=null; }
    }
  });
  const call = host ? async (method,params)=>{
    ++seq;
    const result=await host.call(method,params);
    assert(!result.exceptionDetails,JSON.stringify(result.exceptionDetails));
    raster=result.raster;
    first=now();
    return {result,arrived:first};
  } : (method,params) => new Promise((resolve,reject)=>{
    assert(!pending);
    pending={resolve,reject};
    child.writeLine(JSON.stringify({t:'cdp',id:++seq,method,params}));
  });
  let lastSeek, sought;
  const page={
    async scale(scale) {
      dpr=scale;
      await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:dpr,mobile:false});
    },
    async bodyId() { return (await call('Runtime.evaluate',{expression:'document.body.id'})).result.result.value; },
    async bytes() { return (await call('Kitesurf.getMemoryStats',{})).result.blurRowBytes; },
    async release() { await call('Kitesurf.disposeRenderer',{}); },
    setContent(html,url='https://fixture.invalid/') {
      const message={url,html,metrics:{width,height,deviceScaleFactor:dpr}};
      if(host)host.commit(message);
      else child.writeLine(JSON.stringify({t:'commit',...message}));
    },
    async evaluate(fn,arg) {
      const expression='('+String(fn)+')('+JSON.stringify(arg)+')'+
        (full?';document.documentElement.toggleAttribute("data-force")':'');
      const t=now();
      await call('Runtime.evaluate',{expression});
      sought=now();
      lastSeek=sought-t;
    },
    async screenshot() {
      raster=null;
      const {result,arrived}=await call('Page.captureScreenshot',{format:'png',reportRaster:true,
        profileCast:true,profileRepaint:true,castViewport:{},skipPartial:full});
      const png=Buffer.from(result.data,'base64');
      const end=now();
      assert(raster && raster.raster===seq);
      const {paintTicks,encodeTicks,paintPartial,damageBoundsPixels,viewportPixels,rasterPayloadBytes,pngSavedBytes}=raster;
      assert([paintTicks,encodeTicks,damageBoundsPixels,rasterPayloadBytes,pngSavedBytes].every(v=>Number.isInteger(v)&&v>=0));
      assert.equal(viewportPixels, Math.round(width*dpr)*Math.round(height*dpr));
      assert.equal(typeof paintPartial,'boolean');
      assert(damageBoundsPixels<=viewportPixels);
      if (full) {assert(!paintPartial);assert.equal(damageBoundsPixels,viewportPixels);}
      const {blurRowBytes,blurPanels,blurRows,blurHits,blurLimitFallbacks}=raster;
      if(!baseline) {
        assert([blurRowBytes,blurPanels,blurRows,blurHits,blurLimitFallbacks].every(v=>Number.isInteger(v)&&v>=0));
        assert(blurPanels<=2 && blurRowBytes<=2*8192*19 && blurHits<=blurRows);
        if(!paintPartial) assert.equal(blurRowBytes,0,'no cache after full redraw');
      }
      const paintMs=paintTicks/10, encodeMs=encodeTicks/10;
      rows.push({frame:rows.length,seekMs:lastSeek,paintMs,encodeMs,drainMs:arrived-first,
        deliveryMs:end-sought-paintMs-encodeMs,totalMs:end-sought+lastSeek,
        paintPartial,damageBoundsPixels,viewportPixels,rasterPayloadBytes,pngSavedBytes,pngBytes:png.length,
        blurRowBytes,blurPanels,blurRows,blurHits,blurLimitFallbacks});
      images.push(result.data);
      return png;
    }
  };
  try { await run(page); } finally { (host||child).kill(); }
  return {rows,digests:images.map(frameDigest),images};
}

const scenes=['effects','backdrop','masks','children'];
writeFileSync(dir+'/frames.jsonl','');
function save(name,trial,full,{rows,digests}) {
  appendFileSync(dir+'/frames.jsonl',JSON.stringify({name,trial,full,baseline,rows,digests})+'\n');
}
async function cards(name,trial) {
  const full=trial===0;
  const measure=fixture(name);
  const result=await replay(1280,800,1,full,page=>measure({...page,
    setContent:html=>page.setContent(html+'<body>')}));
  save(name,trial,full,result);
  assert.equal(result.rows.length,14);
  assert.equal(new Set(result.digests).size,14);
  return result;
}

// An overlapping multiply group stays still above a moving translucent
// layer. Change only the lower layer, only the background, only the blend,
// or only the backdrop filter. Reverse the motion with all effects restored.
const edits=[
  ['start','motion.currentTime=0'],
  ['move','motion.currentTime=400'],
  ['reverse','motion.currentTime=0'],
  ['underlay','document.body.style.background="#f6d582"'],
  ['restore-underlay','document.body.style.background="#124365"'],
  ['remove-multiply','topLayer.style.mixBlendMode="normal"'],
  ['restore-multiply','topLayer.style.mixBlendMode="multiply"'],
  ['remove-backdrop','panel.style.backdropFilter="none"'],
  ['restore-backdrop','panel.style.backdropFilter="blur(3px) contrast(160%)"'],
  ['forward','motion.currentTime=700'],
  ['rewind','motion.currentTime=0']
];
async function overlap(scale,full) {
  const result=await replay(320,192,scale,full,async page=>{
    page.setContent(`<!doctype html><style>body{margin:0;background:#124365}
      div,aside{position:absolute;width:138px;height:98px;border-radius:15px;top:42px}
      #low{left:32px;background:linear-gradient(70deg,#f36,#3c3);opacity:.72}
      #upper{left:70px;background:#83e;opacity:.68;mix-blend-mode:multiply;transform:rotate(6deg)}
      aside{left:108px;top:62px;width:96px;height:64px;background:#0876;backdrop-filter:blur(3px) contrast(160%)}
    </style><body><div id=low></div><div id=upper></div><aside></aside>
    <script>const topLayer=document.querySelector('#upper'),panel=document.querySelector('aside');
    const motion=document.querySelector('#low').animate({transform:['translateX(0px)','translateX(112px)']},
      {duration:1000,fill:'both'});motion.pause();</script>`);
    for (const [,edit] of edits) {
      await page.evaluate('()=>{'+edit+'}');
      await page.screenshot();
    }
  });
  save('overlap-'+scale,1,full,result);
  return result;
}
for(const scale of [1,1.25,1.5]) {
  baseline=true;
  const prior=await overlap(scale,false);
  baseline=false;
  const full=await overlap(scale,true), live=await overlap(scale,false);
  assert.deepEqual(prior.digests,full.digests);
  assert.deepEqual(live.digests,full.digests,'overlap full redraw at '+scale);
  const w=320*scale,h=192*scale;
  const original=colors(Buffer.from(full.images[0],'base64'),w,h);
  const changes={};
  for(let i=1;i<edits.length;i++) {
    if(i%2===0) { assert.equal(live.digests[i],live.digests[0],edits[i][0]); continue; }
    const rgb=colors(Buffer.from(full.images[i],'base64'),w,h);
    let count=0;
    for(let y=68*scale;y<120*scale;y++) for(let x=112*scale;x<160*scale;x++) {
      const at=(y*w+x)*3;
      if(rgb.readUIntBE(at,3)!==original.readUIntBE(at,3)) count++;
    }
    assert(count>0,'invisible '+edits[i][0]);
    changes[edits[i][0]]=count;
  }
  const partial=edits.filter((_,i)=>live.rows[i].paintPartial).map(([n])=>n);
  assert(partial.includes('move')&&partial.includes('reverse'));
  log('overlap',{scale,exact:edits.length,partial,changes});
}

// A narrow strip moves behind each panel. Unchanged rows must hit and
// the changed interior rows must miss, including on reversal.
const cases={
  twoPlusOne:{left:[20,180,340],w:128,h:64},
  oversized:{left:[20],w:129,h:64},
  intersecting:{left:[20,76],w:128,h:64},
  alphaFirst:{left:[20],w:128,h:64,filter:'opacity(.5) blur(3px)'},
  clipped:{left:[-8],w:128,h:64},
  scales:{left:[20],w:64,h:40,scales:[1,1.5,.75,1]},
};
async function exercise(name,c,full) {
  const stats=[];
  const result=await replay(512,224,1,full,async page=>{
    page.setContent(`<!doctype html><style>body{margin:0;background:#851}
      div,aside{position:absolute}div{left:0;top:48px;width:428px;height:10px;
      background:linear-gradient(90deg,#e43,#185,#679);opacity:.7}
      aside{top:32px;width:${c.w}px;height:${c.h}px;
      backdrop-filter:${c.filter||'blur(3px) contrast(160%)'};background:#0855}
    </style><body><div></div>${c.left.map(x=>'<aside style="left:'+x+'px"></aside>').join('')}
    <script>window.action=document.querySelector('div').animate(
      {transform:['translateX(1px)','translateX(45px)']},{duration:1000,fill:'both'});
      window.action.pause();</script>`);
    for(const dpr of c.scales||[1]){
      if(stats.length) await page.scale(dpr);
      for(const t of [0,300,600,300]){
        await page.evaluate(ms=>window.action.currentTime=ms,t);
        await page.screenshot();
      }
      stats.push(await page.bytes());
    }
    if(name==='twoPlusOne') {
      await page.release();
      stats.push(await page.bytes());
      for(const t of [0,300,600]){
        await page.evaluate(ms=>window.action.currentTime=ms,t);
        await page.screenshot();
      }
      stats.push(await page.bytes());
      page.setContent('<!doctype html><body id=replaced style="background:teal">','https://fixture.invalid/replaced');
      stats.push(await page.bytes());
      assert.equal(await page.bodyId(),'replaced');
      await page.evaluate(()=>document.body.offsetWidth);
      const rgb=colors(await page.screenshot(),512,224);
      assert.equal(rgb.readUIntBE(3*(112*512+256),3),0x008080);
    }
  },name==='twoPlusOne');
  save(name,1,full,result);
  return {...result,stats};
}
for(const [name,c] of Object.entries(cases)){
  baseline=true;
  const before=await exercise(name,c,false);
  baseline=false;
  const full=await exercise(name,c,true), live=await exercise(name,c,false);
  assert.deepEqual(live.digests,full.digests,name+' forced redraw');
  assert.deepEqual(live.digests,before.digests,name+' exact predecessor');
  const {rows,stats,digests}=live;
  log('control',{name,exact:rows.length,bytes:stats,rows:rows.map(r=>[r.blurPanels,r.blurRows,r.blurHits,r.blurLimitFallbacks])});
  for(let i=0;i<(c.scales?.length||1);i++){
    const k=i*4;
    assert.notEqual(digests[k+1],digests[k+2]);
    assert.equal(digests[k+1],digests[k+3]);
    assert.equal(rows[k].blurRowBytes,0);
    if (name==='scales'||name==='twoPlusOne') {
      const r=rows[k+2];
      assert(r.blurHits>0 && r.blurHits<r.blurRows,'both changed and unchanged rows');
      assert.equal(r.blurPanels,name==='scales'?1:2);
    } else assert.equal(stats[i],0,'fallback '+name);
  }
  if(name==='twoPlusOne') {
    assert.deepEqual(stats,[311296,0,311296,0]);
    assert(rows[2].blurLimitFallbacks>=1);
    assert.deepEqual(digests.slice(4,7),digests.slice(0,3));
    assert.notEqual(digests[7],digests[6]);
  }
  if(name==='oversized') assert(rows[2].blurLimitFallbacks>=1);
  if(name==='scales') assert.deepEqual(stats,[48640,109440,27360,48640]);
}

for(const name of scenes){
  baseline=false;
  const expected=await cards(name,0);
  const prior=[],candidate=[];
  for(let trial=1;trial<=10;trial++) {
    for(const original of trial%2?[true,false]:[false,true]){
      baseline=original;
      const {rows,digests}=await cards(name,trial);
      assert.deepEqual(digests,expected.digests,name+' frame equality');
      assert(rows.slice(2).every(r=>r.paintPartial));
      (baseline?prior:candidate).push(rows.slice(2));
    }
  }
  const a=prior.flat(),b=candidate.flat();
  const sum=(rows,k)=>rows.reduce((v,r)=>v+r[k],0);
  const mean=(rows,k)=>sum(rows,k)/rows.length;
  const profile=rows=>Object.fromEntries(['seekMs','paintMs','encodeMs','deliveryMs','drainMs','totalMs'].map(k=>
    [k,median(rows.map(t=>median(t.map(r=>r[k]))))]));
  const deltas=candidate.map((r,i)=>mean(prior[i],'paintMs')-mean(r,'paintMs'));
  const total=sum(b,'blurRows'),hits=sum(b,'blurHits');
  assert.deepEqual(a.map(r=>r.damageBoundsPixels),b.map(r=>r.damageBoundsPixels));
  log('paired',{name,exact:b.length,base:profile(prior),candidate:profile(candidate),
    meanPaintMs:[mean(a,'paintMs'),mean(b,'paintMs')],savedMs:deltas,
    peakBytes:Math.max(...b.map(r=>r.blurRowBytes)),hits,total});
  if(name==='effects') assert(hits>0 && hits<total);
  else assert.equal(total,0);
}
