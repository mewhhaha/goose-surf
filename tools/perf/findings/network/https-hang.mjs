// An HTTPS fetch that never finishes, on purpose (see `https-hang` in findings.json).
//   node tools/perf/findings/network/https-hang.mjs [RUNS]     exit code 1 if any run hung
//   --natural  no slow certificate check: 200 fetches at once, as pages do. Hangs now and then, on a busy machine (start 8 at once)
// The server starts the handshake 150 ms late. Meanwhile the host gets large CDP messages, so that it
// is busy parsing, and not in poll, when GLib's TLS thread wants the main context to check the certificate.
// The check (1.5 s longer than usual) still holds the context when the host goes to sleep.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client, launch, startServer } from '../../host/scenarios.mjs';

const natural = process.argv.includes('--natural'), runs = Number(process.argv.slice(2).find(a => /^\d+$/.test(a)) ?? 5);
const server = await startServer({ tls: true, plant: natural ? {} : { handshake: 150 } });
const slow = join(server.cert.dir, 'slow.so');
execFileSync('cc', ['-O2', '-fPIC', '-shared', fileURLToPath(new URL('./slow-verify.c', import.meta.url)), '-o', slow, '-ldl']);
const env = { HOSTPROF_CA: server.cert.ca, LD_PRELOAD: server.cert.trust + (natural ? '' : ':' + slow), HANG_VERIFY_MS: '1500' };
const wait = ms => new Promise(ok => setTimeout(ok, ms));
const pad = Array(2_000_000).fill(0); // a message that takes the host a while to parse
let hung = 0;
for (let run = 1; run <= runs; run++) {
  const browser = await launch('goose', { env }), c = await Client.open(browser), log = [];
  browser.child.stderr.on('data', d => log.push(String(d).trim()));
  const { targetId } = await c.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
  await wait(50);
  const evaluate = expression => c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  const many = natural ? 200 : 1, start = performance.now();
  const answer = evaluate(`Promise.all(Array.from({length:${many}},(_,i)=>fetch('${server.origins.https}/tiny?'+i,{mode:'no-cors'}))).then(a=>a.length)`);
  if (!natural) { await wait(40); for (let i = 0; i < 4; i++) c.send('Browser.getVersion', { pad }); }
  const done = await Promise.race([answer.then(r => r.result.value === many || Promise.reject(new Error(JSON.stringify(r)))), wait(natural ? 5000 : 4000).then(() => false)]);
  if (!done) {
    hung++;
    // Any message that wakes the host makes it look at the context again.
    const kick = performance.now(); c.send('Browser.getVersion');
    const saved = await Promise.race([answer.then(() => true), wait(3000).then(() => false)]);
    console.log(`run ${run}: HUNG for ${((kick - start) / 1000).toFixed(1)} s. One Browser.getVersion ${saved ? `woke the host and it finished ${(performance.now() - kick).toFixed(0)} ms later` : 'did not help'}. ${[...new Set(log)].join('; ')}`);
  } else console.log(`run ${run}: finished in ${(performance.now() - start).toFixed(0)} ms. ${[...new Set(log)].join('; ')}`);
  c.close(); await browser.stop();
}
server.stop();
console.log(`${hung} of ${runs} hung`);
process.exit(hung ? 1 : 0);
