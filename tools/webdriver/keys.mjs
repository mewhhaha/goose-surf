// The keys of a US keyboard, and the code points that WebDriver gives those
// that write nothing. https://w3c.github.io/webdriver/#keyboard-actions
const LEFT = 1, RIGHT = 2, PAD = 3;
const keys = new Map(), special = new Map();
const add = (key, code, number, location = 0) => ({ key, code, number, location });
for (let i = 0; i < 26; i++) {
  const upper = String.fromCharCode(65 + i), key = { code: `Key${upper}`, number: 65 + i, location: 0 };
  keys.set(upper.toLowerCase(), { ...key, key: upper.toLowerCase() });
  keys.set(upper, { ...key, key: upper, shift: true });
}
const pairs = (plain, shifted, codes, numbers) => codes.forEach((code, i) => {
  keys.set(plain[i], add(plain[i], code, numbers[i]));
  keys.set(shifted[i], { ...add(shifted[i], code, numbers[i]), shift: true });
});
pairs([...'1234567890'], [...'!@#$%^&*()'], [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map(n => `Digit${n}`), [49, 50, 51, 52, 53, 54, 55, 56, 57, 48]);
pairs([...'`-=[]\\;\',./'], [...'~_+{}|:"<>?'],
  ['Backquote', 'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon', 'Quote', 'Comma', 'Period', 'Slash'],
  [192, 189, 187, 219, 221, 220, 186, 222, 188, 190, 191]);
keys.set(' ', add(' ', 'Space', 32));
keys.set('\n', add('Enter', 'Enter', 13));
keys.set('\r', add('Enter', 'Enter', 13));
keys.set('\t', add('Tab', 'Tab', 9));

const name = (point, ...rest) => special.set(String.fromCharCode(point), add(...rest));
name(0xE000, 'Unidentified', '', 0);
name(0xE001, 'Cancel', '', 3);
name(0xE002, 'Help', 'Help', 6);
name(0xE003, 'Backspace', 'Backspace', 8);
name(0xE004, 'Tab', 'Tab', 9);
name(0xE005, 'Clear', '', 12);
name(0xE006, 'Enter', 'Enter', 13);
name(0xE007, 'Enter', 'NumpadEnter', 13, LEFT);
name(0xE008, 'Shift', 'ShiftLeft', 16, LEFT);
name(0xE009, 'Control', 'ControlLeft', 17, LEFT);
name(0xE00A, 'Alt', 'AltLeft', 18, LEFT);
name(0xE00B, 'Pause', 'Pause', 19);
name(0xE00C, 'Escape', 'Escape', 27);
name(0xE00D, ' ', 'Space', 32);
name(0xE00E, 'PageUp', 'PageUp', 33);
name(0xE00F, 'PageDown', 'PageDown', 34);
name(0xE010, 'End', 'End', 35);
name(0xE011, 'Home', 'Home', 36);
name(0xE012, 'ArrowLeft', 'ArrowLeft', 37);
name(0xE013, 'ArrowUp', 'ArrowUp', 38);
name(0xE014, 'ArrowRight', 'ArrowRight', 39);
name(0xE015, 'ArrowDown', 'ArrowDown', 40);
name(0xE016, 'Insert', 'Insert', 45);
name(0xE017, 'Delete', 'Delete', 46);
name(0xE018, ';', '', 186);
name(0xE019, '=', 'NumpadEqual', 187, PAD);
for (let i = 0; i < 10; i++) name(0xE01A + i, String(i), `Numpad${i}`, 96 + i, PAD);
name(0xE024, '*', 'NumpadMultiply', 106, PAD);
name(0xE025, '+', 'NumpadAdd', 107, PAD);
name(0xE026, ',', 'NumpadComma', 188, PAD);
name(0xE027, '-', 'NumpadSubtract', 109, PAD);
name(0xE028, '.', 'NumpadDecimal', 110, PAD);
name(0xE029, '/', 'NumpadDivide', 111, PAD);
for (let i = 1; i <= 12; i++) name(0xE030 + i, `F${i}`, `F${i}`, 111 + i);
name(0xE03D, 'Meta', 'MetaLeft', 91, LEFT);
name(0xE040, 'ZenkakuHankaku', '', 243);
name(0xE050, 'Shift', 'ShiftRight', 16, RIGHT);
name(0xE051, 'Control', 'ControlRight', 17, RIGHT);
name(0xE052, 'Alt', 'AltRight', 18, RIGHT);
name(0xE053, 'Meta', 'MetaRight', 91, RIGHT);
name(0xE054, 'PageUp', 'Numpad9', 33, PAD);
name(0xE055, 'PageDown', 'Numpad3', 34, PAD);
name(0xE056, 'End', 'Numpad1', 35, PAD);
name(0xE057, 'Home', 'Numpad7', 36, PAD);
name(0xE058, 'ArrowLeft', 'Numpad4', 37, PAD);
name(0xE059, 'ArrowUp', 'Numpad8', 38, PAD);
name(0xE05A, 'ArrowRight', 'Numpad6', 39, PAD);
name(0xE05B, 'ArrowDown', 'Numpad2', 40, PAD);
name(0xE05C, 'Insert', 'Numpad0', 45, PAD);
name(0xE05D, 'Delete', 'NumpadDecimal', 46, PAD);

export const NULL_KEY = '\uE000';
export const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
export const isModifier = key => Object.hasOwn(MODIFIERS, describe(key).key);
export const needsShift = key => !!keys.get(key)?.shift;
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const graphemes = text => [...segments.segment(text)].map(s => s.segment);
// What the raw key of an action, one grapheme, is on the keyboard.
export const describe = raw => special.get(raw) ?? keys.get(raw) ?? { key: raw, code: '', number: 0, location: 0 };
export const writes = (raw, pressed) => {
  const { key } = describe(raw);
  if (key === 'Enter') return '\r';
  if (special.has(raw) && [...key].length > 1 || key === 'Tab') return '';
  return pressed && /^[a-z]$/.test(key) ? key.toUpperCase() : key;
};
