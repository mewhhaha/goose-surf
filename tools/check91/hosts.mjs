// Use the same #167 inputs on each shipping CDP host, checking full RGB
// equality between builds and also when partial raster is disabled.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {join,resolve} from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {colors} from '../reference-png.mjs';
const {chromium}=createRequire(join(process.env.KITESURF_TEST_DEPS,'package.json'))('playwright-core');
const cases=JSON.parse(readFileSync('out/paint-91/inputs.json','utf8'));
assert.equal(cases.reduce((n,c)=>n+c.sequence.filter(s=>typeof s==='string').length,0),72);
// 33 overlap + 39 strip/scale/disposal + one replacement document.
const stress={name:'holes',metrics:{width:386,height:160,deviceScaleFactor:1},
  html:`<!doctype html><style>body{margin:0;background:#239}canvas{position:absolute;left:55px;top:30px}</style>
  <canvas width="256" height="92"></canvas><script>
  const c=document.querySelector('canvas'),ctx=c.getContext('2d'),pix=ctx.createImageData(256,92);
  for(let y=0;y<92;y++) for(let x=0;x<256;x++) {
    const i=(y*256+x)*4;
    pix.data.set([255-x,(y*59+x)%256,(x*47+y)%256,y%5===2 || x%13===1 ? 0 : x],i);
  }
  ctx.putImageData(pix,0,0);</script>`,
  sequence:[0,.25,1,1.5,1.999,2,2.001,3,5,9,1.5,0].map(x=>'document.querySelector("canvas").style.filter="blur('+x+'px)"')};
async function run(native,root) {
  const child=spawn(native?resolve(root,'out/ks-serve'):process.execPath,
    [...(native?[]:['host/ks-serve.mjs']),'--port','0','--engine',resolve(root,'out/ks-engine'),
      '--assets',resolve(root,'out/assets')],{stdio:['ignore','pipe','inherit']});
  let browser;
  try {
    const [text]=await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)});
    browser=await chromium.connectOverCDP(/ws:\/\/\S+/.exec(String(text))[0]);
    const records=[];
    for(const test of [...cases,stress]){
      const {width,height,deviceScaleFactor}=test.metrics;
      const both=[];
      for(const enabled of [false,true]) {
        console.log(native?'native':'node',root,test.name,enabled?'incremental':'full');
        const ctx=await browser.newContext({viewport:{width,height},deviceScaleFactor});
        const page=await ctx.newPage(),cdp=await ctx.newCDPSession(page);
        const errors=[];
        page.on('pageerror',e=>errors.push(e.message));
        assert.equal((await cdp.send('Kitesurf.setPartialRaster',{enabled})).enabled,enabled);
        await page.setContent(test.html);
        let dpr=deviceScaleFactor;
        const frames=[];
        async function shot() {
          const {data}=await cdp.send('Page.captureScreenshot',{format:'png'});
          const image=colors(Buffer.from(data,'base64'),width*dpr,height*dpr);
          frames.push(createHash('sha256').update(image).digest('hex'));
          return image;
        }
        for(const change of test.sequence) {
          if(typeof change!=='string') {
            await cdp.send(change.method,change.params);
            if(change.method==='Emulation.setDeviceMetricsOverride') dpr=change.params.deviceScaleFactor;
            continue;
          }
          await page.evaluate(change);
          await shot();
        }
        if(test.name==='three') {
          await page.goto('data:text/html,'+encodeURIComponent('<!doctype html><body id=replaced style="background:teal">'));
          assert.equal(await page.evaluate(()=>document.body.id),'replaced');
          assert.equal((await shot()).readUIntBE(3*(112*width+256),3),0x008080);
        }
        if(test.name==='holes') {
          assert(new Set(frames).size>=7);
          assert.equal(frames[0],frames.at(-1));assert.equal(frames[3],frames.at(-2));
        } else if(test.name.startsWith('overlap ')) {
          // The eleven-step sequence restores the original after every edit.
          assert.equal(frames.length,11);
          for(let i=1;i<frames.length;i+=2) {
            assert.notEqual(frames[0],frames[i],test.name+' '+i);
            assert.equal(frames[0],frames[i+1],test.name+' reversal '+i);
          }
        } else {
          // The strip case named 'overlap' uses 0, 300, 600, 300 at
          // each scale. Its last frame repeats the second frame.
          const scales=test.name==='scale'?4:1;
          for(let k=0;k<scales*4;k+=4) {
            assert.notEqual(frames[k+1],frames[k+2],test.name);
            assert.equal(frames[k+1],frames[k+3],test.name);
          }
          if(test.name==='three') assert.deepEqual(frames.slice(4,7),frames.slice(0,3));
        }
        assert.deepEqual(errors,[]);
        await ctx.close();
        both.push(frames);
      }
      assert.deepEqual(both[0],both[1],test.name+' full vs incremental');
      records.push(...both[0]);
    }
    assert.equal(records.length,85);
    console.log(native?'native':'node',root,'73 panel + 12 alpha frames',createHash('sha256').update(records.join('')).digest('hex'));
    return records;
  } finally {
    await browser?.close();
    if(child.exitCode===null&&child.signalCode===null) {const end=once(child,'exit');child.kill();await end;}
  }
}
for(const native of [false,true]) {
  const base=await run(native,'.paint-base');
  assert.deepEqual(await run(native,'.'),base);
}
