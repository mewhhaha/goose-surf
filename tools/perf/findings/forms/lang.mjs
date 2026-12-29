// SIZE rows with inline elements, fields or curly quotes, on a page with and without a lang attribute.
const N=Number(process.env.SIZE ?? 2000);
export default async({page,phase})=>{
 for(const [n,a] of [['no lang',''],['lang=en',' lang=en']]) for (const [k,row] of [['<b>',i=>`<p>row ${i} some <b>more text</b> to break into words</p>`],['<input>',i=>`<div>row ${i} <input> after</div>`],['curly',i=>`<p>row ${i} some \u201cmore\u201d text\u2019s to break</p>`]]){
 await phase('load '+k+', '+n,async()=>{await page.setContent(`<!doctype html><html${a}><style>body{font:14px Arial}</style>`+Array.from({length:N},(_, i)=>row(i)).join(''));await page.evaluate(()=>document.body.offsetHeight)});
 await phase('layout x5 '+k+', '+n,()=>page.evaluate(()=>{for(let i=0;i<5;i++){document.body.style.paddingLeft=(i&1)+'px';document.body.offsetHeight}}));}
};
