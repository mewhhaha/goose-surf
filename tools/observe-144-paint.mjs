// Local CSS Color 4 control, run after all timed comparisons.
import { chromium } from '../examples/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { colors } from './reference-png.mjs';
import assert from 'node:assert/strict';

const [label, root] = process.argv.slice(2);
const host = spawn('out/ks-serve', ['--port','0'], {stdio:['ignore','pipe','inherit']});
let browser;
const rows = [];
try {
  const [line] = await once(host.stdout,'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.contexts()[0].newPage();
  await page.setViewportSize({width:128,height:64});
  await page.setContent(`<!doctype html><style>
    body {margin:0; color:rgb(12, 34, 56)}
    #child {color:currentcolor; width:64px; height:64px; background-color:currentcolor}
    #grandchild {margin-left:64px; width:64px; height:64px; background-color:currentcolor}
  </style><div id="child"><div id="grandchild"></div></div>`);
  for (const rgb of [[12,34,56],[64,128,192]]) {
    const info = await page.evaluate(change => {
      if (change) document.body.style.color = 'rgb(64, 128, 192)';
      const seen = id => {
        const el = document.getElementById(id);
        const typed = el.computedStyleMap().get('color');
        const css = getComputedStyle(el);
        return {typed:[typed.constructor.name,String(typed)], resolved:css.color, background:css.backgroundColor};
      };
      return {declaration:document.styleSheets[0].cssRules[1].style.color, child:seen('child'), grandchild:seen('grandchild')};
    },rows.length > 0);
    const pixels = colors(await page.screenshot(),128,64);
    let wrong=0;
    for(let i=0;i<pixels.length;i+=3)
      if (pixels[i]!==rgb[0] || pixels[i+1]!==rgb[1] || pixels[i+2]!==rgb[2]) wrong++;
    rows.push({rgb,...info,wrong,total:pixels.length/3});
  }
} finally {
  await browser?.close();
  host.kill();
  writeFileSync(root+'/'+label+'-paint.json',JSON.stringify(rows,null,2));
  console.log(label, JSON.stringify(rows));
}
assert.equal(rows.length,2);
for(const row of rows){
  assert.equal(row.declaration,'currentcolor');
  const expected = 'rgb('+row.rgb.join(', ')+')';
  for(const el of [row.child,row.grandchild]){
    assert.equal(el.resolved,expected);
    assert.equal(el.background,expected);
  }
  assert.equal(row.wrong,0);
  if(label==='candidate') assert.deepEqual(row.child.typed,['CSSKeywordValue','currentcolor']);
}
