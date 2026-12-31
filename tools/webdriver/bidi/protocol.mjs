// The messages of WebDriver BiDi: its errors, and readers for the parameters
// of its commands. A reader gives back what it read or throws.
// https://w3c.github.io/webdriver-bidi/#protocol
import { WebDriverError } from '../errors.mjs';

const CODES = new Set([
  'invalid argument', 'invalid selector', 'invalid session id', 'move target out of bounds', 'no such alert', 'no such client window',
  'no such element', 'no such frame', 'no such handle', 'no such history entry', 'no such intercept', 'no such network collector',
  'no such network data', 'no such node', 'no such request', 'no such screencast', 'no such script', 'no such storage partition', 'no such user context',
  'session not created', 'unable to capture screen', 'unable to close browser', 'unable to set cookie', 'unable to set file input',
  'unavailable network data', 'underspecified storage partition', 'unknown command', 'unknown error', 'unsupported operation',
]);

export class BidiError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}
export const fail = (code, message) => { throw new BidiError(code, message); };
export const invalid = message => new BidiError('invalid argument', message);
export const unsupported = message => new BidiError('unsupported operation', message);

// How an error of the driver is told to a client.
export const told = error => {
  const known = error instanceof BidiError || error instanceof WebDriverError && CODES.has(error.code);
  return { error: known ? error.code : 'unknown error', message: String(error?.message ?? error), stacktrace: '' };
};

const wrong = (name, what) => { throw invalid(`${name} is not ${what}`); };
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const any = value => value;
export const string = (value, name) => typeof value === 'string' ? value : wrong(name, 'a string');
export const boolean = (value, name) => typeof value === 'boolean' ? value : wrong(name, 'a boolean');
export const integer = (least = Number.MIN_SAFE_INTEGER, most = Number.MAX_SAFE_INTEGER) => (value, name) =>
  Number.isSafeInteger(value) && value >= least && value <= most ? value : wrong(name, `an integer from ${least} to ${most}`);
export const unsigned = integer(0);
export const number = (least = -Infinity, most = Infinity) => (value, name) =>
  typeof value === 'number' && Number.isFinite(value) && value >= least && value <= most ? value : wrong(name, `a number from ${least} to ${most}`);
export const one = (...values) => (value, name) => values.includes(value) ? value : wrong(name, `one of ${values.map(v => JSON.stringify(v)).join(', ')}`);
export const list = (read, least = 0) => (value, name) => {
  if (!Array.isArray(value) || value.length < least) wrong(name, least ? 'a list with an entry' : 'a list');
  return value.map((it, i) => read(it, `${name}[${i}]`));
};
export const nullable = read => (value, name) => value === null ? null : read(value, name);
// A key may be left out, but may not be null.
const optional = Symbol('optional');
export const maybe = (read, fallback) => Object.assign((value, name) => read(value, name), { [optional]: true, fallback });
export const object = shape => (value, name) => {
  if (!isObject(value)) wrong(name, 'an object');
  const result = {};
  for (const [key, read] of Object.entries(shape)) {
    if (value[key] !== undefined) result[key] = read(value[key], name === 'params' ? key : `${name}.${key}`);
    else if (!read[optional]) throw invalid(`${name === 'params' ? key : `${name}.${key}`} is missing`);
    else if (read.fallback !== undefined) result[key] = read.fallback;
  }
  return result;
};
// An object whose `key` says which of several shapes it has.
export const variant = (key, shapes) => (value, name) => {
  if (!isObject(value)) wrong(name, 'an object');
  if (typeof value[key] !== 'string' || !Object.hasOwn(shapes, value[key])) wrong(`${name}.${key}`, `one of ${Object.keys(shapes).join(', ')}`);
  return { [key]: value[key], ...object(shapes[value[key]])(value, name) };
};
// The contexts or user contexts that a command is for: one of them at most.
export const places = { contexts: maybe(list(string, 1)), userContexts: maybe(list(string, 1)) };
export const either = params => {
  if (params.contexts && params.userContexts) throw invalid('contexts and userContexts exclude each other');
  return params;
};
