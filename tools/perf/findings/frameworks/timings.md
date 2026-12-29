# Timings of the apps

Median of five fresh pages in the ordinary build, alone on the machine, in ms: Goose Surf / Chromium. The second pair is a screenshot taken right after the step. `apps/bench.mjs` makes these. The filter step of htmx varies a lot in Goose Surf (570 to 2250 ms); 18 more pages gave a median of about 1700 and not 782.

## antd

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 1676 / 261 | 6.4 | 13 / 57 |
| check | 1267 / 59 | 21.3 | 349 / 64 |
| dialog | 2683 / 108 | 24.8 | 324 / 70 |
| close | 2280 / 295 | 7.7 | 125 / 58 |
| menu | 1439 / 20 | 70.7 | 289 / 66 |
| filter | 1022 / 110 | 9.3 | 19 / 51 |
| clear | 617 / 62 | 9.9 | 12 / 44 |
| sort | 1686 / 74 | 22.7 | 104 / 66 |
| add100 | 2319 / 111 | 20.8 | 543 / 71 |
| cards | 1394 / 49 | 28.2 | 35 / 34 |

## mui

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 776 / 148 | 5.2 | 16 / 56 |
| check | 96 / 23 | 4.1 | 18 / 53 |
| dialog | 200 / 33 | 6.0 | 40 / 78 |
| close | 311 / 215 | 1.4 | 13 / 43 |
| menu | 137 / 24 | 5.7 | 31 / 43 |
| menu close | 356 / 284 | 1.3 | 22 / 44 |
| filter | 244 / 38 | 6.5 | 12 / 42 |
| clear | 539 / 46 | 11.7 | 13 / 38 |
| sort | 81 / 24 | 3.3 | 23 / 48 |
| add100 | 624 / 59 | 10.6 | 22 / 60 |
| cards | 405 / 42 | 9.7 | 19 / 55 |
| table | 1298 / 94 | 13.9 | 13 / 62 |

## vue

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 1436 / 246 | 5.8 | 341 / 75 |
| check | 225 / 15 | 15.5 | 14 / 38 |
| dialog | 287 / 34 | 8.5 | 42 / 71 |
| close | 525 / 327 | 1.6 | 20 / 45 |
| menu | 171 / 23 | 7.3 | 25 / 46 |
| menu close | 460 / 325 | 1.4 | 10 / 46 |
| filter | 516 / 66 | 7.8 | 8 / 58 |
| clear | 935 / 57 | 16.3 | 148 / 79 |
| sort | 541 / 50 | 10.7 | 10 / 40 |
| add100 | 1699 / 104 | 16.3 | 94 / 65 |
| cards | 501 / 41 | 12.2 | 17 / 68 |
| table | 3188 / 172 | 18.5 | 216 / 81 |

## aggrid

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 758 / 183 | 4.2 | 35 / 61 |
| check | 139 / 12 | 11.4 | 20 / 53 |
| sort | 911 / 53 | 17.1 | 226 / 66 |
| filter | 2479 / 137 | 18.1 | 19 / 69 |
| clear | 848 / 13 | 64.6 | 174 / 81 |
| scroll | 567 / 14 | 41.2 | 20 / 74 |
| add100 | 1240 / 56 | 22.3 | 271 / 70 |
| columns | 416 / 27 | 15.5 | 20 / 52 |

## svelte

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 99 / 43 | 2.3 | 13 / 42 |
| check | 9 / 4 | 2.1 | 12 / 46 |
| dialog | 17 / 7 | 2.7 | 20 / 52 |
| close | 416 / 424 | 1.0 | 11 / 42 |
| filter | 991 / 51 | 19.4 | 15 / 53 |
| clear | 526 / 33 | 16.0 | 298 / 62 |
| sort | 617 / 40 | 15.3 | 188 / 53 |
| add100 | 1082 / 51 | 21.2 | 543 / 68 |
| cards | 21 / 10 | 2.2 | 10 / 35 |
| table | 123 / 21 | 6.0 | 11 / 32 |

## shoelace

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 328 / 70 | 4.7 | 40 / 60 |
| check | 74 / 6 | 13.1 | 122 / 59 |
| dialog | 382 / 13 | 28.6 | 40 / 44 |
| close | 542 / 278 | 1.9 | 12 / 37 |
| menu | 329 / 12 | 27.5 | 13 / 55 |
| menu close | 224 / 6 | 40.8 | 63 / 55 |
| filter | 64 / 15 | 4.2 | 6 / 37 |
| clear | 277 / 24 | 11.7 | 12 / 31 |
| sort | 208 / 16 | 13.1 | 36 / 48 |
| add20 | 300 / 17 | 18.0 | 81 / 50 |

