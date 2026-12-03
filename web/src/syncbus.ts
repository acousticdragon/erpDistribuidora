// Aviso interno: cuando cambia algo en el servidor (hecho desde otro dispositivo) o termina un envío, las pantallas vuelven a leer sus datos.
const fs = new Set<() => void>();
export const onSync = (f: () => void) => { fs.add(f); return () => { fs.delete(f); }; };
export const bumpSync = () => fs.forEach((f) => f());
