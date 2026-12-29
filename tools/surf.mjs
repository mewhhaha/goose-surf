// One foreground client. Each Surf CDP connection owns a fresh browser.
import {spawn} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {inspect, parseArgs} from 'node:util';

const root = fileURLToPath(new URL('../', import.meta.url));
const usage = 'node tools/surf.mjs [--json] [--interactive] [--node | --connect ws://127.0.0.1:PORT/devtools/browser] [--viewport 720x360] [--timeout 5000] http://127.0.0.1:PORT';
const commands = {
  status:'', contexts:'', context:'create | close cN',
  open:'/path [cN]', pages:'', use:'pN', focus:'pN', close:'',
  goto:'/path', reload:'', history:'', back:'', forward:'',
  wait:'#id [exact text] | selector #id | text TEXT | url /path | load | networkidle | expr #id.property == value',
  snapshot:'', fill:'target text', type:'target text', click:'target',
  press:'target key', scroll:'target', select:'target value', check:'target',
  events:'', console:'', errors:'', viewport:'WIDTHxHEIGHT',
  media:'[screen|print] [light|dark] [reduce|no-preference] | reset',
  screenshot:'name.png', pdf:'name.pdf', quit:'', stop:'',
};
const help = Object.entries(commands).map(([key, args]) => (key + ' ' + args).trim()).join(', ');
class Failure extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
function check(ok, code, message) { if (!ok) throw new Failure(code, message); }

function size(value) {
  const match = /^([1-9]\d{0,3})x([1-9]\d{0,3})$/.exec(value);
  check(match && +match[1] <= 1920 && +match[2] <= 1080, 'usage', 'Expected WIDTHxHEIGHT up to 1920x1080');
  return {width:+match[1], height:+match[2]};
}

export function options(args) {
  let parsed;
  try {
    parsed = parseArgs({args, allowPositionals:true, options:{
      json:{type:'boolean'}, interactive:{type:'boolean', default:false},
      node:{type:'boolean'}, connect:{type:'string'},
      viewport:{type:'string', default:'720x360'}, timeout:{type:'string', default:'5000'},
    }});
  } catch { throw new Failure('usage', usage); }
  const {values, positionals:[origin]} = parsed;
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(origin);
  check(parsed.positionals.length === 1 && match && +match[1] <= 65535 && +match[1] !== 80, 'usage', usage);
  if (values.connect !== undefined) {
    const endpoint = /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/devtools\/browser$/.exec(values.connect);
    check(!values.node && endpoint && +endpoint[1] <= 65535, 'usage', usage);
  }
  check(/^[1-9]\d{0,4}$/.test(values.timeout) && +values.timeout <= 30000, 'usage', usage);
  return {...values, origin, viewport:size(values.viewport), timeout:+values.timeout};
}

