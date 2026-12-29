// Moving and extending the selection by words: a step looks only at the text
// around it, and must end where it did when it read the whole page. KS_HOST
// names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');

  // Steps from the start of the first text of #a, or back from the end of the last
  // text of #z, until nothing moves. Each is where the focus is: text before | after.
  const walk = (html, way, start) => page.evaluate(([html, way, start]) => {
    document.body.innerHTML = html;
    for (const t of document.querySelectorAll('template[shadow]')) {
      t.parentNode.attachShadow({mode: 'open'}).append(t.content);
      t.remove();
    }
    const find = (root, id) => root.getElementById(id) || [...root.querySelectorAll('*')].reduce((e, x) => e || x.shadowRoot && find(x.shadowRoot, id), null);
    const sel = getSelection(), out = [];
    const box = find(document, start), texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let node = texts.nextNode();
    if (start === 'z') for (let n; (n = texts.nextNode());) node = n;
    if (node) sel.collapse(node, start === 'z' ? node.length : 0); else sel.collapse(box, 0);
    for (let was = [sel.focusNode, sel.focusOffset]; out.length < 12;) {
      sel.modify('move', way, 'word');
      const n = sel.focusNode, o = sel.focusOffset;
      if (n === was[0] && o === was[1]) break;
      was = [n, o];
      out.push(n.nodeType === 3 ? n.data.slice(0, o) + '|' + n.data.slice(o) : `<${n.localName} ${o}>`);
    }
    return out;
  }, [html, way, start]);
  const cases = [
    ['forward', 'a', '<p id=a>one two</p> <p>three four</p> <p id=z>five</p>',
      ['one| two', 'one two|', 'three| four', 'three four|', 'five|']],
    ['backward', 'z', '<p id=a>one two</p> <p>three four</p> <p id=z>five</p>',
      ['|five', 'three |four', '|three four', 'one |two', '|one two']],
    ['forward', 'a', '<p id=a>one </p>\n<p> two</p>\n<p id=z>three</p>\n',
      ['one| ', ' two|', 'three|', '\n|']],
    ['backward', 'z', '<p id=a>one </p>\n<p> two</p>\n<p id=z>three</p>\n',
      ['|three', ' |two', '|one ']],
    ['forward', 'a', '<p id=a>on<b>e</b><i></i>s <u>t</u>w<i>o</i> x</p> <p id=z>end</p>',
      ['s| ', 'o|', ' x|', 'end|']],
    ['backward', 'z', '<p id=a>on<b>e</b><i></i>s <u>t</u>w<i>o</i> x</p> <p id=z>end</p>',
      ['|end', ' |x', '|t', '|on']],
    ['forward', 'a', '<style>i::before { content: "gen " }</style><p id=a>be<i>fore</i> after</p> <p id=z>end</p>',
      ['fore|', ' after|', 'end|']],
    ['backward', 'z', '<style>i::before { content: "gen " }</style><p id=a>be<i>fore</i> after</p> <p id=z>end</p>',
      ['|end', ' |after', '|be']],
    ['forward', 'a', '<p id=a>one <b hidden>gone </b><b style="visibility: hidden">not <i style="visibility: visible">seen </i></b><b style="display: none">no</b>two</p> <div style="content-visibility: hidden">never </div> <p id=z>end</p>',
      ['one| ', 'seen| ', 'two|', 'end|']],
    ['backward', 'z', '<p id=a>one <b hidden>gone </b><b style="visibility: hidden">not <i style="visibility: visible">seen </i></b><b style="display: none">no</b>two</p> <div style="content-visibility: hidden">never </div> <p id=z>end</p>',
      ['|end', '|two', '|seen ', '|one ']],
    ['forward', 'a', '<p id=a>one <b style="user-select: none">two </b>three</p> <p id=z> end</p>',
      ['one| ', 'two| ', 'three|', ' end|']],
    ['backward', 'z', '<p id=a>one <b style="user-select: none">two </b>three</p> <p id=z> end</p>',
      [' |end', '|three', '|two ', '|one ']],
    ['forward', 'a', '<table id=a><tr><td>a b</td> <td>c</td></tr> <tr><td></td><td>d</td></tr></table> <p id=z> end</p>',
      ['a| b', 'a b|', 'c|', 'd|', ' end|']],
    ['backward', 'z', '<table id=a><tr><td>a b</td> <td>c</td></tr> <tr><td></td><td>d</td></tr></table> <p id=z> end</p>',
      [' |end', '|d', '|c', 'a |b', '|a b']],
    ['forward', 'a', '<p id=a>one<br>two<br><br>three</p> <hr> <p id=z>end</p>',
      ['one|', 'two|', 'three|', 'end|']],
    ['backward', 'z', '<p id=a>one<br>two<br><br>three</p> <hr> <p id=z>end</p>',
      ['|end', '|three', '|two', '|one']],
    ['forward', 'a', '<p id=a>one <input value=no><img alt=no>two <textarea>no</textarea><select><option>no</select><button>go</button> on</p> <p id=z>end</p>',
      ['one| ', 'two| ', 'go|', ' on|', 'end|']],
    ['backward', 'z', '<p id=a>one <input value=no><img alt=no>two <textarea>no</textarea><select><option>no</select><button>go</button> on</p> <p id=z>end</p>',
      ['|end', ' |on', '|go', '|two ', '|one ']],
    ['forward', 'a', '<p>out </p> <div contenteditable><p id=a>one <b contenteditable=false>is land</b> two</p> <p>three</p></div> <p>out</p>',
      ['one| ', '| two', ' two|', 'three|']],
    ['backward', 'z', '<p>out </p> <div contenteditable><p>one <b contenteditable=false>is land</b> two</p> <p id=z>three</p></div> <p>out</p>',
      ['|three', ' |two', 'one |', '|one ']],
    ['forward', 'a', '<div contenteditable><p id=a>one </p> <b contenteditable=false>x</b></div> <p>out</p>',
      ['one| ', ' |']],
    ['forward', 'a', '<p id=a>one </p> <div><template shadow><p>in side</p></template><p>light</p></div> <p id=z> end</p>',
      ['one| ', ' end|']],
    ['backward', 'z', '<p id=a>one </p> <div><template shadow><p>in side</p></template><p>light</p></div> <p id=z> end</p>',
      [' |end', '|one ']],
    ['forward', 'a', '<div><template shadow><p id=a>in side</p><slot></slot><p id=z>rest</p></template><p>light</p></div> <p>out</p>',
      ['in| side', 'rest|']],
    ['backward', 'z', '<div><template shadow><p id=a>in side</p><slot></slot><p id=z>rest</p></template><p>light</p></div> <p>out</p>',
      ['in |side', '|in side']],
    ['left', 'a', '<p dir=rtl id=a>\u05d0\u05d1 \u05d2\u05d3 abc</p>',
      ['\u05d0\u05d1| \u05d2\u05d3 abc', '\u05d0\u05d1 \u05d2\u05d3| abc', '\u05d0\u05d1 \u05d2\u05d3 abc|']],
    ['forward', 'a', '<p id=a>abc \u05d0\u05d1<b>\u05d2</b> def</p> <p>end</p>',
      ['abc| \u05d0\u05d1', '\u05d2|', ' def|', 'end|']],
    ['right', 'z', '<p dir=rtl id=z>\u05d0\u05d1 \u05d2\u05d3 abc</p>',
      ['\u05d0\u05d1 \u05d2\u05d3 |abc', '\u05d0\u05d1 |\u05d2\u05d3 abc', '|\u05d0\u05d1 \u05d2\u05d3 abc']],
    ['forward', 'a', '<p id=a>\u65e5\u672c<b>\u8a9e</b>abc\ud55c\uad6d\u0e44\u0e17\u0e22</p> <p id=z>\u4e2d\u6587</p>',
      ['\u8a9e|', 'abc|\ud55c\uad6d\u0e44\u0e17\u0e22', 'abc\ud55c\uad6d|\u0e44\u0e17\u0e22', 'abc\ud55c\uad6d\u0e44\u0e17\u0e22|', '\u4e2d\u6587|']],
    ['backward', 'z', '<p id=a>\u65e5\u672c<b>\u8a9e</b>abc\ud55c\uad6d\u0e44\u0e17\u0e22</p> <p id=z>\u4e2d\u6587</p>',
      ['|\u4e2d\u6587', 'abc\ud55c\uad6d|\u0e44\u0e17\u0e22', 'abc|\ud55c\uad6d\u0e44\u0e17\u0e22', '|abc\ud55c\uad6d\u0e44\u0e17\u0e22', '|\u65e5\u672c']],
    ['forward', 'a', '<p id=a>one, two.</p> <p id=z>(three)</p>',
      ['one|, two.', 'one,| two.', 'one, two|.', 'one, two.|', '(|three)', '(three|)', '(three)|']],
    ['backward', 'z', '<p id=a>one, two.</p> <p id=z>(three)</p>',
      ['(three|)', '(|three)', '|(three)', 'one, two|.', 'one, |two.', 'one|, two.', '|one, two.']],
    ['forward', 'a', '<ul id=a>\n  <li>one</li>\n  <li></li>\n  <li>two</li>\n</ul> <p id=z> </p>',
      ['one|', 'two|', ' |']],
    ['backward', 'z', '<ul id=a>\n  <li>one</li>\n  <li></li>\n  <li>two</li>\n</ul> <p id=z> </p>',
      ['|two', '|one', '|\n  ']],
    ['forward', 'a', '<p id=a></p> <p>one two</p>',
      ['one| two', 'one two|']],
    ['backward', 'z', '<p>one two</p> <p id=z></p>',
      ['one |two', '|one two']],
    ['forward', 'a', '<p id=a hidden>one</p> <p>two</p>',
      []],
    ['forward', 'a', '<p id=a></p>',
      []],
  ];
  for (const [way, start, html, want] of cases) assert.deepEqual(await walk(html, way, start), want, `${way} in ${html}`);

  // Without a word on that side, a place in an empty text goes to the text beside it.
  const empty = await page.evaluate(() => {
    document.body.innerHTML = '<p>one</p><p><b></b></p>';
    const text = document.querySelector('b').appendChild(document.createTextNode('')), sel = getSelection();
    sel.collapse(text, 0);
    sel.modify('move', 'forward', 'word');
    return [sel.focusNode.data, sel.focusOffset];
  });
  assert.deepEqual(empty, ['one', 3]);

  // Extending keeps the anchor, and turns the selection around when it passes it.
  const extended = await page.evaluate(() => {
    document.body.innerHTML = '<p>one</p> <p>two <b>three</b> four</p> <p>five</p>';
    const sel = getSelection(), out = [];
    sel.collapse(document.querySelector('b').firstChild, 2);
    for (const way of ['forward', 'forward', 'backward', 'backward', 'backward', 'backward']) {
      sel.modify('extend', way, 'word');
      out.push(`${sel.direction} ${sel.anchorNode.data}:${sel.anchorOffset} ${sel}`);
    }
    return out;
  });
  assert.deepEqual(extended, [
    'forward three:2 ree',
    'forward three:2 ree four',
    'forward three:2 ree',
    'backward three:2 th',
    'backward three:2 two th',
    'backward three:2 one\n\ntwo th',
  ]);

  // Twenty steps in a page of one paragraph and in one of thousands. Reading it all takes
  // more than a hundred times as long.
  const growth = await page.evaluate(() => {
    const words = `<p id="a">${'some words here '.repeat(20)}</p>`, many = '<p>other</p> '.repeat(4000), out = {};
    const time = (html, how, way) => {
      document.body.innerHTML = html;
      const text = document.querySelector('#a').firstChild, sel = getSelection();
      return Math.min(...[0, 1, 2].map(() => {
        sel.collapse(text, way === 'forward' ? 0 : text.length);
        const t = performance.now();
        for (let i = 0; i < 20; i++) sel.modify(how, way, 'word');
        return performance.now() - t;
      }));
    };
    for (const how of ['move', 'extend']) for (const way of ['forward', 'backward'])
      out[`${how} ${way}`] = [time(many + words + many, how, way), time(words, how, way)];
    out['in an editor'] = ['forward', 'backward'].map((way, i) => time(`<div contenteditable>${i ? words : many + words + many}</div>`, 'move', way));
    return out;
  });
  console.log(growth);
  for (const [what, [took, control]] of Object.entries(growth)) {
    assert(took < Math.max(control, 1) * 20, `${what}: ${took.toFixed(1)} ms, next to ${control.toFixed(1)} ms`);
  }
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
