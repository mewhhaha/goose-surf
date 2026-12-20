"""Scratch-only cache instrumentation and a controlled copy of the resource driver."""
import hashlib, os
from pathlib import Path
def checked(path,sha):
    raw=Path(path).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==sha,path
    return raw.decode()
def change(a,b):
    global src
    assert src.count(a)==1,a
    src=src.replace(a,b)
arm=os.environ['ARM']
mode=os.environ['MODE']
assert mode in ['stock','counter']
src=checked('src/web/5-window.js',dict(base='8d036ac6ea1d2e405d07dea22943b64fbe75c232428404ec290b049ad65b2c1b',fix='ff08d475ccec447e3ba953ffb5de2e6d49a0fc805b9e17e48c79e4403d02d1c6')[arm])
if mode=='counter':
    # Private numeric observer. Never retain a URL, entry, descriptor, or page object.
    change('const imageLoads = new Map();','''const imageLoads = new Map();
const diagImage={n:0, hits:0, fills:0, drops:0, raster:0, inlineTicks:0, rasterTicks:0,
  accountTicks:0, afterMax:0, preMax:0, byteDrops:0, entryDrops:0, victim:-1};
const diagReport=(url,hit)=>{
  const d=diagImage;
  d.n++;
  if(hit)d.hits++;
  d.afterMax=Math.max(d.afterMax,inlineCache.bytes);
  if(d.n<=12 || d.n===120 || (d.n>=358 && d.n<=365) || d.n>=717){
    G.console.log('OBS169 '+JSON.stringify({n:d.n, hits:d.hits, fills:d.fills, drops:d.drops,
      raster:d.raster, inlineTicks:d.inlineTicks, rasterTicks:d.rasterTicks, accountTicks:d.accountTicks,
      urlLength:url.length, key:Number(url.slice(-1)), hit, victim:d.victim,
      bytes:inlineCache.bytes, entries:inlineCache.queue.length, map:imageLoads.size,
      queue:inlineCache.queue.map(e=>Number(e.key.slice(-1))), afterMax:d.afterMax, preMax:d.preMax,
      byteDrops:d.byteDrops, entryDrops:d.entryDrops}));
  }
  d.victim=-1;
};''')
    change('if (here && here.status < 400) { show(here);','if (here && here.status < 400) { diagReport(url,true); show(here);')
    change('    const r = inlineImage(url);','''    const beforeInline=$.clockTicks();
    const r = inlineImage(url);
    diagImage.inlineTicks+=$.clockTicks()-beforeInline;''')
    change('  const image = $.decodeImage(body, -1);','''  const beforeRaster=$.clockTicks();
  const image = $.decodeImage(body, -1);
  diagImage.rasterTicks+=$.clockTicks()-beforeRaster;
  if(image)diagImage.raster++;''')
    change('      show(r);\n      setTimeout(told, 0);','''      diagReport(url,false);
      show(r);
      setTimeout(told, 0);''')
    if arm=='fix':
        change('        accountImage(url, key, load);','''        diagImage.fills++;
        const beforeCharge=$.clockTicks();
        accountImage(url, key, load);
        diagImage.accountTicks+=$.clockTicks()-beforeCharge;''')
        change('  cache.bytes += bytes;','''  cache.bytes += bytes;
  diagImage.preMax=Math.max(diagImage.preMax,cache.bytes);''')
        change('    const old = cache.queue.shift();','''    if(cache.bytes>cache.limit)diagImage.byteDrops++;
    if(cache.queue.length>64)diagImage.entryDrops++;
    const old = cache.queue.shift();
    diagImage.drops++;
    diagImage.victim=Number(old.key.slice(-1));''')
    else:
        change('      if (!K.cacheDisabled) imageLoads.set(key, { result: r, waiting: null });',
               '      if (!K.cacheDisabled) { imageLoads.set(key, { result: r, waiting: null }); diagImage.fills++; }')
    Path('src/web/5-window.js').write_text(src)
src=checked('tools/bench-browser.mjs','fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3')
src="""import { controls } from './churn169-check.mjs';
"""+src
change("const rows = 500;", """const rows = 500;
assert.equal(target,'goose');
assert(workload==='resources' && env.STAGE==='image' && env.BATCHES==='120');
assert(!env.CPU_TIME && !env.HEAP_STATS);
const counter=env.MODE==='counter';
const series=env.SERIES;
const patterns={
  touch:n=>[0,1,2,0,3,0,1,2,3,2,0,1][n%12],
  three:n=>n%3, four:n=>n%4, six:n=>n%6,
  pairs:n=>Math.floor(n/2)%6, blocks:n=>n%3+(n>=360?3:0)
};""")
lo=src.index('async function measureChurn(')
hi=src.index('async function measureLifetime(')
first,src,last=src[:lo],src[lo:hi],src[hi:]
change('const page = await context.newPage();',"""const page = await context.newPage();
  const events=[];
  if(series==='proof'){
    assert(!counter);
    try { await controls(page,context); }
    finally { await page.close(); }
    return;
  }
  assert(env.KS_HOST==='out/ks-serve');
  if(counter) page.on('console',msg=>{
    const t=msg.text();
    if(t.startsWith('OBS169 '))events.push(JSON.parse(t.slice(7)));
  });
  const order=Array.from({length:120},(_,i)=>Array.from({length:6},(_,j)=>patterns[series](6*i+j)));
  const samples=[];""")
change('const result = workload ===', 'const start=counter ? 0 : performance.now();\n        const result = workload ===')
change('page.evaluate(async ([stage,i]) => {','page.evaluate(async ([stage,i,keys]) => {')
change("window.imageURL + '#' + (6*i+j)", "window.imageURL + '#' + keys[j]")
change('}, [stage,i]) : await page.evaluate', '}, [stage,i,order[i]]) : await page.evaluate')
change("if (result === 'unavailable') break;","if(!counter)samples.push(performance.now()-start);")
change("console.log(JSON.stringify({kind, workload, stage, unavailable:true}));","assert.fail('Unavailable '+stage);")
change("console.log(JSON.stringify({kind, workload, stage, unit:'KiB', data}));","""assert.equal(data.at(-1).batch,120);
      const dims=await page.evaluate(()=>[imageURL.length+2, firstItem.naturalWidth,firstItem.naturalHeight,
        firstItem.currentSrc===imageURL+'#0', ...testContext.getImageData(22,31,1,1).data]);
      assert.deepEqual(dims.slice(1),[320,200,true,19,87,155,255]);
      assert.equal(samples.length,counter?0:120);
      console.log(JSON.stringify({series,dims,data,events,samples}));""")
Path('tools/churn169-run.mjs').write_text(first+src+last)
