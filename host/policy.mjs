// Who may show a document in a frame, by the policies that it came with.
// Everything else that policies say is up to the page itself.
const matches = (source, origin, self) => {
  let u;
  try { u = new URL(origin); } catch { return false; }
  const own = self.protocol;
  const fits = (asked, scheme) => asked === scheme || (asked === 'http:' && scheme === 'https:');
  if (source === '*') return /^https?:$/.test(u.protocol);
  if (source.toLowerCase() === "'self'") return u.origin === self.origin || (u.hostname === self.hostname && fits(own, u.protocol) && !u.port && !self.port);
  if (/^[a-z][a-z0-9+.-]*:$/i.test(source)) return fits(source.toLowerCase(), u.protocol);
  const m = /^(?:([a-z][a-z0-9+.-]*:)\/\/)?(\*|(?:\*\.)?[^/:'*]+|\[[0-9a-f:.]+\])(?::(\d+|\*))?(?:\/.*)?$/i.exec(source);
  if (!m) return false;
  const [, scheme, host, port] = m, name = host.toLowerCase();
  if (!fits(scheme ? scheme.toLowerCase() : own, u.protocol)) return false;
  if (name !== '*' && (name.startsWith('*.') ? !u.hostname.endsWith(name.slice(1)) : u.hostname !== name)) return false;
  const usual = u.protocol === 'https:' ? '443' : '80', there = u.port || usual;
  return port === '*' || (port ? port === there || (port === '80' && there === '443') : there === usual);
};
const directive = (text, name) => {
  for (const part of text.split(';')) {
    const [key, ...list] = part.trim().split(/[\t\n\f\r ]+/);
    if (key.toLowerCase() === name) return list;
  }
  return null;
};
export const ancestorsAllowed = (policies, url, frame) => {
  const self = new URL(url);
  for (const { text, report } of policies) {
    if (report) continue;
    for (const one of text.split(',')) {
      const list = directive(one, 'frame-ancestors');
      if (!list) continue;
      for (let f = frame.parent; f; f = f.parent) if (!list.some(s => matches(s, f.origin, self))) return false;
    }
  }
  return true;
};