## angular

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 422 / 102 | 4.1 | 14 / 53 |
| check | 104 / 12 | 8.7 | 27 / 43 |
| dialog | 181 / 34 | 5.3 | 55 / 53 |
| close | 194 / 89 | 2.2 | 10 / 44 |
| menu | 219 / 14 | 15.2 | 38 / 53 |
| menu close | 251 / 143 | 1.7 | 11 / 42 |
| filter | 69 / 24 | 2.9 | 9 / 35 |
| clear | 346 / 32 | 10.9 | 11 / 36 |
| sort | 83 / 25 | 3.3 | 23 / 45 |
| add100 | 453 / 38 | 11.8 | 11 / 61 |
| cards | 118 / 16 | 7.2 | 12 / 30 |
| table | 757 / 52 | 14.5 | 11 / 49 |

## htmx

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 573 / 79 | 7.3 | 37 / 74 |
| check | 7 / 6 | 1.2 | 10 / 45 |
| dialog | 11 / 7 | 1.6 | 12 / 45 |
| close | 17 / 6 | 2.8 | 9 / 45 |
| menu | 12 / 10 | 1.2 | 9 / 42 |
| edit | 23 / 20 | 1.2 | 14 / 38 |
| add100 | 300 / 20 | 14.7 | 10 / 45 |
| filter | 782 / 77 | 10.1 | 30 / 46 |

## radix

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 94 / 64 | 1.5 | 12 / 43 |
| check | 21 / 8 | 2.6 | 10 / 42 |
| dialog | 31 / 16 | 1.9 | 14 / 35 |
| close | 35 / 10 | 3.4 | 10 / 44 |
| menu | 44 / 17 | 2.6 | 12 / 36 |
| menu close | 26 / 9 | 2.9 | 10 / 41 |
| filter | 176 / 34 | 5.2 | 10 / 45 |
| clear | 63 / 9 | 7.1 | 10 / 54 |
| sort | 57 / 11 | 5.0 | 12 / 41 |
| scroll | 52 / 10 | 5.4 | 10 / 40 |
| add100 | 80 / 14 | 5.9 | 14 / 38 |
| cards | 37 / 9 | 4.0 | 14 / 41 |

## solid

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 96 / 47 | 2.1 | 14 / 54 |
| check | 7 / 7 | 1.0 | 10 / 44 |
| dialog | 10 / 7 | 1.3 | 12 / 45 |
| close | 14 / 6 | 2.2 | 10 / 58 |
| filter | 57 / 23 | 2.4 | 10 / 46 |
| clear | 85 / 20 | 4.3 | 11 / 46 |
| sort | 34 / 20 | 1.6 | 10 / 35 |
| add100 | 59 / 17 | 3.4 | 11 / 35 |
| cards | 18 / 12 | 1.5 | 10 / 39 |
| table | 107 / 23 | 4.7 | 11 / 36 |

## preact

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 132 / 39 | 3.4 | 18 / 51 |
| check | 12 / 7 | 1.7 | 11 / 55 |
| dialog | 15 / 9 | 1.7 | 14 / 45 |
| close | 20 / 7 | 2.7 | 11 / 50 |
| filter | 45 / 22 | 2.1 | 12 / 42 |
| clear | 134 / 17 | 7.8 | 12 / 44 |
| sort | 29 / 18 | 1.6 | 11 / 43 |
| add100 | 60 / 15 | 4.1 | 11 / 38 |
| cards | 32 / 11 | 3.0 | 10 / 39 |
| table | 173 / 24 | 7.1 | 11 / 42 |

## ssr

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 109 / 63 | 1.7 | 12 / 56 |
| buy | 16 / 8 | 2.0 | 9 / 42 |
| menu | 77 / 13 | 6.1 | 9 / 38 |
| filter | 81 / 27 | 3.0 | 9 / 37 |
| clear | 83 / 21 | 3.9 | 9 / 41 |
| add100 | 102 / 14 | 7.5 | 10 / 38 |

## form

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 141 / 93 | 1.5 | 11 / 51 |
| type name | 108 / 53 | 2.1 | 8 / 51 |
| type email | 127 / 78 | 1.6 | 8 / 38 |
| radio | 8 / 7 | 1.0 | 8 / 41 |
| check | 32 / 8 | 4.0 | 8 / 41 |
| check in list | 40 / 8 | 4.9 | 9 / 37 |
| submit | 70 / 13 | 5.2 | 9 / 33 |
| add10 | 95 / 21 | 4.4 | 8 / 32 |
| submit bad | 59 / 16 | 3.6 | 10 / 38 |

## board

| step | goose / chromium | times | screenshot |
|---|---|---|---|
| load | 90 / 57 | 1.6 | 24 / 57 |
| drag | 896 / 432 | 2.1 | 11 / 37 |
| list | 139 / 31 | 4.5 | 11 / 50 |
| item | 20 / 11 | 1.8 | 5 / 30 |
| back | 85 / 23 | 3.7 | 18 / 39 |
