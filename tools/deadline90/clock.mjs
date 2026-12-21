import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync, cpSync} from 'node:fs';
import {resolve} from 'node:path';

// Use the actual timer queue, prelude, dispatch and cancellation mechanics.
// Fixture ticks are tenths of a millisecond from the page process origin.
function fixture(origin, hidden=false) {
  const messages = [], checks = [];
  let id=0, last=-1;
  function send(at, data, check) {
    assert(Number.isSafeInteger(at) && at>=last); last=at;
    messages.push({...data,fixtureTicks:at}); checks.push(check);
  }
  send(origin,{t:'commit',html:'<!doctype html><body>',url:'https://fixture.invalid/',
    opts:{hidden},metrics:{width:320,height:180,deviceScaleFactor:1}});
  const at=(tick, expression, expected, idle) => {
    const key=++id;
    send(tick,{t:'cdp',id:key,method:'Runtime.evaluate',params:{expression,returnByValue:true}}, (out,delay)=>{
      const reply=out.find(x=>x.id===key);
      assert(reply?.result?.result&&!reply.result.exceptionDetails,JSON.stringify(reply));
      if(expected!==undefined) assert.deepEqual(reply.result.result.value,expected,'tick '+tick+' '+expression);
      if(idle!==undefined) assert.equal(delay,idle,'tick '+tick+' '+expression);
    });
  };
  const tick=(t,delay)=>send(t,{t:'tick'},(_,actual)=>{
    if(delay!==undefined) assert.equal(actual,delay,'origin '+origin+', at '+t);
  });
  const run=(assets='out/assets')=>{
    const data=execFileSync('out/clock-test/ks-engine',[resolve(assets)],{
      input:messages.map(m=>JSON.stringify(m)).join('\n')+'\n',maxBuffer:8<<20,timeout:30000,encoding:'utf8'});
    let turn=0, batch=[];
    for(const line of data.trim().split('\n')) {
      const x=JSON.parse(line);
      assert(!x.error && x.event!=='Runtime.exceptionThrown',line.slice(0,450));
      if (x.idle===undefined) {batch.push(x);continue;}
      checks[turn++]?.(batch,x.idle); batch=[];
    }
    assert.equal(turn,messages.length);
  };
  // Settle initial document tasks and media updates.
  tick(origin+500); tick(origin+1000);
  at(origin+1500,'[performance.now(),document.hidden]',[150,hidden]);
  return {at,tick,run};
}
const due=(start,i)=>Math.floor((3*start+500*i+29)/30);
const intervals=new Set();
let count=0;
for(let origin=0;origin<10;origin++){
  const {at,tick,run}=fixture(200+origin,origin%2===1);
  for(let phase=0;phase<10;phase++) {
    const start=3000+phase*14000+phase;
    const expected=[];
    at(start,`window.log90=[];
      requestAnimationFrame(function next(t){
        log90.push([t,document.timeline.currentTime,performance.now()]);
        if(log90.length<60) requestAnimationFrame(next);
      }); true`,true,due(start,1)-Math.floor(start/10));
    for(let i=1;i<=60;i++) {
      const d=due(start,i), delivered=10*d+(phase+3*i)%10;
      // One tick before the deadline the timer must still be pending.
      tick(d*10-1,1);
      tick(delivered,i===60 ? undefined : due(start,i+1)-d);
      const stamp=(delivered-200-origin)/10;
      expected.push([stamp,stamp,stamp]);
      if(i!==1) intervals.add(d-due(start,i-1));
      count++;
    }
    at(10*due(start,60)+10,'log90',expected);
  }
  run();
}
assert.deepEqual([...intervals].sort(),[16,17]);
console.log(count,'actual callbacks, 10 document phases, 10 initial and rotating install phases, only 16/17 ms intervals');
{
  const {at,tick,run}=fixture(43);
  // At 200.4 ms the frame is due at 218 ms. Ordinary 17 ms timers
  // registered on either side have the same deadline and retain FIFO order.
  at(2004,`window.sequence=[];
    setTimeout((s)=>sequence.push(s),17,'first');
    requestAnimationFrame(()=>sequence.push('frame'));
    const cancelled=requestAnimationFrame(()=>sequence.push('cancelled'));
    cancelAnimationFrame(cancelled);
    const cleared=setTimeout(()=>sequence.push('cleared'),17);
    clearTimeout(cleared);
    setTimeout(()=>sequence.push('last'),17);true`,true,18);
  tick(2179,1); tick(2180);
  at(2181,'sequence',['first','frame','last']);
  // A late callback keeps the one-millisecond positive timer floor. It
  // cannot catch up with another callback on the very same turn.
  at(3000,`sequence.length=0; requestAnimationFrame(t=>{
    sequence.push(t); requestAnimationFrame(u=>sequence.push(u));
  });true`,true,17);
  tick(3568,2);tick(3579,1);tick(3580);
  at(3581,'sequence',[352.5,353.7]);
  at(4000,`sequence.length=0; Object.defineProperty(window,'setTimeout',{get(){throw Error('public timer read')},configurable:true});
    Date.now=()=>-1; requestAnimationFrame(t=>sequence.push([t,document.timeline.currentTime]));true`,true,17);
  tick(4169,1);tick(4170);
  at(4171,'sequence',[[412.7,412.7]]);
  run();
  console.log('FIFO with ordinary timers, cancellation, overdue minimum, public timer replacement and clock identity passed');
}
{
  // A nonstandard timer already installed when the prelude starts must
  // receive the old relative call. The fixture only changes its own assets.
  const assets='out/clock-test/custom';
  cpSync('out/assets',assets,{recursive:true});
  const file=assets+'/web.js';
  const original=readFileSync(file,'utf8');
  writeFileSync(file,`globalThis.setTimeout=((raw)=>function(f,ms,...args){
    if(globalThis.calls90)globalThis.calls90.push(ms);
    return raw(f,ms,...args);
  })(globalThis.setTimeout);\n`+original);
  const {at,tick,run}=fixture(43);
  at(2000,'window.calls90=[];window.sequence=[];requestAnimationFrame(t=>sequence.push(t));true',true,18);
  tick(2179,1);tick(2180);
  at(2181,'[calls90,sequence]',[[17],[213.7]]);
  run(assets);
  console.log('prelude custom timer used original relative fallback');
}
