"""Synthetic offline controls for the print ledger. No WPT checkout or browser."""
from hashlib import sha256
import importlib.util
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

spec = importlib.util.spec_from_file_location('ledger', Path(__file__).with_name('print-ledger.py'))
ledger = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ledger)


class PrintLedger(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for sub in ('tools', 'test', 'docs'):
            (root / sub).mkdir()
        self.enterContext(patch.object(ledger, 'ROOT', root))
        self.enterContext(patch.object(ledger, 'EXTRA_CHECKS', set()))
        urls = sorted(ledger.CONTROLS) + [f'/sample-{i}.html' for i in range(448)]
        items = {u[1:]: ['blob', [None, [['/ref.html', '==']], {}]] for u in urls}
        self.raw = json.dumps(dict(version=9, url_base='/', items={'print-reftest': items})).encode()
        (root / 'tools/wpt-shards-baseline.json').write_text(json.dumps(
            dict(wpt='synthetic', manifestSha256=sha256(self.raw).hexdigest())))
        (root / 'test/scorecard-manifest.json').write_text('{"revisions":{"wpt":"synthetic"}}')
        for name, paths in [('fragmentation-print', urls[:70]), ('print-page-checks', urls[70:250]),
                            ('rendering-checks', urls[:17])]:
            (root / 'docs' / (name + '.tsv')).write_text('path\n' + '\n'.join(paths))

    def test_changed_inputs(self):
        with self.assertRaisesRegex(ValueError, 'manifest digest'):
            ledger.report(self.raw + b' ')
        with self.assertRaisesRegex(ValueError, 'changed print archive'):
            ledger.report(self.raw, b'unrecognized')
        (ledger.ROOT / 'test/scorecard-manifest.json').write_text('{"revisions":{"wpt":"other"}}')
        with self.assertRaisesRegex(ValueError, 'WPT pin'):
            ledger.report(self.raw)

    def test_inventory_has_no_verdicts(self):
        report = ledger.report(self.raw)
        self.assertIsNone(report['snapshot'])
        self.assertEqual(len(report['rows']), 456)
        self.assertTrue(all(row['receipts'] == {} for row in report['rows']))
        self.assertNotIn('receipt', report['totals'])

    def test_page_provenance(self):
        with ZipFile(BytesIO(), 'w') as archive:
            archive.writestr('doc.pdf', b'synthetic')
            doc = dict(pdf=sha256(b'synthetic').hexdigest(), pages=[])
            for i, rgb in enumerate((b'red', b'ink'), 1):
                archive.writestr(f'doc-{i}.ppm', b'P6\n1 1\n255\n' + rgb)
                doc['pages'].append(dict(number=i, width=1, height=1, rgb=sha256(rgb).hexdigest()))
            self.assertEqual(ledger.verify_pages(archive, 'doc', doc), 2)
            for change in (dict(number=1), dict(width=2), dict(height=0), dict(rgb='stale'), dict(rgb=None)):
                with self.subTest(change=change), self.assertRaises(ValueError):
                    pages = [doc['pages'][0], doc['pages'][1] | change]
                    ledger.verify_pages(archive, 'doc', doc | dict(pages=pages))
            for pages in ([], doc['pages'][:1], doc['pages'] + [{}]):
                with self.subTest(count=len(pages)), self.assertRaises(ValueError):
                    ledger.verify_pages(archive, 'doc', doc | dict(pages=pages))

    def test_selected_page_pairs(self):
        row = dict(url='/a', refs=[['/b', '!=']], meta={'page_ranges': {'/a': [[2], [4]], '/b': [[1, 2]]}})
        pairs = [dict(testPage=n, refPage=n//2, difference=None) for n in (2, 4)]
        ledger.verify_pairs(row, [4, 3], pairs)
        for bad in (None, [], pairs[:1], pairs[::-1], [pairs[0], {}]):
            with self.subTest(pairs=bad), self.assertRaises(ValueError):
                ledger.verify_pairs(row, [4, 3], bad)
        with self.assertRaisesRegex(ValueError, 'missing selected page'):
            ledger.verify_pairs(row, [3, 3], pairs)

    def test_unequal_counts_keep_unmatched_page(self):
        row = dict(url='/a', refs=[['/b', '!=']], meta={})
        pairs = [dict(testPage=1, refPage=1, difference=None),
                 dict(testPage=None, refPage=2, difference='count')]
        ledger.verify_pairs(row, [1, 2], pairs)
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            ledger.verify_pairs(row, [1, 2], pairs[:1])

    def test_support_is_separate_from_gate_membership(self):
        report = ledger.current(self.raw)
        self.assertEqual(report['totals'], {'supported':456})
        self.assertTrue(all(not r['receipts'] for r in report['rows']))
        self.assertIn('print-checks', report['rows'][0]['gates'])
        row = dict(url='/a', refs=[['/b', '==']], meta={})
        for key in ('fuzzy', 'testdriver'):
            self.assertEqual(ledger.capability(row | dict(meta={key:True}), version=2), ('unsupported', key))
        mixed = row | dict(refs=[['/b', '=='], ['/c', '!=']])
        self.assertEqual(ledger.capability(mixed, version=2), ('unsupported', 'mixed references'))
        for refs in ([], [['/b', '?']], [['', '==']]):
            self.assertEqual(ledger.capability(row | dict(refs=refs))[0], 'malformed')
        for ranges in ({'/c':[[1]]}, {'/a':[]}, {'/a':[[2, 1]]}, {'/b':[[0]]}, {'/a':[[True]]}):
            self.assertEqual(ledger.capability(row | dict(meta=dict(page_ranges=ranges)))[0], 'malformed')

    def test_physical_order_blank_geometry_and_mismatch(self):
        def pages(*colors):
            return [dict(number=i, width=480, height=288, rgb=c, blank=c == 'white')
                    for i, c in enumerate(colors, 1)]
        row = dict(url='/a', refs=[['/b', '==']], meta={})
        test = pages('red', 'white', 'blue')
        ref = pages('red', 'blue')
        result = ledger.comparison(row, test, ref, row['refs'][0])
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual([p['difference'] for p in result['pairs']], [None, 'pixels', 'count'])
        row['meta'] = dict(page_ranges={'/a':[[3], [1], [3]], '/b':[[1, 2]]})
        self.assertEqual(ledger.comparison(row, test, ref, row['refs'][0])['status'], 'PASS')
        reversed_pages = pages('blue', 'red')
        self.assertEqual(ledger.comparison(row, test, reversed_pages, row['refs'][0])['status'], 'FAIL')
        row['refs'][0][1] = '!='
        self.assertEqual(ledger.comparison(row, test, ref, row['refs'][0])['status'], 'FAIL')
        self.assertEqual(ledger.comparison(row, test[:2], ref, row['refs'][0])['reason'], 'missing selected page')
        ref[1]['width'] = 481
        result = ledger.comparison(row, test, ref, row['refs'][0])
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual(result['pairs'][1]['difference'], 'geometry')

    def test_v2_local_audit(self):
        row = ledger.current(self.raw)['rows'][0]
        commit = 'a' * 40
        result = dict(status='PASS', pairs=[dict(testPage=1, refPage=1, difference=None)])
        def receipt(host):
            build = dict(hostMode=host, gitCommit=commit, hostSha256='1'*64, ksEngineSha256='2'*64)
            return dict(version=2, pin='synthetic', manifestSha256=sha256(self.raw).hexdigest(),
                        tree='b'*40, commit=commit, mode=host, build=build, run='local', dpi=96,
                        paper=ledger.PAPER, selection=[row['url']], results=[
                            dict(url=row['url'], refs=row['refs'], meta=row['meta'], **result)])
        def save(run):
            path = ledger.ROOT / (run['mode'] + '.json')
            data = json.dumps(run).encode()
            path.write_bytes(data)
            return path, sha256(data).hexdigest()
        node = save(receipt('node'))
        with patch.object(ledger, 'measure', return_value=result):
            report = ledger.current(self.raw, [node, save(receipt('native'))])
            self.assertEqual(report['version'], 2)
            self.assertEqual(set(report['rows'][0]['receipts']), {'node', 'native'})
            self.assertFalse(report['rows'][1]['receipts'])
            with self.assertRaisesRegex(ValueError, 'changed local receipt'):
                ledger.current(self.raw, [(node[0], '0'*64)])
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                ledger.current(self.raw, [node, node])
            for edit in (dict(version=3), dict(tree='c'*40), dict(pin='other'), dict(dpi=72), dict(results=[]),
                         dict(selection=[row['url']]*2)):
                with self.subTest(edit=edit), self.assertRaises(ValueError):
                    ledger.current(self.raw, [node, save(receipt('native') | edit)])
            for edit in (dict(status='FAIL'), dict(pairs=[]), dict(meta={'testdriver':True})):
                run = receipt('native')
                run['results'][0].update(edit)
                with self.subTest(edit=edit), self.assertRaises(ValueError):
                    ledger.current(self.raw, [save(run)])

    def test_classification(self):
        row = dict(url='/a', refs=[['/b', '==']], meta={})
        self.assertEqual(ledger.capability(row), ('supported', None))
        self.assertEqual(ledger.capability(row | dict(meta={'testdriver': True})), ('supported', None))
        self.assertEqual(ledger.capability(row | dict(meta={'testdriver': True}), version=3), ('unsupported', 'testdriver'))
        self.assertEqual(ledger.capability(row | dict(meta={'testdriver': True}), version=2), ('unsupported', 'testdriver'))
        for change in (dict(refs=[]), dict(refs=[['', '==']]), dict(refs=[['/b', '?']]),
                       dict(meta={'page_ranges': {'/c': [[1]]}}),
                       dict(meta={'page_ranges': {'/a': [[3, 2]]}}),
                       dict(meta={'page_ranges': {'/a': [[0]]}}),
                       dict(meta={'fuzzy': [[None, [[0, 256], [0, 1]]]]}),
                       dict(meta={'testdriver': False}),
                       dict(meta={'testdriver': 1}),
                       dict(meta={'testdriver': 'yes'})):
            with self.subTest(change=change):
                self.assertEqual(ledger.capability(row | change)[0], 'malformed')
        for meta in ({'unknown': 1}, {'fuzzy': [['/b', [[0, 1], [0, 5]]]]}):
            self.assertEqual(ledger.capability(row | dict(meta=meta))[0], 'unsupported')

    @staticmethod
    def sheets(*colors):
        return [dict(number=i, width=len(data)//3, height=1, data=data, rgb=sha256(data).hexdigest())
                for i, data in enumerate(colors, 1)]

    def test_physical_order_blank_and_missing_pages(self):
        row = dict(url='/a', meta={'page_ranges': {'/a': [[3], [1]], '/b': [[1, 2]]}})
        a = self.sheets(b'red', b'\xff'*3, b'ink')
        b = self.sheets(b'red', b'ink')
        match = ['/b', '==']
        mismatch = ['/b', '!=']
        result = ledger.comparison(row, a, b, match)
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual([p['testPage'] for p in result['pairs']], [1, 3])
        self.assertEqual(ledger.comparison(row, a, b[::-1], match)['status'], 'FAIL')
        for missing in ([], a[:2]):
            self.assertEqual(ledger.comparison(row, missing, b, mismatch)['status'], 'FAIL')
        row['meta'] = {}
        self.assertEqual(ledger.comparison(row, a, a, mismatch)['status'], 'FAIL')
        diff = ledger.comparison(row, a, b, mismatch)
        self.assertEqual(diff['status'], 'PASS')
        self.assertEqual([p['difference'] for p in diff['pairs']], [None, 'pixels', 'count'])
        self.assertEqual(ledger.compare_pages(a[0], a[0] | dict(width=2), None)['difference'], 'geometry')

    def test_fuzzy_per_page(self):
        row = dict(url='/a', meta={'fuzzy': [[None, [[0, 2], [0, 1]]]]})
        a = self.sheets(b'abcdef', b'abcdef')
        b = self.sheets(b'abedef', b'abcdeg')
        result = ledger.comparison(row, a, b, ['/b', '=='])
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual([(p['maxDifference'], p['totalPixels']) for p in result['pairs']], [(2, 1), (1, 1)])
        for rgb in (b'abfdef', b'acedeg'):
            b = self.sheets(b'abcdef', rgb)
            self.assertEqual(ledger.comparison(row, a, b, ['/b', '=='])['status'], 'FAIL')

    def test_multiple_links(self):
        links = [['/a', '=='], ['/b', '=='], ['/c', '!=']]
        ok = dict(status='PASS', pairs=[dict(testPage=1, refPage=1)])
        bad = ok | dict(status='FAIL')
        self.assertEqual(ledger.verdict(links, [ok, bad, ok]), 'PASS')
        self.assertEqual(ledger.verdict(links, [bad, bad, ok]), 'FAIL')
        self.assertEqual(ledger.verdict(links, [ok, ok, bad]), 'FAIL')
        self.assertEqual(ledger.verdict(links, [ok, bad | dict(pairs=[]), ok]), 'FAIL')

    def test_local_replay_rejects_stale_results(self):
        report = ledger.current(self.raw)
        row = report['rows'][0]
        build = dict(hostMode='node', gitCommit='c'*40, ksEngineSha256='a'*64, hostSha256='b'*64)
        run = {k: report[k] for k in ('pin', 'manifestSha256', 'version', 'dpi', 'paper')}
        result = {k: row[k] for k in ('url', 'refs', 'meta', 'feature')}
        run.update(build=build, commit=build['gitCommit'], tree='d'*40, mode='node', run='test',
                   selection=[row['url']], results=[result | dict(status='PASS')])
        path = ledger.ROOT / 'receipt.json'
        path.write_text(json.dumps(ledger.seal(run)))
        digest = sha256(path.read_bytes()).hexdigest()
        with self.assertRaisesRegex(ValueError, 'changed local receipt'):
            ledger.current(self.raw, [(path, '0'*64)])
        with patch.object(ledger, 'measure', return_value=dict(status='FAIL')):
            with self.assertRaisesRegex(ValueError, 'changed PDF'):
                ledger.current(self.raw, [(path, digest)])

    def test_v4_testdriver_local_audit_and_v3_compatibility(self):
        items = json.loads(self.raw)['items']['print-reftest']
        url = sorted(ledger.CONTROLS)[0]
        items[url[1:]][1][2] = {'testdriver': True}
        raw = json.dumps(dict(version=9, url_base='/', items={'print-reftest': items})).encode()
        (ledger.ROOT / 'tools/wpt-shards-baseline.json').write_text(json.dumps(
            dict(wpt='synthetic', manifestSha256=sha256(raw).hexdigest())))
        report = ledger.current(raw)
        self.assertEqual(report['version'], 4)
        self.assertEqual(report['totals'], {'supported': 456})
        row = next(r for r in report['rows'] if r['url'] == url)
        self.assertEqual((row['support'], row['reason']), ('supported', None))
        build = dict(hostMode='node', gitCommit='c'*40, ksEngineSha256='a'*64, hostSha256='b'*64)
        base = {k: report[k] for k in ('pin', 'manifestSha256', 'dpi', 'paper')}
        base.update(build=build, commit=build['gitCommit'], tree='d'*40, mode='node', run='v4-test',
                    selection=[url])
        fields = {k: row[k] for k in ('url', 'refs', 'meta', 'feature')}
        measured = dict(status='PASS', test=dict(pdf='1'*64, count=1, pages=[]), comparisons=[])
        v4_path = ledger.ROOT / 'v4.json'
        v4_path.write_text(json.dumps(ledger.seal(base | dict(version=4, results=[fields | measured]))))
        v4_digest = sha256(v4_path.read_bytes()).hexdigest()
        with patch.object(ledger, 'measure', return_value=measured):
            audited = ledger.current(raw, [(v4_path, v4_digest)])
            self.assertEqual(audited['version'], 4)
            self.assertEqual(next(r for r in audited['rows'] if r['url'] == url)['receipts']['node']['status'], 'PASS')
            # In v4, marking testdriver as UNSUPPORTED must fail replay audit.
            bad_v4 = ledger.ROOT / 'bad-v4.json'
            bad_v4.write_text(json.dumps(ledger.seal(base | dict(version=4, results=[fields | dict(status='UNSUPPORTED', reason='testdriver')]))))
            with self.assertRaisesRegex(ValueError, 'changed PDF'):
                ledger.current(raw, [(bad_v4, sha256(bad_v4.read_bytes()).hexdigest())])
            bad = json.loads(v4_path.read_bytes())
            bad_v4.write_text(json.dumps(ledger.seal(bad | dict(retried=True))))
            with self.assertRaisesRegex(ValueError, 'unexpected print receipt fields'):
                ledger.current(raw, [(bad_v4, sha256(bad_v4.read_bytes()).hexdigest())])
            bad['results'][0]['test']['count'] = True
            bad_v4.write_text(json.dumps(ledger.seal(bad)))
            with self.assertRaisesRegex(ValueError, 'changed PDF'):
                ledger.current(raw, [(bad_v4, sha256(bad_v4.read_bytes()).hexdigest())])
            bad['results'][0]['meta']['testdriver'] = 1
            bad_v4.write_text(json.dumps(ledger.seal(bad)))
            with self.assertRaisesRegex(ValueError, 'changed comparison'):
                ledger.current(raw, [(bad_v4, sha256(bad_v4.read_bytes()).hexdigest())])
            bad_v4.write_text('{"status":"PASS","status":"FAIL"}')
            with self.assertRaisesRegex(ValueError, 'duplicate receipt key'):
                ledger.read_run(bad_v4, sha256(bad_v4.read_bytes()).hexdigest())
        # Historical v3 receipts still classify testdriver as UNSUPPORTED.
        v3_path = ledger.ROOT / 'v3.json'
        v3_path.write_text(json.dumps(base | dict(version=3, results=[fields | dict(status='UNSUPPORTED', reason='testdriver')])))
        v3_audited = ledger.current(raw, [(v3_path, sha256(v3_path.read_bytes()).hexdigest())])
        self.assertEqual(v3_audited['version'], 3)
        self.assertEqual(next(r for r in v3_audited['rows'] if r['url'] == url)['receipts']['node'],
                         dict(status='UNSUPPORTED', reason='testdriver'))


if __name__ == '__main__':
    unittest.main()
