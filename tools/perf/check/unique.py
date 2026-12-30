# unique.py DIR: native functions that got the same number in different branches. Git merges those without a word.
# Main shares some on purpose: compare with main.
import collections, glob, re, sys
seen = collections.defaultdict(set)
for f in glob.glob(sys.argv[1] + '/src/*.goose'):
    for m in re.finditer(r'_fn\(es, [^"]*"([^"]+)", (\d{3,4})\b', open(f).read()): seen[m[2]].add(m[1])
print({k: v for k, v in seen.items() if len(v) > 1} or 'all different')
