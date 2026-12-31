#!/usr/bin/env node
// Serves WebDriver Classic for Goose Surf on 127.0.0.1. It is a test tool: it
// starts a browser host of its own, whose pages reach only the fixture
// origins that are named here. See docs/webdriver-classic.md.
import { parseArgs } from 'node:util';
import { fixtureOrigins, launchHost } from './webdriver/cdp.mjs';
import { Driver } from './webdriver/server.mjs';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '0' },
    host: { type: 'string', default: 'node' },
    program: { type: 'string' }, engine: { type: 'string' }, assets: { type: 'string' },
    'fixture-origin': { type: 'string', multiple: true, default: [] },
    certificates: { type: 'string' },
  },
});
if (!/^\d{1,5}$/.test(values.port) || Number(values.port) > 65535) throw new Error('--port is not a port');
if (!['node', 'native'].includes(values.host)) throw new Error('--host is node or native');
if (!values['fixture-origin'].length) throw new Error('name at least one --fixture-origin, such as http://127.0.0.1:9000');
const host = await launchHost({
  native: values.host === 'native', program: values.program, engine: values.engine, assets: values.assets,
  origins: fixtureOrigins(values['fixture-origin'].flatMap(v => v.split(','))), certificates: values.certificates,
});
const cdp = await host.open(), { userAgent, product } = await cdp.send('Browser.getVersion');
cdp.close();
const driver = new Driver(host, { browserName: 'goose-surf', browserVersion: product.split('/')[1], platformName: 'linux', userAgent }, { log: error => console.error(error?.stack ?? error) });
let stopping = false;
const stop = async () => { if (stopping) return; stopping = true; await driver.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
host.child.once('exit', (code, signal) => { if (!stopping) { console.error(`the browser host ended: ${code ?? signal}`); process.exit(1); } });
console.log(`goose-surf webdriver (${values.host} host) listening on http://127.0.0.1:${await driver.listen(Number(values.port))}/`);
