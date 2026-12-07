import { sql } from 'drizzle-orm';
import { Actor } from './context';
import { NIL } from './scope';

/** Clientes que un preventista puede atender aunque no sean de su cartera: los de las rutas fijas que tiene asignadas (por defecto o en una jornada). */
export async function routeCustomerIds(ex: { execute: (q: any) => Promise<any> }, a: Actor): Promise<string[]> {
  const r = await ex.execute(sql`select distinct x.customer_id as id from (
      select rc.customer_id from route_customers rc join delivery_routes dr on dr.id = rc.route_id where dr.company_id = ${a.companyId}::uuid and dr.active and (dr.default_user_id = ${a.id}::uuid or ${a.id}::uuid = any(dr.user_ids))
      union select rs.customer_id from run_stops rs join delivery_runs r on r.id = rs.run_id where r.company_id = ${a.companyId}::uuid and r.driver_id = ${a.id}::uuid and r.status <> 'CERRADA'
      union select c.id from customers c join delivery_routes dr on dr.id = c.delivery_route_id where c.company_id = ${a.companyId}::uuid and dr.active and (dr.default_user_id = ${a.id}::uuid or ${a.id}::uuid = any(dr.user_ids))) x`);
  return (((r as any).rows ?? r) as { id: string }[]).map((x) => x.id);
}
export const onMyRoute = async (ex: { execute: (q: any) => Promise<any> }, a: Actor, customerId: string) => (await routeCustomerIds(ex, a)).includes(customerId) || customerId === NIL;
