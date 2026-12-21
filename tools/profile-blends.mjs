// BASE_ENGINE=... BASE_ASSETS=... RUNS=10 node tools/bench-browser.mjs paired-paint effects
// The same measurePaint function drives this direct replay and both CDP hosts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { Process } from '../host/process.mjs';

const now = () => performance.now();
const width = 1280, height = 800;

// Ignore PNG band compression. Compare every decoded scanline, including
// its filter byte, for the fixed RGB output from the engine.
function digest(png) {
  assert.equal(png.toString('ascii',37,41),'IDAT');
  const size = height * (3 * width + 1);
  const rows = inflateSync(png.subarray(41,41+png.readUInt32BE(33)),{maxOutputLength:size});
  assert.equal(rows.length,size);
  return createHash('sha256').update(png.subarray(16,29)).update(rows).digest('hex');
}

// Single outstanding command. Timestamp chunks on arrival, before JSON parsing.
// The engine emits one raster report immediately before its PNG response.
// drainMs measures the observed first-to-last response chunk interval. It is
// included in deliveryMs, which also covers dispatch, base64 and JSON handling.
async function replay(baseline,full,run) {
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
      child.writeLine(JSON.stringify({t:'commit',url:'https://fixture.invalid/',html:html+'<body>',
        metrics:{width,height,deviceScaleFactor:1}}));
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
      assert.equal(viewportPixels, width * height);
      assert.equal(typeof paintPartial,'boolean');
      assert(damageBoundsPixels<=viewportPixels);
      if (full) {assert(!paintPartial);assert.equal(damageBoundsPixels,viewportPixels);}
      const paintMs=paintTicks/10, encodeMs=encodeTicks/10;
      rows.push({frame:rows.length,seekMs:lastSeek,paintMs,encodeMs,drainMs:arrived-first,
        deliveryMs:end-sought-paintMs-encodeMs,totalMs:end-sought+lastSeek,
        paintPartial,damageBoundsPixels,viewportPixels,rasterPayloadBytes,pngSavedBytes,pngBytes:png.length});
      images.push(png);
      return png;
    }
  };
  try { await run(page); } finally { child.kill(); }
  return {rows,digests:images.map(digest)};
}

export async function comparePaint(scene,run,runs) {
  assert(['effects','backdrop','masks','children'].includes(scene));
  assert(process.env.BASE_ENGINE && process.env.BASE_ASSETS);
  let expected;
  // Trial zero is a forced redraw on each build. Alternate order for timing.
  for (let trial=0; trial<=runs; trial++) {
    const full=trial===0;
    let previous;
    for (const baseline of trial%2 ? [false,true] : [true,false]) {
      const {rows,digests}=await replay(baseline,full,run);
      assert.equal(rows.length,14);
      assert.equal(new Set(digests).size,14);
      expected ??= digests;
      assert.deepEqual(digests,expected,scene+' vs full redraw on base');
      if (!full) assert(rows.slice(2).every(r=>r.paintPartial));
      // This change only affects sampling work inside a damaged region.
      // Check every frame, including the two warmups and forced redraws.
      const payload=rows.map(r=>[r.paintPartial,r.damageBoundsPixels,r.rasterPayloadBytes,r.pngSavedBytes]);
      if (previous) assert.deepEqual(payload,previous,scene+' damage and retained bytes');
      previous=payload;
      console.log(JSON.stringify({scene,trial,baseline,full,rows,digests}));
    }
  }
}
