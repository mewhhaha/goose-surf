"""Synthetic receipts only. PNGs are unrelated test bytes, never a real result."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from manual_wpt import ROOT, audit, digest


class Receipt(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / 'node-local'
        self.card = dict(kind='manual', host='node', url='/synthetic', frames=['before', 'after'],
                         expectedResponses={'/cat': 'expected'}, checks=['catVisibleBefore', 'catScrolledOut'])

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
            if self.card['kind'] == 'manual':
                frames[name].update(target='#test-container', scrollTop=i * 120)
        self.attempt = dict(card=self.card.copy(), execution='executed', engineSha256='a'*64,
                            hostSha256='b'*64, responses=self.card['expectedResponses'].copy(), captures=frames)
        sha = self.write('attempt', self.attempt)
        self.review = dict(kind='human', reviewer='synthetic', attemptSha256=sha, verdict='PASS',
                           observations={k: dict(met=True, note='synthetic '+k) for k in self.card['checks']})

    def read(self):
        return audit(self.card, self.folder)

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
        self.write('attempt', dict(self.attempt, engineSha256='c'*64))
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
                           ('responses', {}), ('responses', {'/cat': 'changed'}), ('hostSha256', '')]:
            self.write('attempt', dict(self.attempt, **{key: value}))
            with self.assertRaises(ValueError):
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


if __name__ == '__main__':
    unittest.main()
