// default export for jsprof --drive and native profile.mjs. APP=, STEPS=a,b (only these are measured as their own phase)
import{start}from'./server.mjs';import{apps}from'./steps.mjs';import{step,wait,settle}from'./drive.mjs';
let srv;
export default async function({page,client,phase}){srv??=process.env.ORIGIN?{origin:process.env.ORIGIN,s:{closeAllConnections(){},unref(){}}}:await start();srv.s.unref();const n=process.env.APP,a=apps[n];const cdp=client??await page.context().newCDPSession(page);const only=process.env.STEPS?.split(',');
 await page.goto(srv.origin+(a.path??'/'+n),{waitUntil:'commit'});const l=()=>wait(cdp,a.ready);phase?await phase('load',l):await l();await settle(page);
 for(const s of a.steps){let done;const hooks=phase&&(!only||only.includes(s.name))?{before:()=>{let r;const p=new Promise(x=>r=x);done=phase(s.name.replace(/ /g,'-'),()=>p);hooks.r=r},after:()=>{hooks.r()}}:{};const x=await step(page,cdp,s,hooks);await done;if(process.env.SHOW)console.log(x.name,x.ms.toFixed(0),x.shot.toFixed(0))}
 srv.s.closeAllConnections()}
