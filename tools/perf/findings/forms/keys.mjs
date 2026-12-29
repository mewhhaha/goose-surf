// Keys in a text field, a textarea and an editor, beside SIZE rows that do not change.
const N=Number(process.env.SIZE ?? 3000);
export default async({page,phase})=>{
 await page.setContent('<!doctype html><style>body{font:14px Arial}</style><input id=i><textarea id=t></textarea><div id=e contenteditable><p>Some text here to walk over with the cursor keys</p></div><button id=b>b</button><main>'+Array.from({length:N},(_, i)=>`<div class=r>row ${i} <span>text</span></div>`).join('')+'</main>');
 const keys=async k=>{for(let i=0;i<20;i++)await page.keyboard.press(k)};
 await page.evaluate(()=>1);
 await phase('evaluate x20',async()=>{for(let i=0;i<20;i++)await page.evaluate(()=>1)});
 await page.focus('#b'); await phase('press a, button',()=>keys('a'));
 await page.focus('#i'); await phase('press a, input',()=>keys('a')); await phase('left, input',()=>keys('ArrowLeft'));
 await phase('type 20, input',()=>page.keyboard.type('aaaaaaaaaaaaaaaaaaaa'));
 await page.focus('#t'); await phase('press a, textarea',()=>keys('a')); await phase('left, textarea',()=>keys('ArrowLeft'));
 await page.evaluate(()=>{e.focus();getSelection().collapse(e.firstChild.firstChild,3)}); await phase('press a, editable',()=>keys('a')); await phase('space, editable',()=>keys(' '));await phase('left, editable',()=>keys('ArrowLeft'));await phase('ctrl+right, editable',()=>keys('Control+ArrowRight'));
 await phase('tab',()=>keys('Tab'));
};
