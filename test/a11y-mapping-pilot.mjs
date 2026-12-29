// Local browser evidence only. No desktop API access or WPT results.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium, listen, withClassic } from './webdriver-classic/local.mjs';
import manifest from './scorecard-manifest.json' with { type: 'json' };

assert.equal(manifest.revisions.wpt, 'ed5a113c628a2fe255aad1861b2b6e6c230b1817', 'Recheck the fixture inventory');

// Each document gets the same boilerplate as WPT inline(). The first three
// are the pinned core-aam TEST_HTML fragments, including button[no-attributes].
const cases = [
  ['role/button.py', '<div id=test role=button>click me</div>', '#test', 'button', 'click me'],
  ['attribute/aria_label.py', "<div role='group' id='test' aria-label='hello world'>content</div>",
    '#test', 'group', 'hello world'],
  ['attribute/aria_description.py', "<div role='group' id='test' aria-description='hello world'>content</div>",
    '#test', 'group', '', 'hello world'],

  // Pinned webdriver/tests/classic/get_computed_{role,label}/get.py
  ['article', '<article>foo</article>', 'article', 'article', ''],
  ['searchbox', '<input role=searchbox>', 'input', 'searchbox', ''],
  ['button-role', '<img role=button tabindex=0>', 'img', 'button', ''],
  ['content', '<button>ok</button>', 'button', 'button', 'ok'],
  ['labelledby', '<button aria-labelledby="one two"></button><div id=one>ok</div><div id=two>go</div>',
    'button', 'button', 'ok go'],
  ['aria-label', '<button aria-label=foo>bar</button>', 'button', 'button', 'foo'],
  ['wrapping-label', '<label><input> foo</label>', 'input', 'textbox', 'foo'],
  ['label-for', '<label for=b>foo<label><input id=b>', 'input', 'textbox', 'foo'],

  ['describedby', `<button aria-labelledby="a" aria-label="fallback" aria-description="fallback"
    aria-describedby="c b">text</button><span hidden id=a>Send</span>
    <p id=b>now</p><p hidden id=c>Pay</p>`, 'button', 'button', 'Send', 'Pay now'],
  ['svg', `<svg role="img" aria-describedby="hint"><title>Map</title>
    <desc id="hint">City streets</desc><circle r="10"/></svg>`, 'svg', 'image', 'Map', 'City streets'],
  ['shadow-slot', `<button><x-caption><template shadowrootmode="open">Quick <slot></slot></template>
    Save</x-caption></button>`, 'button', 'button', 'Quick Save'],
  // Adapted from shadow-dom/reference-target/tentative/aria-labelledby.html.
  ['reference-target', `<x-label id=host><template shadowrootmode="closed" shadowrootreferencetarget="label">
    <span>FAIL IF INCLUDED</span> <label id=label>Label 1</label></template></x-label>
    <input aria-labelledby="host">`, 'input', 'textbox', 'Label 1'],
  ['reflected-target', `<x-label id=host><template shadowrootmode="closed" shadowrootreferencetarget="label">
    <span>FAIL IF INCLUDED</span> <label id=label>Label 3</label></template></x-label>
    <input id=field><script>document.getElementById('field').ariaLabelledByElements =
    [document.getElementById('host')]</script>`, 'input', 'textbox', 'Label 3'],
  ['description-target', `<x-hint id=host><template shadowrootmode="open" shadowrootreferencetarget="tip">
    <span>FAIL IF INCLUDED</span> <span id=tip>Send now</span></template></x-hint>
    <button aria-describedby="host">Send</button>`, 'button', 'button', 'Send', 'Send now'],
  ['null-target', `<x-label id=host><template shadowrootmode="open" shadowrootreferencetarget="label">
    <span>From host</span> <label id=label>Label 1</label></template></x-label>
    <input aria-labelledby="host"><script>document.getElementById('host').shadowRoot.referenceTarget = null</script>`,
    'input', 'textbox', 'From host Label 1'],
  ['adjacent-inline', `<x-label id=host><template shadowrootmode="open">
    <span>From host</span><label>Label 1</label></template></x-label><input aria-labelledby="host">`,
    'input', 'textbox', 'From hostLabel 1'],
  ['missing-target', `<x-label id=host><template shadowrootmode="open" shadowrootreferencetarget="absent">
    <span>FAIL IF INCLUDED</span></template></x-label><input aria-labelledby="host" aria-label="Fallback">`,
    'input', 'textbox', 'Fallback'],
  ['empty-target', `<x-label id=host><template shadowrootmode="open" shadowrootreferencetarget="">
    <span>FAIL IF INCLUDED</span></template></x-label><input aria-labelledby="host">`, 'input', 'textbox', ''],
];

async function snapshot(cdp, selector) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  assert.ok(nodeId, 'Missing ' + selector);
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
  assert.equal(nodes.length, 1);
  const [node] = nodes;
  assert.equal(node.ignored, false);
  return { role: node.role.value, name: node.name.value, description: node.description?.value ?? '' };
}

const fixture = createServer((req, res) => {
  const row = cases.find(([id]) => req.url === '/' + id);
  if (!row) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': 'text/html;charset=UTF-8', 'cache-control': 'no-store' });
  res.end('<!doctype html>\n<meta charset=UTF-8>\n' + row[1]);
});
const origin = await listen(fixture);
const verified = [], mismatch = [];
let reference;
try {
  reference = await chromium.launch({ executablePath: process.env.CHROMIUM });
  const control = await reference.newPage();
  const chrome = await control.context().newCDPSession(control);
  await withClassic(origin, async (browser, send) => {
    const { sessionId } = await send('POST', '/session', { capabilities: {} });
    const path = '/session/' + sessionId;
    const context = browser.contexts().at(-1);
    const surf = await context.newCDPSession(context.pages()[0]);
    for (const [id, , selector, role, name, description = ''] of cases) {
      const url = origin + '/' + id;
      await control.goto(url);
      const expected = await snapshot(chrome, selector);
      assert.deepEqual(expected, { role, name, description }, 'Check Chromium control for ' + id);
      await send('POST', path + '/url', { url });
      const actual = await snapshot(surf, selector);
      const refs = await send('POST', path + '/elements', { using: 'css selector', value: selector });
      assert.equal(refs.length, 1);
      const [ref] = refs;
      const element = path + '/element/' + ref['element-6066-11e4-a52e-4f735466cecf'];
      const classic = {
        role: await send('GET', element + '/computedrole'),
        name: await send('GET', element + '/computedlabel'),
      };
      for (const [field, chromium] of Object.entries(expected)) {
        const row = { id, field, chromium, cdp: actual[field], classic: classic[field] };
        if (row.cdp !== chromium || (field !== 'description' && row.classic !== chromium)) mismatch.push(row);
        else verified.push(row);
      }
    }
    await send('DELETE', path);
  });
  let host = 'node';
  if (process.env.KS_HOST) host = 'native';
  console.log(JSON.stringify({
    host, chromium: reference.version(), wpt: manifest.revisions.wpt, fixtures: cases.length,
    verified, mismatch,
    'unavailable-platform-api': { type: 'aamtest', urls: 301, executed: 0, passed: 0 },
  }, null, 2));
  // The text collector inserts a space between adjacent inline children.
  // Keep the discrepancy in the report and fail on any new or changed difference.
  if (mismatch.length) assert.deepEqual(mismatch, [{
    id: 'adjacent-inline', field: 'name', chromium: 'From hostLabel 1',
    cdp: 'From host Label 1', classic: 'From host Label 1',
  }]);
} finally {
  fixture.closeAllConnections();
  fixture.close();
  await reference?.close();
}
