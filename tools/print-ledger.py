"""Inventory pinned print tests, score local PDFs or audit a historical archive."""
import argparse
from collections import Counter
from hashlib import sha256
from io import BytesIO
from itertools import zip_longest
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
HOSTS = ('node', 'native', 'chromium')
FIXED = '/css/css-position/position-fixed-overflow-print.html'
# The reviewed sample at 187ddb19 was every page-range case plus eight controls.
CONTROLS = {
    FIXED,
    '/css/css-break/root-margin-001-print.html',
    '/css/css-page/root-element-display-none-print.html',
    '/css/printing/fragmented-inline-block-002-print.html',
    *('/infrastructure/reftest/reftest_' + name + '-print.html' for name in
      ('match', 'match_fail', 'mismatch-num-pages', 'mismatch_page_margins')),
}
# Workflow artifact SHA-256 -> (run, attempt, artifact). Never mix snapshots.
ARCHIVES = {
    '45a14f458dd86a9ababb993b3dd06145b4595924947528ba46de82621a5c9131': ('50855992946', '1', 17462566172),
    '3fd99eca6e70a4972ebdf999b1861c2d70aec20ad31d3a499a32febf3f2a85d9': ('50857734057', '1', 17462628430),
    '6969b248e2755d6cccdf601c68baa69b32d416095b5a0d0fe9d17b83dbeabba5': ('50858992006', '1', 17462248100),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def leaves(tree, prefix=''):
    for key, value in tree.items():
        path = prefix + '/' + key
        if isinstance(value, dict):
            yield from leaves(value, path)
        else:
            for variant, refs, meta in value[1:]:
                yield ('/' + variant if variant else path), refs, meta


def inventory(raw):
    baseline = json.loads((ROOT / 'tools/wpt-shards-baseline.json').read_bytes())
    pin = json.loads((ROOT / 'test/scorecard-manifest.json').read_bytes())['revisions']['wpt']
    require(pin == baseline['wpt'] and sha256(raw).hexdigest() == baseline['manifestSha256'],
            'WPT pin or manifest digest mismatch')

    def paths(name):
        lines = (ROOT / 'docs' / (name + '.tsv')).read_text().splitlines()
        return {line.split('\t')[0] for line in lines[1:]}

    historical = paths('fragmentation-print') | paths('print-page-checks')
    required = paths('rendering-checks') | {FIXED}
    data = json.loads(raw)
    require(data['version'] == 9 and data['url_base'] == '/', 'expected root-relative WPT manifest v9')
    rows = {}
    for url, refs, meta in leaves(data['items']['print-reftest']):
        require(url not in rows, 'duplicate print URL')
        rows[url] = dict(url=url, refs=refs, meta=meta, required=url in required,
                         historical=url in historical, sample='page_ranges' in meta or url in CONTROLS,
                         receipts={})
    require(len(rows) == 456 and len(required & rows.keys()) == 17 and
            len(historical) == 250 and historical <= rows.keys(), 'review changed print lists')
    return pin, rows


def verify_pages(archive, prefix, document):
    require(sha256(archive.read(prefix + '.pdf')).hexdigest() == document['pdf'], 'PDF mismatch')
    pages = document.get('pages')
    require(isinstance(pages, list) and pages, 'empty PDF receipt')
    paths = [prefix + '-' + str(i+1).zfill(len(str(len(pages)))) + '.ppm' for i in range(len(pages))]
    rasters = [n for n in archive.namelist() if n.startswith(prefix + '-') and n.endswith('.ppm')]
    require(sorted(rasters) == paths, 'missing or extra page raster')
    for number, (page, path) in enumerate(zip(pages, paths), 1):
        require(isinstance(page, dict) and all(type(page.get(k)) is int and page[k] > 0
                for k in ('number', 'width', 'height')), 'invalid page metadata')
        header, size, maximum, rgb = archive.read(path).split(b'\n', 3)
        require(header == b'P6' and maximum == b'255' and page['number'] == number and
                list(map(int, size.split())) == [page['width'], page['height']] and
                len(rgb) == 3 * page['width'] * page['height'] and
                sha256(rgb).hexdigest() == page.get('rgb'), 'page order, dimensions or pixels differ')
    return len(pages)


def verify_pairs(row, counts, pairs):
    # The pinned sample selects single pages and closed ranges. Audit
    # the indices on each side without inferring a verdict from the pixels.
    ranges = row['meta'].get('page_ranges', {})
    selected = []
    for url, count in zip((row['url'], row['refs'][0][0]), counts):
        spans = ranges.get(url, [[1, count]])
        require(all(1 <= span[0] <= span[-1] <= count for span in spans), 'missing selected page')
        selected.append([n for n in range(1, count+1) if any(s[0] <= n <= s[-1] for s in spans)])
    require(isinstance(pairs, list) and all(isinstance(p, dict) and
            {'testPage', 'refPage', 'difference'} <= p.keys() for p in pairs), 'missing pair metadata')
    require([(p['testPage'], p['refPage']) for p in pairs] == list(zip_longest(*selected)),
            'incomplete or reordered page pairs')


def attach(raw, pin, rows):
    digest = sha256(raw).hexdigest()
    require(digest in ARCHIVES, 'unknown or changed print archive')
    run, attempt, artifact = ARCHIVES[digest]
    snapshot = dict(run=run, attempt=attempt, artifact=artifact, sha256=digest, builds={})
    with ZipFile(BytesIO(raw)) as archive:
        names = archive.namelist()
        require(len(names) == len(set(names)), 'duplicate archive entry')
        for host in HOSTS:
            filename, = [n for n in names if n.startswith('print-wpt-' + host + '-') and n.endswith('/results.json')]
            result = json.loads(archive.read(filename))
            require((result['pin'], result['mode'], result['run'], result['attempt']) ==
                    (pin, host, run, attempt), 'receipt identity mismatch')
            for key in ('tree', 'commit', 'dpi', 'paper'):
                require(snapshot.setdefault(key, result[key]) == result[key], 'mixed print runs')
            snapshot['builds'][host] = result['build']
            for index, receipt in enumerate(result['results']):
                row = rows[receipt['url']]
                require(host not in row['receipts'] and row['refs'] == receipt['refs'] and
                        row['meta'] == receipt['meta'], 'duplicate or changed comparison')
                prefix = filename.rsplit('/', 1)[0] + '/' + str(index)
                counts = [verify_pages(archive, prefix + '-' + side, receipt[side]) for side in ('test', 'ref')]
                verify_pairs(row, counts, receipt.get('pairs'))
                row['receipts'][host] = dict(status=receipt['status'], pages=counts, pairs=receipt['pairs'])
    covered = {url for url, row in rows.items() if row['receipts']}
    require(len(covered) == 22 and covered == {url for url, row in rows.items() if row['sample']}
            and all(set(rows[url]['receipts']) == set(HOSTS) for url in covered),
            'incomplete print sample')
    return snapshot


def report(manifest, archive=None):
    pin, rows = inventory(manifest)
    snapshot = attach(archive, pin, rows) if archive is not None else None
    for row in rows.values():
        row['evidence'] = ('receipt' if row['receipts'] else 'sample-list' if row['sample']
                           else 'required-list' if row['required']
                           else 'historical-list' if row['historical'] else 'no-record')
    totals = Counter(row['evidence'] for row in rows.values())
    return dict(version=1, pin=pin, manifestSha256=sha256(manifest).hexdigest(), snapshot=snapshot,
                totals=totals, rows=[rows[url] for url in sorted(rows)])


# Version 2 keeps capability, equivalent existing gates and actual results
# independent. The historical table and its byte-for-byte output stay frozen.
MARGINS = '/css/css-page/margin-boxes/'
EXTRA_CHECKS = {
    '/css/css-multicol/column-balancing-paged-001-print.html',
    *(MARGINS + f'content-{n:03}-print.html' for n in (1, *range(4, 14))),
    *(MARGINS + f'dimensions-{n:03}-print.html' for n in (1, 2, 10)),
    *(f'/css/CSS2/pagination/{kind}-page-break-inside-avoid-{n}-print.html'
      for kind, ids in [('block', (6, 10, 11, 12, 13)), ('float', (2, 3, 4))] for n in ids),
}
PAPER = dict(width='5in', height='3in', printBackground=True, preferCSSPageSize=True,
             margin=dict.fromkeys(('top', 'right', 'bottom', 'left'), '0.5in'))


def capability(row, version=4):
    refs, meta = row['refs'], row['meta']
    if not isinstance(refs, list) or not refs or any(
            not isinstance(ref, list) or len(ref) != 2 or not isinstance(ref[0], str)
            or not ref[0] or ref[1] not in ('==', '!=') for ref in refs):
        return 'malformed', 'invalid reference'
    if not isinstance(meta, dict) or not isinstance(meta.get('page_ranges', {}), dict):
        return 'malformed', 'invalid metadata'
    for url, spans in meta.get('page_ranges', {}).items():
        if url not in [row['url'], *(ref[0] for ref in refs)] or not isinstance(spans, list) or not spans or any(
                not isinstance(s, list) or len(s) not in (1, 2) or any(type(n) is not int or n < 1 for n in s)
                or s[0] > s[-1] for s in spans):
            return 'malformed', 'invalid page range'
    if version == 2:
        if 'fuzzy' in meta:
            return 'unsupported', 'fuzzy'
        if len(refs) != 1:
            return 'unsupported', 'mixed references'
    if 'fuzzy' in meta:
        # All eight pinned fuzzy declarations are unqualified. Never
        # silently apply a reference-specific tolerance to other links.
        fuzzy = meta['fuzzy']
        if not isinstance(fuzzy, list) or not fuzzy or any(
                not isinstance(entry, list) or len(entry) != 2 for entry in fuzzy):
            return 'malformed', 'invalid fuzzy declaration'
        if len(fuzzy) != 1 or fuzzy[0][0] is not None:
            return 'unsupported', 'reference-specific fuzzy'
        limits = fuzzy[0][1]
        if not isinstance(limits, list) or len(limits) != 2 or any(
                not isinstance(pair, list) or len(pair) != 2 or any(type(n) is not int for n in pair)
                or not 0 <= pair[0] <= pair[1] for pair in limits) or limits[0][1] > 255:
            return 'malformed', 'invalid fuzzy limits'
    if 'testdriver' in meta:
        if meta['testdriver'] is not True:
            return 'malformed', 'invalid testdriver'
        if version < 4:
            return 'unsupported', 'testdriver'
    if meta.keys() - {'page_ranges', 'timeout', 'fuzzy', 'testdriver'}:
        return 'unsupported', 'unknown metadata'
    return 'supported', None


def compare_pages(a, b, limits):
    pair = dict(testPage=a and a['number'], refPage=b and b['number'], difference=None)
    if not a or not b:
        pair['difference'] = 'count'
    elif (a['width'], a['height']) != (b['width'], b['height']):
        pair['difference'] = 'geometry'
    elif limits:
        maximum = pixels = 0
        if a['rgb'] != b['rgb']:
            left, right = a['data'], b['data']
            for i in range(0, len(left), 3):
                if left[i:i+3] != right[i:i+3]:
                    pixels += 1
                    maximum = max(maximum, *(abs(left[j] - right[j]) for j in range(i, i+3)))
        pair.update(maxDifference=maximum, totalPixels=pixels)
        if not all(lo <= n <= hi for (lo, hi), n in zip(limits, (maximum, pixels))):
            pair['difference'] = 'pixels'
    elif a['rgb'] != b['rgb']:
        pair['difference'] = 'pixels'
    return pair


def comparison(row, test, ref, link, compare=compare_pages):
    # Select physical sheets independently. A missing requested sheet is
    # never proof of a successful mismatch, even against a blank page.
    href, relation = link
    selected = []
    for url, pages in ((row['url'], test), (href, ref)):
        spans = row['meta'].get('page_ranges', {}).get(url, [[1, len(pages)]])
        if not pages or any(s[-1] > len(pages) for s in spans):
            return dict(status='FAIL', reason='missing selected page', pairs=[])
        selected.append([p for p in pages if any(s[0] <= p['number'] <= s[-1] for s in spans)])
    limits = None
    if 'fuzzy' in row['meta']:
        limits = row['meta']['fuzzy'][0][1]
    pairs = [compare(a, b, limits) for a, b in zip_longest(*selected)]
    equal = all(p['difference'] is None for p in pairs)
    return dict(status='PASS' if equal == (relation == '==') else 'FAIL', pairs=pairs)


def verdict(links, comparisons):
    require(links, 'missing reference')
    matches = []
    for (_, relation), result in zip(links, comparisons, strict=True):
        if not result['pairs']:
            return 'FAIL'
        if relation == '==':
            matches.append(result['status'] == 'PASS')
        elif result['status'] != 'PASS':
            return 'FAIL'
    if matches and not any(matches):
        return 'FAIL'
    return 'PASS'


def raster(pdf, fuzzy):
    # Read the same bytes we hash. Regenerate on audit so a stale PPM
    # alongside a changed PDF cannot establish a match.
    data = pdf.read_bytes()
    subprocess.run(['qpdf', '--check', pdf], check=True, stdout=subprocess.DEVNULL, timeout=30)
    count = int(subprocess.check_output(['qpdf', '--show-npages', pdf], timeout=30))
    require(0 < count <= 64, 'unexpected sheet count')
    pages = []
    with tempfile.TemporaryDirectory(dir=pdf.parent) as tmp:
        subprocess.run(['pdftoppm', '-r', '96', '-', tmp + '/page'], input=data, timeout=60, check=True)
        for number, path in enumerate(sorted(Path(tmp).glob('page-*.ppm')), 1):
            require(path.name == f'page-{number:0{len(str(count))}}.ppm', 'page order')
            header, size, maximum, rgb = path.read_bytes().split(b'\n', 3)
            width, height = map(int, size.split())
            require(header == b'P6' and maximum == b'255' and min(width, height) > 0 and
                    len(rgb) == width * height * 3, 'invalid page raster')
            pages.append(dict(number=number, width=width, height=height,
                              blank=rgb.count(b'\xff') == len(rgb), rgb=sha256(rgb).hexdigest()))
            if fuzzy:
                pages[-1]['data'] = rgb
    require(count == len(pages), 'page count')
    return dict(pdf=sha256(data).hexdigest(), count=count, pages=pages)


def measure(directory, i, row, version=4):
    fuzzy = 'fuzzy' in row['meta']
    test = raster(directory / f'{i}-test.pdf', fuzzy)
    # Original single-reference receipts use an unnumbered PDF and flat result.
    if version == 2:
        ref = raster(directory / f'{i}-ref.pdf', False)
        return dict(test=test, ref=ref, **comparison(row, test['pages'], ref['pages'], row['refs'][0]))
    comparisons = []
    for j, link in enumerate(row['refs']):
        ref = raster(directory / f'{i}-ref{j}.pdf', fuzzy)
        comparisons.append(dict(ref=ref, **comparison(row, test['pages'], ref['pages'], link)))
        for page in ref['pages']:
            page.pop('data', None)
    for page in test['pages']:
        page.pop('data', None)
    return dict(status=verdict(row['refs'], comparisons), test=test, comparisons=comparisons)


def canonical(value):
    # Python equality treats True as 1, including inside page and pair lists.
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(',', ':')).encode()


