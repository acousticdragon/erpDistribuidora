import { SetMetadata, createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface Actor {
  id: string; companyId: string; username: string; fullName: string;
  permissions: Set<string>; branchIds: string[]; ip?: string; device?: string;
}
export const IS_PUBLIC = 'isPublic';
export const PERMS = 'perms';
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Exige TODOS los permisos indicados. */
export const Requires = (...perms: string[]) => SetMetadata(PERMS, perms);
export const CurrentActor = createParamDecorator((_d: unknown, ctx: ExecutionContext) => ctx.switchToHttp().getRequest().actor as Actor);
export const can = (a: Actor, perm: string) => a.permissions.has(perm);
