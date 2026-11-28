import { and, eq, isNull } from 'drizzle-orm';
import { treasuryMovements } from '../db/schema';
import { money } from '../common/money';
import { todayAR } from '../common/money';

export type BankMove = { bankAccountId: string; date?: string; direction: 'IN' | 'OUT'; amount: string; kind: string; concept: string; reference?: string; referenceType?: string; referenceId?: string; counterAccountId?: string };
/** Los movimientos son inmutables: se corrigen con un movimiento inverso, nunca editando. */
export async function bankMove(ex: any, a: { companyId: string; userId: string }, m: BankMove) {
  const [r] = await ex.insert(treasuryMovements).values({ companyId: a.companyId, bankAccountId: m.bankAccountId, date: m.date ?? todayAR(), direction: m.direction, amount: money(m.amount), kind: m.kind, concept: m.concept, reference: m.reference, referenceType: m.referenceType, referenceId: m.referenceId, counterAccountId: m.counterAccountId, userId: a.userId }).returning(); return r;
}
/** Revierte todos los movimientos (aún no revertidos) de un documento. */
export async function reverseBankMoves(ex: any, a: { companyId: string; userId: string }, referenceType: string, referenceId: string, concept: string) {
  const rows = await ex.select().from(treasuryMovements).where(and(eq(treasuryMovements.referenceType, referenceType), eq(treasuryMovements.referenceId, referenceId), isNull(treasuryMovements.reversesId)));
  const done = await ex.select().from(treasuryMovements).where(and(eq(treasuryMovements.referenceType, referenceType), eq(treasuryMovements.referenceId, referenceId)));
  const reversed = new Set(done.filter((d: any) => d.reversesId).map((d: any) => d.reversesId));
  for (const r of rows) { if (reversed.has(r.id)) continue; await ex.insert(treasuryMovements).values({ companyId: a.companyId, bankAccountId: r.bankAccountId, date: todayAR(), direction: r.direction === 'IN' ? 'OUT' : 'IN', amount: r.amount, kind: 'REVERSA', concept: `Reversa: ${concept}`, referenceType, referenceId, reversesId: r.id, userId: a.userId }); }
}
