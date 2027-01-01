#!/usr/bin/env python3
"""Turn a sweep into a worklist: what keeps the tests from passing, most URLs first.

    features INVENTORY MERGED WPT > FEATURES.json
    write    INVENTORY MERGED WPT --probe SURF.json --reference CHROMIUM.json --features WEB_FEATURES.json --out DIR
    urls     CAUSE
    outcomes INVENTORY [PREFIX]

MERGED is what tools/wpt-sweep.py merge wrote. tools/wpt-probe.mjs answers FEATURES.json, and
`wpt web-features-manifest` maps tests to the features of web-platform-dx. urls and outcomes
read what write left in docs/wpt-sweep.

Each URL that Surf does not pass gets one cause, the first of: a crash, a repeat that passes,
WPT's names for the native host, a rule of tools/wpt-causes.json, a command that the test
driver lacks, an interface that the browser lacks, CSS that it does not parse, and else the
feature with the kind of the failure. A cause says what to fix first. Another one may show up
behind it.
"""

import argparse
from collections import Counter, defaultdict
import functools
import hashlib
import json
from pathlib import Path
import re
import sys
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[1]
ENGINES = ('node', 'native', 'chromium')
HOSTS = ENGINES[:2]
SWEEP = ROOT / 'docs/wpt-sweep'
# What every test loads says nothing about it.
COMMON = re.compile(r'/(?:resources/(?:test(?:harness|driver)|idlharness|webidl2|check-layout|chromium|sriharness)'
                    r'|common/|css/support/|web-animations/(?:testcommon|resources/keyframe))')
STRING = r'''"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*\''''

# A sheet per at-rule, which has a rule in it if the browser knows that at-rule.
AT_RULES = {rule.split()[0] if rule[0] == '@' else rule.split()[2]: rule for rule in (
    '@container (width > 1px) {}', '@counter-style a { symbols: "a" }', '@custom-media --a all;', '@font-face { font-family: a }',
    '@font-feature-values a {}', '@font-palette-values --a { font-family: a }', '@function --a() { result: 1px }', '@keyframes a {}',
    '@layer a;', '@media all {}', '@mixin --a() {}', '@namespace a url(a);', '@page {}', '@position-try --a {}',
    '@property --a { syntax: "*"; inherits: false }', '@scope (a) {}', '@starting-style {}', '@supports (color: red) {}',
    '@view-transition { navigation: auto }', 'a { @apply --a; }', 'a { @private { --a: 1 } }')}


class Sources:
    """The text of a test with the scripts and the styles that it names."""

    def __init__(self, wpt):
        self.wpt = wpt

    @functools.lru_cache(maxsize=None)
    def read(self, path):
        try:
            data = (self.wpt / path.lstrip('/')).read_bytes()
        except (OSError, ValueError):
            return ''
        if data[:2] in (b'\xff\xfe', b'\xfe\xff'):
            return data.decode('utf-16', 'replace')
        return data.decode('utf-8', 'replace')

    def links(self, path):
        text = self.read(path)
        found = re.findall(r'<(?:\w+:)?script[^>]*?\ssrc\s*=\s*["\']?([^"\'>\s]+)', text, re.I)
        found += re.findall(r'^//\s*META:\s*script=(\S+)', text, re.M)
        found += re.findall(r'<(?:\w+:)?link[^>]*?\shref\s*=\s*["\']?([^"\'>\s]+\.css)\b', text, re.I)
        found += re.findall(r'@import\s+(?:url\()?["\']?([^"\')\s]+)', text)
        for link in found:
            try:
                target = urlsplit(urljoin(path, link))
            except ValueError:
                continue
            if not target.netloc and target.path != path and not COMMON.search(target.path):
                yield target.path

    @functools.lru_cache(maxsize=None)
    def all(self, path):
        """[(path, text)] of the test, what it links to, and what that links to."""
        seen, todo = [], [(path, 0)]
        while todo:
            item, depth = todo.pop(0)
            if item in [name for name, _ in seen] or len(seen) > 30:
                continue
            seen.append((item, self.read(item)))
            if depth < 2:
                todo += [(link, depth + 1) for link in self.links(item)]
        return seen


def pieces(css):
    """Split a sheet into (prelude, [declarations], [nested pieces])."""
    css = re.sub(r'/\*.*?\*/|<!--|-->', ' ', css, flags=re.S)
    tokens = re.finditer(STRING + r'|[{}();\[\]]|[^{}();\[\]"\']+|["\']', css)
    root = ('', [], [])
    stack, text, depth = [root], '', 0
    for token in tokens:
        token = token[0]
        if token in '([':
            depth += 1
        elif token in ')]':
            depth = max(0, depth - 1)
        elif token in ('{', '}', ';') and depth == 0:
            if token == '{':
                piece = (' '.join(text.split()), [], [])
                stack[-1][2].append(piece)
                stack.append(piece)
            else:
                if text.strip():
                    stack[-1][1].append(' '.join(text.split()))
                if token == '}' and len(stack) > 1:
                    stack.pop()
            text = ''
            continue
        text += token
    if text.strip():
        stack[-1][1].append(' '.join(text.split()))
    return root


# Inside of these are descriptors and not properties.
DESCRIPTORS = re.compile(r'@(?:font-|counter-style|property|page|view-transition|position-try|color-profile|function|'
                         r'swash|styleset|stylistic|character-variant|ornaments|annotation|historical-forms|(?:top|bottom|left|right)-)', re.I)
DECLARATION = re.compile(r'([-_a-zA-Z][-\w]*)\s*:\s*(.+?)\s*(?:!\s*important)?', re.S)


