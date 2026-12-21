from pathlib import Path
import hashlib
def checked(path,digest):
    raw=Path(path).read_bytes()
    assert hashlib.sha256(raw).hexdigest()==digest,path
    return raw.decode()
# Run only two unchanged correctness sections, excluding unrelated workloads.
gc=checked('test-engine-gc.py','fccbf9a70ff238a8e11af278a2500e01a316039fa0204f3351ccb385ae21ae62')
Path('scope-check.py').write_text(gc[:gc.index('setup = """')]+gc[gc.index('def exchange('):gc.index('# A script can touch')]+gc[gc.index('# Keep the middle unit alive'):gc.index('# Force large jumps')])
