// Typing, keys, undo, paste and selecting in real editors. Build the pages first with pages.mjs.
//   ED=tiptap,cm N=300 STEPS=type,enter node tools/perf/findings/forms/run.mjs tools/perf/findings/editors/editors.mjs
// ED: tiptap lexical quill slate ck cm xterm tags (monaco, tiny and tinyinline only with the fix for class-static-order).
// STEPS: the start of the names to run; without it all.
import {createServer} from 'node:http'; import {readFile} from 'node:fs/promises'; import {resolve} from 'node:path';
const D=resolve(import.meta.dirname,'../../../../out/perf-editors');
const T={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',svg:'image/svg+xml'};
const srv=createServer(async(q,r)=>{const p=q.url.split('?')[0];try{const b=await readFile(D+p);r.setHeader('content-type',T[p.split('.').pop()]??'application/octet-stream');r.end(b)}catch{r.statusCode=404;r.end()}}).listen(0,'127.0.0.1');srv.unref();
await new Promise(r=>srv.once('listening',r));
const N=process.env.N??300, port=srv.address().port;
const raf=page=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>setTimeout(r,0))));
const seq=async(page,k,n)=>{for(let i=0;i<n;i++)await page.keyboard.press(k);await raf(page)};
export default async({page,phase:ph0})=>{
 for(const ed of (process.env.ED??'tiptap').split(',')){
  const want=process.env.STEPS?.split(',');const phase=(n,f)=>want&&n!=='load'&&n!=='click'&&!want.some(w=>n.startsWith(w))?0:ph0(ed+' '+n,async()=>{try{return await Promise.race([f(),new Promise((_,j)=>setTimeout(()=>j(new Error('TIMEOUT')),40000))])}catch(e){return 'ERR '+e.message.slice(0,90)}});
  await phase('load',async()=>{await page.goto(`http://127.0.0.1:${port}/${ed}.html?n=${N}`);await page.waitForFunction(()=>window.ready,null,{timeout:30000});await raf(page)});
  if(ed==='xterm'){await phase('log 5000',async()=>{await page.evaluate(()=>log(5000));await raf(page)});
   await page.click('.xterm-screen');await phase('type 30',async()=>{await page.keyboard.type('ls -la /usr/local/lib/node_mod');await raf(page)});
   await phase('wheel 10',async()=>{for(let i=0;i<10;i++){await page.mouse.wheel(0,-300)}await raf(page)});await phase('select all',()=>page.evaluate(()=>{ed.selectAll();return ed.getSelection().length}));await phase('shot',async()=>{await page.screenshot()});continue}
  if(ed==='tags'){await phase('open',async()=>{await page.click('.ts-control');await raf(page)});await phase('type 8',async()=>{await page.keyboard.type('the quic',{delay:0});await page.waitForTimeout(0);await raf(page)});await phase('pick 5',()=>seq(page,'Enter',5));await phase('arrows 20',()=>seq(page,'ArrowDown',20));await page.keyboard.press('Escape');
   await phase('date open',()=>page.locator('#d').click());await phase('month x12',async()=>{for(let i=0;i<12;i++)await page.locator('.flatpickr-next-month').click()});await phase('pick day',()=>page.locator('.flatpickr-day:not(.prevMonthDay)').nth(10).click());
   await phase('tagify type',async()=>{await page.click('.tagify__input');await page.keyboard.type('the brown,fox jum,');await raf(page);return page.evaluate(()=>tg.value.length)});continue}
  let ctx=page,target={tiptap:'.tiptap',cm:'.cm-content',monaco:'.view-lines',lexical:'#root',quill:'.ql-editor',slate:'#ed',ck:'.ck-content',tinyinline:'#root',tiny:'body'}[ed];
  if(ed==='tiny')ctx=page.frameLocator('iframe');
  const p=ctx.locator(target+(ed==='monaco'?' .view-line':ed==='cm'?' .cm-line':ed==='slate'?' [data-slate-node=element]':' p')).nth(1);
  await phase('click',async()=>{await p.click();await raf(page)});
  await phase('type 30',async()=>{await page.keyboard.type('hello wide world of the typing');await raf(page)});
  await phase('enter 10',()=>seq(page,'Enter',10));
  await phase('backspace 20',()=>seq(page,'Backspace',20));
  await phase('arrow down 20',()=>seq(page,'ArrowDown',20));
  await phase('shift+down 20',()=>seq(page,'Shift+ArrowDown',20));
  await phase('undo 5',()=>seq(page,'Control+z',5));
  await phase('bold',()=>seq(page,'Control+b',2));
  await phase('paste 20 lines',async()=>{await page.evaluate(()=>{const d=new DataTransfer();d.setData('text/plain',Array.from({length:20},(_,i)=>para(i)).join('\n'));const doc=document.querySelector('iframe.tox-edit-area__iframe')?.contentDocument??document;const a=doc.activeElement;a.dispatchEvent(new ClipboardEvent('paste',{clipboardData:d,bubbles:true,cancelable:true}))});await raf(page)});
  await phase('insertText 600',async()=>{await page.keyboard.insertText('lorem ipsum '.repeat(50));await raf(page)});
  await phase('drag select',async()=>{await page.mouse.move(200,200);await page.mouse.down();for(let i=0;i<20;i++)await page.mouse.move(200+i*5,200+i*10);await page.mouse.up();await raf(page)});
  await phase('ctrl+a,c',async()=>{await page.keyboard.press('Control+a');await page.keyboard.press('Control+c');await raf(page)});
  await phase('type over all',async()=>{await page.keyboard.type('x');await raf(page)});
  await phase('undo all',async()=>{await page.keyboard.press('Control+z');await raf(page)});
  await phase('shot',async()=>{await page.screenshot()});
 }};