def css_of(path, text):
    """The declarations, selectors and at-rules in the styles of a file."""
    if path.endswith('.css'):
        sheets = [text]
    else:
        sheets = [re.sub(r'<!\[CDATA\[|\]\]>', ' ', body) for body in
                  re.findall(r'<(?:\w+:)?style\b[^>]*>(.*?)</(?:\w+:)?style\s*>', text, re.S | re.I)]
    declarations, selectors, rules = set(), set(), set()

    def walk(piece, inside):
        prelude, body, nested = piece
        if prelude.startswith('@'):
            name = re.match(r'@[-\w]+', prelude)
            if name:
                rules.add(name[0].lower())
                # Keyframes have percentages for selectors.
                inside = name[0].lower() if 'keyframes' in prelude or DESCRIPTORS.match(prelude) else inside
        elif prelude and not inside:
            selectors.add(prelude)
        for item in body:
            if item.startswith('@'):
                name = re.match(r'@[-\w]+', item)
                if name:
                    rules.add(name[0].lower())
            elif not inside or 'keyframes' in inside:
                declaration = DECLARATION.fullmatch(item)
                if declaration:
                    declarations.add(declaration.groups())
        for item in nested:
            walk(item, inside)

    for sheet in sheets:
        walk(pieces(sheet), None)
    for quoted in re.findall(r'\sstyle\s*=\s*("[^"]*"|\'[^\']*\')', text, re.I):
        walk(('', pieces(quoted[1:-1])[1], []), None)
    return ({(name.lower() if not name.startswith('--') else name, value) for name, value in declarations
             if not name.startswith('--') and not re.search(r'\{\{|\$\{|var\(|attr\(|env\(', value)},
            {s for s in selectors if not re.search(r'\{\{|\$\{|&|^\d|^(?:from|to)$', s)}, rules)


# How css/support/*-testcommon.js name their subtests.
NAMED = [re.compile(pattern) for pattern in (
    r"""e\.style\['(?P<name>[-\w]+)'\] = "(?P<value>.*)" should set the property value""",
    r"""Property (?P<name>[-\w]+) value '(?P<value>.*?)'(?: |$)""",
    r"""(?P<name>[-\w]+) (?:supports|accepts) '(?P<value>.*?)'""")]
SELECTOR = re.compile(r'''"(?P<selector>.*)" should be a valid (?:forgiving )?selector''')


def named(row):
    """What the names of the failed subtests say that a browser should take."""
    declarations, selectors = set(), set()
    for _, _, _, names in row.get('messages', []):
        for name in names:
            for pattern in NAMED:
                match = pattern.search(name)
                if match:
                    declarations.add((match['name'], match['value'].replace('\\"', '"')))
                    break
            match = SELECTOR.search(name)
            if match:
                selectors.add(match['selector'].replace('\\"', '"'))
    return declarations, selectors


def load(*merged):
    """{engine: {url: row}}, with the first row of each URL."""
    rows = defaultdict(dict)
    for directory in merged:
        for path in sorted(directory.glob('*.jsonl')):
            # Messages hold line separators that only splitlines() takes for the end of a row.
            for line in path.read_text().split('\n')[:-1]:
                row = json.loads(line)
                rows[path.stem].setdefault(row['url'], row)
    return rows


def letters(url, rows):
    """What came of a URL on Node, native and Chromium, such as FFP."""
    return ''.join(rows[engine].get(url, {}).get('actual', '-')[0] for engine in ENGINES)


def cases_of(inventory):
    data, out = json.loads(inventory.read_bytes()), {}

    def walk(kind, tree, path):
        for name, item in tree.items():
            if isinstance(item, dict):
                walk(kind, item, f'{path}/{name}')
            else:
                for variant in item[1:]:
                    url = '/' + variant[0].lstrip('/') if variant[0] else f'{path}/{name}'
                    out[url] = {'type': kind, 'source': f'{path}/{name}', 'refs': variant[1] if 'reftest' in kind else []}
    for kind, tree in data['items'].items():
        if kind != 'support':
            walk(kind, tree, '')
    return out


def failing(rows):
    return sorted(url for url in rows['node'].keys() | rows['native'].keys()
                  if any(rows[host].get(url, {}).get('actual', 'PASS') != 'PASS' for host in HOSTS))


def features(args):
    cases, rows, sources = cases_of(args.inventory), load(args.merged), Sources(args.wpt)
    declarations, selectors, rules = set(), set(), set()
    for url in failing(rows):
        for path, text in sources.all(cases[url]['source']):
            found = css_of(path, text)
            declarations |= found[0]
            selectors |= found[1]
            rules |= found[2]
        for host in HOSTS:
            found = named(rows[host].get(url, {}))
            declarations |= found[0]
            selectors |= found[1]
    json.dump({'declarations': sorted(declarations), 'selectors': sorted(selectors),
               'rules': [AT_RULES[rule] for rule in sorted(rules & AT_RULES.keys())]}, sys.stdout, ensure_ascii=False)


# A failure of this kind can come from something that is missing. A wrong value does not.
ABSENT = re.compile(r'is not (?:defined|a function|a constructor|supported|implemented|an object)|undefined|assert_implements|own property'
                    r'|expected true got false|missing|unsupported|not support|interface|null \(|of null|^$|Test timed out|no testharness results'
                    r'|reftest-wait did not|disallowed value|did not throw', re.I)
VAGUE = re.compile(r"undefined is not a function|of undefined|assert_implements|Test timed out|no testharness results|^$")
DRIVER = re.compile(r'(\w+)\(\) is not implemented by testdriver-vendor\.js')
# A member is told from others of its name by the object it is read from, or by a name of two words.
OBJECTS = {'Navigator': 'navigator', 'WorkerNavigator': 'navigator', 'Document': 'document', 'Window': 'window'}
MEMBER = re.compile(r'\b(navigator|document|window|self|globalThis)\s*\??\.\s*([A-Za-z_]\w*)')
QUOTED = re.compile(r'''["']([A-Za-z_]\w*)["']\s*in\s+(navigator|document|window|self|globalThis)\b''')
TWO_WORDS = re.compile(r'[a-z]+[A-Z]\w{2,}')
IDL_TEST = re.compile(r'''idl_test\(\s*\[([^\]]*)\]''')