def seal(data):
    if data['version'] == 4:
        data.pop('contentSha256', None)
        data['contentSha256'] = sha256(canonical(data)).hexdigest()
    return data


def verify_content(data):
    if data['version'] == 4:
        payload = {k: v for k, v in data.items() if k != 'contentSha256'}
        require(data.get('contentSha256') == sha256(canonical(payload)).hexdigest(),
                'changed print receipt content')
        # A local replay must not drop retry flags or contradictory claims
        # while converting host results into the joined report.
        fields = {'version', 'pin', 'manifestSha256', 'dpi', 'paper'}
        if 'results' in payload:
            fields.update(('commit', 'tree', 'mode', 'run', 'build', 'selection', 'results'))
        else:
            fields.update(('rows', 'snapshot', 'totals'))
        require(payload.keys() == fields, 'unexpected print receipt fields')


def record(directory, output, capture):
    rows = {r['url']: r for r in output['rows']}
    results = []
    for i, url in enumerate(capture['selection']):
        row = rows[url]
        if row['support'] != 'supported':
            result = dict(status=row['support'].upper(), reason=row['reason'])
        elif url in capture['errors']:
            result = capture['errors'][url]
        else:
            try:
                result = measure(directory, i, row)
            except (OSError, ValueError, subprocess.SubprocessError) as e:
                result = dict(status='ERROR', reason=str(e)[:500])
        results.append(dict(url=url, feature=row['feature'], refs=row['refs'], meta=row['meta'], **result))
        print(result['status'], url, result.get('reason', ''), flush=True)
    del capture['errors']
    receipt = seal(dict(**capture, results=results))
    data = (json.dumps(receipt, sort_keys=True, indent=2) + '\n').encode()
    path = directory / 'results.json'
    with path.open('xb') as f:
        f.write(data)
    totals = Counter(r['status'] for r in results)
    print(dict(totals))
    print('--local', path, sha256(data).hexdigest())
    return int(bool(totals.keys() - {'PASS'}))


