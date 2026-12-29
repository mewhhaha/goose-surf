// Small changes to one form control, a layout read after each, beside SIZE rows that do not change.
const N=Number(process.env.SIZE ?? 4000);
export default async({page,phase})=>{
 await page.setContent('<!doctype html><style>body{font:14px Arial}</style><form id=f><input id=i><input type=checkbox id=c><select id=s><option>a<option>b</select><input type=range id=g><input type=radio name=r id=r1><input type=radio name=r id=r2><button id=b type=button>x</button></form>'+Array.from({length:N},(_, i)=>`<div class=r>row ${i} <span>text</span></div>`).join(''));
 const t=(name,fn)=>phase(name,()=>page.evaluate(fn));
 await t('nothing, layout x20',()=>{for(let k=0;k<20;k++)c.offsetTop});
 await t('input.value, layout x20',()=>{for(let k=0;k<20;k++){i.value='v'+k;c.offsetTop}});
 await t('checkbox.checked, layout x20',()=>{for(let k=0;k<20;k++){c.checked=!c.checked;i.offsetTop}});
 await t('checkbox.click(), layout x20',()=>{for(let k=0;k<20;k++){c.click();i.offsetTop}});
 await t('select.value, layout x20',()=>{for(let k=0;k<20;k++){s.value=k&1?'a':'b';i.offsetTop}});
 await t('setSelectionRange, layout x20',()=>{for(let k=0;k<20;k++){i.setSelectionRange(k%3,k%3);c.offsetTop}});
 await t('focus(), x20',()=>{for(let k=0;k<20;k++){(k&1?i:c).focus()}});
 await t('focus() button/checkbox, x20',()=>{for(let k=0;k<20;k++){(k&1?b:c).focus()}});
 await t('style.color, layout x20',()=>{for(let k=0;k<20;k++){b.style.color=k&1?'red':'blue';i.offsetTop}});
 await t('text change, layout x20',()=>{for(let k=0;k<20;k++){b.textContent='b'+k%10;i.offsetTop}});
};
