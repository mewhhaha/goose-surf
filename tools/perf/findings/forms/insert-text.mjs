// Text of SIZE characters inserted at once into a contenteditable element.
const N=Number(process.env.SIZE??1000);
export default async({page,phase})=>{
 await page.setContent('<!doctype html><div id=e contenteditable><p>Some text</p></div>');
 await page.evaluate(()=>{e.focus();getSelection().selectAllChildren(e.firstChild);getSelection().collapseToEnd()});
 await phase('insertText via CDP',async()=>{await page.keyboard.insertText('word '.repeat(N/5))});
 await page.evaluate(()=>{e.innerHTML='<p>Some text</p>';getSelection().selectAllChildren(e.firstChild);getSelection().collapseToEnd()});
 await phase('execCommand insertText',()=>page.evaluate(n=>{document.execCommand('insertText',false,'word '.repeat(n/5));return e.textContent.length},N));
 await page.evaluate(()=>{e.innerHTML='<p>Some text</p>';getSelection().selectAllChildren(e.firstChild);getSelection().collapseToEnd()});
 await phase('no whitespace',()=>page.evaluate(n=>{document.execCommand('insertText',false,'words'.repeat(n/5))},N));
};
