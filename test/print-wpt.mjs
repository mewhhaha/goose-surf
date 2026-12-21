// Print-only diagnostic. The WPT manifest, not a filename or link regex,
// supplies the URL, relation, and page selections on each side.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { buildIds, gitRev, loadManifest, sha256File } from './manifest.mjs';
import { bands } from './print-fragments.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const mode = process.argv[2];
assert(['inventory','node','native','chromium','self-test'].includes(mode));
const pin = loadManifest().revisions.wpt;
const repo = process.env.WPT_SRC;
const paper = {width:'5in',height:'3in',printBackground:true,preferCSSPageSize:true,
  margin:{top:'0.5in',right:'0.5in',bottom:'0.5in',left:'0.5in'}};

function* entries(tree,parent='') {
  for (const key of Object.keys(tree).sort()) {
    const value = tree[key], path = parent+'/'+key;
    if (Array.isArray(value)) yield [path,value];
    else yield* entries(value,path);
  }
}

function inventory() {
  assert.equal(gitRev(repo),pin);
  const m = JSON.parse(readFileSync(process.env.WPT_MANIFEST || join(repo,'MANIFEST.json')));
  assert.deepEqual([m.version,m.url_base],[9,'/']);
  const items = [...entries(m.items['print-reftest'])];
  // Freeze the reviewed print subset, including file IDs, references and metadata.
  assert.equal(sha(JSON.stringify(items)),'e7f8239b97faa26d6b32cd84c16000eb4ed4a92fc4ebc63f71b84077bc02c74e');
  const paths = name => readFileSync('docs/'+name+'.tsv','utf8').split('\n').map(r=>r.split('\t')[0]);
  const old = new Set([...paths('fragmentation-print'),...paths('print-page-checks')]);
  const required = new Set(paths('rendering-checks'));
  const controls = new Set([
    '/css/css-break/root-margin-001-print.html',
    '/css/css-page/root-element-display-none-print.html',
    '/css/css-position/position-fixed-overflow-print.html',
    '/css/printing/fragmented-inline-block-002-print.html',
    ...['match','match_fail','mismatch-num-pages','mismatch_page_margins'].map(
      n=>'/infrastructure/reftest/reftest_'+n+'-print.html'),
  ]);
  return items.map(([url,[blob,[variant,refs,meta]]])=>{
    assert.equal(variant,null);
    const prior = [required.has(url) && 'print-checks',old.has(url) && 'page-rules'].filter(Boolean);
    const reason = meta.testdriver ? 'testdriver' : meta.fuzzy ? 'fuzzy' :
      refs.length!==1 ? 'multiple references' : meta.timeout ? 'extended timeout' :
      meta.page_ranges || controls.has(url) ? null : 'outside reviewed sample';
    return {url,blob,refs,meta,prior,reason};
  });
}

// A page list is a filter on the physical print order. An absent requested
// page cannot serve as evidence of inequality with a blank reference.
function select(pages,ranges) {
  if (!ranges) return pages;
  const selected = new Set();
  for (const range of ranges) {
    assert([1,2].includes(range.length));
    const lo = range[0] ?? 1, hi = range.length===1 ? range[0] : range[1] ?? pages.length;
    assert(Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && lo>0 && hi>=lo,'Malformed page selection');
    if (hi>pages.length) return null;
    for (let i=lo;i<=hi;i++) selected.add(i);
  }
  assert(selected.size,'Empty page selection');
  return pages.filter(p=>selected.has(p.number));
}

function compare({url,refs,meta},test,reference) {
  const [[ref,relation]] = refs;
  const ranges = meta.page_ranges ?? {};
  assert(Object.keys(ranges).every(k=>k===url || k===ref));
  assert(['==','!='].includes(relation));
  const a = select(test,ranges[url]), b = select(reference,ranges[ref]);
  if (!a || !b) return {status:'FAIL',reason:'missing selected page'};
  const pairs = Array.from({length:Math.max(a.length,b.length)},(_,i)=>({
    testPage:a[i]?.number ?? null, refPage:b[i]?.number ?? null,
    difference:!a[i] || !b[i] ? 'count' : a[i].width!==b[i].width || a[i].height!==b[i].height ?
      'geometry' : a[i].rgb!==b[i].rgb ? 'pixels' : null,
  }));
  return {status:pairs.every(p=>!p.difference)===(relation==='==') ? 'PASS' : 'FAIL',pairs};
}

function selfTest() {
  const pages = ['red','white','blue'].map((rgb,i)=>({number:i+1,width:480,height:288,rgb}));
  const row = {url:'a',refs:[['b','==']],meta:{page_ranges:{a:[[3],[1]],b:[[null,1],[3,null]]}}};
  assert.equal(compare(row,pages,pages).status,'PASS');
  assert.equal(compare(row,pages,[pages[2],pages[1],pages[0]]).status,'FAIL');
  assert.equal(compare(row,pages,[{...pages[0],width:288},...pages.slice(1)]).pairs[0].difference,'geometry');
  row.refs[0][1]='!=';
  assert.equal(compare(row,pages,pages).status,'FAIL');
  assert.equal(compare(row,pages.slice(0,1),pages).status,'FAIL');
  assert.throws(()=>select(pages,[[3,1]]),/Malformed/);
  assert.throws(()=>select(pages,[[0]]),/Malformed/);
  assert.deepEqual(select(pages,[[2,3],[1,2]]),pages);
}

