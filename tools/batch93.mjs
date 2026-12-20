import {startSeries} from './batch93-sample.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';

export async function run({context,pid,kind,refSession,operation,reused,ready,heapSampler,cyclic,retained}){
  const name=process.env.SERIES;
  const [stage,control]=name.split('_');
  const series=startSeries(pid,kind,refSession);
  const page=await context.newPage();
  const counts={instance:6,import:4,shared:4,callback:4,dom:300};
  let units=0,checks=0;
  const info={kind,name};
  const probe=async()=>{if(kind==='goose')series.attach(await heapSampler(context,page,'normal'));};
  const check=async(extra={})=>{checks++;await series.check('work',units,true,extra);};
  const changed='data:text/html,<title>new document</title><p>ready</p>';
  let c,old,inspect;
  try{
    await page.goto('data:text/html,<main></main>');
    await probe();
    await series.check('initial',0);
    if(stage in counts){
      if(stage!=='dom' && !(await ready(page,stage)))throw Error('UNAVAILABLE WebAssembly');
      const task=control==='reuse'?reused:operation;
      for(let i=0;i<120;i++){
        assert.equal(await task(page,stage,i),true);
        units+=counts[stage];
        if((i+1)%12===0||i===0){
          const value=await page.evaluate(stage=>{
            if(stage==='dom')return [firstItem.textContent,firstItem.isConnected,document.querySelector('main').childElementCount];
            const mem=stage==='instance'?firstItem.exports.m:firstItem;
            const v=new Uint8Array(mem.buffer);
            return [v[0],v[239000],v[v.length-1],v.length];
          },stage);
          assert.deepEqual(value,stage==='dom'?['row 0',!i||control==='reuse',300]:[42,42,42,262144]);
          await check({value});
        }
      }
      await page.evaluate(()=>{window.firstItem=null;window.moduleUnderTest=null;document.querySelector('main').replaceChildren();});
    }else if(stage==='single'||stage==='split'){
      const blocks=Number(control);
      assert([1,4,8].includes(blocks));
      const expression='Array.from({length:'+(stage==='single'?blocks:1)+'},()=>'+cyclic+')';
      const expected=Array(blocks).fill(8006000);
      for(let r=1;r<=12;r++){
        const values=[];
        const timer=setInterval(()=>series.instant('pending',r),2);
        const start=performance.now();
        try{
          for(let i=0;i<(stage==='single'?1:blocks);i++)values.push(...await page.evaluate(expression));
        }finally{clearInterval(timer);}
        const ms=performance.now()-start;
        series.instant('returned',r);
        assert.deepEqual(values,expected);
        assert.equal(await page.evaluate(()=>document.querySelector('main').tagName),'MAIN');
        units+=4000*blocks;
        await sleep(35);
        await check({ms,values});
      }
    }else if(stage==='retained'){
      if(!await page.evaluate(()=>typeof WebAssembly==='object'))throw Error('UNAVAILABLE WebAssembly');
      await page.evaluate(retained);
      for(let i=1;i<=32;i++){
        assert.equal(await page.evaluate(cyclic),8006000);
        units+=4000;
        if(i===1||i%4===0){
          const value=await page.evaluate('wasmCheck()');
          assert.deepEqual(value,[42,4096,67]);
          await check({value});
        }
      }
      await page.evaluate(()=>{window.wasmCheck=null;});
    }else if(stage==='handles'||stage==='nodes'||stage==='values'){
      c=await context.newCDPSession(page);
      await c.send('Runtime.enable');
      const evalCDP=async(expression,byValue,group)=>{
        const {result,exceptionDetails}=await c.send('Runtime.evaluate',{expression,returnByValue:byValue,objectGroup:group,includeCommandLineAPI:stage==='nodes'});
        assert(!exceptionDetails,exceptionDetails?.text);
        return byValue?result.value:result.objectId;
      };
      inspect=async objectId=>{
        const {result,exceptionDetails}=await c.send('Runtime.callFunctionOn',{objectId,functionDeclaration:'function(){this.remove();return [this.textContent,this.isConnected]}',returnByValue:true});
        assert(!exceptionDetails);
        return result.value;
      };
      let root;
      if(stage==='nodes'){
        await c.send('DOM.enable');
        root=(await c.send('DOM.getDocument',{depth:-1})).root.nodeId;
      }
      for(let i=1;i<=120;i++){
        const text='item '+i;
        const expression="(()=>{const el=document.createElement('b');el.textContent='item "+i+"';document.querySelector('main').appendChild(el);return el;})()";
        if(stage==='values'){
          const value=await evalCDP('(el=>{el.remove();return [el.textContent,el.isConnected]})('+expression+')',true,'short');
          assert.deepEqual(value,[text,false]);
        }else{
          const id=await evalCDP(expression,false,'short');
          assert(id);
          if(stage==='nodes'){
            const {nodeId}=await c.send('DOM.querySelector',{nodeId:root,selector:'b'});
            assert(nodeId>0);
            await c.send('DOM.setInspectedNode',{nodeId});
          }
          assert.deepEqual(await inspect(id),[text,false]);
          await c.send('Runtime.releaseObjectGroup',{objectGroup:'short'});
          await assert.rejects(c.send('Runtime.getProperties',{objectId:id,ownProperties:true}),/find object|object.*(?:found|id|given)|invalid.*object/i);
          if(stage==='nodes')assert.deepEqual(await evalCDP('[$0.textContent,$0.isConnected]',true,'read'),[text,false]);
        }
        units++;
        if(i===1||i%12===0)await check({text});
      }
      if(stage!=='values'){
        old=await evalCDP("(()=>{const el=document.createElement('b');el.textContent='navigation';return el;})()",false,'until-navigation');
        assert.deepEqual(await inspect(old),['navigation',false]);
      }
    }else throw Error('unknown stage');
    await series.check('drop',units);
    // Normal, matched post-workload commands. No collection request.
    for(let i=0;i<8;i++)assert.equal(await page.evaluate(cyclic),8006000);
    await sleep(100);
    await series.check('idle',units);
    if(old)assert.deepEqual(await inspect(old),['navigation',false]);
    await page.goto(changed);
    assert.equal(await page.evaluate(()=>document.title),'new document');
    if(old){
      await assert.rejects(c.send('Runtime.getProperties',{objectId:old,ownProperties:true}),/find object|object.*(?:found|id|given)|invalid.*object|context.*(?:destroyed|found|id)/i);
      if(stage==='nodes'){
        const {result}=await c.send('Runtime.evaluate',{expression:'typeof $0',includeCommandLineAPI:true,returnByValue:true});
        assert.equal(result.value,'undefined');
      }
      info.oldRejected=true;
    }
    if(c)await c.detach();
    await sleep(250);
    await series.check('navigated',units);
    console.log(JSON.stringify({...info,units,checks}));
  }finally{await series.close(page);}
}
