// node --test runs offline contracts. Direct invocation includes the live CLI.
// KS_HOST= selects the Node adapter, matching the browser regression suite.
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp, readFile, readlink, rm} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {options, parse, session, shutdown} from './surf.mjs';

const cli = fileURLToPath(new URL('./surf.mjs', import.meta.url));
const origin = 'http://127.0.0.1:8123';
const config = options(['--viewport', '640x360', '--timeout', '1200', origin]);

test('parse only supported local actions and preserve spaces in text', () => {
  assert.equal(config.interactive, false);
  assert.equal(options(['--interactive', origin]).interactive, true);
  assert.deepEqual(config.viewport, {width:640, height:360});
  assert.equal(config.timeout, 1200);
  assert.deepEqual(parse('fill @12 Hello world'), ['fill','@12','Hello world']);
  for (const command of ['open', 'open two words', 'click', 'press @1', 'snapshot extra',
                          'screenshot shot.jpg', 'fill #x', 'typo', 'open //elsewhere', 'goto file:///tmp/x',
                          'wait expr window.fetch("/")', 'wait url //other', 'wait selector body', 'wait text',
                          'context close p1', 'focus c1', 'media print screen', 'media color', 'viewport 2000x1',
                          'check #x true', 'select @0 red', 'pdf ../a.pdf', 'pdf /tmp/a.pdf', 'pdf a.png']) {
    assert.throws(() => parse(command), {code:'usage'});
  }
});

test('invalid input produces a versioned error before host startup', () => {
  for (const args of [[], [origin + '/path'], ['--viewport','0x20',origin], ['--timeout','0',origin],
      ['http://example.org:8000'], ['--connect','ws://localhost:123/devtools/browser',origin],
      ['--connect','ws://127.0.0.1:123/devtools/browser?query',origin],
      ['--connect','ws://127.0.0.1:123/devtools/browser','--node',origin]]) {
    const run = spawnSync(process.execPath, [cli, '--json', ...args], {encoding:'utf8'});
    assert.equal(run.status, 2);
    const row = JSON.parse(run.stdout);
    assert.equal(row.version, 1);
    assert.equal(row.ok, false);
    assert.equal(row.error.code, 'usage');
  }
  const conflict = spawnSync(process.execPath, [cli, '--json', origin], {
    encoding:'utf8', env:{...process.env, KS_FIXTURE_ORIGINS:'http://127.0.0.1:8124'},
  });
  assert.equal(conflict.status, 2);
  assert.equal(JSON.parse(conflict.stdout).error.code, 'usage');
});

function fake(settings = config) {
  const calls = [];
  const control = id => ({
    node: {id, localName:'input', type:'text', isConnected:true},
    evaluate(fn, arg) { return fn(this.node, Array.isArray(arg) ? arg.map(h => h.node) : arg); },
    async dispose() {}, async fill(value) { calls.push([id, value]); },
    async click() { calls.push(['click', id]); },
  });
  const page = {
    controls: [control('name')], url: () => origin + '/',
    async goto(url) { calls.push(url); }, async reload() {}, async close() {},
    on(name, fn) { if (name === 'framenavigated') this.navigated = fn; },
    mainFrame() { return this; }, isClosed() { return false; },
    locator(selector) {
      return {
        ariaSnapshot: async () => '- textbox "Name"',
        elementHandles: async () => page.controls.filter(h => !selector.startsWith('#') || selector === '#' + h.node.id),
      };
    },
  };
  return {page, control, calls, execute:session({newPage:async () => page}, settings)};
}

