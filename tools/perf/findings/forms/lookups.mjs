// Lookups and validation by script. SIZE fields, then SIZE radio groups of four.
const N=Number(process.env.SIZE ?? 400);
export default async({page,phase})=>{
 const mk=(n,f)=>page.setContent('<!doctype html><form id=f>'+Array.from({length:n},(_, i)=>f(i)).join('')+'</form>');
 await mk(N,i=>`<p><label for=i${i}>L${i}</label><input name=n${i} id=i${i} value=${i}></p>`);
 const t=(name,fn)=>phase(name,()=>page.evaluate(fn,N));
 await t('form.elements[name], all',n=>{let s=0;for(let i=0;i<n;i++)s+=f.elements['n'+i].value.length;return s});
 await t('form.name, all',n=>{let s=0;for(let i=0;i<n;i++)s+=f['n'+i].value.length;return s});
 await t('form.elements[i], all',n=>{let s=0;for(let i=0;i<f.elements.length;i++)s+=f.elements[i].value.length;return s});
 await t('elements[name].value= , all',n=>{for(let i=0;i<n;i++)f.elements['n'+i].value='x'+i});
 await t('input.labels, all',n=>{let s=0;for(const i of f.querySelectorAll('input'))s+=i.labels.length;return s});
 await t('FormData',n=>[...new FormData(f)].length);
 await t('checkValidity',n=>f.checkValidity());
 await t('reset',n=>f.reset());
 await t('disable all',n=>{for(const i of f.querySelectorAll('input'))i.disabled=true});
 await mk(N,i=>`<fieldset>${[1,2,3,4].map(v=>`<label><input type=radio name=q${i} value=${v} required ${v==2?'checked':''}>${v}</label>`).join('')}</fieldset>`);
 await t('radios: checkValidity',n=>f.checkValidity());
 await t('radios: FormData',n=>[...new FormData(f)].length);
 await t('radios: checked= , one each',n=>{for(const i of f.querySelectorAll('input[value="3"]'))i.checked=true});
 await t('radios: click(), one each',n=>{for(const i of f.querySelectorAll('input[value="4"]'))i.click()});
 await t('radios: :invalid',n=>f.querySelectorAll(':invalid').length);
 await phase('radios: layout',()=>page.evaluate(()=>{f.offsetHeight;const s=document.createElement('style');s.textContent=':invalid{color:red}';document.head.append(s);f.offsetHeight;for(let i=0;i<5;i++){f.elements[i*5+1].checked^=1;f.offsetHeight}}));
};
