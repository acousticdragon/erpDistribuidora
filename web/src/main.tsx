import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
// Importes: solo números y un punto decimal (la coma se convierte sola). Evita errores de tipeo en cobros, pagos y caja.
document.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement; if (t?.tagName !== 'INPUT' || t.inputMode !== 'decimal') return;
  let v = t.value.replace(',', '.').replace(/[^0-9.]/g, ''); const i = v.indexOf('.'); if (i >= 0) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, '');
  if (v !== t.value) Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(t, v);
}, true);
createRoot(document.getElementById('root')!).render(<App />);
if ('serviceWorker' in navigator && location.protocol !== 'http:' || location.hostname === 'localhost') navigator.serviceWorker?.register('/sw.js').catch(() => {});
