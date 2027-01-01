#!/usr/bin/env python3
"""Turn a sweep into a worklist: what keeps the tests from passing, most URLs first.

    features INVENTORY MERGED WPT > FEATURES.json
    write    INVENTORY MERGED WPT --probe SURF.json --reference CHROMIUM.json --features WEB_FEATURES.json --out DIR

MERGED is what tools/wpt-sweep.py merge wrote. tools/wpt-probe.mjs answers FEATURES.json, and
`wpt web-features-manifest` maps tests to the features of web-platform-dx.

Each URL that Surf does not pass gets one cause, the first of: a crash, a command that the test
driver lacks, a rule of tools/wpt-causes.json, an interface that the browser lacks, CSS that it
does not parse, and else the feature with the kind of the failure. A cause says what to fix
first. Another one may show up behind it.
"""

import argparse
from collections import Counter, defaultdict
import functools
import json
from pathlib import Path
import re
import sys
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).resolve().parents[1]
ENGINES = ('node', 'native', 'chromium')
BAD = ('CRASH', 'TIMEOUT')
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
            target = urlsplit(urljoin(path, link))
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


def load(merged):
    rows = {}
    for engine in ENGINES:
        rows[engine] = {row['url']: row for row in map(json.loads, (merged / f'{engine}.jsonl').read_text().splitlines())}
    return rows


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
                  if any(rows[host].get(url, {}).get('actual', 'PASS') != 'PASS' for host in ('node', 'native')))


def features(args):
    cases, rows, sources = cases_of(args.inventory), load(args.merged), Sources(args.wpt)
    declarations, selectors, rules = set(), set(), set()
    for url in failing(rows):
        for path, text in sources.all(cases[url]['source']):
            found = css_of(path, text)
            declarations |= found[0]
            selectors |= found[1]
            rules |= found[2]
        for host in ('node', 'native'):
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


class Causes:
    def __init__(self, args, cases):
        self.cases, self.sources = cases, Sources(args.wpt)
        self.surf, self.reference = Missing(args.probe), Missing(args.reference)
        self.features = defaultdict(list)
        data = json.loads(args.features.read_bytes())['data']
        for feature in sorted(data, key=lambda name: (len(data[name]), name)):
            for url in data[feature]:
                self.features[url].append(feature)
        self.rules = [(rule, *(re.compile(rule.get(key, ''), re.S) for key in ('url', 'says', 'source')))
                      for rule in json.loads((ROOT / 'tools/wpt-causes.json').read_bytes())]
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
        if any(rows[host].get(url, {}).get('actual') == 'CRASH' for host in ('node', 'native')):
            return 'crash', 'The host process dies'
        only = {host for host in ('node', 'native') if rows[host].get(url, {}).get('actual', 'PASS') != 'PASS'}
        letters = ''.join(rows[engine].get(url, {}).get('actual', '-')[0] for engine in ENGINES)
        for rule, place, text, source in self.rules:
            if (place.search(url) and text.search(everything) and ('hosts' not in rule or only == {rule['hosts']})
                    and re.match(rule.get('outcomes', ''), letters)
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
    return next(rows[host][url] for host in ('node', 'native') if rows[host].get(url, {}).get('actual', 'PASS') != 'PASS')


def explore(args):
    """Print the causes, for the person who writes tools/wpt-causes.json."""
    cases, rows = cases_of(args.inventory), load(args.merged)
    causes = Causes(args, cases)
    found = defaultdict(list)
    for url in failing(rows):
        cause, title = causes.of(url, rows)
        found[cause].append((url, ''.join(rows[engine].get(url, {}).get('actual', '-')[0] for engine in ENGINES)))
    for cause, urls in sorted(found.items(), key=lambda item: (-len(item[1]), item[0])):
        good = sum(letters[2] == 'P' for _, letters in urls)
        if len(urls) >= args.least and re.search(args.only, cause):
            print(f'{len(urls):5} {good:5}  {cause}')
            for url, letters in urls[::max(1, len(urls) // args.show)][:args.show] if args.show else ():
                row = failed_row(url, rows)
                print('       ', letters, url, '|', (row.get('reason') or '')[:100].replace('\n', ' '),
                      '|', '; '.join(f'{n}x {text[:110]}' for _, text, n, _ in row.get('messages', [])[:2]).replace('\n', ' '))


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    actions = parser.add_subparsers(dest='action', required=True)
    for name, call in (('features', features), ('explore', explore)):
        sub = actions.add_parser(name)
        sub.set_defaults(call=call)
        sub.add_argument('inventory', type=Path)
        sub.add_argument('merged', type=Path)
        sub.add_argument('wpt', type=Path)
        if name != 'features':
            sub.add_argument('--probe', type=Path, required=True)
            sub.add_argument('--reference', type=Path, required=True)
            sub.add_argument('--features', type=Path, required=True)
        if name == 'explore':
            sub.add_argument('--least', type=int, default=1)
            sub.add_argument('--show', type=int, default=3)
            sub.add_argument('--only', default='')
    args = parser.parse_args()
    args.call(args)


if __name__ == '__main__':
    main()
