import{createServer}from'node:http';import{readFileSync,existsSync}from'node:fs';import{extname,join}from'node:path';import ssr from'./server/ssr-server.js';import{make}from'./src/data.js';
const T={'.js':'text/javascript','.css':'text/css','.html':'text/html'},here=import.meta.dirname,base=readFileSync(here+'/src/base.css','utf8');
const dir=process.env.DEV?'dev':'dist';
const page=(css,body,js)=>`<!doctype html><meta charset=utf-8><title>app</title>${css}<body>${body}${js?`<script src="/${js}.js"></script>`:''}</body>`;
const row=r=>`<tr data-row=${r.id} x-data="{on:false}" :class="on&&'sel'"><td><input type=checkbox x-model="on"></td><td>${r.name}</td><td>${r.email}</td><td><button hx-get="/row/${r.id}" hx-target="closest tr" hx-swap="outerHTML">Edit</button></td></tr>`;
let store=make(300);const html=()=>ssr(),b=`<style>${base}</style>`;
const own=new Set(['mui','antd','aggrid']);
export function start(port=0){return new Promise(ok=>{const s=createServer((q,r)=>{const u=new URL(q.url,'http://x'),p=u.pathname;let m,out,type='text/html';
if(p==='/ssr')out=page(b,`<div id=root>${html()}</div>`,'ssr');
else if(p==='/htmx')out=page(b,`<header x-data="{open:false,dlg:false}"><input id=filter name=q hx-get=/rows hx-trigger="input delay:1ms" hx-target="#rows"><button id=add hx-get=/more hx-target="#rows" hx-swap=beforeend>Add</button><button id=menu @click="open=!open">Menu</button><div id=open x-show=open>One Two</div><button id=dlg @click="dlg=true">New</button><template x-if=dlg><div class=back><div class=modal role=dialog><input><button id=close @click="dlg=false">Close</button></div></div></template></header><table><tbody id=rows>${store.map(row).join('')}</tbody></table>`,'htmx');
else if(p==='/rows')out=store.filter(r=>r.name.toLowerCase().includes(u.searchParams.get('q').toLowerCase())).map(row).join('');
else if(p==='/more')out=make(100,300).map(row).join('');
else if(m=/^\/row\/(\d+)/.exec(p))out=`<tr data-row=${m[1]} class=edited><td></td><td><input value=x></td></tr>`;
else if(p==='/angular/')out=readFileSync(here+'/ng/out/browser/index.html');
else if(p.startsWith('/angular/')){const f=join(here,'ng/out/browser',p.slice(9));if(!existsSync(f)){r.writeHead(404);return r.end()}out=readFileSync(f);type=T[extname(f)]}
else if(extname(p)){const f=[join(here,dir,p),join(here,'dist',p)].find(existsSync);if(!f){r.writeHead(404);return r.end()}out=readFileSync(f);type=T[extname(f)]}
else{const n=p.split('/')[1];const css=['radix','vue','shoelace','svelte'].includes(n)?`<link rel=stylesheet href="/${n}.css">`:'';out=page((own.has(n)||n==='radix'?'<style>body{margin:0}</style>':b)+css,n==='shoelace'?'<shop-app></shop-app>':'<div id=root></div>',n)}
r.writeHead(200,{'content-type':type+'; charset=utf-8','cache-control':'no-store'});r.end(out)});s.listen(port,'127.0.0.1',()=>ok({s,origin:`http://127.0.0.1:${s.address().port}`}))})}
if(process.argv[1]===import.meta.filename)console.log((await start(+process.argv[2]||8123)).origin);