class Missing:
    """What one browser lacks of what was asked."""

    def __init__(self, path):
        data = json.loads(path.read_bytes())
        self.build = data['build']
        self.interfaces = {(spec, owner, member) for spec, owner, member, _ in data['missing']['interfaces']}
        self.declarations = {tuple(item) for item in data['missing']['declarations']}
        self.selectors = set(data['missing']['selectors'])
        self.rules = {re.search(r'@[-\w]+', rule)[0] for rule in data['missing']['rules']}
        asked = data['asked']
        present = {(owner, member) for _, owner, member, _ in asked['interfaces']} - {(o, m) for _, o, m in self.interfaces}
        # A member that some other interface has is no sign of the one that is missing.
        common = {member for _, member in present if member}
        self.names = defaultdict(set)
        for spec, owner, member in self.interfaces:
            if member is None:
                self.names[owner].add(spec)
            elif owner in OBJECTS:
                self.names[f'{OBJECTS[owner]}.{member}'].add(spec)
            if member and member not in common and TWO_WORDS.fullmatch(member):
                self.names['.' + member].add(spec)
                if owner == 'Window':
                    self.names[member].add(spec)
        known = [tuple(item) for item in asked['declarations'] if tuple(item) not in self.declarations]
        self.properties = {name for name, _ in known}
        self.words = {word for _, value in known for word in words(value)}
        self.pseudos = {word for item in asked['selectors'] if item not in self.selectors for word in pseudos(item)}


def words(value):
    """The functions and keywords of a CSS value."""
    value = re.sub(STRING + r'|url\([^)]*\)|#[\da-fA-F]+', ' ', value)
    return [word.lower() for word in re.findall(r'-?[a-zA-Z][-\w]*\(|(?<![\w.%-])-?[a-zA-Z][-\w]*(?![\w(-])', value)]


def pseudos(selector):
    return re.findall(r'::?[-a-zA-Z]+', re.sub(STRING, ' ', selector).lower())


def meant_to_fail(wpt):
    """The tests of WPT's own runner that fail in every browser."""
    root, found = wpt / 'infrastructure/metadata', set()
    for path in root.glob('**/*.ini'):
        for name, body in re.findall(r'^\[(.*)\]\n((?:(?!\[).*\n?)*)', path.read_text(), re.M):
            if re.search(r'^\s+expected: (?:FAIL|TIMEOUT|ERROR|CRASH)$', body, re.M):
                found.add(f'/{path.relative_to(root).parent}/{name}')
    return found


