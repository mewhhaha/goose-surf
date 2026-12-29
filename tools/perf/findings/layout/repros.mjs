// Small pages for run.mjs. `lib` runs in the page first. `setup` builds a page
// of size n. Either `first` (the setup itself is timed, layout included),
// `run(i)` (timed `times` times, per change), `frame(i)` (as run, and then the
// work of the next frame is timed) or `resize` (the window gets narrower).
export const lib = `
  let seed = 7;
  const R = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, (seed >> 8) % n);
  const words = 'the quick brown fox jumps over a lazy dog and then runs far away from green hills down to the open sea'.split(' ');
  const P = n => Array.from({ length: n }, () => words[R(words.length)]).join(' ');
  const rep = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
  const css = text => { const s = document.createElement('style'); s.textContent = text; document.head.append(s); };
  const flush = () => document.body.offsetHeight;
`;
const chat = `n => {
  css('body{margin:0;font:14px Arial}.app{display:flex;height:100vh}aside{width:220px}main{flex:1;display:flex;flex-direction:column;min-width:0}.list{flex:1;overflow:auto}.msg{display:flex;gap:8px;padding:6px 10px}.av{width:32px;height:32px;flex:none}.txt{flex:1;min-width:0}');
  window.msg = () => '<div class=msg><div class=av></div><div class=txt><b>' + P(1) + '</b> <small>12:0' + R(9) + '</small><div>' + P(4 + R(25)) + '</div></div></div>';
  document.body.innerHTML = '<div class=app><aside>' + rep(20, () => '<p>' + P(2) + '</p>') + '</aside><main><div class=list>' + rep(n, msg) + '</div><div id=draft>x</div></main></div>';
}`;
const article = `n => {
  css('body{font:16px/1.5 Arial;max-width:700px;margin:auto}');
  document.body.innerHTML = rep(n, i => i % 8 ? '<p>' + P(30) + ' <a href=#>' + P(2) + '</a> ' + P(20) + ' <em>' + P(3) + '</em>.</p>' : '<h2>' + P(5) + '</h2>');
}`;
const table = `n => {
  css('body{font:13px Arial}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:4px 8px}');
  document.body.innerHTML = '<table><thead><tr>' + rep(6, i => '<th>Col ' + i + '</th>') + '</tr></thead><tbody>' + rep(n, i => '<tr><td>' + i + '</td><td>' + P(3) + '</td><td>' + P(6) + '</td><td>' + R(9999) + '</td><td>' + P(2) + '</td><td>ok</td></tr>') + '</tbody></table>';
}`;
const rows = (sticky, scroller) => `n => {
  css('body{margin:0;font:14px Arial}h4{${sticky ? 'position:sticky;top:0;' : ''}background:#fff;margin:0;padding:4px}.r{padding:4px 8px}${scroller ? '#l{height:600px;overflow:auto}' : ''}');
  document.body.innerHTML = '<div id=l>' + rep(n / 20, i => '<section><h4>Group ' + i + '</h4>' + rep(20, () => '<div class=r>' + P(5) + '</div>') + '</section>') + '</div>';
}`;
const read = `document.querySelector('h4').getBoundingClientRect()`;
const skipped = `n => {
  css('body{font:14px Arial}section{content-visibility:auto;contain-intrinsic-size:auto 200px}');
  document.body.innerHTML = rep(n, () => '<section><h3>' + P(3) + '</h3><p>' + P(40) + '</p><p>' + P(40) + '</p></section>');
}`;
// As in Tailwind 2: 1,548 rules of space-x-*, space-y-* and divide-*, in all their variants.
const cards = between => `n => {
  let sheet = 'body{margin:0;font:14px Arial}.card{padding:8px}.flex{display:flex}';
  for (let i = 0; i < 1548; i++) sheet += '.space-' + i + '${between}{margin-left:' + i % 9 + 'px}';
  css(sheet);
  document.body.innerHTML = rep(n, () => '<div class=card><h3>' + P(3) + '</h3><p>' + P(12) + '</p><div class="flex space-2"><a href=#>' + P(1) + '</a><a href=#>' + P(1) + '</a><button>' + P(1) + '</button></div></div>');
}`;
export const cases = {
  // 1. nothing is kept when flex, grid or tables are on the page
  'chat-type': { sizes: [250, 500, 1000], times: 20, setup: chat, run: `i => { draft.textContent = 'typing ' + i; flush(); }` },
  'chat-append': { sizes: [250, 500, 1000], times: 20, setup: chat, run: `i => { document.querySelector('.list').insertAdjacentHTML('beforeend', msg()); flush(); }` },
  accordion: { sizes: [250, 500, 1000], times: 10, setup: `n => {
    css('body{font:14px Arial}.head{display:flex;justify-content:space-between}.body{display:none}.open .body{display:block}');
    document.body.innerHTML = rep(n, () => '<div class=item><div class=head><b>' + P(4) + '</b><i>+</i></div><p>' + P(40) + '</p><div class=body>' + P(30) + '</div></div>');
  }`, run: `i => { document.querySelectorAll('.item')[i].classList.toggle('open'); flush(); }` },
  'card-text': { sizes: [250, 500, 1000], times: 10, setup: `n => {
    css('body{font:14px Arial}.g{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}.c{display:flex;flex-direction:column;padding:10px}.f{display:flex;justify-content:space-between;margin-top:auto}');
    document.body.innerHTML = '<div class=g>' + rep(n, () => '<div class=c><h3>' + P(3) + '</h3><p>' + P(15) + '</p><div class=f><span>' + P(1) + '</span><button>' + P(1) + '</button></div></div>') + '</div>';
  }`, run: `i => { document.querySelectorAll('.c span')[i].textContent = 'n' + i; flush(); }` },
  // 2. skipped contents are laid out all the same
  'skip-scroll': { sizes: [500, 1000, 2000], times: 10, setup: skipped, frame: `i => { scrollTo(0, 300 + i * 300); }` },
  'skip-first': { sizes: [500, 1000, 2000], first: true, setup: skipped },
  // 3. rules for all but the first child, as Tailwind's space-x-*
  'space-rules': { sizes: [250, 500, 1000], first: true, setup: cards(' > :not([hidden]) ~ :not([hidden])') },
  'space-rules-class': { sizes: [250, 500, 1000], first: true, setup: cards(' > .item ~ .item') },
  // 4. items that find their own place in a grid
  'grid-place': { sizes: [3000, 6000, 12000], first: true, setup: `n => {
    css('body{font:13px Arial}.t{display:grid;grid-template-columns:auto auto 1fr auto auto auto}.t>div{padding:4px 8px}');
    document.body.innerHTML = '<div class=t>' + rep(n, i => '<div>' + (i % 6 == 2 ? P(5) : P(1)) + '</div>') + '</div>';
  }` },
  // 5. a style pass over the whole page forgets all layout
  'sheet-add': { sizes: [500, 1000, 2000], times: 5, setup: article, run: `i => { css('.nothing' + i + '{color:red}'); flush(); }` },
  'media-resize': { sizes: [500, 1000, 2000], resize: true, setup: article },
  // 6. sticky boxes and scrolling
  'sticky-page': { sizes: [1000, 2000, 4000], times: 20, setup: rows(true, false), run: `i => { scrollTo(0, 50 + i * 50); ${read}; }` },
  'plain-page': { sizes: [1000, 2000, 4000], times: 20, setup: rows(false, false), run: `i => { scrollTo(0, 50 + i * 50); ${read}; }` },
  'sticky-list': { sizes: [1000, 2000, 4000], times: 20, setup: rows(true, true), run: `i => { l.scrollTop = 50 + i * 50; ${read}; }` },
  'plain-list': { sizes: [1000, 2000, 4000], times: 20, setup: rows(false, true), run: `i => { l.scrollTop = 50 + i * 50; ${read}; }` },
  'sticky-table': { sizes: [500, 1000, 2000], times: 20, setup: `n => { (${table})(n); css('th{position:sticky;top:0;background:#fff}'); }`, run: `i => { scrollTo(0, 50 + i * 50); document.querySelector('th').getBoundingClientRect(); }` },
  // 7. tables
  'table-cell': { sizes: [500, 1000, 2000], times: 10, setup: table, run: `i => { document.querySelectorAll('td')[i * 6 + 3].textContent = 1000 + i; flush(); }` },
  'table-first': { sizes: [500, 1000, 2000], first: true, setup: table },
  // 8. :has() with something that changes below it
  'has-toggle': { sizes: [500, 1000, 2000], times: 10, setup: `n => {
    css('.row{padding:4px}form:has(.err) .msg{color:red}');
    document.body.innerHTML = '<form><div class=msg>m</div>' + rep(n, () => '<div class=row><label><input type=checkbox> ' + P(4) + '</label></div>') + '</form>';
  }`, run: `i => { document.querySelectorAll('.row')[i].classList.toggle('err'); getComputedStyle(document.querySelector('.msg')).color; }` },
  'has-not': { sizes: [500, 1000, 2000], times: 10, setup: `n => {
    css('.row{padding:4px}.err .msg{color:red}');
    document.body.innerHTML = '<form><div class=msg>m</div>' + rep(n, () => '<div class=row><label><input type=checkbox> ' + P(4) + '</label></div>') + '</form>';
  }`, run: `i => { document.querySelectorAll('.row')[i].classList.toggle('err'); getComputedStyle(document.querySelector('.msg')).color; }` },
};
