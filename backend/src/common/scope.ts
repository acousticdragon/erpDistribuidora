import { ForbiddenException } from '@nestjs/common';
import { Actor, can } from './context';

/** null = todas las sucursales; si no, la lista de sucursales que el usuario puede ver. */
export function branchScope(a: Actor): string[] | null { return can(a, 'ventas.ver_todas_sucursales') ? null : a.branchIds; }
export function assertBranch(a: Actor, branchId: string) {
  const s = branchScope(a);
  if (s && !s.includes(branchId)) throw new ForbiddenException('No tenés acceso a esa sucursal');
}
export const NIL = '00000000-0000-0000-0000-000000000000';
