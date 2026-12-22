/** Abre una ventana con el contenido y dispara la impresión (comprobantes, listados). */
export function printHtml(title: string, bodyHtml: string) {
  const w = window.open('', '_blank', 'width=720,height=900'); if (!w) return false;
  w.document.write(`<html><head><title>${title}</title><meta charset="utf-8"><style>body{font-family:Arial,sans-serif;margin:24px;color:#111;font-size:13px}h1{font-size:18px;margin:0 0 4px}h3{margin:16px 0 4px;font-size:14px}table{width:100%;border-collapse:collapse;margin-top:6px}th,td{border-bottom:1px solid #ccc;padding:4px 6px;text-align:left}th.r,td.r{text-align:right}.k{display:flex;justify-content:space-between;padding:3px 0;border-bottom:1px dotted #bbb}.big{font-weight:700;font-size:15px}.firma{margin-top:48px;display:flex;gap:40px}.firma div{flex:1;border-top:1px solid #111;padding-top:4px;text-align:center}</style></head><body>${bodyHtml}</body></html>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 250); return true;
}
export const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
