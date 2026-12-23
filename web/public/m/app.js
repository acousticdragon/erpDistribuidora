(() => {
'use strict';
const app = document.getElementById('app'), tEl = document.getElementById('toast');
const ls = { get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } } };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (n) => '$' + Number(n || 0).toLocaleString('es-AR', { maximumFractionDigits: 2 });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' });
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2));
const tok = () => { try { return localStorage.getItem('erp.token'); } catch { return null; } };
let toastT; const toast = (m, bad) => { tEl.textContent = m; tEl.style.display = 'block'; tEl.style.borderColor = bad ? 'var(--bad)' : 'var(--line)'; clearTimeout(toastT); toastT = setTimeout(() => { tEl.style.display = 'none'; }, bad ? 6000 : 2500); };

// Confirmación en pantalla (reemplaza al cartel feo del navegador): muestra la cifra importante y pide un toque explícito.
function askC(o) {
  return new Promise((res) => {
    const d = document.createElement('div'); d.className = 'cf';
    d.innerHTML = `<div class="cfb ${o.danger ? 'dg' : ''}" role="alertdialog"><div class="t" style="font-size:19px">${esc(o.title)}</div>${o.big ? `<div class="big">${esc(o.big)}</div>` : ''}${(o.lines || []).map(([k, v]) => `<div class="r ln"><span class="g m">${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}${o.note ? `<p class="m" style="margin:10px 0 0">${esc(o.note)}</p>` : ''}<div class="r" style="margin-top:16px"><button class="s g" data-v="0">Volver</button><button class="g ${o.danger ? 'dd' : ''}" data-v="1">${esc(o.confirm || 'Confirmar')}</button></div></div>`;
    d.querySelectorAll('button').forEach((b) => { b.onclick = () => { d.remove(); res(b.dataset.v === '1'); }; }); document.body.appendChild(d);
  });
}
async function api(method, path, body, key) {
  let r; try { r = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json', 'X-App': 'movil', ...(key ? { 'Idempotency-Key': key } : {}), ...(tok() ? { Authorization: 'Bearer ' + tok() } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout ? AbortSignal.timeout(25000) : undefined }); } catch { wake(); throw { net: true, message: 'Sin conexión' }; }
  if (r.status === 502 || r.status === 503 || r.status === 504) { wake(); throw { net: true, message: 'Sin conexión' }; } // el servidor gratuito está despertando
  W.up = true; W.last = Date.now();
  const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { /* no json */ }
  if (!r.ok) { if (r.status === 401 && path !== '/auth/login') { try { localStorage.removeItem('erp.token'); } catch { /* */ } S.me = null; render(); } const m = d && d.message; throw { status: r.status, message: Array.isArray(m) ? m.join('. ') : m || 'Error ' + r.status }; }
  return d;
}

// ---------- conexión: el servidor gratuito se "duerme" y tarda ~1 minuto en despertar. La app se puede usar con lo guardado y una barra muestra el avance hasta que conecta ----------
const W = { up: false, running: false, t0: 0, last: 0 }; const wk = document.createElement('div'); wk.id = 'wk'; document.body.appendChild(wk);
const pingOnce = async () => { try { const r = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined }); const ok = r.ok && (r.headers.get('content-type') || '').includes('json'); if (ok) { W.up = true; W.last = Date.now(); } return ok; } catch { return false; } };
function wkPaint(pct, txt, show) { document.documentElement.classList.toggle('wk-on', !!show); wk.style.display = show ? 'block' : 'none'; if (show) wk.innerHTML = `<span>${txt}</span><i style="width:${pct}%"></i>`; }
function wake() {
  if (W.running) return; W.running = true; W.up = false; W.t0 = Date.now(); let shown = false;
  const tick = setInterval(() => { const el = Date.now() - W.t0; if (el > 1500) { shown = true; wkPaint(Math.min(95, el / 600), 'Conectando con el sistema… podés usar la app mientras tanto', true); } }, 500);
  const loop = async () => {
    if (!navigator.onLine) { clearInterval(tick); W.running = false; wkPaint(0, '', false); return; }
    if (await pingOnce()) { clearInterval(tick); W.running = false; if (shown) { wkPaint(100, 'Conectado ✔', true); setTimeout(() => wkPaint(0, '', false), 900); } reconnect(); return; }
    setTimeout(loop, 3000);
  }; loop();
}
const untilUp = (ms) => new Promise((res) => { const t0 = Date.now(); const f = () => { if (W.up || Date.now() - t0 > ms) return res(W.up); setTimeout(f, 400); }; f(); });
// Al conectar: se verifica la sesión y se sincroniza todo en segundo plano (sin pisar un pedido o una pantalla abierta).
async function reconnect() {
  S.offline = false; if (!tok()) return;
  try { const f = await api('GET', '/auth/me'); if (S.me && S.me.id === f.id) { S.me = f; ls.set('m.last', { tk: tk(), me: f }); } else if (!S.me) { boot(); return; } } catch (e) { if (e.net) { S.offline = true; return; } }
  if (!S.order && !S.sheet) await refresh(false); else flush();
}

// ---------- ubicación: se pide en cada pedido/entrega (alta precisión, 1 sola lectura) ----------
const geoOk = () => 'geolocation' in navigator && window.isSecureContext;
function locate(high, ms) {
  return new Promise((res) => { if (!geoOk()) return res(null); let done = false; const end = (v) => { if (!done) { done = true; res(v); } }; setTimeout(() => end(null), ms + 1500);
    navigator.geolocation.getCurrentPosition((p) => end({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6), accuracy: String(Math.round(p.coords.accuracy)) }), () => end(null), { enableHighAccuracy: high, timeout: ms, maximumAge: high ? 0 : 120000 }); });
}
// La ubicación NUNCA bloquea: se intenta con GPS (5 s) y luego con la ubicación aproximada (3 s). Si no hay, el pedido/entrega se guarda igual, sin ese dato.
let lastGeo = null;
async function getGeo() {
  if (lastGeo && Date.now() - lastGeo.t < 120000) return lastGeo.g;
  let g = await locate(true, 5000); if (!g) g = await locate(false, 3000);
  if (g) lastGeo = { g, t: Date.now() }; return g;
}
async function mustLocate() {
  const g = await getGeo(); if (!g) toast('Sin ubicación (GPS apagado o sin permiso): se guarda igual');
  return g;
}

// ---------- bandeja de salida (sin señal) ----------
// Lo guardado pertenece a quien lo hizo: si entra otra persona en este celular, no se envía con su nombre.
const rawOut = () => ls.get('m.out', []);
const outbox = () => rawOut().filter((i) => !i.u || (S.me && i.u === S.me.id));
async function flush() {
  const all = outbox().filter((i) => !i.err); if (!all.length) return;
  const items = all.filter((i) => i.kind !== 'HTTP'), https = all.filter((i) => i.kind === 'HTTP');
  if (items.length) {
    let r; try { r = await api('POST', '/sync', { deviceId: ls.get('m.dev', null) || (ls.set('m.dev', 'm-' + uid().slice(0, 8)), ls.get('m.dev')), items: items.map((i) => ({ clientRequestId: i.id, kind: i.kind, payload: i.payload })) }); } catch { return; }
    let out = rawOut();
    for (const x of r.results) { if (x.ok) out = out.filter((i) => i.id !== x.clientRequestId); else if (!(x.status >= 500)) out = out.map((i) => (i.id === x.clientRequestId ? { ...i, err: String(x.error) } : i)); }
    ls.set('m.out', out);
  }
  // Cambios sueltos (alta de cliente): se repiten con su clave, así que un reintento nunca duplica.
  for (const it of https) {
    try { await api(it.payload.method, it.payload.path, it.payload.body, it.id); ls.set('m.out', rawOut().filter((i) => i.id !== it.id)); }
    catch (e) { if (e.net || e.status >= 500 || !e.status) break; ls.set('m.out', rawOut().map((i) => (i.id === it.id ? { ...i, err: String(e.message) } : i))); }
  }
}
// Guarda y envía ya mismo. Si el servidor lo rechaza, avisa el motivo; si no hay señal, queda en la bandeja.
async function send(kind, payload, label) {
  const id = uid(); ls.set('m.out', [...rawOut(), { id, kind, payload, label, u: S.me && S.me.id }]);
  await Promise.race([flush(), new Promise((r) => setTimeout(r, 8000))]);
  const it = outbox().find((i) => i.id === id);
  if (it && it.err) { ls.set('m.out', rawOut().filter((i) => i.id !== id)); throw { message: 'No se pudo guardar: ' + it.err }; }
  return !it; // true = enviado, false = pendiente por falta de señal
}

// ---------- estado ----------
const S = { alts: {}, pick: {}, me: null, view: 'home', tab: null, runs: {}, cat: null, order: null, sheet: null, loading: false, share: ls.get('m.share', true), pend: [], offline: false, habit: null, cust: [], prod: [], q: '' };
const can = (p) => S.me && S.me.permissions.includes(p);
const canNewCustomer = () => can('clientes.gestionar') && can('clientes.crear_movil');
// Todo lo que baja del servidor se guarda en el celular separado por usuario: al cambiar de cuenta se usa lo guardado de esa cuenta, sin volver a descargar.
const uk = (k) => 'm.u.' + (S.me ? S.me.id : '-') + '.' + k;
const uget = (k, d) => ls.get(uk(k), d), uset = (k, v) => ls.set(uk(k), v);
// La app se arma sola según lo que el rol de cada usuario permite.
// Íconos de línea (sin emojis): heredan el color del texto.
const SVG = (d, n = 26) => `<svg width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MODICON = {
  NUEVO: SVG('<path d="M12 5v14M5 12h14"/>'),
  PREVENTA: SVG('<path d="M9 3h6v3H9z"/><path d="M8 4.5H6a1 1 0 0 0-1 1V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1h-2"/><path d="M9 12h6M9 16h4"/>'),
  REPARTO: SVG('<path d="M2 5h12v11H2z"/><path d="M14 9h4.5L22 12.5V16h-8"/><circle cx="7" cy="18" r="2"/><circle cx="17.5" cy="18" r="2"/>'),
  CLIENTES: SVG('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17.5 14c2.5.2 4 2 4 4.5"/>'),
  PRODUCTOS: SVG('<path d="M12 3 3.5 7.5v9L12 21l8.5-4.5v-9zM3.5 7.5 12 12l8.5-4.5M12 12v9"/>'),
};
const IC = { back: SVG('<path d="M15 18l-6-6 6-6"/>', 22), refresh: SVG('<path d="M20 11a8 8 0 0 0-14.5-4M4 13a8 8 0 0 0 14.5 4"/><path d="M5 3v4h4M19 21v-4h-4"/>', 20), out: SVG('<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 8l-4 4 4 4M6 12h10"/>', 20), addc: SVG('<circle cx="10" cy="8" r="3.5"/><path d="M3.5 20c0-3.4 2.8-5.6 6.5-5.6M18 9v6M15 12h6"/>', 21) };
const MAPICON = SVG('<path d="M9 4 3 6.5v14L9 18l6 2.5 6-2.5v-14L15 6.5zM9 4v14M15 6.5v14"/>', 18);
const MODS = () => [...(can('pedidos.tomar') && can('ventas.crear') ? [['NUEVO', 'Nuevo pedido']] : []), ...(can('pedidos.tomar') ? [['PREVENTA', 'Ruta de pedidos']] : []), ...(can('logistica.repartir') ? [['REPARTO', 'Reparto']] : []), ...(can('clientes.ver') ? [['CLIENTES', 'Clientes']] : []), ...(can('productos.ver') ? [['PRODUCTOS', 'Precios']] : [])];
function useLocal() { S.runs = { PREVENTA: uget('run.PREVENTA', null), REPARTO: uget('run.REPARTO', null) }; S.cat = uget('cat', null); S.cust = uget('cust', []); S.prod = uget('prod', []); S.pend = uget('pend', []); S.habit = null; S.order = null; S.sheet = null; S.q = ''; const ms = MODS().map((m) => m[0]); const t = uget('tab', null); S.tab = ms.length > 1 ? 'HOME' : ms[0] || null; }
const roles = () => [...(can('pedidos.tomar') ? ['PREVENTA'] : []), ...(can('logistica.repartir') ? ['REPARTO'] : [])];

async function loadRun(kind) {
  try {
    const rs = (await api('GET', `/runs?date=${today()}&mine=1`)).filter((r) => r.kind === kind); const abiertas = rs.filter((r) => r.status !== 'CERRADA');
    S.alts[kind] = abiertas.length > 1 ? abiertas.map((r) => ({ id: r.id, route: r.route })) : []; // varios repartos el mismo día: se elige cuál mirar
    const cur = abiertas.find((r) => r.id === S.pick[kind]) || abiertas[0] || rs[0];
    if (kind === 'REPARTO') { S.pend = await api('GET', '/pending-deliveries').catch(() => uget('pend', [])); uset('pend', S.pend); } // los pedidos por entregar se ven aunque todavía no haya reparto armado
    if (!cur) { S.runs[kind] = null; uset('run.' + kind, null); return; }
    const full = await api('GET', '/runs/' + cur.id); if (kind === 'REPARTO') full.stops = full.stops.filter((x) => x.saleId); S.runs[kind] = full; uset('run.' + kind, full); S.offline = false;
    if (kind === 'PREVENTA' && full.status !== 'CERRADA') { const h = await api('GET', `/runs/${full.id}/habit-order`).catch(() => null); S.habit = h && h.changed ? h : null; }
  } catch (e) { if (e.net) { S.runs[kind] = uget('run.' + kind, null); S.offline = true; } else toast(e.message, true); }
}
async function loadCatalog() {
  try { const c = await api('GET', '/sync/bootstrap'); S.cat = c; uset('cat', c); } catch { S.cat = uget('cat', null); }
}
async function loadCustomers() { if (!can('clientes.ver')) return; try { const r = await api('GET', '/customers'); S.cust = r.map((c) => ({ id: c.id, code: c.code, name: c.tradeName, cuit: c.cuit, phone: c.phone, address: c.address, lat: c.lat, lng: c.lng, bal: c.balance, kind: c.kind })); uset('cust', S.cust); } catch { /* sin señal: queda lo guardado */ } }
async function loadProducts() { if (!can('productos.ver')) return; try { const r = await api('GET', '/products'); S.prod = r.map((p) => ({ id: p.id, code: p.code, name: p.name, price: p.price, barcode: p.barcode })); uset('prod', S.prod); } catch { /* sin señal: queda lo guardado */ } }
const priceFor = (c, p) => { const it = c && c.priceListId ? S.cat.priceListItems.find((x) => x.priceListId === c.priceListId && x.productId === p.id) : null; return Number((it && it.price) ?? p.price ?? 0); };

// Al abrir: si ya hay un usuario guardado en este celular se muestra al instante con lo que tiene guardado (aunque no haya señal) y se verifica en segundo plano.
const tk = () => (tok() || '').slice(-16);
function rememberUser(me) { const l = ls.get('m.users', []).filter((x) => x.id !== me.id); ls.set('m.users', [{ id: me.id, u: me.username, n: me.fullName }, ...l].slice(0, 6)); }
async function boot() {
  if (!tok()) { S.me = null; return render(); }
  const last = ls.get('m.last', null);
  if (last && last.tk === tk()) { S.me = last.me; useLocal(); render(); }
  let fresh = null; const wt = setTimeout(wake, 1500);
  try { fresh = await api('GET', '/auth/me'); } catch (e) { if (!e.net) { S.me = null; clearTimeout(wt); return render(); } }
  clearTimeout(wt);
  if (fresh) { const changed = !S.me || S.me.id !== fresh.id; S.me = fresh; ls.set('m.last', { tk: tk(), me: fresh }); rememberUser(fresh); if (changed) useLocal(); }
  if (!S.me) return render();
  S.offline = !fresh;
  if (fresh) await refresh(false); else render();
}
// force = descargar todo. Si no, solo se descarga cuando algo cambió desde la última vez que esta cuenta se sincronizó (así cambiar de usuario no baja todo de nuevo).
async function refresh(force = true) {
  if (S.loading) return; S.loading = true; render();
  let rev = null; try { rev = (await api('GET', '/sync/rev')).rev; } catch { /* sin señal */ }
  const stale = force || (rev !== null && (rev !== uget('rev', null) || Date.now() - uget('at', 0) > 6 * 3600e3));
  if (stale) { await Promise.all([...roles().map(loadRun), can('pedidos.tomar') ? loadCatalog() : null, loadCustomers(), loadProducts(), loadGoal()]); if (rev !== null && !S.offline) { uset('rev', rev); uset('at', Date.now()); } }
  await flush(); S.loading = false; render();
}

// ---------- pantallas ----------
function render() {
  if (!S.me) return login();
  if (S.sheet) return sheet();
  if (S.order) return orderView();
  if (!MODS().length) { app.innerHTML = head(S.me.fullName || S.me.username, '<button class="s z" data-a="logout">Salir</button>') + '<div class="c">Tu usuario todavía no tiene opciones habilitadas para el celular. Pedile al administrador que te habilite alguna.</div>'; bind(); return; }
  const kind = S.tab, run = S.runs[kind], pend = outbox().length;
  const first = String(S.me.fullName || S.me.username).trim().split(/\s+/)[0];
  const modLabel = (MODS().find((m) => m[0] === kind) || [])[1];
  const back = MODS().length > 1 && kind !== 'HOME' ? `<button class="ic2" data-a="tab" data-k="HOME" aria-label="Inicio">${IC.back}</button>` : '';
  const dateTxt = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Argentina/Buenos_Aires' });
  let h = head(kind === 'HOME' || !modLabel ? 'Hola, ' + first : modLabel, `${canNewCustomer() ? `<button class="ic2 p" data-a="newc" aria-label="Nuevo cliente">${IC.addc}</button>` : ''}<button class="ic2" data-a="refresh" aria-label="Actualizar">${S.loading ? '…' : IC.refresh}</button><button class="ic2" data-a="logout" aria-label="Salir">${IC.out}</button>`, kind === 'HOME' || !modLabel ? dateTxt : S.me.fullName || S.me.username, back);
  if (S.offline) h += '<div class="c warn">Sin conexión: se muestra lo último guardado.</div>';
  if (pend) h += `<div class="c warn r"><span class="g">${pend} movimiento(s) sin enviar${outbox().some((i) => i.err) ? ' (alguno con error)' : ''}</span><button class="z" data-a="flush">Enviar</button></div>`;
  if (outbox().some((i) => i.err)) h += outbox().filter((i) => i.err).map((i) => `<div class="c bad">${esc(i.label)}: ${esc(i.err)}<div><button class="z d" data-a="drop" data-id="${i.id}">Descartar</button></div></div>`).join('');
  if (kind === 'HOME') h += `<div class="grid">${MODS().map(([k, l]) => `<button class="tile hb${k === 'NUEVO' ? ' pri' : ''}" data-a="tab" data-k="${k}"><span class="ic">${MODICON[k]}</span><span class="tl">${l}</span>${k === 'REPARTO' && S.pend.length ? `<span class="bdg">${S.pend.length}</span>` : ''}</button>`).join('')}</div>`;
  else if (kind === 'CLIENTES' || kind === 'PRODUCTOS' || kind === 'NUEVO') h += '<input id="q" placeholder="' + (kind === 'PRODUCTOS' ? 'Buscar producto (nombre, código, barras)' : kind === 'NUEVO' ? 'Buscar el cliente del pedido' : 'Buscar cliente (nombre, código, CUIT)') + '" autocomplete="off"><div id="res"></div>';
  else if (!run) h += `<div class="c m">No tenés ${kind === 'PREVENTA' ? 'ruta de pedidos' : 'reparto'} asignado para hoy.</div>` + (kind === 'REPARTO' ? pendCard(false) : '');
  else h += kind === 'PREVENTA' ? preventa(run) : reparto(run);
  app.innerHTML = h; bind(); if (kind === 'CLIENTES' || kind === 'PRODUCTOS' || kind === 'NUEVO') bindList(kind);
}
const head = (t, r = '', sub = '', left = '') => `<header>${left}<div class="hd"><b>${esc(t)}</b>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}</div>${r}</header>`;
function login() {
  const us = ls.get('m.users', []); app.innerHTML = `<div class="brand"><span class="lg">${SVG('<path d="M3 9.5 12 4l9 5.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-6h6v6"/>', 32)}</span><b>ERP móvil</b><span class="m">Ingresá con tu usuario</span></div>` + `<div class="c">${us.length ? '<div class="m">Cuentas en este celular (tocá para elegir)</div><div class="r" style="flex-wrap:wrap;margin:6px 0">' + us.map((x) => `<button class="s z" data-u="${esc(x.u)}">${esc(x.n || x.u)}</button>`).join('') + '</div>' : ''}<label>Usuario</label><input id="u" autocomplete="username" autocapitalize="none"><label>Contraseña</label><input id="p" type="password" autocomplete="current-password"><div style="height:12px"></div><button data-a="login" style="width:100%">Entrar</button></div>`;
  app.querySelectorAll('[data-u]').forEach((b) => { b.onclick = () => { document.getElementById('u').value = b.dataset.u; document.getElementById('p').focus(); }; });
  document.querySelector('[data-a=login]').onclick = async () => { try { if (!(await pingOnce())) { toast('Conectando con el sistema… esperá un momento'); wake(); if (!(await untilUp(90000))) throw { message: 'El sistema no responde: revisá la señal e intentá de nuevo' }; } const r = await api('POST', '/auth/login', { username: document.getElementById('u').value.trim(), password: document.getElementById('p').value }); localStorage.setItem('erp.token', r.token); await boot(); } catch (e) { toast(e.message, true); } };
}
const pendCard = (canAdd) => !S.pend.length ? '' : `<div class="c"><div class="t">Pedidos por entregar (${S.pend.length})</div>${canAdd ? '' : '<div class="m">Todavía no tenés un reparto armado: el administrador los va a asignar a una ruta.</div>'}${S.pend.map((p, i) => `<div class="r" style="margin-top:8px"><div class="g"><b>${esc(p.customer)}</b><div class="m">#${p.number} · ${money(p.total)}${p.seller ? ' · levantó ' + esc(p.seller) : ''}${p.retry ? ' · no se pudo entregar antes' : ''}</div></div>${canAdd ? `<button class="z s" data-a="addp" data-i="${i}">Sumar</button>` : ''}</div>`).join('')}</div>`;
const pendingOf = (run, kind) => run.stops.filter((s) => s.status === 'PENDIENTE' && (kind === 'PREVENTA' || s.required));
function nextBanner(run, kind) {
  if (run.status === 'CERRADA') return '';
  const pend = pendingOf(run, kind); const nx = pend[0]; const failed = run.stops.filter((s) => s.status === 'NO_ENTREGADA');
  let h = '';
  if (run.status === 'EN_CURSO' && nx) h += `<div class="c nx"><div class="lb">SIGUIENTE</div><div class="t" style="font-size:19px">${esc(nx.customer)}</div><div class="m">${esc(nx.address || 'Sin dirección')}</div><div class="r" style="margin-top:8px">${nx.lat ? `<a class="g" href="https://www.google.com/maps/dir/?api=1&destination=${nx.lat},${nx.lng}" target="_blank" rel="noreferrer"><button class="s" style="width:100%">Cómo llegar</button></a>` : ''}<button class="g" data-a="${kind === 'PREVENTA' ? 'order' : 'stop'}" data-i="${run.stops.indexOf(nx)}">${kind === 'PREVENTA' ? 'Tomar pedido' : 'Resolver'}</button></div></div>`;
  if (pend.length) h += `<div class="c warn"><div class="t">Pendientes: ${pend.length}</div><div class="m">${pend.map((x) => esc(x.customer)).join(' · ')}</div></div>`;
  if (kind === 'REPARTO' && failed.length) h += `<div class="c bad"><div class="t">No entregados (quedan pendientes para el próximo reparto)</div><div class="m">${failed.map((x) => esc(x.customer)).join(' · ')}</div></div>`;
  if (kind === 'PREVENTA' && S.habit && run.status !== 'CERRADA') h += `<div class="c"><div class="t">Sugerencia: tu orden de costumbre</div><div class="m">En las últimas jornadas recorriste esta ruta en otro orden. ¿Lo aplico?</div><div class="r" style="margin-top:8px"><button class="g" data-a="habit">Aplicar</button><button class="g s" data-a="nohabit">Ignorar</button></div></div>`;
  if (kind === 'REPARTO' && run.status === 'EN_CURSO' && pend.length > 2) h += '<button class="s" style="width:100%;margin:4px 0" data-a="sugg">Sugerir mejor orden (menos km)</button>';
  return h;
}
const orderBtns = (run, s, i) => (s.status === 'PENDIENTE' && run.status !== 'CERRADA' ? `<div class="r" style="margin-top:8px"><button class="s z" data-a="up" data-i="${i}">↑ Subir</button><button class="s z" data-a="down" data-i="${i}">↓ Bajar</button><button class="s z" data-a="first" data-i="${i}">⤒ Ir primero</button></div>` : '');
const pct = (run) => (run.stops.length ? Math.round((run.stops.filter((s) => s.status !== 'PENDIENTE').length / run.stops.length) * 100) : 0);
const progress = (run) => { const done = run.stops.filter((s) => s.status !== 'PENDIENTE').length; return `${done} / ${run.stops.length}`; };
const runPicker = (kind, run) => (S.alts[kind] || []).length > 1 ? `<div class="c"><div class="m">Tenés ${S.alts[kind].length} jornadas hoy: tocá para cambiar</div><div class="r" style="flex-wrap:wrap;margin-top:6px">${S.alts[kind].map((x) => `<button class="s ${x.id === run.id ? '' : 'z'}" data-a="pickrun" data-id="${x.id}">${esc(x.route)}</button>`).join('')}</div></div>` : '';
function runBar(run, kind) {
  const start = run.status === 'PLANIFICADA' ? `<button data-a="start" style="width:100%">${kind === 'PREVENTA' ? 'Iniciar mi jornada' : 'Iniciar reparto'}</button>` : '';
  const blocked = run.stops.some((s) => (kind === 'PREVENTA' || s.required) && s.status === 'PENDIENTE');
  const close = run.status === 'EN_CURSO' ? `<button data-a="close" ${blocked ? 'disabled' : ''} style="width:100%">${kind === 'PREVENTA' ? 'Terminar jornada' : 'Cerrar reparto'}</button>` : '';
  return runPicker(kind, run) + `<div class="c"><div class="r"><div class="g"><span class="t">${esc(run.route)}</span><div class="m">${run.status.replace('_', ' ').toLowerCase()} · ${progress(run)}</div></div><button class="s z ib" data-a="map">${MAPICON} Mapa</button></div><div class="pg"><i style="width:${pct(run)}%"></i></div>${start || close ? '<div style="height:8px"></div>' + start + close : ''}${run.status === 'EN_CURSO' ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" style="width:auto" data-a="share" ${S.share ? 'checked' : ''}> Compartir mi ubicación (cada 2 min)</label>` : ''}</div>`;
}
async function loadGoal() { if (!can('ventas.ver_propias')) return; try { uset('goal', await api('GET', '/goals/mine')); } catch { /* sin señal: se muestra la última */ } }
function goalBar() {
  const g = uget('goal', null); if (!g || !Number(g.target)) return '';
  return `<div class="c"><div class="r"><div class="g"><span class="t">Mi meta del mes</span><div class="m">${money(g.sold)} de ${money(g.target)}${Number(g.commissionPct) ? ` · comisión estimada ${money(g.commission)}` : ''}</div></div><span class="tag ${g.progress >= 100 ? 'ok' : ''}">${g.progress}%</span></div><div class="pg"><i style="width:${Math.min(100, g.progress)}%"></i></div></div>`;
}
function preventa(run) {
  return goalBar() + runBar(run, 'PREVENTA') + nextBanner(run, 'PREVENTA') + run.stops.map((s, i) => `<div class="c"><div class="r"><span class="n ${s.hasOrder ? 'done' : ''}">${i + 1}</span><div class="g"><span class="t">${esc(s.customer)}</span><div class="m">${esc(s.address || 'Sin dirección')}</div></div><span class="tag ${s.hasOrder ? 'ok' : ''}">${s.hasOrder ? 'con pedido' : 'sin pedido'}</span></div>${run.status === 'EN_CURSO' ? `<div class="r" style="margin-top:8px"><button class="g" data-a="order" data-i="${i}">${s.hasOrder ? 'Otro pedido' : 'Tomar pedido'}</button>${s.status === 'PENDIENTE' ? `<button class="s" data-a="visit" data-i="${i}">Sin pedido…</button>` : ''}</div>` : ''}${orderBtns(run, s, i)}</div>`).join('');
}
function reparto(run) {
  let h = runBar(run, 'REPARTO') + nextBanner(run, 'REPARTO');
  h += run.stops.map((s, i) => `<div class="c"><div class="r"><span class="n ${s.status === 'ENTREGADA' ? 'done' : s.status === 'NO_ENTREGADA' ? 'x' : ''}">${i + 1}</span><div class="g"><span class="t">${esc(s.customer)}</span><div class="m">${esc(s.address || 'Sin dirección')}</div><div class="m">Pedido #${s.saleNumber} · <b>${money(s.saleTotal)}</b>${s.paymentTerm === 'CUENTA_CORRIENTE' ? ' · cta. cte.' : ''}</div></div><span class="tag ${s.status === 'ENTREGADA' ? 'ok' : s.status === 'NO_ENTREGADA' ? 'bad' : ''}">${s.status === 'PENDIENTE' && !s.required ? 'para mañana' : s.status.replace('_', ' ').toLowerCase()}</span></div>${s.status === 'PENDIENTE' && run.status === 'EN_CURSO' ? `<div style="margin-top:8px"><button style="width:100%" data-a="stop" data-i="${i}">Resolver entrega</button></div>` : ''}${orderBtns(run, s, i)}</div>`).join('');
  if (run.status !== 'CERRADA') h += pendCard(true);
  return h;
}
function bind() {
  app.querySelectorAll('[data-a]').forEach((el) => { const a = el.dataset.a; if (a === 'login') return; if (a === 'share') { el.onchange = () => { S.share = el.checked; ls.set('m.share', S.share); schedulePing(); }; return; } el.onclick = () => act(a, el.dataset); });
}
async function act(a, d) {
  const kind = S.tab, run = S.runs[kind];
  try {
    if (a === 'refresh') return refresh();
    if (a === 'logout') { try { localStorage.removeItem('erp.token'); } catch { /* */ } S.me = null; return render(); }
    if (a === 'tab') { S.tab = d.k; S.q = ''; uset('tab', d.k); return render(); }
    if (a === 'flush') { await flush(); return render(); }
    if (a === 'drop') { if (!(await askC({ title: 'Descartar este pendiente', danger: true, note: 'No se va a enviar nunca: se pierde lo que cargaste.', confirm: 'Sí, descartar' }))) return; ls.set('m.out', rawOut().filter((i) => i.id !== d.id)); return render(); }
    if (a === 'map') return showMap(run);
    if (a === 'pickrun') { S.pick[kind] = d.id; await loadRun(kind); return render(); }
    if (a === 'start') { const g = await mustLocate('Iniciar'); await api('POST', `/runs/${run.id}/start`, g || {}); await loadRun(kind); schedulePing(); return render(); }
    if (a === 'close') { const left = run.stops.filter((x) => x.status === 'PENDIENTE' || x.status === 'NO_ENTREGADA').map((x) => x.customer); if (!(await askC({ title: left.length ? 'Cerrar con pendientes' : 'Terminar y cerrar', danger: left.length > 0, big: left.length ? `${left.length} sin resolver` : undefined, lines: left.slice(0, 6).map((x) => ['Pendiente', x]), note: left.length ? 'Estos negocios quedan marcados como no visitados / no entregados.' : 'Después de cerrar no podés cargar más en esta ruta.', confirm: 'Cerrar' }))) return; const g = await locate(false, 5000); await api('POST', `/runs/${run.id}/close`, g || {}); toast('Cerrado'); await loadRun(kind); return render(); }
    if (a === 'order') { getGeo(); const s = run.stops[+d.i]; if (!S.cat) await loadCatalog(); if (!S.cat) throw { message: 'No hay catálogo en este celular: conectate una vez para descargarlo' }; S.order = { stop: s, lines: [], q: '' }; return render(); }
    if (a === 'newc') { S.sheet = { type: 'customer' }; return render(); }
    if (a === 'visit') { S.sheet = { type: 'visit', stop: run.stops[+d.i] }; return render(); }
    if (a === 'stop') { S.sheet = { type: 'stop', stop: run.stops[+d.i] }; return render(); }
    if (a === 'up' || a === 'down' || a === 'first') {
      const i = +d.i, pend = run.stops.map((x, k) => k).filter((k) => run.stops[k].status === 'PENDIENTE'); const pos = pend.indexOf(i); const tgt = a === 'first' ? 0 : a === 'up' ? pos - 1 : pos + 1;
      if (tgt < 0 || tgt >= pend.length || tgt === pos) return; const items = pend.map((k) => run.stops[k]); const [it] = items.splice(pos, 1); items.splice(tgt, 0, it); pend.forEach((k, n) => { run.stops[k] = items[n]; });
      uset('run.' + kind, run); render(); api('PUT', `/runs/${run.id}/order`, { stopIds: items.map((x) => x.id) }).catch((e) => toast(e.net ? 'Orden guardado solo en este celular (sin señal)' : e.message, !e.net)); return;
    }
    if (a === 'habit') { const h = S.habit; const byId = new Map(run.stops.map((x) => [x.id, x])); const pend = run.stops.map((x, k) => k).filter((k) => run.stops[k].status === 'PENDIENTE'); h.order.forEach((id, n) => { if (byId.has(id) && pend[n] !== undefined) run.stops[pend[n]] = byId.get(id); }); S.habit = null; uset('run.' + kind, run); render(); await api('PUT', `/runs/${run.id}/order`, { stopIds: h.order }).catch(() => {}); return toast('Orden de costumbre aplicado'); }
    if (a === 'nohabit') { S.habit = null; return render(); }
    if (a === 'sugg') {
      const r = await api('POST', `/runs/${run.id}/suggest-reorder`); if (!r.suggestion) return toast(r.reason || 'Ya está bien ordenado');
      const sg = (await api('GET', '/suggestions'))[0]; if (!sg) return toast('Ya está bien ordenado');
      const ok = await askC({ title: 'Hay un orden más corto', big: `~${sg.payload.savedKm} km menos`, note: '¿Aplicar el nuevo orden de visitas?', confirm: 'Aplicar' }); await api('POST', `/suggestions/${sg.id}/decide`, { accept: ok }); if (ok) await loadRun(kind); return render();
    }
    if (a === 'addp') { const p = S.pend[+d.i]; await api('POST', `/runs/${run.id}/stops`, { saleId: p.id }); toast('Sumado a tu reparto'); await loadRun(kind); return render(); }
  } catch (e) { toast(e.message || 'Error', true); }
}

// ---------- tomar pedido ----------
// Paso 1: lista de productos (siempre visible, con foto). Tocar uno pregunta la cantidad y vuelve a la lista. "Siguiente" abre el paso 2: revisar y corregir. Recién "Confirmar pedido" lo envía.
const picCache = {}; let picIO = null;
const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'es');
const picBox = (p) => `<div class="pic" data-code="${esc(p.code)}"><span>${esc((String(p.name || '?').trim()[0] || '?').toUpperCase())}</span></div>`;
// Las fotos se guardan en web/public/m/fotos/CODIGO.jpg (el código del producto). Sin foto queda la inicial. Se piden recién cuando el cuadro aparece en pantalla.
function wirePics(root) {
  const load = (d) => { const code = d.dataset.code; if (!code || picCache[code] === 'no') return; const im = new Image(); im.alt = ''; im.onload = () => { picCache[code] = 'ok'; d.textContent = ''; d.appendChild(im); }; im.onerror = () => { picCache[code] = 'no'; }; im.src = '/m/fotos/' + encodeURIComponent(code) + '.jpg'; };
  if (picIO) picIO.disconnect();
  picIO = 'IntersectionObserver' in window ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { picIO.unobserve(e.target); load(e.target); } }), { rootMargin: '300px' }) : null;
  (root || app).querySelectorAll('.pic[data-code]').forEach((d) => { if (picIO) picIO.observe(d); else load(d); });
}
function startOrder(customerId) {
  const c = S.cat && S.cat.customers.find((x) => x.id === customerId); if (!c) return toast('Ese cliente no está en este celular: actualizá con ↻', true);
  S.order = { stop: { customerId: c.id, customer: c.name }, lines: [], q: '', step: 'pick' }; getGeo(); render(); // getGeo: va tomando la ubicación mientras se arma el pedido
}
// Pregunta la cantidad de un producto (cuadro grande, con + y −). Devuelve el texto de la cantidad o null si cancela.
function askQty(p, price, cur) {
  return new Promise((res) => {
    const w = !!p.soldByWeight; const d = document.createElement('div'); d.className = 'cf';
    d.innerHTML = `<div class="cfb" role="dialog"><div class="r">${picBox(p)}<div class="g"><div class="t" style="font-size:19px">${esc(p.name)}</div><div class="m">${money(price)}${w ? ' por kg' : ' cada uno'}</div></div></div><label>${w ? '¿Cuántos kg?' : '¿Cuántas unidades?'}</label><div class="r"><button class="s qb" data-q="-">−</button><input id="qq" inputmode="${w ? 'decimal' : 'numeric'}" value="${esc(cur || '1')}" style="text-align:center;font-size:26px;font-weight:700"><button class="s qb" data-q="+">+</button></div><div class="big" id="qt" style="font-size:26px;min-height:40px"></div><div class="r" style="margin-top:8px"><button class="s g" data-v="0">Cancelar</button><button class="g" data-v="1">Agregar</button></div></div>`;
    const inp = d.querySelector('#qq'), tot = d.querySelector('#qt');
    const val = () => { const v = inp.value.replace(',', '.'); return w ? v.replace(/[^0-9.]/g, '') : v.replace(/[^0-9]/g, ''); };
    const upd = () => { const n = Number(val() || 0); tot.textContent = n > 0 ? 'Total ' + money(n * price) : ''; };
    inp.oninput = () => { inp.value = val(); upd(); }; upd();
    d.querySelectorAll('[data-q]').forEach((b) => { b.onclick = () => { const n = Number(val() || 0); const st = w ? 0.5 : 1; inp.value = String(Math.max(0, +(n + (b.dataset.q === '+' ? st : -st)).toFixed(3))); upd(); }; });
    d.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { const v = val(); if (b.dataset.v === '1' && !(Number(v) > 0)) { tot.textContent = 'Escribí una cantidad mayor a 0'; return; } d.remove(); res(b.dataset.v === '1' ? v : null); }; });
    document.body.appendChild(d); wirePics(d); inp.focus(); inp.select();
  });
}
function orderView() {
  const o = S.order, cat = S.cat; o.step = o.step || 'pick';
  const c = cat.customers.find((x) => x.id === o.stop.customerId) || { id: o.stop.customerId };
  const total = o.lines.reduce((t, l) => t + Number(l.qty || 0) * l.price, 0);
  const prodOf = (l) => cat.products.find((x) => x.id === l.productId) || { code: '', name: l.name };
  const okAll = o.lines.length > 0 && o.lines.every((l) => Number(l.qty) > 0);
  if (o.step === 'review') {
    app.innerHTML = head('Revisá el pedido', '<button class="s z" data-o="more">‹ Productos</button>') + `<div class="c"><div class="m">Cliente</div><div class="t" style="font-size:19px">${esc(o.stop.customer)}</div></div>`
      + (o.lines.length ? o.lines.map((l, i) => `<div class="c"><div class="r">${picBox(prodOf(l))}<div class="g"><div class="t">${esc(l.name)}</div><div class="m">${money(l.price)}${l.byWeight ? ' por kg' : ' cada uno'}</div></div><button class="d z" data-o="del" data-i="${i}">Quitar</button></div><div class="r" style="margin-top:10px"><button class="s qb" data-o="minus" data-i="${i}">−</button><input inputmode="${l.byWeight ? 'decimal' : 'numeric'}" value="${esc(l.qty)}" data-o="qty" data-i="${i}" style="text-align:center;font-size:20px;font-weight:700"><button class="s qb" data-o="plus" data-i="${i}">+</button><b style="min-width:96px;text-align:right">${money(Number(l.qty || 0) * l.price)}</b></div></div>`).join('') : '<div class="c m">No hay productos. Volvé a la lista para agregar.</div>')
      + `<button class="s" style="width:100%" data-o="more">+ Agregar más productos</button><div class="bar"><div class="r"><div class="g"><div class="m">${o.lines.length} producto(s)</div><div class="t" style="font-size:22px">${money(total)}</div></div><button data-o="save" ${okAll ? '' : 'disabled'} style="min-width:170px">Confirmar pedido</button></div></div>`;
  } else {
    const q = norm(o.q).trim(); let list = cat.products.slice().sort(byName);
    if (q) list = list.filter((p) => norm(p.name + ' ' + p.code).includes(q) || (p.barcode && String(p.barcode) === o.q.trim()));
    const tile = (p) => { const l = o.lines.find((x) => x.productId === p.id); return `<button class="tile pt" data-o="pick" data-id="${p.id}">${l ? `<span class="bdg">${esc(l.qty)}${p.soldByWeight ? ' kg' : ''}</span>` : ''}${picBox(p)}<div class="pn">${esc(p.name)}</div><div class="pp">${money(priceFor(c, p))}${p.soldByWeight ? '/kg' : ''}</div></button>`; };
    app.innerHTML = head(o.stop.customer, '<button class="s z" data-o="back">‹ Salir</button>') + `<input id="q" placeholder="Buscar producto…" value="${esc(o.q)}" autocomplete="off">`
      + (list.length ? `<div class="grid">${list.slice(0, 200).map(tile).join('')}</div>${list.length > 200 ? '<div class="m" style="text-align:center">Escribí para acotar la lista</div>' : ''}` : '<div class="c m">No hay productos con ese nombre.</div>')
      + `<div class="bar"><div class="r"><div class="g"><div class="m">${o.lines.length} producto(s)</div><div class="t" style="font-size:22px">${money(total)}</div></div><button data-o="next" ${o.lines.length ? '' : 'disabled'} style="min-width:170px">Siguiente</button></div></div>`;
    const qi = document.getElementById('q'); qi.oninput = () => { o.q = qi.value; const pos = qi.selectionStart; orderView(); const n = document.getElementById('q'); n.focus(); n.setSelectionRange(pos, pos); };
  }
  wirePics();
  app.querySelectorAll('[data-o]').forEach((el) => { const a = el.dataset.o, i = +el.dataset.i;
    if (a === 'qty') { el.oninput = () => { const v = el.value.replace(',', '.'); o.lines[i].qty = o.lines[i].byWeight ? v.replace(/[^0-9.]/g, '') : v.replace(/[^0-9]/g, ''); }; el.onchange = () => orderView(); return; }
    el.onclick = async () => {
      if (a === 'back') { if (!o.lines.length || await askC({ title: 'Descartar este pedido', danger: true, big: `${o.lines.length} producto(s)`, note: 'Se pierde lo que cargaste.', confirm: 'Sí, descartar' })) { S.order = null; render(); } }
      else if (a === 'pick') {
        const p = cat.products.find((x) => x.id === el.dataset.id); const ex = o.lines.find((l) => l.productId === p.id);
        const qty = await askQty(p, priceFor(c, p), ex && ex.qty); if (qty == null) return;
        if (ex) ex.qty = qty; else o.lines.push({ productId: p.id, name: p.name, qty, price: priceFor(c, p), byWeight: p.soldByWeight });
        const y = window.scrollY; o.q = ''; orderView(); window.scrollTo(0, y); toast(`${p.name}: ${qty}${p.soldByWeight ? ' kg' : ''} agregado`);
      }
      else if (a === 'next') { o.step = 'review'; orderView(); window.scrollTo(0, 0); }
      else if (a === 'more') { o.step = 'pick'; orderView(); window.scrollTo(0, 0); }
      else if (a === 'plus') { o.lines[i].qty = String(+(Number(o.lines[i].qty || 0) + (o.lines[i].byWeight ? 0.5 : 1)).toFixed(3)); orderView(); }
      else if (a === 'minus') { o.lines[i].qty = String(Math.max(0, +(Number(o.lines[i].qty || 0) - (o.lines[i].byWeight ? 0.5 : 1)).toFixed(3))); orderView(); }
      else if (a === 'del') { o.lines.splice(i, 1); orderView(); }
      else if (a === 'save') saveOrder();
    }; });
}
let saving = false;
async function saveOrder() {
  if (saving) return; saving = true; const o = S.order, cat = S.cat;
  try {
    const total = o.lines.reduce((t, l) => t + Number(l.qty) * l.price, 0);
    if (!(await askC({ title: 'Guardar este pedido', big: money(total), lines: [['Negocio', o.stop.customer], ['Productos', String(o.lines.length)], ['Entrega', 'mañana']], confirm: 'Guardar pedido' }))) return;
    const g = await mustLocate('Guardar el pedido');
    const payload = { pointOfSaleId: cat.pointsOfSale[0] && cat.pointsOfSale[0].id, customerId: o.stop.customerId, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', clientCreatedAt: new Date().toISOString(), lines: o.lines.map((l) => ({ productId: l.productId, quantity: l.qty, unitPrice: String(l.price) })), geo: g || undefined };
    if (!payload.pointOfSaleId) throw { message: 'Tu usuario no tiene punto de venta asignado' };
    const sent = await send('SALE', payload, `${o.stop.customer} · ${money(total)}`);
    const run = S.runs.PREVENTA; if (run) { run.stops.forEach((s) => { if (s.customerId === o.stop.customerId) { s.hasOrder = true; s.orderCount = (s.orderCount || 0) + 1; } }); uset('run.PREVENTA', run); }
    S.order = null; toast(sent ? 'Pedido guardado ✔' : 'Pedido guardado: se envía solo cuando haya señal'); render();
  } catch (e) { toast(e.message || 'Error', true); } finally { saving = false; }
}

// ---------- clientes y precios: se guardan en el celular y se buscan sin señal ----------
const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
function listRows(kind, q) {
  const n = norm(q).trim();
  if (kind === 'NUEVO') {
    const cs = (S.cat && S.cat.customers) || []; const all = n ? cs.filter((c) => norm(c.name + ' ' + c.code).includes(n)) : cs; const rows = all.slice().sort(byName).slice(0, 40);
    if (!rows.length) return '<div class="c m">' + (cs.length ? 'Sin resultados.' : 'Todavía no hay clientes en este celular: conectate una vez y tocá ↻ para descargarlos.') + '</div>';
    return rows.map((c) => `<button class="tile cl" data-n="${c.id}"><span class="t" style="font-size:18px">${esc(c.name)}</span><span class="m">${esc(c.code)} · ${esc(c.address || 'Sin dirección')}</span></button>`).join('') + (all.length > 40 ? '<div class="m" style="text-align:center;margin-top:8px">Mostrando 40: escribí para acotar</div>' : '');
  }
  if (kind === 'CLIENTES') {
    const all = n ? S.cust.filter((c) => norm(c.name + ' ' + c.code + ' ' + (c.cuit || '')).includes(n)) : S.cust; const rows = all.slice(0, 40);
    if (!rows.length) return '<div class="c m">' + (S.cust.length ? 'Sin resultados.' : 'Todavía no hay clientes guardados en este celular: conectate una vez para descargarlos.') + '</div>';
    return rows.map((c) => `<div class="c" data-c="${c.id}"><div class="r"><div class="g"><span class="t">${esc(c.name)}</span><div class="m">${esc(c.code)} · ${esc(c.address || 'Sin dirección')}</div></div>${c.bal !== undefined && Number(c.bal) !== 0 ? `<span class="tag ${Number(c.bal) > 0 ? 'warn' : 'ok'}">${money(c.bal)}</span>` : ''}</div></div>`).join('') + (all.length > 40 ? '<div class="m" style="text-align:center">Mostrando 40: escribí para acotar</div>' : '');
  }
  const all = n ? S.prod.filter((p) => norm(p.name + ' ' + p.code).includes(n) || (p.barcode && String(p.barcode) === q.trim())) : S.prod; const rows = all.slice(0, 40);
  if (!rows.length) return '<div class="c m">' + (S.prod.length ? 'Sin resultados.' : 'Todavía no hay productos guardados en este celular: conectate una vez para descargarlos.') + '</div>';
  return rows.map((p) => `<div class="c"><div class="r"><div class="g"><span class="t">${esc(p.name)}</span><div class="m">${esc(p.code)}</div></div><b>${money(p.price)}</b></div></div>`).join('') + (all.length > 40 ? '<div class="m" style="text-align:center">Mostrando 40: escribí para acotar</div>' : '');
}
function bindList(kind) {
  const q = document.getElementById('q'), res = document.getElementById('res'); if (!q) return; q.value = S.q;
  const paint = () => { res.innerHTML = listRows(kind, S.q); res.querySelectorAll('[data-c]').forEach((el) => { el.onclick = () => { S.sheet = { type: 'cust', c: S.cust.find((x) => x.id === el.dataset.c) }; render(); }; }); res.querySelectorAll('[data-n]').forEach((el) => { el.onclick = () => startOrder(el.dataset.n); }); };
  q.oninput = () => { S.q = q.value; paint(); }; paint();
}
function custSheet() {
  const c = S.sheet.c, canPay = can('cobranzas.registrar') && c.kind !== 'CONSUMIDOR_FINAL';
  app.innerHTML = head(c.name, '<button class="s z" data-s="x">Volver</button>') + `<div class="c"><div class="m">${esc(c.code)}${c.cuit ? ' · CUIT ' + esc(c.cuit) : ''}</div><div>${esc(c.address || 'Sin dirección')}</div>${c.phone ? `<div style="margin-top:6px"><a href="tel:${esc(c.phone)}" style="color:var(--ac)">${esc(c.phone)}</a></div>` : ''}${c.bal !== undefined ? `<div class="m" style="margin-top:8px">Saldo de cuenta corriente</div><div class="t" style="font-size:22px">${money(c.bal)}</div>` : ''}${c.lat ? `<a href="https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lng}" target="_blank" rel="noreferrer"><button class="s" style="width:100%;margin-top:8px">Cómo llegar</button></a>` : ''}</div>`
    + (canPay ? `<div class="c"><div class="t">Registrar cobro</div><label>Importe</label><input id="amt" inputmode="decimal" placeholder="0"><label>Cómo pagó</label><select id="mth"><option value="EFECTIVO">Efectivo</option><option value="TRANSFERENCIA">Transferencia</option><option value="OTRO">Otro</option></select><div style="height:12px"></div><button data-s="pay" style="width:100%">Registrar cobro</button><p class="m">Sin señal queda guardado y se envía solo. El efectivo necesita tu caja abierta.</p></div>` : '');
  app.querySelectorAll('[data-s]').forEach((el) => { el.onclick = async () => {
    if (el.dataset.s === 'x') { S.sheet = null; return render(); }
    const amt = document.getElementById('amt').value.replace(',', '.'); if (!(Number(amt) > 0)) return toast('Escribí el importe', true);
    el.disabled = true;
    try {
      if (!(await askC({ title: 'Registrar este cobro', big: money(amt), lines: [['Cliente', c.name], ['Medio', document.getElementById('mth').selectedOptions[0].text]], confirm: 'Registrar cobro' }))) { el.disabled = false; return; }
      const sent = await send('HTTP', { method: 'POST', path: '/payments', body: { customerId: c.id, amount: amt, method: document.getElementById('mth').value } }, `Cobro ${money(amt)} · ${c.name}`); S.sheet = null;
      toast(sent ? 'Cobro registrado ✔' : 'Guardado sin señal: se envía solo al volver'); render(); if (sent) loadCustomers().then(render);
    } catch (e) { toast(e.message || 'Error', true); el.disabled = false; }
  }; });
}
// ---------- hojas: visita sin pedido / resolver entrega ----------
function customerSheet() {
  app.innerHTML = head('Nuevo cliente', '<button class="s z" data-s="x">Volver</button>') + `<div class="c"><label>Nombre del negocio *</label><input id="cn" autocomplete="off"><label>Dirección</label><input id="ca"><label>Teléfono</label><input id="cp" inputmode="tel"><label>CUIT (si no lo tenés, queda como provisorio)</label><input id="cc" inputmode="numeric"><label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="cg" checked style="width:auto"> Estoy en el negocio: usar mi ubicación</label><p class="m">Si lo cargás desde otro lugar, destildalo: la ubicación se marca después en la web (Clientes → Datos). El código lo asigna el sistema solo.</p><div style="height:8px"></div><button data-s="ok" style="width:100%">Guardar cliente</button></div>`;
  app.querySelectorAll('[data-s]').forEach((el) => { el.onclick = async () => {
    if (el.dataset.s === 'x') { S.sheet = null; return render(); }
    const v = (id) => document.getElementById(id).value.trim(); const name = v('cn'); if (name.length < 2) return toast('Escribí el nombre del negocio', true);
    el.disabled = true;
    try {
      if (!(await askC({ title: 'Crear este cliente', lines: [['Negocio', name], ['Dirección', v('ca') || '—'], ['CUIT', v('cc') || 'Provisorio']], note: 'Queda en tu cartera. El código lo asigna el sistema.', confirm: 'Crear cliente' }))) { el.disabled = false; return; }
      const g = document.getElementById('cg').checked ? await mustLocate('Guardar el cliente') : null; const body = { tradeName: name, ...(v('ca') ? { address: v('ca') } : {}), ...(v('cp') ? { phone: v('cp') } : {}), ...(v('cc') ? { cuit: v('cc') } : {}), ...(g ? { lat: g.lat, lng: g.lng } : {}) };
      const sent = await send('HTTP', { method: 'POST', path: '/customers', body }, `Cliente nuevo: ${name}`); S.sheet = null;
      toast(sent ? 'Cliente creado ✔ (quedó en tu cartera)' : 'Guardado sin señal: se crea y recibe su código al sincronizar'); render(); if (sent) { loadCatalog(); loadCustomers().then(render); }
    } catch (e) { toast(e.message || 'Error', true); el.disabled = false; }
  }; });
}
function sheet() {
  if (S.sheet.type === 'customer') return customerSheet();
  if (S.sheet.type === 'cust') return custSheet();
  const sh = S.sheet, s = sh.stop;
  if (sh.type === 'visit') {
    app.innerHTML = head(s.customer, '<button class="s z" data-s="x">Volver</button>') + `<div class="c"><label>Resultado</label><select id="res"><option value="SIN_PEDIDO">No quiso pedir</option><option value="CERRADO">Estaba cerrado</option><option value="AUSENTE">No estaba</option></select><label>Nota (opcional)</label><input id="nt"><div style="height:12px"></div><button data-s="ok" style="width:100%">Guardar visita</button></div>`;
  } else {
    app.innerHTML = head(s.customer, '<button class="s z" data-s="x">Volver</button>') + `<div class="c"><div class="m">Pedido #${s.saleNumber}</div><div class="t" style="font-size:22px">${money(s.saleTotal)}</div><label>¿Cuánto te pagaron? (dejá vacío si no pagó)</label><input id="amt" inputmode="decimal" placeholder="0"><label>Cómo te pagaron</label><select id="mth"><option value="EFECTIVO">Efectivo</option><option value="TRANSFERENCIA">Transferencia</option><option value="OTRO">Otro</option></select><label>Nota (opcional)</label><input id="nt"></div>
      <button data-s="del" style="width:100%">Entregado completo</button><div style="height:8px"></div><button class="d" data-s="no" style="width:100%">Cerrado / no se pudo entregar (queda pendiente)</button><p class="m">Para entrega parcial usá la app completa.</p>`;
  }
  app.querySelectorAll('[data-s]').forEach((el) => { el.onclick = async () => {
    const a = el.dataset.s; if (a === 'x') { S.sheet = null; return render(); }
    el.disabled = true;
    try {
      const note = document.getElementById('nt').value.trim() || undefined;
      const amt0 = sh.type === 'visit' ? '' : document.getElementById('amt').value.replace(',', '.');
      if (!(await askC(sh.type === 'visit' ? { title: 'Guardar la visita', lines: [['Negocio', s.customer], ['Resultado', document.getElementById('res').selectedOptions[0].text]], confirm: 'Guardar visita' } : { title: a === 'del' ? 'Confirmar la entrega' : 'Marcar como NO entregado', danger: a !== 'del', big: Number(amt0) > 0 ? 'Cobro ' + money(amt0) : undefined, lines: [['Negocio', s.customer]], note: a === 'del' ? undefined : 'Queda pendiente para otra visita.', confirm: a === 'del' ? 'Sí, entregado' : 'No se entregó' }))) { el.disabled = false; return; }
      if (sh.type === 'visit') { const g = await mustLocate('Guardar la visita'); await send('VSTOP', { stopId: s.id, result: document.getElementById('res').value, note, ...(g || {}) }, `${s.customer} · visita`); s.status = document.getElementById('res').value; }
      else {
        const g = await mustLocate(a === 'del' ? 'Registrar la entrega' : 'Registrar'); const amt = document.getElementById('amt').value.replace(',', '.'); const collect = Number(amt) > 0 ? amt : undefined;
        const st = a === 'del' ? 'ENTREGADA' : 'NO_ENTREGADA';
        await send('STOP', { stopId: s.id, status: st, note, collect, collectMethod: collect ? document.getElementById('mth').value : undefined, ...(g || {}) }, `${s.customer} · ${st}`); s.status = st;
      }
      const run = S.runs[S.tab]; uset('run.' + S.tab, run); S.sheet = null; toast('Registrado ✔'); await loadRun(S.tab); render();
    } catch (e) { toast(e.message || 'Error', true); el.disabled = false; }
  }; });
}

// ---------- mapa: se carga recién al abrirlo (Leaflet desde internet), así la pantalla normal no gasta ----------
let leafletP;
const LEAF = ['https://unpkg.com/leaflet@1.9.4/dist/', 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/', 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/'];
function loadLeaflet() { // se prueba con 3 servidores por si uno no responde
  if (window.L) return Promise.resolve();
  return leafletP || (leafletP = (async () => {
    for (const b of LEAF) {
      try { await new Promise((res, rej) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = b + 'leaflet.css'; document.head.appendChild(l); const s = document.createElement('script'); s.src = b + 'leaflet.js'; s.onload = res; s.onerror = () => { s.remove(); l.remove(); rej(); }; document.head.appendChild(s); }); if (window.L) return; } catch { /* siguiente servidor */ }
    }
    leafletP = null; throw { message: 'El mapa necesita conexión a internet' };
  })());
}
async function showMap(run) {
  app.innerHTML = head('Mapa · ' + esc(run.route), '<button class="s z" data-m="x">Volver</button>') + '<div id="map" class="m" style="height:70vh;border-radius:12px;border:1px solid var(--line);background:#16201d;display:grid;place-items:center;text-align:center;padding:16px">Cargando el mapa…</div><p class="m" id="mn">Tocá un punto para ver el cliente y "Cómo llegar".</p>';
  document.querySelector('[data-m=x]').onclick = () => { mapObj && mapObj.remove(); mapObj = null; render(); };
  const box = document.getElementById('map');
  try { await loadLeaflet(); } catch (e) { box.textContent = e.message + '. Volvé a intentarlo cuando tengas señal.'; return; }
  if (!document.getElementById('map')) return; box.textContent = ''; box.style.display = 'block'; box.style.padding = '0';
  // Número = lugar real en la ruta; si el cliente no tiene ubicación, se usa donde se levantó su pedido.
  const pts = run.stops.map((s, i) => ({ s, i, la: s.lat ?? s.orderLat, ln: s.lng ?? s.orderLng })).filter((o) => o.la && o.ln);
  const L = window.L, m = (mapObj = L.map('map', { zoomControl: true, attributionControl: true }));
  let terr = 0; const tl = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap', referrerPolicy: 'origin' }).addTo(m);
  tl.on('tileerror', () => { if (++terr === 6) { const n = document.getElementById('mn'); if (n) n.textContent = 'No se están cargando las imágenes del mapa: revisá la señal. Los puntos de los clientes se ven igual.'; } });
  const col = (s) => (s.status === 'ENTREGADA' || s.status === 'PEDIDO' ? '#34d399' : s.status === 'NO_ENTREGADA' || s.status === 'CERRADO' ? '#f87171' : s.hasOrder ? '#34d399' : '#fbbf24');
  const b = []; pts.forEach(({ s, i, la, ln }) => { const ll = [Number(la), Number(ln)]; b.push(ll); L.circleMarker(ll, { radius: 11, color: '#000', weight: 2, fillColor: col(s), fillOpacity: 0.95 }).addTo(m).bindPopup(`<b>${i + 1}. ${esc(s.customer)}</b><br>${esc(s.address || '')}<br><a href="https://www.google.com/maps/dir/?api=1&destination=${la},${ln}" target="_blank" rel="noreferrer">Cómo llegar</a>`); });
  // Dónde se levantó cada pedido de hoy (puntos celestes). El preventista ve los suyos; el administrador, todos.
  let nOrd = 0; try { const os = await api('GET', '/sales/map?date=' + today()); os.forEach((o) => { const ll = [o.lat, o.lng]; b.push(ll); nOrd++; L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: '#38bdf8', fillOpacity: 1 }).addTo(m).bindPopup(`<b>Pedido #${o.number}</b><br>${esc(o.customer)}<br>Lo levantó ${esc(o.seller)}<br>${money(o.total)}`); }); } catch { /* sin señal: se ve el resto */ }
  if (b.length) m.fitBounds(b, { padding: [30, 30], maxZoom: 16 }); else m.setView([-34.6, -58.4], 11);
  const sin = run.stops.length - pts.length; const n0 = document.getElementById('mn'); if (n0) n0.textContent = (nOrd ? `Puntos celestes: dónde se levantaron ${nOrd} pedido(s) de hoy. ` : '') + (sin > 0 ? `${sin} cliente(s) de esta ruta no tienen ubicación cargada y no aparecen en el mapa. ` : '') + 'Tocá un punto para ver el cliente y "Cómo llegar".';
  setTimeout(() => m.invalidateSize(), 200);
  getGeo().then((me) => { if (!me || mapObj !== m) return; const ll = [Number(me.lat), Number(me.lng)]; L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(m).bindPopup('Estoy acá'); if (!b.length) m.setView(ll, 15); });
}
let mapObj = null;

