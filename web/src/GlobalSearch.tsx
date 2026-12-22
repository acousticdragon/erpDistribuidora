import { useEffect, useMemo, useRef, useState } from 'react';
import { get } from './api';
import { Icon } from './icons';

type Item = { key: string; kind: 'Pantalla' | 'Cliente' | 'Producto'; title: string; sub?: string; go: () => void };
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Buscador global (Ctrl+K): salta a una pantalla, abre un cliente o busca un producto, sin pasar por el menú. */
export function GlobalSearch({ routes, perms }: { routes: { path: string; label: string }[]; perms: string[] }) {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(''); const [i, setI] = useState(0);
  const [cust, setCust] = useState<any[]>([]); const [prod, setProd] = useState<any[]>([]); const loaded = useRef(false); const box = useRef<HTMLInputElement>(null);
  useEffect(() => { const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setOpen((o) => !o); } else if (e.key === 'Escape') setOpen(false); }; window.addEventListener('keydown', f); return () => window.removeEventListener('keydown', f); }, []);
  useEffect(() => {
    if (!open) return; setQ(''); setI(0); setTimeout(() => box.current?.focus(), 30); if (loaded.current) return; loaded.current = true;
    if (perms.includes('clientes.ver')) get('/customers').then((r: any[]) => setCust(r ?? [])).catch(() => {});
    if (perms.includes('productos.ver')) get('/products').then((r: any[]) => setProd(r ?? [])).catch(() => {});
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (path: string) => { setOpen(false); location.hash = `#/${path}`; };
  const items = useMemo<Item[]>(() => {
    const n = norm(q.trim()); const out: Item[] = [];
    for (const r of routes) if (!n || norm(r.label).includes(n)) out.push({ key: `r${r.path}`, kind: 'Pantalla', title: r.label, go: () => go(r.path) });
    if (n.length >= 2) {
      cust.filter((c) => norm(`${c.tradeName} ${c.code ?? ''} ${c.cuit ?? ''} ${c.address ?? ''}`).includes(n)).slice(0, 6).forEach((c) => out.push({ key: `c${c.id}`, kind: 'Cliente', title: c.tradeName, sub: [c.code, c.address].filter(Boolean).join(' · '), go: () => { sessionStorage.setItem('erp.openCustomer', c.id); go('clientes'); window.dispatchEvent(new Event('erp:open-customer')); } }));
      prod.filter((p) => norm(`${p.name} ${p.sku ?? ''} ${p.barcode ?? ''}`).includes(n)).slice(0, 6).forEach((p) => out.push({ key: `p${p.id}`, kind: 'Producto', title: p.name, sub: p.sku ?? '', go: () => { sessionStorage.setItem('erp.prodQ', p.name); go('productos'); window.dispatchEvent(new Event('erp:prod-q')); } }));
    }
    return out.slice(0, 14);
  }, [q, cust, prod, routes]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = (e: React.KeyboardEvent) => { if (e.key === 'ArrowDown') { e.preventDefault(); setI((x) => Math.min(x + 1, items.length - 1)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setI((x) => Math.max(x - 1, 0)); } else if (e.key === 'Enter' && items[i]) { e.preventDefault(); items[i].go(); } };
  return <>
    <button className="gs-btn" onClick={() => setOpen(true)} aria-label="Buscar en todo el sistema"><Icon n="buscar" size={16} /><span>Buscar</span><kbd>Ctrl K</kbd></button>
    {open && <div className="modal-bg gs-bg" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}><div className="gs" role="dialog" aria-modal="true" aria-label="Buscador global">
      <input ref={box} value={q} onChange={(e) => { setQ(e.target.value); setI(0); }} onKeyDown={key} placeholder="Buscá una pantalla, un cliente o un producto…" />
      <div className="gs-list">{items.map((it, n) => <button key={it.key} className={n === i ? 'on' : ''} onMouseEnter={() => setI(n)} onClick={it.go}><span className={`gs-k ${it.kind}`}>{it.kind}</span><b>{it.title}</b>{it.sub && <span className="muted">{it.sub}</span>}</button>)}
        {!items.length && <p className="muted" style={{ padding: 14 }}>No encontramos nada con “{q}”.</p>}</div>
      <div className="gs-f muted">↑ ↓ para moverte · Enter para abrir · Esc para cerrar</div></div></div>}
  </>;
}
