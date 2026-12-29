// Cross-frame form-associated custom element (FACE) reactions and connected
// SVG <script>/<style> .textContent execution/import regressions.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import http from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

const server = http.createServer((req, res) => {
  if (req.url === '/imported.css') {
    res.writeHead(200, {'content-type': 'text/css'});
    res.end('#svg-target { color: rgb(7, 8, 9); }');
    return;
  }
  res.writeHead(200, {'content-type': 'text/html'});
  res.end('<!doctype html><html><body><p id="svg-target">hi</p></body></html>');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);

  // 1. Cross-frame FACE reactions: iframe -> main (defined in iframe, adopted into main).
  const pageA = await browser.newPage();
  await pageA.goto(base + '/');
  const resA = await pageA.evaluate(async () => {
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    const iw = iframe.contentWindow;
    const log = [];
    iw.customElements.define('x-face-a', class extends iw.HTMLElement {
      static formAssociated = true;
      formDisabledCallback(d) { log.push(['disabled', d]); }
      formAssociatedCallback(f) { log.push(['form', f ? f.id : null]); }
    });
    const ctrl = iw.document.createElement('x-face-a');
    const form1 = document.createElement('form');
    form1.id = 'f1';
    const fs = document.createElement('fieldset');
    form1.append(fs);
    const form2 = document.createElement('form');
    document.body.append(form1, form2);

    fs.append(document.adoptNode(ctrl));
    const afterAdopt = log.splice(0);

    fs.setAttribute('disabled', '');
    const afterDisabled = log.splice(0);

    ctrl.setAttribute('form', 'f2');
    const afterFormAttr = log.splice(0);

    form2.setAttribute('id', 'f2');
    const afterFormId = log.splice(0);

    return {afterAdopt, afterDisabled, afterFormAttr, afterFormId};
  });
  assert.deepEqual(resA, {
    afterAdopt: [['form', 'f1']],
    afterDisabled: [['disabled', true]],
    afterFormAttr: [['form', null]],
    afterFormId: [['form', 'f2']],
  });

  // 2. Cross-frame FACE reactions: main -> late-created iframe.
  const pageB = await browser.newPage();
  await pageB.goto(base + '/');
  const resB = await pageB.evaluate(async () => {
    const log = [];
    customElements.define('x-face-b', class extends HTMLElement {
      static formAssociated = true;
      formDisabledCallback(d) { log.push(['disabled', d]); }
      formAssociatedCallback(f) { log.push(['form', f ? f.id : null]); }
    });
    const ctrl = document.createElement('x-face-b');

    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    const idoc = iframe.contentDocument;
    const form3 = idoc.createElement('form');
    form3.id = 'f3';
    const fs = idoc.createElement('fieldset');
    form3.append(fs);
    const form4 = idoc.createElement('form');
    idoc.body.append(form3, form4);

    fs.append(idoc.adoptNode(ctrl));
    const afterAdopt = log.splice(0);

    fs.setAttribute('disabled', '');
    const afterDisabled = log.splice(0);

    ctrl.setAttribute('form', 'f4');
    const afterFormAttr = log.splice(0);

    form4.setAttribute('id', 'f4');
    const afterFormId = log.splice(0);

    return {afterAdopt, afterDisabled, afterFormAttr, afterFormId};
  });
  assert.deepEqual(resB, {
    afterAdopt: [['form', 'f3']],
    afterDisabled: [['disabled', true]],
    afterFormAttr: [['form', null]],
    afterFormId: [['form', 'f4']],
  });

  // 3. Connected SVG <script> and SVG <style> .textContent must not bypass K.script / K.style.
  const pageC = await browser.newPage();
  await pageC.goto(base + '/');
  const resC = await pageC.evaluate(async () => {
    const SVG = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG, 'svg');
    document.body.append(svg);

    window.__svgScriptRan = 0;
    const sc = document.createElementNS(SVG, 'script');
    svg.append(sc);
    sc.textContent = 'window.__svgScriptRan = 42;';

    const st = document.createElementNS(SVG, 'style');
    svg.append(st);
    st.textContent = '@import url("/imported.css");';

    for (let i = 0; i < 40; i++) {
      if (getComputedStyle(document.getElementById('svg-target')).color === 'rgb(7, 8, 9)') break;
      await new Promise(r => setTimeout(r, 25));
    }
    return {
      scriptRan: window.__svgScriptRan,
      color: getComputedStyle(document.getElementById('svg-target')).color,
    };
  });
  assert.deepEqual(resC, {scriptRan: 42, color: 'rgb(7, 8, 9)'});

  console.log('ok cross-frame FACE and SVG script/style textContent');
} finally {
  server.close();
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