test('stable page IDs, stable handles and stale reference errors after replacement or reload', async () => {
  const {execute, page, control, calls} = fake();
  assert.equal((await execute('open /')).page, 'p1');
  const first = (await execute('snapshot')).elements[0].ref;
  assert.equal((await execute('snapshot')).elements[0].ref, first);
  await execute('fill ' + first + ' Ada Lovelace');
  assert.deepEqual(calls, [origin + '/', ['name','Ada Lovelace']]);
  page.controls[0].node.isConnected = false;
  page.controls[0] = control('name');
  await assert.rejects(execute('fill ' + first + ' Ada'), {code:'stale'});
  const second = (await execute('snapshot')).elements[0].ref;
  assert.notEqual(second, first);
  await execute('reload');
  await assert.rejects(execute('fill ' + second + ' Ada'), {code:'stale'});
  await execute('close');
  await assert.rejects(execute('snapshot'), {code:'no_page'});
  assert.equal((await execute('open /')).page, 'p2');
});

async function interactivePage() {
  const client = fake(options(['--interactive', origin]));
  await client.execute('open /');
  const {ref} = (await client.execute('snapshot')).elements[0];
  return {...client, ref, original:client.page.controls[0]};
}

test('interactive detached ref dispatches nothing until a new snapshot and explicit action', async () => {
  const {execute, page, control, calls, original, ref} = await interactivePage();
  original.node.isConnected = false;
  page.controls[0] = control('name');
  const stale = await execute('click ' + ref);
  assert.equal(stale.error.code, 'stale');
  assert.equal(stale.recoverable, true);
  assert.equal(stale.dispatched, false);
  assert.equal(stale.target, ref);
  const fresh = await execute('snapshot');
  assert.equal(fresh.page, stale.page);
  const next = fresh.elements[0].ref;
  assert.notEqual(next, ref);
  assert.deepEqual(calls, [origin + '/']);
  await execute('click ' + next);
  assert.deepEqual(calls, [origin + '/', ['click','name']]);
});

test('interactive mode rejects a queued action without a fresh snapshot', async () => {
  const {execute, calls, original, ref} = await interactivePage();
  original.node.isConnected = false;
  assert.equal((await execute('click ' + ref)).recoverable, true);
  await assert.rejects(execute('click #name'), {code:'stale'});
  assert.deepEqual(calls, [origin + '/']);
});

test('interactive recovery requires a retained ref and explicit same-page detachment', async () => {
  const {execute, page, original, ref, calls} = await interactivePage();
  original.node.isConnected = false;
  await assert.rejects(execute('click @999'), {code:'stale'});
  await assert.rejects(execute('click #name'), {code:'stale'});
  original.node.isConnected = undefined;
  await assert.rejects(execute('click ' + ref), {code:'stale'});
  original.evaluate = () => {
    page.url = () => 'http://127.0.0.1:8124/';
    return {connected:false};
  };
  await assert.rejects(execute('click ' + ref), {code:'origin'});
  assert.deepEqual(calls, [origin + '/']);
  for (const state of ['closed','navigated']) {
    const {execute, page, original, ref} = await interactivePage();
    original.evaluate = () => {
      if (state === 'closed') page.isClosed = () => true;
      else page.navigated(page.mainFrame());
      return {connected:false};
    };
    await assert.rejects(execute('click ' + ref), {code:'stale'});
  }
});

test('interactive mode never recovers from a thrown check, timeout or action error', async () => {
  for (const [method, command] of [
    ['evaluate','click'], ['fill','fill'], ['press','press'], ['scrollIntoViewIfNeeded','scroll'], ['click','click'],
  ]) {
    const {execute, original, ref} = await interactivePage();
    const failure = Object.assign(new Error('failed'), {code:'stale'});
    if (method === 'fill') failure.name = 'TimeoutError';
    let attempts = 0;
    original[method] = async () => { attempts++; throw failure; };
    const text = method === 'fill' || method === 'press' ? ' Enter' : '';
    await assert.rejects(execute(command + ' ' + ref + text), e => e === failure);
    assert.equal(attempts, 1);
  }
});

