import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { get } from './api';

export type MapMarker = { lat: number; lng: number; label?: string; title?: string; color?: string; shape?: 'dot' | 'person' | 'pin'; popup?: string };
export type MapLine = { points: [number, number][]; color?: string; dashed?: boolean };
let depot: [number, number] | null | undefined;
export const loadDepot = async (): Promise<[number, number] | null> => { if (depot !== undefined) return depot; try { const c = await get('/org/company'); depot = c?.depotLat && c?.depotLng ? [Number(c.depotLat), Number(c.depotLng)] : null; } catch { depot = null; } return depot; };

const icon = (m: MapMarker) => {
  const c = m.color ?? '#2563eb';
  if (m.shape === 'person') return L.divIcon({ className: '', iconSize: [34, 34], iconAnchor: [17, 17], html: `<div style="width:34px;height:34px;border-radius:50%;background:${c};border:3px solid #fff;box-shadow:0 0 0 2px ${c}55,0 2px 6px #0006;color:#fff;font:700 13px system-ui;display:flex;align-items:center;justify-content:center">${m.label ?? ''}</div>` });
  return L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], html: `<div style="width:26px;height:26px;border-radius:50%;background:${c};border:2px solid #fff;box-shadow:0 1px 4px #0007;color:#fff;font:700 12px system-ui;display:flex;align-items:center;justify-content:center">${m.label ?? ''}</div>` });
};
const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));

/** Mapa de la ciudad (OpenStreetMap). Los marcadores se redibujan al cambiar; se encuadra solo al principio o cuando cambia `fitKey`. */
export function MapView({ markers = [], lines = [], height = 360, fitKey = '' }: { markers?: MapMarker[]; lines?: MapLine[]; height?: number; fitKey?: string }) {
  const el = useRef<HTMLDivElement>(null); const map = useRef<L.Map | null>(null); const layer = useRef<L.LayerGroup | null>(null); const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView([-34.6037, -58.3816], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
    layer.current = L.layerGroup().addTo(m); map.current = m;
    loadDepot().then((d) => { if (d && fitted.current === null) m.setView(d, 13); });
    const ro = new ResizeObserver(() => m.invalidateSize()); ro.observe(el.current);
    return () => { ro.disconnect(); m.remove(); map.current = null; };
  }, []);
  useEffect(() => {
    const m = map.current, g = layer.current; if (!m || !g) return; g.clearLayers(); const pts: L.LatLngTuple[] = [];
    for (const l of lines) if (l.points.length > 1) { L.polyline(l.points, { color: l.color ?? '#2563eb', weight: 4, opacity: 0.7, dashArray: l.dashed ? '6 8' : undefined }).addTo(g); pts.push(...l.points); }
    for (const mk of markers) { if (!Number.isFinite(mk.lat) || !Number.isFinite(mk.lng)) continue; const x = L.marker([mk.lat, mk.lng], { icon: icon(mk), title: mk.title }).addTo(g); if (mk.popup) x.bindPopup(mk.popup.split('\n').map(esc).join('<br>')); pts.push([mk.lat, mk.lng]); }
    const key = `${fitKey}`; if (pts.length && fitted.current !== key) { fitted.current = key; m.fitBounds(L.latLngBounds(pts), { padding: [30, 30], maxZoom: 16 }); }
  }, [markers, lines, fitKey]);
  return <div ref={el} style={{ height, borderRadius: 10, overflow: 'hidden', border: '1px solid var(--line, #ddd)', zIndex: 0 }} />;
}
export const STATUS_COLOR: Record<string, string> = { PENDIENTE: '#6b7280', ENTREGADA: '#16a34a', PARCIAL: '#d97706', NO_ENTREGADA: '#dc2626', PEDIDO: '#16a34a', SIN_PEDIDO: '#d97706', CERRADO: '#dc2626', AUSENTE: '#dc2626' };
export const EVENT_COLOR: Record<string, string> = { INICIO: '#0f766e', CIERRE: '#0f766e', ENTREGA: '#16a34a', ENTREGA_PARCIAL: '#d97706', NO_ENTREGA: '#dc2626', COBRO: '#7c3aed', PEDIDO: '#2563eb', VISITA: '#d97706', NOTA: '#6b7280' };
export const EVENT_LABEL: Record<string, string> = { INICIO: 'Inicio de jornada', CIERRE: 'Cierre de jornada', ENTREGA: 'Entrega', ENTREGA_PARCIAL: 'Entrega parcial', NO_ENTREGA: 'No se entregó', COBRO: 'Cobro', PEDIDO: 'Pedido tomado', VISITA: 'Visita', NOTA: 'Nota' };
