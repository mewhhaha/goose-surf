// What came to main last, beside Chromium: placed grids, video, the timeline, modules, Web Audio.
//   node tools/perf/findings/run3-new/cases.mjs [CASE...] [--runs 5] [--only goose|chromium] [--pick]
// Without names: all cases. --pick: the largest size only. KS_OUT names another build's out folder.
// Films are made with ffmpeg the first time, in out/run3-new. PACKAGES: node_modules with @fontsource-variable/noto-sans-sc.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), out = (process.env.KS_OUT || root + 'out').replace(/\/$/, '');
const { chromium } = createRequire(root + 'examples/package.json')('playwright-core');
const argv = process.argv.slice(2), take = (name, or) => { const i = argv.indexOf(name); return i < 0 ? or : argv.splice(i, 2)[1]; };
const has = name => { const i = argv.indexOf(name); return i >= 0 && !!argv.splice(i, 1); };
const runs = +take('--runs', 5), only = take('--only'), pick = has('--pick'), packages = process.env.PACKAGES;
const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
const films = join(root, 'out/run3-new');
// name: size, seconds, codec and its options
const film = (name, size, seconds, ...how) => {
  const f = join(films, name);
  if (!existsSync(f)) { mkdirSync(films, { recursive: true }); execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-t', seconds + '', ...how, f]); }
  return readFileSync(f);
};
const vp8 = (rate, gop) => ['-c:v', 'libvpx', '-b:v', rate, '-g', gop + ''], h264 = rate => ['-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', rate, '-g', '60', '-pix_fmt', 'yuv420p'];
const chinese = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(0x4e00 + i * 7919 % 20000); return s; };
// Each `run` is the body of an async function in the page and gives the time, or [time, a result to compare].
const timed = (body, result = '0') => `const t=performance.now();${body};return [performance.now()-t,String(${result})]`;
const ready = 'new Promise((y,n)=>{v.onloadeddata=y;v.onerror=()=>n(Error("video error "+v.error?.code+" "+v.error?.message))})';
const video = src => `const v=document.createElement('video');v.muted=true;document.body.append(v);const r=${ready};v.src='${src}';await r`;
const seek = 'const seek=at=>new Promise(y=>{v.onseeked=y;v.currentTime=at});';
const grid = (n, columns, style, item) => `<style>.g{display:grid;grid-template-columns:repeat(${columns},1fr);${style}}</style><div class=g id=g>${many(n, item)}</div>`;
const layout = `const g=document.getElementById('g');g.style.width='1000px';g.offsetHeight;`;
const rects = `[...g.children].filter((e,i)=>i%97==0).map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height].map(v=>Math.round(v)).join(' ')}).join('|')`;
const relayout = `${layout}${timed(`g.style.width='900px';g.offsetHeight`, rects)}`;
const one = `${layout}const c=g.children[g.children.length>>1];${timed(`for(let i=0;i<5;i++){c.firstChild.data='changed '+i;g.offsetHeight}`, rects)}`;
const cases = {
  // Grids
  'grid-placed': { sizes: [500, 1000, 2000], page: n => grid(n, 10, '', i => `<div style="grid-column:${i % 10 + 1};grid-row:${(i / 10 | 0) + 1}">cell ${i}</div>`), run: () => relayout },
  'grid-auto': { sizes: [500, 1000, 2000], page: n => grid(n, 10, '', i => `<div>cell ${i}</div>`), run: () => relayout },
  'grid-dense': { sizes: [500, 1000, 2000], page: n => grid(n, 10, 'grid-auto-flow:dense', i => `<div style="grid-column:span ${i % 4 + 1}">cell ${i}</div>`), run: () => relayout },
  'grid-spans': { sizes: [500, 1000, 2000], page: n => grid(n, 10, '', i => `<div style="grid-column:span ${i % 4 + 1};grid-row:span ${i % 3 + 1}">cell ${i}</div>`), run: () => relayout },
  'grid-calendar': { sizes: [250, 500, 1000], page: n => grid(n, 8, 'grid-template-rows:repeat(96,14px)', i => `<div style="grid-column:${i % 7 + 2};grid-row:${i * 5 % 90 + 1}/span 6">event ${i}</div>`), run: () => relayout },
  'grid-minutes': { sizes: [100, 200, 400], page: n => grid(n, 8, 'grid-template-rows:repeat(1440,auto)', i => `<div style="grid-column:${i % 7 + 2};grid-row:${i * 37 % 1200 + 1}/span ${i * 13 % 220 + 15}">event ${i}</div>`), run: () => relayout },
  'grid-areas': { sizes: [50, 100, 200], page: n => `<style>#g{display:grid;grid-template-areas:${many(n, i => `"a${i} b${i} c${i}" `)}}</style><div id=g>${many(n, i => `<div style="grid-area:a${i}">a</div><div style="grid-area:b${i}">b</div><div style="grid-area:c${i}">c</div>`)}</div>`, run: () => relayout },
  'grid-lines': { sizes: [100, 200, 400], page: n => `<style>#g{display:grid;grid-template-rows:${many(n, i => `[r${i}] auto `)}}</style><div id=g>${many(n, i => `<div style="grid-row:r${i}">a ${i}</div>`)}</div>`, run: () => relayout },
  'grid-far-row': { sizes: [1000, 5000, 10000], page: n => `<style>#g{display:grid}</style><div id=g><div style="grid-row:1">a</div><div style="grid-row:${n}">b</div></div>`, run: () => relayout },
  'grid-positioned': { sizes: [500, 1000, 2000], page: n => grid(n, 10, 'position:relative', i => `<div style="position:relative;grid-column:${i % 10 + 1};grid-row:${(i / 10 | 0) + 1}"><b>x</b><i style="position:absolute;inset:0"></i></div>`), run: () => relayout },
  'grid-subgrid': { sizes: [100, 200, 400], page: n => grid(n, 4, '', i => `<div style="display:grid;grid-template-rows:subgrid;grid-row:span 3"><b>t ${i}</b><p>text text ${i}</p><i>end</i></div>`), run: () => relayout },
  'grid-nested': { sizes: [2, 4, 8], page: n => `<style>.g{display:grid;grid-template-columns:auto 1fr}</style>` + many(n, i => `<div class=g ${i ? '' : 'id=g'}><div>side ${i}</div><div>`) + 'deep' + '</div></div>'.repeat(n), run: () => relayout },
  'grid-change': { sizes: [500, 1000, 2000], page: n => grid(n, 10, '', i => `<div style="grid-column:${i % 10 + 1};grid-row:${(i / 10 | 0) + 1}">cell ${i}</div>`), run: () => one },
  // Films
  'webm-open': { sizes: [60, 300, 1000], files: n => ({ '/v': ['video/webm', film(`long-${n}.webm`, '160x90', n, ...vp8('100k', 60))] }), run: () => timed(video('/v'), 'v.duration.toFixed(1)') },
  'mp4-open': { sizes: [60, 300, 1000], files: n => ({ '/v': ['video/mp4', film(`long-${n}.mp4`, '160x90', n, ...h264('100k'))] }), run: () => timed(video('/v'), 'v.duration.toFixed(1)') },
  'webm-seek-end': { sizes: [30, 60, 150], files: n => ({ '/v': ['video/webm', film(`gop-${n}.webm`, '640x360', 6, ...vp8('1M', n))] }), run: () => video('/v') + ';' + seek + timed('await seek(4.9)') },
  'mp4-seek-end': { sizes: [5], files: n => ({ '/v': ['video/mp4', film(`h264-${n}.mp4`, '640x360', 6, ...h264('1M'))] }), run: () => video('/v') + ';' + seek + timed('await seek(4.9)') },
  // A film strip: 20 small pictures from places all over the film
  'webm-strip': { sizes: [20], files: () => ({ '/v': ['video/webm', film('gop-60.webm', '640x360', 6, ...vp8('1M', 60))] }), run: n => video('/v') + `;${seek}const c=document.createElement('canvas');c.width=160;c.height=90;const x=c.getContext('2d');${timed(`for(let i=0;i<${n};i++){await seek(i*.27);x.drawImage(v,0,0,160,90)}`)}` },
  // Plays two seconds. The time is that of a timer of 10 ms at its latest; the result says how many pictures came.
  'webm-play': { sizes: [360, 720], files: n => ({ '/v': ['video/webm', film(`play-${n}.webm`, `${n * 16 / 9}x${n}`, 6, ...vp8('2M', 60))] }), run: () => video('/v') + `;let late=0,last=performance.now(),seen=0;const w=()=>{seen++;v.requestVideoFrameCallback(w)};v.requestVideoFrameCallback(w);const i=setInterval(()=>{const q=performance.now();late=Math.max(late,q-last);last=q},10);const a=performance.now();await v.play();await new Promise(y=>setTimeout(y,2000));clearInterval(i);return [late,seen+' pictures, at '+v.currentTime.toFixed(1)]` },
  // Timeline
  'timeline-measure': { sizes: [2000, 4000, 8000], run: n => timed(`for(let i=0;i<${n};i++){performance.mark('s'+i);performance.mark('e'+i);performance.measure('m'+i,'s'+i,'e'+i)}`, 'performance.getEntriesByType("measure").length') },
  'timeline-first-mark': { sizes: [2000, 4000, 8000], run: n => timed(`performance.mark('start');for(let i=0;i<${n};i++){performance.mark('x'+i);performance.measure('m','start')}`) },
  'timeline-clear': { sizes: [1000, 2000, 4000], run: n => `for(let i=0;i<${n};i++)performance.mark('old'+i);${timed(`for(let i=0;i<${n};i++){performance.mark('a');performance.clearMarks('a')}`)}` },
  'timeline-by-name': { sizes: [250, 500, 1000], run: n => `for(let i=0;i<${n};i++)performance.mark('m'+i);${timed(`let q=0;for(let i=0;i<${n};i++)q+=performance.getEntriesByName('m'+i).length`, 'q')}` },
  'timeline-observer': { sizes: [2000, 4000, 8000], run: n => timed(`let q=0;await new Promise(y=>{new PerformanceObserver(l=>{q+=l.getEntries().length;if(q>=${n})y()}).observe({entryTypes:['mark']});for(let i=0;i<${n};i++)performance.mark('m'+i)})`, 'q') },
  // Modules
  'module-hub': { sizes: [500, 1000, 2000], files: n => ({ '/hub.js': ['text/javascript', many(n, i => `export const x${i}=${i};`)], '/app.js': ['text/javascript', `import {${many(n, i => `x${i},`)}} from '/hub.js';window.q=x${n - 1}`] }), run: () => timed(`await import('/app.js')`, 'q') },
  'module-barrel': { sizes: [500, 1000, 2000], files: n => ({ '/i.js': ['text/javascript', many(n, i => `export {x${i}} from '/all.js';`)], '/all.js': ['text/javascript', many(n, i => `export const x${i}=${i};`)] }), run: () => timed(`const m=await import('/i.js')`, 'm.x1') },
  'module-stars': { sizes: [20, 40, 80], files: n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/b${i}.js`, ['text/javascript', (i < n - 1 ? `export * from '/b${i + 1}.js';` : '') + many(10, j => `export const x${i}_${j}=1;`)]])), run: () => timed(`const m=await import('/b0.js')`, 'Object.keys(m).length') },
  'module-namespace': { sizes: [500, 1000, 2000], files: n => ({ '/a.js': ['text/javascript', many(n, i => `export const x${i}=${i};`)] }), run: () => `const m=await import('/a.js');${timed('let q=0;for(let r=0;r<20;r++){for(const k of Object.keys(m))q+=m[k];q+=Object.entries(m).length+Object.keys({...m}).length}', 'q')}` },
  'module-frames': { sizes: [1, 2, 4], files: n => ({ '/f.html': ['text/html', '<!doctype html><script type=module src=/a.js></script>'], '/a.js': ['text/javascript', `window.F=1;/*${'some text '.repeat(n * 104858)}*/`] }), run: () => timed(`for(let i=0;i<5;i++){const f=document.createElement('iframe');f.src='/f.html?'+i;await new Promise(y=>{f.onload=y;document.body.append(f)});f.remove()}`) },
  // Requests: small answers from the server of this script
  'fetch-many': { sizes: [500, 1000, 2000], files: () => ({ '/j': ['application/json', '{"a":[1,2,3],"b":"text"}'] }), run: n => timed(`const l=await Promise.all(Array.from({length:${n}},(_,i)=>fetch('/j?'+i).then(r=>r.json())))`, 'l.length') },
  'fetch-in-turn': { sizes: [100, 200, 400], files: () => ({ '/j': ['application/json', '{"a":[1,2,3],"b":"text"}'] }), run: n => timed(`for(let i=0;i<${n};i++)await(await fetch('/j?'+i)).json()`) },
  'fetch-large': { sizes: [1, 4, 16], files: n => ({ '/t': ['text/plain', 'some text '.repeat(n * 104858)] }), run: () => timed(`const l=(await(await fetch('/t')).text()).length`, 'l') },
  // Sound: two seconds
  'audio-oscillators': { sizes: [1, 8], run: n => audio(`for(let i=0;i<${n};i++){const o=a.createOscillator(),g=a.createGain();o.frequency.value=200+i*50;g.gain.value=.1;o.connect(g).connect(a.destination);o.start()}`) },
  'audio-buffer': { sizes: [1, 8], run: n => audio(`const b=a.createBuffer(1,88200,44100),d=b.getChannelData(0);for(let i=0;i<88200;i++)d[i]=(i*7919%2000)/2000-.5;for(let i=0;i<${n};i++){const o=a.createBufferSource();o.buffer=b;o.connect(a.destination);o.start()}`) },
  'audio-filter': { sizes: [1, 8], run: n => audio(`for(let i=0;i<${n};i++){const o=a.createOscillator(),f=a.createBiquadFilter();o.type='square';f.frequency.value=800;o.connect(f).connect(a.destination);o.start()}`) },
  // What fingerprint scripts do: 5,000 samples of one oscillator through a compressor
  'audio-fingerprint': { sizes: [1], run: () => `const a=new OfflineAudioContext(1,5000,44100),o=a.createOscillator(),c=a.createDynamicsCompressor();o.type='triangle';o.frequency.value=10000;c.threshold.value=-50;c.knee.value=40;c.ratio.value=12;c.attack.value=0;c.release.value=.25;o.connect(c).connect(a.destination);o.start(0);${timed('const b=await a.startRendering()', 'b.getChannelData(0).slice(4500).reduce((s,v)=>s+Math.abs(v),0).toFixed(1)')}` },
  'audio-convolver': { sizes: [1, 2], run: n => audio(`const b=a.createBuffer(2,44100*${n},44100);for(const c of [0,1]){const d=b.getChannelData(c);for(let i=0;i<d.length;i++)d[i]=((i*7919+c)%2000/1000-1)*Math.exp(-i/9000)}const o=a.createOscillator(),k=a.createConvolver();k.buffer=b;o.connect(k).connect(a.destination);o.start()`) },
  // The usual style sheet of a Chinese font: about 100 files, each for some characters
  'font-subsets': { sizes: [5, 100, 1500], packages: true, page: n => `<link rel=stylesheet href="/packages/@fontsource-variable/noto-sans-sc/index.css"><p style="font:16px 'Noto Sans SC Variable'">${chinese(n)}`, load: 'document.body.offsetHeight;await document.fonts.ready;return [0,document.fonts.size+" faces, "+[...document.fonts].filter(f=>f.status==="loaded").length+" loaded"]' },
};
function audio(body) { return `const a=new OfflineAudioContext(2,88200,44100);${body};${timed('const z=await a.startRendering()', 'z.getChannelData(0).reduce((s,v)=>s+Math.abs(v),0).toPrecision(3)')}`; }
let files = {}, page_ = '';
const server = createServer((q, r) => {
  const p = q.url.split('?')[0], send = (type, body) => {
    const b = Buffer.from(body), range = /^bytes=(\d+)-(\d*)$/.exec(q.headers.range || '');
    if (range) { const from = +range[1], to = range[2] ? +range[2] : b.length - 1; r.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${from}-${to}/${b.length}` }); return r.end(b.subarray(from, to + 1)); }
    r.writeHead(200, { 'content-type': type, 'accept-ranges': 'bytes' }).end(b);
  };
  if (p === '/') return send('text/html', '<!doctype html><meta charset=utf-8><body>' + page_);
  if (p.startsWith('/packages/') && packages) { const f = join(packages, p.slice(10)); if (!p.includes('..') && existsSync(f)) return send(f.endsWith('.css') ? 'text/css' : 'font/woff2', readFileSync(f)); }
  if (files[p]) return send(...files[p]);
  r.writeHead(404).end();
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}/`, median = l => l.toSorted((a, b) => a - b)[l.length >> 1];
async function goose() {
  const child = spawn(join(out, 'ks-serve'), ['--port', '0', '--assets', join(out, 'assets'), '--engine', join(out, 'ks-engine')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  const url = await new Promise((done, failed) => { let text = ''; for (const s of [child.stdout, child.stderr]) s.on('data', d => { text += d; const m = /ws:\/\/\S+/.exec(text); if (m) done(m[0]); }); child.once('exit', c => failed(Error(`ks-serve ended with ${c}: ${text}`))); });
  return { browser: await chromium.connectOverCDP(url), stop: () => child.kill() };
}
const chrome = async () => { const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', args: ['--no-sandbox'] }); return { browser, stop: () => browser.close() }; };
const names = argv.length ? argv : Object.keys(cases).filter(n => packages || !cases[n].packages);
const sides = [only !== 'chromium' && ['goose', await goose()], only !== 'goose' && ['chromium', await chrome()]].filter(Boolean);
for (const name of names) {
  const c = cases[name], got = {}; if (!c) throw Error(`No case ${name}`);
  for (const n of pick ? c.sizes.slice(-1) : c.sizes) {
    files = c.files?.(n) ?? {}; page_ = c.page?.(n) ?? '';
    for (const [who, side] of sides) {
      const times = []; let result = '';
      for (let i = 0; i < runs; i++) {
        const context = await side.browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await context.newPage(); page.setDefaultTimeout(20000);
        try {
          const t = performance.now(); await page.goto(base);
          const r = await Promise.race([page.evaluate(`(async()=>{${c.load ?? c.run(n)}})()`), new Promise((_, n) => setTimeout(n, 20000, Error('20 s passed')))]);
          times.push(c.load ? performance.now() - t : r[0]); result = r[1];
        } catch (e) { result = 'ERROR ' + e.message.split('\n')[0].slice(0, 110); i = runs; }
        await Promise.race([context.close().catch(() => 0), new Promise(y => setTimeout(y, 3000))]);
      }
      (got[who] ??= []).push([times.length ? median(times).toFixed(1) : '-', result]);
    }
  }
  const [a, b] = sides.map(([who]) => got[who]);
  console.log(`${name.padEnd(20)} ${(pick ? c.sizes.slice(-1) : c.sizes).join('/').padEnd(15)} ${sides.map(([who], i) => `${who} ${[a, b][i].map(x => x[0]).join('/')}`.padEnd(30)).join(' ')}`);
  for (const [i, x] of a.entries()) if (b ? x[1] !== b[i][1] : /ERROR/.test(x[1])) console.log(`    differs at ${c.sizes.at(pick ? -1 : i)}: ${x[1].slice(0, 230)}${b ? `  |||  ${b[i][1].slice(0, 230)}` : ''}`);
}
for (const [, s] of sides) await s.stop();
process.exit();
