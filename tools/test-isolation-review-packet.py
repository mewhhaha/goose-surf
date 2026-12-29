"""Offline controls for the review packet. No browser build required."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('packet', Path(__file__).with_name('isolation-review-packet.py'))
packet = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packet)


class ReviewPacket(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.out = self.root / 'out'
        self.out.mkdir()
        self.addCleanup(os.chdir, Path.cwd())
        self.enterContext(patch.dict(os.environ, {}, clear=True))
        self.enterContext(patch.object(packet, 'ROOT', self.root))
        self.enterContext(patch.object(packet, 'OUT', self.out))

    def test_dirty_source(self):
        with patch.object(packet, 'output', return_value=' M build.sh'):
            with self.assertRaisesRegex(SystemExit, 'clean checkout'):
                packet.revision()

    def test_archive_mismatch(self):
        archive = self.out / 'test.tar.gz'
        archive.write_bytes(b'changed')
        (self.out / 'test.tar.gz.sha256').write_text('0' * 64 + '  test.tar.gz\n')
        with self.assertRaisesRegex(ValueError, 'Archive checksum'):
            packet.verify_archive(archive, self.root)

    def test_repacked_different_binary(self):
        archive = self.out / 'test.tar.gz'
        (self.out / 'ks-engine').write_bytes(b'original')
        with tarfile.open(archive, 'w:gz') as tar:
            tar.add(self.out / 'ks-engine', 'test/out/ks-engine')
            tar.add(self.out / 'ks-engine', 'test/SHA256SUMS')
        (self.out / 'test.tar.gz.sha256').write_text(packet.sha(archive) + '  test.tar.gz\n')
        (self.out / 'ks-engine').write_bytes(b'new build')
        with patch.object(subprocess, 'run'), self.assertRaisesRegex(ValueError, 'differs from build'):
            packet.verify_archive(archive, self.root)

    def test_incomplete_suite(self):
        with patch.object(packet, 'output', return_value=''):
            with self.assertRaisesRegex(ValueError, 'Incomplete native-origins'):
                packet.boundary_checks(self.root)

    def test_only_complete_runs_emit_pending_decision(self):
        report = self.out / 'isolation-review.json'
        report.write_text('stale')
        self.enterContext(patch.object(packet, 'revision', return_value='1' * 40))
        self.enterContext(patch.object(packet, 'versions', return_value={}))
        self.enterContext(patch.object(subprocess, 'run'))

        def archive(path, directory):
            path.touch()
            Path(str(path) + '.sha256').touch()
            return directory, {}

        self.enterContext(patch.object(packet, 'verify_archive', archive))
        with patch.object(packet, 'boundary_checks', side_effect=subprocess.CalledProcessError(1, 'test')):
            with self.assertRaises(subprocess.CalledProcessError):
                packet.main()
        self.assertFalse(report.exists())
        with patch.object(packet, 'boundary_checks', return_value={'origins': 'PASS'}):
            packet.main()
        record = json.loads(report.read_text())
        self.assertEqual(record['independent_review_owner'], 'PENDING')
        self.assertEqual(record['review_decision'], 'PENDING_INDEPENDENT_REVIEW')
        self.assertEqual(record['proposed_scope'], 'unchanged')


if __name__ == '__main__':
    unittest.main()
