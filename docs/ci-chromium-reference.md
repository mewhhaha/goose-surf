# Cached Chromium reference reports

The [December 20 hosted run](https://github.com/mewhhaha/goose-surf/actions/runs/50624092961) spent roughly 58 seconds in the pinned Chromium WPT replay, 175 seconds building Goose, and more than three minutes in several runtime benchmarks. This change targets only the repeated Chromium replay. Its warm speedup depends on exact cache hits; it does not reuse performance data, screenshots, executables, or output from Goose.

- The identity includes the ordered case selection, browser version and binary checksum, WPT and Kitesurf commits, runner image and architecture, installed package versions, listed fonts, Node, harness sources and configuration.
- Only a full, manifest-verified Chromium result from the default branch can seed a cache entry. The default-branch workflow seeds on relevant input changes, or can be run manually. There are no prefix restores. A miss or invalid entry results in live tests.
- Timeouts, crashes, incomplete test files and non-FAIL subtest errors always run fresh. The job reports the seed run and exact reused and rerun counts. The fresh Node and native results still compare against the combined Chromium report.
- Live browser contracts, layout image comparisons, and all timings still run on the runner. This ensures calibrated checks and benchmarks are not silently replaced by older results.

The helper self-test checks exact hits, missing/malformed reports, changed keys, PR-like no-restore behavior, and mandatory reruns of unstable cases. To test a warm path end to end, use a default-branch seed and rerun an unchanged branch on the same runner image and reference key; compare the logged Chromium case counts and verify the full Goose output.

On the default branch the `chromium` job hands a new reference to the final `browser` job, which saves it after the three complete reports have passed their comparison.

## One set of jobs for pull requests and main

Pull requests and updates of main share the build and divide the checks among `contracts`, `layout`, `rendering` and `scripts`. The final `browser` job requires all of them. A new check needs its step in `serial` and its name in one of these four jobs. Runs started by hand, forks and Dependabot use the single `serial` runner, and so does everything when the repository variable `GOOSE_SURF_SERIAL_BROWSER` is `1`.

## Keep exploratory benchmarks off the merge path

The five longer runtime diagnostics now run on selected main updates, in the
`benchmarks` job on a runner of their own, or via
`runtime_benchmarks` on workflow dispatch. Every pull request still runs
engine collection guards, both Goose hosts, Chromium correctness checks,
the 387 decoration references, and the pixel-exact retained redraw checks.
Performance results always come from live matched runs when requested. The
separate Browser AOT build probe is not part of merge-gating correctness CI.
