// Every command of WebDriver BiDi that this driver knows. One that it does
// not support is listed as such, with why.
import browser from './browser.mjs';
import context from './context.mjs';
import emulation from './emulation.mjs';
import input from './input.mjs';
import network from './network.mjs';
import { any, list, maybe, string, unsupported } from './protocol.mjs';
import script from './script.mjs';
import storage from './storage.mjs';

const names = { events: list(string, 1), contexts: maybe(list(string, 1)), userContexts: maybe(list(string, 1)) };
const session = {
  'session.end': { run: (bidi, params, connection, after) => { after(() => bidi.session.end()); } },
  'session.new': { free: true, params: { capabilities: maybe(any, {}) }, run: (bidi, params, connection) => connection.driver.join(connection, params) },
  'session.status': { free: true, run: (bidi, params, connection) => connection.driver.status() },
  'session.subscribe': { params: names, run: (bidi, params) => bidi.subscribe(params) },
  'session.unsubscribe': { params: { events: maybe(list(string, 1)), subscriptions: maybe(list(string, 1)) }, run: (bidi, params) => bidi.unsubscribe(params) },
};
// What this browser doesn't have, and the commands for it.
const WITHOUT = {
  bluetooth: ['no Bluetooth', 'disableSimulation', 'handleRequestDevicePrompt', 'simulateAdapter', 'simulateCharacteristic', 'simulateCharacteristicResponse', 'simulateDescriptor',
    'simulateDescriptorResponse', 'simulateGattConnectionResponse', 'simulateGattDisconnection', 'simulateGattMtuChange', 'simulatePreconnectedPeripheral', 'simulateService'],
  webExtension: ['no extensions', 'install', 'uninstall'],
};
const without = Object.fromEntries(Object.entries(WITHOUT).flatMap(([module, [what, ...names]]) =>
  names.map(name => [`${module}.${name}`, { run: () => { throw unsupported(`this browser has ${what}`); } }])));
const all = new Map(Object.entries({ ...without, ...session, ...browser, ...context, ...emulation, ...input, ...network, ...script, ...storage }));
export const command = name => all.get(name);
