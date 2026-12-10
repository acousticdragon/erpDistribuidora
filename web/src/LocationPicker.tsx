import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { Btn } from './ui';

export type Pt = { lat: string; lng: string } | null;
const pin = L.divIcon({ className: '', iconSize: [30, 40], iconAnchor: [15, 38], html: '<svg width="30" height="40" viewBox="0 0 30 40"><path d="M15 38C15 38 2 24 2 14a13 13 0 0 1 26 0c0 10-13 24-13 24z" fill="#0f766e" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>' });
const fix = (n: number) => n.toFixed(6);

/** Marca la ubicación de un cliente: tocar el mapa, arrastrar el pin, buscar la dirección o usar la ubicación del dispositivo. */
export function LocationPicker({ value, onChange, address, height = 280 }: { value: Pt; onChange: (p: Pt) => void; address?: string; height?: number }) {
  const el = useRef<HTMLDivElement>(null); const map = useRef<L.Map | null>(null); const mk = useRef<L.Marker | null>(null); const cb = useRef(onChange); cb.current = onChange;
  const [q, setQ] = useState(address ?? ''); const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);
  const put = (lat: number, lng: number, zoom?: number) => {
    const m = map.current; if (!m) return; const ll = L.latLng(lat, lng);
    if (!mk.current) { mk.current = L.marker(ll, { icon: pin, draggable: true }).addTo(m); mk.current.on('dragend', () => { const p = mk.current!.getLatLng(); cb.current({ lat: fix(p.lat), lng: fix(p.lng) }); }); } else mk.current.setLatLng(ll);
    if (zoom) m.setView(ll, zoom);
  };
  useEffect(() => {
    if (!el.current || map.current) return;
    const has = value && Number.isFinite(Number(value.lat)); const m = L.map(el.current).setView(has ? [Number(value!.lat), Number(value!.lng)] : [-34.6037, -58.3816], has ? 17 : 12);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m); map.current = m;
    if (has) put(Number(value!.lat), Number(value!.lng));
    m.on('click', (e: L.LeafletMouseEvent) => { put(e.latlng.lat, e.latlng.lng); cb.current({ lat: fix(e.latlng.lat), lng: fix(e.latlng.lng) }); setMsg(''); });
    const ro = new ResizeObserver(() => m.invalidateSize()); ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; mk.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!value && mk.current) { mk.current.remove(); mk.current = null; } }, [value]);
  const search = async () => {
    if (!q.trim()) return; setBusy(true); setMsg('');
    try {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=ar&q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } }); const j = await r.json();
      if (!j.length) setMsg('No encontramos esa dirección. Probá con calle, número y ciudad, o tocá el mapa.'); else { const lat = Number(j[0].lat), lng = Number(j[0].lon); put(lat, lng, 17); cb.current({ lat: fix(lat), lng: fix(lng) }); setMsg('Ubicamos la dirección. Si no cae justo en el local, arrastrá el pin.'); }
    } catch { setMsg('No hay conexión para buscar. Tocá el mapa para marcar el lugar.'); } finally { setBusy(false); }
  };
  const here = () => {
    if (!navigator.geolocation) { setMsg('Este dispositivo no permite obtener la ubicación.'); return; } setBusy(true); setMsg('');
    navigator.geolocation.getCurrentPosition((p) => { put(p.coords.latitude, p.coords.longitude, 18); cb.current({ lat: fix(p.coords.latitude), lng: fix(p.coords.longitude) }); setBusy(false); setMsg('Marcamos donde estás ahora.'); }, () => { setBusy(false); setMsg('No pudimos obtener tu ubicación. Revisá el permiso o tocá el mapa.'); }, { enableHighAccuracy: true, timeout: 10000 });
  };
  return <div>
    <div className="row" style={{ marginBottom: 6, gap: 6 }}><input style={{ flex: 1, minWidth: 180 }} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } }} placeholder="Buscar dirección (calle, número, ciudad)" /><Btn kind="ghost" className="sm" disabled={busy || !q.trim()} onClick={search}>Buscar</Btn><Btn kind="ghost" className="sm" disabled={busy} onClick={here}>Estoy acá</Btn>{value && <Btn kind="ghost" className="sm" onClick={() => { onChange(null); setMsg(''); }}>Quitar</Btn>}</div>
    <div ref={el} style={{ height, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--line, #ddd)', zIndex: 0 }} />
    <div className="muted" style={{ marginTop: 4 }}>{value ? 'Ubicación marcada. Arrastrá el pin para ajustarla.' : 'Tocá el mapa para marcar el local del cliente.'} {msg}</div>
  </div>;
}
