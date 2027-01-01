"""Inventory manual and visual WPT and audit review cards without judging pixels."""
import argparse
from hashlib import sha1, sha256
from html import unescape
import json
from pathlib import Path
import re
import struct
import subprocess
from zlib import crc32

ROOT = Path(__file__).resolve().parents[1]
COLOR = '/css/CSS2/colors/color-applies-to-010.xht'
LOCAL = '/css/css-backgrounds/background-attachment-local.html'
CAT = '/css/css-backgrounds/support/cat.png'
FILES = {
    COLOR: ('visual', 'application/xhtml+xml', '3f2606594d67d8892412c35bb09f6951d136ce420897da437bb10dbf40298427'),
    LOCAL: ('manual', 'text/html', '3bb4bfef6833af2310890e781b05bf35107d34230101ae95231f1dd2ceb7d103'),
    CAT: ('support', 'image/png', '18ca1a3f23c106c4b31f0faec34a24cb17d4f2cb31abd1a51df814ba3f58ed7d'),
}
TOTALS = {'visual': 2714, 'manual': 3047}
HOSTS = ('node', 'native')
CASES = {
    'color': (COLOR, ('greenText', 'greenBulletOnLeft'), ('view',)),
    'local': (LOCAL, ('catVisibleBefore', 'catScrolledOut'), ('before', 'after')),
}
# Cards to review together. A check is the sentence that the reviewer confirms or
# not. Each frame has the input that comes before its picture, and `target` is
# the element whose state shows that the input arrived.
BATCHES = json.loads((ROOT / 'tools/manual-wpt-batches.json').read_bytes())
MIMES = {'.xht': 'application/xhtml+xml', '.html': 'text/html', '.htm': 'text/html', '.css': 'text/css', '.png': 'image/png', '.ttf': 'font/ttf'}


def require(ok, why):
    if not ok:
        raise ValueError(why)


def digest(data):
    return sha256(data).hexdigest()


def surf_source(root):
    def git(*args):
        return subprocess.check_output(['git', '-C', root, *args], text=True).strip()

    require(Path(git('rev-parse', '--show-toplevel')).resolve() == root.resolve(), 'expected Surf root')
    commit, tree = git('rev-parse', 'HEAD^{commit}', 'HEAD^{tree}').splitlines()
    git('ls-files', '--error-unmatch', 'src/ks_engine.goose', 'host/ks-serve.mjs')
    require(not git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none')
            and git('rev-parse', 'HEAD') == commit, 'Surf checkout changed or dirty')
    return dict(gitCommit=commit, gitTree=tree)


def producer(root, host):
    # Same build identifiers as test/manifest.mjs, plus the source tree.
    entry = {'node': 'host/ks-serve.mjs', 'native': 'out/ks-serve'}[host]
    record = dict(surf_source(root), hostMode=host, hostSha256=digest((root / entry).read_bytes()),
                  ksEngineSha256=digest((root / 'out/ks-engine').read_bytes()))
    library = root / 'out/engine.so'
    if library.exists():
        record['ksEngineLibrarySha256'] = digest(library.read_bytes())
    return record


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, 'duplicate JSON key: ' + key)
        result[key] = value
    return result


def entries(items):
    def leaves(tree, prefix=''):
        for name, child in tree.items():
            path = prefix + '/' + name
            if isinstance(child, dict):
                yield from leaves(child, path)
            else:
                for variant in child[1:]:
                    yield path, variant[0]

    rows = {}
    for kind, total in TOTALS.items():
        start = len(rows)
        for source, variant in leaves(items[kind]):
            url = source
            if variant:
                url = '/' + variant
            require(url not in rows, 'ambiguous manual or visual URL: ' + url)
            rows[url] = dict(source=source, kind=kind)
        require(len(rows) - start == total, 'unexpected inventory size: ' + kind)
    return rows


