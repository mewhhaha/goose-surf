// Quill: rich text appended and the oldest removed.
import Quill from 'quill'; const el = document.getElementById('app'); const q = new Quill(el, { modules: { history: { maxStack: 50 } } });
q.setContents(Array.from({ length: 100 }, (_, i) => ({ insert: 'line ' + i + ' of the text\n' })));
window.act = async i => { q.insertText(q.getLength() - 1, 'Added ' + i + ' with ', { bold: i % 2 == 0 }, 'user'); q.insertText(q.getLength() - 1, 'a link\n', { link: 'https://example.test/' + i }, 'user'); q.deleteText(0, q.getText().indexOf('\n') + 1, 'user'); el.offsetHeight; await new Promise(r => setTimeout(r)); };
