"""Generate only disposable copies. The main time trial contains no observer."""
import hashlib,os
from pathlib import Path
def edit(old,new):
    global s
    assert s.count(old)==1,old
    s=s.replace(old,new)
s=Path('tools/bench-browser.mjs').read_text()
assert hashlib.sha256(s.encode()).hexdigest()=='fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3'
edit('for (const lane of lanes) await measureChurn(lane);','for (const lane of lanes) await measurePNG(lane,treeSample,heapSampler);')
s="import {measurePNG} from './png93-fixture.mjs';\n"+s
Path('tools/png93-run.mjs').write_text(s)
p=Path('src/web/5-window.js')
s=p.read_text()
if os.environ['ARM']=='base':
    assert hashlib.sha256(s.encode()).hexdigest()=='ff08d475ccec447e3ba953ffb5de2e6d49a0fc805b9e17e48c79e4403d02d1c6'
else:
    assert hashlib.sha256(s.encode()).hexdigest()=='318e8ff9211525a2c8e45cfa0eab6ccfe5d8f0acf69bc43fdadcae25ad0abbd9'
    assert hashlib.sha256(Path('src/ks_image.goose').read_bytes()).hexdigest()=='7c8de632af4a009d1b1d5a1c222c5ea99fcaf1fdf607822a440b394233f806d4'
    assert hashlib.sha256(Path('src/ks_web.goose').read_bytes()).hexdigest()=='69a2f6a3a2f6625b30c968a687ce7788cc778e9ae0be9cf001ab1804eeda4d8e'
if os.environ['MODE']=='observe':
    edit('const imageLoads = new Map();','''const imageLoads = new Map();
const observed93 = {n:0,h:0,c:0,r:0,f:0,x:0,aliases:0,high:0,over:0};
const report93 = (url,hit) => {
  if (!url.startsWith('data:')) return;
  const z=observed93;
  z.n++;if(hit)z.h++;
  z.high=Math.max(z.high,inlineCache.bytes);
  if (inlineCache.bytes>inlineCache.limit || inlineCache.queue.length>64) z.over++;
  if (z.n<=9 || z.n===360 || z.n===720) {
    const fifo=inlineCache.queue.map(e=>Number(e.key.slice(-1)));
    G.console.log('PNG93 '+JSON.stringify({...z,fifo,charge:inlineCache.bytes,items:imageLoads.size,disabled:!!K.cacheDisabled}));
  }
};''')
    edit('    const old = cache.queue.shift();','    const old = cache.queue.shift(); observed93.x++;')
    edit('        accountImage(url, key, load);','        accountImage(url, key, load); observed93.f++;')
    edit('if (here && here.status < 400) { show(here);','if (here && here.status < 400) { report93(url,true); show(here);')
    edit('      show(r);\n      setTimeout(told, 0);','      report93(url,false);\n      show(r);\n      setTimeout(told, 0);')
    if os.environ['ARM']=='base':
        edit('  const image = $.decodeImage(body, -1);','  const image = $.decodeImage(body, -1); if (image) observed93.r++;')
    else:
        edit('        image[0] = $.copyBitmap(src[0], image);','''        image[0] = $.copyBitmap(src[0], image);
        observed93.c++;
        if (src === image || src[0] === image[0] || !Object.isFrozen(src)) observed93.aliases++;''')
        edit('        eligible = !!image &&','        if (image) observed93.r++;\n        eligible = !!image &&')
        edit('  if (image === undefined) image = $.decodeImage(body, -1);',
             '  if (image === undefined) { image = $.decodeImage(body, -1); if (image) observed93.r++; }')
    p.write_text(s)
