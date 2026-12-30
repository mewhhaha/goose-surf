// The steps this area is about. Each gets a page with ROWS table rows, a button in each.
export const page_html = rows => `<!doctype html><title>Orders</title><style>body{font:14px/1.5 sans-serif;margin:0;color:#222}header{background:#235;padding:12px}nav a{color:#fff}
main{max-width:900px;margin:auto}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left}
tr:nth-child(even){background:#f6f8fa}button{border:1px solid #888;border-radius:4px;padding:4px 10px}</style>
<header><nav aria-label=Main><a href=/>Home</a> <a href=/orders>Orders</a></nav></header>
<main><h1>Orders</h1><form><label>Search <input name=q></label><label>Status <select name=s><option>Any<option>Open<option>Paid</select></label>
<label><input type=checkbox name=late> Late only</label><button type=button>Add order</button></form>
<p role=status>Ready</p><table><thead><tr><th>Number<th>Customer<th>Total<th></thead><tbody>${Array.from({ length: rows }, (_, i) =>
  `<tr data-testid="row-${i}"><td>#${1000 + i}</td><td>Customer ${i}</td><td>${(i * 3.5).toFixed(2)}</td><td><button aria-label="Open ${i}">Open</button></td></tr>`).join('')}</tbody></table></main><script>
document.querySelector('tbody').onclick=e=>{if(e.target.matches('button'))document.querySelector('[role=status]').textContent=e.target.getAttribute('aria-label')};
document.querySelector('[name=q]').oninput=e=>document.querySelector('[role=status]').textContent='Searching '+e.target.value</script>`;
const times = async (n, f) => { for (let i = 0; i < n; i++) await f(i); };
let n = 0;
export const cases = {
  role: [200, p => times(20, i => p.getByRole('button', { name: `Open ${i}`, exact: true }).click())],
  'role-count': [200, p => times(20, i => p.getByRole('button', { name: `Open ${i}`, exact: true }).count())],
  testid: [200, p => times(20, i => p.getByTestId(`row-${i}`).locator('button').click())],
  text: [200, p => times(20, i => p.getByText(`Customer ${i}`).count())],
  aria: [2000, p => p.locator('body').ariaSnapshot()],
  fill: [200, p => times(20, i => p.getByLabel('Search').fill('text ' + i + n++))],
  'text-content': [200, async p => { for (const r of (await p.locator('tbody tr').all()).slice(0, 50)) await r.textContent(); }],
  trace: [200, p => times(10, i => p.getByTestId('row-' + i).locator('button').click()),
    p => p.context().tracing.start({ snapshots: true }), p => p.context().tracing.stop()],
};
