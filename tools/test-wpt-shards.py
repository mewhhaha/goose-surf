"""Offline CLI tests for WPT shard planning and independent replay."""

from collections import Counter
import contextlib
from hashlib import sha256
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
PIN = json.loads((ROOT / 'test/scorecard-manifest.json').read_text())['revisions']['wpt']
HOSTS = ('node', 'native')


def case(url, kind='testharness'):
    source = '/html/semantics/shape.any.js' if 'shape.any.' in url else url.split('?')[0]
    return {'type': kind, 'url': url, 'source': source}


def seen(origin='http://web-platform.test:8000', protocol='http/1.1', workers=(), sockets=()):
    # What test/wpt-transport.mjs records for a page.
    return dict(document=dict(origin=origin, protocol=protocol), workers=list(workers), sockets=list(sockets))


NAMES = [prefix + name for name in ('web-platform.test', 'not-web-platform.test')
         for prefix in ('', 'www.', 'www1.', 'www2.', 'xn--n8j6ds53lwwkrqhv28a.', 'xn--lve-6lad.')]
LISTED = [f'{scheme}://{name}:{port}' for name in NAMES
          for scheme, ports in (('http', (8000, 8001, 8002)), ('https', (8443, 8444, 8445))) for port in ports]
HTTP2 = [f'https://{name}:8446' for name in NAMES]


