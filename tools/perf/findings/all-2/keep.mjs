// Writes the text of one row and reads its height, on pages that differ in one thing. Median ms of 30, 500 / 2000 rows.
// Which pages does the kept layout (src/ks_keep.goose, keep_fits) work for?
//   [BUILD=dir] node tools/perf/findings/all-2/keep.mjs [--chromium]
import { open } from './lib.mjs';
const { context, close } = await open();
// Name: [CSS, HTML before the rows, script, without a doctype]
const rows =n=>Array.from({length:n},(_,i)=>`<div class=r><b>Name ${i}</b><span>some text that says a little ${i}</span></div>`).join('');
const css ='.r{display:flex;gap:8px;padding:4px}span{flex:1}';
const pages = {
  plain:['','',''],scrolled:['','','scrollTo(0,500)'],'open dialog':['','<dialog>Hi</dialog>','document.querySelector("dialog").showModal()'],
  'open popover':['','<div popover id=p>Hi</div>','p.showPopover()'],'container query':['.w{container-type:inline-size}@container (min-width:300px){b{color:red}}','<div class=w>x</div>',''],
  '::first-letter':['h1::first-letter{font-size:2em}','<h1>Title</h1>',''],'fit-content':['.f{width:fit-content}','<div class=f>x</div>',''],
  'quirks page':['','','',1],'columns':['.c{columns:2}','<div class=c>a<br>b</div>',''],'anchor name':['.a{anchor-name:--a}','<div class=a>x</div>',''],
  'iframe':['','<iframe srcdoc="<p>x"></iframe>',''],'ruby':['','<ruby>x<rt>y</rt></ruby>',''],'math':['','<math><mi>x</mi></math>',''],'contain-intrinsic-size':['.i{content-visibility:auto;contain-intrinsic-size:auto 20px}','<div class=i>x</div>',''],
  'inline svg foreignObject':['','<svg><foreignObject width=9 height=9><p>x</p></foreignObject></svg>',''],':has(+)':['.zz:has(+ .q){color:red}','','']};
for (const [name, [style, html, script, quirks]] of Object.entries(pages)) {
  const times = [];
  for (const n of [500, 2000]) {
    const page = await context.newPage();
    await page.setContent((quirks ? '' : '<!doctype html>') + `<style>${css}${style}</style>${html}<main>${rows(n)}</main>`);
    times.push(await page.evaluate(async script => {
      document.body.offsetHeight; (0, eval)(script); document.body.offsetHeight;
      await new Promise(done => requestAnimationFrame(() => setTimeout(done, 0)));
      const rows = document.querySelector('main').children, times = [];
      for (let i = 0; i < 30; i++) {
        const text = rows[20 + i].lastChild, from = performance.now();
        text.textContent = 'changed ' + i; text.offsetHeight;
        times.push(performance.now() - from);
      }
      return times.sort((a, b) => a - b)[15].toFixed(1);
    }, script));
    await page.close();
  }
  console.log(name.padEnd(26), times.join(' / '));
}
await close();
