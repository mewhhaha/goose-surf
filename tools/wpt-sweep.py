#!/usr/bin/env python3
"""Run the whole shard plan over many machines, with the pinned Chromium beside both hosts.

    batches INVENTORY SELECTION --out DIR [--engines E,...] [--jobs N] [--every N] [--after DIR ...]
    run     INVENTORY SELECTION DIR/batches.json ENGINE BATCH --out DIR
    merge   INVENTORY SELECTION DIR ... --out DIR
    again   INVENTORY SELECTION MERGED [--engines E,...] --out SELECTION.json

The shards, their setup and the checks of each receipt are those of tools/wpt-shards.py.
Chromium takes the shards of the Node host, which have WPT's names and every protocol.
The print tests, which no shard has, go through test/print-wpt.mjs as one more.
The engine named is the native host with WPT's names for every shard, which the plan gives to
some only. It tells what fails for want of them, and is no first attempt of anything.
"""

import argparse
from collections import Counter, defaultdict
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('wpt_shards', ROOT / 'tools/wpt-shards.py')
shards = importlib.util.module_from_spec(spec)
spec.loader.exec_module(shards)
ENGINES = {'node': 'node', 'native': 'native', 'chromium': 'node', 'named': 'native'}
SIZE = 5
# Five pages at once take the deadline of one, and the runner waits for a stuck host by itself.
LIMIT = 420
GROUPS, NAMES, TEXT = 80, 3, 400
PRINT = 'print'


def planned(inventory, selection):
    plan, files = shards.generate(inventory, selection, SIZE)
    prints = [case['url'] for case in plan['cases'] if case['type'] == 'print-reftest']
    if prints:
        files[PRINT] = json.dumps(prints).encode()
    return plan, files, shards.digest(files['plan.json'])


def units(plan, files, engine):
    return [PRINT] * (PRINT in files) + [s['tests'] for s in plan['hosts'][ENGINES[engine]]['shards']]


def read_rows(path):
    """Messages hold line separators that only str.splitlines() takes for the end of a row."""
    return [json.loads(line) for line in path.read_text().split('\n') if line]


def load_batches(directories):
    """Every batch below these directories, oldest run first."""
    found = [json.loads(path.read_bytes()) | {'path': path.parent}
             for directory in directories for path in sorted(Path(directory).rglob('index.json'))]
    return sorted(found, key=lambda index: (int(index['run']), index['runAttempt'], index['engine'], index['batch']))


def batches(args):
    plan, files, sha = planned(args.inventory, args.selection)
    done = defaultdict(set)
    for index in load_batches(args.after):
        shards.check(index['plan'] == sha, f"{index['path']} ran another plan")
        done[index['engine']].update(index['shards'])
    out = {'plan': sha, 'batches': {}}
    include = []
    for engine in args.engines.split(','):
        names = [name for name in units(plan, files, engine)[args.offset::args.every] if name not in done[engine]]
        # Neighbours are alike, and some directories are slow. Deal them out like cards.
        jobs = min(args.jobs, len(names))
        out['batches'][engine] = [names[i::jobs] for i in range(jobs)]
        include += [{'engine': engine, 'batch': i} for i in range(jobs)]
    shards.check(len(include) <= 256, 'more than 256 jobs')
    # The engines advance together, so that a sweep cut short still compares them.
    include.sort(key=lambda job: (job['batch'], job['engine']))
    args.out.write_text(json.dumps(out) + '\n')
    print(json.dumps({'include': include}, separators=(',', ':')))


def descendants():
    parents = {}
    for stat in Path('/proc').glob('[0-9]*/stat'):
        try:
            fields = stat.read_text().rpartition(')')[2].split()
        except OSError:
            continue
        parents.setdefault(int(fields[1]), []).append(int(stat.parent.name))
    todo, found = [os.getpid()], []
    while todo:
        children = parents.get(todo.pop(), [])
        found += children
        todo += children
    return found


def reap():
    """Nothing of a shard that hung may hold the ports of the next one."""
    for _ in range(50):
        left = descendants()
        if not left:
            return
        for pid in left:
            try:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, os.WNOHANG)
            except OSError:
                pass
        time.sleep(0.1)