class Causes:
    def __init__(self, args, cases, again):
        self.cases, self.sources, self.again = cases, Sources(args.wpt), again
        self.surf, self.reference = Missing(args.probe), Missing(args.reference)
        self.features = defaultdict(list)
        data = json.loads(args.features.read_bytes())['data']
        for feature in sorted(data, key=lambda name: (len(data[name]), name)):
            for url in data[feature]:
                self.features[url].append(feature)
        spoken = json.loads((ROOT / 'tools/wpt-causes.json').read_bytes())
        self.rules = [(rule, *(re.compile(rule.get(key, ''), re.S) for key in ('url', 'says', 'source'))) for rule in spoken['rules']]
        self.crashes = [(re.compile(rule['url']), rule) for rule in spoken['crashes']]
        self.specs = {}
        for path in (args.wpt / 'interfaces').glob('*.idl'):
            match = re.search(r'// Source: (.*?)\s*\(http', path.read_text())
            self.specs[path.stem] = match[1] if match else path.stem

    def feature(self, url):
        """The most specific web feature, or else the directory."""
        if self.features[url]:
            return self.features[url][0]
        parts = url.split('?')[0].split('/')[1:-1]
        return '/'.join(parts[:3 if parts[:1] in (['css'], ['html']) else 2])

    def css(self, url, row, useful):
        """What the test wants of CSS that Surf does not parse. useful drops what Chromium lacks too."""
        declarations, selectors = named(row)
        rules = set()
        for path, text in self.sources.all(self.cases[url]['source']):
            found = css_of(path, text)
            declarations |= found[0]
            selectors |= found[1]
            rules |= found[2]
        out = Counter()
        for rule in rules & self.surf.rules - (self.reference.rules if useful else set()):
            out[rule] += 100
        for item in declarations & self.surf.declarations - (self.reference.declarations if useful else set()):
            name, value = item
            if re.match(r'-(?:moz|ms|o|khtml)-', name) or re.search(r'(?:^|[\s,(])-(?:moz|ms|o)-', value):
                continue
            new = [word for word in words(value) if word not in self.surf.words]
            if name not in self.surf.properties:
                out[name + ':'] += 10
            elif new:
                out[next((word for word in new if word.endswith('(')), new[0]).replace('(', '()')] += 5
            else:
                out[name + ': (syntax)'] += 1
        for item in selectors & self.surf.selectors - (self.reference.selectors if useful else set()):
            new = [word for word in pseudos(item) if word not in self.surf.pseudos]
            if new and not re.match(r'::?-(?:moz|ms|o)-', new[0]):
                out[new[0]] += 5
        return out

    @functools.lru_cache(maxsize=None)
    def uses(self, path):
        """The names in a test that the specifications have for their interfaces."""
        found = set()
        for _, text in self.sources.all(path):
            text = re.sub(r'/\*.*?\*/', ' ', text, flags=re.S)
            text = re.sub(r'^\s*//(?! META).*', ' ', text, flags=re.M)
            found |= set(re.findall(r'[A-Za-z_]\w*', text)) | {'.' + name for name in re.findall(r'\.\s*([A-Za-z_]\w*)', text)}
            found |= {f"{'window' if where in ('self', 'globalThis') else where}.{name}"
                      for where, name in MEMBER.findall(text) + [pair[::-1] for pair in QUOTED.findall(text)]}
        return found & self.surf.names.keys()

    def interfaces(self, url, useful):
        """{specification: names} that the test uses and Surf lacks."""
        found, source = defaultdict(set), self.cases[url]['source']
        for name in self.uses(source) - (self.reference.names.keys() if useful else set()):
            for spec in self.surf.names[name]:
                found[spec].add(name)
        for tested in IDL_TEST.findall(self.sources.read(source)):
            for spec in re.findall(r'''["']([-\w]+)["']''', tested):
                lacking = {owner if member is None else '.' + member for name, owner, member in self.surf.interfaces if name == spec}
                if lacking:
                    found[spec] |= lacking
        return found

    def of(self, url, rows):
        """(cause, title) of a URL that Surf does not pass."""
        row = failed_row(url, rows)
        useful = rows['chromium'].get(url, {}).get('actual') == 'PASS'
        messages, kind = row.get('messages', []), self.cases[url]['type']
        says = [str(row.get('reason') or '')] * ('reason' in row) + [text for _, text, _, _ in messages]
        everything = '\n'.join(says + [name for *_, names in messages for name in names])
        if any(rows[host].get(url, {}).get('actual') == 'CRASH' for host in HOSTS):
            return next((('crash:' + rule['id'], rule['title']) for place, rule in self.crashes if place.search(url)),
                        ('crash', 'The page crashes'))
        only = {host for host in HOSTS if rows[host].get(url, {}).get('actual', 'PASS') != 'PASS'}
        if all(self.again[host].get(url, {}).get('actual') == 'PASS' for host in only):
            return 'flaky', 'The same build passes when the test is repeated'
        if only == {'native'} and self.again['named'].get(url, {}).get('actual') == 'PASS':
            return 'native-names', "Native shards run as localhost, without WPT's other names"
        for rule, place, text, source in self.rules:
            # The run with the names knows better than a look at the source.
            if rule['id'] == 'native-names' and url in self.again['named']:
                continue
            if (place.search(url) and text.search(everything) and ('hosts' not in rule or only == {rule['hosts']})
                    and re.match(rule.get('outcomes', ''), letters(url, rows))
                    and ('source' not in rule or any(source.search(body) for _, body in self.sources.all(self.cases[url]['source'])))):
                return rule['id'], rule['title']
        driver = DRIVER.search(everything)
        if driver:
            return 'driver:' + driver[1], f'The test driver has no {driver[1]}()'
        absent = sum(n for _, text, n, _ in messages if ABSENT.search(text))
        if kind == 'testharness' and absent * 2 >= sum(n for _, _, n, _ in messages):
            best = None
            for spec, names in self.interfaces(url, useful).items():
                told = sum(bool(re.search(r'\b' + re.escape(name.split('.')[-1]) + r'\b', everything)) for name in names)
                # Without a word of it in the results, the name has to be one that means nothing else.
                sure = [name for name in names if name[0].isupper() or name.startswith(('navigator.', 'document.'))]
                if told or sure and VAGUE.search(everything):
                    best = max(best or (), (told, len(sure), spec))
            if best:
                return 'api:' + best[2], f'No {self.specs.get(best[2], best[2])}'
        css = self.css(url, row, useful)
        if css:
            word = min(css, key=lambda name: (-css[name], name))
            return 'css:' + word, f'CSS is not parsed: {word}'
        late = row['actual'] == 'TIMEOUT'
        if 'reftest' in kind:
            what = 'never settles' if late else 'has no reference' if row['actual'] == 'ERROR' else 'looks otherwise'
        else:
            what = 'times out' if late else 'setup fails' if row['actual'] == 'ERROR' else 'behaves otherwise'
        return f'{self.feature(url)}: {what}', f'{self.feature(url)} {what}'


def failed_row(url, rows):
    return next(rows[host][url] for host in HOSTS if rows[host].get(url, {}).get('actual', 'PASS') != 'PASS')


