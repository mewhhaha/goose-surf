// CodeMirror 6 with JavaScript highlighting: a line typed, sometimes one removed.
import { basicSetup } from 'codemirror'; import { EditorView } from '@codemirror/view'; import { javascript } from '@codemirror/lang-javascript';
const line = i => `const value${i} = compute(${i}, "text ${i % 13}"); // note ${i}\n`;
const view = new EditorView({ doc: Array.from({ length: 300 }, (_, i) => line(i)).join(''), extensions: [basicSetup, javascript()], parent: document.getElementById('app') });
view.dom.style.height = '500px';
window.act = async i => { const at = view.state.doc.line(5 + i % 20).from; view.dispatch({ changes: { from: at, insert: line(i) }, selection: { anchor: at + 3 } }); const l = view.state.doc.line(100); view.dispatch({ changes: { from: l.from, to: l.to + 1 } }); view.dom.offsetHeight; await new Promise(r => setTimeout(r)); };
