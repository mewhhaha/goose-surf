# Checking compiled DOM calls

Run the step and WebIDL checks on both hosts. A step counts a trip out of
the fast loop or through the outer dispatcher. It has no fixed CPU cost.
A zero-step read can still regress. The instruction check therefore uses
work per **call** even when the number of steps stays the same.

```sh
export KITESURF_TEST_DEPS="$PWD/examples"
for host in '' out/ks-serve; do
  KS_HOST="$host" node test/html-dom-idl.mjs
  VERBOSE=1 KS_HOST="$host" node test/dom-call-steps.mjs
done
python3 -B test/dom-call-work.py out
```

The Python test uses synthetic counts to check the comparison and failure
paths. Passing an output directory also runs the twelve expressions on
the engine without measuring them. Neither requires hardware counters.

## Paired instruction check

Use two clean checkouts and the same compiler, build flags, CPU and kernel.
Build each with `KS_ENGINE_BACKEND=static bash build.sh --browser`. Keep
each engine with its own assets. Record both SHAs, toolchain versions and
`perf version` with the results. On a Linux host with hardware counters,
run the candidate's script for **both** builds. For example, from the
candidate checkout with the baseline in ../base, pin to an available CPU.

```sh
taskset -c 2 python3 tools/count-script-work.py ../base/out out \
  --dom --times 4000 --repeat 5 --max-ratio 1.10 --json dom-work.json
```

The 10% limit is an example. First repeat with the same build twice to
estimate noise. Exit 1 means at least one median paired ratio exceeded
the limit. Invalid measurements, including inaccessible counters, exit 2.
Without a limit the command reports only. Repeat a suspect call at twice
the length with `--call 'x = d.readyState'` in place of `--dom`.

Each process loads the page and warms the call with 20 runs of 20.
Within a round, subtract user instructions at N from those at 2N and
divide by N. JSON totals are indexed by round, build, then [N, 2N].
The table gives median slopes per build and the median of within-round
candidate/base ratios. Compare the raw pairs for drift. The slope includes
the loop, allocation, GC and any other length-dependent work. Look at
`x = i` for common loop changes. An increase across all cases suggests
looking beyond the DOM. Check real workloads before claiming a speedup.

## Historical instruction counts

[PR #591](https://github.com/mewhhaha/goose-surf/pull/591) reports the
following instructions per call. These are historical observations at
94fe1818 relative to before #527, not portable budgets.

| Call | Before #527 | #591 | Difference |
| --- | ---: | ---: | ---: |
| document | 266 | 266 | 0 |
| createElement('p') | 6,857 | 6,733 | −124 |
| createTextNode('t') | 31,665 | 27,070 | −4,595 |
| window | 7,189 | 7,369 | +180 |
| location.href | 9,412 | 12,047 | +2,635 |
| document.readyState | 10,681 | 13,122 | +2,441 |
| customElements | 271 | 7,399 | +7,128 |
| focus() | 3,695 | 8,665 | +4,970 |

## Local receiver timings

[PR #597](https://github.com/mewhhaha/goose-surf/pull/597) selects direct
local getters and avoids packing arguments for focus. The [comparison
script](https://github.com/mewhhaha/goose-surf/blob/57bf6a93757aff8e7a2c89c4c8ff66f5613c9109/.github/workflows/browser-regressions.yml#L3395-L3436)
built both versions on one runner, alternated their order for seven pairs,
and started a fresh engine for each sample. Each compiled loop warmed up
with 30 runs of 30 before timing 30,000 calls using performance.now().
The runner denied hardware counters.

[Median elapsed time in milliseconds](https://github.com/mewhhaha/goose-surf/actions/runs/53275951697/job/164987517595)
and median of the seven paired time ratios, with w and d bound before the loop.

| Expression | 183c8dc1 | 57bf6a93 | New / old |
| --- | ---: | ---: | ---: |
| focus() | 17.5 | 4.6 | 0.263 |
| w.focus() | 12.7 | 5.0 | 0.386 |
| d.readyState | 27.3 | 18.1 | 0.659 |
| location.href | 26.1 | 19.7 | 0.753 |
| customElements | 13.0 | 10.2 | 0.785 |
| d.hasFocus() | 23.0 | 23.0 | 1.000 |
| d.createElement('p') | 6.3 | 6.3 | 1.016 |

The longer document control ran 1,500,000 reads in 15.5 and 15.4 ms.
The first, [shorter run](https://github.com/mewhhaha/goose-surf/actions/runs/53275578250/job/164986108959)
took only four or five timer ticks for document. The two runs agreed
on the direction of the getter and focus improvements. The getters
still took about three steps for readyState and five for location.href.
Repeated focus measures the already-focused case. These timings do not
predict a whole-page speedup or the cost of dispatching focus events.

For future profiling, compare input.checked against other form reads,
and style against classList. Keep receiver validation and shared JIT
entry costs separate.
