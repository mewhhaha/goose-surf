// Times real libraries and platform features that move data, in Goose Surf and Chromium.
//   bash tools/perf/findings/data/setup.sh                    once: fetches the packages
//   node tools/perf/findings/data/libs.mjs                    list the cases
//   node tools/perf/findings/data/libs.mjs CASE... [SIZE...]  median of --n runs (5), each in a fresh page
//   --goose  only Goose Surf   --chromium only Chromium   --limit S  give up after S seconds (30)
//   --serve PORT  keep the first case at /index for a profiler; the page has go(), which returns a promise
// KS_HOST and CHROMIUM pick other browsers.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, launch } from '../../host/scenarios.mjs';

const dir = fileURLToPath(new URL('../../../../out/data-libs/', import.meta.url));
const args = process.argv.slice(2), flag = (k, d) => { const i = args.indexOf(k); return i < 0 ? d : args.splice(i, 2)[1]; };
const has = k => args.includes(k) && !!args.splice(args.indexOf(k), 1);
const runs = +flag('--n', 5), limit = +flag('--limit', 30), port = +flag('--serve', 0), goose = has('--goose'), chromium = has('--chromium');
const M = 1 << 20;

// Shared by the pages.
const util = `
const recs=(n)=>Array.from({length:n},(_,i)=>({id:i,name:'Item '+i,email:'user'+i+'@example.test',active:i%3===0,price:i*1.25,tags:['a','b'+i%7],text:'Some words number '+i+' about '+['trees','rivers','stones','birds'][i%4]+' and '+['light','rain','snow'][i%3]}));
const bytes=n=>{const d=new Uint8Array(n);for(let i=0;i<Math.min(n,65536);i++)d[i]=(i*31>>3)^(i*7);for(let i=65536;i<n;i*=2)d.copyWithin(i,0,Math.min(i,n-i));return d};
const once=(t,k)=>new Promise((ok,no)=>{t.addEventListener(k,ok,{once:true});t.addEventListener('error',e=>no(Error(e.message||'error')),{once:true})});
`;
// `page` runs before the clock starts and must define globalThis.run(), whose answer `expect` names.
const cases = {
  'comlink-calls': { about: 'N awaited calls of a worker through comlink', sizes: [200, 800, 3200],
    worker: `import * as C from 'comlink';C.expose({add:(a,b)=>a+b})`,
    page: `import * as C from 'comlink';const api=C.wrap(new Worker('/worker.js'));await api.add(1,1);globalThis.run=async()=>{let s=0;for(let i=0;i<n;i++)s=await api.add(s,1);return s}`, expect: n => n },
  'comlink-table': { about: 'a worker sorts and filters N records through comlink', sizes: [1000, 4000, 16000],
    worker: `import * as C from 'comlink';C.expose({view:l=>l.filter(r=>r.price>=0).sort((a,b)=>b.price-a.price)})`,
    page: `import * as C from 'comlink';const api=C.wrap(new Worker('/worker.js')),l=recs(n);await api.view([]);globalThis.run=async()=>(await api.view(l)).length`, expect: n => n },
  'minisearch': { about: 'a worker indexes N records with minisearch and answers 20 queries', sizes: [500, 2000, 8000],
    worker: `import M from 'minisearch';let m;onmessage=({data})=>{if(data.docs){m=new M({fields:['name','text'],storeFields:['name','price']});m.addAll(data.docs);postMessage({ready:m.documentCount})}else postMessage({hits:data.q?m.search(data.q).slice(0,50):[]})}`,
    page: `const w=new Worker('/worker.js'),l=recs(n);const ask=m=>{const p=once(w,'message');w.postMessage(m);return p.then(e=>e.data)};await ask({});globalThis.run=async()=>{const a=await ask({docs:l});let h=0;for(let i=0;i<20;i++)h+=(await ask({q:'item '+i})).hits.length;return a.ready}`, expect: n => n },
  'minisearch-page': { about: 'the same index, without a worker', sizes: [500, 2000, 8000],
    page: `import M from 'minisearch';const l=recs(n);globalThis.run=async()=>{const m=new M({fields:['name','text'],storeFields:['name','price']});m.addAll(l);let h=0;for(let i=0;i<20;i++)h+=m.search('item '+i).slice(0,50).length;return m.documentCount}`, expect: n => n },
  'lunr': { about: 'lunr indexes N records in the page and is saved as JSON', sizes: [252, 1000],
    page: `import lunr from 'lunr';const l=recs(n);globalThis.run=async()=>{const x=lunr(function(){this.ref('id');this.field('name');this.field('text');l.forEach(d=>this.add(d))});return lunr.Index.load(JSON.parse(JSON.stringify(x))).search('trees').length}`, expect: n => n / 4 },
  'papaparse': { about: 'papaparse reads a CSV of N rows in a worker', sizes: [1000, 4000, 16000],
    page: `const s=document.createElement('script');s.src='/papaparse.js';document.head.append(s);await once(s,'load');const csv='id,name,price,date,note\\n'+Array.from({length:n},(_,i)=>i+',"Item, '+i+'",'+i*1.5+',2024-01-0'+(i%9+1)+',ok').join('\\n');globalThis.run=()=>new Promise((ok,no)=>{let c=0;Papa.parse(csv,{worker:true,header:true,dynamicTyping:true,chunk:r=>{c+=r.data.length},complete:()=>ok(c),error:no})})`, expect: n => n },
  'papaparse-page': { about: 'the same CSV, without a worker', sizes: [1000, 4000, 16000],
    page: `import P from 'papaparse';const csv='id,name,price,date,note\\n'+Array.from({length:n},(_,i)=>i+',"Item, '+i+'",'+i*1.5+',2024-01-0'+(i%9+1)+',ok').join('\\n');globalThis.run=async()=>P.parse(csv,{header:true,dynamicTyping:true}).data.length`, expect: n => n },
  'sqlite-start': { about: 'start sql.js (wasm sqlite, 640 KB) in a worker and make a table', sizes: [1],
    page: `globalThis.run=async()=>{const w=new Worker('/worker.sql-wasm.js');const ask=m=>{const p=once(w,'message');w.postMessage(m);return p.then(e=>e.data)};await ask({id:1,action:'open'});const r=await ask({id:2,action:'exec',sql:'create table t(a,b);insert into t values(1,2);select count(*) from t'});return r.results[0].values[0][0]}`, expect: () => 1 },
  'sqlite-rows': { about: 'sql.js in a worker: insert N rows in one statement, group them, read all back', sizes: [500, 2000, 8000],
    page: `const w=new Worker('/worker.sql-wasm.js');const ask=m=>{const p=once(w,'message');w.postMessage(m);return p.then(e=>{if(e.data.error)throw Error(e.data.error);return e.data})};await ask({id:1,action:'open'});await ask({id:2,action:'exec',sql:'create table t(id integer primary key,name,price)'});globalThis.run=async()=>{await ask({id:3,action:'exec',sql:'with recursive c(i) as (select 0 union all select i+1 from c where i<'+(n-1)+") insert into t select i,'Item '||i,i*1.5 from c"});await ask({id:4,action:'exec',sql:'select id%10,sum(price) from t group by 1'});return (await ask({id:5,action:'exec',sql:'select * from t'})).results[0].values.length}`, expect: n => n },
  'yjs-local': { about: 'N edits of a yjs text, each applied to a second document', sizes: [250, 1000, 4000],
    page: `import * as Y from 'yjs';globalThis.run=async()=>{const a=new Y.Doc,b=new Y.Doc;a.on('update',u=>Y.applyUpdate(b,u));const t=a.getText('t');for(let i=0;i<n;i++)t.insert(i%7?t.length:0,'x');return b.getText('t').length}`, expect: n => n },
  'yjs-websocket': { about: 'two y-websocket clients, one makes N edits, the other sees them', sizes: [100, 400, 1600],
    page: `import * as Y from 'yjs';import{WebsocketProvider as W}from'y-websocket';const a=new Y.Doc,b=new Y.Doc,room='r'+Math.random(),o={disableBc:true};const url=location.origin.replace('http','ws')+'/yjs';const p=[a,b].map(d=>new W(url,room,d,o));await Promise.all(p.map(x=>x.synced||new Promise(ok=>x.once('sync',ok))));globalThis.run=()=>new Promise(ok=>{const t=b.getText('t');t.observe(()=>{if(t.length===n)ok(t.length)});for(let i=0;i<n;i++)a.getText('t').insert(i,'x')})`, expect: n => n },
  'socketio-ack': { about: 'N socket.io messages, each waits for its acknowledgement', sizes: [100, 400],
    page: `import{io}from'socket.io-client';const s=io({transports:['websocket']});await new Promise(ok=>s.on('connect',ok));globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++)c+=(await s.emitWithAck('echo',{i,name:'x'})).i>=0;return c}`, expect: n => n },
  'socketio-burst': { about: 'the socket.io server sends N small events', sizes: [500, 2000, 8000],
    page: `import{io}from'socket.io-client';const s=io({transports:['websocket']});await new Promise(ok=>s.on('connect',ok));globalThis.run=()=>new Promise(ok=>{let c=0;s.on('tick',()=>{if(++c===n)ok(c)});s.emit('burst',n)})`, expect: n => n },
  'tus': { about: 'tus upload of N bytes in pieces of 256 KB', sizes: [M, 4 * M],
    page: `import * as T from 'tus-js-client';const f=new File([bytes(n)],'a.bin');globalThis.run=()=>new Promise((ok,no)=>new T.Upload(f,{endpoint:'/tus',chunkSize:262144,retryDelays:null,storeFingerprintForResuming:false,onError:no,onSuccess:()=>ok(n)}).start())`, expect: n => n },
  'pako': { about: 'pako deflates and inflates N bytes', sizes: [65536, 262144, M],
    page: `import p from 'pako';const t=new TextEncoder().encode(JSON.stringify(recs(9000))).subarray(0,n);globalThis.run=async()=>p.inflate(p.deflate(t)).length`, expect: n => n },
  'fflate-worker': { about: 'fflate zips N bytes in its own worker (async API)', sizes: [65536, 262144, M],
    page: `import{gzip,gunzipSync}from'fflate';const t=new TextEncoder().encode(JSON.stringify(recs(9000))).subarray(0,n);globalThis.run=()=>new Promise((ok,no)=>gzip(t,{consume:false},(e,d)=>e?no(e):ok(d.length>99)))`, expect: () => true },
  'jose-hs256': { about: 'jose signs and verifies N tokens, HS256', sizes: [50, 200, 800],
    page: `import{SignJWT,jwtVerify}from'jose';const k=new TextEncoder().encode('a secret of at least 32 bytes long!');globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++){const t=await new SignJWT({u:i}).setProtectedHeader({alg:'HS256'}).setIssuedAt().sign(k);c+=(await jwtVerify(t,k)).payload.u===i}return c}`, expect: n => n },
  'jose-es256': { about: 'jose signs and verifies N tokens, ES256', sizes: [5, 20],
    page: `import{SignJWT,jwtVerify,generateKeyPair}from'jose';const k=await generateKeyPair('ES256');globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++){const t=await new SignJWT({u:i}).setProtectedHeader({alg:'ES256'}).sign(k.privateKey);c+=(await jwtVerify(t,k.publicKey)).payload.u===i}return c}`, expect: n => n },
  'jose-rs256': { about: 'jose signs and verifies N tokens, RS256', sizes: [2, 8],
    page: `import{SignJWT,jwtVerify,importPKCS8}from'jose';const k=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++){const t=await new SignJWT({u:i}).setProtectedHeader({alg:'RS256'}).sign(k.privateKey);c+=(await jwtVerify(t,k.publicKey)).payload.u===i}return c}`, expect: n => n },
  'rsa-generate': { about: 'crypto.subtle.generateKey, RSA 2048 (N keys)', sizes: [1], page: `globalThis.run=async()=>{for(let i=0;i<n;i++)await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);return n}`, expect: n => n },
  'subtle-digest': { about: 'SHA-256 of N bytes', sizes: [M, 4 * M, 16 * M], page: `const d=bytes(n);globalThis.run=async()=>(await crypto.subtle.digest('SHA-256',d)).byteLength`, expect: () => 32 },
  'subtle-aes': { about: 'AES-GCM encrypts and decrypts N bytes', sizes: [M, 4 * M], page: `const d=bytes(n),k=await crypto.subtle.generateKey({name:'AES-GCM',length:256},true,['encrypt','decrypt']),iv=new Uint8Array(12);globalThis.run=async()=>(await crypto.subtle.decrypt({name:'AES-GCM',iv},k,await crypto.subtle.encrypt({name:'AES-GCM',iv},k,d))).byteLength`, expect: n => n },
  'subtle-pbkdf2': { about: 'PBKDF2-SHA256 with N rounds', sizes: [10000, 100000], page: `const k=await crypto.subtle.importKey('raw',new Uint8Array(16),'PBKDF2',false,['deriveBits']);globalThis.run=async()=>(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(16),iterations:n},k,256)).byteLength`, expect: () => 32 },
  'sse': { about: 'an EventSource gets N events', sizes: [500, 2000, 8000], page: `globalThis.run=()=>new Promise((ok,no)=>{let c=0;const e=new EventSource('/sse?n='+n);e.onmessage=m=>{if(++c===n){e.close();ok(c)}};e.onerror=()=>no(Error('sse'))})`, expect: n => n },
  'streams': { about: 'N chunks through two TransformStreams', sizes: [500, 2000, 8000], page: `globalThis.run=async()=>{let i=0,c=0;const r=new ReadableStream({pull(k){i<n?k.enqueue(i++):k.close()}}).pipeThrough(new TransformStream({transform(x,k){k.enqueue(x+1)}})).pipeThrough(new TransformStream({transform(x,k){k.enqueue(x-1)}})).getReader();for(;;){const{done}=await r.read();if(done)return c;c++}}`, expect: n => n },
  'opfs': { about: 'write N bytes to the origin private file system and read them back', sizes: [M, 4 * M], page: `const d=bytes(n),h=await(await navigator.storage.getDirectory()).getFileHandle('f'+Math.random(),{create:true});globalThis.run=async()=>{const w=await h.createWritable();await w.write(d);await w.close();return(await(await h.getFile()).arrayBuffer()).byteLength}`, expect: n => n },
  'opfs-sync': { about: 'N writes of 4 KB with a sync access handle in a worker, then N reads', sizes: [64, 256, 1024], 
    worker: `onmessage=async({data:n})=>{if(!n)return postMessage(0);const h=await(await(await navigator.storage.getDirectory()).getFileHandle('s'+Math.random(),{create:true})).createSyncAccessHandle();const b=new Uint8Array(4096).fill(7);let c=0;for(let i=0;i<n;i++)h.write(b,{at:i*4096});h.flush();for(let i=0;i<n;i++)c+=h.read(b,{at:i*4096});h.close();postMessage(c/4096)}`,
    page: `const w=new Worker('/worker.js');let p=once(w,'message');w.postMessage(0);await p;globalThis.run=async()=>{const p=once(w,'message');w.postMessage(n);return(await p).data}`, expect: n => n },
  'blob-reader': { about: 'read a Blob of N bytes: FileReader as data URL and buffer, slices of 64 KB', sizes: [M, 4 * M], page: `const b=new Blob([bytes(n)]);globalThis.run=async()=>{const f=k=>new Promise(ok=>{const r=new FileReader;r.onload=()=>ok(r.result);r[k](b)});const u=await f('readAsDataURL');await f('readAsArrayBuffer');let c=0;for(let i=0;i<n;i+=65536)c+=(await b.slice(i,i+65536).arrayBuffer()).byteLength;return c}`, expect: n => n },
  'base64': { about: 'Uint8Array toBase64 and fromBase64 on N bytes', sizes: [16384, 65536, 262144], page: `const d=bytes(n);globalThis.run=async()=>Uint8Array.fromBase64(d.toBase64()).length`, expect: n => n },
  'text-codec': { about: 'TextEncoder and TextDecoder on N characters, 1 in 8 not ASCII', sizes: [M, 4 * M], page: `const s='abcdefg\\u00e9'.repeat(n/8);globalThis.run=async()=>new TextDecoder().decode(new TextEncoder().encode(s)).length`, expect: n => n },
  'text-codec-small': { about: 'N times TextEncoder and TextDecoder on 20 characters', sizes: [2000, 8000, 32000], page: `const e=new TextEncoder,d=new TextDecoder;globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++)c+=d.decode(e.encode('hello world of text '))==='hello world of text ';return c}`, expect: n => n },
  'compress': { about: 'CompressionStream and back, N bytes of JSON', sizes: [262144, M, 4 * M], page: `const t=new TextEncoder().encode(JSON.stringify(recs(36000))).subarray(0,n);globalThis.run=async()=>(await new Response(new Blob([t]).stream().pipeThrough(new CompressionStream('gzip')).pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()).byteLength`, expect: n => n },
  'formdata': { about: 'multipart body of N fields made and read back', sizes: [100, 400, 1600], page: `globalThis.run=async()=>{const f=new FormData;for(let i=0;i<n;i++)f.append('k'+i,i%10?'value '+i:new File(['data '+i],'f'+i));return [...(await new Response(f).formData()).keys()].length}`, expect: n => n },
  'json': { about: 'JSON.stringify and parse of N records', sizes: [2000, 8000, 32000], page: `const l=recs(n);globalThis.run=async()=>JSON.parse(JSON.stringify(l)).length`, expect: n => n },
  'local-storage': { about: 'N rounds of saving a small state in localStorage with 100 other keys', sizes: [200, 800], page: `localStorage.clear();for(let i=0;i<100;i++)localStorage.setItem('k'+i,'v'.repeat(200));globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++){localStorage.setItem('s',JSON.stringify({i,open:true}));c+=JSON.parse(localStorage.getItem('s')).i===i}return c}`, expect: n => n },
  'frame-messages': { about: 'N messages to a same-origin frame and back', sizes: [500, 2000, 8000], page: `const f=document.createElement('iframe');f.src='/frame';document.body.append(f);await once(f,'load');globalThis.run=()=>new Promise(ok=>{let c=0;onmessage=()=>{if(++c===n)ok(c)};for(let i=0;i<n;i++)f.contentWindow.postMessage({i},'*')})`, expect: n => n },
  'frame-messages-far': { about: 'N messages to a frame of another site and back', sizes: [500, 2000, 8000], page: `const f=document.createElement('iframe');f.src='http://localhost:'+location.port+'/frame';document.body.append(f);await once(f,'load');globalThis.run=()=>new Promise(ok=>{let c=0;onmessage=()=>{if(++c===n)ok(c)};for(let i=0;i<n;i++)f.contentWindow.postMessage({i},'*')})`, expect: n => n },
  'channel-objects': { about: 'an array of N records through a MessageChannel', sizes: [1000, 4000, 16000], page: `const l=recs(n);globalThis.run=()=>new Promise(ok=>{const c=new MessageChannel;c.port2.onmessage=e=>ok(e.data.length);c.port1.postMessage(l)})`, expect: n => n },
  'clone-map': { about: 'structuredClone of a Map of N small objects', sizes: [1000, 4000, 16000], page: `const m=new Map(recs(n).map(r=>[r.id,{a:r.id,b:[r.name],d:new Date(r.id)}]));globalThis.run=async()=>structuredClone(m).size`, expect: n => n },
  'service-worker': { about: 'N fetches answered by a service worker from its cache', sizes: [50, 200],
    worker: `oninstall=e=>{skipWaiting();e.waitUntil(caches.open('v').then(c=>c.addAll(['/tiny'])))};onactivate=e=>e.waitUntil(clients.claim());onfetch=e=>{if(e.request.url.includes('/tiny'))e.respondWith(caches.match(e.request,{ignoreSearch:true}).then(r=>r||fetch(e.request)))}`,
    page: `await navigator.serviceWorker.register('/worker.js');if(!navigator.serviceWorker.controller)await new Promise(ok=>navigator.serviceWorker.addEventListener('controllerchange',ok));globalThis.run=async()=>{let c=0;for(let i=0;i<n;i++)c+=(await(await fetch('/tiny?'+i)).text())==='ok';return c}`, expect: n => n },
  'fetch-many': { about: 'N JSON requests at once', sizes: [100, 400, 1600], page: `globalThis.run=async()=>(await Promise.all(Array.from({length:n},(_,i)=>fetch('/json?'+i).then(r=>r.json())))).filter(r=>r.ok).length`, expect: n => n },
};
if (!args.length) { for (const [k, c] of Object.entries(cases)) console.log(k.padEnd(19), c.sizes.join(' ').padEnd(24), c.about); process.exit(); }
if (!existsSync(join(dir, 'node_modules/esbuild'))) { console.error('First run: bash tools/perf/findings/data/setup.sh'); process.exit(1); }
const need = createRequire(join(dir, 'x.js')), esbuild = need('esbuild'), { Server } = need('socket.io'), { WebSocketServer } = need('ws'), { setupWSConnection } = need('y-websocket/bin/utils');
const bundle = async (code, format = 'iife') => (await esbuild.build({ stdin: { contents: code, resolveDir: dir }, bundle: true, write: false, format, platform: 'browser', define: { global: 'globalThis' }, logLevel: 'error' })).outputFiles[0].text;
const sizes = args.filter(a => /^\d+$/.test(a)).map(Number), names = args.filter(a => !/^\d+$/.test(a));
let files = {};
const js = 'text/javascript', uploads = new Map();
const server = createServer({ keepAliveTimeout: 60000 }, async (req, res) => {
  const u = new URL(req.url, 'http://x'), send = (type, body, head) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...head }); res.end(body); };
  if (files[u.pathname]) return send(...files[u.pathname]);
  if (u.pathname === '/tiny') return send('text/plain', 'ok');
  if (u.pathname === '/json') return send('application/json', '{"ok":true,"items":[1,2,3],"name":"small"}');
  if (u.pathname === '/frame') return send('text/html', '<!doctype html><script>onmessage=e=>e.source.postMessage(e.data,"*")</script>');
  if (u.pathname === '/sse') { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (let i = 0; i < +u.searchParams.get('n'); i++) { res.write(`id: ${i}\ndata: {"i":${i},"text":"some news"}\n\n`); if (i % 20 === 19) await new Promise(setImmediate); } return; }
  if (u.pathname === '/tus' && req.method === 'POST') { const id = '/tus/' + uploads.size; uploads.set(id, 0); res.writeHead(201, { location: id, 'tus-resumable': '1.0.0' }); return res.end(); }
  if (uploads.has(u.pathname) && req.method === 'PATCH') { let n = uploads.get(u.pathname); for await (const c of req) n += c.length; uploads.set(u.pathname, n); res.writeHead(204, { 'upload-offset': n, 'tus-resumable': '1.0.0' }); return res.end(); }
  if (u.pathname.endsWith('.wasm')) return send('application/wasm', readFileSync(join(dir, 'node_modules/sql.js/dist/sql-wasm.wasm')));
  if (!u.pathname.startsWith('/socket.io')) { res.writeHead(404); res.end(); }
});
const y = new WebSocketServer({ noServer: true }); y.on('connection', (c, r) => setupWSConnection(c, r));
new Server(server, { serveClient: false, destroyUpgrade: false }).on('connection', s => { s.on('echo', (m, f) => f(m)); s.on('burst', n => { for (let i = 0; i < n; i++) s.emit('tick', { i, name: 'news' }); }); });
server.on('upgrade', (q, s, h) => { if (q.url.startsWith('/yjs')) y.handleUpgrade(q, s, h, c => y.emit('connection', c, q)); });
server.listen(port, '127.0.0.1'); await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port, median = a => [...a].sort((x, z) => x - z)[a.length >> 1];
const prepare = async (c, n) => {
  // import lines first, the rest in an async function
  const [, imports, body] = /^((?:import\s*[^;]*;)*)([^]*)$/.exec(c.page.replace(/;import/g, ';import'));
  files = { '/index': ['text/html', `<!doctype html><title>t</title><body><script src=/page.js></script>`],
    '/page.js': [js, await bundle(`${imports}\n${util}\nglobalThis.go=(async()=>{const n=${n};${body}})().then(()=>async()=>{const t=performance.now();const r=await run();return[r,performance.now()-t]});globalThis.go=(p=>async()=>(await p)())(globalThis.go)`)],
    '/papaparse.js': [js, readFileSync(join(dir, 'node_modules/papaparse/papaparse.min.js'))], '/worker.sql-wasm.js': [js, readFileSync(join(dir, 'node_modules/sql.js/dist/worker.sql-wasm.js'))] };
  if (c.worker) files['/worker.js'] = [js, await bundle(c.worker)];
};
if (port) { await prepare(cases[names[0]], sizes[0] ?? cases[names[0]].sizes[0]); console.log(origin + '/index   then go()'); await new Promise(() => {}); }
const time = async b => {
  const { targetId } = await b.c.send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await b.c.send('Target.attachToTarget', { targetId, flatten: true });
  await b.c.send('Page.enable', {}, sessionId);
  const loaded = b.c.event(sessionId, 'Page.loadEventFired'); await b.c.send('Page.navigate', { url: origin + '/index' }, sessionId); await loaded;
  const r = await b.c.send('Runtime.evaluate', { expression: 'go()', awaitPromise: true, returnByValue: true }, sessionId);
  await b.c.send('Target.closeTarget', { targetId });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
for (const name of names) {
  const c = cases[name]; if (!c) throw new Error('No case ' + name);
  for (const n of sizes.length ? sizes : c.sizes) {
    await prepare(c, n); const row = {};
    for (const kind of goose ? ['goose'] : chromium ? ['chromium'] : ['goose', 'chromium']) {
      const b = await launch(kind), times = []; b.c = await Client.open(b);
      try {
        for (let i = 0; i <= runs; i++) {
          let timer; const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('HUNG')), limit * 1000); });
          let got; try { got = await Promise.race([time(b), late]); } finally { clearTimeout(timer); }
          if (String(got[0]) !== String(c.expect(n))) throw new Error(`expected ${c.expect(n)}, got ${String(got[0]).slice(0, 200)}`);
          if (i || runs === 1) times.push(got[1]);
        }
        row[kind] = median(times).toFixed(1) + ` [${Math.min(...times).toFixed(1)}..${Math.max(...times).toFixed(1)}]`;
      } catch (e) { row[kind] = e.message.slice(0, 300); }
      b.c.close(); await b.stop();
    }
    console.log(name.padEnd(19), String(n).padStart(9), ...Object.entries(row).map(([k, v]) => ` ${k} ${v}`.padEnd(38)));
  }
}
process.exit();
