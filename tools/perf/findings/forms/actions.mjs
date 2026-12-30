// What Playwright's actions cost on an almost empty page. They wait for animation frames.
export default async({page,phase})=>{
 await page.setContent('<!doctype html><button id=b>b</button><input id=i><input type=checkbox id=c><input type=radio id=r><select id=s><option>a<option>b</select>');
 const t=async(n,f)=>{await phase(n,async()=>{for(let i=0;i<10;i++)await f(i)})};
 await t('raf x2, x10',()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
 await t('click x10',()=>page.click('#b'));
 await t('hover x10',()=>page.hover('#b'));
 await t('mouse.click x10',()=>page.mouse.click(10,10));
 await t('fill x10',()=>page.fill('#i','abc'));
 await t('check/uncheck x10',i=>i&1?page.uncheck('#c'):page.check('#c'));
 await t('selectOption x10',i=>page.selectOption('#s',i&1?'a':'b'));
 await t('press x10',()=>page.press('#i','a'));
};
