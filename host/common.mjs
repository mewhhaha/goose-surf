import { randomBytes } from 'node:crypto';

export const newId = () => randomBytes(16).toString('hex').toUpperCase();
export const now = () => performance.now() / 1000;
// What a page sent as text with a byte in each letter. Its process may have been
// taken over, and Buffer.from() makes room for any object that names a length.
export const bytesOf = text => {
  if (text instanceof Buffer) return text;
  if (typeof text !== 'string') throw new TypeError('Bytes must be text');
  return Buffer.from(text, 'latin1');
};
export const safeDecode = s => { try { return decodeURIComponent(s); } catch { return s; } };
// The empty document, with whatever its address says besides.
export const isBlank = url => /^about:blank(?:[?#]|$)/.test(url);
// https://w3c.github.io/webappsec-secure-contexts/#is-url-trustworthy
export const trustworthy = url =>
  /^(?:https|file|data|blob|about):|^http:\/\/(?:(?:[^/:]+\.)?localhost\.?|127(?:\.\d+){3}|\[::1\])(?:[:/]|$)/.test(url.replace(/^blob:(?=http)/, ''));
