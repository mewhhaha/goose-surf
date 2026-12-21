// Ordinary local pages only. Hold one child response until the caller
// observes that the request arrived, then let the page finish normally.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

const native = process.argv.includes('--native');
const host = spawn(native ? 'out/ks-serve' : process.execPath,
  [...(native ? [] : ['host/ks-serve.mjs']),'--port','0'],{stdio:['ignore','pipe','inherit']});
const exit = once(host,'exit');
const signal = AbortSignal.timeout(15000);
const requests = [], messages = [];
const normal = '<!doctype html><title>Local child</title><p>ready</p>';
const parent = dynamic => `<!doctype html><body>
<script>
  window.states = [];
  function loaded(child) {
    states.push(child.contentDocument.readyState,child.contentDocument.title);
    console.log('parent observed ' + states.join(' '));
  }
</script>
${dynamic ? `<script>
  const frame = document.createElement('iframe');
  frame.onload = () => loaded(frame);
  frame.src = '/delayed-child';
  document.body.appendChild(frame);
</script>` : '<iframe src="/child" onload="loaded(this)"></iframe>'}`;
let held;
const server=createServer((req,res) => {
  requests.push(req.url);
  res.setHeader('Content-Type','text/html; charset=utf-8');
  if (req.url==='/static' || req.url==='/dynamic') res.end(parent(req.url==='/dynamic'));
  else if (req.url==='/child') res.end(normal);
  else if (req.url==='/delayed-child') held=res;
  else res.end('');
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const base='http://127.0.0.1:'+server.address().port;
let ws;
try {
  const line=await Promise.race([once(host.stdout,'data',{signal}),exit.then(()=>{throw Error('host stopped')})]);
  ws=new WebSocket(/ws:\/\/\S+/.exec(String(line[0]))[0]);
  signal.addEventListener('abort',()=>ws.close());
  await once(ws,'open',{signal});
  let id=0;
  const pending=new Map();
  ws.onmessage=({data})=>{
    const event=JSON.parse(data);
    if (event.method==='Runtime.consoleAPICalled') messages.push(event.params.args[0].value);
    if (!event.id) return;
    const task=pending.get(event.id);
    pending.delete(event.id);
    if (event.error) task.reject(Error(event.error.message));
    else task.resolve(event.result);
  };
  ws.onclose=()=>{ for(const task of pending.values()) task.reject(Error('connection closed')); };
  const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    pending.set(++id,{resolve,reject});
    ws.send(JSON.stringify({id,method,params,sessionId}));
  });
  async function until(fn) {
    while (!fn()) await delay(10,undefined,{signal});
  }
  for (const mode of ['static','dynamic']) {
    messages.length=requests.length=0;
    const {targetId}=await send('Target.createTarget',{url:'about:blank'});
    const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
    const call=(method,params)=>send(method,params,sessionId);
    await call('Runtime.enable');
    await call('Page.enable');
    const navigation=call('Page.navigate',{url:base+'/'+mode});
    if (mode==='dynamic') {
      await until(()=>held);
      assert.deepEqual(messages,[]);
      console.log('before child response',JSON.stringify({mode,requests,messages}));
      held.end(normal);
    }
    await navigation;
    await until(()=>messages.length);
    const {result}=await call('Runtime.evaluate',{expression:'[document.readyState,states]',returnByValue:true});
    console.log('after child response',JSON.stringify({mode,requests,messages,value:result.value}));
    assert.deepEqual(result.value,['complete',['complete','Local child']]);
    assert.deepEqual(messages,['parent observed complete Local child']);
    assert.deepEqual(requests,['/'+mode,mode==='dynamic'?'/delayed-child':'/child']);
    await send('Target.closeTarget',{targetId});
  }
} finally {
  ws?.close();
  host.kill();
  server.close();
  server.closeAllConnections();
  await exit;
}