def adopt_orphans():
    # PR_SET_CHILD_SUBREAPER: the WPT server has a session of its own.
    ctypes.CDLL(None).prctl(36, 1, 0, 0, 0)


def warm(checkout):
    """The first start of the WPT server installs what it needs, which outlasts a shard."""
    ports = {'http': [8000, 8001], 'https': [8443, 8444], 'ws': [8002], 'wss': [8445], 'h2': [8446]}
    with tempfile.NamedTemporaryFile('w', suffix='.json') as config:
        json.dump({'check_subdomains': False, 'server_host': '127.0.0.1', 'bind_address': True, 'ports': ports}, config)
        config.flush()
        server = subprocess.Popen(['python3', 'wpt', 'serve', '--config', config.name], cwd=checkout,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            for port in (8000, 8443, 8446):
                deadline = time.monotonic() + 300
                while True:
                    try:
                        socket.create_connection(('127.0.0.1', port), 1).close()
                        break
                    except OSError:
                        shards.check(server.poll() is None and time.monotonic() < deadline, 'WPT server did not start')
                        time.sleep(0.5)
        finally:
            reap()


def rows_of(raw, results):
    """What a worklist needs of each result. The archive of the batch has the rest."""
    for row in raw['results']:
        url = row['test']
        groups = {}
        failed = [s for s in row.get('subtests') or [] if s['status'] != 'PASS']
        for subtest in failed:
            group = groups.setdefault((subtest['status'], str(subtest.get('message') or '')[:TEXT]), [0, []])
            group[0] += 1
            if len(group[1]) < NAMES:
                group[1].append(subtest['name'][:TEXT])
        out = {'url': url, 'actual': row['actual'], 'pass': len(row.get('subtests') or []) - len(failed),
               'fail': len(failed), 'ms': row.get('durationMs')}
        reason = (results.get(url) or {}).get('reason') or row.get('reason')
        if reason and row['actual'] != 'PASS':
            out['reason'] = str(reason)[:TEXT]
        if groups:
            top = sorted(groups.items(), key=lambda item: -item[1][0])
            out['messages'] = [[status, text, n, names] for (status, text), (n, names) in top[:GROUPS]]
            if len(top) > GROUPS:
                out['moreMessages'] = len(top) - GROUPS
        links = (row.get('reftest') or {}).get('comparisons')
        if links and row['actual'] != 'PASS':
            out['links'] = [[c.get('rel'), c.get('to'), c.get('diffPixels'), c.get('totalPixels'), c.get('worstDelta')] for c in links]
        yield out


def check_reference(dest, shard, urls, config, version, refs):
    """What tools/wpt-shards.py demands of a receipt, for the setup of Chromium."""
    results, summary = (shards.read(dest / name) for name in ('results.json', 'summary.json'))
    raw = shards.read(dest / (shard['protocol'] + '-report.json'))
    env = config['env']
    shards.check(summary['once'] is True and summary['retries'] == 0 and summary['coverage']['ok'] is True
                 and summary['timeoutMs'] == int(env['TIMEOUT']) and summary['workers'] == int(env['WORKERS'])
                 and summary['build'] == {'chromium': version} and summary['chromiumArgs']
                 and summary['wptHost'] == shards.HOSTS['node']['origin'] and not summary['freshContext'],
                 'wrong setup or first attempt')
    shards.check(results.keys() == set(urls) and Counter(r['test'] for r in raw['results']) == Counter(urls),
                 'incomplete or duplicate coverage')
    # A page of Chromium does not tell of its shared and service workers, only the results do.
    if shard['global'].startswith(('shared', 'service')):
        shard = {**shard, 'global': 'window'}
    for url, result in results.items():
        shards.check_shard_result(url, result, shard, refs, 'node')
    return results, summary


def print_tests(urls, dest, engine, commit):
    """The PDF runner has fresh pages in one browser, and WPT's own deadlines: ten seconds, or a minute."""
    env = os.environ | {'KS_HOST': 'out/ks-serve' if engine == 'native' else '', 'WPT_MANIFEST': str(ROOT / 'out/MANIFEST.json')}
    known = set((ROOT / 'out').glob('print-wpt-*'))
    with (dest.parent / 'print.log').open('wb') as log:
        subprocess.run(['node', 'test/print-wpt.mjs', *(['--chromium'] if engine == 'chromium' else []), *urls],
                       cwd=ROOT, env=env, stdout=log, stderr=log, timeout=5400)
    found, = set((ROOT / 'out').glob('print-wpt-*')) - known
    shutil.move(found, dest)
    receipt = shards.read(dest / 'results.json')
    shards.check(receipt['commit'] == commit and receipt['mode'] == engine and receipt['selection'] == sorted(urls)
                 and [result['url'] for result in receipt['results']] == sorted(urls), 'incomplete print run')
    for result in receipt['results']:
        row = {'url': result['url'], 'actual': result['status']}
        if result.get('reason'):
            row['reason'] = result['reason'][:TEXT]
        elif result['status'] != 'PASS':
            row['reason'] = ', '.join(sorted({str(pair['difference'] or 'no difference')
                                              for c in result['comparisons'] for pair in c['pairs']}
                                             | {c['reason'] for c in result['comparisons'] if 'reason' in c}))
            row['links'] = [[relation, link] for link, relation in result['refs']]
        yield row


def run(args):
    plan, files, sha = planned(args.inventory, args.selection)
    todo = json.loads(args.batches.read_bytes())
    shards.check(todo['plan'] == sha, 'batches of another plan')
    names = todo['batches'][args.engine][args.batch]
    host = ENGINES[args.engine]
    index, refs, config = shards.plan_index(plan), shards.reference_index(plan), plan['setup']
    for key in ('WPT_SRC', 'KITESURF_SRC'):
        dirty = subprocess.check_output(['git', 'status', '--porcelain'], cwd=os.environ[key])
        shards.check(not dirty, f'{key} needs a clean checkout')
    if args.engine == 'named':
        shards.named = lambda item: True
    commit, tree, builds = shards.current_builds({host})
    out = args.out / f'{args.engine}-{args.batch:03}'
    out.mkdir(parents=True)
    about = {'version': 1, 'engine': args.engine, 'batch': args.batch, 'plan': sha, 'commit': commit, 'tree': tree,
             'run': os.environ.get('GITHUB_RUN_ID', '0'), 'runAttempt': int(os.environ.get('GITHUB_RUN_ATTEMPT', '1')),
             'image': [os.environ.get('ImageOS'), os.environ.get('ImageVersion')],
             'fonts': shards.digest(subprocess.run('fc-list : file | LC_ALL=C sort -u', shell=True, capture_output=True).stdout),
             'env': config['env'], 'shards': [], 'errors': {}, 'left': []}
    if args.engine == 'chromium':
        version = subprocess.check_output([os.environ['CHROMIUM'], '--version'], text=True).strip()
        about['build'] = {'chromium': version}
    else:
        about['build'] = builds[host]
    adopt_orphans()
    warm(os.environ['WPT_SRC'])
    started, results = time.monotonic(), {}
    signal.signal(signal.SIGTERM, lambda *_: sys.exit('stopped'))
    with tempfile.TemporaryDirectory() as tmp:
        directory, receipts = Path(tmp) / 'plan', Path(tmp) / 'raw'
        directory.mkdir()
        receipts.mkdir()
        try:
            with (out / 'rows.jsonl').open('w') as rows:
                for number, name in enumerate(names):
                    if time.monotonic() - started > args.budget:
                        break
                    urls, dest, began = json.loads(files[name]), receipts / Path(name).stem, time.monotonic()
                    label, error, seen = 'print-reftest', None, []
                    try:
                        if name == PRINT:
                            seen = list(print_tests(urls, dest, args.engine, commit))
                        else:
                            (directory / name).write_bytes(files[name])
                            _, shard = index[name]
                            label = f"{shard['feature']} {shard['type']}"
                            shards.execute(directory, dest, host, shard, config, limit=LIMIT,
                                           flags=('--chromium', '--wpt-fixtures') if args.engine == 'chromium' else ())
                            if args.engine == 'chromium':
                                checked, summary = check_reference(dest, shard, urls, config, version, refs)
                                about['chromiumArgs'] = summary['chromiumArgs']
                            else:
                                checked = shards.reconcile(dest, host, shard, urls, config, about['build'], refs)
                                results.update(checked)
                    except subprocess.TimeoutExpired as problem:
                        error = f'no result after {problem.timeout} seconds'
                    except (OSError, ValueError, KeyError, TypeError, AttributeError) as problem:
                        error = f'{type(problem).__name__}: {problem}'
                    reap()
                    about['shards'].append(name)
                    # A receipt that fails its check still says what was seen. Keep it apart.
                    try:
                        for path in dest.glob('*-report.json'):
                            known = json.loads((dest / 'results.json').read_bytes()) if (dest / 'results.json').exists() else {}
                            seen += rows_of(json.loads(path.read_bytes()), known)
                    except (ValueError, KeyError, TypeError) as problem:
                        error = f'{error}; {type(problem).__name__}: {problem}'
                    if error:
                        about['errors'][name] = error
                    for row in seen:
                        rows.write(json.dumps({**row, 'shard': name, **({'unverified': True} if error else {})},
                                              ensure_ascii=False, sort_keys=True) + '\n')
                    rows.flush()
                    print(f'{number + 1}/{len(names)} {name} {label} {time.monotonic() - began:.1f}s'
                          f'{" ERROR " + error if error else ""}', flush=True)
        finally:
            reap()
            about['left'] = [name for name in names if name not in about['shards']]
            about['seconds'] = round(time.monotonic() - started)
            good = [name for name in about['shards'] if name not in about['errors'] and name != PRINT]
            if args.engine != 'chromium' and good:
                report = shards.build_report(plan, {'planSha256': sha, 'shards': good, 'builds': {host: about['build']}}, {host: results})
                (receipts / 'report.json').write_bytes(shards.encode(report))
            with tarfile.open(out / 'raw.tar.xz', 'w:xz', preset=3) as archive:
                archive.add(receipts, arcname='raw')
            (out / 'index.json').write_text(json.dumps(about, sort_keys=True, indent=1) + '\n')


def merge(args):
    plan, files, sha = planned(args.inventory, args.selection)
    found = load_batches(args.directories)
    shards.check(found, 'no batches')
    args.out.mkdir(parents=True)
    totals = {'plan': sha, 'engines': {}}
    for engine, host in ENGINES.items():
        mine = [batch for batch in found if batch['engine'] == engine]
        if not mine:
            continue
        shards.check({batch['plan'] for batch in mine} == {sha}, f'{engine}: another plan')
        shards.check(len({json.dumps([batch['build'], batch['commit']], sort_keys=True) for batch in mine}) == 1, f'{engine}: mixed builds')
        owner, rows, errors = {}, {}, {}
        for batch in mine:
            # The first run of a shard is its first attempt, whatever came of it.
            fresh = {name for name in batch['shards'] if name not in owner}
            owner.update(dict.fromkeys(fresh, batch['run']))
            errors.update({name: text for name, text in batch['errors'].items() if name in fresh})
            for row in read_rows(batch['path'] / 'rows.jsonl'):
                if row['shard'] in fresh:
                    shards.check(row['url'] not in rows, f"{engine}: {row['url']} twice")
                    rows[row['url']] = row
        mapped = units(plan, files, engine)
        wanted = {url for name in mapped for url in json.loads(files[name])}
        shards.check(rows.keys() <= wanted and owner.keys() <= set(mapped), f'{engine}: outside of the plan')
        types = {case['url']: case['type'] for case in plan['cases']}
        counts = defaultdict(Counter)
        for url, row in rows.items():
            counts[types[url]][row['actual']] += 1
        entry = {k: mine[0][k] for k in ('build', 'commit', 'tree', 'env')}
        entry |= {'runs': sorted({batch['run'] for batch in mine}), 'images': sorted({tuple(map(str, batch['image'])) for batch in mine}),
                  'fonts': sorted({batch['fonts'] for batch in mine}), 'seconds': sum(batch['seconds'] for batch in mine),
                  'planned': len(wanted), 'ran': len(rows), 'types': counts, 'total': sum(counts.values(), Counter()),
                  'unverified': sum('unverified' in row for row in rows.values()), 'errors': errors,
                  'shardsLeft': sorted(set(mapped) - owner.keys()),
                  'noResult': sorted(url for name in owner for url in json.loads(files[name]) if url not in rows)}
        if engine == 'chromium':
            entry['args'] = next((batch['chromiumArgs'] for batch in mine if 'chromiumArgs' in batch), None)
        else:
            entry['deferred'] = Counter(reason for url, reason in plan['hosts'][host]['deferred'].items() if url not in wanted)
        totals['engines'][engine] = entry
        with (args.out / f'{engine}.jsonl').open('w') as out:
            for url in sorted(rows):
                out.write(json.dumps(rows[url], ensure_ascii=False, sort_keys=True) + '\n')
    (args.out / 'totals.json').write_text(json.dumps(totals, sort_keys=True, indent=1) + '\n')
    print('| Engine | Planned | Ran | PASS | FAIL | TIMEOUT | CRASH | ERROR | Receipts that fail a check | Shards left | Runner hours |')
    print('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|')
    for engine, entry in totals['engines'].items():
        print('|', ' | '.join(map(str, [engine, entry['planned'], entry['ran'],
                                       *(entry['total'].get(k, 0) for k in ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR')),
                                       len(entry['errors']), len(entry['shardsLeft']), round(entry['seconds'] / 3600, 1)])), '|')


def again(args):
    """What to repeat, apart from the first attempts: all that did not pass somewhere, to tell
    what always fails, and a sample of what passed everywhere, to see how often that changes.
    For named, what only the native host failed."""
    totals = json.loads((args.merged / 'totals.json').read_bytes())['engines']
    good, bad = {}, {}
    for engine, entry in totals.items():
        rows = {row['url']: row['actual'] for row in read_rows(args.merged / f'{engine}.jsonl')}
        good[engine] = {url for url, actual in rows.items() if actual == 'PASS'}
        # A runner that died left no result.
        bad[engine] = rows.keys() - good[engine] | set(entry['noResult'])
    if args.engines == 'named':
        chosen = sorted(good['node'] & bad['native'])
    else:
        failed = set().union(*bad.values())
        chosen = sorted(failed | {*sorted(set().union(*good.values()) - failed)[::args.sample]})
    args.out.write_text(json.dumps(chosen, indent=0) + '\n')
    print(len(chosen), 'URLs to repeat')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = parser.add_subparsers(dest='action', required=True)

    def action(name, call):
        sub = actions.add_parser(name)
        sub.set_defaults(call=call)
        sub.add_argument('inventory', type=Path)
        sub.add_argument('selection', help='all, or a JSON file of exact URLs')
        return sub

    sub = action('batches', batches)
    sub.add_argument('--engines', default='node,native,chromium')
    sub.add_argument('--jobs', type=int, default=24, help='batches per engine')
    sub.add_argument('--every', type=int, default=1, help='take one shard of so many, for a trial')
    sub.add_argument('--offset', type=int, default=0)
    sub.add_argument('--after', type=Path, nargs='*', default=[], help='earlier batches, whose shards are done')
    sub.add_argument('--out', type=Path, required=True)
    sub = action('run', run)
    sub.add_argument('batches', type=Path)
    sub.add_argument('engine', choices=ENGINES)
    sub.add_argument('batch', type=int)
    sub.add_argument('--budget', type=float, default=10800, help='seconds after which no shard starts')
    sub.add_argument('--out', type=Path, required=True)
    sub = action('merge', merge)
    sub.add_argument('directories', type=Path, nargs='+')
    sub.add_argument('--out', type=Path, required=True)
    sub = action('again', again)
    sub.add_argument('merged', type=Path)
    sub.add_argument('--engines', default='node,native,chromium', help='what will repeat them')
    sub.add_argument('--sample', type=int, default=20, help='one of so many that passed')
    sub.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    try:
        args.call(args)
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    main()
