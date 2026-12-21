# Issue 90 — live frame deadlines

[Run 50703694314](https://github.com/mewhhaha/goose-surf/actions/runs/50703694314)
used one four-CPU Xeon 6975P-C runner and eight balanced blocks. Each of
32 fresh browser processes used the same 180-callback stream. The lowercase
arms are ordinary builds and capitals include fixed-size timestamp buffers.

- a/A used main `7f39cf82bfb7c6819284ff761f0dbe02c98c943d`.
- b/B used `fbc0026dea46758b5636c0ee25ce0b470eabec9f` on that main. Only
  the two reviewed files from #170 at `b7d27f3e3271de02eacd3135d4ba005ea0671479`
  changed. Both diffs have stable patch ID `124fd0173002e4fb6bd8ce07db947d4c082eb1f3`.
- [Measurement source](https://github.com/mewhhaha/goose-surf/tree/b5ef0952112aa43858fe70be471813906c4b4645/tools/split90)
  generated identical probes for both builds in disposable worktrees. It left
  the page code, ACK path, sandbox and original stream function intact.
  The benchmark SHA256 is `fae4671318276fbe703845d1ee2ec8a86fcca62bf37d8574fc5792a0f1eb8fd3`.

## Reproduce the analysis

Download [frame-boundaries-90](https://github.com/mewhhaha/goose-surf/actions/runs/50703694314/artifacts/17397731580)
while retained. Its ZIP SHA256 is `877c50a1d94f5527eb47f2496cbf73931763c6d2087bd7f6a326256213e8daa6`.

```sh
gh run download 50703694314 -n frame-boundaries-90 -D out/split90
python3 tools/split90/report.py out/split90
```

The script writes frames.csv and gaps.csv alongside the raw logs. Event
durations use microseconds. Match each decoded advancing counter to the
outbound message and ACK in order, to the screenshot by ID and to its page
timer by due time and timer ID. Verify the host received the exact idle
interval and sent the wake tick for that timer. Recompute every p95 and
check that signed changes in stage duration plus the deadline interval sum
to each client gap. Summing independent percentiles would lose this pairing.

## Observations

All processes delivered 179 or 180 distinct images at about 60 fps. In
29 processes the last delivered counter was 179 and in three it was 180.
Node and native matched all 180 sampled RGB and CSSOM states. Both clean
builds on both hosts passed screencast, castLifecycle, castViewport,
frameClock, motionTiming and motionSeek, including slow and stale ACKs,
static suppression, closure and navigation.

| Median across processes | Main | With #170 |
| --- | ---: | ---: |
| Clean images/s | 60.045 | 60.051 |
| Clean CPU ms/image | 4.590 | 4.128 |
| Clean browser PSS KiB after capture | 31,727.5 | 31,716 |
| Clean client p50 / p95 gap ms | 16.754 / 17.869 | 16.649 / 17.936 |
| Traced page timer deadline p95 gap ms | 17.000 | 18.000 |
| Traced engine tick received p95 gap ms | 17.786 | 17.878 |
| Traced settled frame ready p95 gap ms | 17.781 | 17.926 |
| Traced encode complete p95 gap ms | 17.780 | 17.926 |
| Traced WebSocket enqueue p95 gap ms | 17.808 | 17.949 |
| Traced client p95 gap ms | 17.814 | 17.939 |

The clean p95 increased in five of eight pairs, with a paired median change
of +0.071 ms. The traced figure was +0.069 ms in paired medians. A post-run
replay of the timestamp writes cost 0.78 / 0.82 µs per image. This excludes
code layout and process noise. Compared with clean controls, median paired
CPU changes were +0.045 / −0.024 ms per image and paired p95 changes were
−0.080 / +0.033 ms. The exact size of the patch penalty is uncertain.

All 2,866 traced images and 2,850 adjacent gaps matched. For the nine
longest client gaps per process, the largest contribution above 16.667 ms
came from deadline spacing and wake delivery in 70/72 main and 71/72
candidate gaps. Their **mean signed contributions** in ms were as follows.

| Component | Main | With #170 |
| --- | ---: | ---: |
| Page timer spacing above 60 Hz | +0.542 | +0.986 |
| Change in delay from due to engine tick receipt | +0.653 | +0.563 |
| Change in engine work through encoding | +0.087 | +0.092 |
| Change in outbound time through client receipt | +0.060 | +0.025 |

The next capture was already armed at least 4.457 / 4.886 ms before the
deadline. Client arrival to host ACK receipt had p95 0.378 / 0.360 ms.
The host poll overshot its requested relative sleep by p95 0.164 / 0.169 ms.
The time from page due to engine tick receipt had p95 2.256 / 2.258 ms.
Those nearly equal delays do not explain the change in deadline spacing.

The candidate had 74/1,425 consecutive scheduled deadlines 18 ms apart
versus 28/1,425 on main, more in seven of eight pairs. Of those, 47 and
15 respectively landed in the client tail. In candidate block 1, frames
48 and 49 scheduled their timers 16.573 ms apart with delays 13 and 14 ms.
Their page deadlines were 18 ms apart, engine wakes 18.530 ms apart, encodes
18.489 ms apart and arrivals 18.527 ms apart. The remaining integer idle
interval also introduces variable delay in both builds. This measurement
does not predict the effect of changing a running schedule.

## One design to test, pending review

`src/web/5-window.js` maintains a fractional rAF deadline but rounds its
remaining delay. `src/es_lib2.goose` adds the rounded delay to the separately
sampled integer base from `src/ks_engine.goose`, which is floor(page time)
plus one millisecond. A different callback duration can change both roundings.
Every observed successor was installed inside its predecessor and requested
at least 10 ms, so a missed-frame recovery clamp cannot account for these
15 and 18 ms deadline intervals.

For the internal frame timer alone, carry the existing absolute target into
the ordinary engine timer queue in page-clock units. Convert the document
origin and target together, rounding **up once** to an integer deadline.
Keep the current minimum future delay and overdue handling. Keep the
ordinary path for uncertain clock domains or replaced timer functions.
Preserve all other timer semantics, ordering, cancellation, render blocking,
callback timestamps and one outstanding capture. Leave the host wake,
40 ms fallback, ACK and static backoff paths unchanged. A different phase
can move paint or ACK work across a wake, so improved delivery requires a
fresh controlled test.

Before any rollout, sweep document origins and timer installation phases
across a millisecond boundary, checking that on-time 60 Hz successors
use only 16 and 17 ms spacings and never run before their target. Test late
callbacks, a busy task queue, ordinary timers with the same deadline,
cancellation, navigation, hidden and blocked frames, pause, reverse and seek.
Repeat the exact sampled and ACK controls above plus the matched live run
with uninstrumented browsers and the existing stock references. Reject lost
work, changed clocks, worse tails, or a material CPU or memory regression.
No scheduler change was made. Refs #90.
