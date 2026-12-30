// React and react-router: 5 views that share a layout, switched again and again.
import React, { useState, useEffect, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createMemoryRouter, RouterProvider, Outlet, Link, useParams } from 'react-router-dom';
const word = i => 'order invoice customer shipment account payment region release branch review'.split(' ')[i % 10];
const Row = React.memo(({ r, onPick }) => <tr onClick={() => onPick(r.id)} className={r.id % 2 ? 'odd' : 'even'}><td>{r.id}</td><td><Link to={'/order/' + r.id}>{r.name}</Link></td><td>{r.total}</td><td><button aria-label={'open ' + r.id}>Open</button></td></tr>);
function List() { const { id } = useParams(), [picked, pick] = useState(0); const rows = useMemo(() => Array.from({ length: 50 }, (_, k) => ({ id: id * 50 + k, name: word(k) + ' ' + (id * 50 + k), total: (k * 7.31).toFixed(2) })), [id]); return <><p>Picked {picked}</p><table><tbody>{rows.map(r => <Row key={r.id} r={r} onPick={pick} />)}</tbody></table></>; }
function Order() { const { id } = useParams(), [text, set] = useState('note ' + id); useEffect(() => { const f = () => set('resized'); addEventListener('resize', f); const t = setInterval(f, 1e6); return () => { removeEventListener('resize', f); clearInterval(t); }; }, []); return <form>{Array.from({ length: 12 }, (_, k) => <label key={k}>{word(k)} <input value={text + k} onChange={e => set(e.target.value)} /></label>)}<h2>Order {id}</h2></form>; }
const Shell = () => <div><nav>{Array.from({ length: 8 }, (_, k) => <Link key={k} to={'/list/' + k}>{word(k)} </Link>)}</nav><main><Outlet /></main></div>;
const router = createMemoryRouter([{ path: '/', element: <Shell />, children: [{ path: 'list/:id', element: <List /> }, { path: 'order/:id', element: <Order /> }] }], { initialEntries: ['/list/0'] });
createRoot(document.getElementById('app')).render(<RouterProvider router={router} />);
window.act = async i => { await router.navigate(i % 2 ? '/order/' + i : '/list/' + i, { replace: true }); await new Promise(r => setTimeout(r)); };
