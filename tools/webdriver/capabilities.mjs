// New Session: which capabilities a client may ask for, and what it gets.
// https://w3c.github.io/webdriver/#processing-capabilities
import { WebDriverError, invalid } from './errors.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const boolean = (value, name) => { if (typeof value !== 'boolean') throw invalid(`${name} is not a boolean`); return value; };
const string = (value, name) => { if (typeof value !== 'string') throw invalid(`${name} is not a string`); return value; };
const TIMEOUTS = { implicit: 0, pageLoad: 300000, script: 30000 };
const PROMPT_TYPES = ['alert', 'beforeUnload', 'confirm', 'default', 'file', 'prompt'];
const PROMPT_HANDLERS = ['accept', 'accept and notify', 'dismiss', 'dismiss and notify', 'ignore'];

// Set Timeouts passes over a name that is no timeout, a capability may not have one.
export const timeouts = (value, { lenient = false } = {}) => {
  if (!isObject(value)) throw invalid('timeouts is not an object');
  const known = Object.entries(value).filter(([key]) => {
    if (!lenient && !Object.hasOwn(TIMEOUTS, key)) throw invalid(`unknown timeout ${key}`);
    return Object.hasOwn(TIMEOUTS, key);
  });
  for (const [key, ms] of known) {
    if (ms !== null && !(Number.isSafeInteger(ms) && ms >= 0)) throw invalid(`the ${key} timeout is not a safe integer or null`);
  }
  return Object.fromEntries(known);
};
const handler = (value, name) => {
  if (!PROMPT_HANDLERS.includes(value)) throw invalid(`${name} is not a user prompt handler`);
  return value;
};
export const promptHandlers = value => {
  if (!isObject(value)) throw invalid('unhandledPromptBehavior is not an object');
  for (const [key, it] of Object.entries(value)) {
    if (!PROMPT_TYPES.includes(key)) throw invalid(`unhandledPromptBehavior has no prompt type ${key}`);
    handler(it, `unhandledPromptBehavior ${key}`);
  }
  return value;
};
// A host with a port or without.
const address = value => { const m = typeof value === 'string' && /^(?:\[[\da-f:.]+\]|[^\s/:?#@[\]]+)(?::(\d{1,5}))?$/i.exec(value); return !!m && !(m[1] > 65535); };
export const proxy = value => {
  if (!isObject(value)) throw invalid('proxy is not an object');
  const { proxyType, ...rest } = value;
  if (!['pac', 'direct', 'autodetect', 'system', 'manual'].includes(proxyType)) throw invalid('proxyType is not a proxy type');
  for (const [key, it] of Object.entries(rest)) {
    if (key === 'proxyAutoconfigUrl' ? typeof it !== 'string' || !URL.canParse(it)
      : key === 'noProxy' ? !Array.isArray(it) || !it.every(v => typeof v === 'string')
      : key === 'socksVersion' ? !Number.isInteger(it) || it < 0 || it > 255
      : !/^(ftpProxy|httpProxy|sslProxy|socksProxy)$/.test(key) || !address(it)) throw invalid(`proxy ${key} is not valid`);
  }
  return value;
};
const KNOWN = {
  acceptInsecureCerts: boolean,
  browserName: string,
  browserVersion: string,
  platformName: string,
  pageLoadStrategy(value) { if (!['none', 'eager', 'normal'].includes(value)) throw invalid('pageLoadStrategy is not a page load strategy'); return value; },
  proxy,
  setWindowRect: boolean,
  timeouts: value => timeouts(value),
  strictFileInteractability: boolean,
  unhandledPromptBehavior: value => isObject(value) ? promptHandlers(value) : handler(value, 'unhandledPromptBehavior'),
  webSocketUrl: boolean,
};

const validate = value => {
  if (!isObject(value)) throw invalid('capabilities are not an object');
  const result = {};
  for (const [name, it] of Object.entries(value)) {
    if (!Object.hasOwn(KNOWN, name) && !name.includes(':')) throw invalid(`unknown capability ${name}`);
    if (it !== null) result[name] = name.includes(':') ? it : KNOWN[name](it, name);
  }
  return result;
};

// The first of the client's alternatives that this browser can satisfy, and
// what the client said in it.
export function match(body, browser) {
  const asked = body.capabilities;
  if (!isObject(asked)) throw invalid('capabilities is not an object');
  const always = validate(asked.alwaysMatch === undefined ? {} : asked.alwaysMatch);
  const first = asked.firstMatch === undefined ? [{}] : asked.firstMatch;
  if (!Array.isArray(first) || !first.length) throw invalid('firstMatch is not a list with an entry');
  const merged = first.map(validate).map(one => {
    for (const name of Object.keys(one)) if (Object.hasOwn(always, name)) throw invalid(`${name} is in both alwaysMatch and firstMatch`);
    return { ...always, ...one };
  });
  const why = [];
  for (const one of merged) {
    const reason = mismatch(one, browser);
    if (!reason) return { capabilities: settle(one, browser), asked: one };
    why.push(reason);
  }
  throw new WebDriverError('session not created', `no match for the capabilities: ${why.join('; ')}`);
}
const versions = /^(<|<=|>|>=|=)?(\d+(?:\.\d+)*)$/;
const fits = (asked, version) => {
  const m = versions.exec(asked);
  if (!m) return asked === version;
  const a = version.split('.').map(Number), b = m[2].split('.').map(Number);
  let order = 0;
  for (let i = 0; i < b.length && !order; i++) order = Math.sign((a[i] ?? 0) - b[i]);
  return { '<': order < 0, '<=': order <= 0, '>': order > 0, '>=': order >= 0, '=': !order, undefined: !order }[m[1]];
};
const mismatch = (one, browser) => {
  if (one.browserName !== undefined && one.browserName !== browser.browserName) return `browserName ${one.browserName}`;
  if (one.browserVersion !== undefined && !fits(one.browserVersion, browser.browserVersion)) return `browserVersion ${one.browserVersion}`;
  if (one.platformName !== undefined && one.platformName !== browser.platformName) return `platformName ${one.platformName}`;
  // Certificates are always checked, and no proxy can leave loopback.
  if (one.acceptInsecureCerts) return 'acceptInsecureCerts is not supported';
  if (one.proxy && one.proxy.proxyType !== 'direct') return 'a proxy is not supported';
  return null;
};
const settle = (one, browser) => {
  const result = {
    ...browser, acceptInsecureCerts: false, pageLoadStrategy: one.pageLoadStrategy ?? 'normal', proxy: one.proxy ?? {}, setWindowRect: true,
    timeouts: { ...TIMEOUTS, ...one.timeouts }, strictFileInteractability: one.strictFileInteractability ?? false,
    unhandledPromptBehavior: one.unhandledPromptBehavior ?? 'dismiss and notify',
  };
  return result;
};

// What happens to a prompt that a command finds: closed how, and told of?
export const promptHandler = (behaviour, type) => {
  const name = type === 'beforeunload' ? 'beforeUnload' : type;
  const said = typeof behaviour === 'string' ? behaviour : behaviour[name] ?? behaviour.default ?? 'dismiss and notify';
  return { accept: said.startsWith('accept'), ignore: said === 'ignore', notify: said === 'ignore' || said.endsWith('notify') };
};
