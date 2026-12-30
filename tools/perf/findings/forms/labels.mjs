// input.labels, and so Playwright's getByLabel and getByRole, look at every label for each field. SIZE fields.
const N=Number(process.env.SIZE ?? 400);
export default async({page,phase})=>{
 await page.setContent('<!doctype html><form id=f>'+Array.from({length:N},(_, i)=>`<p><label for=i${i}>Label ${i}</label><input id=i${i}></p>`).join('')+'</form>');
 await phase('getByLabel().fill x3',async()=>{for(let i=0;i<3;i++)await page.getByLabel('Label '+(i*20+1),{exact:true}).fill('x')});
 await phase('getByRole(textbox) x3',async()=>{for(let i=0;i<3;i++)await page.getByRole('textbox',{name:'Label '+(i*20+1),exact:true}).fill('x')});
};
