# Brief: fix one finding

Goose Surf is a small headless browser that speaks CDP, with its own engine and JavaScript VM
written in Goose. Each finding in this folder becomes one pull request to upstream. You start from
branch `bfw/p3-base`, which is exactly `main` at the start of this run, unless your task names another
one, and fix what you are given. The profiling tools and repros are on `bfw/p3-kit` and on the
`bfw/p3-find-*` branches: check them out in a second worktree and never merge them into your branch.

## Do

1. Read the finding in `findings.json`, its repro, and the code around it. Measure before you change
   anything. The proposed fix is a proposal: check its cause and take a better way if you see one.
2. Make the smallest change that removes the cost and keeps every result the same. No side trips.
   Match the style of the code around it, and explain in a comment only what the code can't say.
3. Think of what the shortcut could get wrong (order, nesting, shadow trees, frames, changes in the
   middle, empty and huge input, a collection in the middle, a second use of a cache) and compare old
   and new on it, with random input where the code matches, walks, sorts, lays out or parses. Compare
   pixels too when painting or layout is touched.
4. Add a test for the behaviour that the change puts at risk, and for the growth if it can be checked
   without a stopwatch or with a very generous limit. Put it in a new file of its own in `test/`,
   and add it to CI as its own step beside the step it is most related to, never at the end of the
   file and never in one of the long single-line lists: other pull requests are open at the same
   time, and must not conflict with yours. Put new functions and imports beside related ones for the
   same reason, and give them names that say what they are for.
5. Check: your test fails without the change and passes with it on both hosts; all checks of
   `test/playwright-features.mjs` on the native host give the same results as the base (some fail
   there already, so run the base too); the related Web Platform Tests, test262 or `tools/*` checks
   if there are any; `tools/bench-browser.mjs` for `dom`, `cards` and `children` shows no loss.
   Then run the `verify` skill if there is one, and read your whole diff once as the maintainer.

If the gain does not survive, or a correct fix is much larger than the finding says, stop and say
so with numbers. That is a good result as well. If the fix is large but worth it, do it, in commits
that can be reviewed one by one.

## Watch out

- `ks-serve` starts `out/ks-engine` from the current folder unless you pass `--engine` and
  `--assets`. Check `/proc/PID/exe` when you compare builds.
- Measure alone on the machine, median of five or more.
- Never skip or weaken a test. The repository is public: no private data, no model names apart from
  the usual attribution trailer.

- The build ends with 0 even when the page's own script is broken. Look for "cannot initialize" in its log.
- `test/playwright-features.mjs` has about 850 checks, many of them loaded from other files. `*-contracts.mjs`
  run directly test nothing.
- A change to layout or style also needs `tools/perf/check/layouts.mjs` and `layouts-vertical.mjs` with a few thousand
  seeds, base against yours against Chromium. In the last run they found faults that every test had missed.
- A test must not depend on how fast the machine is, nor on luck: run it fifty times, also beside other work.
- New numbers of native functions can clash with other branches without a merge conflict. Use the range your task gives you.
- Measure small pages as well. The worst regressions of the last run were 2 ms on pages with 25 to 400 elements.

## Deliver

One commit (or a few, if they are easier to review apart) on the branch you were given, pushed there
and nowhere else. Do not force-push, open pull requests or start other sessions.

Then send a message with `send_message` to the session that your task names, with: the commit; the
numbers before, after and in Chromium; and the pull request's title and description, ready to use.
Title: what gets better, in plain words. Description: the problem with a small example, the cause,
the change, before and after numbers next to Chromium, and what was checked, honestly including what
was not. Below that, for me only: doubts, what is still slow, and files that might conflict with
other fixes. Something that could be a security problem goes into the message only, never into a file, commit or branch.
