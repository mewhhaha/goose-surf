// Opt-in #91 diagnostic, using only the pinned local benchmark and page engine.
// Run after bash build.sh --browser, from the root of the diagnostic checkout.
import assert from 'node:assert/strict';
import {readFileSync, mkdirSync, writeFileSync, appendFileSync} from 'node:fs';
import {Process} from '../../host/process.mjs';
import {colors} from '../../tools/reference-png.mjs';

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
const {fixture,frameDigest} = await import('../../out/paint-91/fixtures.mjs');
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
  const child = new Process(...(baseline ? [process.env.BASE_ENGINE,process.env.BASE_ASSETS] : ['out/ks-engine','out/assets']));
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
let baseline=false;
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

for(const name of scenes){
  baseline=false;
  const expected=await cards(name,0);
  baseline=true;
  assert.deepEqual((await cards(name,0)).digests,expected.digests,name+' full redraw');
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

  for(const key of ['damageBoundsPixels','rasterPayloadBytes','pngSavedBytes','paintPartial'])
    assert.deepEqual(a.map(r=>r[key]),b.map(r=>r[key]),name+' '+key);
  log('paired',{name,exact:b.length,base:profile(prior),candidate:profile(candidate),
    meanPaintMs:[mean(a,'paintMs'),mean(b,'paintMs')],savedMs:deltas,
    peakRaster:Math.max(...b.map(r=>r.rasterPayloadBytes)),
    peakSaved:Math.max(...b.map(r=>r.pngSavedBytes))});
}
