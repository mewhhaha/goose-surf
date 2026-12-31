// Launch the native host the way test tools do, with CDP on fds 3 and 4.
// Run `npm ci --prefix test/launchers` first.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import puppeteer from 'puppeteer-core';

const here = dirname(fileURLToPath(import.meta.url));
const executablePath = resolve(process.env.KS_HOST || resolve(here, '../../out/ks-serve'));
// The host must find its engine without help from the working directory.
process.chdir(here);

function alive(pid) {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch (error) {
    // The browser can reap a child between polling its PID and reading status.
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return false;
    throw error;
  }
}
// The factory and its pages share a command line naming the host's socket.
function family(host) {
  const pids = readdirSync('/proc').filter(name => /^\d+$/.test(name)).map(pid => {
    try {
      const parent = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[1];
      return { pid, parent, command: readFileSync(`/proc/${pid}/cmdline`, 'utf8') };
    } catch { return {}; }
  });
  const factory = pids.find(p => p.parent === String(host) && p.command.includes('--from'));
  assert(factory, 'the host has no engine factory');
  return [String(host), ...pids.filter(p => p.command === factory.command).map(p => p.pid)];
}
async function gone(pids) {
  for (let i = 0; i < 100 && pids.some(alive); i++) await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(pids.filter(alive), [], 'processes outlived the browser');
}

function start(args = [], stdio = ['ignore', 'pipe', 'pipe', 'pipe', 'pipe']) {
  const host = spawn(executablePath, ['--remote-debugging-pipe', ...args], { stdio });
  const exited = once(host, 'exit');
  const deadline = setTimeout(() => host.kill('SIGKILL'), 15000);
  exited.then(() => clearTimeout(deadline));
  let errors = '', output = '';
  host.stderr.on('data', d => errors += d);
  host.stdout.on('data', d => output += d);
  const messages = [], waiting = new Set();
  let id = 0, parts = [];
  host.stdio[4]?.on('data', data => {
    for (let end; (end = data.indexOf(0)) >= 0; data = data.subarray(end + 1)) {
      messages.push(JSON.parse(Buffer.concat([...parts, data.subarray(0, end)])));
      parts = [];
    }
    parts.push(data);
    for (const check of waiting) check();
  });
  for (const fd of [3, 4]) host.stdio[fd]?.on('error', () => {});
  const reply = n => new Promise((done, fail) => {
    const check = () => {
      const found = messages.find(m => m.id === n);
      if (found) { waiting.delete(check); done(found); }
    };
    waiting.add(check);
    check();
    exited.then(() => fail(new Error(`exited before reply ${n}: ${errors}`)));
  });
  const send = (method, params = {}, sessionId) => {
    host.stdio[3].write(JSON.stringify({ id: ++id, method, params, sessionId }) + '\0');
    return reply(id);
  };
  return { host, exited, send, reply, errors: () => errors, output: () => output };
}

