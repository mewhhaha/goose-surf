// layouts-vertical.mjs FROM TO OUT.json: builds a random page for each seed, changes it step by step, often back to
// earlier values, and writes the geometry after each step. Run it in the folder of a build; CR=1 runs Chromium.
// Compare two builds and Chromium with layouts-compare.py.
import {spawn} from 'node:child_process'; import {writeFileSync} from 'node:fs'; import {createRequire} from 'node:module';
const {chromium}=createRequire(process.env.KITESURF_TEST_DEPS+'/package.json')('playwright-core');
let h=null,b; if(process.env.CR) b=await chromium.launch({executablePath:'/opt/pw-browsers/chromium',args:['--no-sandbox']}); else {h=spawn('out/ks-serve',['--port','0'],{stdio:['ignore','pipe','inherit']});
const url=await new Promise(r=>{let s='';h.stdout.on('data',d=>{s+=d;const m=s.match(/(ws|http):\/\/\S+/);if(m)r(m[0])})});
b=await chromium.connectOverCDP(url.replace(/^ws(:\/\/[^/]+).*/,'http$1')); }
const ctx=await b.newContext();
const [from,to]=process.argv.slice(2).map(Number); const all=[];
for(let seed=from;seed<to;seed++){ const p=await ctx.newPage(); await p.setContent((seed%3?'<!doctype html>':'')+'<style>.a{width:50%}.b{padding:4px}.a .b{height:50%}.c:first-child{margin-top:9px}.b+.c{display:flex}.d{display:none}:has(>.a)>.c{font-size:18px}</style><body></body>');
 const r=await p.evaluate(seed=>{ let x=seed*2654435761>>>0; const R=n=>{x^=x<<13;x>>>=0;x^=x>>>17;x^=x<<5;x>>>=0;return x%n}; const P=a=>a[R(a.length)];
  const disp=['block','flex','grid','inline-block','table','flow-root','inline-flex'],pos=['static','static','relative','absolute','fixed','sticky'],W=['auto','60px','100px','300px','50%','max-content'],H=['auto','40px','120px','50%'];
  const mk=d=>{const e=document.createElement('div');e.style.cssText=`display:${P(disp)};position:${P(pos)};width:${P(W)};height:${P(H)};padding:${R(3)*3}px;${R(4)?'':'float:left;'}${R(5)?'':'overflow:auto;'}${R(3)?'':'left:0;right:0;'}${R(4)?'':'writing-mode:'+P(['vertical-rl','vertical-lr'])+';'}${R(5)?'':'direction:rtl;'}font:14px/18px Arial`;const n=1+R(3);for(let i=0;i<n;i++)e.append(d>0&&R(3)?mk(d-1):document.createTextNode('some words of text here '.repeat(1+R(3))));return e};
  const root=document.createElement('div');root.style.cssText='position:relative;width:400px';for(let i=0;i<3;i++)root.append(mk(3));document.body.append(root);
  const all=()=>[...root.querySelectorAll('*')]; const snap=()=>{const o=[];for(const e of [root,...all()]){const q=e.getBoundingClientRect();o.push([q.x,q.y,q.width,q.height,e.scrollWidth,e.scrollHeight].join());for(const c of e.childNodes)if(c.nodeType===3){const g=document.createRange();g.selectNodeContents(c);o.push([...g.getClientRects()].map(q=>[q.x,q.y,q.width,q.height].join()).join(';'))}}return o};
  root.offsetHeight; const els=[root,...all()]; const log=[],out=[]; const undo=[];
  for(let k=0;k<16;k++){ const live=[root,...all()]; const z=R(10); const e=P(live); const id=e=>live.indexOf(e);
   if(z<3&&undo.length&&R(3)){const [e,q,v]=undo.splice(R(undo.length),1)[0];undo.push([e,q,e.style[q]]);e.style[q]=v;log.push(['back',id(e),q,v])}
   else if(z<5){const q=P(['width','height','width','display','paddingTop','fontSize','position','float']);const v=q==='width'?P(['60px','100px','300px','50%']):q==='height'?P(H):q==='display'?P(disp):q==='fontSize'?P(['14px','20px']):q==='position'?P(pos):q==='float'?P(['left','none','right']):P(['0px','8px']);undo.push([e,q,e.style[q]]);e.style[q]=v;log.push(['set',id(e),q,v])}
   else if(z===5){const c=P(['a','b','c','d']);e.classList.toggle(c);log.push(['class',id(e),c])}
   else if(z===6){const n=mk(1);const at=P([...e.childNodes,null]);e.insertBefore(n,at);log.push(['insert',id(e)])}
   else if(z===7){if(e!==root){log.push(['remove',id(e)]);e.remove()}}
   else if(z===8){const t=P(live);if(e!==root&&!e.contains(t)){log.push(['move',id(e),id(t)]);t.append(e)}}
   else {const w=document.createTreeWalker(root,4),L=[];while(w.nextNode())L.push(w.currentNode);if(L.length){const t=P(L);t.data=P(['x','some words of text here again and again','a b']);log.push(['text'])}if(R(2)){e.scrollTop=R(40);e.scrollLeft=R(40)}}
   if(R(4)===0){out.push([]);continue}
   const a=snap(); out.push(a);}
 return {out,log};},seed).catch(e=>({err:String(e).slice(0,150)}));
 all.push(r); await p.close(); }
writeFileSync(process.argv[4],JSON.stringify(all)); h&&h.kill();b.close&&0; process.exit();
