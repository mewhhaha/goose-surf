// One app, all steps, on an open page. Returns [{name, ms, shot}]
export const wait=(cdp,e,t=8000)=>cdp.send('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`new Promise((ok,no)=>{const s=performance.now(),f=()=>{let v=false;try{v=${e}}catch{}if(v){document.body.getBoundingClientRect();ok(true)}else if(performance.now()-s>${t})no(new Error('timeout'));else setTimeout(f,1)};f()})`}).then(r=>{if(r.exceptionDetails)throw new Error('timeout: '+e)});
export const settle=p=>p.waitForTimeout(250);
export async function step(page,cdp,s,hooks={}){
 const pt=async q=>{const b=await page.evaluate(q=>{const e=document.querySelector(q);if(!e)return null;const r0=e.getBoundingClientRect();if(r0.top<0||r0.bottom>innerHeight)e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}},q);if(!b)throw new Error('no '+q);return b};
 const mouse=(type,p,o={})=>cdp.send('Input.dispatchMouseEvent',{type,x:p.x,y:p.y,button:type==='mouseMoved'?'none':'left',clickCount:type==='mouseMoved'?0:1,...o});
 let go;
 if(s.click){const p=await pt(s.click);await mouse('mouseMoved',p);await page.waitForTimeout(60);go=async()=>{await mouse('mousePressed',p);await mouse('mouseReleased',p)}}
 else if(s.type){await page.evaluate(q=>document.querySelector(q).focus(),s.type[0]);go=async()=>{for(const c of s.type[1])await cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:c,text:c,unmodifiedText:c}).then(()=>cdp.send('Input.dispatchKeyEvent',{type:'keyUp',key:c}))}}
 else if(s.clear){await page.evaluate(q=>{const e=document.querySelector(q);e.focus();e.select()},s.clear);go=()=>cdp.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8})}
 else if(s.eval)go=()=>cdp.send('Runtime.evaluate',{expression:s.eval});
 else if(s.drag){const a=await pt(s.drag[0]),b=await pt(s.drag[1]),n=s.drag[2];go=async()=>{await mouse('mouseMoved',a);await mouse('mousePressed',a);for(let i=1;i<=n;i++){await mouse('mouseMoved',{x:a.x+(b.x-a.x)*i/n,y:a.y+(b.y-a.y)*i/n},{button:'left',buttons:1});await cdp.send('Runtime.evaluate',{awaitPromise:true,expression:'new Promise(r=>requestAnimationFrame(()=>setTimeout(r)))'})}await mouse('mouseReleased',b)}}
 await hooks.before?.(s);
 const t=performance.now();await go();await wait(cdp,s.until);const ms=performance.now()-t;
 const t2=performance.now();await page.screenshot({animations:'allow',caret:'initial'});const shot=performance.now()-t2;
 await hooks.after?.(s);await settle(page);return{name:s.name,ms,shot}}