const selector = /^#[A-Za-z][\w-]*$/;
const path = /^\/(?!\/)[^\s\\\x00-\x1f]*$/;
const expression = /^(#[A-Za-z][\w-]*)\.(value|checked|disabled|textContent) (==|!=) (.+)$/;
function mediaOptions(value) {
  const options = {};
  if (value === 'reset') return {media:null, colorScheme:null, reducedMotion:null};
  for (const token of value.split(' ')) {
    let key;
    if (['screen','print'].includes(token)) key = 'media';
    if (['light','dark'].includes(token)) key = 'colorScheme';
    if (['reduce','no-preference'].includes(token)) key = 'reducedMotion';
    check(key && !options[key], 'usage', commands.media);
    options[key] = token;
  }
  return options;
}

export function parse(line) {
  const [cmd, arg, ...rest] = line.trim().split(' ');
  const text = rest.join(' ');
  check(Object.hasOwn(commands, cmd), 'usage', help);
  const syntax = commands[cmd];
  const expect = ok => check(ok, 'usage', ('Expected ' + cmd + ' ' + syntax).trim());
  if (!syntax) expect(!arg && !text);
  else if (cmd === 'context') expect((arg === 'create' && !text) || (arg === 'close' && /^c[1-9]\d*$/.test(text)));
  else if (cmd === 'open' || cmd === 'goto') expect(path.test(arg) && (!text || (cmd === 'open' && /^c[1-9]\d*$/.test(text))));
  else if (cmd === 'wait') {
    expect(selector.test(arg) || (arg === 'selector' && selector.test(text)) ||
      (arg === 'text' && text) || (arg === 'url' && path.test(text)) ||
      (arg === 'expr' && expression.test(text)) || (['load','networkidle'].includes(arg) && !text));
  } else if (cmd === 'media') mediaOptions([arg,...rest].join(' '));
  else if (syntax.startsWith('target')) {
    expect((selector.test(arg) || /^@[1-9]\d*$/.test(arg)) && Boolean(text) === (syntax !== 'target'));
    if (cmd === 'press') expect(/^(Enter|Tab|Escape|Space|Backspace|Arrow(Up|Down|Left|Right))$/.test(text));
  } else {
    expect(arg && !text);
    if (cmd === 'use' || cmd === 'focus') expect(/^p[1-9]\d*$/.test(arg));
    if (cmd === 'viewport') size(arg);
    if (cmd === 'screenshot') expect(/^[a-zA-Z0-9][\w-]*\.png$/.test(arg));
    if (cmd === 'pdf') expect(/^[a-zA-Z0-9][\w-]*\.pdf$/.test(arg));
  }
  return [cmd, arg, text];
}

const controls = 'button,textarea,select,input:not([type]),input[type=text],input[type=submit],input[type=button],input[type=checkbox],input[type=radio]';
function describe(node) {
  return {tag:node.localName, id:node.id, type:node.type, connected:node.isConnected};
}

async function act(handle, tag, type, command, text) {
  const editable = tag === 'textarea' || (tag === 'input' && type === 'text');
  const checkable = tag === 'input' && ['checkbox','radio'].includes(type);
  const button = tag === 'button' || (tag === 'input' && ['submit','button'].includes(type));
  check(editable || button || checkable || tag === 'select', 'unsupported', 'Unsupported control');
  if (command === 'fill' || command === 'type') {
    check(editable, 'unsupported', 'Expected a text field');
    if (command === 'fill') await handle.fill(text);
    else await handle.type(text);
  } else if (command === 'check') {
    check(checkable, 'unsupported', 'Expected a checkbox or radio');
    await handle.check();
  } else if (command === 'select') {
    check(tag === 'select', 'unsupported', 'Expected a select');
    const count = await handle.evaluate((node, value) =>
      Array.from(node.options).filter(option => option.value === value).length, text);
    check(count, 'missing', 'No such option value');
    check(count === 1, 'ambiguous', 'Expected a unique option value');
    await handle.selectOption({value:text});
  } else if (command === 'click') await handle.click();
  else if (command === 'press') await handle.press(text);
  else await handle.scrollIntoViewIfNeeded();
}

function recordEvents(page, origin) {
  const events = [];
  function record(type, fields = {}) {
    if (events.length === 200) events.shift();
    events.push({type, ...fields});
  }
  function network(type, item, fields) {
    const url = URL.parse(item.url());
    if (url?.origin === origin) record(type, {path:url.pathname.slice(0,1024), ...fields});
  }
  page.on('console', message => record('console', {level:message.type(), text:message.text().slice(0,1024)}));
  page.on('pageerror', error => record('pageerror', {text:error.message.slice(0,1024)}));
  page.on('request', request => network('request', request, {method:request.method()}));
  page.on('response', response => network('response', response, {status:response.status()}));
  page.on('requestfailed', request => network('requestfailed', request));
  page.on('load', () => record('load'));
  return events;
}

async function wait(page, origin, arg, text, fixtureURL) {
  if (arg === 'load' || arg === 'networkidle') return page.waitForLoadState(arg);
  if (arg === 'url') {
    const target = new URL(origin + text).href;
    return page.waitForURL(url => url.href === target);
  }
  try {
    if (arg === 'text') return await page.getByText(text, {exact:true}).waitFor();
    if (arg === 'selector') return await page.locator(text).waitFor();
    let condition = [arg, 'textContent', '==', text];
    if (arg === 'expr') condition = expression.exec(text).slice(1);
    await page.locator(condition[0]).waitFor();
    if (!text) return;
    fixtureURL(page);
    const result = await page.waitForFunction(([id, key, op, expected]) => {
      const nodes = document.querySelectorAll(id);
      if (nodes.length > 1) return 'ambiguous';
      if (!nodes.length || !(key in nodes[0])) return false;
      const equal = String(nodes[0][key]) === expected;
      return equal === (op === '==');
    }, condition);
    const outcome = await result.jsonValue();
    await result.dispose();
    check(outcome !== 'ambiguous', 'ambiguous', 'Expected a unique ID');
  } catch (e) {
    if (e.message?.includes('strict mode violation')) throw new Failure('ambiguous', 'Expected a unique match');
    throw e;
  }
}

async function createContext(browser, {viewport, timeout}) {
  const context = await browser.newContext({viewport, acceptDownloads:false});
  context.setDefaultTimeout(timeout);
  context.setDefaultNavigationTimeout(timeout);
  return context;
}

export function session(context, config, info = {}) {
  const {origin, interactive} = config;
  function validateURL(url) {
    const current = URL.parse(url);
    check(current?.protocol === 'http:' && current.origin === origin && !current.username && !current.password,
      'origin', 'Page left the fixture origin');
    return url;
  }

  const fixtureURL = page => validateURL(page.url());
  const contexts = new Map([['c1', context]]);
  const tabs = new Map();
  let active, nextPage = 0, nextRef = 0, nextContext = 1;
  let needsSnapshot = false;
  return async line => {
    const [command, arg, text] = parse(line);
    check(!needsSnapshot || command === 'snapshot', 'stale', 'Expected snapshot or quit');
    if (command === 'pages' || command === 'status') {
      const pages = [...tabs].map(([id,t]) => ({id, context:t.context, url:fixtureURL(t.page)}));
      if (command === 'pages') return {page:active, pages};
      return {...info, page:active, pages, contexts:[...contexts.keys()]};
    }
    if (command === 'contexts') return {contexts:[...contexts.keys()]};
    if (command === 'context') {
      if (arg === 'create') {
        const id = 'c' + ++nextContext;
        contexts.set(id, await createContext(context.browser(), config));
        return {context:id};
      }
      check(contexts.has(text), 'no_context', 'Unknown context ID');
      await contexts.get(text).close();
      contexts.delete(text);
      return {context:text};
    }
    if (command === 'use' || command === 'focus') {
      const tab = tabs.get(arg);
      check(tab, 'no_page', 'Unknown page ID');
      fixtureURL(tab.page);
      await tab.page.bringToFront();
      fixtureURL(tab.page);
      active = arg;
      return {page:arg};
    }
    if (command === 'open') {
      const id = 'p' + ++nextPage;
      const owner = text || 'c1';
      check(contexts.has(owner), 'no_context', 'Unknown context ID');
      const page = await contexts.get(owner).newPage();
      const tab = {page, context:owner, refs:new Map(), events:recordEvents(page, origin)};
      active = id;
      tabs.set(id, tab);
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) tab.refs.clear(); });
      page.on('close', () => {
        tabs.delete(id);
        if (active === id) active = undefined;
      });
    }
    const tab = tabs.get(active);
    check(tab, 'no_page', 'Open or select a page first');
    const {page, refs, events} = tab;
    const result = {page:active, context:tab.context};
    // Only a newly created page may start on about:blank. Always allow cleanup.
    if (command !== 'open' && command !== 'close') fixtureURL(page);
    if (command === 'close') {
      tabs.delete(active);
      active = undefined;
      await page.close();
    } else if (command === 'open' || command === 'goto' || command === 'reload') {
      refs.clear();
      if (command === 'reload') await page.reload();
      else await page.goto(origin + arg);
      result.url = fixtureURL(page);
    } else if (['history','back','forward'].includes(command)) {
      tab.cdp ??= await page.context().newCDPSession(page);
      const {entries, currentIndex} = await tab.cdp.send('Page.getNavigationHistory');
      fixtureURL(page);
      for (const entry of entries) {
        if (entry.url !== 'about:blank') validateURL(entry.url);
      }
      if (command === 'history') return {...result, entries, currentIndex};
      let index = currentIndex - 1;
      if (command === 'forward') index = currentIndex + 1;
      check(entries[index] && entries[index].url !== 'about:blank', 'history', 'No fixture entry in that direction');
      refs.clear();
      if (command === 'back') await page.goBack();
      else await page.goForward();
      result.url = fixtureURL(page);
    } else if (command === 'wait') {
      await wait(page, origin, arg, text, fixtureURL);
      result.ready = arg;
    } else if (command === 'events') result.events = events;
    else if (command === 'console') result.events = events.filter(e => e.type === 'console');
    else if (command === 'errors') result.events = events.filter(e => e.type === 'pageerror' || e.level === 'error');
    else if (command === 'viewport') {
      result.viewport = size(arg);
      await page.setViewportSize(result.viewport);
    } else if (command === 'media') {
      result.media = mediaOptions([arg,text].join(' ').trim());
      await page.emulateMedia(result.media);
    } else if (command === 'snapshot') {
      result.tree = await page.locator('body').ariaSnapshot();
      fixtureURL(page);
      result.elements = [];
      const previous = [...refs];
      const current = new Map();
      for (const handle of await page.locator(controls).elementHandles()) {
        const index = await handle.evaluate((node, old) => old.indexOf(node), previous.map(([,h]) => h));
        const ref = previous[index]?.[0] ?? '@' + ++nextRef;
        const {tag, id, type} = await handle.evaluate(describe);
        current.set(ref, handle);
        result.elements.push({ref, tag, id, type});
      }
      for (const handle of refs.values()) await handle.dispose();
      tab.refs = current;
      needsSnapshot = false;
    } else if (command === 'screenshot' || command === 'pdf') {
      let bytes;
      if (command === 'pdf') {
        bytes = await page.pdf({printBackground:true});
        result.pdf = arg;
      } else {
        bytes = await page.screenshot({type:'png'});
        result.png = arg;
      }
      fixtureURL(page);
      try { await writeFile(arg, bytes, {flag:'wx', mode:0o600}); }
      catch (e) {
        if (e.code === 'EEXIST') throw new Failure('output', 'Output already exists');
        throw new Failure('output', 'Cannot write output');
      }
    } else {
      const byId = arg.startsWith('#');
      let handle = refs.get(arg);
      if (byId) {
        const matches = await page.locator(arg).elementHandles();
        check(matches.length, 'missing', 'No such element');
        check(matches.length === 1, 'ambiguous', 'Expected a unique ID');
        handle = matches[0];
      }
      fixtureURL(page);
      check(handle, 'stale', 'Take a new snapshot');
      try {
        const {tag, type, connected} = await handle.evaluate(describe);
        fixtureURL(page);
        // The retained node must report detachment before we call an action.
        // Missing refs and thrown errors never enter this path.
        if (interactive && !byId && connected === false && tabs.get(active) === tab &&
            refs.get(arg) === handle && !page.isClosed()) {
          needsSnapshot = true;
          return {page:active, target:arg, recoverable:true, dispatched:false,
            error:{code:'stale', message:'Node detached before action. Take a new snapshot or quit.'}};
        }
        check(connected, 'stale', 'Take a new snapshot');
        await act(handle, tag, type, command, text);
      } finally { if (byId) await handle.dispose(); }
      result.target = arg;
    }
    // An action such as a click may itself have navigated.
    if (command !== 'close') fixtureURL(page);
    return result;
  };
}

