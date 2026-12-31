// Default rendering and attribute semantics for form controls (Issue #503 / F14):
// - <textarea> default overflow, visible->auto normalization and flexbox shrinking
// - <select> listbox UA defaults, HTML non-negative integer size parsing,
//   logical optgroup option padding and dynamic listbox transitions
// - <input list> / <datalist> / <option> semantics and truthful rejection of
//   experimental appearance: base / focus-opened customizable comboboxes
// KS_HOST names a native host; COMPARE_CHROMIUM a browser to compare with; without
// either the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
const reference = !!process.env.COMPARE_CHROMIUM;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};

try {
  if (reference) browser = await chromium.launch({executablePath: process.env.COMPARE_CHROMIUM, args: ['--no-sandbox']});
  else {
    const native = process.env.KS_HOST;
    host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage({viewport: {width: 800, height: 600}});
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const load = async html => {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><body>' + html);
  };
  const ev = (f, arg) => page.evaluate(f, arg);

  // 1. <textarea> default overflow, visible->auto normalization, scrolling and flex shrinking.
  await load(`
    <textarea id=def>1\n2\n3\n4\n5\n6</textarea>
    <textarea id=vis style="overflow:visible">1\n2\n3</textarea>
    <textarea id=vc style="overflow-x:visible;overflow-y:clip"></textarea>
    <textarea id=cv style="overflow-x:clip;overflow-y:visible"></textarea>
    <textarea id=hid style="overflow:hidden"></textarea>
    <textarea id=scr style="overflow:scroll"></textarea>
    <textarea id=clp style="overflow:clip"></textarea>
    <div style="display:flex;width:60px"><textarea id=fdef cols=40>hello</textarea></div>
    <div style="display:flex;width:60px"><textarea id=fvis cols=40 style="overflow:visible">hello</textarea></div>
  `);
  check('textarea default and normalized overflow', await ev(() => {
    const ids = ['def', 'vis', 'vc', 'cv', 'hid', 'scr', 'clp'];
    return ids.map(id => {
      const s = getComputedStyle(document.getElementById(id));
      return [id, s.overflow, s.overflowX, s.overflowY];
    });
  }), [
    ['def', 'auto', 'auto', 'auto'],
    ['vis', 'auto', 'auto', 'auto'],
    ['vc', 'auto clip', 'auto', 'clip'],
    ['cv', 'clip auto', 'clip', 'auto'],
    ['hid', 'hidden', 'hidden', 'hidden'],
    ['scr', 'scroll', 'scroll', 'scroll'],
    ['clp', 'clip', 'clip', 'clip'],
  ]);
  check('textarea flex shrinking and scrolling', await ev(() => {
    const def = document.getElementById('def');
    def.scrollTop = 20;
    return [
      document.getElementById('fdef').offsetWidth,
      document.getElementById('fvis').offsetWidth,
      def.scrollHeight > def.clientHeight,
      def.scrollTop > 0,
    ];
  }), [60, 60, true, true]);

  await load(`<style>textarea::before { content:"x"; overflow:visible }</style>
    <div style="display:grid;grid-template-columns:1fr;width:60px"><textarea cols=40></textarea></div>`);
  check('textarea overflow changes, grid minimum, pseudo and namespace isolation', await ev(() => {
    const ta = document.querySelector('textarea');
    const steps = ['visible', 'clip', 'scroll', 'hidden', 'clip visible', 'visible clip', ''].map(value => {
      ta.style.overflow = value;
      const cs = getComputedStyle(ta);
      return [cs.overflowX, cs.overflowY, ta.offsetWidth === 60];
    });
    const foreign = ['http://www.w3.org/2000/svg', 'urn:test', null].map(ns => {
      const el = document.createElementNS(ns, 'textarea');
      document.body.append(el);
      return getComputedStyle(el).overflow;
    });
    return [steps, getComputedStyle(ta, '::before').overflow, foreign];
  }), [[
    ['auto', 'auto', true], ['clip', 'clip', false], ['scroll', 'scroll', true],
    ['hidden', 'hidden', true], ['clip', 'auto', false], ['auto', 'clip', true], ['auto', 'auto', true],
  ], 'visible', ['visible', 'visible', 'visible']]);

  // 2. <select> listbox UA defaults matching Chromium on the 33 widget properties.
  await load('<select id=lb multiple><option id=o1>1</option><optgroup id=og label=2><option id=o3>3</option></optgroup></select>');
  check('listbox UA default styles', await ev(() => {
    const read = (id, props) => {
      const s = getComputedStyle(document.getElementById(id));
      return props.map(p => s.getPropertyValue(p));
    };
    return {
      select: read('lb', [
        'display', 'box-sizing', 'appearance',
        'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
        'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
        'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
        'background-color', 'white-space', 'cursor', 'font-size', 'vertical-align',
        'border-top-left-radius', 'overflow-x', 'overflow-y',
      ]),
      opt1: read('o1', ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'white-space', 'cursor', 'font-size']),
      optgroup: read('og', ['white-space', 'cursor', 'font-weight', 'font-size']),
      opt3: read('o3', ['padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'white-space', 'cursor', 'font-size']),
    };
  }), {
    select: [
      'inline-block', 'border-box', 'auto',
      '1px', '1px', '1px', '1px',
      'solid', 'solid', 'solid', 'solid',
      'rgb(118, 118, 118)', 'rgb(118, 118, 118)', 'rgb(118, 118, 118)', 'rgb(118, 118, 118)',
      'rgb(255, 255, 255)', 'nowrap', 'default', '13.3333px', 'text-bottom',
      '2px', 'hidden', 'scroll',
    ],
    opt1: ['0px', '2px', '1px', '2px', 'nowrap', 'default', '13.3333px'],
    optgroup: ['nowrap', 'default', '700', '13.3333px'],
    opt3: ['0px', '2px', '1px', '20px', 'nowrap', 'default', '13.3333px'],
  });

  // 3. Logical optgroup option padding in LTR, RTL, and vertical-rl (native and base-select).
  await load(`
    <select id=ltr multiple><optgroup label=g><option>x</option></optgroup></select>
    <select id=rtl multiple dir=rtl><optgroup label=g><option>x</option></optgroup></select>
    <select id=vrl multiple style="writing-mode:vertical-rl"><optgroup label=g><option>x</option></optgroup></select>
    <select id=bltr multiple style="appearance:base-select"><optgroup label=g><option>x</option></optgroup></select>
    <select id=brtl multiple dir=rtl style="appearance:base-select"><optgroup label=g><option>x</option></optgroup></select>
    <select id=bvrl multiple style="appearance:base-select;writing-mode:vertical-rl"><optgroup label=g><option>x</option></optgroup></select>
  `);
  check('optgroup option logical padding', await ev(() => ['ltr', 'rtl', 'vrl', 'bltr', 'brtl', 'bvrl'].map(id => {
    const s = getComputedStyle(document.getElementById(id).querySelector('option'));
    return [id, s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft];
  })), [
    ['ltr', '0px', '2px', '1px', '20px'],
    ['rtl', '0px', '20px', '1px', '2px'],
    ['vrl', '20px', '0px', '2px', '1px'],
    ['bltr', '0px', '8px', '0px', '8px'],
    ['brtl', '0px', '8px', '0px', '8px'],
    ['bvrl', '8px', '0px', '8px', '0px'],
  ]);

  check('vertical-lr and nested groups use the owning select mode', await ev(() => {
    return ['ltr', 'rtl', 'bltr', 'brtl'].map(id => {
      const select = document.getElementById(id);
      select.style.writingMode = 'vertical-lr';
      const inner = document.createElement('optgroup');
      select.querySelector('optgroup').append(inner);
      inner.append(document.createElement('option'));
      const cs = getComputedStyle(inner.firstChild);
      return [cs.paddingInlineStart, cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft];
    });
  }), [
    ['20px', '20px', '1px', '2px', '0px'], ['20px', '2px', '1px', '20px', '0px'],
    ['8px', '8px', '0px', '8px', '0px'], ['8px', '8px', '0px', '8px', '0px'],
  ]);

  // 4. HTML non-negative integer parsing for <select size>, checked listbox colors, and line-height.
  await load('<div id=d></div><select id=lh0 style="appearance:none;line-height:40px"><option>a</option></select><select id=lh1 size=1 style="appearance:none;line-height:40px"><option>a</option></select><select id=lh2 size=2 style="appearance:none;line-height:40px"><option>a</option></select>');
  check('select size parsing and listbox classification', await ev(() => {
    const d = document.getElementById('d');
    const classify = (multiple, size) => {
      const s = document.createElement('select');
      if (multiple) s.multiple = true;
      if (size !== null) s.setAttribute('size', size);
      s.innerHTML = '<option selected>a</option>';
      d.append(s);
      const cs = getComputedStyle(s), os = getComputedStyle(s.firstChild);
      return [
        multiple ? 'm' : 's', size, s.size,
        cs.whiteSpace, cs.overflow, cs.backgroundColor, cs.verticalAlign, cs.borderTopLeftRadius,
        os.backgroundColor,
      ];
    };
    const cases = [
      [false, null], [false, ''], [false, '0'], [false, '1'], [false, '001'],
      [false, '1.5'], [false, '1e2'], [false, '0x2'], [false, '-2'], [false, 'abc'],
      [false, '\u00a02'], [false, '2px'], [false, '+2'], [false, '  +002px'],
      [false, '\t2'], [false, '\x0c2'], [false, '003'], [false, '1000'],
      [true, null], [true, '1'], [true, '001'], [true, '1.5'], [true, '1e2'],
      [true, '0x2'], [true, '0'], [true, '-2'], [true, 'abc'], [true, '2px'],
    ];
    return cases.map(([m, sz]) => classify(m, sz));
  }), (() => {
    const drop = (k, sz, n) => [k, sz, n, 'pre', 'clip', 'rgb(239, 239, 239)', 'baseline', '0px', 'rgba(0, 0, 0, 0)'];
    const list = (k, sz, n) => [k, sz, n, 'nowrap', 'hidden scroll', 'rgb(255, 255, 255)', 'text-bottom', '2px', 'rgb(206, 206, 206)'];
    return [
      drop('s', null, 0), drop('s', '', 0), drop('s', '0', 0), drop('s', '1', 1), drop('s', '001', 1),
      drop('s', '1.5', 1), drop('s', '1e2', 1), drop('s', '0x2', 0), drop('s', '-2', 0), drop('s', 'abc', 0),
      drop('s', '\u00a02', 0), list('s', '2px', 2), list('s', '+2', 2), list('s', '  +002px', 2),
      list('s', '\t2', 2), list('s', '\x0c2', 2), list('s', '003', 3), list('s', '1000', 1000),
      list('m', null, 0), drop('m', '1', 1), drop('m', '001', 1), drop('m', '1.5', 1), drop('m', '1e2', 1),
      list('m', '0x2', 0), list('m', '0', 0), list('m', '-2', 0), list('m', 'abc', 0), list('m', '2px', 2),
    ];
  })());
  check('select option line-height and dynamic listbox invalidation', await ev(() => {
    const lhs = ['lh0', 'lh1', 'lh2'].map(id => {
      const s = document.getElementById(id);
      return [id, getComputedStyle(s).lineHeight, getComputedStyle(s.firstChild).lineHeight];
    });
    const dyn = document.createElement('select');
    dyn.innerHTML = '<option selected>a</option>';
    document.body.append(dyn);
    const snap = () => [getComputedStyle(dyn).whiteSpace, getComputedStyle(dyn).overflow, getComputedStyle(dyn.firstChild).backgroundColor];
    const steps = [snap()];
    dyn.setAttribute('size', '2px'); steps.push(snap());
    dyn.setAttribute('size', '001'); steps.push(snap());
    dyn.multiple = true; steps.push(snap());
    dyn.setAttribute('size', '0x2'); steps.push(snap());
    dyn.focus(); steps.push(snap());
    return {lhs, steps};
  }), {
    lhs: [['lh0', '40px', '40px'], ['lh1', '40px', '40px'], ['lh2', '40px', 'normal']],
    steps: [
      ['pre', 'clip', 'rgba(0, 0, 0, 0)'],
      ['nowrap', 'hidden scroll', 'rgb(206, 206, 206)'],
      ['pre', 'clip', 'rgba(0, 0, 0, 0)'],
      ['pre', 'clip', 'rgba(0, 0, 0, 0)'],
      ['nowrap', 'hidden scroll', 'rgb(206, 206, 206)'],
      ['nowrap', 'hidden scroll', 'rgb(25, 103, 210)'],
    ],
  });

  // The DOM property stops at INT_MAX, while rendering accepts UINT_MAX.
  await load('');
  check('select integer boundaries, default selection and bounded height', await ev(() => {
    const sizes = [' \t\n\f\r', ' 2', '\n2', '\r2', '\v2', '\u20002', '+0', '+1', '+2', '-0', '-1', '0002',
      '2147483647', '2147483648', '4294967295', '4294967296', '999999999999999999999'];
    return sizes.map(value => {
      const s = document.createElement('select');
      s.setAttribute('size', value);
      s.innerHTML = '<option>x</option>';
      document.body.append(s);
      return [s.size, s.selectedIndex, getComputedStyle(s).overflow, s.offsetHeight];
    });
  }), (() => {
    const drop = [0, 0, 'clip', 19], list = [2, -1, 'hidden scroll', 36];
    const large = [0, -1, 'hidden scroll', 33554432];
    return [drop, list, list, list, drop, drop, drop, [1, 0, 'clip', 19], list, drop, drop, list,
      [2147483647, -1, 'hidden scroll', 33554432], large, large, drop, drop];
  })());
  check('select size IDL setter converts before reflecting', await ev(() => {
    const s = document.createElement('select');
    return [-1, 0, 1.9, 2, 2147483647, 2147483648, 4294967298].map(value => {
      s.size = value;
      return [s.size, s.getAttribute('size')];
    });
  }), [0, 0, 1, 2, 2147483647, 0, 2].map(n => [n, String(n)]));

  await load(`<select size=1></select><select size=2></select><select multiple></select>
    <select style="appearance:base-select"></select><select style="appearance:base-select" multiple></select>`);
  check('sibling select styles stay isolated across size and multiple changes', await ev(() => {
    const selects = [...document.querySelectorAll('select')];
    for (const s of selects) s.innerHTML = '<optgroup><option>x</option></optgroup>';
    const snapshot = () => selects.map(s => {
      const c = getComputedStyle(s), p = getComputedStyle(s.querySelector('option'));
      return [c.whiteSpace, c.overflow, p.display, p.paddingInlineStart];
    });
    const before = snapshot();
    selects[0].size = 2;
    selects[1].removeAttribute('size');
    selects[2].setAttribute('size', '001');
    selects[3].size = 2;
    selects[4].size = 1;
    const after = snapshot();
    selects[2].removeAttribute('multiple');
    selects[4].removeAttribute('size');
    return [before, after, snapshot()];
  }), (() => {
    const drop = ['pre', 'clip', 'block', '2px'];
    const list = ['nowrap', 'hidden scroll', 'block', '20px'];
    const multi = ['pre', 'clip', 'flex', '13.3333px'];
    const base = ['normal', 'auto', 'flex', '8px'];
    return [
      [drop, list, list, ['normal', 'visible', 'block', '2px'], base],
      [list, drop, multi, base, multi],
      [list, drop, drop, base, base],
    ];
  })());

  check('base-select list height needs a complete CSS integer', await ev(() => {
    const s = document.querySelector('select[multiple]');
    return ['2px', '+2', '2.5', '2e1', '0', '-1', 'abc', '999999999999999999999'].map(size => {
      s.setAttribute('size', size);
      return s.getBoundingClientRect().height;
    });
  }), [98, 50, 98, 98, 26, 26, 98, 33554432]);

  await load(['size=1', 'size=2', 'multiple size=1', 'multiple', 'size=2147483648', 'size=4294967296']
    .map(attrs => `<select ${attrs}><option>x</option></select>`).join(''));
  const client = await page.context().newCDPSession(page);
  const ax = await client.send('Accessibility.getFullAXTree');
  check('accessible roles follow the rendered select mode',
    ax.nodes.map(n => n.role?.value).filter(role => role === 'combobox' || role === 'listbox'),
    ['combobox', 'listbox', 'combobox', 'listbox', 'listbox', 'combobox']);
  await client.detach();

  // 5. Standard <input list> / <datalist> / <option> semantics & truthful unsupported appearance: base.
  await load(`
    <style>input, datalist { appearance: base; }</style>
    <input id=cb list=dl>
    <datalist id=dl>
      <option class=o1 value="valueone">textone</option>
      <option class=o2 label="labeltwo">texttwo</option>
      <option class=o3 value="valuethree" label="labelthree">textthree</option>
      <option class=o4 label="labelfour"></option>
      <option class=o5 label="">textfive</option>
      <option class=o6 value="">textsix</option>
    </datalist>
  `);
  check('datalist combobox defaults and option attributes', await ev(() => {
    const inp = document.getElementById('cb');
    const dl = document.getElementById('dl');
    inp.focus();
    const types = [
      'text', 'search', 'url', 'tel', 'email', 'date', 'month', 'week', 'time', 'datetime-local', 'number', 'range', 'color',
      'hidden', 'password', 'checkbox', 'radio', 'file', 'submit', 'image', 'reset', 'button',
    ];
    const listSupport = types.map(t => {
      const el = document.createElement('input');
      el.type = t; el.setAttribute('list', 'dl');
      document.body.append(el);
      return [t, el.list === dl];
    });
    return {
      supportsBase: CSS.supports('appearance', 'base'),
      supportsBaseSelect: CSS.supports('appearance', 'base-select'),
      inputAppearance: getComputedStyle(inp).appearance,
      datalistAppearance: getComputedStyle(dl).appearance,
      datalistDisplay: getComputedStyle(dl).display,
      popoverOpenOnFocus: dl.matches(':popover-open'),
      associated: inp.list === dl,
      optionCount: dl.options.length,
      options: [...dl.options].map(o => [o.className, o.value, o.label, o.text]),
      listSupport,
    };
  }), {
    supportsBase: false,
    supportsBaseSelect: true,
    inputAppearance: 'auto',
    datalistAppearance: 'none',
    datalistDisplay: 'none',
    popoverOpenOnFocus: false,
    associated: true,
    optionCount: 6,
    options: [
      ['o1', 'valueone', 'textone', 'textone'],
      ['o2', 'texttwo', 'labeltwo', 'texttwo'],
      ['o3', 'valuethree', 'labelthree', 'textthree'],
      ['o4', '', 'labelfour', ''],
      ['o5', 'textfive', '', 'textfive'],
      ['o6', '', 'textsix', 'textsix'],
    ],
    listSupport: [
      ['text', true], ['search', true], ['url', true], ['tel', true], ['email', true],
      ['date', true], ['month', true], ['week', true], ['time', true], ['datetime-local', true],
      ['number', true], ['range', true], ['color', true],
      ['hidden', false], ['password', false], ['checkbox', false], ['radio', false],
      ['file', false], ['submit', false], ['image', false], ['reset', false], ['button', false],
    ],
  });

  check('no page errors', errors, []);
} catch (e) { failed++; console.log(e); } finally { host?.kill('SIGKILL'); if (reference) await browser?.close(); }
console.log(`form control defaults: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