// ---------- ubicación en vivo para el administrador: 1 lectura de baja potencia cada 2 min, solo con la pantalla visible ----------
let pingT;
function schedulePing() { clearInterval(pingT); if (!S.share || !S.me) return; pingT = setInterval(async () => {
  if (document.hidden || !S.share) return; const run = ['PREVENTA', 'REPARTO'].map((k) => S.runs[k]).find((r) => r && r.status === 'EN_CURSO'); if (!run) return;
  const g = await locate(false, 8000); if (g) api('POST', '/tracking/ping', { ...g, runId: run.id }).catch(() => {});
}, 120000); }
// ---------- sincronización entre dispositivos: un contador muy liviano; si cambió (otro equipo hizo algo) se vuelve a leer la ruta ----------
let lastRev = null;
async function pollRev() {
  if (!S.me || document.hidden || S.order || S.sheet || mapObj || S.loading) return;
  try { const r = await api('GET', '/sync/rev'); const changed = lastRev !== null && r.rev !== lastRev; lastRev = r.rev; if (changed) { await flush(); await Promise.all([...roles().map(loadRun), loadCustomers(), loadProducts()]); uset('rev', r.rev); if (!S.order && !S.sheet && !mapObj) render(); } } catch { /* sin señal */ }
}
setInterval(pollRev, 60000);
window.addEventListener('online', () => { wake(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (Date.now() - W.last > 4 * 60000) wake(); if (S.me && !S.order && !S.sheet && !mapObj) { flush().then(() => { render(); pollRev(); }); } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch(() => {});
boot().then(schedulePing);
})();
