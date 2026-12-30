// One page asks crypto.subtle for long work. How long does another page wait for an answer?
//   node tools/perf/findings/data/crypto-blocks.mjs [goose|chromium]
import { Client, launch } from '../../host/scenarios.mjs';
const b = await launch(process.argv[2] ?? 'goose'), c = await Client.open(b);
const page = async () => { const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' }), { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  return expression => c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId).then(r => r.result.value); };
const a = await page(), other = await page();
for (const [name, work] of [
  ['PBKDF2, 600,000 rounds', `crypto.subtle.importKey('raw',new Uint8Array(8),'PBKDF2',false,['deriveBits']).then(k=>crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(16),iterations:600000},k,256))`],
  ['AES-GCM, 4 MB', `crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt']).then(k=>crypto.subtle.encrypt({name:'AES-GCM',iv:new Uint8Array(12)},k,new Uint8Array(4<<20)))`],
  ['RSA key, 2048 bits', `crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',hash:'SHA-256',modulusLength:2048,publicExponent:new Uint8Array([1,0,1])},false,['sign'])`],
]) {
  const waits = [], total = [];
  for (let run = 0; run < 5; run++) {
    let busy = true, worst = 0; const start = performance.now(), job = a(`globalThis.p=1;${work}.then(()=>1)`).then(() => { busy = false; total.push(performance.now() - start); });
    while (busy) { const t = performance.now(); await other('1'); worst = Math.max(worst, performance.now() - t); await new Promise(ok => setTimeout(ok, 1)); }
    await job; waits.push(worst);
  }
  const mid = l => l.sort((x, y) => x - y)[2].toFixed(1);
  console.log(name.padEnd(24), 'work', mid(total), 'ms, the other page waits', mid(waits), 'ms');
}
c.close(); await b.stop(); process.exit();
