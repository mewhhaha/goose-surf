// The log module: what pages and workers write to the console, and the
// exceptions that nothing in them catches.
// https://w3c.github.io/webdriver-bidi/#module-log
import { depths, plainly, remote } from './values.mjs';

const METHODS = { warning: 'warn', startGroup: 'group', startGroupCollapsed: 'groupCollapsed', endGroup: 'groupEnd' };
const LEVELS = { error: 'error', assert: 'error', debug: 'debug', trace: 'debug', warn: 'warn' };
// How many entries are kept for a client that subscribes later.
const KEPT = 1000;

const text = ({ type, value }) => {
  switch (type) {
    case 'string': return value;
    case 'number': case 'boolean': return String(value);
    case 'bigint': return `${value}n`;
    case 'regexp': return `/${value.pattern}/${value.flags ?? ''}`;
    case 'date': return new Date(value).toString();
    case 'array': case 'object': case 'map': case 'set': return `${type[0].toUpperCase()}${type.slice(1)}(${value?.length ?? ''})`;
    default: return type;
  }
};
const SPECIFIERS = {
  s: text, o: text, O: text, c: () => '',
  d: it => String(Math.trunc(Number(it.value))), i: it => String(Math.trunc(Number(it.value))), f: it => String(Number(it.value)),
};
const format = ([first, ...rest]) => {
  if (!first) return '';
  if (first.type !== 'string') return [first, ...rest].map(text).join(' ');
  const said = first.value.replace(/%([sdifoOc%])/g, (whole, kind) => kind === '%' ? '%' : rest.length ? SPECIFIERS[kind](rest.shift()) : whole);
  return [said, ...rest.map(text)].join(' ');
};
const argument = ({ objectId, unserializableValue, value }) => objectId ? { objectId } : unserializableValue ? { unserializableValue } : value === undefined ? {} : { value };

export class LogModule {
  constructor(bidi) { this.bidi = bidi; }
  heard(tab, method, p) {
    if (method === 'Runtime.consoleAPICalled') this.#hear(tab, tab.realms.get(p.executionContextId), p, realm => this.#console(realm, p));
    else if (method === 'Runtime.exceptionThrown') this.#hear(tab, tab.realms.get(p.exceptionDetails.executionContextId), p, () => this.#thrown(p));
  }
  heardWorker(worker, method, p) {
    if (method === 'Runtime.consoleAPICalled') this.#hear(worker.tab, worker.realms.get(p.executionContextId), p, realm => this.#console(realm, p));
    else if (method === 'Runtime.exceptionThrown') this.#hear(worker.tab, worker.realms.get(p.exceptionDetails.executionContextId), p, () => this.#thrown(p));
  }
  // The values of an entry have to be asked for. Entries are told of in the
  // order that they were made all the same.
  #hear(tab, realm, p, read) {
    if (!realm) return;
    const reading = read(realm).catch(() => null);
    const told = tab.logging = (tab.logging ?? Promise.resolve()).then(() => reading).then(entry => {
      if (tab.logging === told) tab.logging = null;
      if (!entry) return;
      const source = { realm: realm.id, ...realm.frame && { context: realm.frame.id, userContext: tab.userContext } };
      const event = { ...entry, source, timestamp: Math.round(p.timestamp) };
      if (this.bidi.emit('log.entryAdded', event, tab)) return;
      (tab.logged ??= []).push(event);
      if (tab.logged.length > KEPT) tab.logged.shift();
    });
  }
  existing(tab) { for (const event of tab.logged?.splice(0) ?? []) this.bidi.emit('log.entryAdded', event, tab); }
  #stack(trace) {
    return trace && { stackTrace: { callFrames: trace.callFrames.map(({ functionName, lineNumber, columnNumber, url }) => ({ functionName, lineNumber, columnNumber, url })) } };
  }
  async #console(realm, { type, args, stackTrace }) {
    // Clearing the console and beginning a timer are no messages.
    if (type === 'clear') return null;
    const { result } = await realm.at.send('Runtime.callFunctionOn', {
      functionDeclaration: '(...args) => args', executionContextId: realm.context, arguments: args.map(argument), serializationOptions: depths({ ...plainly, maxObjectDepth: null }),
    });
    const values = remote(result.deepSerializedValue).value, method = METHODS[type] ?? type;
    return { type: 'console', method, level: LEVELS[method] ?? 'info', text: format(values), args: values, ...this.#stack(stackTrace) };
  }
  async #thrown({ exceptionDetails: details }) {
    const { text, exception, stackTrace } = details;
    return { type: 'javascript', level: 'error', text: exception?.description?.split('\n')[0] ?? (exception && 'value' in exception ? String(exception.value) : text), ...this.#stack(stackTrace) };
  }
}