const checks = {
  async framing() {
    const { host, exited, send, reply, output } = start();
    // One byte at a time, then several messages and an empty one together.
    for (const byte of Buffer.from('{"id":101,"method":"Browser.getVersion"}\0')) host.stdio[3].write(Buffer.of(byte));
    assert.match((await reply(101)).result.product, /Chrome/);
    host.stdio[3].write('\0{"id":102,"method":"Browser.getVersion"}\0{"id":103,"method":"Browser.getVersion"}\0{"id":104,');
    await Promise.all([reply(102), reply(103)]);
    host.stdio[3].write('"method":"Browser.getVersion"}\0');
    await reply(104);
    assert.equal(readdirSync(`/proc/${host.pid}/fd`).filter(fd => {
      const target = readlinkSync(`/proc/${host.pid}/fd/${fd}`);
      return target.startsWith('socket:') && listening().has(target.slice(8, -1));
    }).length, 0, 'pipe mode opened a TCP port');
    // Closing answers before the process ends.
    assert.deepEqual((await send('Browser.close')).result, {});
    assert.deepEqual(await exited, [0, null]);
    assert.equal(output(), '');
  },
  async largeMessages() {
    const { host, exited, send } = start();
    const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
    const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
    const text = 'gås🪿'.repeat(300000);
    // Do not read for a moment. The host has to hold most of the reply.
    const pending = send('Runtime.evaluate', { expression: JSON.stringify(text), returnByValue: true }, sessionId);
    host.stdio[4].pause();
    await new Promise(r => setTimeout(r, 500));
    host.stdio[4].resume();
    assert.equal((await pending).result.result.value, text);
    host.stdio[3].end();
    assert.deepEqual(await exited, [0, null]);
  },
  async disconnect() {
    // The client can vanish while a page is busy or a reply is unread.
    for (const expression of ['1', 'for(;;);', '"x".repeat(8e6)']) {
      const { host, exited, send } = start();
      const { result: { targetId } } = await send('Target.createTarget', { url: 'about:blank' });
      const { result: { sessionId } } = await send('Target.attachToTarget', { targetId, flatten: true });
      // Pages start their process on first use.
      await send('Runtime.evaluate', { expression: '1' }, sessionId);
      const pids = family(host.pid);
      assert(pids.length >= 3, 'expected a host, a factory and a page');
      host.stdio[4].pause();
      send('Runtime.evaluate', { expression, returnByValue: true }, sessionId).catch(() => {});
      await new Promise(r => setTimeout(r, 200));
      host.stdio[3].destroy();
      host.stdio[4].destroy();
      assert.deepEqual(await exited, [0, null]);
      await gone(pids);
    }
  },
  async badInput() {
    const missing = start([], ['ignore', 'pipe', 'pipe']);
    await missing.exited;
    assert.match(missing.errors(), /needs open file descriptors 3 and 4/);
    const encoded = start();
    encoded.host.stdio[3].write(Buffer.from([0x22, 0xff, 0x22, 0]));
    await encoded.exited;
    assert.match(encoded.errors(), /not UTF-8/);
    const huge = start();
    huge.host.stdio[3].write(Buffer.alloc((64 << 20) + 1, 32));
    await huge.exited;
    assert.match(huge.errors(), /larger than 64 MiB/);
    const engine = start(['--engine', '/nonexistent']);
    await engine.exited;
    assert.match(engine.errors(), /engine did not start/);
  },
  async strictFlags() {
    // Without the pipe, a mistyped option still stops the host.
    const host = spawn(executablePath, ['--headless', '--port', '0'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let errors = '';
    host.stderr.on('data', d => errors += d);
    assert.notEqual((await once(host, 'close'))[0], 0);
    assert.match(errors, /invalid argument --headless/);
  },
  async playwright() {
    const browsers = await Promise.all([1, 2].map(() => chromium.launch({ executablePath })));
    await Promise.all(browsers.map(async browser => {
      const page = await browser.newPage();
      await page.setContent('<button onclick="this.textContent=\'Clicked\'">Go</button>');
      await page.getByRole('button').click();
      assert.equal(await page.getByRole('button').textContent(), 'Clicked');
      assert.equal((await page.screenshot()).readUInt32BE(0), 0x89504e47);
    }));
    await browsers[0].close();
    assert.equal(browsers[1].isConnected(), true);
    await browsers[1].close();
  },
  async persistentContext() {
    const context = await chromium.launchPersistentContext('', { executablePath });
    assert.equal(context.pages().length, 1);
    await context.pages()[0].setContent('<p>Goose</p>');
    assert.equal(await context.pages()[0].textContent('p'), 'Goose');
    await context.close();
  },
  async puppeteer() {
    const browser = await puppeteer.launch({ executablePath, pipe: true });
    const pids = family(browser.process().pid);
    assert.equal((await browser.pages()).length, 1);
    const page = await browser.newPage();
    await page.setContent('<h1>Goose</h1>');
    assert.equal(await page.$eval('h1', h => h.textContent), 'Goose');
    await browser.close();
    await gone(pids);
  },
  playwrightTest: () => run('playwright', 'test', '--reporter=list', '--trace=off'),
  vitest: () => run('vitest', 'run'),
};

// Inodes of listening TCP sockets.
function listening() {
  return new Set(['tcp', 'tcp6'].flatMap(name => existsSync(`/proc/net/${name}`)
    ? readFileSync(`/proc/net/${name}`, 'utf8').split('\n').slice(1).map(line => line.trim().split(/\s+/))
      .filter(f => f[3] === '0A').map(f => f[9]) : []));
}
async function run(tool, ...args) {
  const child = spawn(resolve(here, 'node_modules/.bin', tool), args, {
    env: { ...process.env, KS_HOST: executablePath }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000,
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', d => output += d);
  const [code] = await once(child, 'close');
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /did not close/);
}

const names = process.argv.slice(2);
for (const name of names) assert(checks[name], `Unknown check ${name}`);
for (const name of names.length ? names : Object.keys(checks)) {
  const began = performance.now();
  try {
    await checks[name]();
    console.log(`ok     ${name} ${Math.round(performance.now() - began)} ms`);
  } catch (error) {
    process.exitCode = 1;
    console.log(`not ok ${name}\n${error.stack}`);
  }
}