// Use one socket for identification and Playwright. Node's WebSocket rejects
// redirects, so an explicit endpoint cannot redirect the client off loopback.
async function connect(chromium, endpoint, {origin, timeout}) {
  const socket = new WebSocket(endpoint);
  try {
    const reply = new Promise((resolve, reject) => {
      socket.onopen = () => socket.send(JSON.stringify({id:1, method:'Kitesurf.getSessionInfo', params:{}}));
      socket.onmessage = event => resolve(event.data);
      socket.onerror = socket.onclose = () => reject(new Failure('startup', 'Could not connect to Surf'));
    });
    const data = await bounded(reply, timeout, 'timeout', 'Surf connection timed out');
    const {id, result} = JSON.parse(data);
    check(id === 1 && result?.environment === 'local' && result.buildVersion === '@kitesurf-goose',
      'startup', 'Expected a local Surf host');
    const transport = {
      send(message) { socket.send(JSON.stringify(message)); },
      close() { socket.close(); },
    };
    socket.onmessage = event => {
      try { transport.onmessage(JSON.parse(event.data)); }
      catch { socket.close(); }
    };
    socket.onclose = () => transport.onclose?.();
    const browser = await chromium.connectOverCDP(transport, {timeout});
    // Surf's filter is scoped to this CDP connection. In particular the Node
    // adapter does not enforce the native broker's KS_FIXTURE_ORIGINS.
    const cdp = await bounded(browser.newBrowserCDPSession(), timeout, 'timeout', 'CDP session timed out');
    const port = new URL(origin).port;
    const filter = await bounded(cdp.send('Kitesurf.setOutboundFilters', {
      allowRequestPattern:['^(http|ws)://127[.]0[.]0[.]1:' + port + '/'],
    }), timeout, 'timeout', 'Fixture policy timed out');
    check(filter.ok, 'startup', 'Cannot restrict session to fixture origin');
    return browser;
  } catch (e) {
    socket.close();
    throw e;
  }
}

