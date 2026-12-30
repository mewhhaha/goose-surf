# Brief: profile one area

Goose Surf is a small headless browser that speaks CDP, with its own engine and JavaScript VM
written in Goose. This branch, `bfw/p3-kit`, is `main` (the commit `bfw/p3-base`) plus six profiling tools
in `tools/perf/` and everything the first two runs found. You get one area of use. Find what is slow
there, with proof. You fix nothing: two later rounds make one pull request per problem from your
findings, so each must stand alone and be small enough to review.

## Do

1. Read `tools/perf/README.md`, the README of the tools you use, and `tools/perf/findings/*/findings.json`
   for your area. Most of those are fixed and merged. Do not report a fixed one again unless it is slow
   again; the ones still open are leads for you, named in your task.
   Read [OPEN.md](OPEN.md) too. Build: `npm ci --prefix examples`, then `bash build.sh --browser`.
   Chromium is `/opt/pw-browsers/chromium`.
2. Make 6 to 12 realistic pages or scripts for your area, like what people really load and automate.
   Prefer real open source packages from npm over synthetic loops: the first two runs took the easy
   synthetic cases. Never commit anything copied from a real site. Time them next to Chromium first:
   that decides where to look.
3. Profile what is slow, from the outside in: `render` or `host` for the step, `native` or `js` for
   the function, `memory` for growth and pauses, `scaling` for a single operation. Follow each big
   cost to a line in the source. "Self time is spread out" is a result as well: say what drives it.
4. Prove the cause with a throwaway change that removes the cost, and note the gain. Do not keep,
   polish or push such a change, but describe it well enough that somebody can make it properly.
5. For an open finding whose fix is large, do the design work: say what has to change, in which
   order, what can go wrong, and what the smallest first step is that already helps.

Rank by what users would notice: time lost × how common it is. A page that takes 300 ms instead of 30
matters more than a ratio of 100 on something that takes 0.01 ms. Being slower than Chromium is not
required: waste is waste. Do not talk yourself out of a hard one: big problems with large fixes
belong on the list too, with their size stated honestly. A crash, a hang or a wrong result that you
meet on the way belongs on the list as well.

## Do not get fooled

- Confirm every number in the ordinary build, alone on the machine, median of five or more.
- `ks-serve` starts `out/ks-engine` from the current folder unless told otherwise. Check
  `/proc/PID/exe` when you compare builds.
- Use a doctype unless you mean to measure pages without one.
- Try three sizes before you call something quadratic.
- Goose Surf is meant for trusted local pages. That it loads nothing from the public internet is the
  author's decision, not a finding.

## Deliver

`tools/perf/findings/<area>/` as described in [README.md](README.md): `findings.json`, `dropped.md`
and small repros. If the folder exists from the first run, put yours in `<area>2/`. Aim for the ten
that matter most, fewer if there are fewer. Change nothing outside that folder. The repository is
public: no private data, no model names. Commit and push only to the branch you were given. Do not
force-push, open pull requests or start other sessions. Take about an hour; push what you have by
then.

Then send a message with `send_message` to the session that your task names: the commit, every finding
in one line each with its numbers, files and how sure the cause is, which findings share a cause or a
file, what surprised you, and what you did not get to. If you get blocked, send that.
