#!/usr/bin/env python3
"""merge.py DIR branch...: merges branches one after another into the checkout DIR.

Conflicts in the CI file are solved step by step: a new step goes behind the step it stood behind in its
own branch. A conflict in any other file is reported and that branch is left out. Add what the run needs
to RULES: (branch, file) -> function from the text with conflict marks to the solved text.
A merge without a conflict can still be wrong: run unique.py, build, and look for "cannot initialize" in
the build log, because the build ends with 0 when the page's own script is broken."""
import re, subprocess, sys
D = sys.argv[1]
CI = '.github/workflows/browser-regressions.yml'
RULES = {}

def git(*a, check=True):
    r = subprocess.run(['git', '-C', D, *a], capture_output=True, text=True)
    if check and r.returncode: raise SystemExit(f'{a}: {r.stderr}')
    return r.stdout

def steps(text): return re.split(r'(?m)^(?=      - )', text)

def merge_ci(branch):
    base = git('merge-base', 'HEAD', branch).strip()
    old, new, ours = (steps(git('show', f'{r}:{CI}')) for r in (base, branch, 'HEAD'))
    was = {s.rstrip() for s in old}
    if was - {s.rstrip() for s in new}: raise SystemExit(f'{branch} changes CI steps: merge it by hand')
    for i, step in enumerate(new):
        if step.rstrip() in was: continue
        prev = new[i - 1]
        at = max((n for n, s in enumerate(ours) if s.rstrip() == prev.rstrip()), default=None)
        if at is None: at = max((n for n, s in enumerate(ours) if s.split('\n')[0] == prev.split('\n')[0]), default=None)
        if at is None: raise SystemExit(f'{branch}: no place for {step[:60]!r}')
        if ours[at].endswith('\n\n') and not step.endswith('\n\n'): step = step.rstrip('\n') + '\n\n'
        ours.insert(at + 1, step)
    open(f'{D}/{CI}', 'w').write(''.join(ours))

for branch in sys.argv[2:]:
    git('merge', '-q', '--no-edit', '--no-commit', branch, check=False)
    left = []
    for f in git('diff', '--name-only', '--diff-filter=U').split():
        if f == CI: merge_ci(branch)
        elif (branch, f) in RULES:
            s = RULES[branch, f](open(f'{D}/{f}').read())
            assert '<<<<<<<' not in s
            open(f'{D}/{f}', 'w').write(s)
        else: left.append(f); continue
        git('add', f)
    if left: print('CONFLICT', branch, left); git('merge', '--abort'); continue
    git('commit', '-q', '-m', f'Merge {branch}', check=False)
    print('ok', branch)
