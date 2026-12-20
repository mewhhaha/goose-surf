// Opt-in #91 diagnostic, using only the pinned local benchmark and page engine.
// Run after bash build.sh --browser, from the root of the diagnostic checkout.
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync, appendFileSync} from 'node:fs';
import {Process} from '../host/process.mjs';
import {colors} from '../tools/reference-png.mjs';

const dir = 'out/paint-91';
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
async function replay(width,height,dpr,full,run) {
  const child = new Process('out/ks-engine','out/assets');
  let seq=0, pending, tail='', raster, first;
  const rows=[], images=[];
  child.on('exit',()=>pending?.reject(new Error('page engine exited')));
  child.on('data',chunk=>{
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
  const call = (method,params) => new Promise((resolve,reject)=>{
    assert(!pending);
    pending={resolve,reject};
    child.writeLine(JSON.stringify({t:'cdp',id:++seq,method,params}));
  });
  let lastSeek, sought;
  const page={
    setContent(html) {
      child.writeLine(JSON.stringify({t:'commit',url:'https://fixture.invalid/',html,
        metrics:{width,height,deviceScaleFactor:dpr}}));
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
      const paintMs=paintTicks/10, encodeMs=encodeTicks/10;
      rows.push({frame:rows.length,seekMs:lastSeek,paintMs,encodeMs,drainMs:arrived-first,
        deliveryMs:end-sought-paintMs-encodeMs,totalMs:end-sought+lastSeek,
        paintPartial,damageBoundsPixels,viewportPixels,rasterPayloadBytes,pngSavedBytes,pngBytes:png.length});
      images.push(result.data);
      return png;
    }
  };
  try { await run(page); } finally { child.kill(); }
  return {rows,digests:images.map(frameDigest),images};
}

const scenes=['effects','backdrop','masks','children'];
// Fixed card geometry. The first panel covers moving cards, the second a
// changing chart. The third is a stationary negative control. No new code
// paths in the renderer, only stylesheet variants with their own oracles.
const controls={
  noPanelBlur:'aside{backdrop-filter:contrast(160%)!important}',
  noMovingPanelBlur:'aside:first-of-type{backdrop-filter:contrast(160%)!important}',
  noChartPanelBlur:'aside:nth-of-type(2){backdrop-filter:contrast(160%)!important}',
  noStaticPanelBlur:'aside:nth-of-type(3){backdrop-filter:contrast(160%)!important}',
  noCardFilters:'div{filter:none!important}',
  noChartBlur:'div:nth-child(11){filter:none!important}',
  noMultiply:'div:nth-child(3n+2){mix-blend-mode:normal!important}',
  noBlends:'div{mix-blend-mode:normal!important}'
};
const variants=[...scenes,...Object.keys(controls)];
const all=new Map(variants.map(k=>[k,[]])), references=new Map();
writeFileSync(dir+'/frames.jsonl','');
function save(name,trial,full,{rows,digests}) {
  appendFileSync(dir+'/frames.jsonl',JSON.stringify({name,trial,full,rows,digests})+'\n');
}
async function cards(name,trial) {
  const full=trial===0;
  const variant=controls[name];
  const measure=fixture(variant?'effects':name);
  const result=await replay(1280,800,1,full,page=>measure({...page,
    setContent:html=>page.setContent(html+(variant?'<style>'+variant+'</style>':'')+'<body>')}));
  save(name,trial,full,result);
  const {rows,digests}=result;
  assert.equal(rows.length,14);
  if (full) {
    assert.equal(new Set(digests).size,14);
    references.set(name,digests);
    if(variant) assert.notDeepEqual(digests,references.get('effects'),name+' must visibly change the scene');
    log('full',{name,paintMs:median(rows.slice(2).map(r=>r.paintMs))});
  } else {
    assert.deepEqual(digests,references.get(name),name+' vs full redraw');
    all.get(name).push(rows.slice(2));
  }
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
  const full=await overlap(scale,true), live=await overlap(scale,false);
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

for (const name of variants) await cards(name,0);
for (let round=1;round<=5;round++) {
  const order=round%2?variants:variants.slice().reverse();
  const pivot=round*5%order.length;
  for (const name of [...order.slice(pivot),...order.slice(0,pivot)]) await cards(name,round);
  console.log('checked all 14 frames per scene in round',round);
}
const med=(rows,k)=>median(rows.map(row=>row[k]));
const measures=['totalMs','seekMs','paintMs','encodeMs','deliveryMs','drainMs','damageBoundsPixels','pngBytes'];
for (const [name,trials] of all) {
  const rows=trials.flat();
  const peak=k=>Math.max(...rows.map(r=>r[k]));
  const summary=Object.fromEntries(measures.map(k=>[k,median(trials.map(t=>med(t,k)))]));
  const p90=k=>median(trials.map(t=>t.map(r=>r[k]).sort((a,b)=>a-b)[10]));
  const diffs=trials.map((t,i)=>med(all.get('effects')[i],'paintMs')-med(t,'paintMs'));
  log('profile',{name,...summary,p90TotalMs:p90('totalMs'),p90PaintMs:p90('paintMs'),
    partial:rows.filter(r=>r.paintPartial).length,count:rows.length,peakRaster:peak('rasterPayloadBytes'),
    peakPng:peak('pngSavedBytes'),...(controls[name]?{savedPaintMs:median(diffs),diffs}:{})});
}