function inspect(image,number) {
  const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(image.toString('ascii',0,64));
  assert(header,'Expected a Poppler P6 page');
  const width = Number(header[1]), height = Number(header[2]), rgb = image.subarray(header[0].length);
  assert.equal(rgb.length,width*height*3);
  let left=width, right=-1, top=height, bottom=-1;
  for (let i=0;i<width*height;i++) if (rgb.readUIntBE(i*3,3)!==0xffffff) {
    const x=i%width, y=Math.floor(i/width);
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  return {number,width,height,rgb:sha(rgb),ink:right<0 ? null : [left,top,right+1,bottom+1]};
}

async function print(browser,origin,url,prefix) {
  const page = await browser.newPage();
  const pdf = prefix+'.pdf';
  try {
    const response = await page.goto(origin+url);
    assert.equal(response?.status(),200);
    assert.equal(page.url(),origin+url);
    await page.evaluate(()=>document.fonts.ready.then(()=>true));
    if (mode==='chromium') await page.evaluate(()=>new Promise(done=>
      requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
    await page.pdf({...paper,path:pdf});
  } finally { await page.close(); }
  execFileSync('qpdf',['--check',pdf]);
  const n = Number(execFileSync('qpdf',['--show-npages',pdf]));
  assert(Number.isInteger(n) && n>0 && n<=64,'Unexpected sheet count');
  execFileSync('pdftoppm',['-r','96',pdf,prefix]);
  const pages = [];
  for (let number=1;number<=n;number++) {
    const ppm = readFileSync(prefix+'-'+String(number).padStart(String(n).length,'0')+'.ppm');
    const page = inspect(ppm,number);
    if (url.includes('position-fixed-overflow')) page.samples = [24,96,384,456].map(x=>bands(ppm,x));
    pages.push(page);
  }
  return {pdf:sha256File(pdf),pages};
}

// Serve just the reviewed static documents from Git, including their
// unmodified references. No directory mount, resource rewriting or variants.
async function run(rows) {
  const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples')+'/')('playwright-core');
  const files = new Map();
  for (const {url,refs} of rows) for (const path of [url,refs[0][0]]) {
    files.set(path,execFileSync('git',['show',pin+':'+path.slice(1)],{cwd:repo}));
  }
  const server = createServer((req,res)=>{
    const data = files.get(req.url);
    if (!data) return res.writeHead(404).end();
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(data);
  });
  const out = mkdtempSync('out/print-wpt-'+mode+'-');
  const command = mode==='native' ? [process.env.KS_HOST || 'out/ks-serve'] : [process.execPath,'host/ks-serve.mjs'];
  const receipt = {pin,mode,paper,dpi:96,run:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,
    commit:gitRev('.'),tree:execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(),
    documents:Object.fromEntries([...files].map(([url,data])=>[url,sha(data)])),results:[]};
  const save = ()=>writeFileSync(out+'/results.json',JSON.stringify(receipt,null,2)+'\n');
  console.log('Receipt directory',out);
  let host,browser;
  try {
    await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
    const origin = 'http://127.0.0.1:'+server.address().port;
    if (mode==='chromium') {
      assert(process.env.CHROMIUM);
      browser = await chromium.launch({executablePath:process.env.CHROMIUM,chromiumSandbox:true});
      assert.equal(browser.version(),'159.0.8154.6');
      receipt.build = {version:browser.version(),sha256:sha256File(process.env.CHROMIUM)};
    } else {
      receipt.build = buildIds({hostPath:mode==='native' ? command[0] : null});
      host = spawn(command[0],[...command.slice(1),'--port','0'],{stdio:['ignore','pipe','inherit']});
      const lines = createInterface({input:host.stdout});
      const first = await lines[Symbol.asyncIterator]().next();
      const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
      assert(endpoint,'Expected a CDP endpoint');
      browser = await chromium.connectOverCDP(endpoint);
    }
    for (const [i,row] of rows.entries()) {
      const record = {...row,status:'INCOMPLETE'};
      receipt.results.push(record);
      save();
      try {
        record.test = await print(browser,origin,row.url,out+'/'+i+'-test');
        record.ref = await print(browser,origin,row.refs[0][0],out+'/'+i+'-ref');
        Object.assign(record,compare(row,record.test.pages,record.ref.pages));
      } catch (e) {
        record.status = e.name==='TimeoutError' ? 'TIMEOUT' : 'ERROR';
        record.error = e.message.slice(0,300);
        process.exitCode = 1;
      }
      save();
      console.log(mode,row.url,record.status,record.test?.pages.length,record.ref?.pages.length,
        record.reason || record.error || record.pairs.map(p=>p.difference || '=').join(','));
    }
  } finally { await browser?.close(); host?.kill(); server.close(); }
}

selfTest();
if (mode!=='self-test') {
  const rows = inventory();
  if (mode==='inventory') console.log(JSON.stringify({pin,rows},null,2));
  else {
    mkdirSync('out',{recursive:true});
    await run(rows.filter(r=>!r.reason));
  }
}
