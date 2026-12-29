// Moving and extending the selection by characters and lines: a step looks only
// at the text around it, and must end where it did when it read the whole page.
// KS_HOST names a native host; without it the Node host runs.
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
  await page.setContent('<!doctype html><style>body { font: 16px/20px monospace; width: 400px } td { vertical-align: top; padding-bottom: 6px }</style><body>');

  // Steps from o in the first text of #a, until nothing moves. Each is where
  // the focus is: text before | after.
  const walk = (html, how, way, by, o) => page.evaluate(([html, how, way, by, o]) => {
    document.body.innerHTML = html;
    for (const t of document.querySelectorAll('template[shadow]')) {
      t.parentNode.attachShadow({mode: 'open'}).append(t.content);
      t.remove();
    }
    const sel = getSelection(), out = [], box = document.querySelector('#a');
    const text = document.createTreeWalker(box, NodeFilter.SHOW_TEXT).nextNode();
    sel.collapse(text || box, o);
    for (let was = [sel.focusNode, sel.focusOffset]; out.length < 9;) {
      sel.modify(how, way, by);
      const n = sel.focusNode, o = sel.focusOffset;
      if (n === was[0] && o === was[1]) break;
      was = [n, o];
      out.push(n.nodeType === 3 ? n.data.slice(0, o) + '|' + n.data.slice(o) : `<${n.localName} ${o}>`);
    }
    return out;
  }, [html, how, way, by, o]);
  const cases = [
    ['move', 'forward', 'character', 0, '<p id=a>ab  c <b> d</b>e</p> <p>f</p>',
      ['a|b  c ', 'ab|  c ', 'ab | c ', 'ab  c| ', 'ab  c |', ' d|', 'e|', '|f', 'f|']],
    ['move', 'backward', 'character', 2, '<p>f </p>\n<p>a<b>b  c </b></p> <p id=a> de</p>',
      [' |de', '| de', 'b  c| ', 'b  |c ', 'b|  c ', '|b  c ', '|a', 'f| ', '|f ']],
    ['move', 'forward', 'character', 0, '<p id=a>e\u0301a\u05d0b\ud83d\udc69\u200d\ud83d\udc67c</p>',
      ['e\u0301|a\u05d0b\ud83d\udc69\u200d\ud83d\udc67c', 'e\u0301a|\u05d0b\ud83d\udc69\u200d\ud83d\udc67c', 'e\u0301a\u05d0|b\ud83d\udc69\u200d\ud83d\udc67c', 'e\u0301a\u05d0b|\ud83d\udc69\u200d\ud83d\udc67c', 'e\u0301a\u05d0b\ud83d\udc69\u200d\ud83d\udc67|c', 'e\u0301a\u05d0b\ud83d\udc69\u200d\ud83d\udc67c|']],
    ['move', 'forward', 'character', 0, '<pre id=a>a  b\n\nc</pre>',
      ['a|  b\n\nc', 'a | b\n\nc', 'a  |b\n\nc', 'a  b|\n\nc', 'a  b\n|\nc', 'a  b\n\n|c', 'a  b\n\nc|']],
    ['move', 'forward', 'character', 0, '<p id=a>ab<b hidden>no</b><i style="visibility: hidden">no</i>cd</p>',
      ['a|b', 'ab|', 'c|d', 'cd|']],
    ['move', 'forward', 'character', 0, '<p id=a style="visibility: hidden">abc</p> <p>de</p>',
      []],
    ['move', 'forward', 'character', 0, '<div contenteditable><p id=a>ab<b contenteditable=false>island</b>cd</p></div>',
      ['a|b', 'ab|', '|cd', 'c|d', 'cd|']],
    ['move', 'right', 'character', 0, '<p id=a dir=rtl>\u05d0\u05d1</p>',
      []],
    ['extend', 'backward', 'character', 3, '<p>x</p> <p id=a>abc</p>',
      ['ab|c', 'a|bc', '|abc', 'x|', '|x']],
    ['move', 'forward', 'line', 2, '<p id=a>one one</p> <p>two two</p> <p>t</p> <p>four four</p>',
      ['tw|o two', 't|', 'fo|ur four', 'four four|']],
    ['move', 'backward', 'line', 2, '<p>one one</p> <p>t</p> <p>two two</p> <p id=a>four four</p>',
      ['tw|o two', 't|', 'on|e one', '|one one']],
    ['extend', 'forward', 'line', 2, '<p id=a>one one</p> <p>two two</p> <p>t</p> <p>four four</p>',
      ['tw|o two', 't|', 'fo|ur four', 'four four|']],
    ['move', 'forward', 'line', 1, '<p id=a>one</p> <div style="height: 300px"></div> <p>two</p> <div style="height: 300px"></div> <p>three</p>',
      ['t|wo', 't|hree', 'three|']],
    ['move', 'backward', 'line', 1, '<p>one</p> <div style="height: 300px"></div> <p>two</p> <div style="height: 300px"></div> <p id=a>three</p>',
      ['t|wo', 'o|ne', '|one']],
    ['move', 'forward', 'line', 1, '<p id=a>one</p> <p hidden>no</p> <p style="visibility: hidden">no</p> <p style="content-visibility: hidden">no</p> <p>two</p>',
      ['t|wo', 'two|']],
    ['move', 'forward', 'line', 1, '<div contenteditable><p id=a>one</p> <hr> <p>two</p> <table><tr><td>three<td>four</table> <p><br></p> <p>five</p></div> <p>out</p>',
      ['<div 2>', 't|wo', 't|hree', '<p 0>', 'f|ive', 'five|']],
    ['move', 'backward', 'line', 1, '<p>out</p> <div contenteditable><p>two</p> <hr> <table><tr><td>three<td>four</table> <p><br></p> <p id=a>five</p></div>',
      ['<p 0>', '<div 4>', '<div 2>', 't|wo', '|two']],
    ['move', 'forward', 'line', 1, '<div contenteditable><p id=a>one</p> ' + '<p contenteditable=false>no</p> '.repeat(20) + '<p>two</p></div>',
      ['t|wo', 'two|']],
    ['move', 'forward', 'line', 1, '<p id=a>one</p> <div style="height: 60px"></div> <div><template shadow><p>in side</p><slot></slot></template><p>light</p></div> <p>two</p>',
      ['t|wo', 'two|']],
    ['move', 'forward', 'line', 1, '<div id=a style="writing-mode: vertical-rl; height: 200px"><p>one</p> <div style="width: 60px"></div> <p>two</p> <p>three</p></div>',
      ['t|wo', 't|hree', 'three|']],
    ['move', 'backward', 'line', 1, '<p>zero</p> <div style="position: absolute; top: 100px">placed</div> <p id=a style="margin-top: 200px">one</p>',
      ['p|laced', 'z|ero', '|zero']],
  ];
  for (const [how, way, by, o, html, want] of cases) assert.deepEqual(await walk(html, how, way, by, o), want, `${how} ${way} by ${by} in ${html}`);

  // Ten steps in a page of a few paragraphs and in one of a thousand. Finding
  // the next line asks for all boxes, natively; reading it all takes far longer.
  const growth = await page.evaluate(() => {
    const some = '<p>other</p> '.repeat(3), few = `${some}<p id="a">${'word '.repeat(9)}</p>${some}`, many = '<p>other</p> '.repeat(500), out = {};
    const time = (html, how, way, by) => {
      document.body.innerHTML = html;
      const text = document.querySelector('#a').firstChild, sel = getSelection();
      return Math.min(...[0, 1, 2].map(() => {
        sel.collapse(text, 22);
        const t = performance.now();
        for (let i = 0; i < 10; i++) sel.modify(how, way, by);
        return performance.now() - t;
      }));
    };
    for (const by of ['character', 'line']) for (const [how, way] of [['move', 'forward'], ['extend', 'backward']])
      out[`${how} ${way} by ${by}`] = [time(many + few + many, how, way, by), time(few, how, way, by)];
    out['in an editor'] = ['forward', 'backward'].map((way, i) => time(`<div contenteditable>${i ? few : many + few + many}</div>`, 'move', way, 'line'));
    return out;
  });
  console.log(growth);
  for (const [what, [took, control]] of Object.entries(growth)) {
    assert(took < Math.max(control, 1) * 12, `${what}: ${took.toFixed(1)} ms, next to ${control.toFixed(1)} ms`);
  }
  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
