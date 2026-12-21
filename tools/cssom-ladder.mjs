// One disposable, loopback-only diagnostic. No IDL suite generation or retries.
import assert from 'node:assert/strict';
import {spawn, execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, writeFileSync, renameSync, copyFileSync, symlinkSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {verifySuiteManifest} from '../test/manifest.mjs';

const {chromium} = createRequire(resolve('examples/package.json'))('playwright-core');
const wpt = resolve('.wpt-ci'), upstream = resolve('.kitesurf-wpt-ci');
assert(verifySuiteManifest('wpt', {checkout:wpt, upstream, strict:true}).ok);
const temp = mkdtempSync(join(tmpdir(), 'surf-progress-'));
const budget = 31000;
const specNames = ['cssom','SVG','uievents','html','dom','mathml-core'];
const support = ['testharness.js','testharnessreport.js','WebIDLParser.js','idlharness.js','xmlss-pi.xhtml'];
const names = [...support, ...specNames.map(s => s + '.idl')];
const basic = '/css/cssom/surf-basic.html', control = '/css/cssom/surf-one.html';
const cssom = readFileSync(join(wpt,'css/cssom/idlharness.html'),'utf8');
const prefix = cssom.split('<script>')[0];
assert(prefix.includes('xmlssPiIframe') && !prefix.includes('idl_test('));
writeFileSync(wpt + basic, '<!doctype html><title>Card</title><div id="card">Hello</div>', {flag:'wx'});
writeFileSync(wpt + control, prefix + [
  '<script>',
  'self.surfFinished = -1;',
  'add_completion_callback((tests, status) => {',
  '  self.surfFinished = status.status === 0 && tests.length === 1 && tests[0].status === 0 ? 1 : 0;',
  '});',
  'const waitForLoad = new Promise(r => addEventListener("load", r));',
  'promise_test(async () => {',
  '  await waitForLoad;',
  '  assert_equals(document.getElementById("styleElement").sheet.cssRules[4].style.color, "green");',
  '}, "Read a style after load");',
  '</script>'
].join('\n'), {flag:'wx'});

// Same pinned private runner copy and patches used by test/wpt-suite.mjs.
for (const name of ['wpt-exec.mjs','wpt-testdriver.mjs'])
  copyFileSync(join(upstream,'scripts',name),join(temp,name));
for (const name of ['wpt-shared.mjs','wpt-ref-cache.mjs'])
  symlinkSync(join(upstream,'scripts',name),join(temp,name));
symlinkSync(join(upstream,'node_modules'),join(temp,'node_modules'));
execFileSync('git',['apply','--no-index',resolve('test/wpt-exec.patch'),resolve('test/wpt-testdriver.patch')], {cwd:temp});
writeFileSync(join(temp,'selection.json'), JSON.stringify([control]));
writeFileSync(join(temp,'expectations.json'), '{}');

const timeout = new Error('deadline');
async function bounded(promise, ms = budget) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeout), ms);
    })]);
  } finally { clearTimeout(timer); }
}
async function withHost(native, f) {
  const host = spawn(native ? 'out/ks-serve' : process.execPath,
    [...(native ? [] : ['--import',resolve('test/wpt-hosts.mjs'),resolve('host/ks-serve.mjs')]), '--port','0'],
    {stdio:['ignore','pipe','ignore'], env:{...process.env,KS_TOUCH:'1'}});
  const exited = once(host,'exit');
  try {
    const [line] = await bounded(Promise.race([once(host.stdout,'data'),exited]), 10000);
    const ws = /ws:\S+/.exec(String(line))?.[0];
    assert(ws);
    return await f(ws);
  } finally {
    host.kill();
    await bounded(exited, 5000);
  }
}
async function runnerCheck(ws, base, id) {
  const report = join(temp,id+'.json');
  const proc = spawn(process.execPath,['--import',resolve('test/wpt-hosts.mjs'),join(temp,'wpt-exec.mjs'),
    '--ws',ws,'--base',base,'-j','1','--tests-file',join(temp,'selection.json'),
    '--expectations',join(temp,'expectations.json'),'--json-out',report,'--timeout',String(budget),
    '--no-rerun-crashes'],{stdio:'ignore'});
  try {
    const [code] = await bounded(once(proc,'exit'), 60000);
    const rows = JSON.parse(readFileSync(report,'utf8'));
    const [row] = rows.results ?? rows;
    assert.equal((rows.results ?? rows).length,1);
    assert.equal(row.testPath ?? row.test ?? row.path,control);
    const pass = row.subtests?.filter(t=>t.status==='PASS').length ?? 0;
    console.log('RUNNER',id,'outcome',row.actual,'passes',pass,'total',row.subtests?.length ?? 0,'exit',code);
    return code === 0 && row.actual === 'PASS' && pass === 1 && row.subtests.length === 1 && !row.retried;
  } finally { proc.kill(); }
}
const simple = [
  ['body','document.getElementById("card").textContent === "Hello"'],
  ['create','(self.surfStyle=document.createElement("style")).tagName === "STYLE"'],
  ['rule-text','(surfStyle.textContent = "#card { color: green; }").length > 0'],
  ['append','document.head.appendChild(surfStyle) === surfStyle'],
  ['stylesheets','document.styleSheets.length === 1'],
  ['sheet','(self.surfSheet=surfStyle.sheet) === document.styleSheets[0]'],
  ['media','surfSheet.media.length === 0'],
  ['rules','surfSheet.cssRules.length === 1'],
  ['selector','surfSheet.cssRules[0].selectorText === "#card"'],
  ['declared','surfSheet.cssRules[0].style.color === "green"'],
  ['computed','getComputedStyle(document.getElementById("card")).color === "rgb(0, 128, 0)"'],
  ['set-color','(surfSheet.cssRules[0].style.setProperty("color","blue"),true)'],
  ['updated','getComputedStyle(document.getElementById("card")).color === "rgb(0, 0, 255)"'],
  ['insert','surfSheet.insertRule("#card { color: red; }",1) === 1'],
  ['cascade','getComputedStyle(document.getElementById("card")).color === "rgb(255, 0, 0)"'],
  ['delete','(surfSheet.deleteRule(1),surfSheet.cssRules.length === 1)'],
  ['restored','getComputedStyle(document.getElementById("card")).color === "rgb(0, 0, 255)"']
];
const harness = [
  ['load','document.readyState === "complete"'],
  ['testharness','typeof promise_test === "function"'],
  ['parser','typeof WebIDL2.parse === "function"'],
  ['idl','typeof IdlArray === "function" && typeof fetch_spec === "function"'],
  ['completion','surfFinished === 1'],
  ['style-element','(self.surfStyle = document.getElementById("styleElement")).style.zIndex === "0"'],
  ['sheet','(self.surfSheet=surfStyle.sheet).cssRules.length === 5'],
  ['media-list','surfSheet.media.length === 0'],
  ['import','surfSheet.cssRules[0] instanceof CSSImportRule'],
  ['namespace','surfSheet.cssRules[1] instanceof CSSNamespaceRule'],
  ['page','surfSheet.cssRules[2] instanceof CSSPageRule'],
  ['page-margin','surfSheet.cssRules[2].cssRules[0] instanceof CSSMarginRule'],
  ['media','surfSheet.cssRules[3] instanceof CSSMediaRule'],
  ['rule','surfSheet.cssRules[4].style.color === "green"'],
  ['svg','(self.surfSvg=document.getElementById("svgElement")).style.height === "0px"'],
  ['computed-svg','getComputedStyle(surfSvg).height === "0px"'],
  ['frame','document.getElementById("xmlssPiIframe").contentDocument.firstChild.nodeType === 7'],
];
// Check the standard IDL setup in discrete steps. Stop before generating any IDL subtests.
const idl = [
  ['array','(self.surfInterfaces=new IdlArray(),self.surfTrees=[],true)'],
  ['fetch','Promise.all('+JSON.stringify(specNames)+'.map(globalThis.fetch_spec)).then(r => (self.surfSpecs=r,r.length === 6))'],
  ...specNames.map((name,i)=>['bytes-'+name,'surfSpecs['+i+'].idl.length']),
  ...specNames.map((name,i)=>['parse-'+name,'(surfTrees['+i+']=WebIDL2.parse(surfSpecs['+i+'].idl,{sourceName:"'+name+'"})).length']),
  ['validate','WebIDL2.validate(surfTrees).filter(v=>!["constructor-member","dict-arg-default","require-exposed"].includes(v.ruleName)).length === 0'],
  ...specNames.map((name,i)=>['register-'+name,'(surfInterfaces.internal_add_'+(i?'dependency_':'')+'idls(surfTrees['+i+']),Object.keys(surfInterfaces.members).length)']),
  ['bind','(surfInterfaces.add_objects({CSSStyleSheet:["surfSheet"],CSSRuleList:["surfSheet.cssRules"]}),true)']
];

