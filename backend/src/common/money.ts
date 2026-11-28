import Decimal from 'decimal.js';
Decimal.set({ precision: 28, rounding: Decimal.ROUND_HALF_UP });
export { Decimal };
export const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
/** Importes en pesos: 2 decimales. */
export const money = (v: Decimal.Value | null | undefined) => D(v).toDecimalPlaces(2).toFixed(2);
export const price4 = (v: Decimal.Value) => D(v).toDecimalPlaces(4).toFixed(4);
export const qty3 = (v: Decimal.Value) => D(v).toDecimalPlaces(3).toFixed(3);
export const todayAR = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
