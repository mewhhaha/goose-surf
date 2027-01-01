// Pictures of a page and what is asked of a printer.
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { invalid } from './errors.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
// The browser packs the same pixels in several ways, and a client may tell
// two pictures apart by their bytes: pack each of them in one way.
export const repack = data => {
  const png = Buffer.from(data, 'base64'), out = [png.subarray(0, 8)], pixels = [];
  const chunk = (type, body) => {
    const part = Buffer.alloc(12 + body.length);
    part.writeUInt32BE(body.length);
    part.write(type, 4, 'latin1');
    body.copy(part, 8);
    part.writeUInt32BE(crc32(part.subarray(4, 8 + body.length)), 8 + body.length);
    out.push(part);
  };
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IDAT') pixels.push(body);
    else { if (type === 'IEND') chunk('IDAT', deflateSync(inflateSync(Buffer.concat(pixels)))); chunk(type, body); }
    at += 12 + length;
  }
  return Buffer.concat(out).toString('base64');
};

const CM = 1 / 2.54;
const measure = (value, name, fallback, least = 0) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < least) throw invalid(`${name} is not a number in its range`);
  return value;
};
const pageRanges = list => list.map(range => {
  if (Number.isInteger(range) && range >= 0) return String(range);
  const m = typeof range === 'string' && /^\s*(\d*)\s*(-?)\s*(\d*)\s*$/.exec(range);
  if (!m || !m[1] && !m[3] || !m[2] && m[3] || m[1] && m[3] && Number(m[1]) > Number(m[3])) throw invalid(`${JSON.stringify(range)} is not a range of pages`);
  return `${m[1]}${m[2]}${m[3]}`;
}).join(',');
// The parameters of Print Page, in centimetres, as those of Page.printToPDF.
export const printing = body => {
  const { orientation = 'portrait', scale, background = false, page = {}, margin = {}, shrinkToFit = true, pageRanges: ranges = [] } = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null));
  if (!['portrait', 'landscape'].includes(orientation)) throw invalid('orientation is not portrait or landscape');
  if (scale !== undefined && !(typeof scale === 'number' && scale >= 0.1 && scale <= 2)) throw invalid('scale is not from 0.1 to 2');
  if (typeof background !== 'boolean') throw invalid('background is not a boolean');
  if (!isObject(page) || !isObject(margin)) throw invalid('page or margin is not an object');
  if (typeof shrinkToFit !== 'boolean') throw invalid('shrinkToFit is not a boolean');
  if (!Array.isArray(ranges)) throw invalid('pageRanges is not a list');
  const least = 2.54 / 72, near = 1e-9;
  return {
    landscape: orientation === 'landscape', scale: scale ?? 1, printBackground: background, preferCSSPageSize: !shrinkToFit && page.width === undefined && page.height === undefined,
    paperWidth: measure(page.width, 'the width', 21.59, least - near) * CM, paperHeight: measure(page.height, 'the height', 27.94, least - near) * CM,
    marginTop: measure(margin.top, 'the top margin', 1) * CM, marginBottom: measure(margin.bottom, 'the bottom margin', 1) * CM,
    marginLeft: measure(margin.left, 'the left margin', 1) * CM, marginRight: measure(margin.right, 'the right margin', 1) * CM,
    pageRanges: pageRanges(ranges), shrinkToFit,
  };
};