async function inspectPage(ws,base,id) {
  const browser = await bounded(chromium.connectOverCDP(ws));
  const page = await bounded(browser.contexts()[0].newPage());
  page.setDefaultTimeout(budget);
  const resources = {}, errors = {page:0,delivery:0};
  page.on('pageerror',()=>errors.page++);
  page.on('requestfailed',()=>errors.delivery++);
  page.on('response',r=>{
    const name = new URL(r.url()).pathname.split('/').pop();
    if (names.includes(name)) resources[name] = r.status();
  });
  const results = {}, milestones = {};
  let phase = 'start', step = 'start', complete = false;
  const start = performance.now();
  const stamp = () => Math.round(performance.now()-start);
  async function check(group, rows, path) {
    phase = group;
    const record = results[group] = {};
    if (path) {
      step = 'navigate';
      await bounded(page.goto(base+path,{waitUntil:'load'}));
      record.loadEvent = true;
    }
    for (const [label,expr] of rows) {
      step = label;
      const value = await bounded(page.evaluate(expr));
      if (group === 'interfaces') milestones[label] = stamp();
      record[label] = typeof value === 'boolean' || Number.isSafeInteger(value) ? value : null;
    }
    console.log('STAGE',id,phase,stamp(),JSON.stringify(record));
  }
  try {
    await check('basic',simple,basic);
    await check('harness',harness,control);
    await check('interfaces',idl);
    complete = true;
  } catch (err) {
    const status = err === timeout || err.name === 'TimeoutError' ? 'deadline' : page.isClosed() ? 'closed' : 'incomplete';
    console.log('STOP',id,phase,step,status,stamp(),JSON.stringify(results[phase]));
  } finally {
    console.log('LOCAL',id,JSON.stringify(resources),JSON.stringify(errors));
    console.log('MILESTONES',id,'elapsed-ms',JSON.stringify(milestones));
    await bounded(browser.close(),5000).catch(()=>{});
  }
  const checks = Object.values(results).flatMap(group => Object.values(group));
  return {complete,results,ok:complete && !errors.page && !errors.delivery &&
    checks.every(v=>v === true || v > 0) && names.every(name=>resources[name] === 200)};
}

