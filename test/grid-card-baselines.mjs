// CSS Align §9.3, CSS Grid §12.5. One horizontal grid column with
// vertical-rl text. Use the WPT Ahem face for every layout and oracle.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {join,resolve} from 'node:path';
import {colors} from '../tools/reference-png.mjs';
import {gitRev,loadManifest} from './manifest.mjs';

const {chromium} = createRequire(resolve('examples/package.json'))('playwright-core');
const root = process.env.WPT_SRC, out = process.env.GRID_OUT || 'out/grid-card';
assert.equal(gitRev(root),loadManifest().revisions.wpt);
await mkdir(out,{recursive:true});
const test = '/css/css-grid/alignment/grid-baseline-justify-001.html';
const ref = test.replace('grid-baseline','references/grid-baseline').replace('.html','-ref.html');
const fixtures = new Map();
for (const [path,mime] of [[test,'text/html'],[ref,'text/html'],['/fonts/ahem.css','text/css'],['/fonts/Ahem.ttf','font/ttf']])
  fixtures.set(path,[mime,await readFile(join(root,path))]);
const server=createServer((req,res)=>{
  const file=fixtures.get(req.url);
  if (!file) return res.writeHead(404).end();
  res.setHeader('Content-Type',file[0]);
  res.end(file[1]);
});
const rects = () => Array.from(document.querySelectorAll('.grid,.grid>div,.grid i'),el=>{
  const r=el.getBoundingClientRect();
  return [r.x,r.y,r.width,r.height];
});
const variants=[];
for (const orientation of ['mixed','sideways']) for (const edge of ['first','last']) {
  for (const kind of ['self','content']) for (const asymmetric of [false,true])
    variants.push({orientation,edge,kind,asymmetric,id:[orientation,edge,kind,asymmetric?'margin':'plain'].join('-')});
}
const border=10, row=60;
function geometry({edge,kind,asymmetric},width) {
  const first=edge==='first';
  const items=[20,40,10].map((font,i)=>{
    const lines=i===0?3:1, left=asymmetric?[7,3,11][i]:0, right=asymmetric?[3,9,5][i]:0;
    const natural=2*border+lines*font;
    const distance=border+(first?right+font*.8:left+font*.2);
    return {font,lines,left,right,natural,distance};
  });
  const baseline=Math.max(...items.map(i=>i.distance));
  for (const i of items) i.shift=baseline-i.distance;
  const track=width||Math.max(...items.map(i=>i.left+i.natural+i.right+i.shift));
  for (const i of items) {
    const x=first?track-i.right-i.shift-i.natural:i.left+i.shift;
    i.x=kind==='self'?x:i.left;
    i.w=kind==='self'?i.natural:track-i.left-i.right;
    i.pad=i.x+i.w-x-i.natural;
  }
  return {track,items,baseline:first?track-baseline:baseline};
}
function markup(v,width,fixed) {
  const {track,items}=geometry(v,width);
  const align=v.edge+' baseline';
  const cards=items.map((i,n)=>{
    const pos=fixed?'position:absolute;top:'+n*row+'px;left:'+i.x+'px;width:'+i.w+'px;padding-right:'+i.pad+'px;':
      'margin:0 '+i.right+'px 0 '+i.left+'px;'+(v.kind==='self'?'justify-self:':'align-content:')+align+';';
    return '<div style="'+pos+'font-size:'+i.font+'px">'+Array(i.lines).fill('<i></i>p').join('<br>')+'</div>';
  });
  return '<section class="grid" style="width:'+(fixed?track+'px':width?width+'px':'auto')+'">'+cards.join('')+'</section>';
}
function diff(a,b) {
  assert.equal(a.length,b.length);
  let count=0;
  for(let i=0;i<a.length;i+=3) if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2])count++;
  return count;
}
const result={},images=new Map();
async function measure(name,browser,base) {
  const page=await browser.newPage({viewport:{width:800,height:600}});
  const rows={};
  result[name]=rows;
  async function ready() {
    await page.evaluate(async()=>{
      await document.fonts.load('20px Ahem');
      await document.fonts.ready;
      if (!document.fonts.check('20px Ahem'))throw Error('Missing Ahem');
    });
  }
  async function shot(id,w,h) {
    const png=await page.screenshot({clip:{x:0,y:0,width:w,height:h}});
    await writeFile(join(out,name+'-'+id+'.png'),png);
    const rgb=colors(png,w,h);
    const other=images.get(id);
    if(!other) images.set(id,rgb);
    rows[id]={boxes:await page.evaluate(rects),vsChromium:other?diff(rgb,other):0};
    return rgb;
  }
  try {
    for(const [id,path] of [['wpt',test],['ref',ref]]) {
      await page.goto(base+path); await ready();
      const rgb=await shot(id,800,600);
      if(id==='wpt') rows.wpt.rgb=rgb;
      else {rows.wpt.diff=diff(rows.wpt.rgb,rgb);delete rows.wpt.rgb;}
    }
    for (const v of variants) {
      fixtures.set('/cards',['text/html','<!doctype html><link rel="stylesheet" href="/fonts/ahem.css"><style>'+
        'body{margin:0}.grid{display:inline-grid;position:relative;vertical-align:top;grid-template-rows:repeat(3,60px);background:#eee;font:20px/1 Ahem}'+
        '.grid>div{box-sizing:border-box;height:60px;border:solid #173353;border-width:0 10px;writing-mode:vertical-rl;color:#e98419;text-orientation:'+v.orientation+'}'+
        'i{display:inline-block;width:0;height:4px;vertical-align:baseline}#oracle .grid{display:block;height:180px}'+
        '</style><main>'+markup(v,0,false)+'</main><aside hidden id="oracle"></aside>']);
      await page.goto(base+'/cards'); await ready();
      for(const [step,width] of [['auto',0],['wide',160],['narrow',128],['back',0]]) {
        const id=v.id+'-'+step;
        await page.evaluate(width=>{document.querySelector('main .grid').style.width=width?width+'px':'auto';},width);
        const actual=await shot(id,192,180);
        await page.evaluate(html=>{
          document.querySelector('main').hidden=true;
          const e=document.querySelector('aside');e.innerHTML=html;e.hidden=false;
        },markup(v,width,true));
        const expected=await shot(id+'-static',192,180);
        rows[id].diff=diff(actual,expected);
        rows[id].baseline=geometry(v,width).baseline;
        await page.evaluate(()=>{document.querySelector('aside').hidden=true;document.querySelector('main').hidden=false;});
      }
    }
  } finally {await page.close();}
}
await new Promise(f=>server.listen(0,'127.0.0.1',f));
try {
  const base='http://127.0.0.1:'+server.address().port;
  for(const name of ['chromium','node','native']) {
    let host,browser;
    try {
      if(name==='chromium') {
        browser=await chromium.launch({executablePath:process.env.CHROMIUM});
        assert.match(browser.version(),/^159\.0\.8154\.6$/);
      } else {
        host=spawn(name==='node'?process.execPath:'out/ks-serve',[...(name==='node'?['host/ks-serve.mjs']:[]),'--port','0'],{stdio:['ignore','pipe','inherit']});
        const line=await createInterface({input:host.stdout})[Symbol.asyncIterator]().next();
        browser=await chromium.connectOverCDP(line.value.match(/ws:\/\/\S+/)[0]);
      }
      await measure(name,browser,base);
      console.log(name,result[name].wpt.diff,'reference pixels',Object.values(result[name]).filter(x=>x.diff===0).length,'static matches');
    } finally {await browser?.close();host?.kill();}
  }
} finally {
  server.close();
  await writeFile(join(out,'geometry.json'),JSON.stringify(result));
}
