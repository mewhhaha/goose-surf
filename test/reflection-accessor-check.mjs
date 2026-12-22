// Offline synthetic callbacks through the digest-checked, Surf-patched local
// executor. No browser, fixture script, CDP driver, or network is required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { instrument, collect } from './reflection-accessor.mjs';

const src = readFileSync(process.argv[2],'utf8');
const a = instrument(src,false), b = instrument(src,true);
assert.equal(a.replace('if (false) Object.defineProperty','if (true) Object.defineProperty'),b);
assert.throws(()=>instrument(src+' ',true));
const test = '/html/semantics/scripting-1/the-template-element/reflect-html-for.html';
const between = (s,start,end) => s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start)));
const run = (s, mode='normal') => {
  const events = [], callbacks = [], results = [];
  let setups = 0, tick;
  const c = createContext({
    location:{pathname:test}, addEventListener(){}, setTimeout(fn){ tick=fn; },
    console:{log(label){ events.push(label.slice(5)); }},
    expose(fn){ callbacks.push(fn); }, disable(opts){ if(mode==="noSetup") throw Error("no setup"); assert.equal(opts.output,false); setups++; },
    submit(name){ results.push({name,status:0}); },
  });
  const js = code => runInContext(code,c);
  const hook = between(s,'const HOOK_SOURCE =','const SCRAPER_SOURCE =');
  js('globalThis.window=globalThis.top=globalThis; const TESTDRIVER_HOOK_SOURCE="", REF_MARKER="ref", HOOK_INSTALL_BUDGET_MS=10000, HOOK_INSTALL_POLL_INTERVAL_MS=25; function readReftest(){}; '+hook+'\n');
  js(js('HOOK_SOURCE'));
  js(`globalThis.setup=disable;
    for (const key of ["async_test","promise_test","generate_tests","done"]) globalThis[key]=function(){};
    const fn = function(body,name){ body(); submit(name); };
    Object.defineProperty(globalThis,"test",{value:fn,writable:true,enumerable:false,configurable:true});
    globalThis.add_completion_callback=${mode==='reject'?'()=>{throw Error("not ready")}':'expose'};`);
  if (mode==='poll') tick();
  if (mode==='replace') js('globalThis.test=function other(){}');
  js('function register(n){test(()=>{}, "registration "+n)}; register(1)');
  const descriptor = js('Object.getOwnPropertyDescriptor(globalThis,"test")');
  for (const key of ['setup','async_test','promise_test','generate_tests','done','add_completion_callback'])
    assert.equal(js('typeof Object.getOwnPropertyDescriptor(globalThis,"'+key+'").get'),'function');
  if (mode==='reject'||mode==='replace'||mode==='noSetup') {
    assert.equal(typeof descriptor.get,'function');
    assert.equal(events.includes('restored'),false);
    return;
  }
  if (s===b) {
    assert.equal(descriptor.value,js('fn'));
    assert(descriptor.writable && !descriptor.enumerable && descriptor.configurable);
  } else assert.equal(typeof descriptor.get,'function');
  js('for(let i=2;i<=403;i++)register(i)');
  assert.equal(callbacks.length,1);
  assert.equal(setups,1);
  events.push('dom','load');
  callbacks[0](results,{status:0});
  const scrape = between(s,'const SCRAPER_SOURCE =','function normalizeHarness');
  const payload = js(js(scrape+'\nSCRAPER_SOURCE'));
  assert.equal(payload.source,'hook');
  assert.equal(payload.value.initialPath,test);
  const row = js(between(s,'function normalizeHarness','function withDeadline')+`
    (payload => {
      const withProf = x => x, source='hook';
      ${between(s,'const harnessStatus = normalizeHarness(payload.harness.status);','\n}')}
    })`)(payload.value);
  return JSON.parse(JSON.stringify({...row,test,events255:events,hook255:row.source==='hook'}));
};
const unchanged = run(src);
const withoutEvents = ({events255,...r}) => r;
for (const [s,restore] of [[a,false],[b,true]]) {
  for (const m of ['normal','poll']) {
    const r = run(s,m);
    assert.deepEqual(withoutEvents(r),withoutEvents(unchanged));
    assert.equal(collect(r,restore).valid,true);
    assert.equal(collect(r,!restore).valid,false);
    for (const event of r.events255)
      assert(!collect({...r,events255:r.events255.filter(e=>e!==event)},restore).valid);
    for (const bad of [{actual:'TIMEOUT'},{hook255:false},{harness:{status:'ERROR'}},
        {subtests:r.subtests.slice(1)},{subtests:[...r.subtests.slice(1),{name:'bad',status:'FAIL'}]}])
      assert(!collect({...r,...bad},restore).valid);
    assert.notEqual(collect({...r,subtests:r.subtests.slice().reverse()},restore).ordered,collect(r,restore).ordered);
    console.log(m,restore?'restore':'control',r.events255.join(' '),collect(r,restore).ordered);
  }
}
run(b,'noSetup');
run(b,'reject');
run(b,'replace');
console.log('Unmodified collection matched. Missing events, incomplete results, wrong arm/status/order and inactive restoration rejected.');