let success = true;
for (const native of [false,true]) {
  const host = native ? 'native' : 'node';
  const base = 'http://'+(native ? 'localhost' : 'web-platform.test')+':8000';
  const config = join(temp,host+'-config.json');
  writeFileSync(config,JSON.stringify({
    ...(native ? {browser_host:'localhost',alternate_hosts:{alt:'127.0.0.1'}} : {}),
    check_subdomains:false, server_host:'127.0.0.1', bind_address:true,
    ports:{http:[8000,8001],https:[8443,8444],ws:[8002],wss:[8445]}
  }));
  const ready = () => fetch('http://127.0.0.1:8000/resources/testharness.js')
    .then(async r=>{ await r.arrayBuffer(); return r.ok; },()=>false);
  assert(!await ready());
  const server = spawn('python3',['wpt','serve','--config',config,'--no-h2'],
    {cwd:wpt,stdio:'ignore',detached:true});
  const exit = once(server,'exit');
  try {
    for (let i=0; i<300 && !await ready(); i++) await wait(200);
    assert(await ready());
    const pair = [];
    for (const kind of ['clang','aot']) {
      const id = kind+'-'+host;
      renameSync('built-'+kind,'out');
      try {
        const runner = await withHost(native, ws=>runnerCheck(ws,base,id));
        if (!runner) success = false;
      } catch {
        console.log('RUNNER',id,'missing report');
        success = false;
      }
      try {
        const observed = await withHost(native, ws=>inspectPage(ws,base,id));
        if (!observed.ok) success = false;
        pair.push(observed);
      } catch {
        console.log('STOP',id,'host or page setup incomplete');
        success = false;
      } finally {
        renameSync('out','built-'+kind);
      }
    }
    if (pair.length === 2) {
      for (const stage of ['basic','harness','interfaces']) {
        const [a,b] = pair.map(p=>p.results[stage] ?? {});
        const differences = [...new Set([...Object.keys(a),...Object.keys(b)])].filter(k=>a[k]!==b[k]);
        console.log('PAIR',host,stage,'completed',Object.keys(a).length,Object.keys(b).length,'first difference',differences[0] ?? 'none');
        if (differences.length) success = false;
      }
    }
  } finally {
    if (server.exitCode === null && server.signalCode === null) process.kill(-server.pid);
    await bounded(exit,10000);
  }
}
if (!success) process.exitCode = 1;
