// Two things that broke in the rewritten host (see findings.json). Needs a build of the new version:
//   cd NEW_TREE; KS_HOST=$PWD/out/ks-serve node OLD_TREE/tools/perf/findings/network/newbase.mjs [crash|secure]
// crash: fetches of 4 MB in turn until the browser dies. secure: does anything reach a TLS port?
// Exit code 1 if the problem is there.
import { createServer } from 'node:http';
import net from 'node:net';
import { Client, launch } from '../../host/scenarios.mjs';

const what = process.argv[2] ?? 'crash', size = 4 << 20;
const wait = (ms, value) => new Promise(ok => setTimeout(ok, ms, value));
const web = createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end(q.url === '/' ? '<!doctype html>x' : Buffer.alloc(size, 120)); });
let reached = 0; // connections to the port that the secure URLs name; it hangs up on them
const secure = net.createServer(s => { reached++; s.on('error', () => {}); s.destroy(); });
for (const s of [web, secure]) await new Promise(ok => s.listen(0, '127.0.0.1', ok));
const browser = await launch('goose'), c = await Client.open(browser);
let said = '', dead = null, bad = false;
browser.child.stderr.on('data', d => said += d);
browser.child.on('exit', code => dead = code);
const { targetId } = await c.send('Target.createTarget', { url: `http://127.0.0.1:${web.address().port}/` });
const { sessionId } = await c.send('Target.attachToTarget', { targetId, flatten: true });
await wait(300);
const evaluate = expression => Promise.race([c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId).then(r => r.result.value), wait(3000, 'no answer')]);
if (what === 'crash') {
  let i = 0;
  while (i < 40 && await evaluate(`fetch('/big?${i}').then(r=>r.arrayBuffer()).then(b=>b.byteLength)`) === size) i++;
  bad = dead !== null;
  console.log(`${i} fetches of 4 MB finished. ks-serve ${bad ? `died with code ${dead}: ${said.trim()}` : 'is alive'}`);
} else {
  const at = `127.0.0.1:${secure.address().port}`;
  for (const [name, run] of [
    ['fetch https', () => evaluate(`fetch('https://${at}/',{mode:'no-cors'}).then(()=>'ok',e=>String(e))`)],
    ['wss', () => evaluate(`new Promise(ok=>{const s=new WebSocket('wss://${at}/');s.onopen=()=>ok('open');s.onerror=()=>ok('error')})`)],
    ['https page', () => c.send('Page.navigate', { url: `https://${at}/` }, sessionId).then(r => r.errorText)],
  ]) {
    const before = reached, answer = await run();
    if (reached === before) bad = true;
    console.log(`${name}: ${answer}, ${reached - before} connections`);
  }
}
if (dead === null) { c.close(); await browser.stop(); }
process.exit(bad ? 1 : 0);
