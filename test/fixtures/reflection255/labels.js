const reflecting = location.pathname === '/reflect/card.html';
marker(reflecting ? 'reflect-start' : 'plain-start');
let checks = 0;
function roundTrip(key, attribute) {
  const label = document.createElement('template');
  let plain = null;
  function check(expected) {
    const stored = reflecting ? label.getAttribute(attribute) : plain;
    const property = reflecting ? label[key] : (plain ?? '');
    if (stored !== expected || property !== (expected ?? '')) {
      marker('wrong-' + key);
      throw new Error('Unexpected label');
    }
    checks++;
  }
  check(null);
  const values = ['Ready', '', '5%', '+100', ' .5 ', 7, 1.5, true];
  for (const value of values) {
    if (reflecting) label.setAttribute(attribute, value);
    else plain = String(value);
    check(String(value));
  }
  marker('attribute-' + key);
  for (const value of values) {
    if (reflecting) label[key] = value;
    else plain = String(value);
    check(String(value));
  }
  if (reflecting) label.removeAttribute(attribute);
  else plain = null;
  check(null);
  marker('property-' + key);
}
roundTrip('title', 'title');
roundTrip('htmlFor', 'for');
marker('checks-' + checks);
marker('script-end');
