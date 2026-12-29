// Tabulator with 100,000 rows and virtual scrolling: one jump each time.
import { TabulatorFull } from 'tabulator-tables';
const rows = Array.from({ length: +(new URLSearchParams(location.search).get('rows') ?? 100000) }, (_, id) => ({ id, name: 'customer ' + id, city: 'city ' + id % 500, total: id * 1.5, open: id % 3 == 0 }));
const t = new TabulatorFull('#app', { data: rows, height: 500, columns: ['id', 'name', 'city', 'total', 'open'].map(field => ({ title: field, field })) });
window.ready = new Promise(r => t.on('tableBuilt', r));
window.act = async i => { t.element.querySelector('.tabulator-tableholder').scrollTop = i * 7919 % (rows.length * 20); await new Promise(r => setTimeout(r)); };
