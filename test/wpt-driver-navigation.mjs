// Hold the middle wheel action while the runner tries to reuse the page.
// No browser scheduling or wall-clock delay is needed to force the race.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { checkReferences } from './wpt-reference-checks.mjs';
import { ROOT, verifySuiteManifest } from './manifest.mjs';

function wheel(x, y, deltas) {
  const actions = deltas.map(deltaY => ({type:'scroll', x, y, deltaX:0, deltaY}));
  return {id:1, action:'actions', args:{sources:[{type:'wheel', actions}]}};
}

export async function checkNavigation({createTestdriverBridge, attachTestdriverBinding, TESTDRIVER_BINDING}) {
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  const events = [], settled = [];
  let document = 'original', queue = [wheel(410,68,[5,10,5])];
  const session = new EventEmitter();
  session.send = async (method, data) => {
    if (method !== 'Input.dispatchMouseEvent') return;
    if (data.deltaY === 10) {
      held.resolve();
      await release.promise;
    }
    events.push([document, data.x, data.y, data.deltaY]);
  };
  const page = {
    async evaluate(source) {
      if (source.includes('queue.splice')) return queue.length ? JSON.stringify(queue.splice(0)) : null;
      if (source.includes('p.resolve(')) settled.push(document);
    }
  };
  const bridge = createTestdriverBridge({page, session});
  assert(await attachTestdriverBinding(session, bridge));
  session.emit('Runtime.bindingCalled', {name:TESTDRIVER_BINDING});
  await held.promise;
  // The independent scrape poll sees a result while the binding still
  // owns a batch. Its wake must neither replay nor lose that batch.
  const poll = bridge.drain();
  const navigate = (async () => {
    await bridge.reset();
    document = 'replacement';
    queue = [wheel(12,12,[30,30])]; // request IDs restart on navigation
  })();
  await setImmediate();
  const beforeRelease = document;
  release.resolve();
  await Promise.all([poll, navigate]);
  await bridge.drain();
  assert.equal(beforeRelease,'original','navigation overtook an active input batch');
  assert.deepEqual(events, [
    ['original',410,68,5], ['original',410,68,10], ['original',410,68,5],
    ['replacement',12,12,30], ['replacement',12,12,30],
  ]);
  assert.deepEqual(settled,['original','replacement']);
  console.log('WPT navigation kept all three queued wheel actions and both new actions on their own documents');
}

