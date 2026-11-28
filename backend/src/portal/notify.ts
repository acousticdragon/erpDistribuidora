import { customerNotifications } from '../db/schema';

/** Categorías que el cliente puede silenciar; "servicio" (reclamos, validaciones) siempre se muestra. */
export const NOTIF_CATEGORIES = ['pedidos', 'facturas', 'pagos', 'promociones', 'horarios'] as const;
type Ex = { insert: (t: any) => any };
/** Registra un aviso para el comercio. Se llama dentro de la misma transacción que el hecho que lo origina. */
export async function notify(ex: Ex, companyId: string, customerId: string, category: string, title: string, body?: string, saleId?: string) {
  await ex.insert(customerNotifications).values({ companyId, customerId, category, title, body, saleId });
}
