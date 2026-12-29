// The names of XHTML elements keep their case in XML documents, and are upper
// case in HTML ones. What an element's tree is part of decides, wherever the
// element came from, for its names, for selectors and for its markup.
// KS_HOST names a native host; without it the Node host runs. --chromium compares.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const XHTML = 'http://www.w3.org/1999/xhtml';
const text = `<html xmlns="${XHTML}"><body id="b"><Div aB="1" id="d"><em/></Div><template id="t"><Em/></template></body></html>`;
const server = createServer((request, response) => {
  const xml = request.url !== '/';
  response.setHeader('content-type', xml ? 'application/xhtml+xml' : 'text/html');
  response.end(xml ? text : '<!doctype html><body><Div aB="1" id="d"><em></em></Div><template id="t"><Em></Em></template>');
}).listen(0, '127.0.0.1');
await once(server, 'listening');

let host, exited, browser;
if (process.argv.includes('--chromium')) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
else {
  const native = process.env.KS_HOST;
  host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
    {stdio: ['ignore', 'pipe', 'inherit']});
  exited = once(host, 'exit');
}

try {
  if (host) {
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const tab = await browser.newPage();
  for (const path of ['/', '/page.xhtml']) {
    await tab.goto(`http://127.0.0.1:${server.address().port}${path}`);
    const wrong = await tab.evaluate(async ([text, XHTML]) => {
      const wrong = [];
      // An element named name, in an XML document or not.
      const check = (what, e, name, xml) => {
        const shown = xml ? name : name.toUpperCase(), other = name === name.toLowerCase() ? name.toUpperCase() : name.toLowerCase();
        for (const [k, got, expected] of [['nodeName', e.nodeName, shown], ['tagName', e.tagName, shown],
          ['matches', e.matches(name), true], ['matches in another case', e.matches(other), !xml]])
          if (got !== expected) wrong.push(`${what}: ${k} is ${got}`);
      };
      const loaded = url => new Promise((done, failed) => {
        const request = new XMLHttpRequest();
        request.open('GET', url);
        request.responseType = 'document';
        request.onload = () => done(request.response);
        request.onerror = failed;
        request.send();
      });
      const parse = type => new DOMParser().parseFromString(text, type);
      const own = document.contentType !== 'text/html';
      const documents = [['the page', document, own], ['text/xml', parse('text/xml'), true], ['application/xhtml+xml', parse('application/xhtml+xml'), true],
        ['image/svg+xml', parse('image/svg+xml'), true], ['text/html', parse('text/html'), false], ['a request', await loaded('/page.xhtml'), true],
        ['a copy', parse('text/xml').cloneNode(true), true]];
      for (const [name, d, xml] of documents) {
        const make = (local, ...inside) => { const e = d.createElementNS(XHTML, local); e.append(...inside); return e; };
        const root = d.documentElement, div = d.getElementById('d'), first = xml ? 'Div' : 'div';
        check(`${name}: root`, root, 'html', xml);
        check(`${name}: element`, div, first, xml);
        check(`${name}: copy`, div.cloneNode(true).firstElementChild, 'em', xml);
        check(`${name}: made`, make(xml ? 'Q' : 'q'), xml ? 'Q' : 'q', xml);
        check(`${name}: template`, d.getElementById('t').content.firstElementChild, xml ? 'Em' : 'em', xml);
        if (div.matches('[ab]') !== !xml || !div.matches(xml ? '[aB]' : '[AB]') || div.getAttribute('AB') !== (xml ? null : '1')) wrong.push(`${name}: attributes`);
        if (d.getElementsByTagName('DIV').length !== (xml ? 0 : 1) || d.querySelectorAll('DIV').length !== (xml ? 0 : 1)) wrong.push(`${name}: lists`);
        // From one kind of document into the other, and out again.
        const moved = make('b', make('i')), inner = moved.firstChild;
        root.append(moved);
        document.documentElement.append(moved);
        check(`${name}: moved to the page`, inner, 'i', own);
        inner.remove();
        check(`${name}: taken out there`, inner, 'i', own);
        root.append(inner);
        check(`${name}: moved back`, inner, 'i', xml);
        inner.remove();
        moved.remove();
        check(`${name}: copy for the page`, document.importNode(div, true).firstElementChild, 'em', own);
        const outer = make('b', make('i')), child = outer.firstChild;
        outer.textContent = '';
        check(`${name}: replaced`, child, 'i', xml);
        const place = make('div');
        const shadow = place.attachShadow({mode: 'open'});
        shadow.innerHTML = '<b><i></i></b>';
        check(`${name}: shadow tree`, shadow.firstChild, 'b', xml);
        const markup = xml ? `<b xmlns="${XHTML}"><i></i></b>` : '<b><i></i></b>';
        if (shadow.innerHTML !== markup) wrong.push(`${name}: shadow tree is ${shadow.innerHTML}`);
        document.documentElement.append(place);
        check(`${name}: shadow tree in the page`, shadow.firstChild.firstChild, 'i', own);
        place.remove();
      }
      return wrong;
    }, [text, XHTML]);
    assert.deepEqual(wrong, [], path);
  }
  console.log('ok the names of elements in XML documents');
} finally {
  server.close();
  if (host) {
    host.kill();
    await Promise.race([exited, delay(2000)]);
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  } else await browser?.close();
}
process.exit();