def instruction(data):
    # A card quotes the first paragraph of its test, without markup.
    return ' '.join(unescape(re.sub(r'<[^>]+>', '', re.search(r'<p>(.*?)</p>', data.decode(), re.S)[1])).split())


def inventory(wpt, manifest, rows=None, batch=None):
    baseline = json.loads((ROOT / 'tools/wpt-shards-baseline.json').read_bytes())
    pin = json.loads((ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']
    head = subprocess.check_output(['git', '-C', wpt, 'rev-parse', 'HEAD'], text=True).strip()
    raw = manifest.read_bytes()
    require(pin == head == baseline['wpt'] and digest(raw) == baseline['manifestSha256'], 'WPT identity')
    data = json.loads(raw, object_pairs_hook=unique)
    require(data['version'] == 9 and data['url_base'] == '/', 'expected root-relative WPT v9')
    items = data['items']
    if rows is not None:
        rows.update(entries(items))
    planned = FILES
    if batch:
        planned = {}
        for case in BATCHES[batch].values():
            planned[case['url']] = ('manual' if 'frames' in case else 'visual', MIMES[Path(case['url']).suffix], None)
            planned.update({url: ('support', MIMES[Path(url).suffix], None) for url in case.get('resources', ())})
    files, criteria = {}, {}
    for url, (kind, mime, expected) in planned.items():
        leaf = items[kind]
        for part in url[1:].split('/'):
            leaf = leaf[part]
        data = (wpt / url[1:]).read_bytes()
        # The pinned manifest names the Git blob of every file.
        blob = sha1(b'blob %d\0' % len(data) + data).hexdigest()
        require(blob == leaf[0] and digest(data) == (expected or digest(data)), 'changed fixture ' + url)
        files[url] = dict(sha256=digest(data), blob=leaf[0], mime=mime, status=200)
        if kind != 'support':
            require(leaf[1:] == [[None, {}]], 'unexpected WPT variant')
            criteria[url] = instruction(data)
    return pin, baseline['manifestSha256'], files, criteria


def cards(wpt, manifest, surf=ROOT, rows=None, batch=None, source=None):
    source = source or surf_source(surf)
    pin, manifest_sha, files, criteria = inventory(wpt, manifest, rows, batch)
    result = {}
    if batch:
        for host in HOSTS:
            for name, case in BATCHES[batch].items():
                url, frames = case['url'], case.get('frames', {'view': []})
                result[host + '-' + name] = dict(
                    host=host, surf=source, wpt=pin, manifestSha256=manifest_sha, url=url,
                    kind='manual' if 'frames' in case else 'visual', criterion=criteria[url],
                    checks=case['checks'], frames=list(frames),
                    **dict(target=case['target'], steps=frames) if 'frames' in case else {},
                    expectedResponses={u: files[u] for u in (url, *case.get('resources', ()))})
        return result
    for host in HOSTS:
        for name, (url, checks, frames) in CASES.items():
            urls = [url, CAT] if url == LOCAL else [url]
            result[host + '-' + name] = dict(
                host=host, surf=source, wpt=pin,
                manifestSha256=manifest_sha, url=url, kind=FILES[url][0],
                criterion=criteria[url], checks=list(checks), frames=list(frames),
                expectedResponses={u: files[u] for u in urls})
    return result


def fields(obj, expected):
    require(type(obj) is dict and set(obj) == set(expected), 'missing or unexpected fields')


def text(value):
    return isinstance(value, str) and bool(value.strip())


def png_size(image):
    require(image.startswith(b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR'), 'missing PNG header')
    offset = 8
    has_data = False
    while offset + 12 <= len(image):
        length, kind = struct.unpack_from('>I4s', image, offset)
        end = offset + 8 + length
        require(end + 4 <= len(image) and
                crc32(image[offset+4:end]) == struct.unpack_from('>I', image, end)[0], 'damaged PNG')
        offset = end + 4
        if kind == b'IDAT' and length:
            has_data = True
        if kind == b'IEND':
            require(length == 0 and offset == len(image) and has_data, 'incomplete PNG')
            return list(struct.unpack_from('>II', image, 16))
    raise ValueError('incomplete PNG')


def audit(card, folder, surf=ROOT, *, expected_build=None):
    result = dict(card=card, execution='no-result', state='no-result', verdict=None)
    if not folder.exists():
        return result
    raw = (folder / 'attempt.json').read_bytes()
    attempt = json.loads(raw, object_pairs_hook=unique)
    require(attempt['card'] == card, 'changed source, fixture, criteria or host')
    review = folder / 'review.json'
    if attempt['execution'] == 'blocked':
        fields(attempt, ['card', 'execution', 'reason'])
        require(text(attempt['reason']) and not review.exists(), 'invalid blocked record')
        return dict(result, execution='blocked', state='blocked', reason=attempt['reason'])

    # Original cards omit both fields. A recorder may only declare a
    # pending review, never a judgement, even if a review later exists.
    if 'status' in attempt or 'verdict' in attempt:
        require(attempt.pop('status', None) == 'manual-required' and
                attempt.pop('verdict', False) is None, 'attempt cannot supply a verdict')
    fields(attempt, ['card', 'execution', 'producer', 'responses', 'captures'])
    require(attempt['execution'] == 'executed', 'unknown execution')
    build = expected_build
    if build is None:
        build = producer(surf, card['host'])
    require(card['surf'] == {k: build[k] for k in ('gitCommit', 'gitTree')}, 'changed Surf source')
    require(attempt['producer'] == build, 'producer differs from selected host or source')
    require(attempt['responses'] == card['expectedResponses'], 'missing or changed resource')
    frames = attempt['captures']
    fields(frames, card['frames'])
    steps = card.get('steps')
    manual = card['kind'] == 'manual' and not steps
    before = None
    for name in card['frames']:
        f = frames[name]
        fields(f, ['sha256', 'viewport', 'windowScroll'] + (['target', 'scrollTop'] if manual else ['state'] if steps else []))
        image = (folder / (name + '.png')).read_bytes()
        require(digest(image) == f['sha256'], 'changed PNG')
        sizes = png_size(image)
        require(min(sizes) > 0 and sizes == f['viewport'] and (f['windowScroll'] == [0, 0] or bool(before)) and
                all(type(n) is int for n in f['viewport'] + f['windowScroll']), 'viewport')
        if steps:
            # Input without any effect on its target shows nothing about the test.
            fields(f['state'], ['hover', 'active', 'focus', 'scroll'])
            require(all(type(f['state'][k]) is bool for k in ('hover', 'active', 'focus')), 'state')
            require(f['viewport'] == (before or f)['viewport'] and (f['state'], f['windowScroll']) !=
                    (before and (before['state'], before['windowScroll'])), 'no effect of the input is recorded')
            before = f
        if manual:
            require(f['target'] == '#test-container' and type(f['scrollTop']) is int, 'scroll target')
    if manual:
        a, b = frames['before'], frames['after']
        require(a['viewport'] == b['viewport'] and a['scrollTop'] == 0 and b['scrollTop'] >= 99,
                'need a stable viewport and a container scroll of at least the cat image height')
    result.update(execution='executed', state='manual-required', attemptSha256=digest(raw), producer=build)
    if not review.exists():
        return result
    evidence = review.read_bytes()
    r = json.loads(evidence, object_pairs_hook=unique)
    fields(r, ['attemptSha256', 'reviewer', 'observations', 'verdict', 'kind'])
    require(r['kind'] == 'human' and r['attemptSha256'] == digest(raw) and text(r['reviewer']),
            'missing or stale human review')
    fields(r['observations'], card['checks'])
    for obs in r['observations'].values():
        fields(obs, ['met', 'note'])
        require(type(obs['met']) is bool and text(obs['note']), 'missing human observation')
    if manual:
        require(r['verdict'] != 'PASS' or a['sha256'] != b['sha256'], 'same frame cannot show removal')
        require(r['observations']['catVisibleBefore']['met'], 'block if image never visible')
    require(r['verdict'] in ('PASS', 'FAIL') and
            (r['verdict'] == 'PASS') == all(o['met'] for o in r['observations'].values()),
            'explicit verdict inconsistent with review')
    return dict(result, state='reviewed', reviewer=r['reviewer'], reviewSha256=digest(evidence),
                verdict=r['verdict'])


def summarize(rows, reports):
    # Only the reviewed card definitions can describe execution evidence.
    # An unplanned case still has one explicit no-result per host.
    pilots = {}
    first = next(iter(reports.values()))['card']
    for report in reports.values():
        card = report['card']
        key = card['url'], card['host']
        require(key not in pilots and rows[card['url']]['kind'] == card['kind'], 'ambiguous receipt')
        pilots[key] = {k: v for k, v in report.items() if k != 'card'}

    def counts():
        return {host: {'no-result': 0, 'blocked': 0, 'manual-required': 0, 'reviewed': 0,
                       'humanVerdicts': {'PASS': 0, 'FAIL': 0}} for host in HOSTS}

    totals = counts()
    kinds = {kind: counts() for kind in TOTALS}
    inventory = []
    for url, info in sorted(rows.items()):
        hosts = {}
        for host in HOSTS:
            record = pilots.get((url, host))
            if record is None:
                record = dict(execution='no-result', state='no-result', verdict=None)
            hosts[host] = record
            for group in (totals[host], kinds[info['kind']][host]):
                group[record['state']] += 1
                if record['state'] == 'reviewed':
                    group['humanVerdicts'][record['verdict']] += 1
        inventory.append(dict(info, url=url, hosts=hosts))
    return dict(wpt=first['wpt'], manifestSha256=first['manifestSha256'], surf=first['surf'],
                total=len(rows), denominators=TOTALS, totals=totals, kinds=kinds, rows=inventory)


def recorded(receipts):
    """The build and source that every attempt of a directory names."""
    attempts = [json.loads(path.read_bytes(), object_pairs_hook=unique) for path in sorted(receipts.glob('*/attempt.json'))]
    sources = [attempt['card']['surf'] for attempt in attempts]
    require(sources and all(source == sources[0] for source in sources), 'attempts of more than one source')
    builds = {}
    for attempt in attempts:
        if 'producer' in attempt:
            build = builds.setdefault(attempt['card']['host'], attempt['producer'])
            require(build == attempt['producer'], 'attempts of more than one build')
    return sources[0], builds


def report(wpt, manifest, receipts, surf=ROOT, summary=False, batch=None, archived=False):
    rows = None
    if summary:
        rows = {}
    source, builds = recorded(receipts) if archived else (None, {})
    expected = cards(wpt, manifest, surf, rows, batch, source)
    if receipts.exists():
        require(all(f.name in expected for f in receipts.iterdir()), 'unknown receipt')
    reports = {key: audit(card, receipts / key, surf, expected_build=builds.get(card['host'])) for key, card in expected.items()}
    if summary:
        return summarize(rows, reports)
    return reports


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('wpt', 'manifest', 'receipts'):
        parser.add_argument(name, type=Path)
    parser.add_argument('--surf', type=Path, default=ROOT, help='clean Surf source and build checkout')
    parser.add_argument('--summary', action='store_true', help='include all manual and visual URLs')
    parser.add_argument('--batch', choices=BATCHES, help='the cards of this batch in place of the two pilots')
    parser.add_argument('--archived', action='store_true', help='take the source and build that the attempts name, with no checkout of them')
    args = parser.parse_args()
    try:
        data = report(args.wpt, args.manifest, args.receipts, args.surf, args.summary, args.batch, args.archived)
    except (OSError, KeyError, ValueError, TypeError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    print(json.dumps(data, indent=2))
