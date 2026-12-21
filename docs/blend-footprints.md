# Screen and multiply repaint experiment for #91

**Keep the existing renderer.** The candidate reduced mean effects paint by
0.014 ms and 0.008 ms in two paired runs. Node process-tree PSS increased
by a median 2,693 KiB and 2,449 KiB across paired effects trials. Native mask
p90 also increased slightly by paired median on both runners. The measurements
do not establish a cause for those changes. The small paint gain does not
justify shipping with that uncertainty.

The [base](https://github.com/mewhhaha/goose-surf/commit/25e98c464894a6f84b0990b2558534789c1b318c)
and [candidate](https://github.com/mewhhaha/goose-surf/commit/a032842478976a65178e012cbfd74e4d989c1a48)
ran together on [runner 1](https://github.com/mewhhaha/goose-surf/actions/runs/50728888273/attempts/1)
and [runner 2](https://github.com/mewhhaha/goose-surf/actions/runs/50728888273/attempts/2).
The [experiment workflow](https://github.com/mewhhaha/goose-surf/blob/efec67eedf32db7a0fbdd70980f58bb13bee51a7/.github/workflows/paint-91.yml)
verified the code revisions. Corresponding engine and host hashes matched
across runners. All arrows show base → candidate, with times in milliseconds.

## What changed

The transformed-layer renderer already marks uniform and transparent 2 × 2
sample areas. For screen and multiply over an opaque destination, the candidate
reads one source color for a uniform footprint and skips transparent ones.
For mixed interiors it reads two adjacent pixel pairs in the original arithmetic
order. It still blends with the current background at every visible pixel.
Masked, nested, unretained, perspective and edge samples follow the previous
path. The candidate adds no retained surface and leaves damage and full redraw
decisions unchanged.

## Original scenes and stages

Each runner replayed the same 1280 × 800 scene through the page engine in
12 alternating pairs. The first two frames warm up the renderer. The next
12 frames supply each trial median. The table gives the median across trials.
Delivery includes command dispatch, base64 handling, transfer and JSON. The
observed socket interval from the raster report to the final response chunk
is part of delivery. Raster and saved PNG columns give peak live payload bytes
across measured frames. They matched on every corresponding frame.

| Runner / scene | Seek | Paint | Encode | Delivery | Socket drain | Raster bytes | PNG bytes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 / effects | 0.426 → 0.447 | 3.350 → 3.300 | 0.400 → 0.400 | 1.409 → 1.454 | 0.740 → 0.766 | 426,174 | 298,532 |
| 1 / backdrop | 0.434 → 0.425 | 1.000 → 1.000 | 0.300 → 0.300 | 1.118 → 1.105 | 0.555 → 0.516 | 60,860 | 243,887 |
| 1 / masks | 0.443 → 0.426 | 1.075 → 1.000 | 0.275 → 0.250 | 0.941 → 0.922 | 0.360 → 0.361 | 68,300 | 233,273 |
| 1 / children | 0.276 → 0.317 | 1.100 → 1.100 | 0.250 → 0.275 | 0.902 → 0.942 | 0.346 → 0.368 | 68,300 | 235,538 |
| 2 / effects | 0.433 → 0.427 | 3.300 → 3.300 | 0.400 → 0.400 | 1.438 → 1.477 | 0.758 → 0.777 | 426,174 | 298,532 |
| 2 / backdrop | 0.398 → 0.409 | 1.000 → 1.000 | 0.300 → 0.275 | 1.142 → 1.115 | 0.546 → 0.546 | 60,860 | 243,887 |
| 2 / masks | 0.399 → 0.403 | 1.000 → 1.000 | 0.225 → 0.250 | 0.923 → 0.926 | 0.360 → 0.364 | 68,300 | 233,273 |
| 2 / children | 0.272 → 0.286 | 1.000 → 1.000 | 0.300 → 0.300 | 0.911 → 0.923 | 0.347 → 0.356 | 68,300 | 235,538 |

Paint dominates effects at about 3.3 ms. Delivery is comparable to paint
for the other scenes. The standalone backdrop scene uses a pointwise invert
filter. The effects scene also has two moving cards, a changing chart and
three fixed panels with spreading blur.

## Damage and sampling work

Timing used the original binaries. A separate counted build measured damage
before and after propagation and classified blend samples. Counts below sum the
12 measured frames. Wins count lower trial mean paint time out of 12 pairs.
The other scenes never entered the candidate sampling path.

| Runner / scene | Paint mean | Wins | Damage before | After | Spreading panels | Mixed | Empty | Flat | Fallback |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 / effects | 3.386 → 3.372 | 9 | 500,349 | 645,982 | 24 | 82,166 | 5,054 | 69,212 | 111,180 |
| 1 / backdrop | 1.010 → 1.014 | 8 | 382,032 | 382,032 | 0 | 0 | 0 | 0 | 0 |
| 1 / masks | 1.079 → 1.072 | 9 | 383,520 | 383,520 | 0 | 0 | 0 | 0 | 0 |
| 1 / children | 1.072 → 1.069 | 5 | 384,455 | 384,455 | 0 | 0 | 0 | 0 | 0 |
| 2 / effects | 3.340 → 3.332 | 8 | 500,349 | 645,982 | 24 | 82,166 | 5,054 | 69,212 | 111,180 |
| 2 / backdrop | 0.980 → 0.982 | 5 | 382,032 | 382,032 | 0 | 0 | 0 | 0 | 0 |
| 2 / masks | 1.051 → 1.056 | 3 | 383,520 | 383,520 | 0 | 0 | 0 | 0 | 0 |
| 2 / children | 1.053 → 1.051 | 5 | 384,455 | 384,455 | 0 | 0 | 0 | 0 | 0 |

The two affected panels require 24 expansions in 12 frames. The third stays
outside the damage. Bounds grow by 145,633 pixels in total, or 29.1%.
Only 74,266 of 267,612 sampled positions (27.8%) are uniform or empty.
The separate counters attribute approximately 1.1 ms per frame to the
spreading panel draws and 0.9–1.0 ms to blended projection including counter
overhead. These timings only locate work.

## End-to-end capture and process memory

Each runner measured 11 paired trials and repeated with scenes in reverse
order, for 22 pairs per host and scene. The first columns give the medians
of per-trial capture medians, per-trial p90s and process-tree PSS. Peak is
the highest sampled PSS, including a dedicated sampling pass. Wins count
lower capture medians. Each Δ is the median of the 22 within-pair differences
(candidate minus base). A negative Δ means lower cost. All PSS values are KiB.

| Runner / host / scene | Capture median | p90 | PSS KiB | Peak KiB | Wins | Paired median Δ | Paired p90 Δ | Paired PSS Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 / native / effects | 8.530 → 8.333 | 13.780 → 13.710 | 40,136 → 40,242 | 40,574 → 40,934 | 16 | -0.111 | -0.355 | 140 |
| 1 / native / backdrop | 5.315 → 5.325 | 9.937 → 6.562 | 38,760.5 → 38,788.5 | 39,221 → 39,155 | 9 | 0.100 | -0.150 | 46 |
| 1 / native / masks | 5.391 → 5.240 | 8.088 → 9.779 | 38,677 → 38,654 | 39,087 → 38,944 | 12 | -0.070 | 0.315 | -42 |
| 1 / native / children | 5.184 → 5.217 | 8.121 → 6.579 | 39,094 → 39,162 | 39,382 → 39,636 | 15 | -0.110 | -0.261 | 82 |
| 1 / node / effects | 9.222 → 8.738 | 14.511 → 13.511 | 84,723 → 89,439 | 91,691 → 95,617 | 16 | -0.261 | -0.686 | 2,693 |
| 1 / node / backdrop | 5.967 → 5.871 | 11.135 → 10.241 | 84,362 → 84,323 | 90,491 → 90,483 | 13 | -0.073 | -0.866 | -183 |
| 1 / node / masks | 5.991 → 5.890 | 10.822 → 10.371 | 85,372.5 → 85,112 | 93,490 → 93,966 | 12 | -0.099 | -0.443 | -436.5 |
| 1 / node / children | 5.631 → 5.533 | 10.298 → 10.416 | 84,591.5 → 85,223.5 | 92,520 → 90,608 | 12 | -0.045 | 0.012 | 170.5 |
| 2 / native / effects | 8.108 → 7.990 | 12.895 → 12.838 | 40,262 → 40,244 | 40,881 → 40,872 | 15 | -0.105 | -0.182 | -125 |
| 2 / native / backdrop | 5.114 → 5.090 | 9.315 → 6.557 | 38,733 → 38,708 | 39,191 → 39,052 | 8 | 0.025 | 0.094 | -123 |
| 2 / native / masks | 5.161 → 5.063 | 9.384 → 9.395 | 38,734.5 → 38,507.5 | 39,092 → 38,994 | 13 | -0.066 | 0.052 | -130 |
| 2 / native / children | 5.131 → 4.975 | 7.827 → 7.894 | 38,865 → 39,160 | 39,323 → 39,591 | 12 | -0.021 | 0.190 | 276 |
| 2 / node / effects | 8.718 → 8.582 | 13.477 → 13.339 | 84,954 → 88,841 | 91,708 → 91,559 | 13 | -0.055 | -0.032 | 2,449 |
| 2 / node / backdrop | 5.740 → 5.663 | 10.098 → 10.000 | 84,935.5 → 85,114.5 | 89,914 → 90,850 | 13 | -0.017 | -0.159 | 393.5 |
| 2 / node / masks | 5.625 → 5.674 | 10.131 → 10.233 | 84,894.5 → 84,435.5 | 92,851 → 93,611 | 12 | -0.019 | 0.150 | 520 |
| 2 / node / children | 5.680 → 5.713 | 10.206 → 9.970 | 85,421.5 → 85,047.5 | 92,958 → 90,463 | 11 | 0.003 | 0.174 | -700.5 |

Across both runners, effects capture medians improved in 31/44 native pairs
and 29/44 Node pairs. Median paired savings were 0.110 ms and 0.187 ms.
Effects PSS increased in 37/44 Node pairs. Neither retained byte counts nor
PNG lengths changed. Host memory needs separate attribution before treating
the improvement as safe to ship.

## Correctness and reproduction

Both builds on each runner passed the original 618 checks, the 73 additional
backdrop checks and the 19-frame removal and reversal sequence. Node and
native also matched each other, the base and forced redraws across 73 panel
and 12 alpha frames. The direct comparison checked 728 corresponding captures
per runner, including warmups, partial frames and a full redraw of each scene.
Each compared all decoded scanlines with the base full redraw.

Use separate builds with the same dependencies and the pinned example client.
Set `BASE_ENGINE`, `BASE_HOST` and `BASE_ASSETS` to absolute paths in the base
checkout. From the candidate root run the following for the native host.
Unset both host variables for the Node host. The workflow above retains the
separate counting build and complete fixture replay.

```sh
export KITESURF_TEST_DEPS="$PWD/examples" KS_HOST="$PWD/out/ks-serve"
PROFILE_COMPOSITED_REPAINT=1 node test/retained.mjs
for scene in effects backdrop masks children; do
  RUNS=12 node tools/bench-browser.mjs paired-paint "$scene" >"out/stages-$scene.jsonl"
  RUNS=11 CPU_TIME=1 node tools/bench-browser.mjs paired "$scene" >"out/native-$scene.jsonl"
done
```

## Next experiment

Measure separate output and input bounds for a single isolated spreading
panel. Intersect the changed background with the panel, expand the affected
output by the kernel reach and collect the extra unfiltered input required
by each pass. Preserve the original edge samples and summation order. A
simple clip of the existing blur can read stale pixels or change rounding.
Keep whole-panel or full repaint for overlapping dependency chains and
unknown filter support. Compare exact pixels, long frames and separate
host and engine PSS before considering a larger change.
