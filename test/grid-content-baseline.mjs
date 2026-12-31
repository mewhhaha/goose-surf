// Grid content-baseline shims, orthogonal subgrid alignment, intrinsic tracks,
// safe static positioning, and asymmetric vertical-rl margins (Issue #491).
// Font-independent geometry and painted content-box checks on both hosts.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {colors} from '../tools/reference-png.mjs';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// All baseline fixtures use empty inline-block markers inside font: 0/0 grids
// so baselines are exact integers independent of installed system fonts:
// - horizontal-tb marker of height H has baseline at H from its top edge;
// - vertical-rl / vertical-lr marker of width W has central baseline at W/2.
const baselinePage = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; background: #fff; }
  .g { display: inline-grid; border: 2px solid #000; position: relative; vertical-align: top; font: 0/0 sans-serif; }
  .vrl { writing-mode: vertical-rl; }
  .vlr { writing-mode: vertical-lr; }
  .htb { writing-mode: horizontal-tb; }
  .item { border: 1px solid #00f; background: content-box #0c0; }
  i { display: inline-block; background: #000; }
</style>
<div id="cases">
  <!-- 1: Second-pass column measurement must not double-apply cbase_col shim (auto width) -->
  <div id="col-cb-auto-w-second-pass" class="g" style="grid-template-columns: auto; grid-template-rows: auto auto auto">
    <div class="item vrl a" style="align-content: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:80px;height:20px"></i></div>
    <div class="item" style="aspect-ratio: 2; height: 20px"></div>
  </div>
  <!-- 2: Second-pass column measurement with explicit content-box width -->
  <div id="col-cb-content-box-w-second-pass" class="g" style="grid-template-columns: auto; grid-template-rows: auto auto auto">
    <div class="item vrl a" style="width: 20px; box-sizing: content-box; align-content: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:80px;height:20px"></i></div>
    <div class="item" style="aspect-ratio: 2; height: 20px"></div>
  </div>
  <!-- 3: Definite border-box width absorbs cbase_col shim up to authored width -->
  <div id="col-cb-definite-w-border-box" class="g" style="grid-template-columns: auto">
    <div class="item vrl a" style="width: 42px; box-sizing: border-box; align-content: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:40px;height:20px"></i></div>
  </div>
  <!-- 4: Definite border-box width grows only by max(0, hedge + shift - width) -->
  <div id="col-cb-border-box-large-shim" class="g" style="grid-template-columns: auto">
    <div class="item vrl a" style="width: 30px; box-sizing: border-box; align-content: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:80px;height:20px"></i></div>
  </div>
  <!-- 5: Last-baseline cbase_col with definite border-box width -->
  <div id="col-cb-last-baseline-border-box" class="g" style="grid-template-columns: auto">
    <div class="item vrl a" style="width: 60px; box-sizing: border-box; align-content: last baseline; justify-self: unsafe self-end"><i style="width:20px;height:20px"></i></div>
    <div class="item vrl b" style="align-content: last baseline; justify-self: unsafe self-end"><i style="width:80px;height:20px"></i></div>
  </div>
  <!-- 6: Horizontal item inside vertical-rl grid (cross == true) re-lay with border-box height -->
  <div id="col-cb-cross-relay" class="g vrl" style="grid-template-columns: auto">
    <div class="item htb a" style="height: 42px; box-sizing: border-box; align-content: baseline; justify-self: start"><i style="width:20px;height:20px"></i></div>
    <div class="item htb b" style="align-content: baseline; justify-self: start"><i style="width:20px;height:40px"></i></div>
  </div>
  <!-- 7: Same-axis column subgrid propagates cbase_col shim -->
  <div id="subgrid-col-cbase" class="g" style="grid-template-columns: auto">
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:40px;height:20px"></i></div>
    <div style="display: grid; grid-template-columns: subgrid">
      <div class="item vrl a" style="align-content: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 8: Column subgrid with margin-left: auto and cbase_col -->
  <div id="subgrid-col-cbase-margin-auto" class="g" style="grid-template-columns: auto">
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:40px;height:20px"></i></div>
    <div style="display: grid; grid-template-columns: subgrid">
      <div class="item vrl a" style="margin-left: auto; align-content: baseline"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 9: Column subgrid with last baseline -->
  <div id="subgrid-col-cbase-last" class="g" style="grid-template-columns: auto">
    <div class="item vrl b" style="align-content: last baseline; justify-self: unsafe self-end"><i style="width:80px;height:20px"></i></div>
    <div style="display: grid; grid-template-columns: subgrid">
      <div class="item vrl a" style="align-content: last baseline; justify-self: unsafe self-end"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 10: Orthogonal vertical-rl column subgrid inside horizontal-tb outer grid (outer row axis) -->
  <div id="subgrid-ortho-cbase-cols" class="g" style="grid-template-columns: auto auto; grid-template-rows: auto">
    <div class="item htb b" style="align-content: baseline; align-self: start"><i style="width:20px;height:40px"></i></div>
    <div class="vrl" style="display: grid; grid-template-columns: subgrid">
      <div class="item htb a" style="align-content: baseline; justify-self: start"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 11: Orthogonal vertical-rl row subgrid inside horizontal-tb outer grid (outer col axis) -->
  <div id="subgrid-ortho-cbase-rows" class="g" style="grid-template-columns: auto; grid-template-rows: auto auto">
    <div class="item vrl b" style="align-content: baseline; justify-self: end"><i style="width:40px;height:20px"></i></div>
    <div class="vrl" style="display: grid; grid-template-rows: subgrid">
      <div class="item vrl a" style="align-content: baseline; align-self: start"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 12: Orthogonal vertical-rl row subgrid with last baseline -->
  <div id="subgrid-ortho-cbase-rows-last" class="g" style="grid-template-columns: auto; grid-template-rows: auto auto">
    <div class="item vrl b" style="align-content: last baseline; justify-self: unsafe self-end"><i style="width:80px;height:20px"></i></div>
    <div class="vrl" style="display: grid; grid-template-rows: subgrid">
      <div class="item vrl a" style="align-content: last baseline; align-self: unsafe end"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 13: Orthogonal horizontal-tb row subgrid inside vertical-rl outer grid -->
  <div id="subgrid-vrl-outer-htb-rows" class="g vrl" style="grid-template-columns: auto; grid-template-rows: auto auto">
    <div class="item htb b" style="align-content: baseline; justify-self: start"><i style="width:20px;height:40px"></i></div>
    <div class="htb" style="display: grid; grid-template-rows: subgrid">
      <div class="item htb a" style="align-content: baseline; align-self: start"><i style="width:20px;height:20px"></i></div>
    </div>
  </div>
  <!-- 14: Asymmetric vertical-rl margins: non-participating margin-left does not alter first-baseline shim -->
  <div id="vrl-asymmetric-margin-first" class="g" style="grid-template-columns: auto">
    <div class="item vrl b" style="margin: 0 5px 0 0; align-content: baseline; justify-self: end"><i style="width:40px;height:20px"></i></div>
    <div class="item vrl a" style="margin: 0 0 0 7px; align-content: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
  </div>
  <!-- 15: Asymmetric vertical-rl margins: non-participating margin-right does not alter last-baseline shim -->
  <div id="vrl-asymmetric-margin-last" class="g" style="grid-template-columns: auto">
    <div class="item vrl b" style="margin: 0 0 0 5px; align-content: last baseline; justify-self: unsafe self-end"><i style="width:40px;height:20px"></i></div>
    <div class="item vrl a" style="margin: 0 7px 0 0; align-content: last baseline; justify-self: unsafe self-end"><i style="width:20px;height:20px"></i></div>
  </div>
  <!-- 16: Mixed align-self self-start vs baseline on orthogonal horizontal item in vertical-rl grid -->
  <div id="vrl-mixed-ortho-self-start" class="g vrl" style="grid-template-columns: 60px; grid-template-rows: 100px">
    <div class="item htb a" style="grid-row: 1; grid-column: 1; align-self: self-start; justify-self: start"><i style="width:20px;height:20px"></i></div>
    <div class="item htb b" style="grid-row: 1; grid-column: 1; align-self: baseline; justify-self: end"><i style="width:20px;height:20px"></i></div>
  </div>
</div>`;

// Expected geometry relative to each .g border-box:
// g: [w, h], a: [x, y, w, h], ai: [x, y, w, h], b: [x, y, w, h], bi: [x, y, w, h],
// paintRel: [x, y, w, h] of painted green content-box + black marker relative to .a border-box.
const baselineWant = {
  'col-cb-auto-w-second-pass': {
    g: [86, 70], cols: '82px', a: [32, 2, 52, 22], ai: [33, 3, 20, 20], b: [2, 24, 82, 22], bi: [3, 25, 80, 20],
    paintRel: [1, 1, 20, 20],
  },
  'col-cb-content-box-w-second-pass': {
    g: [86, 70], cols: '82px', a: [32, 2, 52, 22], ai: [33, 3, 20, 20], b: [2, 24, 82, 22], bi: [3, 25, 80, 20],
    paintRel: [1, 1, 20, 20],
  },
  'col-cb-definite-w-border-box': {
    g: [46, 48], cols: '42px', a: [2, 2, 42, 22], ai: [13, 3, 20, 20], b: [2, 24, 42, 22], bi: [3, 25, 40, 20],
    paintRel: [1, 1, 30, 20],
  },
  'col-cb-border-box-large-shim': {
    g: [86, 48], cols: '82px', a: [52, 2, 32, 22], ai: [33, 3, 20, 20], b: [2, 24, 82, 22], bi: [3, 25, 80, 20],
  },
  'col-cb-last-baseline-border-box': {
    g: [86, 48], cols: '82px', a: [2, 2, 60, 22], ai: [33, 3, 20, 20], b: [2, 24, 82, 22], bi: [3, 25, 80, 20],
    paintRel: [31, 1, 28, 20],
  },
  'col-cb-cross-relay': {
    g: [48, 46], cols: '42px', a: [24, 2, 22, 42], ai: [25, 23, 20, 20], b: [2, 2, 22, 42], bi: [3, 3, 20, 40],
    paintRel: [1, 21, 20, 20],
  },
  'subgrid-col-cbase': {
    g: [46, 48], cols: '42px', a: [12, 24, 32, 22], ai: [13, 25, 20, 20], b: [2, 2, 42, 22], bi: [3, 3, 40, 20],
    paintRel: [1, 1, 20, 20],
  },
  'subgrid-col-cbase-margin-auto': {
    g: [46, 48], cols: '42px', a: [12, 24, 32, 22], ai: [13, 25, 20, 20], b: [2, 2, 42, 22], bi: [3, 3, 40, 20],
    paintRel: [1, 1, 20, 20],
  },
  'subgrid-col-cbase-last': {
    g: [86, 48], cols: '82px', a: [2, 24, 52, 22], ai: [33, 25, 20, 20], b: [2, 2, 82, 22], bi: [3, 3, 80, 20],
    paintRel: [31, 1, 20, 20],
  },
  'subgrid-ortho-cbase-cols': {
    g: [48, 46], cols: '22px 22px', a: [24, 2, 22, 42], ai: [25, 23, 20, 20], b: [2, 2, 22, 42], bi: [3, 3, 20, 40],
    paintRel: [1, 21, 20, 20],
  },
  'subgrid-ortho-cbase-rows': {
    g: [46, 48], cols: '42px', a: [12, 24, 32, 22], ai: [13, 25, 20, 20], b: [2, 2, 42, 22], bi: [3, 3, 40, 20],
    paintRel: [1, 1, 20, 20],
  },
  'subgrid-ortho-cbase-rows-last': {
    g: [86, 48], cols: '82px', a: [2, 24, 52, 22], ai: [33, 25, 20, 20], b: [2, 2, 82, 22], bi: [3, 3, 80, 20],
    paintRel: [31, 1, 20, 20],
  },
  'subgrid-vrl-outer-htb-rows': {
    g: [48, 46], cols: '42px', a: [2, 2, 22, 42], ai: [3, 23, 20, 20], b: [24, 2, 22, 42], bi: [25, 3, 20, 40],
    paintRel: [1, 21, 20, 20],
  },
  'vrl-asymmetric-margin-first': {
    // b has right margin 5 -> baseline 5 + 1 + 20 = 26 from right; a has right margin 0 -> baseline 1 + 10 = 11 -> shift = 15.
    // a outer width = margin-left 7 + box (22 + 15 = 37) = 44 <= b outer width 47 -> track = 47px.
    // Both markers share center x = 2 + 47 - 26 = 23 (b: 3..43, a: 13..33).
    g: [51, 48], cols: '47px', a: [12, 24, 37, 22], ai: [13, 25, 20, 20], b: [2, 2, 42, 22], bi: [3, 3, 40, 20],
    paintRel: [1, 1, 20, 20],
  },
  'vrl-asymmetric-margin-last': {
    // b has left margin 5 -> baseline 5 + 1 + 20 = 26 from left; a has left margin 0 -> baseline 1 + 10 = 11 -> shift = 15.
    // Both markers share center x = 2 + 26 = 28 (b: 8..48, a: 18..38).
    g: [51, 48], cols: '47px', a: [2, 24, 37, 22], ai: [18, 25, 20, 20], b: [7, 2, 42, 22], bi: [8, 3, 40, 20],
    paintRel: [16, 1, 20, 20],
  },
  'vrl-mixed-ortho-self-start': {
    // In vertical-rl grid (row 100px wide x col 60px high), htb self-start is physical LEFT (x = 2),
    // while baseline aligns to physical RIGHT (x = 80).
    g: [104, 64], cols: '60px', a: [2, 2, 22, 22], ai: [3, 3, 20, 20], b: [80, 40, 22, 22], bi: [81, 41, 20, 20],
  },
};

// CSS Align §9.3 increases padding. Check against authored padding, including
// the whole painted content box with transparent markers. The 80px and 20px
// blocks differ by 30px at their centers and by 60px at the alphabetic edge.
const horizontal = 'horizontal-tb', right = 'vertical-rl', left = 'vertical-lr';
const paddingCases = [
  {name:'content max', style:'max-width:23px'},
  {name:'clamped content', style:'width:50px;max-width:25px'},
  {name:'border min', style:'box-sizing:border-box;min-width:76px'},
  {name:'overflowing line', style:'box-sizing:border-box;width:10px'},
  {name:'ratio transfer', style:'height:20px;aspect-ratio:2'},
  {name:'ratio auto', style:'aspect-ratio:2'},
  {name:'ratio sideways', mode:'sideways-rl', style:'aspect-ratio:2;box-sizing:border-box', pad:60},
  {name:'sideways RTL', mode:'sideways-lr', dir:'rtl', pad:60},
  {name:'zero shim', mode:'sideways-lr', last:true, pad:0},
  {name:'percentage border', area:'100px', style:'width:50%;box-sizing:border-box'},
  {name:'percentage content', area:'100px', style:'width:40%;padding-left:5%'},
  {name:'percentage padding', area:'100px', style:'padding-right:10%'},
  {name:'auto track', grid:'width:100px', style:'padding-right:10%;padding-left:6px'},
  {name:'last percentage margin', last:true, grid:'width:100px', style:'margin-left:10%', pad:20},
  {name:'negative margin', style:'margin-right:-6px', pad:36},
  {name:'nested auto margin', subs:[horizontal,horizontal], style:'margin-left:auto'},
  {name:'nested percentage', subs:[horizontal,horizontal], grid:'width:100px', style:'margin-right:10%', pad:20},
  {name:'subgrid inset', subs:[horizontal], area:'100px', subStyle:'margin-right:10%', pad:20},
  {name:'RTL subgrid inset', subs:[horizontal], dir:'rtl', subStyle:'margin-right:-5px', pad:35},
  {name:'two turns', subs:[right,horizontal]},
  {name:'three levels', subs:[horizontal,left,right], last:true},
  {name:'opposite rows', outer:right, subs:[left]},
  {name:'opposite rows last', outer:left, subs:[right], last:true},
  {name:'nested horizontal', outer:right, mode:horizontal, subs:[horizontal,horizontal], pad:60},
  {name:'border row', outer:right, style:'box-sizing:border-box;width:82px'},
  {name:'minimum row', outer:left, style:'box-sizing:border-box;min-width:76px'},
  {name:'projected border', mode:left, outer:right, subs:[horizontal], style:'width:82px;box-sizing:border-box'},
  {name:'projected ratio', outer:right, subs:[horizontal,horizontal], last:true, style:'height:20px;aspect-ratio:2'},
  {name:'cyclic width', grid:'width:100px', style:'width:50%', pad:0},
  {name:'two auto margins', style:'margin:0 auto', pad:0},
  {name:'participating auto margin', style:'margin-right:auto', pad:0},
  {name:'overflowing auto margin', area:'40px', style:'width:80px;margin-left:auto', pad:0},
  {name:'overflow after padding', area:'40px', subs:[horizontal], style:'width:22px;margin-left:auto', pad:0},
  {name:'invalid auto padding', style:'padding-left:6px;padding-left:auto'},
  {name:'justify first', property:'justify-content', pad:0},
  {name:'justify last', last:true, property:'justify-content', pad:0},
];

function paddingPage(reference) {
  let html = `<!doctype html><style>
    body { margin:0; font:0/0 sans-serif }
    article { display:inline-block; width:130px; height:96px; vertical-align:top }
    main { display:inline-grid; border:2px solid; vertical-align:top }
    div { border:1px solid blue; background:content-box #0c0 }
    i { display:inline-block; inline-size:20px }
  </style>`;
  for (const {mode=right, outer=horizontal, last, dir='ltr', grid='', area='auto',
      subs=[], subStyle='', style='', property='align-content', pad=30} of paddingCases) {
    const axis = parent => {
      if ((parent === horizontal) === (mode === horizontal)) return 'rows';
      return 'columns';
    };
    let self = 'self-start', edge = 'start', alignment = 'baseline';
    if (last) { self = 'unsafe self-end'; edge = 'end'; alignment = 'last baseline'; }
    function item(size, extra, padding) {
      let rule = property + ':' + alignment;
      if (reference) rule = 'align-content:' + edge + ';padding-block-' + edge + ':' + padding + 'px';
      return `<div style="writing-mode:${mode};place-self:${self};${extra};${rule}"><i style="block-size:${size}px"></i></div>`;
    }
    let child = item(20, style, pad);
    for (const sub of subs.toReversed()) {
      child = `<section style="display:grid;writing-mode:${sub};grid-template-${axis(sub)}:subgrid;${subStyle}">${child}</section>`;
    }
    let flow = 'row';
    if (axis(outer) === 'rows') flow = 'column';
    html += `<article><main style="writing-mode:${outer};direction:${dir};grid-auto-flow:${flow};grid-template-${axis(outer)}:${area};${grid}">${item(80,'',0)}${child}</main></article>`;
  }
  return html;
}

// Reduced independent-geometry controls covering #206 IDs 1, 8, 9 and #457/#470 gutter controls.
const controlPage = `<!doctype html><meta charset="utf-8"><style>
  body { margin: 0; font: 0/0 sans-serif; }
  .g { display: grid; position: relative; }
  .i { display: inline-block; height: 10px; }
</style>
<!-- Intrinsic track sizing controls matching CSS Grid §12.5 (#206 ID 8):
     inline-block runs inside font: 0/0 give exact min-content/max-content widths without any font dependency -->
<div id="t-min-max-fixed" class="g" style="width: 300px; grid-template-columns: min-content minmax(max-content, 30px)">
  <div style="grid-column: 1 / 3"><span class="i" style="width:40px"></span><span class="i" style="width:10px"></span><span class="i" style="width:40px"></span></div>
</div>
<div style="width: 10px">
  <div id="t-max-fixed-auto" class="g" style="grid-template-columns: minmax(max-content, 15px) auto">
    <div style="grid-column: 1 / 3"><span class="i" style="width:40px"></span><span class="i" style="width:10px"></span><span class="i" style="width:40px"></span></div>
  </div>
</div>
<div style="width: 10px">
  <div id="t-fixed-min-max-constrained" class="g" style="grid-template-columns: minmax(10px, min-content) max-content">
    <div style="grid-column: 1 / 3; grid-row: 1"><span class="i" style="width:50px"></span><span class="i" style="width:10px"></span><span class="i" style="width:20px"></span></div>
    <div style="grid-column: 2; grid-row: 1"><span class="i" style="width:30px"></span></div>
    <div style="grid-column: 2; grid-row: 1"><span class="i" style="width:50px"></span></div>
  </div>
</div>
<div style="width: 10px">
  <div id="t-auto-max-constrained" class="g" style="grid-template-columns: auto max-content">
    <div style="grid-column: 1 / 3; grid-row: 1"><span class="i" style="width:40px"></span><span class="i" style="width:10px"></span><span class="i" style="width:40px"></span></div>
    <div style="grid-column: 1 / 3; grid-row: 1"><span class="i" style="width:30px"></span><span class="i" style="width:10px"></span><span class="i" style="width:30px"></span></div>
    <div style="grid-column: 2; grid-row: 1"><span class="i" style="width:50px"></span></div>
  </div>
</div>
<div id="t-fixed-min-max-unconstrained" class="g" style="width: 300px; grid-template-columns: minmax(10px, min-content) max-content">
  <div style="grid-column: 1 / 3; grid-row: 1"><span class="i" style="width:50px"></span><span class="i" style="width:10px"></span><span class="i" style="width:20px"></span></div>
  <div style="grid-column: 2; grid-row: 1"><span class="i" style="width:30px"></span></div>
  <div style="grid-column: 2; grid-row: 1"><span class="i" style="width:50px"></span></div>
</div>
<!-- Passing Grid gutter controls from #457/#470 (grid-gutters-and-flex-content-001 patterns) -->
<div id="t-gutter-min" class="g" style="width: 100px; column-gap: 19px; grid-template-columns: min-content minmax(20px, min-content) 2fr">
  <div style="grid-column: 2 / span 2; height: 20px"></div>
  <div style="grid-area: 2 / 1 / auto / span 2; width: 40px; height: 20px"></div>
  <div style="grid-area: 3 / 1; width: 0; height: 0"></div>
</div>
<div id="t-gutter-max" class="g" style="width: 100px; column-gap: 19px; grid-template-columns: max-content minmax(20px, max-content) 1fr">
  <div style="grid-column: 2 / span 2; height: 20px"></div>
  <div style="grid-area: 2 / 1 / auto / span 2; width: 90px; height: 20px"></div>
  <div style="grid-area: 3 / 1; width: 0; height: 0"></div>
</div>
<!-- Safe static positioning overflow controls (#206 ID 1) in horizontal-tb and vertical-rl -->
<div id="t-safe-htb" class="g" style="width: 60px; height: 42px; grid-template-columns: 20px 20px 20px; grid-template-rows: 14px 14px 14px">
  <div class="a" style="position: absolute; grid-area: 2 / 2 / 3 / 3; align-self: safe center; justify-self: safe center; width: 21px; height: 21px"></div>
  <div class="b" style="position: absolute; grid-area: 2 / 2 / 3 / 3; align-self: safe center; justify-self: safe center; width: 33px; height: 35px"></div>
</div>
<div id="t-safe-vrl" class="g" style="writing-mode: vertical-rl; width: 42px; height: 60px; grid-template-columns: 20px 20px 20px; grid-template-rows: 14px 14px 14px">
  <div class="a" style="position: absolute; grid-area: 2 / 2 / 3 / 3; align-self: safe center; justify-self: safe center; width: 21px; height: 21px"></div>
</div>
<!-- Subgrid margin-left: auto controls (#206 ID 9) -->
<div id="t-subgrid-ml-auto" class="g" style="width: 200px; grid-template-columns: 100px 100px">
  <div style="display: grid; grid-column: 1 / -1; grid-template-columns: subgrid">
    <div class="a" style="grid-column: 1 / -1; margin-left: auto; width: 100px; height: 100px"></div>
  </div>
</div>
<div id="t-subgrid-ml-auto-rtl" class="g" style="direction: rtl; width: 200px; grid-template-columns: 100px 100px">
  <div style="display: grid; grid-column: 1 / -1; grid-template-columns: subgrid">
    <div class="a" style="grid-column: 1 / -1; margin-left: auto; width: 100px; height: 100px"></div>
  </div>
</div>`;

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage({viewport: {width: 800, height: 600}});

  // Part 1: Content-baseline shims, subgrid projection, and painted content-box checks.
  await page.setContent(baselinePage);
  const gotBase = await page.evaluate(() => {
    const out = {};
    for (const g of document.querySelectorAll('#cases > .g')) {
      const gr = g.getBoundingClientRect();
      const box = sel => {
        const r = g.querySelector(sel).getBoundingClientRect();
        return [r.x - gr.x, r.y - gr.y, r.width, r.height];
      };
      const aAbs = g.querySelector('.a').getBoundingClientRect();
      out[g.id] = {
        g: [gr.width, gr.height],
        cols: getComputedStyle(g).gridTemplateColumns,
        a: box('.a'), ai: box('.a i'), b: box('.b'), bi: box('.b i'),
        aAbs: [aAbs.x, aAbs.y, aAbs.width, aAbs.height],
      };
    }
    return out;
  });
  const png = await page.screenshot({clip: {x: 0, y: 0, width: 800, height: 600}});
  const rgb = colors(png, 800, 600);
  const errors = [];
  for (const [id, want] of Object.entries(baselineWant)) {
    const got = gotBase[id];
    if (!got) { errors.push(`${id}: missing`); continue; }
    if (got.cols !== want.cols) errors.push(`${id}: cols ${got.cols} != ${want.cols}`);
    for (const key of ['g', 'a', 'ai', 'b', 'bi']) {
      if (!want[key].every((v, k) => Math.abs(v - got[key][k]) < 0.2)) {
        errors.push(`${id}.${key}: ${got[key]} != ${want[key]}`);
      }
    }
    if (want.paintRel) {
      assert.ok(got.aAbs.every(Number.isInteger), `${id}: fractional paint bounds ${got.aAbs}`);
      const [ax, ay, aw, ah] = got.aAbs;
      let minX = 9999, maxX = -1, minY = 9999, maxY = -1, cnt = 0;
      for (let y = ay; y < ay + ah; y++) {
        for (let x = ax; x < ax + aw; x++) {
          const p = (y * 800 + x) * 3;
          const r = rgb[p], g = rgb[p + 1], b = rgb[p + 2];
          // Green content-box (#00cc00) or black marker (#000000) inside the blue border.
          if ((r === 0 && g === 204 && b === 0) || (r === 0 && g === 0 && b === 0)) {
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
            cnt++;
          }
        }
      }
      const gotPaint = cnt ? [minX - ax, minY - ay, maxX - minX + 1, maxY - minY + 1] : null;
      if (!gotPaint || !want.paintRel.every((v, k) => v === gotPaint[k])) {
        errors.push(`${id}.paintRel: ${JSON.stringify(gotPaint)} != ${JSON.stringify(want.paintRel)}`);
      }
    }
  }
  assert.deepEqual(errors, []);

  async function capturePadding(reference) {
    await page.setContent(paddingPage(reference));
    const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('article'), article =>
      Array.from(article.querySelectorAll('main, section, div, i'), element => {
        const r = element.getBoundingClientRect();
        return [r.x, r.y, r.width, r.height];
      })));
    return {boxes, pixels: colors(await page.screenshot(), 800, 600)};
  }
  const aligned = await capturePadding(false);
  const padded = await capturePadding(true);
  for (const [index, fixture] of paddingCases.entries()) {
    assert.deepEqual(aligned.boxes[index], padded.boxes[index], fixture.name);
  }
  const mismatch = aligned.pixels.findIndex((value, i) => value !== padded.pixels[i]);
  assert.equal(mismatch, -1, `content-box differs at RGB byte ${mismatch}`);

  // Part 2: Independent geometry controls for intrinsic tracks, gutters, safe staticpos, and subgrid margins.
  await page.setContent(controlPage);
  const ctrl = await page.evaluate(() => {
    const cols = id => getComputedStyle(document.getElementById(id)).gridTemplateColumns;
    const rel = (id, sel) => {
      const g = document.getElementById(id).getBoundingClientRect();
      const r = document.getElementById(id).querySelector(sel).getBoundingClientRect();
      return [r.x - g.x, r.y - g.y, r.width, r.height];
    };
    return {
      minMaxFixed: cols('t-min-max-fixed'),
      maxFixedAuto: cols('t-max-fixed-auto'),
      fixedMinMaxConstrained: cols('t-fixed-min-max-constrained'),
      autoMaxConstrained: cols('t-auto-max-constrained'),
      fixedMinMaxUnconstrained: cols('t-fixed-min-max-unconstrained'),
      gutterMin: cols('t-gutter-min'),
      gutterMax: cols('t-gutter-max'),
      safeHtbA: rel('t-safe-htb', '.a'),
      safeHtbB: rel('t-safe-htb', '.b'),
      safeVrlA: rel('t-safe-vrl', '.a'),
      subgridMlAuto: rel('t-subgrid-ml-auto', '.a'),
      subgridMlAutoRtl: rel('t-subgrid-ml-auto-rtl', '.a'),
    };
  });
  assert.deepEqual(ctrl, {
    minMaxFixed: '20px 70px',
    maxFixedAuto: '65px 25px',
    fixedMinMaxConstrained: '10px 70px',
    autoMaxConstrained: '0px 90px',
    fixedMinMaxUnconstrained: '10px 70px',
    gutterMin: '0px 21px 41px',
    gutterMax: '0px 71px 0px',
    safeHtbA: [20, 14, 21, 21],
    safeHtbB: [20, 14, 33, 35],
    // vertical-rl: row 2 (14..28 from right edge 42 => x = 14..28); safe start overflows toward block-end (left),
    // so right edge stays at 28 => x = 28 - 21 = 7; col 2 (y = 20..40) => safe start y = 20.
    safeVrlA: [7, 20, 21, 21],
    subgridMlAuto: [100, 0, 100, 100],
    subgridMlAutoRtl: [100, 0, 100, 100],
  });

  await browser.close();
} finally {
  host.kill();
  await exited;
}
console.log(`PASS ${Object.keys(baselineWant).length} grid content-baseline cases + ${paddingCases.length} padding comparisons + 12 controls on the ${native ? 'native' : 'Node'} host`);
