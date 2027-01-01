"""Synthetic receipts only. PNGs are unrelated test bytes, never a real result."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import subprocess
import unittest
from unittest.mock import patch

from manual_wpt import BATCHES, CASES, MIMES, ROOT, FILES, TOTALS, audit, cards, digest, entries, instruction, recorded, report, summarize, surf_source


class Receipt(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / 'node-local'
        self.root = Path(tmp.name) / 'surf'
        self.root.mkdir()
        self.git('init', '-q')
        for name in ('host', 'src', 'out'):
            (self.root / name).mkdir()
        (self.root / '.gitignore').write_text('/out/\n')
        (self.root / 'host/ks-serve.mjs').write_bytes(b'node')
        (self.root / 'src/ks_engine.goose').write_bytes(b'source')
        self.git('add', '.')
        self.git('commit', '-qm', 'synthetic')
        self.source = dict(gitCommit=self.git('rev-parse', 'HEAD'), gitTree=self.git('rev-parse', 'HEAD^{tree}'))
        self.card = dict(kind='manual', host='node', surf=self.source, url='/synthetic', frames=['before', 'after'],
                         expectedResponses={'/cat': 'expected'}, checks=['catVisibleBefore', 'catScrolledOut'])

    def git(self, *args):
        return subprocess.check_output(['git', '-C', self.root, '-c', 'user.name=Synthetic',
                                        '-c', 'user.email=test@example.invalid', *args], text=True).strip()

    def write(self, name, obj):
        path = self.folder / (name + '.json')
        path.write_text(json.dumps(obj))
        return digest(path.read_bytes())

    def capture(self):
        self.folder.mkdir()
        frames = {}
        for i, name in enumerate(self.card['frames']):
            image = ROOT / 'docs/rendering-examples/line-break-anywhere-001' / ('goose.png', 'goose-ref.png')[i]
            data = image.read_bytes()
            (self.folder / (name + '.png')).write_bytes(data)
            frames[name] = dict(sha256=digest(data), viewport=[800, 600], windowScroll=[0, 0])
            if 'steps' in self.card:
                frames[name].update(state=dict(hover=i > 0, active=False, focus=False, scroll=[0, 0]))
            elif self.card['kind'] == 'manual':
                frames[name].update(target='#test-container', scrollTop=i * 120)
        (self.root / 'out/ks-engine').write_bytes(b'engine')
        (self.root / 'out/ks-serve').write_bytes(b'native')
        self.build = dict(self.source, hostMode=self.card['host'], ksEngineSha256=digest(b'engine'),
                          hostSha256=digest(self.card['host'].encode()))
        self.attempt = dict(card=self.card.copy(), execution='executed', producer=self.build,
                            responses=self.card['expectedResponses'].copy(), captures=frames)
        sha = self.write('attempt', self.attempt)
        self.review = dict(kind='human', reviewer='synthetic', attemptSha256=sha, verdict='PASS',
                           observations={k: dict(met=True, note='synthetic '+k) for k in self.card['checks']})

    def read(self):
        return audit(self.card, self.folder, self.root)

    def test_missing_and_blocked(self):
        self.assertEqual(self.read()['state'], 'no-result')
        self.folder.mkdir()
        self.write('attempt', dict(card=self.card, execution='blocked', reason='fixture unavailable'))
        self.assertEqual(self.read()['state'], 'blocked')
        self.assertIsNone(self.read()['verdict'])
        self.write('review', {'verdict': 'PASS'})
        with self.assertRaises(ValueError):
            self.read()

    def test_execution_never_supplies_verdict(self):
        self.capture()
        self.assertEqual(self.read()['state'], 'manual-required')
        self.assertIsNone(self.read()['verdict'])
        for key in ('verdict', 'chromiumMatch'):
            self.write('attempt', dict(self.attempt, **{key: 'PASS'}))
            with self.assertRaises(ValueError):
                self.read()

    def test_visual_requires_both_observations(self):
        self.card.update(kind='visual', frames=['view'], checks=['greenText', 'greenBulletOnLeft'])
        self.capture()
        self.assertIsNone(self.read()['verdict'])
        self.write('review', self.review)
        self.assertEqual(self.read()['verdict'], 'PASS')
        self.review['observations']['greenBulletOnLeft']['met'] = False
        self.write('review', self.review)
        with self.assertRaises(ValueError):
            self.read()
        self.write('review', dict(self.review, verdict='FAIL'))
        self.assertEqual(self.read()['verdict'], 'FAIL')

    def test_review_requires_bound_evidence(self):
        self.capture()
        for change in (dict(kind='comparison'), dict(reviewer=''), dict(observations={}),
                       dict(attemptSha256='0'*64), dict(verdict=None)):
            self.write('review', dict(self.review, **change))
            with self.assertRaises(ValueError):
                self.read()
        self.write('review', self.review)
        self.assertEqual(self.read()['state'], 'reviewed')
        self.write('attempt', dict(reversed(list(self.attempt.items()))))
        with self.assertRaises(ValueError):
            self.read()

    def test_manual_needs_visible_cat_and_distinct_evidence_for_pass(self):
        self.capture()
        self.review['observations']['catVisibleBefore']['met'] = False
        self.write('review', dict(self.review, verdict='FAIL'))
        with self.assertRaises(ValueError):
            self.read()
        self.review['observations']['catVisibleBefore']['met'] = True
        image = (self.folder / 'before.png').read_bytes()
        (self.folder / 'after.png').write_bytes(image)
        self.attempt['captures']['after']['sha256'] = digest(image)
        self.review['attemptSha256'] = self.write('attempt', self.attempt)
        self.write('review', self.review)
        with self.assertRaises(ValueError):
            self.read()

    def test_identity_and_resource_changes(self):
        self.capture()
        for key, value in [('card', dict(self.card, host='native')), ('card', dict(self.card, url='/other')),
                           ('responses', {}), ('responses', {'/cat': 'changed'}), ('producer', {})]:
            self.write('attempt', dict(self.attempt, **{key: value}))
            with self.assertRaises(ValueError):
                self.read()

    def test_plans_track_new_source_without_changing_wpt_or_implying_execution(self):
        inventory = ('f'*40, 'a'*64, {url: {} for url in FILES}, {url: 'synthetic' for url in FILES})
        with patch('manual_wpt.inventory', return_value=inventory):
            before = cards(None, None, self.root)
            self.git('commit', '--allow-empty', '-qm', 'same tree, new commit')
            after = cards(None, None, self.root)
        self.assertEqual(set(after), {'node-color', 'native-color', 'node-local', 'native-local'})
        for name, card in after.items():
            self.assertEqual(before[name]['surf'], self.source)
            self.assertEqual(card['surf']['gitCommit'], self.git('rev-parse', 'HEAD'))
            self.assertNotEqual(card['surf']['gitCommit'], self.source['gitCommit'])
            self.assertEqual(card['surf']['gitTree'], self.source['gitTree'])
            self.assertEqual((card['wpt'], card['manifestSha256']), inventory[:2])
            self.assertEqual(dict(before[name], surf=card['surf']), card)
            result = audit(card, self.folder.with_name(name), self.root)
            self.assertEqual((result['execution'], result['state'], result['verdict']),
                             ('no-result', 'no-result', None))

    def test_source_follows_clean_checkout_and_rejects_stale_receipt(self):
        self.assertEqual(surf_source(self.root), self.source)
        self.capture()
        (self.root / 'src/ks_engine.goose').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'dirty'):
            surf_source(self.root)
        self.git('commit', '-qam', 'new source')
        current = surf_source(self.root)
        for field in ('gitCommit', 'gitTree'):
            self.assertNotEqual(current[field], self.source[field])
            self.assertEqual(current[field], self.git('rev-parse', 'HEAD' if field == 'gitCommit' else 'HEAD^{tree}'))
        with self.assertRaisesRegex(ValueError, 'changed Surf source'):
            self.read()
        self.card['surf'] = current
        with self.assertRaisesRegex(ValueError, 'changed source'):
            self.read()

    def test_wrong_host_source_or_build_cannot_supply_evidence(self):
        self.capture()
        for change in [dict(hostMode='native'), dict(gitCommit='c'*40), dict(gitTree='d'*40),
                       dict(hostSha256=digest(b'native')), dict(ksEngineSha256=digest(b'other'))]:
            self.write('attempt', dict(self.attempt, producer=dict(self.build, **change)))
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'producer differs'):
                self.read()

    def test_native_requires_matching_artifacts_even_with_review(self):
        self.folder = self.folder.with_name('native-local')
        self.card['host'] = 'native'
        self.capture()
        self.write('review', self.review)
        self.assertEqual(self.read()['producer'], self.build)
        library = self.root / 'out/engine.so'
        library.write_bytes(b'library')
        with self.assertRaisesRegex(ValueError, 'producer differs'):
            self.read()
        library.unlink()
        (self.root / 'out/ks-serve').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError, 'producer differs'):
            self.read()
        (self.root / 'out/ks-engine').unlink()
        with self.assertRaises(FileNotFoundError):
            self.read()

    def test_container_scrolling_and_capture_integrity(self):
        self.capture()
        frames = self.attempt['captures']
        for change in (dict(target='window'), dict(windowScroll=[0, 120]), dict(scrollTop=0),
                       dict(scrollTop=98), dict(viewport=[799, 600]), dict(sha256='0'*64)):
            after = dict(frames['after'], **change)
            self.write('attempt', dict(self.attempt, captures=dict(frames, after=after)))
            with self.assertRaises(ValueError):
                self.read()
        self.write('attempt', self.attempt)
        (self.folder / 'before.png').unlink()
        with self.assertRaises(FileNotFoundError):
            self.read()



    def test_explicit_pending_attempt_cannot_award_any_verdict(self):
        self.capture()
        pending = dict(self.attempt, status='manual-required', verdict=None)
        self.write('attempt', pending)
        self.assertEqual(self.read()['state'], 'manual-required')
        self.assertIsNone(self.read()['verdict'])
        for change in (dict(status='reviewed'), dict(verdict='PASS'), dict(verdict='FAIL')):
            self.write('attempt', dict(pending, **change))
            with self.assertRaises(ValueError):
                self.read()

    def test_exact_response_observations(self):
        expected = dict(status=200, mime='image/png', sha256='d'*64, blob='c'*40)
        self.card['expectedResponses'] = {'/cat': expected}
        self.capture()
        self.assertEqual(self.read()['state'], 'manual-required')
        for change in (dict(status=404), dict(mime='text/html'), dict(sha256='b'*64), dict(blob='f'*40)):
            self.write('attempt', dict(self.attempt, responses={'/cat': dict(expected, **change)}))
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'resource'):
                self.read()

    def test_reject_ambiguous_json(self):
        self.capture()
        path = self.folder / 'review.json'
        self.write('review', self.review)
        path.write_text(path.read_text().replace('"PASS"', '"FAIL", "verdict":"PASS"'))
        with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
            self.read()
        path.unlink()
        path = self.folder / 'attempt.json'
        path.write_text(path.read_text().replace('"scrollTop": 120', '"scrollTop":0,"scrollTop":120'))
        with self.assertRaisesRegex(ValueError, 'duplicate JSON key'):
            self.read()

    def test_corrupt_png_even_with_updated_digest(self):
        self.capture()
        path = self.folder / 'before.png'
        image = bytearray(path.read_bytes())
        image[image.index(b'IDAT')+4] ^= 1
        path.write_bytes(image)
        self.attempt['captures']['before']['sha256'] = digest(image)
        self.write('attempt', self.attempt)
        with self.assertRaisesRegex(ValueError, 'damaged PNG'):
            self.read()

    def test_scroll_boundary_and_window_coordinates(self):
        self.capture()
        frames = self.attempt['captures']
        frames['after']['scrollTop'] = 99
        self.write('attempt', self.attempt)
        self.assertEqual(self.read()['state'], 'manual-required')
        for change in (dict(scrollTop=1), dict(scrollTop=False), dict(windowScroll=[0, 1]),
                       dict(windowScroll=[False, 0])):
            self.write('attempt', dict(self.attempt, captures=dict(frames, before=dict(frames['before'], **change))))
            with self.assertRaises(ValueError):
                self.read()

    def test_summary_separates_human_decisions_and_pending_evidence(self):
        self.card.update(wpt='a'*40, manifestSha256='b'*64)
        self.capture()
        rows = {'/synthetic': dict(source='/synthetic', kind='manual')}
        def counts():
            result = summarize(rows, {'node-local': self.read()})
            return result['totals']['node']

        self.assertEqual(counts()['manual-required'], 1)
        self.assertEqual(counts()['humanVerdicts'], {'PASS': 0, 'FAIL': 0})
        self.write('review', self.review)
        self.assertEqual(counts()['reviewed'], 1)
        self.assertEqual(counts()['humanVerdicts'], {'PASS': 1, 'FAIL': 0})
        self.review['observations']['catScrolledOut']['met'] = False
        self.write('review', dict(self.review, verdict='FAIL'))
        self.assertEqual(counts()['humanVerdicts'], {'PASS': 0, 'FAIL': 1})

    def test_unknown_receipt_is_not_silently_counted(self):
        with patch('manual_wpt.cards', return_value={}):
            with self.assertRaisesRegex(ValueError, 'unknown receipt'):
                report(None, None, self.root)

    def test_input_must_reach_its_target(self):
        self.card.update(checks=['The link is green.'], target='a', steps={'before': [], 'after': [{'hover': 'a'}]})
        self.capture()
        self.assertEqual((self.read()['state'], self.read()['verdict']), ('manual-required', None))
        frames = self.attempt['captures']
        before, after = frames['before'], frames['after']
        for change in (dict(state=before['state']), dict(state=dict(after['state'], hover=1)), dict(state=dict(after['state'], verdict='PASS')),
                       dict(viewport=[799, 600]), dict(target='a'), dict(sha256='0'*64)):
            self.write('attempt', dict(self.attempt, captures=dict(frames, after=dict(after, **change))))
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.read()
        # A wheel may move the page in place of the element, but not before any input.
        moved = dict(after, state=before['state'], windowScroll=[0, 40])
        self.write('attempt', dict(self.attempt, captures=dict(frames, after=moved)))
        self.assertEqual(self.read()['state'], 'manual-required')
        self.write('attempt', dict(self.attempt, captures=dict(before=dict(before, windowScroll=[0, 40]), after=after)))
        with self.assertRaisesRegex(ValueError, 'viewport'):
            self.read()

    def test_archived_attempts_name_one_source_and_build(self):
        self.capture()
        root = self.folder.parent / 'receipts'
        root.mkdir()
        self.folder = self.folder.rename(root / 'node-local')
        self.assertEqual(recorded(root), (self.source, {'node': self.build}))
        planned = {'node-local': self.card}
        with patch('manual_wpt.cards', return_value=planned) as plan:
            # No checkout of the producer is needed, and a review is still bound to its attempt.
            found = report(None, None, root, Path('/nonexistent'), archived=True)['node-local']
            self.assertEqual((found['state'], found['producer']), ('manual-required', self.build))
            self.assertEqual(plan.call_args.args[-1], self.source)
            self.write('review', dict(self.review, attemptSha256='0'*64))
            with self.assertRaisesRegex(ValueError, 'stale'):
                report(None, None, root, archived=True)
        other = root / 'node-other'
        other.mkdir()
        for change, why in ((dict(producer=dict(self.build, ksEngineSha256='0'*64)), 'more than one build'),
                            (dict(card=dict(self.card, surf={})), 'more than one source')):
            (other / 'attempt.json').write_text(json.dumps(dict(self.attempt, **change)))
            with self.assertRaisesRegex(ValueError, why):
                recorded(root)


class Batches(unittest.TestCase):
    def test_every_card_can_be_planned_and_counted_once(self):
        seen = [url for url, _, _ in CASES.values()]
        for batch in BATCHES.values():
            self.assertFalse(set(batch) & set(CASES))
            for name, case in batch.items():
                with self.subTest(name=name):
                    self.assertLessEqual(set(case), {'url', 'resources', 'checks', 'target', 'frames'})
                    self.assertTrue(case['checks'] and len(set(case['checks'])) == len(case['checks']))
                    self.assertTrue(all(check.endswith('.') for check in case['checks']))
                    self.assertTrue(all(Path(url).suffix in MIMES for url in [case['url'], *case.get('resources', ())]))
                    self.assertEqual('target' in case, 'frames' in case)
                    if 'frames' in case:
                        (first, nothing), *later = case['frames'].items()
                        self.assertEqual((first, nothing), ('before', []))
                        self.assertIn('after', dict(later))
                        for steps in dict(later).values():
                            self.assertTrue(steps)
                            for step in steps:
                                self.assertIn(set(step), ({'hover'}, {'press'}, {'release'}, {'key'}, {'wheel', 'over'}))
                seen.append(case['url'])
        self.assertEqual(len(seen), len(set(seen)))

    def test_instruction_is_the_first_paragraph_as_text(self):
        page = b'<title>x</title><p>Test passes if\n  there is <strong>no &lt;red&gt;</strong>.</p><p>other</p>'
        self.assertEqual(instruction(page), 'Test passes if there is no <red>.')


class Inventory(unittest.TestCase):
    def setUp(self):
        self.items = {kind: {kind: {'fixture.html': ['blob', *(
            [f'{kind}/fixture.html?i={i}#ref', {}] for i in range(count))]}}
                      for kind, count in TOTALS.items()}

    def test_full_denominators_and_blocked(self):
        rows = entries(self.items)
        url = '/manual/fixture.html?i=0#ref'
        card = dict(url=url, kind='manual', host='native', surf={}, wpt='a'*40, manifestSha256='b'*64)
        with TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder/'attempt.json').write_text(json.dumps(dict(card=card, execution='blocked', reason='missing image')))
            result = summarize(rows, {'native-local': audit(card, folder)})
        self.assertEqual(result['denominators'], {'manual': 3047, 'visual': 2714})
        self.assertEqual(len(result['rows']), 5761)
        self.assertEqual([r['url'] for r in result['rows']], sorted(rows))
        self.assertEqual(result['totals']['node']['no-result'], 5761)
        self.assertEqual(result['totals']['native']['no-result'], 5760)
        self.assertEqual(result['kinds']['manual']['native']['blocked'], 1)
        self.assertEqual(result['kinds']['visual']['native']['no-result'], 2714)
        self.assertTrue(all(h['verdict'] is None for r in result['rows'] for h in r['hosts'].values()))

    def test_reject_duplicates_and_missing_urls(self):
        leaf = self.items['visual']['visual']['fixture.html']
        leaf[-1] = leaf[1]
        with self.assertRaisesRegex(ValueError, 'ambiguous'):
            entries(self.items)
        leaf.pop()
        with self.assertRaisesRegex(ValueError, 'inventory size'):
            entries(self.items)


if __name__ == '__main__':
    unittest.main()
