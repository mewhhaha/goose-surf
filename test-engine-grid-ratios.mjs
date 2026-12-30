import { compareLayout } from './tools/compare-layout.mjs';

// The grid keeps its intrinsic height even if resolving a percentage
// against the new column width makes an automatic row overflow it.
const cases = new Map();
function add(item, width, height, ratio, row, constraint = '') {
  const name = [item, width, height, ratio, row, constraint].join('/');
  cases.set(name, `<!doctype html><style>
    body { margin:0 }
    main { display:grid; width:48px; grid-template-rows:${row}; background:orange; ${constraint} }
    main > * { width:${width}%; height:${height}%; background:green; ${item === 'div' ? 'aspect-ratio:' + ratio : ''} }
  </style><main><${item} width="200" height="${200 / ratio}"></${item}></main>`);
}

for (const ratio of [1, 2]) {
  for (const height of [50, 100, 150]) {
    for (const width of [50, 100, 150, 200]) {
      for (const row of ['auto', '60px']) {
        for (const item of ['canvas', 'div']) add(item, width, height, ratio, row);
      }
    }
    for (const width of [100, 200]) {
      for (const row of ['auto', '1fr', 'min-content', 'max-content']) {
        for (const constraint of ['', 'height:60px', 'height:180px', 'min-height:180px', 'max-height:30px']) {
          add('div', width, height, ratio, row, constraint);
        }
      }
    }
  }
}

await compareLayout([...cases], {width:320, height:320}, `[...document.body.querySelectorAll('*')].map(e => {
  const b = e.getBoundingClientRect(), s = getComputedStyle(e);
  return [b.x, b.y, b.width, b.height, s.gridTemplateColumns, s.gridTemplateRows];
})`);
console.log(`${cases.size} percentage Grid layouts match Chromium`);

// A sticky sibling triggers a second placement. Measuring the grid's width
// again can change an item's height while leaving its child the right size.
// Also exercise pages that cannot retain layout across changes.
const positioned = [];
for (const mode of ['horizontal-tb', 'vertical-rl', 'vertical-lr']) {
  for (const sibling of ['static', 'sticky']) {
    positioned.push([mode + ' ' + sibling, `<!doctype html><style>body{color:transparent}</style>
      <div><div id=g style="writing-mode:${mode};display:grid;position:absolute;width:max-content;height:40px"><div
      id=a style="height:50%"><div id=b style="height:50%">some words of text</div></div></div><div
      style="position:${sibling}"></div></div>`]);
  }
}
for (const [position, extra] of [['absolute', ''], ['fixed', '<div style="columns:2">x</div>']]) {
  positioned.push(['nested ratio ' + position, `<!doctype html><style>body{margin:0;font:14px/18px Arial;color:transparent}</style>
    <div id=g style="display:grid;position:${position};min-width:40%"><span id=a
    style="display:grid;aspect-ratio:2/1"><p id=b
    style="margin:0;display:inline-flex;width:max-content;height:50%">seven nine</p></span></div><div
    style="position:sticky"></div>${extra}`]);
}

await compareLayout(positioned, {width:640, height:480}, `(() => {
  const [g, a, b] = ['g', 'a', 'b'].map(id => document.getElementById(id));
  const ratio = !!g.style.minWidth;
  const read = () => [g.offsetWidth, g.offsetHeight, a.offsetWidth, a.offsetHeight, b.offsetHeight];
  const sizes = ratio ? [60, 40, 50, 40] : [24, 32, 40, 80, 40];
  return [read(), ...sizes.map(n => {
    if (ratio) g.style.minWidth = n + '%';
    else g.style.height = n + 'px';
    return read();
  })];
})()`);
console.log(`${positioned.length} positioned Grid layouts match Chromium after remeasurement`);
