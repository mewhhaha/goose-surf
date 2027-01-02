#!/usr/bin/env node
// Ask a browser which of the features that WPT's tests use it knows at all, to tell a missing
// feature from a wrong one. One page, no tests:
//
//   KS_HOST= node tools/wpt-probe.mjs WPT FEATURES.json > ANSWERS.json
//   CHROMIUM=... node tools/wpt-probe.mjs WPT FEATURES.json --chromium > ANSWERS.json
//
// FEATURES.json comes from tools/wpt-worklist.py. The interfaces are those of WPT's interfaces/.
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { chromiumArgs } from '../test/wpt-chromium.mjs';
import { buildIds } from '../test/manifest.mjs';

const [wpt, list, ...flags] = process.argv.slice(2);
const reference = flags.includes('--chromium');
const webidl2 = createRequire(import.meta.url)(resolve(wpt, 'resources/webidl2/lib/webidl2.js'));

// [specification, interface, member, where it is]. A member of null is the interface itself.
function interfaces() {
  const all = [], mixins = new Map();
  const parsed = readdirSync(join(wpt, 'interfaces')).filter(name => name.endsWith('.idl') && !name.includes('tentative')).sort()
    .map(name => [name.slice(0, -4), webidl2.parse(readFileSync(join(wpt, 'interfaces', name), 'utf8'))]);
  for (const [, tree] of parsed) for (const d of tree) {
    if (d.type === 'includes') mixins.set(d.includes, [...mixins.get(d.includes) ?? [], d.target]);
  }
  const workerOnly = d => {
    const exposed = d.extAttrs.find(a => a.name === 'Exposed')?.rhs;
    const names = [exposed?.value ?? []].flat().map(v => v.value ?? v);
    return names.length > 0 && !names.some(n => n === 'Window' || n === '*');
  };
  const has = (d, ...names) => d.extAttrs.some(a => names.includes(a.name));
  const unseen = new Set(parsed.flatMap(([, tree]) => tree)
    .filter(d => !d.partial && d.extAttrs && (workerOnly(d) || has(d, 'LegacyNoInterfaceObject'))).map(d => d.name));
  for (const [spec, tree] of parsed) for (const d of tree) {
    if (!['interface', 'interface mixin', 'namespace'].includes(d.type) || workerOnly(d)) continue;
    const targets = (d.type === 'interface mixin' ? mixins.get(d.name) ?? [] : [d.name]).filter(name => !unseen.has(name));
    if (d.type !== 'interface mixin' && !d.partial && targets.length) all.push([spec, d.name, null, 'global']);
    for (const m of d.members) {
      // An unforgeable member is found on the objects only.
      if (!['attribute', 'operation', 'const'].includes(m.type) || !m.name || workerOnly(m) || has(m, 'LegacyUnforgeable')) continue;
      const place = m.special === 'static' || d.type === 'namespace' || m.type === 'const' ? 'static' : 'prototype';
      for (const target of targets) all.push([spec, target, m.name, place]);
    }
  }
  return all;
}

// Runs in the page.
function answer({ interfaces, declarations, selectors, rules }) {
  const no = { interfaces: [], declarations: [], selectors: [], rules: [] };
  const attempt = call => { try { return call(); } catch { return false; } };
  interfaces.forEach(([, name, member, place], i) => {
    const owner = attempt(() => Object.getOwnPropertyDescriptor(globalThis, name)?.value ?? globalThis[name]);
    if (!owner || member !== null && !(place === 'static' ? member in owner
      : name === 'Window' ? member in globalThis : member in (owner.prototype ?? owner))) no.interfaces.push(i);
  });
  declarations.forEach(([name, value], i) => { if (!attempt(() => CSS.supports(name, value))) no.declarations.push(i); });
  selectors.forEach((selector, i) => {
    if (!attempt(() => { document.createElement('p').matches(selector); return true; })) no.selectors.push(i);
  });
  rules.forEach((rule, i) => {
    // The ones for a style rule come inside of one.
    if (!attempt(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(rule);
      return (rule[0] === '@' ? sheet : sheet.cssRules[0]).cssRules.length;
    })) no.rules.push(i);
  });
  return no;
}

// A page of a secure origin, since many interfaces need one.
const server = createServer((request, response) => response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><p>'));
await new Promise(done => server.listen(0, '127.0.0.1', done));
const profile = mkdtempSync(join(tmpdir(), 'wpt-probe-'));
const host = process.env.KS_HOST || null;
const command = reference
  ? [process.env.CHROMIUM, ...chromiumArgs(wpt).slice(0, -1), '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank']
  : host ? [host, '--port', '0'] : [process.execPath, 'host/ks-serve.mjs', '--port', '0'];
const child = spawn(command[0], command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
try {
  const endpoint = await new Promise((done, fail) => {
    child.once('exit', code => fail(Error('the browser stopped with ' + code)));
    for (const stream of [child.stdout, child.stderr])
      createInterface({ input: stream }).on('line', line => { const at = /ws:\/\/\S+/.exec(line); if (at) done(at[0]); });
  });
  const socket = new WebSocket(endpoint), waiting = new Map();
  await new Promise((done, fail) => { socket.onopen = done; socket.onerror = fail; });
  let number = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) waiting.get(message.id)(message);
  };
  const send = (method, params, sessionId) => new Promise((done, fail) => {
    waiting.set(++number, ({ error, result }) => error ? fail(Error(method + ': ' + error.message)) : done(result));
    socket.send(JSON.stringify({ id: number, method, params, sessionId }));
  });
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }, sessionId);
  const evaluate = async expression => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true }, sessionId);
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  while (!await evaluate('location.protocol === "http:" && document.readyState === "complete" && isSecureContext'))
    await new Promise(done => setTimeout(done, 50));
  const features = { ...JSON.parse(readFileSync(list, 'utf8')), interfaces: interfaces() };
  const no = Object.fromEntries(['interfaces', 'declarations', 'selectors', 'rules'].map(kind => [kind, []]));
  for (const kind of Object.keys(no)) {
    for (let at = 0; at < features[kind].length; at += 500) {
      const part = { interfaces: [], declarations: [], selectors: [], rules: [], [kind]: features[kind].slice(at, at + 500) };
      for (const i of (await evaluate(`(${answer})(${JSON.stringify(part)})`))[kind]) no[kind].push(features[kind][at + i]);
    }
  }
  const build = reference ? { chromium: (await send('Browser.getVersion')).product } : buildIds({ hostPath: host });
  console.log(JSON.stringify({ build, asked: features, missing: no }));
  socket.close();
} finally {
  child.kill();
  server.close();
  rmSync(profile, { recursive: true, force: true });
}
