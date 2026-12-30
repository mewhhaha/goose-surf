// AG Grid with 5,000 rows, 20 of them updated each time.
import { createGrid } from 'ag-grid-community'; import 'ag-grid-community/styles/ag-grid.css'; import 'ag-grid-community/styles/ag-theme-quartz.css';
const el = document.getElementById('app'); el.className = 'ag-theme-quartz'; el.style.cssText = 'height:600px;width:1000px';
const rows = Array.from({ length: 5000 }, (_, i) => ({ id: i, name: 'asset ' + i, price: i * 1.37 % 900, volume: i * 31 % 10000, change: 0, venue: 'v' + i % 12 }));
const api = createGrid(el, { rowData: rows, getRowId: p => String(p.data.id), columnDefs: ['id', 'name', 'price', 'volume', 'change', 'venue'].map(field => ({ field, sortable: true, filter: true, enableCellChangeFlash: field === 'price' })) });
window.act = async i => { api.applyTransaction({ update: Array.from({ length: 20 }, (_, k) => { const n = k < 10 ? k : (i * 20 + k) % 5000; return { ...rows[n], price: (i * 3 + k) % 900, change: i }; }) }); if (i % 20 == 0) api.ensureIndexVisible(i * 7 % 200); await new Promise(r => setTimeout(r)); };
