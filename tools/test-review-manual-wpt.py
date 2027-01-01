"""Synthetic cards, answers and names only. PNGs are unrelated test bytes, never a real result."""
from http.client import HTTPConnection
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

from manual_wpt import ROOT, audit, digest

spec = importlib.util.spec_from_file_location('review_manual_wpt', ROOT / 'tools/review-manual-wpt.py')
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)
CHECKS = ['The link is <green>.', 'There is no red.']


class Review(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name) / 'receipts'
        self.root.mkdir()
        for host in ('node', 'native'):
            self.capture(host, 'hovered-link')
        self.answers = dict(reviewer='synthetic', verdict='PASS', observations={c: dict(met=True, note='') for c in CHECKS})

    def capture(self, host, name, pictures=('goose.png', 'goose-ref.png'), blocked=False):
        source = dict(gitCommit='a'*40, gitTree='b'*40)
        card = dict(kind='manual', host=host, surf=source, wpt='c'*40, url='/synthetic.html', criterion='It is <green>.', checks=CHECKS,
                    frames=['before', 'after'], target='a', steps={'before': [], 'after': [{'hover': 'a'}]}, expectedResponses={})
        folder = self.root / f'{host}-{name}'
        folder.mkdir()
        attempt = dict(card=card, execution='blocked', reason='no image')
        if not blocked:
            captures = {}
            for i, frame in enumerate(card['frames']):
                data = (ROOT / 'docs/rendering-examples/line-break-anywhere-001' / pictures[i]).read_bytes()
                (folder / (frame + '.png')).write_bytes(data)
                captures[frame] = dict(sha256=digest(data), viewport=[800, 600], windowScroll=[0, 0],
                                       state=dict(hover=i > 0, active=False, focus=False, scroll=[0, 0]))
            attempt = dict(card=card, execution='executed', status='manual-required', verdict=None, captures=captures, responses={},
                           producer=dict(source, hostMode=host, hostSha256=digest(host.encode()), ksEngineSha256='d'*64))
        (folder / 'attempt.json').write_text(json.dumps(attempt))
        return folder

    def reviews(self):
        return sorted(path.parent.name for path in self.root.glob('*/review.json'))

    def test_one_decision_covers_hosts_with_the_same_pictures(self):
        before = {path: path.read_bytes() for path in self.root.glob('*/*')}
        group, = tool.groups(self.root)
        self.assertEqual([r['verdict'] for r in group['reports']], [None, None])
        tool.record(group, self.answers)
        self.assertEqual(self.reviews(), ['native-hovered-link', 'node-hovered-link'])
        for folder in group['folders']:
            attempt = json.loads((folder / 'attempt.json').read_bytes())
            found = audit(attempt['card'], folder, expected_build=attempt['producer'])
            self.assertEqual((found['state'], found['verdict'], found['reviewer']), ('reviewed', 'PASS', 'synthetic'))
        self.assertEqual({path: path.read_bytes() for path in before}, before)

        # It is decided now, so it can't be decided again.
        for group in tool.groups(self.root), [group]:
            with self.assertRaises((ValueError, FileExistsError)):
                tool.record(group[0], dict(self.answers, verdict='FAIL', observations={c: dict(met=False, note='red') for c in CHECKS}))
        self.assertEqual(json.loads((self.root / 'node-hovered-link/review.json').read_bytes())['verdict'], 'PASS')

    def test_hosts_with_other_pictures_are_separate_cards(self):
        self.capture('node', 'focused-link')
        self.capture('native', 'focused-link', ('goose-ref.png', 'goose.png'))
        self.capture('node', 'pressed-link', blocked=True)
        cards = tool.groups(self.root)
        self.assertEqual([[f.name for f in g['folders']] for g in cards],
                         [['native-hovered-link', 'node-hovered-link'], ['native-focused-link'], ['node-focused-link'], ['node-pressed-link']])
        tool.record(cards[1], self.answers)
        self.assertEqual(self.reviews(), ['native-focused-link'])
        with self.assertRaisesRegex(ValueError, 'nothing is pending'):
            tool.record(cards[3], self.answers)

    def test_nothing_is_recorded_without_a_full_answer(self):
        group, = tool.groups(self.root)
        yes, no = dict(met=True, note=''), dict(met=False, note='it is blue')
        for change in (dict(reviewer=''), dict(reviewer=' '), dict(reviewer=None), dict(verdict=None), dict(verdict='pass'), dict(observations=None),
                       dict(observations={}), dict(observations={CHECKS[0]: yes}), dict(observations={CHECKS[0]: yes, CHECKS[1]: dict(note='')}),
                       dict(observations={CHECKS[0]: yes, CHECKS[1]: dict(met='yes', note='')}),
                       dict(observations={CHECKS[0]: yes, CHECKS[1]: dict(met=False, note=' ')}, verdict='FAIL'),
                       dict(observations={CHECKS[0]: yes, CHECKS[1]: no}), dict(verdict='FAIL')):
            with self.subTest(change=change), self.assertRaises(ValueError):
                tool.record(group, dict(self.answers, **change))
            self.assertEqual(self.reviews(), [])
        tool.record(group, dict(self.answers, verdict='FAIL', observations={CHECKS[0]: yes, CHECKS[1]: no}))
        review = json.loads((self.root / 'node-hovered-link/review.json').read_bytes())
        self.assertEqual((review['kind'], review['verdict'], review['observations'][CHECKS[1]]), ('human', 'FAIL', no))

    def test_a_changed_picture_stops_every_host(self):
        group, = tool.groups(self.root)
        (self.root / 'node-hovered-link/after.png').write_bytes((self.root / 'node-hovered-link/before.png').read_bytes())
        with self.assertRaisesRegex(ValueError, 'changed PNG'):
            tool.record(group, self.answers)
        self.assertEqual(self.reviews(), [])

    def test_sheet_shows_the_cards_and_no_answers(self):
        self.capture('node', 'pressed-link', blocked=True)
        target = self.root.parent / 'sheet.md'
        tool.sheet(self.root, target)
        empty = target.read_text()
        for part in ('> It is &lt;green>.', '- There is no red.', '| Before: nothing done yet | After: pointer over a |',
                     '](receipts/native-hovered-link/after.png)', 'native and Node', 'Blocked: no image'):
            self.assertIn(part, empty)
        tool.record(tool.groups(self.root)[0], self.answers)
        tool.sheet(self.root, target)
        self.assertEqual(target.read_text(), empty)

    def test_only_this_machine_with_the_address_can_answer(self):
        server, address = tool.serve(self.root)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        Thread(target=server.serve_forever, daemon=True).start()
        self.assertEqual(server.server_address[0], '127.0.0.1')
        token = address.split('/')[3]

        def ask(method, path, body=None, host=None, mime='application/json'):
            connection = HTTPConnection('127.0.0.1', server.server_port, timeout=10)
            try:
                connection.request(method, path, body, {'Host': host or f'127.0.0.1:{server.server_port}', 'Content-Type': mime})
                response = connection.getresponse()
                return response.status, response.read()
            finally:
                connection.close()

        status, page = ask('GET', f'/{token}/')
        self.assertEqual(status, 200)
        self.assertIn(b'The link is &lt;green&gt;.', page)
        self.assertNotIn(b'<green>', page)
        self.assertNotIn(b' checked', page)
        self.assertEqual(ask('GET', f'/{token}/0/after.png'), (200, (self.root / 'node-hovered-link/after.png').read_bytes()))
        answers = json.dumps(dict(self.answers, card='0'))
        for refused in (('GET', '/'), ('GET', '/wrong/'), ('GET', f'/{token}/0/attempt.png'), ('GET', f'/{token}/0/../../secret'),
                        ('GET', f'/{token}/9/after.png'), ('GET', f'/{token}/', None, f'example.test:{server.server_port}'),
                        ('POST', '/wrong/record', answers), ('POST', f'/{token}/record', answers, 'example.test'),
                        ('POST', f'/{token}/record', answers, None, 'text/plain')):
            with self.subTest(refused=refused):
                self.assertEqual(ask(*refused)[0], 404)
        self.assertEqual(ask('POST', f'/{token}/record', '{}')[0], 400)
        self.assertEqual(ask('POST', f'/{token}/record', json.dumps(dict(self.answers, card='0', reviewer='')))[0], 400)
        self.assertEqual(self.reviews(), [])
        self.assertEqual(ask('POST', f'/{token}/record', answers), (200, b'Recorded PASS for native-hovered-link, node-hovered-link.'))
        self.assertEqual(len(self.reviews()), 2)
        self.assertEqual(ask('POST', f'/{token}/record', answers)[0], 400)


if __name__ == '__main__':
    unittest.main()
