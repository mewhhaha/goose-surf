// The encoding of an old page that doesn't name one, from the letters that
// its bytes would be in each. Windows-1252 unless something else is far
// more likely.
import { decoderFor } from './decoders.mjs';

const textIn = (name, bytes) => (decoderFor(name) ?? new TextDecoder(name)).decode(bytes);
// How often the letters outside ASCII come in a language: '35ab 8c' is 35
// for a and for b, and 8 for c.
const language = text => {
  const each = new Map();
  let all = 0;
  for (const [, n, letters] of text.matchAll(/([\d.]+)([^\s\d]+)/g)) for (const c of letters) { each.set(c, +n); all += +n; }
  for (const [c, n] of each) each.set(c, -Math.log2(n / all));
  return each;
};
const RUSSIAN = language('110о 85е 80а 74и 67н 63т 55с 47р 45в 44л 35к 32м 30д 28п 26у 20я 19ы 17ьгз 16б 14ч 12й 10х 9ж 7ш 6ю 5ц 4щ 3эф .4ъё');
const UKRAINIAN = language('94о 72а 65н 61и 57і 55т 52в 45ер 41с 40к 36л 34уд 31м 29п 21яз 18ь 17б 16г 14йч 12хц 9ж 8шю 6їщ 5є 3ф .1ґ');
const GREEK = language('90ο 83α 79ι 75τ 70εν 49σ 45ςρη 40κπ 34υμ 28λ 25ό 22ίά 18έήγδ 16ω 12χθ 9φώύ 8β 5ξ 4ζ 2ψ .1ϊϋΐΰ');
const HEBREW = language('110י 100והא 70לר 55תבשמ 34נ 28עכ 25דםח 20פק 15ןס 13גזצט 8ך 4ף 2ץ 1ְֱֲֳִֵֶַָֹֻּֿׁׂװױײ');
const ARABIC = language('130ا 115ل 80ي 65م 60ون 45رتب 35ةعدس 28ف 25هكقأ 20حج 13شصى 10خإطض 7ذثز 5ءغئ 3ظآؤ 1ًٌٍَُِّْ 1پچژگک');
const WESTERN = ['60é 12èà 5êç 2ùôîû 1âëœï', '35ü 30ä 17öß', '30ó 24íá 16é 10ñ 6ú .5ü', '22ã 17ç 13áí 10é 7óê 5õ 3âà 4ú 1ôü', '30èà 15ò 10ìù 5é', '50ä 25åö 2é',
  '35åø 25æ 3é', '35ð 17á 15í 12þ 9ó 8ö æ 6éú 2ý', '50ëé 15ï 5öü', '35äõ 25ü 8ö', '30à 15èéó 10íòúç 5ïü'].map(language);
const CENTRAL = ['35ł 23ęą 17óż 13ś 8ć 4ń 1ź', '23í 20á 13ě 12é 10ř 9čž 8šý 5ů 2ú .7ň .4ťó .3ď', '20á 15í 10čéž 8šýúľ 4ť 3ô 2ňó 1äďĺŕ', '30á 28é 8öóő 5üí 2úű', '35ă 12îâ 10şţ',
  '25čš 15ž 12ć 6đ'].map(language);
const TURKISH = [language('37ı 14ü 13ş 8çğ 7ö 3İ .3âî')], BALTIC = ['25ė 20š 18ų 13ž 10į 9ą 6ūč 3ę', '40ā 18ī 14ē 9š 8ū 5ņ 4ļ 3ž 2čķ 1.5ģ'].map(language);
const VIETNAMESE = [language('25đ 20ư 18ộ 15ơôâêă 12àá 6ãíìóòúùéèý 40\u0300\u0301\u0303\u0309\u0323')];
const LATIN = new Set([CENTRAL, TURKISH, BALTIC, VIETNAMESE]);
// Of two that fit equally well the first is taken.
const SINGLE = [['windows-1251', [RUSSIAN, UKRAINIAN]], ['KOI8-R', [RUSSIAN]], ['KOI8-U', [UKRAINIAN]], ['IBM866', [RUSSIAN]], ['ISO-8859-5', [RUSSIAN, UKRAINIAN]],
  ['ISO-8859-7', [GREEK]], ['windows-1253', [GREEK]], ['windows-1255', [HEBREW]], ['windows-1256', [ARABIC]], ['ISO-8859-6', [ARABIC]],
  ['windows-1250', CENTRAL], ['ISO-8859-2', CENTRAL], ['windows-1254', TURKISH], ['windows-1257', BALTIC], ['windows-1258', VIETNAMESE]];
