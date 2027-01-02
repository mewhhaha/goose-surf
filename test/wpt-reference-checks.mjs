// Exercise the patched executor with in-memory screenshots only. Each reference
// can declare either relation and can independently match the original pixels.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFileSync, readFileSync, symlinkSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ROOT} from './manifest.mjs';

export async function checkReferences(dir, upstream) {
  const file = join(dir, 'wpt-exec.mjs');
  for (const name of ['wpt-exec.mjs','wpt-ref-cache.mjs','wpt-shared.mjs'])
    copyFileSync(join(upstream,'scripts',name), join(dir,name));
  symlinkSync(join(ROOT,'test/wpt-transport.mjs'), join(dir,'wpt-transport.mjs'));
  symlinkSync(resolve(upstream,'node_modules'), join(dir,'node_modules'));
  execFileSync('git',['apply','--no-index',join(ROOT,'test/wpt-exec.patch')],{cwd:dir});

  // Export the same functions the runner calls, without starting the CLI.
  const parts = readFileSync(file,'utf8').split('\nmain().catch(');
  assert.equal(parts.length,2);
  writeFileSync(file, parts[0].replace('function readReftest() {',
    'function readReftest(document, location) {') +
    '\nexport {readReftest, runReftest, runCrashTest, runOne, classifyTest, setManifestTypes, PNG};\n');
  const {readReftest,runReftest,runCrashTest,runOne,classifyTest,setManifestTypes,PNG} = await import(pathToFileURL(file));
  const images = [0,200].map(level => {
    const png = new PNG({width:2,height:1});
    png.data.fill(255);
    png.data[1] = level;
    return PNG.sync.write(png);
  });

  // A successful positive cannot substitute for a missing negative image.
  // Retain the pinned executor's existing global fuzzy tolerance for matches.
  const location = new URL('http://localhost/control/test.html');
  const control = {
    rel:'match', href:new URL('match.html',location).href,
    alternatives:[{rel:'mismatch',href:new URL('different.html',location).href}],
    origin:location.origin, pathname:location.pathname, testPath:location.pathname,
    fuzzy:'maxDifference=0-200;totalPixels=0-1'
  };
  let ref, unavailable = true;
  const page = {
    url:()=>location.href, evaluate:async fn=>typeof fn==='string' ? 0 : false,
    async goto(href) { ref = href; return {status:()=>200}; },
    async screenshot() {
      if (unavailable && ref === control.alternatives[0].href) throw Error('no reference pixels');
      if (!ref) return images[0];
      return ref === control.href ? images[1] : images[0];
    }
  };
  const missing = await runReftest(page,control,31000,Date.now()+31000);
  assert.equal(missing.actual,'ERROR');
  assert.match(missing.reason,/no reference pixels/);
  ref = undefined;
  unavailable = false;
  const identical = await runReftest(page,control,31000,Date.now()+31000);
  assert.equal(identical.actual,'FAIL');
  assert.equal(identical.reftest.href,control.alternatives[0].href);
  assert.match(identical.reason,/byte-equal but mismatch expected/);

  const makePng = (pixels) => {
    const png = new PNG({width:pixels.length, height:1});
    for (let i = 0; i < pixels.length; i++) {
      const [r, g, b, a = 255] = pixels[i];
      png.data[i * 4] = r;
      png.data[i * 4 + 1] = g;
      png.data[i * 4 + 2] = b;
      png.data[i * 4 + 3] = a;
    }
    return PNG.sync.write(png);
  };
  const makeMockPage = (docs, startUrl) => {
    let current = startUrl;
    let shots = 0;
    const makeDocObj = (url, spec) => {
      const links = (spec.links ?? []).map(({rel, href}, i) => ({
        localName: spec.prefixed && i ? 'h:link' : 'link',
        rel,
        href: new URL(href, url).href,
        getAttribute(k) { return k === 'rel' ? rel : href; },
      }));
      const metas = (spec.fuzzy ?? []).map((content,i) => ({
        localName: spec.prefixed && i ? 'h:meta' : 'meta',
        getAttribute(k) { return k === 'content' ? content : 'fuzzy'; },
      }));
      return {
        baseURI: url,
        documentElement: { classList: { contains: () => Boolean(spec.waiting) } },
        querySelector: () => null,
        querySelectorAll(q) {
          if (q.startsWith('link')) return links.filter(l=>l.localName==='link');
          if (q.startsWith('[rel')) return links;
          if (q.startsWith('meta')) return metas.filter(m=>m.localName==='meta');
          if (q.includes('fuzzy')) return metas;
          return [];
        },
      };
    };
    return {
      get shots() { return shots; },
      url: () => current,
      async goto(href) {
        current = href;
        const spec = docs[href];
        if (spec?.networkError) throw Error('network error');
        if (spec?.noResponse) return null;
        if (!spec || spec.status >= 400) {
          return { status: () => spec?.status ?? 404 };
        }
        return { status: () => spec.status ?? 200 };
      },
      async evaluate(fn) {
        const spec = docs[current];
        if (typeof fn === 'string' && spec?.imagesError) throw Error('context lost');
        if (typeof fn === 'string') return 0;
        if (fn === readReftest) {
          if (spec?.metaError) throw new Error(spec.metaError);
          if (!spec?.links?.length) return null;
          return readReftest(makeDocObj(current, spec), new URL(current));
        }
        return Boolean(spec?.waiting);
      },
      async screenshot() {
        const spec = docs[current];
        if (spec?.slow) await new Promise(resolve=>setTimeout(resolve,150));
        if (spec?.shotError) throw new Error(spec.shotError);
        if (current === startUrl) shots++;
        return spec.png;
      },
    };
  };
  const runFixture = async (docs, startUrl, timeout = 31000) => {
    const start = new URL(startUrl);
    const page = makeMockPage(docs, startUrl);
    const info = await page.evaluate(readReftest);
    assert(info, `expected reftest links on ${startUrl}`);
    const result = await runReftest(page, {
      ...info,
      origin: start.origin,
      pathname: start.pathname,
      hrefUrl: start.href,
      testPath: start.pathname + start.search,
    }, timeout, Date.now() + timeout);
    return { result, shots: page.shots };
  };

  const pGreen = makePng([[0, 128, 0], [0, 128, 0]]);
  const pRed = makePng([[255, 0, 0], [255, 0, 0]]);
  const pBlue = makePng([[0, 0, 255], [0, 0, 255]]);
  const pDiff1_200 = makePng([[0, 128, 0], [200, 128, 0]]);
  const pDiff1_50 = makePng([[0, 128, 0], [50, 128, 0]]);
  const pDiff2_200 = makePng([[200, 128, 0], [200, 128, 0]]);

  // Nested chain A == B != C (like #201) retains both depth-1 and depth-2 comparisons.
  {
    const base = 'http://localhost/nested-ok/';
    const docs = {
      [base + 'test.html']: { png: pGreen, links: [{ rel: 'match', href: 'ref.html' }] },
      [base + 'ref.html']: { png: pGreen, links: [{ rel: 'mismatch', href: 'notref.html' }] },
      [base + 'notref.html']: { png: pRed },
    };
    const { result, shots } = await runFixture(docs, base + 'test.html');
    assert.equal(result.actual, 'PASS');
    assert.equal(shots, 1);
    assert.equal(result.reftest.nested, true);
    assert.equal(result.reftest.comparisons.length, 2);
    assert.equal(result.reftest.comparisons[0].depth, 1);
    assert.equal(result.reftest.comparisons[1].depth, 2);
    assert.equal(result.reftest.comparisons[1].rel, 'mismatch');
    // Cached nested reference still traverses depth-2 on a second test sharing ref.html.
    docs[base + 'test2.html'] = { png: pGreen, links: [{ rel: 'match', href: 'ref.html' }] };
    const { result: second } = await runFixture(docs, base + 'test2.html');
    assert.equal(second.actual, 'PASS');
    assert.equal(second.reftest.comparisons.length, 2);
    assert.equal(second.reftest.comparisons[0].refCached, true);
    assert.equal(second.reftest.comparisons[1].depth, 2);
  }

  // Nested failure A == B == C where B != C must FAIL and retain both links.
  {
    const base = 'http://localhost/nested-fail/';
    const docs = {
      [base + 'test.html']: { png: pGreen, links: [{ rel: 'match', href: 'ref.html' }] },
      [base + 'ref.html']: { png: pGreen, links: [{ rel: 'match', href: 'leaf.html' }] },
      [base + 'leaf.html']: { png: pRed },
    };
    const { result } = await runFixture(docs, base + 'test.html');
    assert.equal(result.actual, 'FAIL');
    assert.equal(result.reftest.comparisons.length, 2);
    assert.equal(result.reftest.comparisons[0].match, true);
    assert.equal(result.reftest.comparisons[1].match, false);
  }

  // Disjunction over nested positives: first positive fails at depth 2, second positive succeeds.
  {
    const base = 'http://localhost/nested-or/';
    const docs = {
      [base + 'test.html']: {
        png: pGreen,
        links: [{ rel: 'match', href: 'bad-branch.html' }, { rel: 'match', href: 'good-branch.html' }],
      },
      [base + 'bad-branch.html']: { png: pGreen, links: [{ rel: 'match', href: 'red.html' }] },
      [base + 'red.html']: { png: pRed },
      [base + 'good-branch.html']: { png: pGreen, links: [{ rel: 'mismatch', href: 'blue.html' }] },
      [base + 'blue.html']: { png: pBlue },
    };
    const { result } = await runFixture(docs, base + 'test.html');
    assert.equal(result.actual, 'PASS');
    assert.equal(result.reftest.comparisons.length, 4);
  }

  // References that lead back to the test end where a pair comes again, in either direction.
  // Every pair counts once, and a page that must match and differ from another one fails.
  for (const [name, actual, compared, docs] of [
    ['self', 'PASS', 1, {
      'http://localhost/cyc-self/a.html': { png: pGreen, links: [{ rel: 'match', href: 'a.html' }] },
    }],
    ['match-3', 'PASS', 3, {
      'http://localhost/cyc-3/a.html': { png: pGreen, links: [{ rel: 'match', href: 'b.html' }] },
      'http://localhost/cyc-3/b.html': { png: pGreen, links: [{ rel: 'match', href: 'c.html' }] },
      'http://localhost/cyc-3/c.html': { png: pGreen, links: [{ rel: 'match', href: 'a.html' }] },
    }],
    ['last-of-3-differs', 'FAIL', 3, {
      'http://localhost/cyc-3d/a.html': { png: pGreen, links: [{ rel: 'match', href: 'b.html' }] },
      'http://localhost/cyc-3d/b.html': { png: pGreen, links: [{ rel: 'match', href: 'c.html' }] },
      'http://localhost/cyc-3d/c.html': { png: pGreen, links: [{ rel: 'mismatch', href: 'a.html' }] },
    }],
    ['mismatch-both-ways', 'PASS', 1, {
      'http://localhost/cyc-mm2/a.html': { png: pGreen, links: [{ rel: 'mismatch', href: 'b.html' }] },
      'http://localhost/cyc-mm2/b.html': { png: pRed, links: [{ rel: 'mismatch', href: 'a.html' }] },
    }],
    ['mismatch-2', 'FAIL', 2, {
      'http://localhost/cyc-mm/a.html': { png: pGreen, links: [{ rel: 'match', href: 'b.html' }] },
      'http://localhost/cyc-mm/b.html': { png: pGreen, links: [{ rel: 'mismatch', href: 'a.html' }] },
    }],
  ]) {
    const startUrl = Object.keys(docs)[0];
    const { result } = await runFixture(docs, startUrl);
    assert.equal(result.actual, actual, name);
    assert.equal(result.reftest.comparisons.length, compared, name);
  }

  // Eight pages that all differ from each other have 28 pairs, and any number of ways around.
  for (const [name, last, actual] of [['all', 7, 'PASS'], ['not-all', 3, 'FAIL']]) {
    const pages = [...'abcdefgh'].map(n => `http://localhost/${name}-differ/${n}.html`);
    const docs = Object.fromEntries(pages.map((page, i) => [page, {
      png: makePng([[(i === 7 ? last : i) * 30, 0, 0], [0, 0, 0]]),
      links: pages.filter(p => p !== page).map(href => ({ rel: 'mismatch', href })),
    }]));
    const { result } = await runFixture(docs, pages[0]);
    assert.equal(result.actual, actual, name);
    if (actual === 'PASS') assert.equal(result.reftest.comparisons.length, 28);
  }

  // Missing HTTP 404 target on a mismatch link must ERROR (never falsely pass).
  {
    const base = 'http://localhost/missing-404/';
    const docs = {
      [base + 'test.html']: { png: pGreen, links: [{ rel: 'mismatch', href: 'absent.html' }] },
    };
    const { result } = await runFixture(docs, base + 'test.html');
    assert.equal(result.actual, 'ERROR');
    assert.match(result.reason, /HTTP 404/);
    assert.equal(result.reftest.comparisons.length, 1);
  }

  // Per-reference fuzzy applies ONLY to its declared link, never leaking to sibling mismatch.
  {
    const base = 'http://localhost/per-ref-fuzzy/';
    const docs = {
      [base + 'test.html']: {
        png: pGreen,
        links: [
          { rel: 'match', href: 'ref-fuzzy.html' },
          { rel: 'mismatch', href: 'ref-exact-mismatch.html' },
        ],
        fuzzy: ['ref-fuzzy.html:0-200;0-1'],
      },
      [base + 'ref-fuzzy.html']: { png: pDiff1_200 },
      [base + 'ref-exact-mismatch.html']: { png: pDiff1_50 },
    };
    const { result } = await runFixture(docs, base + 'test.html');
    assert.equal(result.actual, 'PASS');
    assert.deepEqual(result.reftest.comparisons[0].fuzzy, {
      minDiff: 0, maxDiff: 200, minPixels: 0, maxPixels: 1, target: base + 'ref-fuzzy.html',
    });
    assert.equal(result.reftest.comparisons[1].fuzzy, null);

    // Same images with global unqualified fuzzy MUST fail mismatch because delta=50 is within 0-200;0-1.
    const globalDocs = {
      [base + 'global.html']: {
        png: pGreen,
        links: [
          { rel: 'match', href: 'ref-fuzzy.html' },
          { rel: 'mismatch', href: 'ref-exact-mismatch.html' },
        ],
        fuzzy: ['0-200;0-1'],
      },
      [base + 'ref-fuzzy.html']: { png: pDiff1_200 },
      [base + 'ref-exact-mismatch.html']: { png: pDiff1_50 },
    };
    const { result: globalRes } = await runFixture(globalDocs, base + 'global.html');
    assert.equal(globalRes.actual, 'FAIL');
  }

  // Exact inclusive fuzzy lower/upper bounds, zero-diff exemptions, nested-target fuzzy, and malformed fuzzy rejection.
  {
    const base = 'http://localhost/fuzzy-bounds/';
    // Exact 200;1 matches pDiff1_200, rejects byte-equal (pGreen), rejects delta=50, rejects 2 pixels.
    for (const [name, png, fuzzy, expected] of [
      ['both-positive-minima', pGreen, ['./r.html:1-5;1-10'], 'FAIL'],
      ['exact-in-range', pDiff1_200, ['r.html:200;1'], 'PASS'],
      ['exact-byte-equal-below-min', pGreen, ['r.html:200;1'], 'FAIL'],
      ['below-min-diff', pDiff1_50, ['r.html:200;1'], 'FAIL'],
      ['above-max-diff', pDiff1_200, ['r.html:128;1'], 'FAIL'],
      ['above-max-pixels', pDiff2_200, ['r.html:200;1'], 'FAIL'],
      ['zero-diff-min-pixels-0', pGreen, ['r.html:128;0-1'], 'PASS'],
      ['zero-diff-min-diff-0', pGreen, ['r.html:0-128;1'], 'PASS'],
      ['unmatched-target', pGreen, ['other.html:0-200;0-1'], 'ERROR'],
      ['malformed-bounds', pGreen, ['r.html:10-5;0-1'], 'ERROR'],
    ]) {
      const docs = {
        [base + name + '.html']: { png: pGreen, links: [{ rel: 'match', href: 'r.html' }], fuzzy },
        [base + 'r.html']: { png },
      };
      // Use distinct target URL per subcase so refShotCache stays isolated.
      docs[base + name + '.html'].links[0].href = name + '-r.html';
      docs[base + name + '.html'].fuzzy = fuzzy.map(f => f.replace('r.html:', name + '-r.html:'));
      docs[base + name + '-r.html'] = { png };
      const { result } = await runFixture(docs, base + name + '.html');
      assert.equal(result.actual, expected, name);
    }

    // Multiple <meta name=fuzzy>: specific overrides default; nested target applies its own fuzzy.
    const nestedFuzzyDocs = {
      [base + 'nf-root.html']: {
        png: pGreen,
        links: [
          { rel: 'match', href: 'nf-mid.html' },
          { rel: 'mismatch', href: 'nf-neg.html' },
        ],
        fuzzy: ['0-10;0-1', 'nf-mid.html:0-50;0-1'],
      },
      [base + 'nf-mid.html']: {
        png: pDiff1_50,
        links: [{ rel: 'match', href: 'nf-leaf.html' }],
        fuzzy: ['nf-leaf.html:150-200;1-1'],
      },
      [base + 'nf-leaf.html']: { png: pDiff1_200 }, // delta vs nf-mid is 150 on 1 pixel!
      [base + 'nf-neg.html']: { png: pDiff1_50 },   // delta vs nf-root is 50 > default maxDiff=10 -> mismatch PASS!
    };
    const { result: nfRes } = await runFixture(nestedFuzzyDocs, base + 'nf-root.html');
    assert.equal(nfRes.actual, 'PASS');
    assert.equal(nfRes.reftest.comparisons.length, 3);
    assert.equal(nfRes.reftest.comparisons[0].fuzzy.maxDiff, 50);
    assert.equal(nfRes.reftest.comparisons[1].depth, 2);
    assert.equal(nfRes.reftest.comparisons[1].fuzzy.minDiff, 150);
    assert.equal(nfRes.reftest.comparisons[2].fuzzy.maxDiff, 10);
  }

  // Each leg of this diamond needs what the shared node and its child gave, compared once.
  {
    const base = 'http://localhost/diamond/';
    const docs = {
      [base + 'a']: { png: pGreen, links: [{rel:'mismatch', href:'b'}, {rel:'mismatch', href:'c'}] },
      [base + 'b']: { png: pRed, links: [{rel:'match', href:'d'}] },
      [base + 'c']: { png: pBlue, links: [{rel:'mismatch', href:'d'}] },
      [base + 'd']: { png: pRed, links: [{rel:'match', href:'e'}] },
      [base + 'e']: { png: pRed },
    };
    const {result} = await runFixture(docs, base + 'a');
    assert.equal(result.actual, 'PASS');
    assert.deepEqual(result.reftest.comparisons.map(c => [c.depth, c.to.slice(-1), c.refCached]), [
      [1,'b',false], [2,'d',false], [3,'e',false], [1,'c',false], [2,'d',true],
    ]);
    // The first of these legs may fail for the sake of the child, and then so does the other one.
    const or = 'http://localhost/diamond-or/';
    const {result: failed} = await runFixture({
      [or + 'a']: { png: pRed, links: [{rel:'match', href:'b'}, {rel:'match', href:'c'}] },
      [or + 'b']: { png: pRed, links: [{rel:'match', href:'d'}] },
      [or + 'c']: { png: pRed, links: [{rel:'match', href:'d'}] },
      [or + 'd']: { png: pRed, links: [{rel:'match', href:'e'}] },
      [or + 'e']: { png: pBlue },
    }, or + 'a');
    assert.equal(failed.actual, 'FAIL');
    assert.deepEqual(failed.reftest.comparisons.map(c => [c.depth, c.to.slice(-1), c.match]), [
      [1,'b',true], [2,'d',true], [3,'e',false], [1,'c',true], [2,'d',true],
    ]);
  }

  for (const [name, failure, expected] of [
    ['http', {status:503}, 'ERROR'],
    ['network', {networkError:true}, 'ERROR'],
    ['no-response', {noResponse:true}, 'ERROR'],
    ['metadata', {metaError:'interrupted'}, 'ERROR'],
    ['screenshot', {shotError:'interrupted'}, 'ERROR'],
    ['unsettled', {imagesError:true}, 'TIMEOUT'],
    ['late-shot', {slow:true}, 'TIMEOUT'],
    ['wait', {waiting:true}, 'TIMEOUT'],
  ]) {
    const base = 'http://localhost/errors-' + name + '/';
    const docs = {
      [base + 'a']: {png:pGreen, links:[{rel:'match', href:'b'}]},
      [base + 'b']: {png:pGreen, links:[{rel:'mismatch', href:'c'}]},
      [base + 'c']: {png:pRed, ...failure},
    };
    const {result} = await runFixture(docs, base + 'a', 100);
    assert.equal(result.actual, expected, name);
    assert.equal(result.reftest.comparisons[1].actual, expected);
    assert.equal(result.reftest.diffPixels, -1);
  }

  {
    const base = 'http://localhost/deep/';
    const docs = {};
    for (let i = 0; i <= 32; i++) {
      docs[base+i] = {png:pGreen, links:[{rel:'match', href:String(i+1)}]};
    }
    const {result} = await runFixture(docs, base+'0');
    assert.equal(result.actual, 'ERROR');
    assert.equal(result.reftest.comparisons.at(-1).depth, 33);
    assert.match(result.reason, /depth exceeded/);
  }

  // Mixed namespaces, query and fragment identity, relative targets and cache isolation.
  {
    const base = 'http://localhost/sub/';
    const ref = 'ref.html?q=a:b#one';
    const other = 'ref.html?q=a:b#two';
    const docs = {
      [base+'a']: {png:pGreen, links:[{rel:'match',href:ref},{rel:'mismatch',href:other}],
        fuzzy:['0-1;0-1', '../sub/'+ref+':0-50;0-1'], prefixed:true},
      [base+'b']: {png:pGreen, links:[{rel:'match',href:ref}]},
      [base+ref]: {png:pDiff1_50},
      [base+other]: {png:pDiff1_50},
    };
    const {result} = await runFixture(docs, base+'a');
    assert.equal(result.actual, 'PASS');
    assert.deepEqual(result.reftest.comparisons.map(c=>c.fuzzy.target), [base+ref, null]);
    const second = await runFixture(docs, base+'b');
    assert.equal(second.result.actual, 'FAIL');
    assert.equal(second.result.reftest.comparisons[0].refCached, true);
    for (const fuzzy of [[null], ['#wrong:1;1'], ['./'+ref+':0-50;0-1', ref+':0-1;0-1']]) {
      docs[base+'b'].fuzzy = fuzzy;
      assert.equal((await runFixture(docs, base+'b')).result.actual, 'ERROR');
    }
  }

  let count = 0;
  for (let n=1; n<=4; n++) {
    for (let mask=0; mask<4**n; mask++) {
      const location = new URL('http://localhost/' + count + '/test.html');
      const links = Array.from({length:n}, (_,i) => ({
        localName:'link', rel: mask & (1 << i) ? 'match' : 'mismatch',
        href: new URL(i+'.html', location).href,
        different: !!(mask & (1 << (i+n))),
        getAttribute(key) { return this[key]; }
      }));
      const document = {
        baseURI:location.href, documentElement:{classList:{contains:()=>false}},
        querySelector:()=>null, querySelectorAll:q=>q.includes('rel=') ? links : []
      };
      const info = readReftest(document, location);
      let active, shots = 0;
      const page = {
        url:()=>location.href,
        evaluate:async fn=>typeof fn === 'string' ? 0 : false,
        async goto(href) { active = links.find(link=>link.href===href); assert(active); return {status:()=>200}; },
        async screenshot() {
          if (!active) shots++;
          return images[active?.different ? 1 : 0];
        }
      };
      const result = await runReftest(page, {...info, origin:location.origin,
        pathname:location.pathname, testPath:location.pathname},31000,Date.now()+31000);
      const matches = links.filter(link=>link.rel==='match');
      const mismatches = links.filter(link=>link.rel==='mismatch');
      const pass = (!matches.length || matches.some(link=>!link.different)) &&
        mismatches.every(link=>link.different);
      assert.equal(result.actual, pass ? 'PASS' : 'FAIL', JSON.stringify(links));
      assert.equal(shots,1,'all references must use one test image');
      count++;
    }
  }

  // Neither the test nor its reference is shot before its web fonts are there.
  {
    const before = globalThis.document, always = Promise.resolve();
    let run = 0;
    const shoot = async (lateReference, never, wait = 5000) => {
      // References are kept by their URL.
      const location = new URL(`http://localhost/fonts-${++run}/test.html`), reference = new URL('match.html', location);
      const late = (lateReference ? reference : location).pathname;
      let at = location.pathname, loaded = true;
      const early = [], open = () => {
        const mine = at, slow = mine === late;
        loaded = !slow;
        const ready = never && slow ? new Promise(() => {}) : slow ? new Promise(done => setTimeout(done, 60)).then(() => { loaded ||= at === mine; }) : always;
        globalThis.document = { readyState:'complete', fonts:{ready}, documentElement:{getBoundingClientRect() {}, classList:{contains:()=>false}} };
      };
      open();
      const page = {
        url:()=>location.href,
        evaluate:async (fn, ...args)=>typeof fn === 'string' ? 0 : args.length ? fn(...args) : false,
        async goto(href) { at = new URL(href).pathname; open(); return {status:()=>200}; },
        async screenshot() { if (!loaded) early.push(at); return images[0]; },
      };
      const result = await runReftest(page, {rel:'match', href:reference.href, origin:location.origin, pathname:location.pathname, testPath:location.pathname}, wait, Date.now()+wait);
      return [result.actual, early, /fonts did not load/.test(result.reason)];
    };
    try {
      for (const late of [false, true]) {
        assert.deepEqual(await shoot(late, false), ['PASS', [], false]);
        assert.deepEqual(await shoot(late, true, 300), ['TIMEOUT', [], true]);
      }
    } finally { globalThis.document = before; }
  }
  console.log('WPT reference combinations checked',count,'plus missing and fuzzy reference controls');

  // --- Issue #478: Authoritative manifest-type routing & genuine crash completion ---
  // 1. Explicit manifest types override filename heuristics in both directions.
  for (const url of [
    '/IndexedDB/crashtests/create-index.any.html',
    '/IndexedDB/crashtests/create-index.any.worker.html',
    '/WebCryptoAPI/import_export/crashtests/importKey-unsettled-promise.https.any.html',
    '/streams/readable-streams/cross-realm-crash.window.html',
    '/webtransport/datagram-cancel-crash.https.sub.window.html',
    '/crashtests/forced-testharness-crash.html',
  ]) {
    const r = classifyTest(url, 'testharness');
    assert.deepEqual(r, {
      manifestType: 'testharness', isCrashTest: false, wantsPrintMedia: false,
      isPrintCrashTest: false, requireReftest: false, skipReftestDetect: true,
    }, url);
  }
  for (const url of [
    '/svg/animations/animated-classname-crash.svg',
    '/svg/styling/font-size-number-calc-crash.svg',
    '/xml/xslt/strip-space-crash.xml',
    '/xml/xslt/xslt-reparent-custom-element-crash.xml',
    '/xml/xslt/xslt-reparent-root-crash.xml',
    '/custom/no-suffix-crashtest.html',
  ]) {
    const r = classifyTest(url, 'crashtest');
    assert.deepEqual(r, {
      manifestType: 'crashtest', isCrashTest: true, wantsPrintMedia: false,
      isPrintCrashTest: false, requireReftest: false, skipReftestDetect: true,
    }, url);
  }
  for (const url of [
    '/css/css-multicol/crashtests/multicol-at-page-boundary-print.html',
    '/css/css-page/crashtests/negative-margin-print.html',
    '/css/css-page/crashtests/root-element-remove-print.html',
  ]) {
    const r = classifyTest(url, 'crashtest');
    assert.deepEqual(r, {
      manifestType: 'crashtest', isCrashTest: true, wantsPrintMedia: false,
      isPrintCrashTest: true, requireReftest: false, skipReftestDetect: true,
    }, url);
  }
  assert.deepEqual(
    classifyTest('/css/printing/animated-image-print-image-orientation-none.html', 'reftest'),
    {
      manifestType: 'reftest', isCrashTest: false, wantsPrintMedia: false,
      isPrintCrashTest: false, requireReftest: true, skipReftestDetect: false,
    },
  );
  assert.deepEqual(
    classifyTest('/css/css-page/page-box-001-print.html', 'print-reftest'),
    {
      manifestType: 'print-reftest', isCrashTest: false, wantsPrintMedia: true,
      isPrintCrashTest: false, requireReftest: true, skipReftestDetect: false,
    },
  );
  assert.throws(() => classifyTest('/a.html', 'invalid-type'), /invalid manifest type/);

  // Fallback without manifest mirrors WPT sourcefile.py (no /css/printing/ or wrapper false positives).
  assert.equal(classifyTest('/IndexedDB/crashtests/create-index.any.html', null).isCrashTest, false);
  assert.equal(classifyTest('/streams/readable-streams/cross-realm-crash.window.html', null).isCrashTest, false);
  assert.equal(classifyTest('/svg/animations/animated-classname-crash.svg', null).isCrashTest, true);
  assert.equal(classifyTest('/xml/xslt/strip-space-crash.xml', null).isCrashTest, true);
  assert.equal(
    classifyTest('/html/canvas/offscreen/manual/the-offscreen-canvas/offscreencanvas.transfercontrol.to.offscreen-crash.html', null).isCrashTest,
    true,
  );
  assert.equal(classifyTest('/css/printing/animated-image-print-image-orientation-none.html', null).wantsPrintMedia, false);
  assert.equal(classifyTest('/css/css-page/crashtests/negative-margin-print.html', null).isPrintCrashTest, true);
  assert.equal(classifyTest('/css/css-break/abspos-in-clipped-overflow-print.html', null).wantsPrintMedia, true);

  // 2. Genuine crash completion vs timeouts (hung test-wait / reftest-wait / loading), HTTP errors, and CRASH.
  const makeCrashPage = ({ states = [], evalError = null, cdpCalls = [], pdfResult = { data: 'JVBERi0xLjQK' }, pdfError = null, mediaError = null } = {}) => {
    let idx = 0;
    let dispatched = 0;
    const session = {
      async send(method, params) {
        cdpCalls.push([method, params]);
        if (method === 'Emulation.setEmulatedMedia' && mediaError) throw mediaError;
        if (method === 'Page.printToPDF') {
          if (pdfError) throw pdfError;
          return pdfResult;
        }
        return {};
      },
      async detach() { cdpCalls.push(['detach', null]); },
    };
    return {
      get dispatched() { return dispatched; },
      on() {}, off() {},
      async evaluateOnNewDocument() { return { identifier: '1' }; },
      async removeScriptToEvaluateOnNewDocument() {},
      async goto() { return { status: () => 200 }; },
      target: () => ({ createCDPSession: async () => session }),
      async evaluate(fn, arg) {
        if (evalError) {
          const err = typeof evalError === 'function' ? evalError(idx++) : evalError;
          if (err) throw err;
        }
        if (typeof fn === 'string') return 1;
        if (fn.length === 0) {
          cdpCalls.push(['paint']);
          return true;
        }
        const state = states[Math.min(idx++, states.length - 1)];
        const out = { ...state, settled: false, dispatched: false };
        if (out.ready !== 'complete') return out;
        if (out.waiting) {
          if (arg) {
            out.dispatched = true;
            dispatched++;
          }
          return out;
        }
        out.settled = true;
        return out;
      },
    };
  };

  // Normal settled SVG crashtest -> PASS.
  {
    const p = makeCrashPage({
      states: [{ ready: 'complete', waiting: false, waitClass: null, origin: 'http://web-platform.test:8000', path: '/svg/a-crash.svg', url: 'http://web-platform.test:8000/svg/a-crash.svg' }],
    });
    const res = await runCrashTest(p, '/svg/a-crash.svg', Date.now() + 2000);
    assert.equal(res.actual, 'PASS');
    assert.equal(res.source, 'crashtest');
    assert.match(res.reason, /^crashtest: loaded without crashing/);
  }
  // Crashtest clearing test-wait after TestRendered -> dispatches once and returns PASS.
  {
    const baseState = { ready: 'complete', origin: 'http://web-platform.test:8000', path: '/wait-crash.html', url: 'http://web-platform.test:8000/wait-crash.html' };
    const p = makeCrashPage({
      states: [
        { ...baseState, waiting: true, waitClass: 'test-wait' },
        { ...baseState, waiting: false, waitClass: null },
      ],
    });
    const res = await runCrashTest(p, '/wait-crash.html', Date.now() + 2000);
    assert.equal(res.actual, 'PASS');
    assert.equal(p.dispatched, 1);
  }
  // Hung test-wait -> TIMEOUT (never PASS!).
  {
    const p = makeCrashPage({
      states: [{ ready: 'complete', waiting: true, waitClass: 'test-wait', origin: 'http://web-platform.test:8000', path: '/hung-tw-crash.html', url: 'http://web-platform.test:8000/hung-tw-crash.html' }],
    });
    const res = await runCrashTest(p, '/hung-tw-crash.html', Date.now() + 180);
    assert.equal(res.actual, 'TIMEOUT');
    assert.match(res.reason, /test-wait never cleared/);
  }
  // Hung reftest-wait -> TIMEOUT (never PASS!).
  {
    const p = makeCrashPage({
      states: [{ ready: 'complete', waiting: true, waitClass: 'reftest-wait', origin: 'http://web-platform.test:8000', path: '/hung-rw-crash.html', url: 'http://web-platform.test:8000/hung-rw-crash.html' }],
    });
    const res = await runCrashTest(p, '/hung-rw-crash.html', Date.now() + 180);
    assert.equal(res.actual, 'TIMEOUT');
    assert.match(res.reason, /reftest-wait never cleared/);
  }
  // Stuck at readyState === 'loading' -> TIMEOUT (never PASS!).
  {
    const p = makeCrashPage({
      states: [{ ready: 'loading', waiting: false, waitClass: null, origin: 'http://web-platform.test:8000', path: '/xml/xslt/strip-space-crash.xml', url: 'http://web-platform.test:8000/xml/xslt/strip-space-crash.xml' }],
    });
    const res = await runCrashTest(p, '/xml/xslt/strip-space-crash.xml', Date.now() + 180);
    assert.equal(res.actual, 'TIMEOUT');
    assert.match(res.reason, /never finished loading/);
  }
  // Browser/target crash during probe -> CRASH.
  {
    const p = makeCrashPage({ evalError: new Error('Session closed. Most likely the page has been closed.') });
    const res = await runCrashTest(p, '/boom-crash.html', Date.now() + 2000);
    assert.equal(res.actual, 'CRASH');
    assert.match(res.reason, /page unreachable/);
  }
  // A stale variant or an about:blank replacement cannot satisfy a print test.
  {
    const p = makeCrashPage({ states: [{ ready: 'complete', url: 'http://web-platform.test:8000/a.html?old' }] });
    const res = await runCrashTest(p, '/a.html?new', Date.now() + 100);
    assert.equal(res.actual, 'TIMEOUT');
    const blank = makeCrashPage({ states: [{ ready: 'complete', url: 'about:blank' }] });
    const replaced = await runCrashTest(blank, '/a-print.html', Date.now() + 100,
      { departed: () => true, printMedia: true });
    assert.equal(replaced.actual, 'TIMEOUT');
  }
  try {
    setManifestTypes({ defaultType: 'crashtest', byPath: null });
    const printPath = '/css/css-page/crashtests/negative-margin-print.html';
    const states = [{ ready: 'complete', url: 'http://web-platform.test:8000' + printPath }];
    for (const [options, expected, message] of [
      [{}, 'PASS', /loaded and printed without crashing/],
      [{ pdfError: new Error('Target closed') }, 'CRASH', /Target closed/],
      [{ pdfError: new Error('Protocol error (Page.printToPDF): Printing failed') }, 'ERROR', /Printing failed/],
      [{ pdfResult: { data: '' } }, 'ERROR', /empty PDF/],
      [{ pdfResult: { data: '   ' } }, 'ERROR', /empty PDF/],
      [{ pdfResult: { data: 'YmFk' } }, 'ERROR', /invalid PDF header/],
      [{ pdfError: new Error('timed out') }, 'TIMEOUT', /timed out/],
    ]) {
      const cdpCalls = [];
      const page = makeCrashPage({ states, cdpCalls, ...options });
      const result = await runOne(page, printPath, 'PASS', 2000, null, null);
      assert.equal(result.actual, expected);
      assert.match(result.reason, message);
      const sequence = ['', 'print', 'paint', 'Page.printToPDF', ''];
      if (expected === 'PASS') sequence.push('paint');
      sequence.push('detach');
      assert.deepEqual(cdpCalls.map(([method, params]) => params?.media ?? method), sequence);
    }
    {
      const cdpCalls = [];
      const page = makeCrashPage({ states, cdpCalls, mediaError: new Error('media unavailable') });
      assert.equal((await runOne(page, printPath, 'PASS', 2000)).actual, 'ERROR');
      assert.deepEqual(cdpCalls.map(([method]) => method), ['Emulation.setEmulatedMedia', 'detach']);
    }

    {
      const page = makeCrashPage({ states });
      let detached = false;
      let resets = 0;
      const session = await page.target().createCDPSession();
      const send = session.send;
      session.send = async (method, params) => {
        if (params.media === '' && ++resets > 1) throw new Error('restore failed');
        return send(method, params);
      };
      session.detach = async () => { detached = true; };
      const result = await runOne(page, printPath, 'PASS', 2000);
      assert.equal(result.actual, 'ERROR');
      assert.equal(result.recyclePage, true);
      assert(detached);
    }
    {
      const page = makeCrashPage({ states });
      let notifyCrash;
      page.on = (event, fn) => { if (event === 'error') notifyCrash = fn; };
      page.goto = async () => {
        notifyCrash(new Error('Page crashed!'));
        return { status: () => 200 };
      };
      assert.equal((await runOne(page, printPath, 'PASS', 2000)).actual, 'CRASH');
    }

    const makeRunOnePage = ({ gotoResult, gotoError, scraped, mediaLog = [], reftestInfo = null, refPngs = {} }) => {
      let currentUrl = 'about:blank';
      const session = {
        async send(method, params) {
          if (method === 'Emulation.setEmulatedMedia') mediaLog.push(params.media);
          return {};
        },
        async detach() { mediaLog.push('detach'); },
      };
      return {
        on() {},
        off() {},
        url: () => currentUrl,
        target: () => ({ createCDPSession: async () => session }),
        async evaluateOnNewDocument() { return { identifier: '1' }; },
        async removeScriptToEvaluateOnNewDocument() {},
        async goto(u) {
          currentUrl = u;
          if (gotoError) throw gotoError;
          return gotoResult ?? { status: () => 200 };
        },
        async evaluate(fn) {
          if (typeof fn === 'string') {
            if (fn.includes('__ks_wpt_result')) return scraped;
            if (fn === 'location.pathname') return new URL(currentUrl).pathname;
            return 0;
          }
          if (fn === readReftest) return reftestInfo && currentUrl === reftestInfo.url ? reftestInfo.data : null;
          return false;
        },
        async screenshot() { return refPngs[currentUrl] ?? images[0]; },
      };
    };

    // Testharness inside /crashtests/ with failing assertion -> MUST return FAIL with subtests, NOT crashtest PASS!
    setManifestTypes({ defaultType: 'testharness', byPath: null });
    {
      const mediaLog = [];
      const p = makeRunOnePage({
        mediaLog,
        scraped: {
          source: 'hook',
          value: {
            initialPath: '/IndexedDB/crashtests/create-index.any.html',
            harness: { status: 0, message: null },
            subtests: [{ name: 'index check', status: 1, message: 'boom' }],
          },
        },
      });
      const r = await runOne(p, '/IndexedDB/crashtests/create-index.any.html', 'PASS', 2000, null, null);
      assert.equal(r.actual, 'FAIL');
      assert.equal(r.manifestType, 'testharness');
      assert.equal(r.subtests.length, 1);
      assert.deepEqual(mediaLog, ['', 'detach']);
    }

    // Reftest under /css/printing/ -> MUST emulate screen media (""), NOT "print"!
    setManifestTypes({ defaultType: 'reftest', byPath: null });
    {
      const mediaLog = [];
      const url = 'http://web-platform.test:8000/css/printing/animated-image-print-image-orientation-none.html';
      const refUrl = 'http://web-platform.test:8000/css/reference/blank.html';
      const p = makeRunOnePage({
        mediaLog,
        reftestInfo: {
          url,
          data: {
            rel: 'mismatch', href: refUrl, baseURI: url,
            location: '/css/printing/animated-image-print-image-orientation-none.html',
            alternatives: [], fuzzy: null, fuzzySpecs: [], waiting: false,
          },
        },
        refPngs: { [url]: images[0], [refUrl]: images[1] },
      });
      const r = await runOne(p, '/css/printing/animated-image-print-image-orientation-none.html', 'PASS', 2000, null, null);
      assert.equal(r.actual, 'PASS');
      assert.equal(r.manifestType, 'reftest');
      assert.equal(r.reftest.media, '');
      assert.deepEqual(mediaLog, ['', 'detach']);
    }

    // Print-reftest -> MUST keep "print" active during goto/reftest and restore "" in finally!
    setManifestTypes({ defaultType: 'print-reftest', byPath: null });
    {
      const mediaLog = [];
      const url = 'http://web-platform.test:8000/css/css-page/page-001-print.html';
      const refUrl = 'http://web-platform.test:8000/css/reference/blank.html';
      const p = makeRunOnePage({
        mediaLog,
        reftestInfo: {
          url,
          data: {
            rel: 'mismatch', href: refUrl, baseURI: url,
            location: '/css/css-page/page-001-print.html',
            alternatives: [], fuzzy: null, fuzzySpecs: [], waiting: false,
          },
        },
        refPngs: { [url]: images[0], [refUrl]: images[1] },
      });
      const r = await runOne(p, '/css/css-page/page-001-print.html', 'PASS', 2000, null, null);
      assert.equal(r.actual, 'PASS');
      assert.equal(r.manifestType, 'print-reftest');
      assert.equal(r.reftest.media, 'print');
      assert.deepEqual(mediaLog, ['print', '', 'detach']);
    }

    // Crashtest HTTP 404 -> ERROR (never PASS!), goto TimeoutError -> TIMEOUT, goto Target closed -> CRASH.
    setManifestTypes({ defaultType: 'crashtest', byPath: null });
    {
      const p404 = makeRunOnePage({ gotoResult: { status: () => 404 } });
      const r404 = await runOne(p404, '/xml/xslt/strip-space-crash.xml', 'PASS', 2000, null, null);
      assert.equal(r404.actual, 'ERROR');
      assert.match(r404.reason, /HTTP 404/);

      const toErr = Object.assign(new Error('Navigation timeout of 2000 ms exceeded'), { name: 'TimeoutError' });
      const pTo = makeRunOnePage({ gotoError: toErr });
      const rTo = await runOne(pTo, '/xml/xslt/strip-space-crash.xml', 'PASS', 2000, null, null);
      assert.equal(rTo.actual, 'TIMEOUT');
      assert.match(rTo.reason, /navigation timed out/);

      const pCrash = makeRunOnePage({ gotoError: new Error('Target closed') });
      const rCrash = await runOne(pCrash, '/svg/animations/animated-classname-crash.svg', 'PASS', 2000, null, null);
      assert.equal(rCrash.actual, 'CRASH');
      assert.match(rCrash.reason, /crashed during navigation/);
    }
  } finally {
    setManifestTypes({ defaultType: null, byPath: null });
  }
  console.log('WPT manifest-type routing & genuine crash completion checks passed');
}
