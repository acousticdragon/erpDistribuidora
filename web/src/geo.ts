import { useEffect, useRef, useState } from 'react';
import { post } from './api';

export type Pos = { lat: string; lng: string; accuracy?: string };
let last: { pos: Pos; at: number } | null = null;
const fmt = (p: GeolocationPosition): Pos => ({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6), accuracy: String(Math.round(p.coords.accuracy)) });
/** El navegador solo da la ubicación en páginas seguras (https o localhost). */
export const geoSupported = () => typeof navigator !== 'undefined' && 'geolocation' in navigator;
export const geoSecure = () => typeof window !== 'undefined' && window.isSecureContext;

/** Ubicación actual para sellar un movimiento. Nunca bloquea la operación: si no hay ubicación devuelve undefined. */
export function getPosition(maxAgeMs = 60_000): Promise<Pos | undefined> {
  if (last && Date.now() - last.at < maxAgeMs) return Promise.resolve(last.pos);
  if (!geoSupported() || !geoSecure()) return Promise.resolve(last?.pos);
  return new Promise((res) => {
    const t = setTimeout(() => res(last?.pos), 6000);
    navigator.geolocation.getCurrentPosition((p) => { clearTimeout(t); last = { pos: fmt(p), at: Date.now() }; res(last.pos); }, () => { clearTimeout(t); res(last?.pos); }, { enableHighAccuracy: true, timeout: 5500, maximumAge: 30_000 });
  });
}
export const lastKnown = () => last?.pos;

export type ShareState = 'inactivo' | 'compartiendo' | 'sin-permiso' | 'no-seguro' | 'no-soportado';
/** Comparte la ubicación en vivo (como WhatsApp) mientras la jornada está en curso y la app abierta: manda un punto cada ~30 s. */
export function useShareLocation(active: boolean, runId?: string) {
  const [state, setState] = useState<ShareState>('inactivo'); const [pos, setPos] = useState<Pos | undefined>(lastKnown());
  const lastSent = useRef(0); const rid = useRef(runId); rid.current = runId;
  useEffect(() => {
    if (!active) { setState('inactivo'); return; }
    if (!geoSupported()) { setState('no-soportado'); return; }
    if (!geoSecure()) { setState('no-seguro'); return; }
    let wake: any = null; let id: number | null = null;
    const keepAwake = async () => { try { wake = await (navigator as any).wakeLock?.request('screen'); } catch { /* no disponible */ } };
    keepAwake(); const onVis = () => { if (document.visibilityState === 'visible') keepAwake(); }; document.addEventListener('visibilitychange', onVis);
    id = navigator.geolocation.watchPosition((p) => {
      const pp = fmt(p); last = { pos: pp, at: Date.now() }; setPos(pp); setState('compartiendo');
      if (Date.now() - lastSent.current >= 30_000) { lastSent.current = Date.now(); post('/tracking/ping', { ...pp, runId: rid.current }).catch(() => { lastSent.current = 0; }); }
    }, (e) => { if (e.code === e.PERMISSION_DENIED) setState('sin-permiso'); }, { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 });
    return () => { if (id != null) navigator.geolocation.clearWatch(id); document.removeEventListener('visibilitychange', onVis); try { wake?.release(); } catch { /* nada */ } };
  }, [active]);
  return { state, pos };
}
export const shareMessage = (s: ShareState) => s === 'compartiendo' ? 'Compartiendo tu ubicación en vivo' : s === 'sin-permiso' ? 'Permitile al navegador usar tu ubicación (candado de la barra de direcciones)' : s === 'no-seguro' ? 'La ubicación solo funciona con la dirección segura (https): pedile al administrador que habilite el acceso seguro' : s === 'no-soportado' ? 'Este dispositivo no permite compartir ubicación' : '';
