// Builds one page per editor from npm packages into out/perf-editors (about 40 s the first time, needs the npm registry).
//   node tools/perf/findings/editors/pages.mjs
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const dir = resolve(import.meta.dirname, '../../../../out/perf-editors');
const versions = {
 "@codemirror/lang-javascript": "^6.2.5",
 "@codemirror/state": "^6.7.6",
 "@codemirror/view": "^6.44.5",
 "@lexical/history": "^0.54.0",
 "@lexical/rich-text": "^0.54.0",
 "@tiptap/core": "^3.35.3",
 "@tiptap/pm": "^3.35.3",
 "@tiptap/starter-kit": "^3.35.3",
 "@xterm/addon-search": "^0.16.0",
 "@xterm/xterm": "^6.0.0",
 "@yaireo/tagify": "^4.39.0",
 "ckeditor5": "^49.3.2",
 "codemirror": "^6.0.2",
 "esbuild": "^0.28.2",
 "flatpickr": "^4.6.13",
 "lexical": "^0.54.0",
 "monaco-editor": "^0.58.0",
 "quill": "^2.0.3",
 "react": "^19.3.1",
 "react-dom": "^19.3.1",
 "slate": "^0.148.4",
 "slate-history": "^0.148.1",
 "slate-react": "^0.148.2",
 "tom-select": "^2.7.0",
 "tinymce": "^8.12.0"
};
// Words of the document, its number of paragraphs or lines (?n=) and where the editor goes.
const start = "const W=\"the quick brown fox jumps over a lazy dog while seven wizards mix strong potions near quiet rivers\".split(\" \");window.para=(i,n=40)=>Array.from({length:n},(_,k)=>W[(i*7+k*3)%W.length]).join(\" \")+\".\";const N=+(new URLSearchParams(location.search).get(\"n\")||300);const root=document.getElementById(\"root\");";
// Per page: imports, then the script.
const pages = {
  tiptap: ["import {Editor} from '@tiptap/core'; import S from '@tiptap/starter-kit';",
    "window.ed=new Editor({element:root,extensions:[S],content:Array.from({length:N},(_,i)=>i%10?`<p>${para(i)} <strong>bold</strong> text</p>`:`<h2>Heading ${i}</h2>`).join('')});window.ready=1;"],
  cm: ["import {basicSetup,EditorView} from 'codemirror'; import {javascriptLanguage,javascript} from '@codemirror/lang-javascript';",
    "window.ed=new EditorView({parent:root,extensions:[basicSetup,javascript()],doc:Array.from({length:N},(_,i)=>`function f${i}(a, b) { const x = a * ${i} + b; return \"value \" + x; } // ${para(i,6)}`).join('\\n')});window.P=javascriptLanguage.parser;window.ready=1;"],
  monaco: ["import * as monaco from 'monaco-editor/editor/editor.api.js'; import 'monaco-editor/editor/editor.main.js'; import 'monaco-editor/languages/definitions/javascript/register.js';",
    "root.style.height='600px';self.MonacoEnvironment={getWorker(){return new Worker(URL.createObjectURL(new Blob(['onmessage=()=>{}'])))}};window.ed=monaco.editor.create(root,{language:'javascript',value:Array.from({length:N},(_,i)=>`function f${i}(a, b) { const x = a * ${i} + b; return \"value \" + x; } // ${para(i,6)}`).join('\\n')});window.ready=1;"],
  lexical: ["import {createEditor,$getRoot,$createParagraphNode,$createTextNode} from 'lexical'; import {registerRichText} from '@lexical/rich-text'; import {registerHistory,createEmptyHistoryState} from '@lexical/history';",
    "root.contentEditable=true;const ed=window.ed=createEditor({onError(e){throw e}});ed.setRootElement(root);registerRichText(ed);registerHistory(ed,createEmptyHistoryState(),300);ed.update(()=>{const r=$getRoot();r.clear();for(let i=0;i<N;i++)r.append($createParagraphNode().append($createTextNode(para(i))))},{discrete:true});window.ready=1;"],
  quill: ["import Quill from 'quill'; import 'quill/dist/quill.snow.css';",
    "window.ed=new Quill(root,{theme:'snow',modules:{toolbar:true}});ed.setContents(Array.from({length:N},(_,i)=>[{insert:para(i)+' '},{insert:'bold',attributes:{bold:true}},{insert:'\\n'}]).flat());window.ready=1;"],
  slate: ["import React,{useMemo} from 'react'; import {createRoot} from 'react-dom/client'; import {createEditor} from 'slate'; import {Slate,Editable,withReact} from 'slate-react'; import {withHistory} from 'slate-history';",
    "const v=Array.from({length:N},(_,i)=>({type:'p',children:[{text:para(i)}]}));function A(){const e=useMemo(()=>window.ed=withHistory(withReact(createEditor())),[]);return <Slate editor={e} initialValue={v}><Editable id=\"ed\"/></Slate>}createRoot(root).render(<A/>);const t=()=>document.getElementById('ed')?.childElementCount>=1?window.ready=1:setTimeout(t,5);t();"],
  ck: ["import {ClassicEditor,Essentials,Paragraph,Bold,Italic,Heading,List} from 'ckeditor5'; import 'ckeditor5/ckeditor5.css';",
    "ClassicEditor.create(root,{licenseKey:'GPL',plugins:[Essentials,Paragraph,Bold,Italic,Heading,List],toolbar:['bold','italic','heading','undo'],initialData:Array.from({length:N},(_,i)=>`<p>${para(i)} <strong>bold</strong></p>`).join('')}).then(e=>{window.ed=e;window.ready=1});"],
  xterm: ["import {Terminal} from '@xterm/xterm'; import '@xterm/xterm/css/xterm.css';",
    "const t=window.ed=new Terminal({cols:120,rows:40,scrollback:5000});t.open(root);t.onData(d=>t.write(d));window.log=n=>new Promise(r=>{let s='';for(let i=0;i<n;i++)s+=`\\x1b[3${i%8}m${String(i).padStart(6)}\\x1b[0m ${para(i,12)}\\r\\n`;t.write(s,r)});window.ready=1;"],
  tags: ["import TS from 'tom-select'; import 'tom-select/dist/css/tom-select.css'; import fp from 'flatpickr'; import 'flatpickr/dist/flatpickr.css'; import Tagify from '@yaireo/tagify'; import '@yaireo/tagify/dist/tagify.css';",
    "root.innerHTML='<select id=s multiple>'+Array.from({length:N},(_,i)=>`<option value=${i}>${para(i,2)} ${i}</option>`).join('')+'</select><input id=d><input id=t>';window.ed=new TS('#s',{maxOptions:200});window.fp=fp('#d',{enableTime:false});window.tg=new Tagify(document.getElementById('t'),{whitelist:Array.from({length:N},(_,i)=>para(i,2)+i)});window.ready=1;"],
};
mkdirSync(dir + '/src', { recursive: true });
writeFileSync(dir + '/package.json', JSON.stringify({ private: true, dependencies: versions }));
if (!existsSync(dir + '/node_modules/esbuild')) execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit' });
for (const [name, [imports, body]] of Object.entries(pages)) {
  writeFileSync(`${dir}/src/${name}.jsx`, `${imports}\n${start}\n${body}`);
  execFileSync(process.execPath, [dir + '/node_modules/esbuild/bin/esbuild', `src/${name}.jsx`, '--bundle', '--minify-whitespace', '--jsx=automatic',
    `--outfile=${name}.js`, '--loader:.ttf=dataurl', '--loader:.svg=dataurl', '--define:process.env.NODE_ENV="production"', '--log-level=error'], { cwd: dir, stdio: 'inherit' });
  if (!existsSync(`${dir}/${name}.css`)) writeFileSync(`${dir}/${name}.css`, '');
  writeFileSync(`${dir}/${name}.html`, `<!doctype html><html lang=en><meta charset=utf-8><link rel=stylesheet href=${name}.css><style>body{font:14px Arial}</style><h1>Doc</h1><div id=root></div><script src=${name}.js></script>`);
}
cpSync(dir + '/node_modules/tinymce', dir + '/tinymce', { recursive: true });
// tiny edits in a frame, tinyinline the same text in the page itself.
for (const [name, extra, tag] of [['tiny', 'height:600,', 'textarea'], ['tinyinline', 'inline:true,', 'div']]) writeFileSync(`${dir}/${name}.html`,
  `<!doctype html><html lang=en><meta charset=utf-8><${tag} id=root></${tag}><script src=tinymce/tinymce.min.js></script><script>${start}tinymce.init({target:root,license_key:"gpl",${extra}plugins:"lists table",setup(e){e.on("init",()=>{e.setContent(Array.from({length:N},(_,i)=>"<p>"+para(i)+" <b>bold</b></p>").join(""));window.ed=e;window.ready=1})}})</script>`);
console.log('Pages in ' + dir);