// Commands from a frame and for a popup go to the page and the place that has the window.
export async function checkWindows({createTestdriverBridge}) {
  const sent = [], answers = [], frames = new Map();
  // Chromium has a process, and so a client, for some frames. All others share that of their page.
  const clientOf = name => Object.assign(new EventEmitter(), {send: async (method, data) => {
    if (method === 'Runtime.evaluate') {
      assert(!('userGesture' in data), 'looking into a frame must not activate it');
      const frame = [...frames.values()].find(f => data.contextId ? f.context === data.contextId : f.client.name === name);
      return {result:{value:frame.answer(data.expression)}};
    }
    if (method === 'DOM.getFrameOwner') return {backendNodeId:data.frameId};
    if (method === 'DOM.resolveNode') return {object:{objectId:data.backendNodeId}};
    if (method === 'Runtime.callFunctionOn') return {result:{value:frames.get(data.objectId).at}};
    if (method === 'Runtime.releaseObject' || method === 'Runtime.enable') return {};
    sent.push([name, method, data]);
    if (method === 'Network.getCookies') return {cookies:[{name:'a', value:'1', domain:'own.test', path:'/', expires:-1, sameSite:'Lax'}]};
    if (method === 'WebAuthn.enable') throw new Error("'WebAuthn.enable' wasn't found");
  }, name});
  const frameOf = (url, mark, queue, client, context, parent, at) => {
    const frame = {url:() => url, parentFrame:() => parent, _id:url, client, context, at,
      answer(source) {
        if (source.includes('__ks_td_window ===')) return source.endsWith(JSON.stringify(mark));
        if (source.startsWith('!!')) return queue.length > 0;
        if (source.includes('queue.splice')) return queue.length ? JSON.stringify(queue.splice(0)) : null;
        answers.push([url, /p\.(resolve|reject)\((.*)\);/.exec(source).slice(1, 3).join(' ')]);
      },
      evaluate: async source => frame.answer(source)};
    frames.set(url, frame);
    return frame;
  };
  const tell = (session, ...list) => list.forEach(({_id, context}) =>
    session.emit('Runtime.executionContextCreated', {context:{id:context, auxData:{frameId:_id, isDefault:true}}}));
  const pageOf = (session, ...list) => ({frames:() => list, mainFrame:() => list[0], url:() => list[0].url(), isClosed:() => false,
    evaluateOnNewDocument: async () => {}, createCDPSession: async () => session});
  const command = (id, name, ...values) => ({id, action:'command', args:{name, values}, window:null});
  const session = clientOf('page'), own = clientOf('puppeteer'), apart = clientOf('apart');
  const main = frameOf('https://own.test/', null, [
    {...command(1, 'get_named_cookie', 'a'), window:'there'}, command(2, 'get_named_cookie', 'b'), command(3, 'add_virtual_authenticator', {}),
    {id:4, action:'click', args:{x:1, y:2}, window:'nowhere'}], own, 1);
  const child = frameOf('https://other.test/in', 'in', [
    command(1, 'set_permission', {descriptor:{name:'midi'}, state:'granted'}), {id:2, action:'click', args:{x:5, y:6}, window:null}], own, 2, main, [30, 40]);
  const inner = frameOf('https://far.test/inner', 'inner', [
    {id:1, action:'actions', args:{sources:[{type:'wheel', actions:[{type:'scroll', x:1, y:1, deltaX:0, deltaY:9}]}]}, window:null}], apart, 3, child, [100, 200]);
  const other = clientOf('popup'), there = frameOf('https://own.test/popup', 'there', [], clientOf('puppeteer popup'), 4);
  const bridge = createTestdriverBridge({page:pageOf(null, main, child, inner), session});
  tell(session, main, child);
  bridge.adopt(pageOf(other, there));
  await setImmediate();
  tell(other, there);
  await bridge.drain();
  assert.deepEqual(answers, [
    ['https://own.test/', 'resolve {"name":"a","value":"1","path":"/","domain":"own.test","sameSite":"Lax"}'],
    ['https://own.test/', 'reject new Error("testdriver get_named_cookie failed: no such cookie: b")'],
    ['https://own.test/', `reject new Error("testdriver add_virtual_authenticator failed: 'WebAuthn.enable' wasn't found")`],
    ['https://own.test/', 'reject new Error("testdriver click failed: the window of the command is gone")'],
    ['https://other.test/in', 'resolve null'], ['https://other.test/in', 'resolve undefined'], ['https://far.test/inner', 'resolve undefined'],
  ]);
  const input = sent.filter(([, method]) => method === 'Input.dispatchMouseEvent').map(([name, , {type, x, y}]) => [name, type, x, y]);
  assert.deepEqual(input, [['page', 'mouseMoved', 35, 46], ['page', 'mousePressed', 35, 46], ['page', 'mouseReleased', 35, 46], ['page', 'mouseWheel', 131, 241]]);
  assert.deepEqual(sent.filter(([, method]) => !method.startsWith('Input.')), [
    ['popup', 'Network.getCookies', {urls:['https://own.test/popup']}], ['page', 'Network.getCookies', {urls:['https://own.test/']}],
    ['page', 'WebAuthn.enable', undefined],
    ['page', 'Browser.setPermission', {permission:{name:'midi'}, setting:'granted', origin:'https://own.test', embeddedOrigin:'https://other.test'}],
  ]);
  sent.length = 0;
  await bridge.reset();
  await bridge.reset();
  assert.deepEqual(sent.map(([name, method]) => [name, method]), [['page', 'Browser.resetPermissions']]);
  console.log('WPT commands reached the frame and the popup that they were for');
}

if (import.meta.main) {
  const upstream = process.env.KITESURF_SRC;
  assert(upstream && process.env.WPT_SRC, 'set KITESURF_SRC and WPT_SRC to the pinned checkouts');
  verifySuiteManifest('wpt', {upstream, checkout:process.env.WPT_SRC, strict:true});
  const dir = mkdtempSync(join(tmpdir(),'wpt-driver-check-'));
  try {
    const file = join(dir,'wpt-testdriver.mjs');
    copyFileSync(join(upstream,'scripts','wpt-testdriver.mjs'),file);
    execFileSync('git',['apply','--no-index',join(ROOT,'test/wpt-testdriver.patch')],{cwd:dir});
    const bridge = await import(pathToFileURL(file));
    await checkNavigation(bridge);
    await checkWindows(bridge);
    await checkReferences(dir, upstream);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}
