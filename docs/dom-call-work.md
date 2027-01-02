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

## Where to look next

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

- Measure the local receiver path first. Compare `x = location` with
  `x = location.href` and `x = d.readyState` with other Document getters.
  Try a direct local getter after the identity check, keeping the foreign
  and inert document paths. Preserve the per-window customElements getter.
- Repeated focus mostly hits the already-focused return. Compare bare
  and explicit calls before specializing the zero-argument wrapper to
  avoid rest arguments and apply. Check focus changes and reentrant blur
  separately. A large delta alone says nothing about call frequency.
- Compare input.checked against other form reads, and style against
  classList. Profile receiver validation and shared JIT entry separately.
  Retain brand checks, borrowed receivers, frame navigation and the tests
  with replaced built-ins. These are proposed experiments.