def read_run(path, digest):
    data = path.read_bytes()
    require(sha256(data).hexdigest() == digest, 'changed local receipt')

    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), 'duplicate receipt key')
        return obj

    run = json.loads(data, object_pairs_hook=unique)
    verify_content(run)
    return run


def audit(output, path, digest, run):
    host = run['mode']
    snapshot = output['snapshot']
    require(host in ('node', 'native') and host not in snapshot['hosts'], 'duplicate or invalid host')
    for key in ('pin', 'manifestSha256', 'version', 'dpi', 'paper'):
        require(canonical(run[key]) == canonical(output[key]), 'receipt identity mismatch')
    for key in ('commit', 'tree', 'selection'):
        require(snapshot.setdefault(key, run[key]) == run[key], 'mixed local runs')
    build = run['build']
    require(build['gitCommit'] == run['commit'] and build['hostMode'] == host and
            all(re.fullmatch('[a-f0-9]{40}', run[k]) for k in ('commit', 'tree')) and
            all(re.fullmatch('[a-f0-9]{64}', build[k]) for k in ('ksEngineSha256', 'hostSha256')),
            'invalid build identity')
    require(snapshot.setdefault('engine', build['ksEngineSha256']) == build['ksEngineSha256'], 'mixed engine')
    rows = {r['url']: r for r in output['rows']}
    urls = run['selection']
    require(urls and len(set(urls)) == len(urls) and set(urls) <= rows.keys() and
            [r['url'] for r in run['results']] == urls, 'incomplete or duplicate selection')
    for i, result in enumerate(run['results']):
        row = rows[result['url']]
        require(all(canonical(row[k]) == canonical(result[k]) for k in ('refs', 'meta')), 'changed comparison')
        status = result['status']
        if row['support'] != 'supported':
            expected = dict(status=row['support'].upper(), reason=row['reason'])
        elif status in ('ERROR', 'TIMEOUT'):
            require(isinstance(result.get('reason'), str) and result['reason'].strip(), 'missing error')
            expected = dict(status=status, reason=result['reason'])
        else:
            expected = measure(path.parent, i, row, output['version'])
        fields = dict(url=row['url'], refs=row['refs'], meta=row['meta'])
        if output['version'] >= 3:
            fields['feature'] = row['feature']
        require(canonical(result) == canonical(dict(**fields, **expected)),
                'changed PDF, raster or verdict: ' + row['url'])
        row['receipts'][host] = expected
    snapshot['hosts'][host] = dict(sha256=digest, build=build, run=run['run'],
                                   totals=Counter(r['status'] for r in run['results']))


