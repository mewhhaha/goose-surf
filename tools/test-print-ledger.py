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
            self.assertEqual(ledger.capability(row | dict(meta={key:True})), ('unsupported', key))
        mixed = row | dict(refs=[['/b', '=='], ['/c', '!=']])
        self.assertEqual(ledger.capability(mixed), ('unsupported', 'mixed references'))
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
        result = ledger.comparison(row, test, ref)
        self.assertEqual(result['status'], 'FAIL')
        self.assertEqual([p['difference'] for p in result['pairs']], [None, 'pixels', 'count'])
        row['meta'] = dict(page_ranges={'/a':[[3], [1], [3]], '/b':[[1, 2]]})
        self.assertEqual(ledger.comparison(row, test, ref)['status'], 'PASS')
        reversed_pages = pages('blue', 'red')
        self.assertEqual(ledger.comparison(row, test, reversed_pages)['status'], 'FAIL')
        row['refs'][0][1] = '!='
        self.assertEqual(ledger.comparison(row, test, ref)['status'], 'FAIL')
        self.assertEqual(ledger.comparison(row, test[:2], ref)['reason'], 'missing selected page')
        ref[1]['width'] = 481
        result = ledger.comparison(row, test, ref)
        self.assertEqual(result['status'], 'PASS')
        self.assertEqual(result['pairs'][1]['difference'], 'geometry')

    def test_local_audit(self):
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
            self.assertEqual(set(report['rows'][0]['receipts']), {'node', 'native'})
            self.assertFalse(report['rows'][1]['receipts'])
            with self.assertRaisesRegex(ValueError, 'changed local receipt'):
                ledger.current(self.raw, [(node[0], '0'*64)])
            with self.assertRaisesRegex(ValueError, 'duplicate'):
                ledger.current(self.raw, [node, node])
            for edit in (dict(tree='c'*40), dict(pin='other'), dict(dpi=72), dict(results=[]),
                         dict(selection=[row['url']]*2)):
                with self.subTest(edit=edit), self.assertRaises(ValueError):
                    ledger.current(self.raw, [node, save(receipt('native') | edit)])
            for edit in (dict(status='FAIL'), dict(pairs=[]), dict(meta={'testdriver':True})):
                run = receipt('native')
                run['results'][0].update(edit)
                with self.subTest(edit=edit), self.assertRaises(ValueError):
                    ledger.current(self.raw, [save(run)])


if __name__ == '__main__':
    unittest.main()
