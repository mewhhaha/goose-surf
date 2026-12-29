// Text and copy of a range over SIZE paragraphs.
const N=Number(process.env.SIZE ?? 2000);
export default async({page,phase})=>{
 for(const [k,open] of [['body',''],['nested','<main>']]){
 await page.setContent('<!doctype html><style>body{font:14px Arial}</style>'+open+Array.from({length:N},(_, i)=>`<p>row ${i} <b>x</b></p>`).join(''));
 await phase('range.toString, '+k,()=>page.evaluate(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('main')||document.body);return r.toString().length}));
 await phase('select all + toString, '+k,()=>page.evaluate(()=>{getSelection().selectAllChildren(document.querySelector('main')||document.body);return getSelection().toString().length}));
 await phase('cloneContents, '+k,()=>page.evaluate(()=>getSelection().getRangeAt(0).cloneContents().childNodes.length));
 await phase('ctrl+c, '+k,()=>page.keyboard.press('Control+c'));
 await phase('type key with selection, '+k,()=>page.keyboard.press('a'));
 }
};
