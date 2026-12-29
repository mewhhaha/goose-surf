"""Read the pinned files once, using WPT's YAML boundaries and control filtering."""
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha1
import json
from pathlib import Path
import re
import sys

import yaml


def metadata(entry):
    path, blob = entry
    data = Path(path).read_bytes()
    if sha1(b'blob %d\0' % len(data) + data).hexdigest() != blob:
        raise ValueError('source blob mismatch: ' + path)
    source = data.decode()
    match = re.search(r'/\*---(.*)---\*/', source, re.S)
    if not match:
        raise ValueError('missing frontmatter: ' + path)
    attrs = yaml.safe_load(re.sub(r'[\x7f-\x9f]', ' ', match[1].strip()))
    # Record direct host API references separately from frontmatter features.
    apis = sorted(set(re.findall(r'\$262\.(\w+)', source[match.end():])))
    return [attrs.get(k, []) for k in ('flags', 'features', 'includes')] + [attrs.get('negative'), apis]


if __name__ == '__main__':
    entries = json.load(sys.stdin)
    with ProcessPoolExecutor(max_workers=6) as pool:
        json.dump(list(pool.map(metadata, entries, chunksize=256)), sys.stdout)
