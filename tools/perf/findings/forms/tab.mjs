// Tab on a page with SIZE rows of a link and a button, and one thing that decides which path is taken.
const N=Number(process.env.SIZE ?? 1000);
export default async({page,phase})=>{
 for(const [name,extra] of [['no tabindex',''],['one tabindex=1','<a href=# tabindex=1>first</a>'],['one tabindex=0','<a href=# tabindex=0>first</a>'],['an open popover','<button popovertarget=pp id=pb>x</button><div popover id=pp>hi</div>'],['focusgroup','<div focusgroup=toolbar><button>1</button><button>2</button></div>']]){
  await page.setContent('<!doctype html><style>body{font:14px Arial}</style>'+extra+Array.from({length:N},(_, i)=>`<div><a href="#${i}">Link ${i}</a> <button>B${i}</button></div>`).join(''));
  if(extra.includes('popover'))await page.click('#pb');
  await phase('Tab x20, '+name,async()=>{for(let i=0;i<20;i++)await page.keyboard.press('Tab')});
 }
};
