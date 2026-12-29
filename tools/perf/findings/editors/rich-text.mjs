// Select all in a contenteditable of SIZE paragraphs, then delete it, type over it, copy and paste it, or fill() it.
const W='the quick brown fox jumps over a lazy dog while seven wizards mix strong potions'.split(' ');const para=(i,n=40)=>Array.from({length:n},(_,k)=>W[(i*7+k*3)%W.length]).join(' ');
const N=+(process.env.SIZE??200);
export default async({page,phase})=>{
 for(const [kind,html] of [['p',`<div id=e contenteditable>${Array.from({length:N},(_,i)=>`<p>${para(i)}</p>`).join('')}</div>`],['pre-wrap',`<div id=e contenteditable style="white-space:pre-wrap">${Array.from({length:N},(_,i)=>para(i)).join('\n')}</div>`]]){
  const set=()=>page.setContent('<!doctype html><html lang=en><style>body{font:14px Arial}</style>'+html);const p=(n,f)=>phase(kind+': '+n,f);const all=()=>page.evaluate(()=>{e.focus();getSelection().selectAllChildren(e);e.offsetHeight});
  await set();await all();await p('Backspace on all',()=>page.keyboard.press('Backspace'));
  await set();await all();await p('type x over all',()=>page.keyboard.press('x'));
  await set();await all();await p('Ctrl+C',()=>page.keyboard.press('Control+c'));
  await p('Ctrl+End',()=>page.keyboard.press('Control+End'));
  await p('Ctrl+V',()=>page.keyboard.press('Control+v'));
  if(kind=='p'){await set();await p('fill',()=>page.locator('#e').fill('short text'));}
 }};
