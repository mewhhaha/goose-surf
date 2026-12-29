// SIZE questions with four radio buttons each, with and without an :invalid rule.
const Q=Number(process.env.SIZE ?? 400);
export default async({page,phase})=>{
 for(const [name,css] of [['no rule',''],[':invalid rule','input:invalid{outline:1px solid red}'],[':checked rule','input:checked{outline:1px solid red}']]){
 const html='<!doctype html><style>'+css+'</style><form id=f>'+Array.from({length:Q},(_, q)=>`<fieldset>${[1,2,3,4].map(v=>`<label><input type=radio name=q${q} value=${v} required>${v}</label>`).join('')}</fieldset>`).join('')+'</form>';
 await phase('load, '+name,async()=>{await page.setContent(html);await page.evaluate(()=>f.offsetHeight)});
 await phase('5 x check + layout, '+name,()=>page.evaluate(()=>{for(let i=0;i<5;i++){f.querySelectorAll('input')[i*4+1].checked=true;f.offsetHeight}}));
 await phase('screenshot, '+name,async()=>{await page.screenshot()});
 await phase('5 x page.check, '+name,async()=>{for(let i=10;i<15;i++)await page.check(`input[name=q${i}][value="3"]`)});
 }
};