test('ambiguous or missing controls do not select a fallback', async () => {
  const {execute, page, control} = fake();
  await execute('open /');
  page.controls.push(control('name'));
  await assert.rejects(execute('fill #name Ada'), {code:'ambiguous'});
  await assert.rejects(execute('click #go'), {code:'missing'});
});

test('origin checks precede every page operation and follow click navigation', async () => {
  const {execute, page, calls} = fake();
  await execute('open /');
  const {ref} = (await execute('snapshot')).elements[0];
  page.controls[0].click = async () => {
    page.url = () => 'http://127.0.0.1:8124/';
    page.navigated(page.mainFrame());
  };
  await assert.rejects(execute('click ' + ref), {code:'origin'});
  for (const cmd of ['pages', 'status', 'use p1', 'focus p1', 'wait #name', 'snapshot', 'fill #name Ada', 'click ' + ref,
                      'pdf file.pdf', 'viewport 800x600', 'media dark', 'console', 'errors', 'events', 'history', 'back', 'forward',
                      'press #name Enter', 'scroll #name', 'screenshot other.png', 'reload', 'goto /']) {
    await assert.rejects(execute(cmd), {code:'origin'});
  }
  assert.deepEqual(calls, [origin + '/']);
  page.url = () => origin + '/next';
  await assert.rejects(execute('click ' + ref), {code:'stale'});
});

test('pending browser close cannot keep the owned host running', {timeout:1000}, async () => {
  const calls = [];
  const browser = {close: () => new Promise(() => {})};
  const host = {exitCode:null, kill(signal = 'SIGTERM') { calls.push(signal); }};
  await assert.rejects(shutdown(browser, host, Promise.resolve(), 10), {code:'cleanup'});
  assert.deepEqual(calls, ['SIGTERM']);
});

// The client chooses targets from completed JSON responses.
async function feedback(read, write, interactive = false) {
  async function next(command = 'start', detachedRef) {
    const row = JSON.parse(await read());
    assert.equal(row.version, 1);
    assert.equal(row.command, command);
    if (detachedRef) {
      assert.equal(row.ok, false);
      assert.equal(row.error.code, 'stale');
      assert.equal(row.target, detachedRef);
      assert.equal(row.recoverable, true);
      assert.equal(row.dispatched, false);
      return row;
    }
    if (row.ok !== true) throw new Error(row.error?.code ?? 'missing status');
    return row;
  }
  async function send(line) {
    write(line + '\n');
    return next(line.split(' ')[0]);
  }
  function ref(snapshot, id) {
    const matches = snapshot.elements.filter(e => e.id === id);
    assert.equal(matches.length, 1);
    assert.match(matches[0].ref, /^@[1-9]\d*$/);
    return matches[0].ref;
  }
  const start = await next();
  const {page} = await send('open /replace');
  await send('wait #result Ready');
  const before = await send('snapshot');
  assert.equal(before.page, page);
  const original = ref(before, 'save');
  await send('fill ' + ref(before, 'name') + ' Ada Lovelace');
  await send('wait #result Replaced');
  if (interactive) {
    write('click ' + original + '\n');
    assert.equal((await next('click', original)).page, page);
  }
  const after = await send('snapshot');
  assert.equal(after.page, page);
  if (interactive) assert.match(after.tree, /Replaced/);
  const replacement = ref(after, 'save');
  assert.notEqual(replacement, original);
  assert.equal((await send('click ' + replacement)).target, replacement);
  await send('wait #result Saved Ada Lovelace');
  await send(interactive ? 'screenshot interactive.png' : 'screenshot feedback.png');
  await send('quit');
  return start;
}