def explore(args):
    """Print the causes, for the person who writes tools/wpt-causes.json."""
    cases, rows = cases_of(args.inventory), load(args.merged)
    causes = Causes(args, cases, load(*args.repeats))
    found = defaultdict(list)
    for url in failing(rows):
        found[causes.of(url, rows)[0]].append((url, letters(url, rows)))
    for cause, urls in sorted(found.items(), key=lambda item: (-len(item[1]), item[0])):
        good = sum(seen[2] == 'P' for _, seen in urls)
        if len(urls) >= args.least and re.search(args.only, cause):
            print(f'{len(urls):5} {good:5}  {cause}')
            for url, seen in urls[::max(1, len(urls) // args.show)][:args.show] if args.show else ():
                row = failed_row(url, rows)
                print('       ', seen, url, '|', (row.get('reason') or '')[:100].replace('\n', ' '),
                      '|', '; '.join(f'{n}x {text[:110]}' for _, text, n, _ in row.get('messages', [])[:2]).replace('\n', ' '))


# What the committed receipts of the other suites call an outcome.
STATES = {'pass': 'P', 'fail': 'F', 'timeout': 'T', 'setup_error': 'E', 'harness_setup': 'E',
          'unsupported': 'U', 'unavailable-platform-api': 'U'}


class Test262:
    """The causes of the Test262 failures: a rule of tools/wpt-causes.json, the feature of
    which most tests fail, or else the directory."""

    def __init__(self, receipts, wpt, rules):
        self.rules = [(re.compile(rule['path']), rule) for rule in rules]
        self.rows = {path['host']: {row['url']: row for row in path['rows']} for path in receipts}
        self.features, self.total, self.bad = {}, Counter(), Counter()
        for url, row in self.rows['node'].items():
            matter = re.search(r'/\*---(.*?)---\*/', (wpt / row['path']).read_text('utf-8', 'replace'), re.S)
            found = re.search(r'^features:\s*(?:\[([^\]]*)\]|((?:\n\s+-.*)+))', matter[1] if matter else '', re.M)
            self.features[url] = re.findall(r'[^\s,]*\w[^\s,]*', (found[1] or found[2] or '')) if found else []
            self.total.update(self.features[url])
            if 'F' in self.letters(url):
                self.bad.update(self.features[url])

    def letters(self, url):
        return ''.join(STATES[self.rows[host][url]['status']] for host in HOSTS)

    def of(self, url):
        row = next(self.rows[host][url] for host in HOSTS if self.rows[host][url]['status'] != 'pass')
        # The first statement of a test that must not run throws a string.
        early = row.get('reason') == 'wrong-phase' and row['observedType'] == 'String'
        for path, rule in self.rules:
            if (path.search(row['path']) and rule.get('early', False) == early and rule.get('reason') in (None, row.get('reason'))
                    and rule.get('feature') in (None, *self.features[url])):
                return rule['id'], row
        mostly = [name for name in self.features[url] if self.bad[name] >= 5 and self.bad[name] * 2 >= self.total[name]]
        if mostly:
            return max(mostly, key=lambda name: (self.bad[name] / self.total[name], self.total[name], name)), row
        parts = row['path'].split('/')[3:-1]
        return '/'.join(parts[:3 if parts[:1] == ['language'] else 2]) or 'harness', row


def nested(urls):
    """{directory: {name: value}}, which is shorter than a list of URLs."""
    out = defaultdict(dict)
    for url, value in sorted(urls.items()):
        directory = url[:url.split('?')[0].split('#')[0].rindex('/') + 1]
        out[directory][url[len(directory):]] = value
    return out


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(args):
    cases, rows, again = cases_of(args.inventory), load(args.merged), load(*args.repeats)
    totals = json.loads((args.merged / 'totals.json').read_bytes())
    # Where the runner itself died, the first result came with the repeats.
    late = {}
    for engine in ENGINES:
        late[engine] = sorted(url for url in totals['engines'][engine]['noResult'] if url in again[engine])
        rows[engine].update((url, again[engine].pop(url)) for url in late[engine])
    fixed = load(*args.corrected)['chromium']
    corrected = {url: rows['chromium'][url]['actual'][0] + row['actual'][0] for url, row in fixed.items()}
    rows['chromium'].update(fixed)
    again['chromium'] = {url: row for url, row in again['chromium'].items() if url not in fixed}
    causes, meant = Causes(args, cases, again), meant_to_fail(args.wpt)
    spoken = json.loads((ROOT / 'tools/wpt-causes.json').read_bytes())
    known = {rule['id']: rule for rule in reversed(spoken['rules'])}
    known |= {name: {'title': title, 'fix': fix} for name, (title, fix) in spoken['titles'].items()}
    known |= {f"{kind}:{rule['id']}": rule for kind, rules in (('test262', spoken['test262']), ('crash', spoken['crashes'])) for rule in rules}
    found, says, lacking = {}, defaultdict(Counter), defaultdict(Counter)
    groups, classes = {}, defaultdict(Counter)

    def add(cause, url, seen, title, where='browser'):
        rule = known.get(cause, {})
        entry = found.setdefault(cause, {'id': cause, 'title': rule.get('title', title), 'where': rule.get('where', where),
                                         'fix': rule.get('fix', ''), 'urls': {}})
        entry['urls'][url] = seen

    def count(suite, group, url):
        classes[suite][group] += 1
        groups[url] = group

    surf = rows['node'].keys() | rows['native'].keys()
    for url in sorted(surf):
        seen = letters(url, rows)
        if url in meant:
            count('sweep', 'd', url)
        elif seen[:2] in ('PP', 'P-', '-P'):
            count('sweep', 'pass' if seen[2] == 'P' else 'c' if seen[2] != '-' else 'pass alone', url)
        else:
            count('sweep', 'e' if set(seen[:2]) & {'T', 'C'} else 'a' if seen[2] == 'P' else 'b', url)
            cause, title = causes.of(url, rows)
            add(cause, url, seen, title)
            row = failed_row(url, rows)
            for text in {text for _, text, _, _ in row.get('messages', [])} or {row.get('reason') or ''}:
                says[cause][' '.join(text.split())[:120]] += 1
            if cause.startswith('api:'):
                lacking[cause].update(name.lstrip('.') for name in causes.interfaces(url, seen[2] == 'P')[cause[4:]])
            if cause == 'driver':
                lacking[cause].update({name + '()' for name in DRIVER.findall(json.dumps(row))})

    others = []

    def other(suite, about, seen):
        outcomes = {host: Counter(value[i] for value in seen.values()) for i, host in enumerate(HOSTS)}
        others.append({'suite': suite, 'urls': len(seen), 'outcomes': outcomes, **about})
        for url, value in seen.items():
            count(suite, 'pass' if value == 'PP' else 'd' if 'U' in value or url in meant
                  else 'e' if 'T' in value else 'f', url)

    if args.test262:
        receipts = [json.loads(path.read_bytes()) for path in args.test262]
        suite = Test262(receipts, args.wpt, spoken['test262'])
        # The same binaries may have run with the tools of a later commit.
        ran, swept = ([(build.get('ksEngineSha256'), build.get('hostSha256')) for build in builds] for builds in (
            [receipt['build'] for receipt in receipts], [totals['engines'][host]['build'] for host in HOSTS]))
        other('test262', {'commit': (totals['engines']['node'] if ran == swept else receipts[0])['build']['gitCommit'],
                          'tools': receipts[0]['build']['gitCommit'], 'sha256': [digest(path) for path in args.test262]},
              {url: suite.letters(url) for url in sorted(suite.rows['node'])})
        for url in sorted(suite.rows['node']):
            if groups[url] in 'ef':
                name, row = suite.of(url)
                add('test262:' + name, url, suite.letters(url), f'Test262: {name}')
                says['test262:' + name][f"{row.get('reason') or row['status']}: {row.get('observedType')}"] += 1
    reasons = {}
    for path in args.reasons:
        head, *lines = (line.split('\t') for line in path.read_text().splitlines())
        reasons |= {row['url']: row for row in (dict(zip(head, line)) for line in lines)}
    for path in args.receipts:
        data = json.loads(path.read_bytes())
        seen = defaultdict(dict)
        for row in data['rows']:
            if row.get('attempt', 1) != 1 or row['host'] in seen[row['url']]:
                raise ValueError(f"{path}: {row['url']} twice")
            seen[row['url']][row['host']] = STATES[row['status']]
        seen = {url: value['node'] + value['native'] for url, value in sorted(seen.items())}
        kind = cases[next(iter(seen))]['type']
        other(kind if kind != 'testharness' else 'jsshell', {'commit': data['commit'], 'receipts': path.name}, seen)
        for url, value in seen.items():
            if groups[url] in 'ef':
                row = reasons.get(url, {'kind': 'missing feature', 'reason': f'{kind} without a reason'})
                join = next((name for pattern, name in spoken['reasons'] if re.search(pattern, row['reason'])), None)
                where = {'test': 'test', 'loading policy': 'policy'}.get(row['kind'], 'browser')
                add(join or f"{kind}:{'-'.join(re.findall(r'[a-z]+', row['reason'].lower())[:6])}", url, value, row['reason'], where)
    for url, case in cases.items():
        if url not in groups:
            count(case['type'] if case['type'] in ('manual', 'visual', 'test262', 'wdspec', 'aamtest') else 'sweep',
                  'd' if case['type'] in ('manual', 'visual') or 'websocket-h3' in url else 'left', url)

    ranked = []
    for cause, entry in found.items():
        seen = entry.pop('urls')
        entry['count'] = len(seen)
        by = Counter(groups[url] for url in seen)
        entry['classes'] = {name: by[name] for name in 'abef' if by[name]}
        entry['chromiumPasses'] = sum(value[2:] == 'P' for value in seen.values())
        entry['oneHost'] = [sum(value[i] not in 'P-' and value[1 - i] == 'P' for value in seen.values()) for i in (0, 1)]
        entry['says'] = [text for text, _ in sorted(says[cause].items(), key=lambda item: (-item[1], item[0]))[:3] if text]
        if lacking[cause]:
            entry['lacks'] = [name for name, _ in sorted(lacking[cause].items(), key=lambda item: (-item[1], item[0]))[:12]]
        entry['urls'] = nested(seen)
        ranked.append(entry)
    ranked.sort(key=lambda entry: (not entry['id'].startswith('crash'), -entry['count'], entry['id']))

    changed = defaultdict(dict)
    repeated = {}
    for engine in ENGINES:
        both = [url for url in again[engine] if url in rows[engine]]
        pairs = {url: rows[engine][url]['actual'][0] + again[engine][url]['actual'][0] for url in both}
        for url, pair in pairs.items():
            if pair[0] != pair[1]:
                changed[url][engine] = pair
        passed = [pair for pair in pairs.values() if pair[0] == 'P']
        repeated[engine] = {'repeated': len(pairs), 'passedFirst': len(passed), 'thenNot': sum(pair[1] != 'P' for pair in passed),
                            'failedFirst': len(pairs) - len(passed), 'thenPassed': sum(pair[0] != 'P' == pair[1] for pair in pairs.values())}
    named = {url: row['actual'][0] for url, row in again['named'].items()}
    engines = {}
    for engine in ENGINES:
        about = totals['engines'][engine]
        types = defaultdict(Counter)
        for url, row in rows[engine].items():
            types[cases[url]['type']][row['actual']] += 1
        engines[engine] = {key: about[key] for key in ('args', 'build', 'commit', 'tree', 'env', 'fonts', 'images', 'runs', 'planned', 'errors')
                           if key in about}
        engines[engine] |= {'ran': len(rows[engine]), 'types': types, 'total': sum(types.values(), Counter()),
                            'unverified': sorted(url for url, row in rows[engine].items() if 'unverified' in row),
                            'late': late[engine], 'noResult': sorted(set(about['noResult']) - rows[engine].keys()),
                            'shardsLeft': len(about['shardsLeft']), 'repeats': repeated[engine]}
    summary = {'version': 1, 'manifestSha256': digest(args.inventory), 'plan': totals['plan'], 'engines': engines, 'others': others,
               'classes': classes, 'named': {'tried': len(named), 'passed': sum(value == 'P' for value in named.values())},
               'corrected': nested(corrected), 'reference': causes.reference.build, 'probe': causes.surf.build}
    args.out.mkdir(parents=True, exist_ok=True)
    strings = {directory: [''.join(value[i] for value in names.values()) for i in range(3)]
               for directory, names in nested({url: letters(url, rows) for url in cases if url in surf}).items()}

    def save(name, value, indent=None):
        text = json.dumps(value, ensure_ascii=False, sort_keys=True, indent=indent)
        (args.out / name).write_text(text + '\n')
    save('outcomes.json', strings, 0)
    save('repeats.json', nested(changed), 0)
    (args.out / 'causes.json').write_text('[\n' + ',\n'.join(json.dumps(entry, ensure_ascii=False) for entry in ranked) + '\n]\n')
    summary['sha256'] = {name: digest(args.out / name) for name in ('causes.json', 'outcomes.json', 'repeats.json')}
    save('summary.json', summary, 1)
    args.document.write_text(document(summary, ranked, groups, cases, args.top))


CLASSES = {
    'pass': 'Passes, on Chromium too where that ran',
    'a': '(a) Chromium passes and Surf fails',
    'b': '(b) Both fail',
    'c': '(c) Surf passes and Chromium fails',
    'd': '(d) Cannot pass automatically',
    'e': '(e) Surf crashes or times out',
    'f': 'Surf fails, and Chromium did not run',
    'pass alone': 'Surf passes, and Chromium gave no result',
    'left': 'Did not run'}
SUITES = {'sweep': ['sweep', 'jsshell'], 'Test262': ['test262'], 'WebDriver': ['wdspec'], 'Accessibility': ['aamtest'],
          'Manual and visual': ['manual', 'visual']}


def table(head, rows):
    numbers = [all(re.fullmatch(r'[\d,.%–()\s-]*', str(row[i])) for row in rows) for i in range(len(head))]
    lines = [head, ['---:' if number else '---' for number in numbers], *rows]
    return '\n'.join('| ' + ' | '.join(re.sub(r'<(?!br>)', '&lt;', str(cell)).replace('|', '\\|') for cell in line) + ' |'
                     for line in lines) + '\n'


def share(part, whole):
    return f'{100 * part / whole:.2f}%' if whole else '–'


def document(summary, ranked, groups, cases, top):
    n, engines = '{:,}'.format, summary['engines']
    named = {'node': 'Surf on Node', 'native': 'Surf, native', 'chromium': 'Chromium'}
    results = ('PASS', 'FAIL', 'TIMEOUT', 'CRASH', 'ERROR')
    surf, reference = engines['node'], engines['chromium']
    everything = sum(map(Counter, summary['classes'].values()), Counter())
    listed = ranked[:top]
    out = [f"""# What keeps WPT from passing

`tools/wpt-worklist.py write` makes this page from a [full sweep](wpt-shards.md#full-sweep). Do not edit it.

Surf is commit `{surf['commit']}` (tree `{surf['tree']}`) and Chromium is {reference['build']['chromium'].split()[-1]}.
Both ran the same URLs of WPT `ed5a113c`, with the same fixtures, fonts and runner image and a deadline of
{int(surf['env']['TIMEOUT']) // 1000} seconds. Each number counts exact URLs by their first attempt. A test file with one failed
assertion fails.

## Totals
""", table(['Browser', 'URLs', 'Pass', 'Share', 'Fail', 'Timeout', 'Crash', 'Error'], [
        [named[engine], n(about['ran']), n(about['total']['PASS']), share(about['total']['PASS'], about['ran']),
         *(n(about['total'][kind]) for kind in results[1:])] for engine, about in engines.items()]),
           table(['Type', 'URLs', *(f'{named[engine]}' for engine in engines)], [
               [kind, n(surf['types'][kind].total()),
                *(f"{n(about['types'][kind]['PASS'])} ({share(about['types'][kind]['PASS'], about['types'][kind].total())})"
                  for about in engines.values())] for kind in sorted(surf['types'])]),
           *([f"""Without a change to the browser, {n(summary['named']['passed'])} of the {n(summary['named']['tried'])} URLs that only the native host fails pass when its shards
get WPT's names, too. Native would then pass {n(engines['native']['total']['PASS'] + summary['named']['passed'])} ({share(engines['native']['total']['PASS'] + summary['named']['passed'], engines['native']['ran'])}).
That second run does not count in the totals. Its URLs have the cause `native-names`.
"""] if summary['named']['tried'] else []),
           *([f"""A switch of the first run kept Chromium's peer connections from finding each other. Its results for
{n(sum(map(len, summary['corrected'].values())))} URLs are from a second run without that fault. [summary.json](wpt-sweep/summary.json) has both.
"""] if summary['corrected'] else []),
           """The other suites ran apart from the sweep, and not on Chromium. Those with the commit of the sweep had its binaries.
""", table(['Suite', 'Surf', 'URLs', 'Node passes', 'Native passes'], [
               [about['suite'], f"`{about['commit'][:8]}`", n(about['urls']),
                *(f"{n(about['outcomes'][host]['P'])} ({share(about['outcomes'][host]['P'], about['urls'])})" for host in HOSTS)]
               for about in summary['others']]),
           f"""## Where every URL stands

A URL counts as passed when it passes on both hosts. Crashes and timeouts are in (e) whatever Chromium does.
""", table(['', *SUITES, 'All', 'Share'], [
               [title, *(n(sum(summary['classes'].get(part, {}).get(name, 0) for part in parts)) for parts in SUITES.values()),
                n(everything[name]), share(everything[name], len(cases))]
               for name, title in CLASSES.items() if everything[name]]
               + [['All', *(n(sum(sum(summary['classes'].get(part, {}).values()) for part in parts)) for parts in SUITES.values()),
                   n(len(cases)), '100.00%']]),
           f"""## Worklist

{n(len(ranked))} causes hold back {n(sum(entry['count'] for entry in ranked))} URLs. Crashes come first, and then the causes with the most URLs.
These {len(listed)} hold back {n(sum(entry['count'] for entry in listed))}. Each URL has one cause, which is what to fix first. There may be
another one behind it, so a count is the most that a fix can unlock.

The place of a cause is the browser, the shard `plan`, the test `runner`, the loading `policy`, or the `test`
itself, or the `build`, which left a module out. In brackets is how many of (e) pass on Chromium. One host counts the
URLs that only Node or only native fails. An entry with a dash did not run on Chromium.
""", table(['', 'Cause', 'Place', 'URLs', '(a) Chromium passes', '(b) Both fail', '(e) Crash or timeout', 'One host', 'First step'], [
               [i + 1, f"{entry['title']}<br>`{entry['id']}`", entry['where'], n(entry['count']),
                *([n(entry['classes'].get('a', 0)), n(entry['classes'].get('b', 0))] if entry['classes'].keys() != {'f'} else ['–', '–']),
                n(entry['classes'].get('e', 0)) + (f' ({n(late)})' if (late := entry['chromiumPasses'] - entry['classes'].get('a', 0)) else ''),
                n(sum(entry['oneHost'])) if any(entry['oneHost']) else '–',
                step(entry)] for i, entry in enumerate(listed)])]
    alone = Counter(re.match(r'/(?:[^/?]+/){1,2}', url)[0] for url, group in groups.items() if group == 'c')
    out += [f"""## Surf passes and Chromium fails

{n(everything['c'])} URLs, most of them here. Some want what this Chromium does not turn on.
""", table(['Directory', 'URLs'], [[f'`{name}`', n(count)] for name, count in sorted(alone.items(), key=lambda item: (-item[1], item[0]))[:15]])]
    barred = Counter()
    for url, group in groups.items():
        if group == 'd':
            kind = cases[url]['type']
            barred['A person has to look at the result' if kind in ('manual', 'visual') else 'The fixtures have no HTTP/3' if 'h3' in url
                   else 'Test262 files that the adapter left out at that build' if kind == 'test262' and not url.startswith('/infra')
                   else 'The platform under test is not Linux' if kind == 'aamtest' else "WPT's own runner tests, which fail on purpose"] += 1
    out += [f"""## Cannot pass automatically
""", table(['Reason', 'URLs'], [[name, n(count)] for name, count in barred.most_common()])]
    repeats = {engine: about['repeats'] for engine, about in engines.items()}
    if any(about['repeated'] for about in repeats.values()):
        out += ["""## How steady the results are

A second run with the same binaries repeated what had failed on any of the three, and one of twenty of the
others. It changes no first attempt. What failed once and then passed on each host has the cause `flaky`.
""", table(['Browser', 'Passed first', 'Then not', 'Share', 'Failed first', 'Then passed', 'Share'], [
            [named[engine], n(about['passedFirst']), n(about['thenNot']), share(about['thenNot'], about['passedFirst']),
             n(about['failedFirst']), n(about['thenPassed']), share(about['thenPassed'], about['failedFirst'])]
            for engine, about in repeats.items()])]
    out += ["""## The files

| File | Contents |
| --- | --- |
| [causes.json](wpt-sweep/causes.json) | All causes with their URLs, and what came of each on Node, native and Chromium: pass, fail, timeout, crash, error |
| [outcomes.json](wpt-sweep/outcomes.json) | The same letters for every URL, per directory in the order of the sorted URLs of the manifest |
| [repeats.json](wpt-sweep/repeats.json) | The URLs for which a repeat gave something else |
| [summary.json](wpt-sweep/summary.json) | Totals, builds, runs, fonts, images and the flags of Chromium |

```sh
python3 tools/wpt-worklist.py urls driver
python3 tools/wpt-worklist.py outcomes out/MANIFEST.json /css/css-grid/
```
"""]
    return '\n'.join(out)


def step(entry):
    """What to do first, also for a cause that nobody wrote about."""
    lacks = ', '.join(f'`{name}`' for name in entry.get('lacks', [])[:4])
    if entry['fix']:
        return entry['fix'] + (f' Most wanted: {lacks}.' if lacks else '')
    if lacks:
        return 'Add ' + lacks
    if entry['id'].startswith('css:'):
        return 'Parse it, and give it its effect'
    return 'Several causes: look through its URLs'


def urls(args):
    for line in (SWEEP / 'causes.json').read_text().split('\n'):
        entry = json.loads(line.rstrip(',')) if line.startswith('{') else {}
        if entry.get('id') == args.cause:
            found = {directory + name: seen for directory, names in entry['urls'].items() for name, seen in names.items()}
            print(json.dumps([*found]) if args.json else '\n'.join(f'{seen} {url}' for url, seen in found.items()))


def outcomes(args):
    strings = json.loads((SWEEP / 'outcomes.json').read_bytes())
    names = defaultdict(list)
    for url, case in cases_of(args.inventory).items():
        names[url[:url.split('?')[0].split('#')[0].rindex('/') + 1]].append(url)
    for directory in sorted(strings):
        for url, seen in zip(sorted(names[directory]), zip(*strings[directory])):
            if url.startswith(args.prefix):
                print(''.join(seen), url)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = parser.add_subparsers(dest='action', required=True)
    for name, call in (('features', features), ('explore', explore), ('write', write)):
        sub = actions.add_parser(name)
        sub.set_defaults(call=call)
        sub.add_argument('inventory', type=Path)
        sub.add_argument('merged', type=Path)
        sub.add_argument('wpt', type=Path)
        if name != 'features':
            sub.add_argument('--probe', type=Path, required=True)
            sub.add_argument('--reference', type=Path, required=True)
            sub.add_argument('--features', type=Path, required=True)
            sub.add_argument('--repeats', type=Path, nargs='*', default=[], help='merged repeats of the same build')
        if name == 'explore':
            sub.add_argument('--least', type=int, default=1)
            sub.add_argument('--show', type=int, default=3)
            sub.add_argument('--only', default='')
        if name == 'write':
            sub.add_argument('--test262', type=Path, nargs=2, metavar=('NODE', 'NATIVE'), help='full Test262 receipts of one build')
            sub.add_argument('--receipts', type=Path, nargs='*', default=[], help='committed receipts of the other suites')
            sub.add_argument('--reasons', type=Path, nargs='*', default=[], help='tables of why those failed')
            sub.add_argument('--corrected', type=Path, nargs='*', default=[],
                             help='merged results that Chromium gave after a fault in its setup was found')
            sub.add_argument('--top', type=int, default=100)
            sub.add_argument('--out', type=Path, default=SWEEP)
            sub.add_argument('--document', type=Path, default=ROOT / 'docs/wpt-worklist.md')
    sub = actions.add_parser('urls', help='the URLs of a cause')
    sub.set_defaults(call=urls)
    sub.add_argument('--json', action='store_true', help='as the sweep takes them')
    sub.add_argument('cause')
    sub = actions.add_parser('outcomes', help='what came of each URL on Node, native and Chromium')
    sub.set_defaults(call=outcomes)
    sub.add_argument('inventory', type=Path)
    sub.add_argument('prefix', nargs='?', default='/')
    args = parser.parse_args()
    args.call(args)


if __name__ == '__main__':
    main()
