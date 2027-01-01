#!/usr/bin/env python3
"""Run build.sh with stand-ins for the compilers: a build without its startup snapshots has to fail."""
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
TOOLCHAIN = '''goose=goose wtime_version=0
install_goosew() { mkdir -p "$1/goose/bin"; cp compiler "$1/goose/bin/goosew"; }
install_wtime() { mkdir -p "$1/wtime-0"; cp compiler "$1/wtime-0/wtime-aot"; }
'''
# Both compilers write what the built program would be: one that answers to the --record options.
COMPILER = '''#!/usr/bin/env bash
while [[ $1 != -o ]]; do shift; done
cp program "$2"
'''
PROGRAM = '''#!/usr/bin/env bash
case $1 in
  --record-startup) echo slots ;;
  --record-prelude) cat web.raw; exit "$(cat web.exit)" ;;
  --record-host) cat host.raw; exit "$(cat host.exit)" ;;
esac
'''
MINIFY = '''import shutil, sys
if sys.argv[1:]: shutil.copyfile(*sys.argv[1:])
else: shutil.copyfileobj(sys.stdin, sys.stdout)
'''
# A machine where neither liblz4 nor zstd is installed.
NO_COMPRESSORS = '''import ctypes, shutil
load, which = ctypes.CDLL, shutil.which
def CDLL(name, *args, **options):
    if name in ('liblz4.so.1', 'libzstd.so.1'): raise OSError(name)
    return load(name, *args, **options)
ctypes.CDLL = CDLL
shutil.which = lambda name, *args, **options: None if name == 'zstd' else which(name, *args, **options)
'''


def recording(magic):
    return bytes(32) + struct.pack('<4s4I', magic, 1, 1, 1, 1) + b'abcd'


class BuildTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.dir = Path(temp.name)
        shutil.copyfile(ROOT / 'build.sh', self.dir / 'build.sh')
        for name in ('src', 'host'):
            (self.dir / name).symlink_to(ROOT / name)
        (self.dir / 'fonts').mkdir()
        for font in (ROOT / 'fonts').glob('*.ttf'):
            (self.dir / 'fonts' / (font.name + '.zst')).touch()  # packed already
        (self.dir / 'tools').mkdir()
        shutil.copyfile(ROOT / 'tools/pack-assets.py', self.dir / 'tools/pack-assets.py')
        for name, text in (('toolchain.sh', TOOLCHAIN), ('minify-js.py', MINIFY), ('bundle-host.py', 'print("0;")'), ('scene-wasm.py', '')):
            (self.dir / 'tools' / name).write_text(text)
        for name, text in (('compiler', COMPILER), ('program', PROGRAM)):
            (self.dir / name).write_text(text)
            (self.dir / name).chmod(0o755)
        self.record(web=recording(b'KSP7'), host=recording(b'KSH5'))

    def record(self, code=0, **raw):
        for name, data in raw.items():
            (self.dir / f'{name}.raw').write_bytes(data)
            (self.dir / f'{name}.exit').write_text(str(code))

    def build(self, **env):
        done = subprocess.run(['bash', 'build.sh', '--browser'], cwd=self.dir, env=os.environ | env,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        made = {name for name in ('web', 'host') if (self.dir / f'out/assets/{name}.snapshot').exists()}
        self.assertFalse((self.dir / 'out/ks-prelude.raw').exists())
        return done, made

    def fails(self, name, **env):
        done, made = self.build(**env)
        self.assertNotEqual(done.returncode, 0, done.stdout)
        self.assertIn(f'Cannot record the startup snapshot of out/assets/{name}.js', done.stdout)
        self.assertNotIn(name, made)

    def test_records_both(self):
        done, made = self.build()
        self.assertEqual((done.returncode, made), (0, {'web', 'host'}), done.stdout)
        # An older snapshot isn't taken for the new one.
        self.record(web=b'')
        self.fails('web')

    def test_engine_only(self):
        self.record(host=b'')
        done, made = self.build(KS_NATIVE_HOST='0')
        self.assertEqual((done.returncode, made), (0, {'web'}), done.stdout)

    def test_nothing_recorded(self):
        for name in ('web', 'host'):
            with self.subTest(name):
                self.record(web=recording(b'KSP7'), host=recording(b'KSH5'))
                self.record(**{name: b''})
                self.fails(name)

    def test_no_compressors(self):
        (self.dir / 'site').mkdir()
        (self.dir / 'site/sitecustomize.py').write_text(NO_COMPRESSORS)
        done, made = self.build(PYTHONPATH=str(self.dir / 'site'))
        self.assertEqual((done.returncode, made), (0, set()), done.stdout)
        self.assertEqual(done.stdout.count('Skipping the optional embedded program'), 2, done.stdout)
        self.assertNotIn('Cannot record', done.stdout)

    def test_recorder_fails(self):
        self.record(1, web=recording(b'KSP7'))
        self.fails('web')

    def test_recording_cut_short(self):
        self.record(host=recording(b'KSH5')[:-1])
        self.fails('host')


if __name__ == '__main__':
    unittest.main()