def current(manifest, local=()):
    pin, rows = inventory(manifest)
    version = 4
    runs = [(Path(p), h, read_run(Path(p), h)) for p, h in local]
    if runs:
        version = runs[0][2]['version']
        require(type(version) is int and version in (2, 3, 4), 'unknown receipt version')
    for url, row in rows.items():
        row['support'], row['reason'] = capability(row, version)
        row['feature'] = url.rsplit('/', 1)[0]
        row['gates'] = []
        if row['required'] or url in EXTRA_CHECKS:
            row['gates'].append('print-checks')
        if row['historical']:
            row['gates'].append('page-rules')
    require(EXTRA_CHECKS <= rows.keys(), 'review changed print checks')
    output = dict(version=version, pin=pin, manifestSha256=sha256(manifest).hexdigest(), dpi=96, paper=PAPER,
                  totals=Counter(row['support'] for row in rows.values()), snapshot=dict(hosts={}),
                  rows=[rows[url] for url in sorted(rows)])
    for path, digest, run in runs:
        audit(output, path, digest, run)
    if runs:
        seal(output)
    return output


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--archive', type=Path)
    mode.add_argument('--inventory', action='store_true')
    mode.add_argument('--record', type=Path, help='score fresh print-wpt captures from stdin')
    mode.add_argument('--local', nargs=2, action='append', metavar=('RESULTS', 'SHA256'))
    args = parser.parse_args()
    manifest = args.manifest.read_bytes()
    if args.inventory or args.local or args.record:
        output = current(manifest, args.local or ())
        if args.record:
            sys.exit(record(args.record, output, json.load(sys.stdin)))
    else:
        output = report(manifest, args.archive.read_bytes() if args.archive else None)
    print(json.dumps(output, sort_keys=True, indent=2))