test('feedback uses the returned replacement ref exactly once and stops on error', async () => {
  for (const failure of [null, 'stale', 'origin', 'host', 'action']) {
    const sent = [];
    let pending = 'start', snapshot = 0;
    const run = feedback(async () => {
      await Promise.resolve();
      const command = pending;
      pending = null;
      const row = {version:1, ok:true, command, page:'p4'};
      if (command === 'snapshot') row.elements = [
        {id:'save', ref:++snapshot === 1 ? '@31' : '@96'}, {id:'name', ref:'@22'},
      ];
      if (command === 'click') {
        row.target = '@96';
        if (failure) Object.assign(row, {ok:false, error:{code:failure}});
      }
      return JSON.stringify(row);
    }, line => {
      assert.equal(pending, null);
      pending = line.split(/[ \n]/)[0];
      sent.push(line.trim());
    });
    if (failure) await assert.rejects(run, {message:failure});
    else await run;
    assert.deepEqual(sent.filter(s => /^(fill|click) /.test(s)), ['fill @22 Ada Lovelace', 'click @96']);
    assert.equal(sent.at(-1), failure ? 'click @96' : 'quit');
  }
});

const lifecycle = process.argv.includes('--lifecycle');
const live = !lifecycle && (!process.env.NODE_TEST_CONTEXT || process.argv.includes('--live'));
const node = process.env.KS_HOST === '' || process.argv.includes('--node');
let host = 'native';
if (node) host = 'Node';
if (live || lifecycle) test(host + ' CLI lifecycle and trusted fixture workflows', {timeout:90000}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'surf-cli-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const style = '<!doctype html><style>body{font:24px sans-serif;background:#e1efff;color:#152244;margin:30px}</style>';
  let submissions = 0, redirect;
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/submit') {
      response.end(String(++submissions));
      return;
    }
    if (request.url === '/redirect') {
      response.writeHead(302, {Location:redirect});
      response.end();
      return;
    }
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8'});
    if (request.url === '/policy') {
      response.end(style + `<p id="result">pending</p><script>
        fetch('/redirect').then(() => 'allowed', () => 'blocked')
          .then(text => document.querySelector('#result').textContent = text);
      </script>`);
      return;
    }
    if (request.url === '/controls') {
      response.end(style + `
        <input id="field"><select id="color"><option>Red</option><option value="blue">Blue</option></select>
        <input id="ok" type="checkbox">
        <p id="state">Ready now</p><button id="far" style="margin-top:1000px">More</button>
        <script>
          console.log('fixture ready');
          console.error('fixture diagnostic');
          window.onscroll = () => document.querySelector('#state').textContent = 'Scrolled';
          throw new Error('fixture exception');
        </script>`);
      return;
    }
    if (request.url === '/storage') {
      response.end(style + `<p id="seen"></p><p id="focus"></p><script>
        document.querySelector('#seen').textContent = localStorage.getItem('seen') || 'first';
        localStorage.setItem('seen', 'shared');
        function report() { document.querySelector('#focus').textContent = document.visibilityState; }
        report();
        document.addEventListener('visibilitychange', report);
      </script>`);
      return;
    }
    if (request.url === '/media') {
      response.end(style + `<p id="mode"></p><script>
        const queries = ['print', '(prefers-color-scheme: dark)', '(prefers-reduced-motion: reduce)'].map(q => matchMedia(q));
        function update() {
          document.querySelector('#mode').textContent = queries.map(q => Number(q.matches)).join('') + ' ' + innerWidth;
        }
        queries.forEach(q => q.addEventListener('change', update));
        window.onresize = update;
        update();
      </script>`);
      return;
    }
    if (request.url === '/duplicate') {
      response.end(style + '<button id="same">One</button><button id="same">Two</button>');
      return;
    }
    if (request.url === '/replace') {
      response.end(style + `<form id="entry"><label>Name <input id="name"></label><button id="save">Save</button></form>
        <main id="result">Ready</main><script>
        const nameField = document.getElementById('name');
        const result = document.getElementById('result');
        nameField.oninput = function () {
          const old = document.getElementById('save');
          const replacement = old.cloneNode(true);
          old.onclick = function () { result.textContent = 'Unexpected click'; };
          old.replaceWith(replacement);
          result.textContent = 'Replaced';
        };
        document.getElementById('entry').onsubmit = async function (event) {
          event.preventDefault();
          const reply = await fetch('/submit', {method:'POST'});
          result.textContent = (await reply.text()) === '1' ? 'Saved ' + nameField.value : 'Duplicate';
          this.remove();
        };
        </script>`);
      return;
    }
    response.end(style + (request.url === '/expected' ? '<main id="result">Saved Ada Lovelace</main>' :
      `<form id="entry"><label>Name <input id="name"></label><button id="save">Save</button></form>
      <main id="result">Ready</main><script>
      document.getElementById("entry").onsubmit = function (event) {
        event.preventDefault();
        document.getElementById("result").textContent = "Saved " + document.getElementById("name").value;
        this.remove();
      };
      </script>`));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const fixture = 'http://127.0.0.1:' + server.address().port;
  function launch(timeout = 5000, interactive = false) {
    const flags = [];
    if (node) flags.push('--node');
    if (interactive) flags.push('--interactive');
    return spawn(process.execPath, [cli, '--json', ...flags, '--viewport', '640x360', '--timeout', String(timeout), fixture],
      {cwd:dir, stdio:['pipe','pipe','inherit'], timeout:20000});
  }
  async function drive(commands, code = 0, timeout = 5000, trailing = []) {
    const child = launch(timeout);
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', s => stdout += s);
    const closed = once(child, 'close');
    // A terminal agent can keep stdin open. Quit and errors must still terminate.
    child.stdin.write(commands.concat(trailing).join('\n') + '\n');
    const [actual] = await closed;
    const rows = stdout.trim().split('\n').map(s => JSON.parse(s));
    assert.equal(actual, code, JSON.stringify([commands[rows.length-2], rows.at(-1)]));
    assert.deepEqual(rows.slice(1).map(r => r.command), commands.map(line => line.split(' ')[0]));
    assert.equal(rows[0].command, 'start');
    assert.equal(rows[0].ok, true);
    assert.ok(rows[0].browserVersion);
    assert.equal(rows[0].owned, true);
    assert.match(rows[0].endpoint, /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser$/);
    assert.equal(rows.length, commands.length + 1);
    assert.ok(rows.every(r => r.version === 1));
    assert.equal(rows.at(-1).ok, code === 0);
    assert.doesNotMatch(stdout, /iVBORw0KGgo|JVBERi0|%PDF-/);
    assert.ok(rows.slice(0,-1).every(r => r.ok));
    assert.ok(Number.isInteger(rows[0].pid) && rows[0].pid > 0);
    assert.throws(() => process.kill(rows[0].pid, 0), {code:'ESRCH'});
    return rows;
  }
  const empty = await drive(['pages', 'quit']);
  assert.deepEqual(empty[1].pages, []);
  if (!live) return;
  await t.test('connection failures are structured and WebSocket redirects are refused', async () => {
    let requests = 0;
    const redirector = createServer((request, response) => {
      requests++;
      response.writeHead(302, {Location:endpoint});
      response.end();
    });
    redirector.listen(0, '127.0.0.1');
    await once(redirector, 'listening');
    const endpoint = 'ws://127.0.0.1:' + redirector.address().port + '/devtools/browser';
    try {
      const client = spawn(process.execPath, [cli, '--json', '--connect', endpoint, fixture],
        {cwd:dir, timeout:10000});
      const closed = once(client, 'close');
      let text = '';
      for await (const part of client.stdout) text += part;
      assert.equal((await closed)[0], 1, text);
      assert.equal(JSON.parse(text).error.code, 'startup');
      assert.equal(requests, 1);
    } finally { redirector.close(); }
  });

  await t.test('SIGTERM releases the selected host with stdin still open', async () => {
    const child = launch();
    const closed = once(child, 'close');
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    try {
      const {pid} = JSON.parse((await lines.next()).value);
      let expected = resolve(process.env.KS_HOST || 'out/ks-serve');
      if (node) expected = process.execPath;
      assert.equal(await readlink('/proc/' + pid + '/exe'), expected);
      child.kill('SIGTERM');
      assert.equal((await closed)[0], 0);
      assert.throws(() => process.kill(pid, 0), {code:'ESRCH'});
    } finally {
      child.stdin.end();
      await closed;
    }
  });

  await t.test('explicit connect owns only its connection, EOF releases the original host', async () => {
    const owner = launch();
    const closed = once(owner, 'close');
    const lines = createInterface({input:owner.stdout})[Symbol.asyncIterator]();
    const read = async () => JSON.parse((await lines.next()).value);
    try {
      const start = await read();
      owner.stdin.write('open /storage\n');
      assert.equal((await read()).page, 'p1');
      const client = spawn(process.execPath, [cli, '--json', '--connect', start.endpoint, fixture],
        {cwd:dir, timeout:10000});
      const done = once(client, 'close');
      client.stdin.end('status\nopen /storage\nwait #seen first\nstop\n');
      const replies = [];
      for await (const line of createInterface({input:client.stdout})) replies.push(JSON.parse(line));
      assert.equal((await done)[0], 0, JSON.stringify(replies));
      assert.equal(replies[0].owned, false);
      assert.equal(replies[0].pid, undefined);
      assert.equal(replies[1].endpoint, start.endpoint);
      assert.deepEqual(replies[1].pages, []);
      assert.equal(replies.at(-1).command, 'stop');
      owner.stdin.end('status\n');
      const status = await read();
      assert.equal(status.pid, start.pid);
      assert.equal(status.page, 'p1');
      assert.equal((await closed)[0], 0);
      assert.throws(() => process.kill(start.pid, 0), {code:'ESRCH'});
    } finally {
      owner.stdin.end();
      await closed;
    }
  });

  await t.test('plain output and cleanup without a JSON client', async () => {
    const flags = [];
    if (node) flags.push('--node');
    const child = spawn(process.execPath, [cli, ...flags, fixture], {cwd:dir, timeout:10000});
    const closed = once(child, 'close');
    child.stdin.end('open /\nsnapshot\nstop\n');
    let text = '';
    for await (const part of child.stdout) text += part;
    assert.equal((await closed)[0], 0, text);
    assert.match(text, /textbox "Name"/);
    assert.match(text, /@1/);
    assert.match(text, /stop/);
    assert.throws(() => process.kill(Number(/pid: (\d+)/.exec(text)[1]), 0), {code:'ESRCH'});
  });

  await t.test('fixture request policy blocks redirects to another loopback port', async () => {
    let hits = 0;
    const other = createServer((request, response) => {
      hits++;
      response.end('other port');
    });
    other.listen(0, '127.0.0.1');
    await once(other, 'listening');
    try {
      redirect = 'http://127.0.0.1:' + other.address().port + '/';
      await drive(['open /policy', 'wait #result blocked', 'stop']);
      assert.equal(hits, 0);
    } finally { other.close(); }
  });

  await t.test('ordered history, exact URL, load and network idle', async () => {
    const rows = await drive(['open /', 'wait load', 'goto /expected', 'history',
      'back', 'wait url /', 'forward', 'wait networkidle', 'reload', 'history', 'stop']);
    assert.equal(rows[4].entries[rows[4].currentIndex].url, fixture + '/expected');
    assert.equal(rows[4].entries[rows[4].currentIndex - 1].url, fixture + '/');
    assert.equal(rows[5].url, fixture + '/');
    assert.equal(rows[7].url, fixture + '/expected');
    assert.equal(rows[9].url, rows[7].url);
    assert.equal(rows[10].entries.length, rows[4].entries.length);
    assert.equal(rows[10].currentIndex, rows[4].currentIndex);
  });

  await t.test('contexts isolate storage, focus selects the tab and closing a context retires its pages', async () => {
    const rows = await drive(['open /storage', 'wait #seen first', 'open /storage', 'wait #seen shared',
      'focus p1', 'wait #focus visible', 'context create', 'open /storage c2', 'wait #seen first',
      'status', 'context close c2', 'contexts', 'pages', 'use p2', 'wait #focus visible', 'close', 'pages', 'stop']);
    assert.equal(rows[7].context, 'c2');
    assert.equal(rows[10].endpoint, rows[0].endpoint);
    assert.equal(rows[10].browserVersion, rows[0].browserVersion);
    assert.deepEqual(rows[10].contexts, ['c1','c2']);
    assert.equal(rows[10].page, 'p3');
    assert.deepEqual(rows[10].pages.map(p => [p.id, p.context]), [['p1','c1'],['p2','c1'],['p3','c2']]);
    assert.deepEqual(rows[12].contexts, ['c1']);
    assert.equal(rows[13].page, undefined);
    assert.deepEqual(rows[13].pages, rows[10].pages.slice(0,2));
    assert.deepEqual(rows[17].pages, rows[13].pages.slice(0,1));
  });

  await t.test('controls, readiness predicates and page-scoped diagnostics', async () => {
    const rows = await drive(['open /controls', 'wait selector #field', 'wait text Ready now', 'snapshot',
      'fill #field A', 'type @1 bc', 'wait expr #field.value == Abc', 'press #field Backspace',
      'wait expr #field.value == Ab', 'select @2 blue', 'wait expr #color.value == blue',
      'check #ok', 'check @3', 'wait expr #ok.checked == true', 'scroll @4', 'wait #state Scrolled',
      'console', 'errors', 'events', 'open /', 'console', 'stop']);
    assert.deepEqual(rows[4].elements.map(x => x.id), ['field','color','ok','far']);
    assert.ok(rows[17].events.some(e => e.level === 'log' && e.text === 'fixture ready'));
    assert.ok(rows[18].events.some(e => e.level === 'error' && e.text === 'fixture diagnostic'));
    assert.ok(rows[18].events.some(e => e.type === 'pageerror' && e.text.includes('fixture exception')));
    assert.ok(rows[19].events.some(e => e.type === 'request' && e.path === '/controls' && e.method === 'GET'));
    assert.ok(rows[19].events.some(e => e.type === 'response' && e.path === '/controls' && e.status === 200));
    assert.ok(rows[19].events.some(e => e.type === 'load'));
    assert.deepEqual(rows[21].events, []);
  });

  await t.test('viewport and media change the document, PNG and PDF stay in new files', async () => {
    const rows = await drive(['open /media', 'wait #mode 000 640', 'viewport 800x480',
      'media print dark reduce', 'wait #mode 111 800', 'screenshot resized.png', 'pdf page.pdf',
      'media screen', 'wait #mode 011 800', 'media light no-preference', 'wait #mode 000 800',
      'media dark', 'wait #mode 010 800', 'media reset', 'wait #mode 000 800', 'pdf page.pdf'], 1);
    assert.equal(rows[6].png, 'resized.png');
    assert.equal(rows[7].pdf, 'page.pdf');
    assert.equal(rows.at(-1).error.code, 'output');
    const resized = await readFile(join(dir,'resized.png'));
    assert.deepEqual([resized.readUInt32BE(16), resized.readUInt32BE(20)], [800,480]);
    const pdf = await readFile(join(dir,'page.pdf'), 'latin1');
    assert.match(pdf, /^%PDF-/);
    assert.match(pdf, /\/Type\s*\/Pages\s*\/Count\s+[1-9]\d*/);
    const pages = [...pdf.matchAll(/\/Type\s*\/Page\b[^>]*\/Contents\s+(\d+) 0 R/g)];
    assert.ok(pages.length > 0);
    for (const [,id] of pages) {
      const stream = pdf.split('\n' + id + ' 0 obj\n')[1];
      assert.match(stream, /^<<\/Length [1-9]\d*>>\nstream\n\S/);
    }
    assert.match(pdf, /%%EOF\s*$/);
  });

  await t.test('invalid targets, cross-tab references and history boundaries fail explicitly', async () => {
    for (const [commands, error] of [
      [['open /duplicate','click #same'], 'ambiguous'],
      [['open /duplicate','wait selector #same'], 'ambiguous'],
      [['open /', 'snapshot', 'open /', 'click @1'], 'stale'],
      [['open /', 'back'], 'history'],
      [['open / c9'], 'no_context'],
      [['open //other'], 'usage'],
      [['open /', 'goto /expected', 'back', 'wait url /expected'], 'timeout'],
    ]) {
      let code = 1;
      if (error === 'usage') code = 2;
      if (error === 'timeout') code = 3;
      const result = await drive(commands, code, 2000);
      assert.equal(result.at(-1).error.code, error);
    }
  });

  const rows = await drive(['open /', 'wait #result Ready', 'snapshot', 'snapshot',
    'screenshot form.png', 'fill @1 Ada Lovelace', 'click @2', 'wait #result Saved Ada Lovelace',
    'snapshot', 'screenshot saved.png', 'goto /expected', 'wait #result Saved Ada Lovelace',
    'screenshot expected.png', 'pages', 'close', 'pages', 'quit']);
  assert.equal(rows[1].page, 'p1');
  assert.match(rows[3].tree, /textbox "Name"/);
  assert.deepEqual(rows[3].elements.map(x => [x.ref,x.id]), [['@1','name'],['@2','save']]);
  assert.deepEqual(rows[3].elements, rows[4].elements);
  assert.match(rows[9].tree, /Saved Ada Lovelace/);
  assert.deepEqual(rows[14].pages, [{id:'p1',context:'c1',url:fixture+'/expected'}]);
  assert.deepEqual(rows[16].pages, []);
  assert.equal(rows.at(-1).ok, true);
  const png = await readFile(join(dir,'saved.png'));
  assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)], [640,360]);
  assert.notDeepEqual(png, await readFile(join(dir,'form.png')));
  assert.deepEqual(png, await readFile(join(dir,'expected.png')));
  const existing = await drive(['open /', 'screenshot saved.png'], 1);
  assert.equal(existing.at(-1).error.code, 'output');
  assert.deepEqual(await readFile(join(dir,'saved.png')), png);
  const stale = await drive(['open /', 'snapshot', 'reload', 'click @2'], 1, 5000, ['screenshot unexpected.png']);
  assert.equal(stale.at(-1).error.code, 'stale');
  await assert.rejects(readFile(join(dir, 'unexpected.png')), {code:'ENOENT'});
  const timeout = await drive(['open /', 'wait #later'], 3, 2000);
  assert.equal(timeout.at(-1).error.code, 'timeout');

  for (const interactive of [false, true]) {
    submissions = 0;
    const child = launch(5000, interactive);
    const closed = once(child, 'close');
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
    try {
      const start = await feedback(async () => {
        const {value, done} = await lines.next();
        assert.equal(done, false, 'CLI exited before its reply');
        if (JSON.parse(value).recoverable) assert.equal(submissions, 0);
        return value;
      }, line => child.stdin.write(line), interactive);
      assert.equal((await lines.next()).done, true);
      assert.equal((await closed)[0], 0);
      assert.ok(Number.isInteger(start.pid) && start.pid > 0);
      assert.throws(() => process.kill(start.pid, 0), {code:'ESRCH'});
    } finally {
      child.stdin.end();
      await closed;
    }
    assert.equal(submissions, 1);
    assert.deepEqual(await readFile(join(dir, interactive ? 'interactive.png' : 'feedback.png')), png);
  }
});