async function listen(host, timeout) {
  const startup = createInterface({input:host.stdout});
  host.once('error', () => startup.close());
  const first = startup[Symbol.asyncIterator]().next();
  const {value} = await bounded(first, timeout, 'timeout', 'Surf startup timed out')
    .finally(() => startup.close());
  const endpoint = /^kitesurf-goose listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser)$/.exec(value)?.[1];
  check(endpoint, 'startup', 'Could not start Surf host');
  return endpoint;
}

async function bounded(promise, timeout, code, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Failure(code, message)), timeout);
    })]);
  } finally { clearTimeout(timer); }
}

// Keep the owner's exit independent of a pending CDP disconnect.
export async function shutdown(browser, host, closed, grace = 2000) {
  const finish = promise => bounded(promise, grace, 'cleanup', 'Timed out closing session');
  try {
    if (browser) await finish(browser.close());
  } finally {
    if (host) {
      if (host.exitCode === null && !host.signalCode) host.kill();
      try { await finish(closed); }
      catch (e) {
        if (host.exitCode === null && !host.signalCode) host.kill('SIGKILL');
        throw e;
      }
    }
  }
}

async function main(args) {
  const json = args.includes('--json');
  let host, closed, browser, lines, command = 'start';
  let stopping = false;
  function output(fields) {
    const row = {version:1, command, ...fields};
    if (json) console.log(JSON.stringify(row));
    else if (fields.error) console.log(command, fields.error.code, fields.error.message);
    else console.log(command, inspect(fields, {compact:true, breakLength:100, depth:null, maxArrayLength:null}));
  }
  function stop() {
    stopping = true;
    lines?.close();
    if (host && host.exitCode === null && !host.signalCode) host.kill();
  }
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try {
    if (args.includes('--help')) {
      if (json) output({ok:true, usage, commands});
      else console.log(usage + '\n' + help);
      return;
    }
    const config = options(args);
    const {origin, viewport, timeout} = config;
    check(!process.env.KS_FIXTURE_ORIGINS || process.env.KS_FIXTURE_ORIGINS === origin,
          'usage', 'Existing fixture origins must match this session');
    const deps = process.env.KITESURF_TEST_DEPS || resolve(root, 'examples');
    const {chromium} = createRequire(resolve(deps, 'package.json'))('playwright-core');
    let endpoint = config.connect;
    if (!endpoint) {
      let program = resolve(root, 'out/ks-serve');
      const flags = ['--host', '127.0.0.1', '--port', '0'];
      if (config.node) {
        program = process.execPath;
        flags.unshift('host/ks-serve.mjs');
      }
      host = spawn(program, flags, {
        cwd:root, stdio:['ignore','pipe','inherit'],
        env:{...process.env, KS_FIXTURE_ORIGINS:origin},
      });
      closed = new Promise(resolve => host.once('close', resolve));
      endpoint = await listen(host, timeout);
    }
    browser = await connect(chromium, endpoint, config);
    const context = await bounded(createContext(browser, config), timeout, 'timeout', 'Context creation timed out');
    if (stopping) return;
    const info = {owned:Boolean(host), pid:host?.pid, endpoint, browserVersion:browser.version()};
    const execute = session(context, config, info);
    output({ok:true, ...info, viewport});
    lines = createInterface({input:process.stdin, terminal:false, crlfDelay:Infinity});
    function checkHost() {
      check(stopping || browser.isConnected(), 'host', 'Host closed during the session');
    }
    browser.once('disconnected', () => lines.close());
    for await (const line of lines) {
      if (stopping) break;
      if (!line.trim()) continue;
      const name = line.trim().split(' ', 1)[0];
      command = 'input';
      if (Object.hasOwn(commands, name)) command = name;
      if (['quit','stop'].includes(line.trim())) break;
      checkHost();
      const result = await bounded(execute(line), timeout, 'timeout', 'Command timed out');
      checkHost();
      output({ok:!result.error, ...result});
    }
    checkHost();
  } catch (e) {
    let code = 'action';
    if (e instanceof Failure) code = e.code;
    else if (e.name === 'TimeoutError') code = 'timeout';
    else if (command === 'start') code = 'startup';
    process.exitCode = 1;
    if (code === 'usage') process.exitCode = 2;
    if (code === 'timeout') process.exitCode = 3;
    let message = 'Surf operation failed';
    if (code === 'timeout') message = 'Condition timed out';
    if (code === 'startup') message = 'Could not initialize Surf';
    if (e instanceof Failure) message = e.message;
    output({ok:false, error:{code, message}});
  } finally {
    lines?.close();
    try { await shutdown(browser, host, closed); } catch {
      if (!process.exitCode) {
        process.exitCode = 1;
        output({ok:false, error:{code:'cleanup', message:'Could not close session'}});
      }
    }
    if (['quit','stop'].includes(command) && !process.exitCode) output({ok:true});
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
