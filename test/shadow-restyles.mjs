// A change in a shadow tree or on its host restyles what it bears on: rules of
// the tree itself, of the host, of slots and of parts, and what is inherited
// across the border. The page around it isn't styled again.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  const red = 'rgb(255, 0, 0)', green = 'rgb(0, 128, 0)', blue = 'rgb(0, 0, 255)', black = 'rgb(0, 0, 0)';
  const tree = (css, html, light = '', attrs = '', mode = 'open') =>
    `<div id=h ${attrs}><template shadowrootmode=${mode}><style>${css}</style>${html}</template>${light}</div>`;
  // The page, what changes ($ finds by id in all trees), what is looked at, and
  // the colour that has before and after.
  const cases = {
    'a class': [tree('.on{color:red}', '<p id=t>x</p>'), '$("t").className = "on"', 't', black, red],
    'the same name outside': ['<style>.on{color:red}</style>' + tree('.on{color:green}', '<p id=t>x</p>'), '$("t").className = "on"', 't', black, green],
    'below a class': [tree('.on b{color:red}', '<p id=t><i><b id=x>x</b></i></p>'), '$("t").className = "on"', 'x', black, red],
    'beside a class': [tree('.on + b{color:red}', '<p id=t>x</p><b id=x>x</b>'), '$("t").className = "on"', 'x', black, red],
    'an inline style': [tree('', '<p id=t><b id=x>x</b></p>'), '$("t").style.color = "red"', 'x', black, red],
    'inherited through a slot': [tree('.on{color:red}', '<p id=t><i><slot></slot></i></p>', '<b id=x>x</b>'), '$("t").className = "on"', 'x', black, red],
    'inherited through a named slot': [tree('.on{color:red}', '<slot></slot><p id=t><slot name=n></slot></p>', '<b>x</b><b id=x slot=n>x</b>'), '$("t").className = "on"', 'x', black, red],
    'inherited through two hosts': [tree('.on{color:red}', '<p id=t><slot></slot></p>',
      '<div><template shadowrootmode=open><i><slot></slot></i></template><b id=x>x</b></div>'), '$("t").className = "on"', 'x', black, red],
    'a slot passed on': [tree('.on{color:red}', '<div id=in><template shadowrootmode=open><style>.on{color:red}</style><p id=t><slot></slot></p></template><slot></slot></div>', '<b id=x>x</b>'),
      '$("t").className = "on"', 'x', black, red],
    'a variable through a slot': [tree('', '<p id=t><slot></slot></p>', '<b id=x style="color:var(--c,black)">x</b>'), '$("t").style.setProperty("--c", "red")', 'x', black, red],
    'a variable to an inner tree': [tree('', '<p id=t><span><template shadowrootmode=open></template></span><span><template shadowrootmode=open><style>b{color:var(--c,black)}</style><b id=x>x</b></template></span></p>'),
      '$("t").style.setProperty("--c", "red")', 'x', black, red],
    '::slotted below a class': [tree('.on ::slotted(b){color:red}', '<p id=t><slot></slot></p>', '<b id=x>x</b>'), '$("t").className = "on"', 'x', black, red],
    '::slotted of a class': [tree('::slotted(.on){color:red}', '<slot></slot>', '<b id=x>x</b>'), '$("x").className = "on"', 'x', black, red],
    'both on the way to a slot': [tree('.on{color:red}.up{color:green}', '<p id=t><i id=u><slot></slot></i></p>', '<b id=x>x</b>'), '$("x").className = "z"; $("u").className = "up"; $("t").className = "on"', 'x', black, green],
    ':host of a class': [tree(':host(.on) b{color:red}', '<b id=x>x</b>'), '$("h").className = "on"', 'x', black, red],
    ':host not of a class': [tree(':host(:not(.on)) b{color:red}', '<b id=x>x</b>'), '$("h").className = "on"', 'x', red, black],
    ':host of an attribute': [tree(':host([open]) ::slotted(b){color:red}', '<slot></slot>', '<b id=x>x</b>'), '$("h").setAttribute("open", "")', 'x', black, red],
    ':host in another tree': [tree('', `<span id=in><template shadowrootmode=open><style>:host(.on) b{color:red}</style><b id=x>x</b></template></span>`), '$("in").className = "on"', 'x', black, red],
    ':host as the first child': ['<section>' + tree(':host(:first-child) b{color:red}', '<b id=x>x</b>') + '</section>', '$("h").before(document.createElement("div"))', 'x', red, black],
    ':host with the focus inside': [tree(':host(:focus-within) b{color:red}', '<input id=t><b id=x>x</b>'), '$("t").focus()', 'x', black, red],
    'the focus gone with a component': [tree(':host(:focus-within) b{color:red}', '<p id=t><span><template shadowrootmode=open><input id=f></template></span></p><b id=x>x</b>'),
      '$("f").focus(); getComputedStyle($("x")).color; $("t").remove()', 'x', black, black],
    ':host that has a class': [tree(':host:has(.on) b{color:red}', '<b id=x>x</b><i id=t></i>'), '$("t").className = "on"', 'x', black, red],
    ':host-context': ['<div id=t>' + tree(':host-context(.on) b{color:red}', '<b id=x>x</b>') + '</div>', '$("t").className = "on"', 'x', black, red],
    '::part of a class of the host': ['<style>.on::part(p){color:red}</style>' + tree('', '<b id=x part=p>x</b>'), '$("h").className = "on"', 'x', black, red],
    'another part': ['<style>#h::part(q){color:red}</style>' + tree('', '<b id=x part=p>x</b>'), '$("x").setAttribute("part", "p q")', 'x', black, red],
    'exportparts': ['<style>#h::part(q){color:red}</style>' + tree('', '<span id=in><template shadowrootmode=open><b id=x part=p>x</b></template></span>', '', 'exportparts=q'),
      '$("in").setAttribute("exportparts", "p:q")', 'x', black, red],
    'a closed tree': [tree('.on{color:red}', '<p id=t><slot></slot></p>', '<b id=x>x</b>', '', 'closed'), '$("t").className = "on"', 'x', black, red],
    'another slot': [tree('p{color:red}', '<slot></slot><p><slot name=n></slot></p>', '<b id=x>x</b>'), '$("x").slot = "n"', 'x', black, red],
    'a slot that comes': [tree('p{color:red}', '<p id=t></p><slot></slot>', '<b id=x>x</b>'), '$("t").append(document.createElement("slot"))', 'x', black, red],
    'an adopted sheet': [tree('', '<p id=t><slot></slot></p>', '<b id=x>x</b>'), 'const s = new CSSStyleSheet(); s.replaceSync("p{color:red}"); $("t").getRootNode().adoptedStyleSheets = [s]', 'x', black, red],
    'an element that comes': [tree('b:last-child{color:red}', '<p id=t><b id=x>x</b></p>'), '$("t").append(document.createElement("b"))', 'x', red, black],
    'an element that goes': [tree('b:last-child{color:red}', '<p id=t><b id=x>x</b><i></i></p>'), '$("t").lastChild.remove()', 'x', black, red],
    'text that comes': [tree('p{color:red} p:empty + b{color:green}', '<p id=t></p><b id=x>x</b>'), '$("t").append("x")', 'x', green, black],
    'an animation': [tree('', '<p id=t><slot></slot></p>', '<b id=x>x</b>'), 'const a = $("t").animate([{color: "red"}, {color: "blue"}], {duration: 100, fill: "both"}); a.pause(); a.currentTime = 100', 'x', black, blue],
    'the direction': [tree('b:dir(rtl){color:red}', '<b id=x>x</b>'), '$("h").dir = "rtl"', 'x', black, red],
    'a scope': [tree('@scope (.on){b{color:red}}', '<p id=t><b id=x>x</b></p>'), '$("t").className = "on"', 'x', black, red],
  };
  // Keep closed trees within reach.
  await page.addInitScript(() => {
    globalThis.$ = id => {
      const find = root => {
        for (const e of root.querySelectorAll('*')) {
          if (e.id === id) return e;
          const tree = e.shadowRoot ?? e.kept, hit = tree && find(tree);
          if (hit) return hit;
        }
      };
      return find(document);
    };
  });
  for (const [name, [html, work, id, before, after]] of Object.entries(cases)) {
    await page.goto('about:blank');
    const got = await page.evaluate(([html, work, id]) => {
      document.documentElement.innerHTML = '<head></head><body></body>';
      // Attach them here, for a hold on the closed ones.
      const attach = root => {
        for (const t of [...root.querySelectorAll('template')]) {
          const e = t.parentNode;
          e.kept = e.attachShadow({mode: t.getAttribute('shadowrootmode')});
          e.kept.append(t.content);
          t.remove();
          attach(e.kept);
        }
      };
      const all = document.createElement('div');
      all.innerHTML = html;
      attach(all);
      document.body.append(all);
      const look = () => { document.body.offsetHeight; return getComputedStyle($(id)).color; };
      const seen = [look()];
      new Function(work)();
      seen.push(look());
      document.documentElement.toggleAttribute('data-again');
      seen.push(look());
      return seen;
    }, [html, work, id]);
    assert.deepEqual(got, [before, after, after], name);
  }

  // Sixteen times as many rows outside don't matter to a class inside.
  const time = count => page.evaluate(count => {
    document.body.innerHTML = '<div class=row><span>row</span><b>x</b></div>'.repeat(count) + '<div id=h></div>';
    const tree = $('h').attachShadow({mode: 'open'});
    tree.innerHTML = '<style>.on{color:red}</style><p id=t>x</p>';
    const t = tree.getElementById('t');
    t.offsetHeight;
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const start = performance.now();
      for (let i = 0; i < 40; i++) { t.classList.toggle('on'); getComputedStyle(t).color; }
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }, count);
  await page.goto('about:blank');
  const few = await time(250), many = await time(4000);
  console.log(`40 changes: ${few.toFixed(1)} ms with 250 rows, ${many.toFixed(1)} ms with 4000`);
  assert.ok(many < 5 * Math.max(few, 1), `changes beside 4000 rows take ${many} ms, beside 250 ${few} ms`);
  console.log('ok shadow restyles');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
