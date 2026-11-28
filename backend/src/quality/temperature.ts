import { temperatureLogs } from '../db/schema';
import { D } from '../common/money';

type Ex = { insert: (t: any) => any };
export interface TempInput { chamberId?: string; vehicleId?: string; runId?: string; phase: string; temperature: string; min?: string | null; max?: string | null; source?: 'MANUAL' | 'SENSOR'; deviceId?: string; notes?: string; measuredAt?: Date }
export const inRange = (t: string, min?: string | null, max?: string | null) => (min == null || D(t).gte(min)) && (max == null || D(t).lte(max));
/** Registra una lectura de temperatura calculando si está dentro del rango permitido. */
export async function logTemperature(ex: Ex, a: { companyId: string; userId?: string }, i: TempInput) {
  const [r] = await ex.insert(temperatureLogs).values({ companyId: a.companyId, chamberId: i.chamberId, vehicleId: i.vehicleId, runId: i.runId, phase: i.phase, temperature: D(i.temperature).toFixed(1), minAllowed: i.min ?? null, maxAllowed: i.max ?? null, inRange: inRange(i.temperature, i.min, i.max), source: i.source ?? 'MANUAL', deviceId: i.deviceId, userId: a.userId, notes: i.notes, measuredAt: i.measuredAt ?? new Date() }).returning();
  return r as typeof temperatureLogs.$inferSelect;
}
/** Minutos estimados fuera de rango: cada lectura fuera de rango cuenta hasta la siguiente (tope por tramo para no inflar datos con huecos). */
export function outOfRangeMinutes(logs: { measuredAt: Date; inRange: boolean }[], capMinutes = 180) {
  const s = [...logs].sort((x, y) => x.measuredAt.getTime() - y.measuredAt.getTime()); let m = 0;
  for (let i = 0; i < s.length; i++) { if (s[i].inRange) continue; const next = s[i + 1]; const gap = next ? (next.measuredAt.getTime() - s[i].measuredAt.getTime()) / 60000 : 0; m += Math.min(gap, capMinutes); }
  return Math.round(m);
}
