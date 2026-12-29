// Vitest browser mode with small React suites, Goose Surf and Chromium by turns. Seconds as Vitest prints them, median.
//   node vitest.mjs [SUITE...] [--runs 5]     suites: tiny, react, rows, testing-library
// Installs React and Vitest from npm into out/automation-vitest the first time (about 30 s).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), dir = root + 'out/automation-vitest/';
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const argv = process.argv.slice(2), at = argv.indexOf('--runs'), runs = at < 0 ? 5 : +argv.splice(at, 2)[1];
const put = (name, text) => { mkdirSync((dir + name).replace(/[^/]+$/, ''), { recursive: true }); writeFileSync(dir + name, text); };
if (!existsSync(dir + 'node_modules')) {
  put('package.json', JSON.stringify({ private: true, type: 'module', dependencies: { vitest: '5.1.2', '@vitest/browser-playwright': '5.1.2', '@playwright/test': '1.65.1', react: '19', 'react-dom': '19', 'vitest-browser-react': '*', '@vitejs/plugin-react': '*', '@testing-library/react': '*', '@testing-library/dom': '*', '@testing-library/user-event': '*' } }));
  execFileSync('npm', ['i', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit' });
}
put('vitest.config.mjs', `import { playwright } from '@vitest/browser-playwright'; import react from '@vitejs/plugin-react';
export default { plugins: [react()], server: { watch: null }, optimizeDeps: { include: ['react', 'react-dom/client', 'react/jsx-dev-runtime', 'vitest-browser-react', '@testing-library/react', '@testing-library/user-event'] },
  test: { include: ['tests/' + process.env.SUITE + '/*.test.jsx'], browser: { enabled: true, headless: true, screenshotFailures: false, provider: playwright({ launchOptions: { executablePath: process.env.BIN } }), instances: [{ browser: 'chromium' }] } } };`);
put('src/Todo.jsx', `import { useState } from 'react';
export function Todo({ initial = [] }) {
  const [items, set] = useState(initial), [text, setText] = useState(''), [f, setF] = useState('all');
  const shown = items.filter(i => f === 'all' || (f === 'done') === i.done);
  return <section><h2>Todo</h2>
    <form onSubmit={e => { e.preventDefault(); if (text) set([...items, { id: items.length, text, done: false }]); setText(''); }}>
      <label>New item <input value={text} onChange={e => setText(e.target.value)} /></label><button>Add</button></form>
    <div role="tablist">{['all', 'done', 'open'].map(x => <button key={x} role="tab" aria-selected={x === f} onClick={() => setF(x)}>{x}</button>)}</div>
    <ul>{shown.map(i => <li key={i.id}><label><input type="checkbox" checked={i.done} readOnly /> {i.text}</label></li>)}</ul>
    <p role="status">{items.filter(i => !i.done).length} left</p></section>;
}`);
rmSync(dir + 'tests', { recursive: true, force: true });
const head = `import { expect, test } from 'vitest'; import { page, userEvent } from 'vitest/browser'; import { render } from 'vitest-browser-react'; import { Todo } from '../../src/Todo.jsx';\n`;
for (let i = 0; i < 40; i++) put(`tests/tiny/${i}.test.jsx`, `import { expect, test } from 'vitest'; test('dom', () => { document.body.innerHTML = '<p>${i}</p>'; expect(document.querySelector('p').textContent).toBe('${i}'); });`);
for (let i = 0; i < 20; i++) put(`tests/react/${i}.test.jsx`, head + `test('adds', async () => { await render(<Todo />); await page.getByLabelText('New item').fill('milk'); await page.getByRole('button', { name: 'Add' }).click(); await expect.element(page.getByText('milk')).toBeVisible(); await expect.element(page.getByRole('status')).toHaveTextContent('1 left'); });
test('filters', async () => { await render(<Todo initial={[{ id: 0, text: 'a', done: false }, { id: 1, text: 'b', done: true }]} />); await page.getByRole('tab', { name: 'open' }).click(); await expect.element(page.getByRole('listitem')).toHaveTextContent('a'); });
test('types', async () => { await render(<Todo />); await userEvent.type(page.getByLabelText('New item'), 'hello goose'); await expect.element(page.getByLabelText('New item')).toHaveValue('hello goose'); });`);
for (let i = 0; i < 4; i++) put(`tests/rows/${i}.test.jsx`, head + `for (let k = 0; k < 2; k++) test('renders 400 rows ' + k, async () => { for (let j = 0; j < 3; j++) { const r = await render(<Todo initial={Array.from({ length: 400 }, (_, i) => ({ id: i, text: 'item ' + i, done: i % 3 === 0 }))} />); expect(r.container.querySelectorAll('li').length).toBe(400); await r.unmount(); } });`);
for (let i = 0; i < 10; i++) put(`tests/testing-library/${i}.test.jsx`, `import { afterEach, expect, test } from 'vitest'; import { cleanup, render, screen } from '@testing-library/react'; import user from '@testing-library/user-event'; import { Todo } from '../../src/Todo.jsx';
afterEach(cleanup); for (let k = 0; k < 10; k++) test('todo ' + k, async () => { render(<Todo />); await user.type(screen.getByLabelText('New item'), 'item ' + k); await user.click(screen.getByRole('button', { name: 'Add' })); expect(screen.getByText('item ' + k)).toBeTruthy(); });`);
for (const suite of argv.length ? argv : ['tiny', 'react', 'rows', 'testing-library']) {
  const got = { goose: [], chromium: [] };
  for (let i = -1; i < runs; i++) for (const kind of i < 0 ? ['chromium'] : ['goose', 'chromium']) {
    const r = spawnSync(dir + 'node_modules/.bin/vitest', ['run', '--reporter=dot'], { cwd: dir, env: { ...process.env, SUITE: suite, BIN: bins[kind] }, encoding: 'utf8', timeout: 90000 });
    const s = +/Duration\s+(?:\x1b\[\d+m)*\s*([\d.]+)s/.exec(r.stdout)?.[1];
    if (i >= 0) got[kind].push(r.status ? NaN : s);
  }
  const mid = a => a.sort((x, y) => x - y)[a.length >> 1];
  console.log(suite.padEnd(16), 'goose', mid(got.goose), ' chromium', mid(got.chromium), '  all', JSON.stringify(got));
}
