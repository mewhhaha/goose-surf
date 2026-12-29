"""Synthetic source inputs only. No WPT or accessibility dependencies."""
import json
import unittest
from unittest.mock import patch

from aam_wpt import digest, manifest, requirements, summarize

BLOB = 'a' * 40
PATH = '/core-aam/aamtests/role/example.py'
LEAF = json.dumps([BLOB, [None, {}]])


def read(children, head='pinned', pin='pinned', expected=None):
    raw = ('{"version":9,"url_base":"/","items":{"aamtest":{"core-aam":{"aamtests":'
           '{"role":{' + children + '}}}}}}').encode()
    baseline = {'wpt': 'pinned', 'manifestSha256': expected or digest(raw)}
    return manifest(raw, head, pin, baseline)


class Inventory(unittest.TestCase):
    def test_one_url_with_overlapping_fixtures(self):
        self.assertEqual(read('"example.py":' + LEAF), {PATH: BLOB})
        source = b"""
# def test_axapi(axapi, session, inline): pass
def test_one(atspi, session, inline):
    session.url = inline('<p>')
    atspi.find_node('target', session.url)
def test_two(atspi, session, inline): pass
class TestExample:
    def test_three(self, uia, session, inline): pass
"""
        self.assertEqual(requirements(source, PATH), dict(fixtures=['atspi', 'uia'], executeScript=False))

    def test_event_callback(self):
        source = b"""
def test_event(atspi, session, inline):
    session.url = inline('<p>')
    atspi.find_node('target', session.url)
    def toggle():
        session.execute_script('target.disabled = true')
"""
        self.assertTrue(requirements(source, PATH)['executeScript'])
        with self.assertRaisesRegex(ValueError, 'unexpected session use'):
            requirements(source.replace(b'execute_script', b'other'), PATH)

    def test_duplicate_key(self):
        item = '"example.py":' + LEAF
        with self.assertRaisesRegex(ValueError, 'duplicate'):
            read(item + ',' + item)

    def test_malformed_or_multiple_entries(self):
        for leaf in [[], ['bad', [None, {}]], [BLOB, [None, {}], [None, {}]]]:
            with self.subTest(leaf=leaf), self.assertRaisesRegex(ValueError, 'leaf'):
                read('"example.py":' + json.dumps(leaf))

    def test_changed_pin_or_manifest(self):
        for change in [dict(head='other'), dict(pin='other'), dict(expected='0' * 64)]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, 'mismatch'):
                read('"example.py":' + LEAF, **change)

    def test_changed_source_at_same_url(self):
        original = digest(b'original')
        expected = digest(f'{original}  {PATH}\n'.encode())
        with patch('aam_wpt.SOURCES', expected), self.assertRaisesRegex(ValueError, 'changed fixture'):
            summarize({PATH: {'sha256': digest(b'changed')}})

    def test_unrecognized_fixture(self):
        with self.assertRaisesRegex(ValueError, 'unexpected fixtures'):
            requirements(b'def test_other(session, inline): pass', PATH)


if __name__ == '__main__':
    unittest.main()