class Shards(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        # Exercise the unmodified CLI against a tiny, independently pinned
        # inventory without adding a production override for the digest.
        for name in ('tools/wpt-shards.py', 'test/scorecard-manifest.json', 'test/wpt-suite.mjs', 'test/wpt-sites.json'):
            (self.root / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        self.cases = [
            case('/css/css-display/display.html?a=1&b=2#part'),
            case('/css/css-display/display.html?b=2&a=1#part'),
            case('/css/css-display/display.html?a=1&b=2#other'),
            case('/svg/shapes/rect.svg', 'reftest'),
            case('/html/semantics/shape.any.html'),
            case('/html/semantics/shape.any.worker.html'),
            case('/html/semantics/shape.any.sharedworker.html'),
            case('/html/semantics/shape.https.html'),
            case('/svg/shapes/page.html', 'print-reftest'),
            case('/html/semantics/other.h2.html'),
        ]
        self.urls = [row['url'] for row in self.cases]
        self.inputs()

    def inputs(self, pin=PIN):
        items = {}
        for case in self.cases:
            kind, url, source = case['type'], case['url'], case['source']
            leaf = items.setdefault(kind, {}).setdefault(source[1:], ['filehash'])
            variant = [None]
            if url != source:
                variant[0] = url[1:]
            if kind in ('reftest', 'print-reftest'):
                variant.append([[case.get('ref', '/ref.html'), case.get('rel', '==')]])
            leaf.append([*variant, case.get('metadata', {})])
        manifest = {'version': 9, 'url_base': '/', 'items': items}
        (self.root / 'inventory').write_text(json.dumps(manifest))
        (self.root / 'selection').write_text(json.dumps(self.urls))
        runner = sorted(row['url'] for row in self.cases if row['type'] != 'manual')
        fingerprint = sha256(''.join(url + '\n' for url in runner).encode()).hexdigest()
        types = Counter(row['type'] for row in self.cases)
        counts = {'types': {kind: [len(items[kind]), count, count] for kind, count in types.items()},
                  'areas': Counter('/'.join(row['url'].split('/')[1:3 if row['url'].startswith('/css/') else 2])
                                   for row in self.cases)}
        self.baseline = self.root / 'tools/wpt-shards-baseline.json'
        self.baseline.write_text(json.dumps({
            'wpt': pin, 'manifestSha256': sha256((self.root / 'inventory').read_bytes()).hexdigest(),
            'runnerSha256': fingerprint, 'sourceFiles': sum(map(len, items.values())),
            'allUrls': len(self.cases), 'runnerUrls': len(runner),
            'countsSha256': sha256((json.dumps(counts, sort_keys=True, indent=2) + '\n').encode()).hexdigest(),
            'historicalRun': 1, 'missingReceipts': {'node': 6, 'native': 8, 'either': 5},
        }))

    def cli(self, action='plan', output='out', error=None, selection='selection', extra=()):
        result = subprocess.run([sys.executable, self.root / 'tools/wpt-shards.py', action, 'inventory',
                                 selection, output, '--size', '2', *extra], cwd=self.root,
                                capture_output=True, text=True)
        if error:
            self.assertEqual(result.returncode, 2)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)

    def test_exact_coverage_and_host_contract(self):
        self.cli()
        self.cli('verify')
        plan = json.loads((self.root / 'out/plan.json').read_bytes())
        self.assertEqual(plan['setup']['env'], {'ONCE': '1',
                                                'TIMEOUT': '31000', 'VERIFY_MANIFEST': '1', 'WORKERS': '5'})
        self.assertEqual(plan['baseline']['missingReceipts'], {'node': 6, 'native': 8, 'either': 5})
        self.assertEqual({c['global'] for c in plan['cases'] if c['source'].endswith('.any.js')},
                         {'window', 'dedicatedworker', 'sharedworker'})
        for host, result in plan['hosts'].items():
            planned = []
            for shard in result['shards']:
                batch = json.loads((self.root / 'out' / shard['tests']).read_bytes())
                self.assertTrue(1 <= len(batch) <= 2)
                planned.extend(batch)
            self.assertCountEqual(planned + list(result['deferred']), self.urls)
            self.assertEqual(result['denominator'], len(self.urls))
            self.assertEqual(result['outcomes'], {'unrun': len(self.urls)})
            self.assertCountEqual(planned, self.urls[:8] + self.urls[9:])

    def test_nested_target_outside_selection(self):
        target = '/svg/shapes/second.svg'
        self.cases[3].update(ref=target, metadata={'timeout': 'long'})
        self.cases.append(case(target, 'reftest'))
        self.inputs()
        self.cli()
        plan = json.loads((self.root / 'out/plan.json').read_bytes())
        self.assertEqual(plan['version'], 7)
        row = next(c for c in plan['cases'] if c['url'] == self.urls[3])
        self.assertTrue(row['nested'])
        self.assertEqual(row['metadata'], [[[target, '==']], {'timeout': 'long'}])
        for entry in plan['hosts'].values():
            self.assertNotIn(self.urls[3], entry['deferred'])
            planned = [u for s in entry['shards'] for u in json.loads((self.root / 'out' / s['tests']).read_bytes())]
            self.assertIn(self.urls[3], planned)

        # Historical mode (used by wpt-conformance.py for frozen #203 replay) still defers nested chains.
        spec = importlib.util.spec_from_file_location('wpt_shards_hist', self.root / 'tools/wpt-shards.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        mod.ROOT = self.root
        hist_plan, _ = mod.generate(self.root / 'inventory', self.root / 'selection', 2, defer_nested=True)
        self.assertEqual(hist_plan['version'], 2)
        for entry in hist_plan['hosts'].values():
            self.assertEqual(entry['deferred'][self.urls[3]], 'nested reference chain')

    def module(self):
        spec = importlib.util.spec_from_file_location('wpt_shards_sites', self.root / 'tools/wpt-shards.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return mod

    def site_cases(self):
        pac = '/common/proxy-all.sub.pac'
        rows = [('/cookies/plain.html', {}), ('/cookies/size.www.sub.html', {}),
                ('/cookies/proxied.html', {'pac': pac}), ('/cookies/proxied.https.html', {'pac': '../common/proxy-all.sub.pac'}),
                ('/cookies/unread.html', {'pac': 'unread.sub.pac'})]
        added = [dict(case(url), metadata=metadata) for url, metadata in rows]
        added.append(case('/cookies/look.www.sub.html', 'reftest'))
        self.cases = self.cases[:3] + added
        self.urls = [row['url'] for row in self.cases]
        self.inputs()
        self.cli()
        return pac, [row['url'] for row in added], json.loads((self.root / 'out/plan.json').read_bytes())

    def test_subdomain_and_proxy_cases_have_shards_of_their_own(self):
        pac, added, plan = self.site_cases()
        for entry in plan['hosts'].values():
            self.assertEqual(entry['deferred'], {'/cookies/unread.html': 'proxy script without reviewed rules'})
            sites = {tuple(json.loads((self.root / 'out' / s['tests']).read_bytes())): (s.get('subdomain'), s.get('pac'))
                     for s in entry['shards'] if s['feature'] == 'cookies'}
            self.assertEqual(sites, {
                ('/cookies/plain.html',): (None, None),
                ('/cookies/size.www.sub.html',): (True, None),
                ('/cookies/look.www.sub.html',): (True, None),
                ('/cookies/proxied.html',): (None, pac),
                ('/cookies/proxied.https.html',): (None, pac),
            })
        # The frozen plans keep their reason and have no setup for these.
        mod = self.module()
        old, _ = mod.generate(self.root / 'inventory', self.root / 'selection', 2, defer_sites=True,
                              historical_setup={'runnerSha256': 'old'})
        self.assertEqual(old['version'], 2)
        self.assertNotIn('sitesSha256', old['setup'])
        for entry in old['hosts'].values():
            self.assertEqual(entry['deferred'], dict.fromkeys(added[1:], 'subdomain or proxy setup unavailable'))
            self.assertFalse([s for s in entry['shards'] if 'subdomain' in s or 'pac' in s])

    def test_only_subdomain_and_proxy_shards_run_with_their_settings(self):
        _, _, plan = self.site_cases()
        mod = self.module()
        keys = ('KS_HOST', 'WPT_HOST', 'WPT_LOOPBACK_SITES', 'WPT_NATIVE_HTTPS', 'WPT_NATIVE_NAMES', 'WPT_PAC')
        named = ('out/ks-serve', 'web-platform.test', '0', '0', '1')
        for host, entry in plan['hosts'].items():
            for shard in entry['shards']:
                with self.subTest(shard=shard), mock.patch.dict(os.environ, WPT_PAC='/inherited.pac', WPT_NATIVE_NAMES='1'), \
                        mock.patch.object(mod.subprocess, 'run', return_value=mock.Mock(returncode=0)) as run:
                    mod.execute(self.root / 'out', self.root / Path(shard['tests']).stem, host, shard, plan['setup'])
                    env = run.call_args.kwargs['env']
                    if host == 'node':
                        expected = ('', 'web-platform.test', '0', '0', '0')
                    elif shard.get('subdomain') or shard.get('pac'):
                        expected = named
                    else:
                        expected = ('out/ks-serve', 'localhost', '1', '1', '0')
                    self.assertEqual(tuple(env[k] for k in keys), (*expected, shard.get('pac', '')))

    def test_listed_tests_have_names_without_moving_any_other(self):
        rows = [f'/messages/{name}.html' for name in 'abcdefg'] + ['/messages/h.https.html']
        self.cases = self.cases[:3] + [case(url) for url in rows]
        self.urls = [row['url'] for row in self.cases]
        self.inputs()
        a, b, c, d, e, f, g, h = rows
        # One of a batch, two whole batches, and one that this selection doesn't have.
        sites = json.loads((self.root / 'test/wpt-sites.json').read_bytes())
        plans, shards = [], []
        for listed in ({}, dict.fromkeys(['/messages/elsewhere.html', b, e, f, h], 'another origin')):
            (self.root / 'test/wpt-sites.json').write_text(json.dumps(dict(sites, tests=listed)))
            shutil.rmtree(self.root / 'out', ignore_errors=True)
            self.cli()
            self.cli('verify')
            plans.append(json.loads((self.root / 'out/plan.json').read_bytes()))
            shards.append({s['tests']: (json.loads((self.root / 'out' / s['tests']).read_bytes()), s.get('names', False))
                           for s in plans[-1]['hosts']['native']['shards']})
        before, after = shards
        self.assertEqual(plans[0]['hosts']['node'], plans[1]['hosts']['node'])
        name = {urls[0]: number for number, (urls, _) in before.items()}
        self.assertEqual([before[name[url]] for url in (a, c, e, g, h)],
                         [([a, b], False), ([c, d], False), ([e, f], False), ([g], False), ([h], False)])
        last = len(before)
        kept = {number: shard for number, shard in before.items() if number not in (name[e], name[h])}
        self.assertEqual(after, kept | {name[a]: ([a], False), f'native-{last:04}.json': ([b, e], True),
                                        f'native-{last + 1:04}.json': ([f], True), f'native-{last + 2:04}.json': ([h], True)})
        # Node had those names all along.
        self.assertEqual({c['url'] for c in plans[1]['cases'] if c.get('names')}, {b, e, f, h})
        mod = self.module()
        for host, entry in plans[1]['hosts'].items():
            for shard in entry['shards']:
                named = host == 'node' or shard.get('names', False)
                self.assertEqual(mod.shard_setup(host, shard)['origin'], 'web-platform.test' if named else 'localhost')
                self.assertEqual(mod.native_origins(shard) == LISTED, shard.get('names', False))
        self.replay(plans[1], 'native', f, dict(transport=seen()))
        self.replay(plans[1], 'native', f, dict(transport=seen('http://localhost:8000')), 'wrong transport')
        self.replay(plans[1], 'native', f, dict(transport=seen()), 'wrong native routing', fixtureOrigins=None)
        self.replay(plans[1], 'native', f, dict(transport=seen()), 'wrong setup', wptHost='localhost')
        # The frozen plans have no such list.
        old, _ = mod.generate(self.root / 'inventory', self.root / 'selection', 2, defer_sites=True)
        self.assertEqual(old['version'], 2)
        self.assertFalse([row for row in old['cases'] + [s for entry in old['hosts'].values() for s in entry['shards']] if 'names' in row])

    def replay(self, plan, host, url, row, error=None, actual='PASS', stored=None, **changes):
        # Reports on a run of one page under WPT's own names.
        shard = next(s for s in plan['hosts'][host]['shards']
                     if url in json.loads((self.root / 'out' / s['tests']).read_bytes()))
        shutil.rmtree(self.root / 'receipts', ignore_errors=True)
        dest = self.root / 'receipts' / Path(shard['tests']).stem
        dest.mkdir(parents=True)
        build = dict(hostMode=host, gitCommit='c' * 40, ksEngineSha256='e' * 64, hostSha256='a' * 64)
        (dest.parent / 'run.json').write_text(json.dumps(dict(
            planSha256=sha256((self.root / 'out/plan.json').read_bytes()).hexdigest(),
            shards=[shard['tests']], builds={host: build})))
        http2 = HTTP2 if shard['protocol'] == 'h2' else []
        summary = dict(suite='wpt', manifest=dict(ok=True, issues=[]), once=True, retries=0, workers=5, timeoutMs=31000,
                       freshContext=False, testType=shard['type'], wptHost='web-platform.test', build=build,
                       coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]), total=1, actual={actual: 1})
        if http2:
            summary['http2Origins'] = http2
        if host == 'native':
            summary.update(nativeLimitations=dict(loadingPolicyPreserved=True, skippedHttpsCount=0), fixtureOrigins=LISTED + http2)
        summary.update(changes)
        passed = actual == 'PASS'
        raw = dict(test=url, expected='PASS', unexpected=not passed, actual=actual, manifestType=shard['type'])
        result = {'theirs': 'UNLISTED', 'actual': actual, 'reason': None, 'pass': 0, 'failed': []}
        if shard['type'] == 'reftest':
            raw['subtests'] = []
        elif passed:
            raw.update(harness=dict(status='OK'), subtests=[dict(name='ok', status='PASS', message=None)])
            result['pass'] = 1
        else:
            raw.update(harness=dict(status=actual, message='late'), subtests=[])
            result['reason'] = 'late'
        raw.update(row)
        result.update(row if stored is None else stored)
        (dest / 'summary.json').write_text(json.dumps(summary))
        (dest / f"{shard['protocol']}-report.json").write_text(json.dumps(dict(
            summary=dict(total=1, byOutcome={actual: 1}, expected=int(passed), unexpectedFail=int(not passed), unexpectedPass=0),
            truncated=False, requested=1, results=[raw])))
        (dest / 'results.json').write_text(json.dumps({url: result}))
        (dest / 'exit-code').write_text(f'{int(not passed)}\n')
        with self.subTest(host=host, url=url, row=row, changes=changes):
            self.cli('report', extra=['--receipts', 'receipts'], error=error)

    def protocol_cases(self):
        any_js = '/fetch/shape.any.js'
        added = {
            '/websockets/file.h2.html': ('h2', 'window'), '/fetch/shape.any.html?wpt_flags=h2': ('h2', 'window'),
            '/fetch/shape.any.sharedworker.html?wpt_flags=h2': ('h2', 'sharedworker'),
            '/fetch/shape.any.html?wss&wpt_flags=https': ('https', 'window'),
            '/fetch/shape.any.serviceworker.html': ('https', 'serviceworker'),
            '/fetch/shape.any.serviceworker-module.html?a=1': ('https', 'serviceworker-module'),
            '/fetch/own.h2.worker.html': ('h2', 'dedicatedworker'),
            '/fetch/shape.any.worker-module.html': ('http', 'dedicatedworker-module'),
            # Neither of these says anything about the protocol.
            '/fetch/shape.any.html?x=.https.': ('http', 'window'), '/fetch/a.h2.b/plain.html': ('http', 'window'),
            '/fetch/shape.any.html?wpt_flags=websocket-h3': ('websocket-h3-https', 'window'),
        }
        self.cases = self.cases[:3] + [
            dict(case(url), source=any_js if 'shape.any.' in url else url.replace('.worker.html', '.worker.js')) for url in added]
        self.urls = [row['url'] for row in self.cases]
        self.inputs()
        self.cli()
        return added, json.loads((self.root / 'out/plan.json').read_bytes())

    def test_protocols_come_from_the_flags_of_the_manifest(self):
        added, plan = self.protocol_cases()
        self.assertEqual({c['url']: (c['protocol'], c['global']) for c in plan['cases'] if c['url'] in added}, added)
        mod = self.module()
        for host, entry in plan['hosts'].items():
            # No host and no server has HTTP/3.
            self.assertEqual(entry['deferred'], {'/fetch/shape.any.html?wpt_flags=websocket-h3': 'HTTP/3 unavailable'})
            for shard in entry['shards']:
                for url in json.loads((self.root / 'out' / shard['tests']).read_bytes()):
                    if url not in added:
                        continue
                    self.assertEqual((shard['protocol'], shard['global']), added[url])
                    # HTTP/2 and service workers run under WPT's own names.
                    named = host == 'node' or added[url][0] == 'h2' or added[url][1].startswith('serviceworker')
                    self.assertEqual(mod.shard_setup(host, shard)['origin'], 'web-platform.test' if named else 'localhost', url)
        # The frozen plans read nothing but the name.
        old, _ = mod.generate(self.root / 'inventory', self.root / 'selection', 2, defer_protocols=True)
        self.assertEqual(old['version'], 2)
        for entry in old['hosts'].values():
            self.assertEqual(entry['deferred'], dict.fromkeys(
                [url for url, (protocol, _) in added.items() if protocol != 'http'] + ['/fetch/shape.any.html?x=.https.'],
                'other protocol or routing'))

    def test_receipts_show_the_protocol_and_the_global_of_each_page(self):
        _, plan = self.protocol_cases()
        secure, http2 = 'https://web-platform.test:8443', 'https://web-platform.test:8446'
        page, socket = '/websockets/file.h2.html', ['wss://web-platform.test:8446', 200]
        shared, service = '/fetch/shape.any.sharedworker.html?wpt_flags=h2', '/fetch/shape.any.serviceworker.html'
        module, own = '/fetch/shape.any.serviceworker-module.html?a=1', '/fetch/own.h2.worker.html'
        good = {
            page: seen(http2, 'h2', sockets=[socket, ['wss://web-platform.test:8445', 101]]),
            shared: seen(http2, 'h2', [['shared_worker', http2 + '/fetch/shape.any.worker.js?wpt_flags=h2']]),
            own: seen(http2, 'h2', [['worker', 'blob:'], ['worker', http2 + '/fetch/own.h2.worker.js']]),
            service: seen(secure, workers=[['service_worker', secure + '/fetch/shape.any.worker.js']]),
            module: seen(secure, workers=[['service_worker', secure + '/fetch/shape.any.worker-module.js?a=1']]),
        }
        for host in HOSTS:
            for url, transport in good.items():
                self.replay(plan, host, url, dict(transport=transport))
                # A result needs its evidence, and a page that never came has none.
                self.replay(plan, host, url, {}, 'missing transport evidence')
                self.replay(plan, host, url, dict(transport=dict(transport, document=None)), 'wrong transport')
                self.replay(plan, host, url, dict(transport=dict(transport, document=None)), actual='TIMEOUT')
                self.replay(plan, host, url, {}, actual='TIMEOUT')
                if transport['workers']:
                    self.replay(plan, host, url, dict(transport=dict(transport, workers=[])), 'ran https://')
                    self.replay(plan, host, url, dict(transport=dict(transport, workers=[])), actual='TIMEOUT')
            for document in (dict(origin=http2, protocol='http/1.1'), dict(origin=secure, protocol='h2')):
                for actual in ('PASS', 'TIMEOUT'):
                    self.replay(plan, host, page, dict(transport=dict(good[page], document=document)), 'wrong transport', actual)
            self.replay(plan, host, service, dict(transport=dict(good[service], document=dict(origin=secure, protocol='h2'))),
                        'wrong transport')
            self.replay(plan, host, page, dict(transport=dict(good[page], sockets=[[socket[0], 101]])), 'wrong socket transport')
            self.replay(plan, host, page, dict(transport=dict(good[page], sockets=[['wss://web-platform.test:8445', 200]])),
                        'wrong socket transport')
            for workers in ([['worker', good[shared]['workers'][0][1]]], [['shared_worker', http2 + '/fetch/other.worker.js']]):
                self.replay(plan, host, shared, dict(transport=dict(good[shared], workers=workers)), 'no sharedworker ran')
            self.replay(plan, host, page, dict(transport=good[page]), 'conflicting transport evidence',
                        stored=dict(transport=seen(http2, 'h2')))
            # Each run records where its host could use HTTP/2.
            for value in (None, HTTP2[:-1], HTTP2 + ['https://example.com']):
                self.replay(plan, host, page, dict(transport=good[page]), 'wrong setup', http2Origins=value)
            self.replay(plan, host, service, dict(transport=good[service]), 'wrong setup', http2Origins=HTTP2)
        self.replay(plan, 'native', page, dict(transport=good[page]), 'wrong native routing', fixtureOrigins=LISTED)

    def test_subdomain_and_proxy_receipts_name_their_exact_setup(self):
        pac, added, plan = self.site_cases()
        script = json.loads((ROOT / 'test/wpt-sites.json').read_bytes())['pac'][pac]
        proxy = dict(pac=pac, sha256=script['sha256'], proxy='http://web-platform.test:8000',
                     rules=['*.test=http://web-platform.test:8000', '*.wpt=http://web-platform.test:8000'])

        def replay(host, url, error=None, link_host='www.web-platform.test', **changes):
            origin = 'https://web-platform.test:8443' if '.https.' in url else \
                'http://www.web-platform.test:8000' if '.www.' in url else 'http://web-platform.test:8000'
            row = dict(transport=seen(origin))
            if url == look:
                place = f'http://{link_host}:8000'
                row.update(reason='reftest [match] byte-equal', reftest=dict(media='', nested=False, comparisons=[{
                    'from': place + url, 'to': place + '/ref.html', 'rel': 'match', 'depth': 1, 'match': True, 'diffPixels': 0,
                    'totalPixels': 100, 'worstDelta': 0, 'fuzzy': None, 'refCached': False, 'reason': 'byte-equal'}]))
            self.replay(plan, host, url, row, error, **{**(dict(proxy=proxy) if 'proxied' in url else {}), **changes})

        subdomain, look, proxied, secure = (added[i] for i in (1, 5, 2, 3))
        for host in HOSTS:
            for url in (subdomain, look, proxied, secure):
                replay(host, url)
            replay(host, look, 'wrong reference link', link_host='web-platform.test')
            for value in (None, dict(proxy, sha256='0' * 64), dict(proxy, proxy='http://127.0.0.1:8000'),
                          dict(proxy, rules=proxy['rules'][:1])):
                replay(host, proxied, 'wrong setup', proxy=value)
            replay(host, subdomain, 'wrong setup', proxy=proxy)
        for url in (subdomain, look, proxied, secure):
            replay('native', url, 'wrong setup', wptHost='localhost')
            replay('native', url, 'wrong native routing', alternateHost='127.0.0.1')
            for value in (None, LISTED[:-1], LISTED + ['https://example.com:8443'], LISTED + ['http://127.0.0.1:8000']):
                replay('native', url, 'wrong native routing', fixtureOrigins=value)

    def test_graph_replay_requires_each_successful_branch(self):
        spec = importlib.util.spec_from_file_location('planner', self.root / 'tools/wpt-shards.py')
        planner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(planner)
        refs = {
            '/root': [[['/bad', '=='], ['/left', '=='], ['/right', '!=']], {}],
            '/left': [[['/shared', '!=']], {}],
            '/right': [[['/shared', '==']], {}],
            '/shared': [[['/leaf', '==']], {}],
        }
        origin = 'http://localhost:8000'

        def link(source, target, depth, delta=0, rel='match'):
            return {'from': origin + source, 'to': origin + target, 'rel': rel,
                    'depth': depth, 'match': (delta == 0) == (rel == 'match'),
                    'diffPixels': int(bool(delta)), 'totalPixels': 100, 'worstDelta': delta,
                    'fuzzy': None, 'refCached': False, 'reason': 'compared'}

        links = [link('/root', '/bad', 1, 255), link('/root', '/left', 1),
                 link('/left', '/shared', 2, 255, 'mismatch'), link('/shared', '/leaf', 3),
                 link('/root', '/right', 1, 255, 'mismatch'), link('/right', '/shared', 2),
                 link('/shared', '/leaf', 3)]

        def replay(records):
            row = dict(actual='PASS', reftest=dict(nested=True, comparisons=records))
            planner.check_reftest('/root', row, refs, 'localhost')

        replay(links)
        # One depth-3 branch cannot cover a missing mandatory sibling or its child.
        for n in (4, 5, 6):
            with self.assertRaisesRegex(ValueError, 'missing reftest link'):
                replay(links[:n])
        # The browser escapes the spaces of its page, and the manifest has them.
        spaced = dict(actual='PASS', reftest=dict(nested=False, comparisons=[link('/a?b%20c', '/leaf', 1)]))
        planner.check_reftest('/a?b c', spaced, {'/a?b c': [[['/leaf', '==']], {}]}, 'localhost')
        refs['/shared'][0][0][0] = '/root'
        with self.assertRaisesRegex(ValueError, 'cyclic link'):
            replay(links[:3] + [link('/shared', '/root', 3)])

    def test_reconcile_nested_reftest_link_evidence(self):
        target = '/svg/shapes/second.svg'
        self.cases[3].update(ref=target)
        self.cases.append(dict(case(target, 'reftest'), rel='!='))
        self.inputs()
        self.cli()
        plan = json.loads((self.root / 'out/plan.json').read_bytes())
        reftest_shard = next(s for s in plan['hosts']['node']['shards'] if s['type'] == 'reftest')
        shard_name = reftest_shard['tests']
        dest = self.root / 'receipts' / Path(shard_name).stem
        dest.mkdir(parents=True)
        build = dict(hostMode='node', gitCommit='c' * 40, ksEngineSha256='e' * 64, hostSha256='a' * 64)
        run = dict(planSha256=sha256((self.root / 'out/plan.json').read_bytes()).hexdigest(),
                   shards=[shard_name], builds={'node': build})
        (dest.parent / 'run.json').write_text(json.dumps(run))
        url = self.urls[3]

        def write_evidence(actual, reason, reftest_raw, reftest_res=None):
            if reftest_res is None:
                reftest_res = reftest_raw
            summary = dict(suite='wpt', manifest=dict(ok=True, issues=[]), once=True, retries=0,
                           workers=5, timeoutMs=31000, freshContext=False, testType='reftest', wptHost='web-platform.test',
                           build=build, coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
                           total=1, actual={actual: 1})
            raw = dict(
                summary=dict(total=1, byOutcome={actual: 1}, expected=int(actual == 'PASS'),
                             unexpectedFail=int(actual != 'PASS'), unexpectedPass=0),
                truncated=False, requested=1,
                results=[dict(test=url, expected='PASS', unexpected=(actual != 'PASS'),
                              actual=actual, reason=reason, subtests=[], manifestType='reftest', reftest=reftest_raw,
                              transport=seen())],
            )
            rows = {url: dict(theirs='UNLISTED', actual=actual, reason=reason, failed=[], reftest=reftest_res, transport=seen())}
            rows[url]['pass'] = 0
            (dest / 'summary.json').write_text(json.dumps(summary))
            (dest / 'http-report.json').write_text(json.dumps(raw))
            (dest / 'results.json').write_text(json.dumps(rows))
            (dest / 'exit-code').write_text(f'{int(actual != "PASS")}\n')

        good_reftest = dict(
            media='',
            rel='mismatch', href='http://web-platform.test:8000/ref.html', nested=True,
            comparisons=[
                dict(from_='http://web-platform.test:8000' + url, to='http://web-platform.test:8000' + target,
                     rel='match', depth=1, match=True, diffPixels=0),
                dict(from_='http://web-platform.test:8000' + target, to='http://web-platform.test:8000/ref.html',
                     rel='mismatch', depth=2, match=True, diffPixels=42),
            ],
        )
        for c in good_reftest['comparisons']:
            c['from'] = c.pop('from_')
            c.update(fuzzy=None, refCached=False, totalPixels=480000,
                     worstDelta=255 * int(bool(c['diffPixels'])), reason='compared')

        # Valid depth-2 nested pass reconciles cleanly.
        write_evidence('PASS', 'reftest [mismatch] [d1 match] byte-equal; [d2 mismatch] diff=42', good_reftest)
        rep = self.report()
        self.assertEqual(rep['hosts']['node']['firstAttempt'], {'PASS': 1})

        write_evidence('PASS', 'reftest [match] no links', None)
        self.report('missing reftest link evidence')
        first, second = good_reftest['comparisons']
        for field, value, error in [
            ('depth', 33, 'depth'),
            ('depth', 3, 'link'),
            ('from', first['from'], 'link'),
            ('to', first['from'], 'link'),
            ('rel', 'match', 'link'),
            ('match', False, 'verdict'),
            ('diffPixels', -1, 'pixels'),
            ('worstDelta', 0, 'pixels'),
            ('fuzzy', {'maxDiff': 255}, 'fuzzy'),
        ]:
            bad = dict(good_reftest, comparisons=[first, dict(second, **{field:value})])
            write_evidence('PASS', 'reftest [mismatch] ...', bad)
            self.report(error)

        # Shallow depth-1 PASS for a nested reftest must be rejected.
        shallow = dict(good_reftest, nested=False, comparisons=[good_reftest['comparisons'][0]])
        write_evidence('PASS', 'reftest [match] byte-equal', shallow)
        self.report('missing reftest link evidence')

        # Passing reftest with a cycle or error link must be rejected.
        cyclic_pass = dict(good_reftest, comparisons=[
            good_reftest['comparisons'][0],
            dict(good_reftest['comparisons'][1], cycle=True, error='cycle detected'),
        ])
        write_evidence('PASS', 'reftest [cycle] ...', cyclic_pass)
        self.report('incomplete or cyclic link')

        # Conflicting reftest metadata between raw report and results.json must be rejected.
        write_evidence('PASS', 'reftest [mismatch] ok', good_reftest, shallow)
        self.report('conflicting reftest comparison evidence')

        # Cyclic nested reftest recorded as ERROR with cycle evidence reconciles cleanly.
        write_evidence('ERROR', 'reftest [cycle] detected', cyclic_pass)
        rep_err = self.report()
        self.assertEqual(rep_err['hosts']['node']['firstAttempt'], {'ERROR': 1})

    def test_complete_inventory_and_modes(self):
        # The four-type set includes print tests even where no PDF comparison exists.
        self.cases.extend([
            case('/dom/events/run-crash.html', 'crashtest'),
            case('/svg/shapes/run-crash.svg', 'crashtest'),
            case('/svg/shapes/inspect.html', 'manual'),
            case('/html/semantics/shape.any.worker-module.html?q=2#x'),
            case('/html/semantics/shape.any.js'),
            case('/html/semantics/shape.any.html?wpt_flags=h2'),
            case('/html/semantics/shape.any.html?wpt_flags=https'),
            case('/html/semantics/shape.any.html?x=.https.'),
            case('/html/semantics/shape.any.html?wpt_flags=websocket-h3'),
        ])
        self.inputs()
        (self.root / 'selection').unlink()
        for scope in ('all', 'runner'):
            self.cli(output=scope, selection=scope)
            self.cli('verify', output=scope, selection=scope)
            plan = json.loads((self.root / scope / 'plan.json').read_bytes())
            cases = {c['url']: c for c in plan['cases']}
            self.assertEqual(len(cases), 18 + (scope == 'all'))
            self.assertEqual(cases[self.cases[13]['url']]['global'], 'dedicatedworker-module')
            self.assertEqual(cases[self.cases[15]['url']]['protocol'], 'h2')
            self.assertEqual(cases[self.cases[16]['url']]['protocol'], 'https')
            self.assertEqual(cases[self.cases[18]['url']]['protocol'], 'websocket-h3-https')
            for entry in plan['hosts'].values():
                urls = list(entry['deferred'])
                for shard in entry['shards']:
                    batch = json.loads((self.root / scope / shard['tests']).read_bytes())
                    for url in batch:
                        for field in ('feature', 'type', 'global', 'protocol'):
                            self.assertEqual(shard[field], cases[url][field])
                    urls.extend(batch)
                self.assertCountEqual(urls, list(cases))
                for i in [8, 14, 18]:
                    self.assertIn(self.cases[i]['url'], entry['deferred'])
                for i in [9, 10, 11, 13, 15, 16, 17]:
                    self.assertNotIn(self.cases[i]['url'], entry['deferred'])
                if scope == 'all':
                    self.assertIn(self.cases[12]['url'], entry['deferred'])

    def test_manifest_type_routing_plans_crash_and_print_media_cases(self):
        self.cases.extend([
            case('/IndexedDB/crashtests/create-index.any.html', 'testharness'),
            case('/IndexedDB/crashtests/create-index.any.serviceworker.html', 'testharness'),
            case('/WebCryptoAPI/import_export/crashtests/importKey-unsettled-promise.https.any.html', 'testharness'),
            case('/streams/readable-streams/cross-realm-crash.window.html', 'testharness'),
            case('/svg/animations/animated-classname-crash.svg', 'crashtest'),
            case('/xml/xslt/strip-space-crash.xml', 'crashtest'),
            case('/css/css-page/crashtests/negative-margin-print.html', 'crashtest'),
            case('/css/printing/animated-image-print-image-orientation-none.html', 'reftest'),
        ])
        self.inputs()
        (self.root / 'selection').unlink()
        self.cli(output='routed', selection='all')
        self.cli('verify', output='routed', selection='all')
        plan = json.loads((self.root / 'routed/plan.json').read_bytes())
        planned_by_host = {
            host: {
                url
                for s in entry['shards']
                for url in json.loads((self.root / 'routed' / s['tests']).read_bytes())
            }
            for host, entry in plan['hosts'].items()
        }
        # Both hosts plan the HTTP testharness mismatches, SVG/XML crashtests, print crashtests, and /css/printing/ reftest.
        for url in (
            '/IndexedDB/crashtests/create-index.any.html',
            '/streams/readable-streams/cross-realm-crash.window.html',
            '/svg/animations/animated-classname-crash.svg',
            '/xml/xslt/strip-space-crash.xml',
            '/css/css-page/crashtests/negative-margin-print.html',
            '/css/printing/animated-image-print-image-orientation-none.html',
        ):
            self.assertIn(url, planned_by_host['node'], url)
            self.assertIn(url, planned_by_host['native'], url)
            self.assertNotIn(url, plan['hosts']['node']['deferred'], url)
            self.assertNotIn(url, plan['hosts']['native']['deferred'], url)
        # The native host verifies .https. fixtures with the authority of the run (#480).
        https_url = '/WebCryptoAPI/import_export/crashtests/importKey-unsettled-promise.https.any.html'
        self.assertIn(https_url, planned_by_host['node'])
        self.assertIn(https_url, planned_by_host['native'])
        self.assertEqual(plan['setup']['hosts']['native']['WPT_NATIVE_HTTPS'], '1')
        self.assertEqual(plan['setup']['hosts']['node']['WPT_NATIVE_HTTPS'], '0')
        # A service worker needs HTTPS, which the manifest says and the name doesn't (#485).
        sw_url = '/IndexedDB/crashtests/create-index.any.serviceworker.html'
        for host in ('node', 'native'):
            self.assertIn(sw_url, planned_by_host[host])

        # Historical replay mode (defer_routing=True) retains the frozen #203 filename deferrals.
        spec = importlib.util.spec_from_file_location('wpt_shards_hist_r4', self.root / 'tools/wpt-shards.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        mod.ROOT = self.root
        hist_plan, _ = mod.generate(self.root / 'inventory', 'all', 2, defer_https=True)
        self.assertEqual(hist_plan['version'], 2)
        self.assertEqual(hist_plan['hosts']['native']['deferred'][https_url], 'native HTTPS unavailable')
        self.assertNotIn(https_url, hist_plan['hosts']['node']['deferred'])
        hist_plan, _ = mod.generate(self.root / 'inventory', 'all', 2, defer_routing=True)
        self.assertEqual(hist_plan['version'], 2)
        self.assertEqual(hist_plan['hosts']['node']['deferred']['/IndexedDB/crashtests/create-index.any.html'],
                         'crashtest routing mismatch')
        self.assertEqual(hist_plan['hosts']['node']['deferred']['/svg/animations/animated-classname-crash.svg'],
                         'crashtest routing mismatch')
        self.assertEqual(hist_plan['hosts']['node']['deferred']['/css/css-page/crashtests/negative-margin-print.html'],
                         'print media routing')
        self.assertEqual(hist_plan['hosts']['node']['deferred']['/css/printing/animated-image-print-image-orientation-none.html'],
                         'print media routing')

    def test_reconcile_crashtest_print_media_and_manifest_type_guards(self):
        self.cases.extend([
            case('/svg/animations/animated-classname-crash.svg', 'crashtest'),
            case('/css/css-page/crashtests/negative-margin-print.html', 'crashtest'),
            case('/IndexedDB/crashtests/create-index.any.html', 'testharness'),
            case('/css/printing/animated-image-print-image-orientation-none.html', 'reftest'),
        ])
        self.inputs()
        (self.root / 'selection').unlink()
        self.cli(output='out', selection='all')
        plan = json.loads((self.root / 'out/plan.json').read_bytes())
        build = dict(hostMode='node', gitCommit='c' * 40, ksEngineSha256='e' * 64, hostSha256='a' * 64)
        plan_sha = sha256((self.root / 'out/plan.json').read_bytes()).hexdigest()

        def write_shard(shard, raw_row, result_row, *, summary_extra=None):
            name = shard['tests']
            dest = self.root / 'receipts' / Path(name).stem
            if (self.root / 'receipts').exists():
                shutil.rmtree(self.root / 'receipts')
            dest.mkdir(parents=True)
            (self.root / 'receipts/run.json').write_text(json.dumps(
                dict(planSha256=plan_sha, shards=[name], builds={'node': build})))
            actual = raw_row['actual']
            raw_row, result_row = dict(raw_row, transport=seen()), dict(result_row, transport=seen())
            summary = dict(suite='wpt', manifest=dict(ok=True, issues=[]), once=True, retries=0,
                           workers=5, timeoutMs=31000, freshContext=False, testType=shard['type'],
                           wptHost='web-platform.test', build=build,
                           coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
                           total=1, actual={actual: 1})
            summary.update(summary_extra or {})
            raw = dict(summary=dict(total=1, byOutcome={actual: 1}, expected=int(actual == 'PASS'),
                                    unexpectedFail=int(actual != 'PASS'), unexpectedPass=0),
                       truncated=False, requested=1, results=[raw_row])
            (dest / 'summary.json').write_text(json.dumps(summary))
            (dest / 'http-report.json').write_text(json.dumps(raw))
            (dest / 'results.json').write_text(json.dumps({raw_row['test']: result_row}))
            (dest / 'exit-code').write_text(f'{int(actual != "PASS")}\n')

        def find_shard(url):
            for s in plan['hosts']['node']['shards']:
                if url in json.loads((self.root / 'out' / s['tests']).read_bytes()):
                    return s
            raise AssertionError(url)

        # Print crashtest PASS requires 'printed' in reason; plain screen load PASS is rejected.
        p_url = '/css/css-page/crashtests/negative-margin-print.html'
        p_shard = find_shard(p_url)
        good_print_raw = dict(test=p_url, expected='PASS', unexpected=False, actual='PASS',
                              source='crashtest', manifestType='crashtest',
                              reason='crashtest: loaded and printed without crashing', subtests=[])
        good_print_res = dict(theirs='UNLISTED', actual='PASS', reason=good_print_raw['reason'], failed=[])
        good_print_res['pass'] = 0
        write_shard(p_shard, good_print_raw, good_print_res)
        self.cli('report', selection='all', extra=['--receipts', 'receipts'])

        missing = dict(good_print_raw)
        del missing['manifestType']
        write_shard(p_shard, missing, good_print_res)
        self.cli('report', selection='all', extra=['--receipts', 'receipts'], error='mismatched manifestType')

        bad_screen_raw = dict(good_print_raw, reason='crashtest: loaded without crashing')
        write_shard(p_shard, bad_screen_raw, dict(good_print_res, reason=bad_screen_raw['reason']))
        self.cli('report', selection='all', extra=['--receipts', 'receipts'], error='missing print-media crashtest')

        # Timeout text masquerading as PASS on a crashtest must be rejected; genuine TIMEOUT & CRASH pass.
        c_url = '/svg/animations/animated-classname-crash.svg'
        c_shard = find_shard(c_url)
        fake_pass = dict(test=c_url, expected='PASS', unexpected=False, actual='PASS',
                         source='crashtest', manifestType='crashtest',
                         reason='crashtest: test-wait never cleared', subtests=[])
        fake_res = dict(theirs='UNLISTED', actual='PASS', reason=fake_pass['reason'], failed=[])
        fake_res['pass'] = 0
        write_shard(c_shard, fake_pass, fake_res)
        self.cli('report', selection='all', extra=['--receipts', 'receipts'], error='missing crashtest completion')

        for actual, reason in (('TIMEOUT', 'crashtest: test-wait never cleared'),
                               ('CRASH', 'crashtest: page unreachable: Target closed')):
            row = dict(test=c_url, expected='PASS', unexpected=True, actual=actual,
                       source='crashtest', manifestType='crashtest', reason=reason, subtests=[])
            res = dict(theirs='UNLISTED', actual=actual, reason=reason, failed=[])
            res['pass'] = 0
            write_shard(c_shard, row, res)
            self.cli('report', selection='all', extra=['--receipts', 'receipts'])

        # Mismatched summary testType must be rejected.
        write_shard(c_shard, dict(test=c_url, expected='PASS', unexpected=False, actual='PASS',
                                  source='crashtest', manifestType='crashtest',
                                  reason='crashtest: loaded without crashing', subtests=[]),
                    {'theirs': 'UNLISTED', 'actual': 'PASS', 'reason': 'crashtest: loaded without crashing', 'pass': 0, 'failed': []},
                    summary_extra={'testType': 'testharness'})
        self.cli('report', selection='all', extra=['--receipts', 'receipts'], error='wrong setup')

        # Testharness under /crashtests/ misrouted as crashtest must be rejected.
        t_url = '/IndexedDB/crashtests/create-index.any.html'
        t_shard = find_shard(t_url)
        misrouted = dict(test=t_url, expected='PASS', unexpected=False, actual='PASS',
                         source='crashtest', manifestType='testharness', reason='crashtest: loaded without crashing', subtests=[])
        misrouted_res = {'theirs': 'UNLISTED', 'actual': 'PASS', 'reason': misrouted['reason'], 'pass': 0, 'failed': []}
        write_shard(t_shard, misrouted, misrouted_res)
        self.cli('report', selection='all', extra=['--receipts', 'receipts'], error='misrouted as crashtest')

        # Screen reftest under /css/printing/ run with print media must be rejected.
        r_url = '/css/printing/animated-image-print-image-orientation-none.html'
        r_shard = find_shard(r_url)
        origin = 'http://web-platform.test:8000'
        ref_ev = dict(rel='match', href=origin + '/ref.html', media='print', nested=False,
                      comparisons=[dict(**{'from': origin + r_url}, to=origin + '/ref.html', rel='match', depth=1,
                                        match=True, diffPixels=0, totalPixels=100, worstDelta=0,
                                        fuzzy=None, refCached=False, reason='byte-equal')])
        r_raw = dict(test=r_url, expected='PASS', unexpected=False, actual='PASS',
                     source='reftest', manifestType='reftest', reason='reftest [match] byte-equal',
                     subtests=[], reftest=ref_ev)
        r_res = {'theirs': 'UNLISTED', 'actual': 'PASS', 'reason': r_raw['reason'], 'pass': 0, 'failed': [], 'reftest': ref_ev}
        write_shard(r_shard, r_raw, r_res)
        self.cli('report', selection='all', extra=['--receipts', 'receipts'], error='non-screen media')

    def receipts(self):
        self.cli()
        dest = self.root / 'receipts/node-0000'
        dest.mkdir(parents=True)
        urls = json.loads((self.root / 'out/node-0000.json').read_bytes())
        build = dict(hostMode='node', gitCommit='c' * 40, ksEngineSha256='e' * 64, hostSha256='a' * 64)
        run = dict(planSha256=sha256((self.root / 'out/plan.json').read_bytes()).hexdigest(),
                   shards=['node-0000.json'], builds={'node': build})
        (dest.parent / 'run.json').write_text(json.dumps(run))
        actual = dict(FAIL=1, ERROR=1)
        summary = dict(suite='wpt', manifest=dict(ok=True, issues=[]), once=True, retries=0,
                       workers=5, timeoutMs=31000, freshContext=False, testType='testharness', wptHost='web-platform.test',
                       build=build, coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
                       total=2, actual=actual)
        (dest / 'summary.json').write_text(json.dumps(summary))
        subtest = dict(name='assertion', status='FAIL', message='expected blue')
        raw = dict(summary=dict(total=2, byOutcome=actual, expected=0, unexpectedFail=2, unexpectedPass=0),
                   truncated=False, requested=2, results=[
                       dict(test=urls[0], manifestType='testharness', expected='PASS', unexpected=True, actual='FAIL',
                            harness=dict(status='OK'), subtests=[subtest, subtest], transport=seen()),
                       dict(test=urls[1], manifestType='testharness', expected='PASS', unexpected=True, actual='ERROR',
                            harness=dict(status='ERROR', message='fixture setup failed'), subtests=[]),
                   ])
        (dest / 'http-report.json').write_text(json.dumps(raw))
        rows = {
            urls[0]: {'theirs': 'PASS', 'actual': 'FAIL', 'reason': None, 'pass': 0,
                      'failed': [['assertion', 'FAIL', 'expected blue']] * 2, 'transport': seen()},
            urls[1]: {'theirs': 'UNLISTED', 'actual': 'ERROR', 'reason': 'fixture setup failed',
                      'pass': 0, 'failed': []},
        }
        (dest / 'results.json').write_text(json.dumps(rows))
        (dest / 'exit-code').write_text('1\n')
        return dest

    def report(self, error=None):
        self.cli('report', extra=['--receipts', 'receipts'], error=error)
        return json.loads((self.root / 'receipts/report.json').read_bytes())

    def test_first_attempt_retains_failures_and_setup_errors(self):
        dest = self.receipts()
        report = self.report()
        self.assertEqual(report, self.report())
        node, native = report['hosts']['node'], report['hosts']['native']
        self.assertEqual(node['results'], json.loads((dest / 'results.json').read_bytes()))
        self.assertEqual(node['firstAttempt'], {'FAIL': 1, 'ERROR': 1})
        self.assertEqual((node['tested'], node['unrun'], node['unsupported']), (1, 9, 1))
        self.assertEqual((native['tested'], native['unrun'], native['unsupported']), (0, 10, 1))
        self.assertEqual(sum(m['denominator'] for m in node['modes']), 10)
        self.assertEqual(sum(m['tested'] for m in node['modes']), 1)
        self.cli('run', extra=['--receipts', 'receipts', '--all-shards'], error='File exists')

    def test_reject_incomplete_retried_or_conflicting_receipts(self):
        dest = self.receipts()
        for filename, field, value in [
            ('summary', 'retries', 1), ('summary', 'once', False), ('summary', 'workers', 2),
            ('summary', 'timeoutMs', 100), ('summary', 'wptHost', 'localhost'),
            ('summary', 'actual', {'PASS': 2}), ('summary', 'build', {}),
            ('http-report', 'truncated', True), ('http-report', 'attempts', 2),
            ('http-report', 'test', '/foreign'), ('http-report', 'actual', 'PASS'),
        ]:
            with self.subTest(field=field):
                path = dest / (filename + '.json')
                original = path.read_bytes()
                data = json.loads(original)
                target = data
                if filename == 'http-report' and field != 'truncated':
                    target = data['results'][0]
                target[field] = value
                path.write_text(json.dumps(data))
                report = self.report('incomplete execution')
                self.assertEqual(report['hosts']['node']['unrun'], 10)
                path.write_bytes(original)
        path = dest / 'results.json'
        path.write_text('{"url":1,' + path.read_text()[1:-1] + ',"url":2}')
        self.report('duplicate JSON key')
        path.unlink()
        (dest / 'runner.log').write_text('failed to start')
        report = self.report('incomplete execution')
        self.assertIn('node-0000.json', report['errors'])
        self.assertEqual((dest / 'runner.log').read_text(), 'failed to start')

    def test_pass_requires_passing_assertions(self):
        dest = self.receipts()
        rows = json.loads((dest / 'results.json').read_bytes())
        raw = json.loads((dest / 'http-report.json').read_bytes())
        summary = json.loads((dest / 'summary.json').read_bytes())
        result = raw['results'][0]
        result.update(actual='PASS', unexpected=False)
        row = rows[result['test']]
        row['actual'] = 'PASS'
        summary['actual'] = dict(PASS=1, ERROR=1)
        raw['summary'].update(expected=1, unexpectedFail=1, byOutcome=summary['actual'])
        (dest / 'summary.json').write_text(json.dumps(summary))

        def replay(error=None):
            (dest / 'results.json').write_text(json.dumps(rows))
            (dest / 'http-report.json').write_text(json.dumps(raw))
            return self.report(error)['hosts']['node']['tested']

        self.assertEqual(replay('conflicting harness verdict'), 0)
        row['failed'] = []
        result.update(subtests=[], counts={'FAIL': 1})
        self.assertEqual(replay('conflicting harness verdict'), 0)
        result['counts'] = {'PASS': 2}
        self.assertEqual(replay('conflicting aggregate counts'), 0)
        row['counts'] = result['counts']
        self.assertEqual(replay(), 1)

    def test_partial_run_and_setup_errors(self):
        dest = self.receipts()
        path = dest.parent / 'run.json'
        run = json.loads(path.read_bytes())
        run['shards'].append('native-0000.json')
        path.write_text(json.dumps(run))
        other = dest.parent / 'native-0000'
        other.mkdir()
        (other / 'setup-error').write_text('host failed to start')
        report = self.report('host failed to start')
        self.assertEqual(report['hosts']['node']['tested'], 1)
        self.assertEqual(report['hosts']['native']['unrun'], 10)
        self.assertEqual(report['errors'], {'native-0000.json': 'host failed to start'})
        (dest.parent / 'setup-error').write_text('missing checkout')
        report = self.report('missing checkout')
        self.assertEqual(report['hosts']['node']['unrun'], 10)

    def test_duplicate_shards_never_launch(self):
        self.cli()
        self.cli('run', extra=['--receipts', 'receipts', '--shards', 'node-0000.json', 'node-0000.json'],
                 error='duplicate or unknown shard')
        self.assertFalse((self.root / 'receipts').exists())

    def test_selection_order_does_not_affect_bytes(self):
        self.cli()
        (self.root / 'selection').write_text(json.dumps(self.urls[::-1]))
        self.cli('verify')
        self.cli(output='copy')
        def contents(name):
            return {p.name: p.read_bytes() for p in (self.root / name).iterdir()}
        self.assertEqual(contents('out'), contents('copy'))

    def test_corrupted_shard_or_partial_plan(self):
        self.cli()
        path = self.root / 'out/node-0000.json'
        original = json.loads(path.read_bytes())
        for damaged in [original[:1], original * 2, original[::-1], [self.urls[3]]]:
            path.write_text(json.dumps(damaged))
            self.cli('verify', error='changed URLs')
        path.unlink()
        self.cli('verify', error='missing or extra')

    def test_unchanged_urls_with_changed_metadata(self):
        self.cli()
        path = self.root / 'inventory'
        data = json.loads(path.read_bytes())
        row = data['items']['testharness']['css/css-display/display.html'][1]
        row[1]['timeout'] = 'long'
        path.write_text(json.dumps(data))
        self.cli('verify', error='full WPT manifest digest mismatch')
        self.cli(output='changed', error='full WPT manifest digest mismatch')
        self.assertFalse((self.root / 'changed').exists())

    def test_export_disagreement(self):
        original = json.loads(self.baseline.read_bytes())
        for key, value, error in [
            ('missingReceipts', {'node': 6, 'native': 8, 'either': 7}, 'inconsistent inventory host counts'),
            ('countsSha256', 'stale', 'area counts differ'),
            ('runnerSha256', 'stale', 'fingerprint mismatch'),
        ]:
            with self.subTest(key=key):
                self.baseline.write_text(json.dumps({**original, key: value}))
                self.cli(error=error)

    def test_stale_setup(self):
        self.cli()
        path = self.root / 'out/plan.json'
        path.write_text(path.read_text().replace('31000', '31001'))
        self.cli('verify', error='differs from pinned setup')
        self.inputs('stale-' + PIN)
        self.cli('verify', error='revision mismatch')

    def test_inventory_conflicts_or_coverage_gap(self):
        self.cases.append(dict(self.cases[0], type='reftest'))
        self.inputs()
        self.cli(error='ambiguous inventory')
        self.cases.pop()
        self.cases.pop()
        self.inputs()
        self.cli(error='absent from inventory')
        self.urls.append(self.urls[0])
        self.inputs()
        self.cli(error='unique URLs')


class ScheduledResumableShards(unittest.TestCase):
    COMMIT = 'c' * 40
    TREE = 'd' * 40
    ENGINE = 'e' * 64
    HOST_SHA = {'node': 'a' * 64, 'native': 'b' * 64}

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for name in (
            'tools/wpt-shards.py',
            'tools/wpt-ledger.py',
            'tools/wpt-conformance.py',
            'tools/wpt-non-automatic.py',
            'tools/print-ledger.py',
            'tools/manual_wpt.py',
            'tools/manual-wpt-batches.json',
            'tools/aam_wpt.py',
            'test/scorecard-manifest.json',
            'test/wpt-suite.mjs',
            'test/wpt-sites.json',
        ):
            (self.root / name).parent.mkdir(exist_ok=True)
            shutil.copyfile(ROOT / name, self.root / name)
        self.cases = [
            case('/css/css-display/display-a.html'),
            case('/css/css-display/display-b.html'),
            case('/css/css-display/display-c.html'),
            case('/svg/shapes/rect-01.svg', 'reftest'),
            case('/svg/shapes/rect-02.svg', 'reftest'),
            case('/svg/shapes/rect-03.svg', 'reftest'),
            case('/svg/geometry/bbox.html'),
            case('/svg/geometry/viewbox.html'),
            case('/html/semantics/secure.https.html'),
            case('/svg/shapes/print-only.html', 'print-reftest'),
            case('/svg/shapes/inspect.html', 'manual'),
        ]
        self.manifest_sha = self._write_inventory()
        self.cli('plan', output='plan', selection='all')
        self.plan = json.loads((self.root / 'plan/plan.json').read_bytes())
        self.plan_sha = sha256((self.root / 'plan/plan.json').read_bytes()).hexdigest()

    def _write_inventory(self):
        items = {'support': {'resources/testharness.js': ['supporthash']}}
        for row in self.cases:
            kind, url, source = row['type'], row['url'], row['source']
            leaf = items.setdefault(kind, {}).setdefault(source[1:], ['a' * 40])
            variant = [None] if url == source else [url[1:]]
            if kind in ('reftest', 'print-reftest'):
                variant.append([['/ref.html', '==']])
            leaf.append([*variant, {}])
        manifest = {'version': 9, 'url_base': '/', 'items': items}
        (self.root / 'inventory').write_text(json.dumps(manifest))
        manifest_sha = sha256((self.root / 'inventory').read_bytes()).hexdigest()
        runner = sorted(row['url'] for row in self.cases if row['type'] in ('testharness', 'reftest', 'crashtest', 'print-reftest'))
        types = Counter(row['type'] for row in self.cases)
        type_counts = {'support': [1, 0, 0]}
        for kind, count in types.items():
            type_counts[kind] = [len(items[kind]), count, count]
        areas = Counter('/'.join(row['url'].split('/')[1:3 if row['url'].startswith('/css/') else 2]) for row in self.cases)
        counts = {'types': type_counts, 'areas': dict(areas)}
        (self.root / 'tools/wpt-shards-baseline.json').write_text(json.dumps({
            'wpt': PIN,
            'manifestSha256': manifest_sha,
            'runnerSha256': sha256(''.join(url + '\n' for url in runner).encode()).hexdigest(),
            'sourceFiles': sum(row[0] for row in type_counts.values()),
            'allUrls': len(self.cases),
            'runnerUrls': len(runner),
            'countsSha256': sha256((json.dumps(counts, sort_keys=True, indent=2) + '\n').encode()).hexdigest(),
            'historicalRun': 1,
            'missingReceipts': {'node': len(runner), 'native': len(runner), 'either': len(runner)},
        }))
        return manifest_sha

    def cli(self, action, output='plan', error=None, selection='all', extra=()):
        result = subprocess.run(
            [sys.executable, '-B', self.root / 'tools/wpt-shards.py', action, 'inventory',
             selection, output, '--size', '2', *extra],
            cwd=self.root, capture_output=True, text=True,
        )
        if error:
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result

    def _build(self, host, commit=None, engine=None, host_sha=None):
        return {
            'hostMode': host,
            'gitCommit': commit or self.COMMIT,
            'ksEngineSha256': engine or self.ENGINE,
            'hostSha256': host_sha or self.HOST_SHA[host],
        }

    @staticmethod
    def origin(host, url):
        scheme, port = ('https', 8443) if '.https.' in url else ('http', 8000)
        return f"{scheme}://{'localhost' if host == 'native' else 'web-platform.test'}:{port}"

    def _write_raw_shard(self, batch_dir, shard_name, build, outcomes=None):
        host = shard_name.split('-')[0]
        shard = next(s for s in self.plan['hosts'][host]['shards'] if s['tests'] == shard_name)
        urls = json.loads((self.root / 'plan' / shard_name).read_bytes())
        outcomes = outcomes or {}
        dest = batch_dir / Path(shard_name).stem
        dest.mkdir(parents=True, exist_ok=True)
        raw_results = []
        rows = {}
        actual_counts = Counter()
        for url in urls:
            actual = outcomes.get(url, 'PASS')
            actual_counts[actual] += 1
            if shard['type'] == 'reftest':
                reason = 'reftest [match] byte-equal' if actual == 'PASS' else 'reftest [mismatch] 4px'
                raw_results.append(dict(test=url, expected='PASS', unexpected=(actual != 'PASS'),
                                        actual=actual, reason=reason, subtests=[]))
                rows[url] = dict(theirs='UNLISTED', actual=actual, reason=reason, pass_=0, failed=[])
                rows[url]['pass'] = rows[url].pop('pass_')
                origin = 'http://' + self.plan['setup']['hosts'][host]['origin'] + ':8000'
                diff = 4 * int(actual != 'PASS')
                link = {'from': origin + url, 'to': origin + '/ref.html', 'rel': 'match', 'depth': 1,
                        'match': actual == 'PASS', 'diffPixels': diff, 'totalPixels': 100, 'worstDelta': diff,
                        'fuzzy': None, 'refCached': False, 'reason': reason}
                rows[url]['reftest'] = raw_results[-1]['reftest'] = dict(media='', nested=False, comparisons=[link])
            else:
                if actual == 'PASS':
                    subtests = [dict(name='ok', status='PASS', message=None)]
                    failed = []
                    harness = dict(status='OK')
                    passed = 1
                    reason = None
                elif actual == 'FAIL':
                    subtests = [dict(name='bad', status='FAIL', message='boom')]
                    failed = [['bad', 'FAIL', 'boom']]
                    harness = dict(status='OK')
                    passed = 0
                    reason = None
                else:
                    subtests = []
                    failed = []
                    harness = dict(status='TIMEOUT', message='timed out')
                    passed = 0
                    reason = 'timed out'
                raw_results.append(dict(test=url, expected='PASS', unexpected=(actual != 'PASS'),
                                        actual=actual, harness=harness, subtests=subtests))
                rows[url] = dict(theirs='UNLISTED', actual=actual, reason=reason, failed=failed)
                rows[url]['pass'] = passed
        for raw_row in raw_results:
            transport = seen(self.origin(host, raw_row['test']))
            raw_row['transport'] = rows[raw_row['test']]['transport'] = transport
            raw_row['manifestType'] = shard['type']
        summary = dict(
            testType=shard['type'], suite='wpt', manifest=dict(ok=True, issues=[]), once=True, retries=0,
            workers=5, timeoutMs=31000, freshContext=False,
            wptHost='web-platform.test' if host == 'node' else 'localhost',
            build=build,
            coverage=dict(ok=True, missing=[], duplicates=[], unexpected=[]),
            total=len(urls), actual=dict(actual_counts),
        )
        if host == 'native':
            summary['alternateHost'] = '127.0.0.1'
            summary['nativeLimitations'] = dict(loadingPolicyPreserved=True, skippedHttpsCount=0)
            if shard['protocol'] == 'https':
                summary['fixtureOrigins'] = [
                    'http://localhost:8000', 'http://localhost:8001', 'http://localhost:8002',
                    'https://localhost:8443', 'https://localhost:8444', 'https://localhost:8445',
                    'http://127.0.0.1:8000', 'http://127.0.0.1:8001', 'http://127.0.0.1:8002',
                    'https://127.0.0.1:8443', 'https://127.0.0.1:8444', 'https://127.0.0.1:8445']
        raw = dict(
            summary=dict(total=len(urls), byOutcome=dict(actual_counts),
                         expected=actual_counts['PASS'],
                         unexpectedFail=len(urls) - actual_counts['PASS'],
                         unexpectedPass=0),
            truncated=False, requested=len(urls), results=raw_results,
        )
        raw_name = shard['protocol'] + '-report.json'
        (dest / 'summary.json').write_text(json.dumps(summary, sort_keys=True))
        (dest / raw_name).write_text(json.dumps(raw, sort_keys=True))
        (dest / 'results.json').write_text(json.dumps(rows, sort_keys=True))
        exit_code = int(any(r['actual'] != 'PASS' for r in rows.values()))
        (dest / 'exit-code').write_text(f'{exit_code}\n')
        (dest / 'runner.log').write_text(f'log for {shard_name}\n')
        return {
            'shard': shard_name,
            'host': host,
            'feature': shard['feature'],
            'type': shard['type'],
            'global': shard['global'],
            'protocol': shard['protocol'],
            'count': shard['count'],
            'exitCode': exit_code,
            'rawReport': raw_name,
            'rawReportSha256': sha256((dest / raw_name).read_bytes()).hexdigest(),
            'resultsSha256': sha256((dest / 'results.json').read_bytes()).hexdigest(),
            'summarySha256': sha256((dest / 'summary.json').read_bytes()).hexdigest(),
            'runnerLogSha256': sha256((dest / 'runner.log').read_bytes()).hexdigest(),
        }

    def _make_batch(self, name, shard_names, *, commit=None, tree=None, engine=None,
                    host_sha=None, run_attempt=1, outcomes=None, write_batch_json=True):
        batch_dir = self.root / name
        batch_dir.mkdir(parents=True)
        hosts = sorted({s.split('-')[0] for s in shard_names})
        builds = {h: self._build(h, commit=commit, engine=engine,
                                 host_sha=(host_sha or {}).get(h)) for h in hosts}
        run = dict(planSha256=self.plan_sha, shards=list(shard_names), builds=builds)
        if run_attempt != 1:
            run['runAttempt'] = run_attempt
        (batch_dir / 'run.json').write_text(json.dumps(run, sort_keys=True))
        receipts = {}
        for shard_name in shard_names:
            host = shard_name.split('-')[0]
            receipts[shard_name] = self._write_raw_shard(batch_dir, shard_name, builds[host], outcomes=outcomes)
        self.cli('report', extra=['--receipts', name])
        if write_batch_json:
            batch_meta = dict(
                version=1,
                status='ok',
                planSha256=self.plan_sha,
                gitCommit=commit or self.COMMIT,
                gitTree=self.TREE if tree is None else tree,
                runAttempt=run_attempt,
                once=True,
                retries=0,
                builds=builds,
                reportSha256=sha256((batch_dir / 'report.json').read_bytes()).hexdigest(),
                filter=dict(host='both', features=[]),
                requestedShards=list(shard_names),
                executedShards=list(shard_names),
                deferredShards=[],
                stoppedByTimeBudget=False,
                timeBudgetSeconds=None,
                elapsedSeconds=0.1,
                shardReceipts=receipts,
            )
            (batch_dir / 'batch.json').write_text(json.dumps(batch_meta, sort_keys=True, indent=2) + '\n')
        return batch_dir

    def test_deterministic_slicing_batch_and_svg_feature_filter(self):
        svg_all = json.loads(self.cli('slice', extra=['--host', 'both', '--feature', 'svg']).stdout)
        # svg/geometry (1 shard per host) + svg/shapes (2 shards per host) = 3 per host -> 6 total, interleaved.
        self.assertEqual(len(svg_all['selected']), 6)
        self.assertEqual(svg_all['hosts']['node']['eligibleShards'], 3)
        self.assertEqual(svg_all['hosts']['native']['eligibleShards'], 3)
        self.assertTrue(svg_all['selected'][0].startswith('node-'))
        self.assertTrue(svg_all['selected'][1].startswith('native-'))

        shapes_only = json.loads(self.cli('slice', extra=['--host', 'both', '--feature', 'svg/shapes']).stdout)
        self.assertEqual(shapes_only['hosts']['node']['eligibleShards'], 2)
        self.assertEqual(shapes_only['hosts']['native']['eligibleShards'], 2)

        b0 = json.loads(self.cli('slice', extra=['--host', 'node', '--batch', '0', '--count', '2']).stdout)
        b1 = json.loads(self.cli('slice', extra=['--host', 'node', '--batch', '1', '--count', '2']).stdout)
        s2 = json.loads(self.cli('slice', extra=['--host', 'node', '--start', '2', '--count', '2']).stdout)
        self.assertEqual(b1['selected'], s2['selected'])
        self.assertTrue(set(b0['selected']).isdisjoint(b1['selected']))
        self.assertEqual(b0['hosts']['node']['nextStart'], 2)

        all_node = json.loads(self.cli('slice', extra=['--host', 'node']).stdout)
        all_native = json.loads(self.cli('slice', extra=['--host', 'native']).stdout)
        self.assertEqual(len(all_node['selected']), 6)
        self.assertEqual(len(all_native['selected']), 6)

        # Invalid slicing options rejected.
        self.cli('slice', extra=['--host', 'node', '--start', '99', '--count', '2'], error='out of range')
        self.cli('slice', extra=['--batch', '0'], error='--batch requires --count')
        self.cli('slice', extra=['--batch', '0', '--start', '0', '--count', '2'], error='cannot be combined')
        self.cli('slice', extra=['--feature', 'nonexistent/area'], error='no shards match')
        self.cli('slice', extra=['--feature', '/'], error='empty --feature')

    def test_resumable_cursor_progression_and_merge_order_independence(self):
        svg_slice = json.loads(self.cli('slice', extra=['--host', 'both', '--feature', 'svg']).stdout)['selected']
        first_pair = svg_slice[:2]
        second_pair = svg_slice[2:4]
        third_pair = svg_slice[4:]

        self._make_batch('batch1', first_pair, outcomes={'/svg/geometry/bbox.html': 'FAIL'})
        resumed1 = json.loads(self.cli(
            'slice', extra=['--host', 'both', '--feature', 'svg', '--resume', 'batch1', '--count', '1']).stdout)
        self.assertEqual(resumed1['selected'], second_pair)
        self.assertEqual(resumed1['hosts']['node']['completedShards'], 1)
        self.assertEqual(resumed1['hosts']['node']['remainingAfterSlice'], 1)
        self.assertFalse(resumed1['done'])

        self._make_batch('batch2', second_pair, outcomes={'/svg/shapes/rect-01.svg': 'FAIL'})
        self.cli('merge', extra=['--out', 'merged-ab', '--inputs', 'batch1', 'batch2'])
        self.cli('merge', extra=['--out', 'merged-ba', '--inputs', 'batch2', 'batch1'])

        # Order-independent byte-identical report.json and raw offline replay.
        self.assertEqual((self.root / 'merged-ab/report.json').read_bytes(),
                         (self.root / 'merged-ba/report.json').read_bytes())
        before = (self.root / 'merged-ab/report.json').read_bytes()
        self.cli('report', extra=['--receipts', 'merged-ab'])
        self.assertEqual((self.root / 'merged-ab/report.json').read_bytes(), before)

        # Checkpoint preserves shard exit codes, raw digests, builds, and gitTree.
        ckpt = json.loads((self.root / 'merged-ab/checkpoint.json').read_bytes())
        self.assertEqual(ckpt['gitCommit'], self.COMMIT)
        self.assertEqual(ckpt['gitTree'], self.TREE)
        self.assertEqual(ckpt['runAttempt'], 1)
        self.assertEqual(ckpt['reportSha256'], sha256(before).hexdigest())
        self.assertEqual(set(ckpt['shardReceipts']), set(first_pair + second_pair))
        self.assertEqual(ckpt['shardReceipts'][first_pair[0]]['exitCode'], 1)

        # Progress tracks /svg/ area and subfeatures accurately.
        prog = json.loads((self.root / 'merged-ab/progress.json').read_bytes())
        self.assertEqual(prog['areas']['svg']['hosts']['node']['completedShards'], 2)
        self.assertEqual(prog['areas']['svg']['hosts']['node']['plannedShards'], 3)
        self.assertEqual(prog['areas']['svg']['hosts']['native']['completedShards'], 2)
        self.assertEqual(prog['features']['svg/shapes']['hosts']['node']['completedShards'], 1)
        self.assertEqual(prog['areas']['svg']['denominator'], 7)
        self.assertEqual(prog['areas']['svg']['hosts']['node']['plannedUrls'], 5)
        self.assertIn('svg/shapes', self._progress_markdown('merged-ab'))

        # Incremental checkpoint-only merge (--no-copy-raw) + final completion.
        self.cli('merge', extra=['--out', 'ckpt1', '--no-copy-raw', '--inputs', 'batch1'])
        self.assertFalse((self.root / 'ckpt1/run.json').exists())
        self.cli('merge', extra=['--out', 'ckpt2', '--no-copy-raw', '--inputs', 'ckpt1', 'batch2'])
        self.assertEqual((self.root / 'ckpt2/report.json').read_bytes(), before)

        self._make_batch('batch3', third_pair)
        self.cli('merge', extra=['--out', 'merged-svg-all', '--no-copy-raw', '--inputs', 'ckpt2', 'batch3'])
        done = json.loads(self.cli(
            'slice', extra=['--host', 'both', '--feature', 'svg', '--resume', 'merged-svg-all', '--count', '5']).stdout)
        self.assertTrue(done['done'])
        self.assertEqual(done['selected'], [])
        self.assertTrue(done['hosts']['node']['done'])
        self.assertTrue(done['hosts']['native']['done'])

    def test_reject_mixed_commits_trees_builds_overlaps_retries_and_errors(self):
        node_shards = [s['tests'] for s in self.plan['hosts']['node']['shards']]
        self._make_batch('b1', [node_shards[0]])
        self._make_batch('b2', [node_shards[1]])

        # Overlapping shard rejected.
        self._make_batch('b-overlap', [node_shards[0]])
        self.cli('merge', extra=['--out', 'm-overlap', '--inputs', 'b1', 'b-overlap'], error='overlapping or duplicate shard')

        # Mixed commit rejected.
        self._make_batch('b-commit', [node_shards[1]], commit='9' * 40)
        self.cli('merge', extra=['--out', 'm-commit', '--inputs', 'b1', 'b-commit'], error='mixed git commits')

        # Mixed gitTree rejected; missing gitTree against batch with gitTree rejected; --git-tree mismatch rejected.
        self._make_batch('b-tree', [node_shards[1]], tree='8' * 40)
        self.cli('merge', extra=['--out', 'm-tree', '--inputs', 'b1', 'b-tree'], error='mismatched gitTree')
        self._make_batch('b-notree', [node_shards[1]], write_batch_json=False)
        self.cli('merge', extra=['--out', 'm-notree', '--inputs', 'b1', 'b-notree'], error='exactly one batch or checkpoint')
        self.cli('merge', extra=['--out', 'm-argtree', '--git-tree', '7' * 40, '--inputs', 'b1'], error='gitTree mismatch')

        # Mixed engine and host hashes rejected.
        self._make_batch('b-engine', [node_shards[1]], engine='1' * 64)
        self.cli('merge', extra=['--out', 'm-engine', '--inputs', 'b1', 'b-engine'], error='mixed engine builds')
        self._make_batch('b-host', [node_shards[1]], host_sha={'node': '2' * 64})
        self.cli('merge', extra=['--out', 'm-host', '--inputs', 'b1', 'b-host'], error='mixed node host builds')

        # Workflow rerun (runAttempt=2) rejected for first-attempt merge and resume.
        self._make_batch('b-rerun', [node_shards[1]], run_attempt=2)
        self.cli('merge', extra=['--out', 'm-rerun', '--inputs', 'b1', 'b-rerun'], error='runAttempt must be 1')
        self.cli('slice', extra=['--resume', 'b-rerun'], error='runAttempt must be 1')

        # Retry flags in batch.json or report.json rejected.
        b2_meta_path = self.root / 'b2/batch.json'
        orig_meta = b2_meta_path.read_bytes()
        tampered = json.loads(orig_meta)
        tampered['retried'] = True
        b2_meta_path.write_text(json.dumps(tampered))
        self.cli('merge', extra=['--out', 'm-retried', '--inputs', 'b1', 'b2'], error='retry substitution')
        b2_meta_path.write_bytes(orig_meta)

        # Tampered reportSha256 in checkpoint.json rejected.
        self.cli('merge', extra=['--out', 'ckpt', '--no-copy-raw', '--inputs', 'b1'])
        ckpt_path = self.root / 'ckpt/checkpoint.json'
        ckpt = json.loads(ckpt_path.read_bytes())
        ckpt['reportSha256'] = '0' * 64
        ckpt_path.write_text(json.dumps(ckpt))
        self.cli('merge', extra=['--out', 'm-badsha', '--inputs', 'ckpt', 'b2'], error='reportSha256 mismatch')

        # Standalone reports cannot establish first-attempt provenance.
        standalone = self.root / 'standalone-report.json'
        rep = json.loads((self.root / 'b2/report.json').read_bytes())
        standalone.write_text(json.dumps(rep))
        self.cli('merge', extra=['--out', 'm-rep-retry', '--inputs', str(standalone)], error='expected batch or checkpoint')

        # Duplicate JSON key in batch.json rejected.
        b2_meta_path.write_text('{"dup":1,' + orig_meta.decode().strip()[1:-1] + ',"dup":2}')
        self.cli('merge', extra=['--out', 'm-dupkey', '--inputs', 'b1', 'b2'], error='duplicate JSON key')
        b2_meta_path.write_bytes(orig_meta)

        # Setup error or missing raw shard rejected (no silent drop).
        (self.root / 'b2/setup-error').write_text('boom')
        self.cli('merge', extra=['--out', 'm-err', '--inputs', 'b1', 'b2'], error='setup-error')
        (self.root / 'b2/setup-error').unlink()
        shutil.rmtree(self.root / 'b2' / Path(node_shards[1]).stem)
        self.cli('merge', extra=['--out', 'm-missing', '--inputs', 'b1', 'b2'], error='missing receipt directory')

    def _progress_markdown(self, name):
        self.cli('progress', extra=['--receipts', name, '--markdown', 'features.md'])
        return (self.root / 'features.md').read_text()

    def test_no_provenance_downgrade_or_partial_metadata(self):
        shard = 'node-0001.json'
        root = self._make_batch('batch', [shard])
        self.cli('merge', extra=['--out', 'state', '--no-copy-raw', '--inputs', 'batch'])
        for meta in (root / 'batch.json', self.root / 'state/checkpoint.json'):
            original = meta.read_bytes()
            for field, value, message in (
                    ('version', True, 'metadata'), ('retries', False, 'retry substitution'),
                    ('runAttempt', True, 'runAttempt'), ('gitTree', None, 'gitTree'),
                    ('reportSha256', None, 'reportSha256'), ('shardReceipts', {}, 'provenance')):
                with self.subTest(field=field, file=meta.name):
                    data = json.loads(original)
                    if value is None:
                        del data[field]
                    else:
                        data[field] = value
                    meta.write_text(json.dumps(data))
                    self.cli('slice', extra=['--resume', str(meta)], error=message)
            for field, value in (('count', True), ('exitCode', False), ('rawReport', '../http-report.json'),
                                 ('summarySha256', '0' * 64)):
                with self.subTest(receipt=field, file=meta.name):
                    data = json.loads(original)
                    data['shardReceipts'][shard][field] = value
                    meta.write_text(json.dumps(data))
                    message = 'invalid shard receipt'
                    if field == 'summarySha256':
                        message = 'shardReceipts disagree'
                        if meta.name == 'checkpoint.json':
                            message = 'checkpointSha256 mismatch'
                    self.cli('merge', extra=['--out', 'bad', '--inputs', str(meta)], error=message)
            meta.write_bytes(original)
        (root / 'batch.json').unlink()
        self.cli('merge', extra=['--out', 'bad', '--git-tree', self.TREE, '--inputs', 'batch/report.json'],
                 error='exactly one batch or checkpoint')
        (self.root / 'state/checkpoint.json').unlink()
        self.cli('slice', extra=['--resume', 'state'], error='exactly one batch or checkpoint')

    def test_reject_invalid_raw_evidence_and_unaccounted_deferred_shards(self):
        root = self._make_batch('batch', ['node-0001.json'])
        shard = root / 'node-0001'
        for file, path, value, message in (
                ('batch.json', ['requestedShards'], [], 'inconsistent batch'),
                ('batch.json', ['deferredShards'], ['../x.json'], 'inconsistent batch'),
                ('run.json', ['runAttempt'], True, 'run.json disagrees'),
                ('node-0001/http-report.json', ['results', 0, 'attempts'], True, 'invalid first attempt'),
                ('node-0001/http-report.json', ['results', 0, 'runAttempt'], 2, 'invalid first attempt'),
                ('node-0001/http-report.json', ['summary', 'expected'], True, 'conflicting totals'),
                ('node-0001/summary.json', ['retries'], False, 'wrong setup')):
            with self.subTest(file=file, path=path):
                target = root / file
                original = target.read_bytes()
                data = json.loads(original)
                item = data
                for field in path[:-1]:
                    item = item[field]
                item[path[-1]] = value
                target.write_text(json.dumps(data))
                self.cli('slice', extra=['--resume', 'batch'], error=message)
                target.write_bytes(original)
        (shard / 'link').symlink_to(root / 'batch.json')
        self.cli('merge', extra=['--out', 'bad', '--inputs', 'batch'], error='invalid receipt file')
        (shard / 'link').unlink()
        (root / 'checkpoint.json').write_text('{}')
        self.cli('slice', extra=['--resume', 'batch'], error='exactly one batch or checkpoint')
        self.cli('slice', extra=['--resume', 'batch/../batch'], error='invalid evidence path')

    def test_native_https_receipts_name_the_exact_fixture_origins(self):
        shards = self.plan['hosts']['native']['shards']
        secure = next(s['tests'] for s in shards if s['protocol'] == 'https')
        plain = next(s['tests'] for s in shards if s['protocol'] == 'http')
        root = self._make_batch('batch', [secure, plain])
        self.cli('slice', extra=['--resume', 'batch'])
        path = root / Path(secure).stem / 'summary.json'
        origins = json.loads(path.read_bytes())['fixtureOrigins']
        for shard, value in ((secure, None), (secure, []), (secure, origins[:-1]),
                             (secure, origins + ['https://127.0.0.1:9443']),
                             (secure, ['https://example.com:8443'] + origins[1:]), (plain, origins)):
            with self.subTest(shard=shard, value=value):
                path = root / Path(shard).stem / 'summary.json'
                original = path.read_bytes()
                data = json.loads(original)
                data.pop('fixtureOrigins', None)
                if value is not None:
                    data['fixtureOrigins'] = value
                path.write_text(json.dumps(data))
                self.cli('slice', extra=['--resume', 'batch'], error='wrong native routing')
                path.write_bytes(original)

    def test_resume_prefers_host_deferred_by_short_budget(self):
        first = self.plan['hosts']['node']['shards'][0]['tests']
        self._make_batch('one', [first])
        batch = json.loads(self.cli('slice', extra=['--count', '1', '--resume', 'one']).stdout)
        self.assertEqual(batch['selected'], ['native-0000.json', 'node-0001.json'])

    def test_time_budget_and_resume_run_in_process(self):
        # Set up a real temporary git repo + fake built binaries and WPT/Kitesurf git repos.
        subprocess.run(['git', 'init', '-q'], cwd=self.root, check=True)
        subprocess.run(['git', 'config', 'user.email', 'test@example.com'], cwd=self.root, check=True)
        subprocess.run(['git', 'config', 'user.name', 'Test'], cwd=self.root, check=True)
        (self.root / 'host').mkdir(exist_ok=True)
        (self.root / 'host/ks-serve.mjs').write_text('// fake node host\n')
        (self.root / 'out').mkdir(exist_ok=True)
        (self.root / 'out/ks-engine').write_bytes(b'fake-engine-v1')
        (self.root / 'out/ks-serve').write_bytes(b'fake-native-host-v1')
        subprocess.run(['git', 'add', 'host/ks-serve.mjs', 'tools/wpt-shards.py'], cwd=self.root, check=True)
        subprocess.run(['git', 'commit', '-q', '-m', 'init'], cwd=self.root, check=True)
        head_commit = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=self.root, text=True).strip()
        head_tree = subprocess.check_output(['git', 'rev-parse', 'HEAD^{tree}'], cwd=self.root, text=True).strip()

        fake_wpt = self.root / 'fake-wpt'
        fake_ks = self.root / 'fake-ks'
        for repo in (fake_wpt, fake_ks):
            repo.mkdir()
            subprocess.run(['git', 'init', '-q'], cwd=repo, check=True)
            subprocess.run(['git', 'config', 'user.email', 'test@example.com'], cwd=repo, check=True)
            subprocess.run(['git', 'config', 'user.name', 'Test'], cwd=repo, check=True)
            (repo / 'README').write_text('ok\n')
            subprocess.run(['git', 'add', 'README'], cwd=repo, check=True)
            subprocess.run(['git', 'commit', '-q', '-m', 'init'], cwd=repo, check=True)

        spec = importlib.util.spec_from_file_location('wpt_shards_mod', self.root / 'tools/wpt-shards.py')
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        mod.ROOT = self.root

        engine_sha = sha256((self.root / 'out/ks-engine').read_bytes()).hexdigest()
        host_shas = {
            'node': sha256((self.root / 'host/ks-serve.mjs').read_bytes()).hexdigest(),
            'native': sha256((self.root / 'out/ks-serve').read_bytes()).hexdigest(),
        }
        now = [0.0]

        def fake_execute(directory, dest, host, shard, config):
            build = dict(hostMode=host, gitCommit=head_commit, ksEngineSha256=engine_sha, hostSha256=host_shas[host])
            self._write_raw_shard(dest.parent, shard['tests'], build,
                                  outcomes={'/svg/geometry/bbox.html': 'FAIL'})
            now[0] += 6.0  # 2 shards = 12s >= 10s budget!

        env = {'WPT_SRC': str(fake_wpt), 'KITESURF_SRC': str(fake_ks), 'GITHUB_RUN_ATTEMPT': '1'}
        plan, files = mod.generate(self.root / 'inventory', 'all', 2)

        def invoke(argv):
            buf_out, buf_err = io.StringIO(), io.StringIO()
            with mock.patch.object(mod, 'execute', side_effect=fake_execute), \
                 mock.patch.object(mod.time, 'monotonic', side_effect=lambda: now[0]), \
                 mock.patch.dict(os.environ, env), \
                 mock.patch.object(sys, 'argv', ['wpt-shards.py', *argv]), \
                 contextlib.redirect_stdout(buf_out), \
                 contextlib.redirect_stderr(buf_err):
                mod.main()

        # Batch 1: request 6 SVG shards with 10s budget -> executes exactly 2 (1 node + 1 native), defers 4.
        invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                '--host', 'both', '--feature', 'svg', '--count', '3', '--time-budget', '10',
                '--receipts', str(self.root / 'run1')])
        b1 = json.loads((self.root / 'run1/batch.json').read_bytes())
        self.assertEqual(b1['status'], 'ok')
        self.assertTrue(b1['stoppedByTimeBudget'])
        self.assertEqual(len(b1['executedShards']), 2)
        self.assertEqual(len(b1['deferredShards']), 4)
        self.assertEqual(b1['gitCommit'], head_commit)
        self.assertEqual(b1['gitTree'], head_tree)
        self.assertEqual(b1['runAttempt'], 1)
        self.assertEqual(set(b1['builds']), {'node', 'native'})

        # Exit 1 for real WPT failures is reconciled, retained and resumable.
        for receipt in b1['shardReceipts'].values():
            self.assertEqual(receipt['exitCode'], 1)
        invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                '--host', 'both', '--feature', 'svg', '--count', '3', '--time-budget', '1',
                '--receipts', str(self.root / 'short')])
        short = json.loads((self.root / 'short/batch.json').read_bytes())
        self.assertEqual(set(short['builds']), {'node'})
        self.assertEqual(short['executedShards'] + short['deferredShards'], b1['requestedShards'])
        self.assertEqual(len(short['executedShards']), 1)
        with mock.patch.dict(env, GITHUB_RUN_ATTEMPT='2'), self.assertRaises(SystemExit):
            invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                    '--host', 'node', '--count', '1', '--receipts', str(self.root / 'wrong-attempt')])
        self.assertFalse((self.root / 'wrong-attempt').exists())

        # Batch 2: resume from run1 with large budget -> completes remaining 4 SVG shards.
        now[0] = 0.0
        invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                '--host', 'both', '--feature', 'svg', '--resume', str(self.root / 'run1'),
                '--count', '10', '--time-budget', '1000', '--receipts', str(self.root / 'run2')])
        b2 = json.loads((self.root / 'run2/batch.json').read_bytes())
        self.assertEqual(b2['status'], 'ok')
        self.assertFalse(b2['stoppedByTimeBudget'])
        self.assertEqual(len(b2['executedShards']), 4)
        self.assertTrue(set(b1['executedShards']).isdisjoint(b2['executedShards']))

        # Merge run1 + run2 -> all 6 SVG shards completed.
        invoke(['merge', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                '--out', str(self.root / 'run-merged'), '--inputs', str(self.root / 'run1'), str(self.root / 'run2')])

        # Batch 3: resume from completed SVG checkpoint -> exits cleanly with status=complete, 0 shards run.
        invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                '--host', 'both', '--feature', 'svg', '--resume', str(self.root / 'run-merged'),
                '--count', '5', '--receipts', str(self.root / 'run3')])
        b3 = json.loads((self.root / 'run3/batch.json').read_bytes())
        self.assertEqual(b3['status'], 'complete')
        self.assertTrue(b3['done'])
        self.assertEqual(b3['executedShards'], [])

        # Even a completed checkpoint needs the exact host and engine.
        engine = self.root / 'out/ks-engine'
        engine.unlink()
        with self.assertRaises(SystemExit):
            invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                    '--feature', 'svg', '--resume', str(self.root / 'run-merged'),
                    '--receipts', str(self.root / 'missing')])
        self.assertFalse((self.root / 'missing').exists())

        # Changing engine binary prevents resuming against stale build.
        (self.root / 'out/ks-engine').write_bytes(b'fake-engine-v2')
        with self.assertRaises(SystemExit) as cm:
            invoke(['run', str(self.root / 'inventory'), 'all', str(self.root / 'plan'), '--size', '2',
                    '--host', 'both', '--resume', str(self.root / 'run-merged'),
                    '--count', '5', '--receipts', str(self.root / 'run4')])
        self.assertEqual(cm.exception.code, 2)
        self.assertFalse((self.root / 'run4').exists())

    def test_byte_identical_ledger_and_current_tree_conformance_ingestion(self):
        svg_slice = json.loads(self.cli('slice', extra=['--host', 'both', '--feature', 'svg']).stdout)['selected']
        self._make_batch('b1', svg_slice[:2], outcomes={'/svg/geometry/bbox.html': 'FAIL'})
        self._make_batch('b2', svg_slice[2:4], outcomes={'/svg/shapes/rect-01.svg': 'FAIL'})
        self.cli('merge', extra=['--out', 'merged', '--inputs', 'b1', 'b2'])

        snapshot = dict(pin=PIN, tree=self.TREE, commit=self.COMMIT, run='99999', runAttempt=1)
        (self.root / 'snapshot.json').write_text(json.dumps(snapshot, sort_keys=True))

        # Ingest both individual batches vs single merged report -> byte-identical coverage.jsonl & summary.json!
        for out_name, shard_args in [
            ('ledger-split', ['--shards', 'b1/report.json', '--shards', 'b2/report.json']),
            ('ledger-merged', ['--shards', 'merged/report.json']),
        ]:
            proc = subprocess.run(
                [sys.executable, '-B', 'tools/wpt-ledger.py', 'inventory', out_name,
                 '--snapshot', 'snapshot.json', '--shards-plan', 'plan', *shard_args],
                cwd=self.root, capture_output=True, text=True,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)

        self.assertEqual((self.root / 'ledger-split/coverage.jsonl').read_bytes(),
                         (self.root / 'ledger-merged/coverage.jsonl').read_bytes())
        self.assertEqual((self.root / 'ledger-split/summary.json').read_bytes(),
                         (self.root / 'ledger-merged/summary.json').read_bytes())

        # Replay from receipts.json is byte-identical.
        replay = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-ledger.py', 'inventory', 'ledger-replay',
             '--receipts', 'ledger-merged/receipts.json'],
            cwd=self.root, capture_output=True, text=True,
        )
        self.assertEqual(replay.returncode, 0, replay.stderr)
        for fname in ('coverage.jsonl', 'summary.json', 'receipts.json'):
            self.assertEqual((self.root / 'ledger-merged' / fname).read_bytes(),
                             (self.root / 'ledger-replay' / fname).read_bytes())

        # Current-tree conformance summary + exact --verify passes!
        conf = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-conformance.py', '--current-tree',
             '--manifest', 'inventory', '--ledger', 'ledger-merged'],
            cwd=self.root, capture_output=True, text=True,
        )
        self.assertEqual(conf.returncode, 0, conf.stderr)
        (self.root / 'conformance.json').write_text(conf.stdout)
        verify = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-conformance.py', '--current-tree',
             '--manifest', 'inventory', '--ledger', 'ledger-merged', '--verify', 'conformance.json'],
            cwd=self.root, capture_output=True, text=True,
        )
        self.assertEqual(verify.returncode, 0, verify.stderr)
        conf_data = json.loads(conf.stdout)
        self.assertEqual(conf_data['version'], 2)
        self.assertEqual(conf_data['hosts']['node']['exercised'], 4)
        self.assertEqual(conf_data['hosts']['native']['exercised'], 4)

        # Progress JSON + Markdown with --ledger-summary includes /svg/ and unified table.
        self.cli('progress', extra=[
            '--receipts', 'merged', '--ledger-summary', 'ledger-merged/summary.json',
            '--out', 'prog.json', '--markdown', 'summary.md',
        ])
        md = (self.root / 'summary.md').read_text()
        self.assertIn('### `/svg/` screen shard progress', md)
        self.assertIn('Unified current-tree ledger', md)
        self.assertIn(self.COMMIT, md)
        self.assertIn(self.TREE, md)

        # Workflow rerun (runAttempt=2) records under retries in ledger and prints retry warning in progress.
        self._make_batch('b-rerun', svg_slice[:2], run_attempt=2)
        snap2 = dict(snapshot, runAttempt=2)
        (self.root / 'snapshot2.json').write_text(json.dumps(snap2, sort_keys=True))
        proc2 = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-ledger.py', 'inventory', 'ledger-rerun',
             '--snapshot', 'snapshot2.json', '--shards', 'b-rerun/report.json', '--shards-plan', 'plan'],
            cwd=self.root, capture_output=True, text=True,
        )
        self.assertEqual(proc2.returncode, 0, proc2.stderr)
        sum2 = json.loads((self.root / 'ledger-rerun/summary.json').read_bytes())
        self.assertEqual(sum2['totals']['hosts']['node']['first'].get('pass', 0), 0)
        self.assertEqual(sum2['totals']['hosts']['node']['first'].get('incomplete', 0), 2)
        self.assertEqual(sum2['totals']['hosts']['node']['retries'].get('pass', 0), 2)
        self.cli('progress', extra=['--receipts', 'b-rerun', '--markdown', 'rerun.md'])
        self.assertIn('runAttempt=2', (self.root / 'rerun.md').read_text())
        retry = json.loads(self.cli('progress', extra=['--receipts', 'b-rerun']).stdout)
        self.assertEqual(retry['hosts']['node']['tested'], 0)
        self.assertEqual(retry['hosts']['node']['completedShards'], 0)
        proc = subprocess.run(
            [sys.executable, '-B', 'tools/wpt-ledger.py', 'inventory', 'ledger-wrong-attempt',
             '--snapshot', 'snapshot.json', '--shards', 'b-rerun/report.json', '--shards-plan', 'plan'],
            cwd=self.root, capture_output=True, text=True,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn('workflow attempt mismatch', proc.stderr)

    def test_cache_identity_separates_refs_builds_hosts_and_attempts(self):
        text = (ROOT / '.github/workflows/wpt-shards-scheduled.yml').read_text()
        block = text.split('id: config', 1)[1].split('run: |', 1)[1].split('      - name:', 1)[0]
        env = dict(GITHUB_REF='refs/heads/main', PLAN_SHA=self.plan_sha, GIT_COMMIT=self.COMMIT,
                   GIT_TREE=self.TREE, ENGINE_SHA=self.ENGINE, TARGET_HOST='node',
                   HOST_SHA=self.HOST_SHA['node'], GITHUB_RUN_ATTEMPT='1', GITHUB_RUN_ID='42',
                   INPUT_START_SHARD='', INPUT_BATCH_INDEX='', INPUT_RESUME_FROM_CACHE='true')

        def config(**changes):
            output = self.root / 'outputs'
            output.write_text('')
            subprocess.run(['bash', '-eu', '-c', block], check=True,
                           env=dict(os.environ, **env, GITHUB_OUTPUT=str(output)) | changes)
            return dict(line.split('=', 1) for line in output.read_text().splitlines())

        base = config()
        self.assertEqual(base['use_cache'], 'true')
        self.assertEqual(base['cache_prefix'], config(GITHUB_RUN_ID='43')['cache_prefix'])
        self.assertNotEqual(base['cache_key'], config(GITHUB_RUN_ID='43')['cache_key'])
        for key in ('GITHUB_REF', 'PLAN_SHA', 'GIT_COMMIT', 'GIT_TREE', 'ENGINE_SHA',
                    'TARGET_HOST', 'HOST_SHA', 'GITHUB_RUN_ATTEMPT'):
            self.assertNotEqual(base['cache_prefix'], config(**{key: env[key] + '2'})['cache_prefix'], key)
        for changes in (dict(GITHUB_RUN_ATTEMPT='2'), dict(INPUT_START_SHARD='0'),
                        dict(INPUT_BATCH_INDEX='0'), dict(INPUT_RESUME_FROM_CACHE='false')):
            self.assertEqual(config(**changes)['use_cache'], 'false')

    def test_scheduled_workflow_yaml_contract(self):
        workflow_path = ROOT / '.github/workflows/wpt-shards-scheduled.yml'
        self.assertTrue(workflow_path.is_file(), 'scheduled workflow file missing')
        text = workflow_path.read_text()
        self.assertNotIn('\t', text, 'YAML must not contain tab characters')

        # Parse top-level sections and verify triggers never include pull_request or push.
        lines = text.splitlines()
        top_keys = [line.split(':', 1)[0] for line in lines if line and not line.startswith((' ', '#'))]
        self.assertIn('on', top_keys)
        self.assertIn('jobs', top_keys)
        self.assertIn('permissions', top_keys)

        on_idx = next(i for i, line in enumerate(lines) if line == 'on:')
        on_block = []
        for line in lines[on_idx + 1:]:
            if line and not line.startswith((' ', '#')):
                break
            on_block.append(line)
        on_triggers = {line.strip().split(':', 1)[0] for line in on_block if re.match(r'^  [a-z_]+:', line)}
        self.assertEqual(on_triggers, {'schedule', 'workflow_dispatch'})
        self.assertNotIn('pull_request', on_triggers)
        self.assertNotIn('push', on_triggers)

        # Verify read-only permissions and non-canceling concurrency.
        self.assertIn('permissions:\n  contents: read\n', text)
        self.assertIn('cancel-in-progress: false', text)

        # Verify all expected workflow_dispatch inputs exist.
        for field in ('host', 'start_shard', 'shard_count', 'batch_index', 'feature_filter', 'time_budget', 'resume_from_cache'):
            self.assertRegex(text, rf'(?m)^      {field}:$')

        # Verify every uses: reference is pinned to a 40-hex commit SHA.
        uses = re.findall(r'uses:\s*([^\s#]+)', text)
        self.assertTrue(uses)
        for ref in uses:
            self.assertRegex(ref, r'^[A-Za-z0-9_.-]+/[A-Za-z0-9_./-]+@[a-f0-9]{40}$', f'unpinned action: {ref}')

        # Verify pinned WPT commit, manifest digest, size-five plan digest, and Kitesurf pin.
        self.assertIn('ed5a113c628a2fe255aad1861b2b6e6c230b1817', text)
        self.assertIn('eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4', text)
        self.assertIn('ceb972da0826461f2e9cdc30e60a859138dd4e5ebfa747fcb625ba96f43efca5', text)
        self.assertIn('7c050cb21480ae52cc9a811806bcdf9bc76f69be', text)

        # Verify workflow wires tools/wpt-shards.py, wpt-ledger.py, wpt-conformance.py --current-tree --verify,
        # and retains raw per-shard artifacts + unified ledger artifacts.
        self.assertIn('tools/wpt-shards.py', text)
        self.assertIn('tools/wpt-ledger.py', text)
        self.assertIn('tools/wpt-conformance.py --current-tree', text)
        self.assertIn('--verify out/current-tree-conformance.json', text)
        self.assertIn('wpt-shards-raw-', text)
        self.assertIn('wpt-shards-ledger-', text)

        # Verify no direct `${{ inputs.* }}` interpolation inside `run:` shell blocks.
        in_run = False
        run_indent = 0
        for line in lines:
            stripped = line.lstrip(' ')
            indent = len(line) - len(stripped)
            if in_run:
                if stripped and indent <= run_indent:
                    in_run = False
                else:
                    self.assertNotIn('${{', line, f'unsafe inputs interpolation in run block: {line}')
            if re.match(r'^\s*run:\s*\|?\s*$', line) or re.match(r'^\s*run:\s+\S', line):
                if '${{' in line:
                    self.fail(f'unsafe inputs interpolation in run line: {line}')
                if stripped.endswith('|'):
                    in_run = True
                    run_indent = indent

        self.assertNotIn('continue-on-error:', text)
        self.assertIn('if: always()\n        uses: actions/upload-artifact@', text)
        self.assertIn('pattern: wpt-shards-state-${{ github.run_attempt }}-*', text)
        self.assertIn('name: wpt-shards-state-${{ github.run_attempt }}-${{ matrix.host }}', text)
        self.assertEqual(text.count('name: ${{ needs.prepare.outputs.build_name }}'), 2)
        self.assertIn('mv out/host-state out/prev-state', text)
        cache_paths = re.findall(r'uses: actions/cache/(?:save|restore)@.*\n        with:\n          path: (.*)\n          key: \$\{\{ steps.config', text)
        self.assertEqual(cache_paths, ['out/host-state', 'out/host-state'])

        # If PyYAML is installed in the test environment, also parse with yaml.safe_load.
        try:
            import yaml
        except ModuleNotFoundError:
            return
        parsed = yaml.safe_load(text)
        triggers = parsed.get('on', parsed.get(True))
        self.assertEqual(set(triggers), {'schedule', 'workflow_dispatch'})


if __name__ == '__main__':
    unittest.main()