const SIGNS = /[\xa0©®°·«»ºª€£§№’‘“”„–—…•™¿¡]/;
const NEVER = 12, PRIOR = 12;
// How unlikely a text is in a language, in bits. Letters of the Latin
// alphabet are few between plain ones, others keep to themselves.
const surprise = (text, letters, latin) => {
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c < '\x80') continue;
    const before = text[i - 1] ?? ' ', after = text[i + 1] ?? ' ', low = c.toLowerCase();
    if (SIGNS.test(c)) { bits += c !== '’' && /\p{L}/u.test(before) && /\p{L}/u.test(after) ? NEVER : 3; continue; }
    if (!letters.has(low) && !letters.has(c)) { bits += NEVER; continue; }
    bits += letters.get(c) ?? letters.get(low);
    if (c !== low && !letters.has(c)) bits += before !== before.toLowerCase() ? 2 : /\p{L}/u.test(before) ? NEVER : 4;
    if (latin) { if (before >= '\x80' && /\p{L}/u.test(before)) bits += 3; }
    else bits += (/[a-z]/i.test(before) ? 6 : 0) + (/[a-z]/i.test(after) ? 6 : 0);
  }
  return bits;
};
// Thai signs above and below stand on a letter, which other texts break soon.
const isThai = b => {
  let marks = 0, all = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i], p = i ? b[i - 1] : 0;
    if (c < 0x80 || c === 0xa0 || c === 0x85 || (c > 0x90 && c < 0x98)) continue;
    if (c < 0xa1 || (c > 0xda && c < 0xdf) || c > 0xfb) return false;
    all++;
    const vowel = c === 0xd1 || (c > 0xd3 && c < 0xdb), tone = c > 0xe6 && c < 0xef;
    if (!vowel && !tone) continue;
    marks++;
    if (!(p > 0xa0 && p < 0xcf) && !(tone && (p === 0xd1 || (p > 0xd3 && p < 0xdb)))) return false;
  }
  return marks > 1 && all > 5;
};
// Texts of two bytes a character: what the two say, 0 when they can't be
// together. Characters in daily use have a region of their own in each.
const high = t => t > 0xa0 && t < 0xff, both = t => (t > 0x3f && t < 0x7f) || high(t), wide = t => t > 0x3f && t < 0xfd && t !== 0x7f;
const DOUBLE = [
  ['EUC-JP', (a, t) => (a < 0xa1 || a > 0xfe ? (a === 0x8e && high(t) ? -0.3 : 0) : !high(t) ? 0 : a === 0xa4 ? 2 : a === 0xa5 ? 1.5 : a < 0xa4 ? 0.3 : a > 0xaf && a < 0xd0 ? 0.6 : -1)],
  ['Shift_JIS', (a, t) => (a > 0xa0 && a < 0xe0 ? null : !(a > 0x80 && a < 0xfd) || a === 0xa0 || !wide(t) ? 0 : a === 0x82 && t > 0x9e && t < 0xf2 ? 2 : a === 0x83 && t < 0x97 ? 1.5 : a < 0x82 ? 0.3 : a > 0x87 && a < 0x98 ? 0.6 : -1)],
  ['EUC-KR', (a, t) => (a < 0x81 || a > 0xfe || !(high(t) || (t > 0x40 && t < 0x5b) || (t > 0x60 && t < 0x7b) || (t > 0x80 && t < 0xa1)) ? 0 : !high(t) || a < 0xa1 ? -1 : a > 0xaf && a < 0xc9 ? 1 : a < 0xa4 ? 0.3 : -1)],
  ['GBK', (a, t) => (a < 0x81 || a > 0xfe || t < 0x40 || t === 0x7f || t === 0xff ? 0 : !high(t) || a < 0xa1 ? -1 : a > 0xaf && a < 0xd8 ? 0.98 : a < 0xa4 ? 0.3 : -1)],
  ['Big5', (a, t) => (a < 0xa1 || a > 0xf9 || !both(t) ? 0 : a > 0xa3 && a < 0xc7 ? 0.97 : a < 0xa4 ? 0.3 : -1)],
];
const doubleScore = (b, pair) => {
  const seen = new Set();
  let sum = 0, n = 0, plain = 0;
  for (let i = 0; i < b.length; i++) {
    const a = b[i];
    if (a < 0x80) continue;
    const s = pair(a, b[i + 1] ?? 0);
    n++;
    if (s === null) { sum -= 0.3; continue; }
    if (!s) return i + 1 < b.length ? -1 : sum / n;
    sum += s;
    if (b[i + 1] < 0x80) plain++;
    seen.add(a << 8 | b[++i]);
  }
  return seen.size > 2 && plain < n * 0.7 ? sum / n : -1;
};
// Hebrew that was stored as it looks has the last letters of words first.
const isBackwards = text => (text.match(/(?<!\p{L})[ךםןףץ]\p{L}/gu)?.length ?? 0) > (text.match(/\p{L}[ךםןףץ](?!\p{L})/gu)?.length ?? 0);

export const guessEncoding = bytes => {
  // The words with bytes above ASCII, up to a thousand of these.
  const all = bytes.toString('latin1'), odd = /[\x80-\xff]/g;
  let text = '', count = 0;
  for (let m, from = 0; count < 1000 && (m = odd.exec(all));) {
    let a = m.index, z = a;
    while (a > from && all.charCodeAt(a - 1) > 0x40) a--;
    for (let c, was = 0; z < all.length && ((c = all.charCodeAt(z)) > 0x40 || was > 0x7f); z++) { if (c > 0x7f) count++; was = c; }
    text += all.slice(a, z) + ' ';
    odd.lastIndex = from = z;
  }
  if (!count) return null;
  // UTF-8 that isn't declared stays what it looks like, as in Chromium.
  if (!/[\x80-\xff]/.test(text.replace(/[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2}|[\xf0-\xf4][\x80-\xbf]{3}|[\xc2-\xf4][\x80-\xbf]{0,2} $/g, ''))) return null;
  const words = Buffer.from(text, 'latin1'), b = Array.from(text, c => c.charCodeAt(0));
  let best = null, most = isThai(b) ? 0.9 : 0.5;
  if (most > 0.5) best = 'windows-874';
  for (const [name, pair] of DOUBLE) { const s = doubleScore(b, pair); if (s > most) { most = s; best = name; } }
  if (best) return best;
  let least = Infinity;
  const western = textIn('windows-1252', words);
  for (const l of WESTERN) least = Math.min(least, surprise(western, l, true));
  least -= PRIOR;
  for (const [name, languages] of SINGLE) {
    const read = textIn(name, words);
    const latin = LATIN.has(languages);
    for (const l of languages) { const s = surprise(read, l, latin); if (s < least) { least = s; best = name; } }
  }
  return best === 'windows-1255' && isBackwards(textIn(best, words)) ? 'ISO-8859-8' : best;
};
