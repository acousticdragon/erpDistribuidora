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

async function api(method, path, body, key) {
  let r; try { r = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json', 'X-App': 'movil', ...(key ? { 'Idempotency-Key': key } : {}), ...(tok() ? { Authorization: 'Bearer ' + tok() } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); } catch { throw { net: true, message: 'Sin conexión' }; }
  const t = await r.text(); let d = null; try { d = t ? JSON.parse(t) : null; } catch { /* no json */ }
  if (!r.ok) { if (r.status === 401 && path !== '/auth/login') { try { localStorage.removeItem('erp.token'); } catch { /* */ } S.me = null; render(); } const m = d && d.message; throw { status: r.status, message: Array.isArray(m) ? m.join('. ') : m || 'Error ' + r.status }; }
  return d;
}

// ---------- ubicación: se pide en cada pedido/entrega (alta precisión, 1 sola lectura) ----------
const geoOk = () => 'geolocation' in navigator && window.isSecureContext;
function locate(high, ms) {
  return new Promise((res) => { if (!geoOk()) return res(null); let done = false; const end = (v) => { if (!done) { done = true; res(v); } }; setTimeout(() => end(null), ms + 1500);
    navigator.geolocation.getCurrentPosition((p) => end({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6), accuracy: String(Math.round(p.coords.accuracy)) }), () => end(null), { enableHighAccuracy: high, timeout: ms, maximumAge: high ? 0 : 120000 }); });
}
async function mustLocate(what) {
  toast('Tomando tu ubicación…'); const g = await locate(true, 10000); if (g) return g;
  if (!confirm(`No pude obtener tu ubicación (activá el GPS y el permiso de ubicación).\n¿${what} igual, sin ubicación?`)) throw { message: 'Cancelado: activá la ubicación e intentá de nuevo' };
  return null;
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
const S = { me: null, view: 'home', tab: null, runs: {}, cat: null, order: null, sheet: null, loading: false, share: ls.get('m.share', true), pend: [], offline: false, habit: null };
const can = (p) => S.me && S.me.permissions.includes(p);
const canNewCustomer = () => can('clientes.gestionar') && can('clientes.crear_movil');
const roles = () => [...(can('pedidos.tomar') ? ['PREVENTA'] : []), ...(can('logistica.repartir') ? ['REPARTO'] : [])];

async function loadRun(kind) {
  try {
    const rs = (await api('GET', `/runs?date=${today()}&mine=1`)).filter((r) => r.kind === kind); const cur = rs.find((r) => r.status !== 'CERRADA') || rs[0];
    if (!cur) { S.runs[kind] = null; ls.set('m.run.' + kind, null); return; }
    const full = await api('GET', '/runs/' + cur.id); if (kind === 'REPARTO') full.stops = full.stops.filter((x) => x.saleId); S.runs[kind] = full; ls.set('m.run.' + kind, full); S.offline = false;
    if (kind === 'REPARTO') S.pend = await api('GET', '/pending-deliveries').catch(() => []);
    if (kind === 'PREVENTA' && full.status !== 'CERRADA') { const h = await api('GET', `/runs/${full.id}/habit-order`).catch(() => null); S.habit = h && h.changed ? h : null; }
  } catch (e) { if (e.net) { S.runs[kind] = ls.get('m.run.' + kind, null); S.offline = true; } else toast(e.message, true); }
}
async function loadCatalog() {
  try { const c = await api('GET', '/sync/bootstrap'); S.cat = c; ls.set('m.cat', c); } catch { S.cat = ls.get('m.cat', null); }
}
const priceFor = (c, p) => { const it = c && c.priceListId ? S.cat.priceListItems.find((x) => x.priceListId === c.priceListId && x.productId === p.id) : null; return Number((it && it.price) ?? p.price ?? 0); };

async function boot() {
  if (tok()) { try { S.me = await api('GET', '/auth/me'); } catch { /* login */ } }
  if (S.me) { if (ls.get('m.owner', null) !== S.me.id) { ls.set('m.cat', null); ls.set('m.run.PREVENTA', null); ls.set('m.run.REPARTO', null); ls.set('m.owner', S.me.id); } S.tab = roles()[0] || null; await refresh(); } render();
}
async function refresh() { if (S.loading) return; S.loading = true; render(); await Promise.all(roles().map(loadRun)); if (can('pedidos.tomar')) loadCatalog(); await flush(); S.loading = false; render(); }

// ---------- pantallas ----------
function render() {
  if (!S.me) return login();
  if (S.sheet) return sheet();
  if (S.order) return orderView();
  if (!can('app.movil')) { app.innerHTML = head('ERP móvil', '<button class="s z" data-a="logout">Salir</button>') + '<div class="c">Esta aplicación es solo para preventistas, repartidores y administradores. Tu usuario no la tiene habilitada.</div>'; bind(); return; }
  if (!roles().length) { app.innerHTML = head('ERP móvil') + '<div class="c">Tu usuario no tiene preventa ni reparto activados. Pedile al administrador que te los active.</div>'; bind(); return; }
  const kind = S.tab, run = S.runs[kind], pend = outbox().length;
  let h = head(S.me.fullName || S.me.username, `${canNewCustomer() ? '<button class="s z" data-a="newc">+ Cliente</button>' : ''}<button class="s z" data-a="refresh">${S.loading ? '…' : '↻'}</button><button class="s z" data-a="logout">Salir</button>`);
  if (roles().length > 1) h += `<div class="tabs">${roles().map((k) => `<button class="${k === kind ? '' : 's'}" data-a="tab" data-k="${k}">${k === 'PREVENTA' ? 'Pedidos' : 'Reparto'}</button>`).join('')}</div>`;
  if (S.offline) h += '<div class="c warn">Sin conexión: se muestra lo último guardado.</div>';
  if (pend) h += `<div class="c warn r"><span class="g">${pend} movimiento(s) sin enviar${outbox().some((i) => i.err) ? ' (alguno con error)' : ''}</span><button class="z" data-a="flush">Enviar</button></div>`;
  if (outbox().some((i) => i.err)) h += outbox().filter((i) => i.err).map((i) => `<div class="c bad">${esc(i.label)}: ${esc(i.err)}<div><button class="z d" data-a="drop" data-id="${i.id}">Descartar</button></div></div>`).join('');
  if (!run) h += `<div class="c m">No tenés ${kind === 'PREVENTA' ? 'ruta de pedidos' : 'reparto'} asignado para hoy.</div>`;
  else h += kind === 'PREVENTA' ? preventa(run) : reparto(run);
  app.innerHTML = h; bind();
}
const head = (t, r = '') => `<header><b>${esc(t)}</b>${r}</header>`;
function login() {
  app.innerHTML = head('ERP móvil') + `<div class="c"><label>Usuario</label><input id="u" autocomplete="username" autocapitalize="none"><label>Contraseña</label><input id="p" type="password" autocomplete="current-password"><div style="height:12px"></div><button data-a="login" style="width:100%">Entrar</button></div>`;
  document.querySelector('[data-a=login]').onclick = async () => { try { const r = await api('POST', '/auth/login', { username: document.getElementById('u').value.trim(), password: document.getElementById('p').value }); localStorage.setItem('erp.token', r.token); await boot(); } catch (e) { toast(e.message, true); } };
}
const pendingOf = (run, kind) => run.stops.filter((s) => s.status === 'PENDIENTE' && (kind === 'PREVENTA' || s.required));
function nextBanner(run, kind) {
  if (run.status === 'CERRADA') return '';
  const pend = pendingOf(run, kind); const nx = pend[0]; const failed = run.stops.filter((s) => s.status === 'NO_ENTREGADA');
  let h = '';
  if (run.status === 'EN_CURSO' && nx) h += `<div class="c" style="border-color:var(--ac)"><div class="m">SIGUIENTE</div><div class="t" style="font-size:19px">${esc(nx.customer)}</div><div class="m">${esc(nx.address || 'Sin dirección')}</div><div class="r" style="margin-top:8px">${nx.lat ? `<a class="g" href="https://www.google.com/maps/dir/?api=1&destination=${nx.lat},${nx.lng}" target="_blank" rel="noreferrer"><button class="s" style="width:100%">Cómo llegar</button></a>` : ''}<button class="g" data-a="${kind === 'PREVENTA' ? 'order' : 'stop'}" data-i="${run.stops.indexOf(nx)}">${kind === 'PREVENTA' ? 'Tomar pedido' : 'Resolver'}</button></div></div>`;
  if (pend.length) h += `<div class="c warn"><div class="t">Pendientes: ${pend.length}</div><div class="m">${pend.map((x) => esc(x.customer)).join(' · ')}</div></div>`;
  if (kind === 'REPARTO' && failed.length) h += `<div class="c bad"><div class="t">No entregados (quedan pendientes para el próximo reparto)</div><div class="m">${failed.map((x) => esc(x.customer)).join(' · ')}</div></div>`;
  if (kind === 'PREVENTA' && S.habit && run.status !== 'CERRADA') h += `<div class="c"><div class="t">Sugerencia: tu orden de costumbre</div><div class="m">En las últimas jornadas recorriste esta ruta en otro orden. ¿Lo aplico?</div><div class="r" style="margin-top:8px"><button class="g" data-a="habit">Aplicar</button><button class="g s" data-a="nohabit">Ignorar</button></div></div>`;
  if (kind === 'REPARTO' && run.status === 'EN_CURSO' && pend.length > 2) h += '<button class="s" style="width:100%;margin:4px 0" data-a="sugg">Sugerir mejor orden (menos km)</button>';
  return h;
}
const orderBtns = (run, s, i) => (s.status === 'PENDIENTE' && run.status !== 'CERRADA' ? `<div class="r" style="margin-top:8px"><button class="s z" data-a="up" data-i="${i}">↑ Subir</button><button class="s z" data-a="down" data-i="${i}">↓ Bajar</button><button class="s z" data-a="first" data-i="${i}">⤒ Ir primero</button></div>` : '');
const progress = (run) => { const done = run.stops.filter((s) => s.status !== 'PENDIENTE').length; return `${done} / ${run.stops.length}`; };
function runBar(run, kind) {
  const start = run.status === 'PLANIFICADA' ? `<button data-a="start" style="width:100%">${kind === 'PREVENTA' ? 'Iniciar mi jornada' : 'Iniciar reparto'}</button>` : '';
  const blocked = run.stops.some((s) => (kind === 'PREVENTA' || s.required) && s.status === 'PENDIENTE');
  const close = run.status === 'EN_CURSO' ? `<button data-a="close" ${blocked ? 'disabled' : ''} style="width:100%">${kind === 'PREVENTA' ? 'Terminar jornada' : 'Cerrar reparto'}</button>` : '';
  return `<div class="c"><div class="r"><div class="g"><span class="t">${esc(run.route)}</span><div class="m">${run.status.replace('_', ' ').toLowerCase()} · ${progress(run)}</div></div><button class="s z" data-a="map">🗺 Mapa</button></div>${start || close ? '<div style="height:8px"></div>' + start + close : ''}${run.status === 'EN_CURSO' ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" style="width:auto" data-a="share" ${S.share ? 'checked' : ''}> Compartir mi ubicación (cada 2 min)</label>` : ''}</div>`;
}
function preventa(run) {
  return runBar(run, 'PREVENTA') + nextBanner(run, 'PREVENTA') + run.stops.map((s, i) => `<div class="c"><div class="r"><div class="g"><span class="t">${i + 1}. ${esc(s.customer)}</span><div class="m">${esc(s.address || 'Sin dirección')}</div></div><span class="tag ${s.hasOrder ? 'ok' : ''}">${s.hasOrder ? 'con pedido' : 'sin pedido'}</span></div>${run.status === 'EN_CURSO' ? `<div class="r" style="margin-top:8px"><button class="g" data-a="order" data-i="${i}">${s.hasOrder ? 'Otro pedido' : 'Tomar pedido'}</button>${s.status === 'PENDIENTE' ? `<button class="s" data-a="visit" data-i="${i}">Sin pedido…</button>` : ''}</div>` : ''}${orderBtns(run, s, i)}</div>`).join('');
}
function reparto(run) {
  let h = runBar(run, 'REPARTO') + nextBanner(run, 'REPARTO');
  h += run.stops.map((s, i) => `<div class="c"><div class="r"><div class="g"><span class="t">${i + 1}. ${esc(s.customer)}</span><div class="m">${esc(s.address || 'Sin dirección')}</div><div class="m">Pedido #${s.saleNumber} · <b>${money(s.saleTotal)}</b>${s.paymentTerm === 'CUENTA_CORRIENTE' ? ' · cta. cte.' : ''}</div></div><span class="tag ${s.status === 'ENTREGADA' ? 'ok' : s.status === 'NO_ENTREGADA' ? 'bad' : ''}">${s.status === 'PENDIENTE' && !s.required ? 'para mañana' : s.status.replace('_', ' ').toLowerCase()}</span></div>${s.status === 'PENDIENTE' && run.status === 'EN_CURSO' ? `<div style="margin-top:8px"><button style="width:100%" data-a="stop" data-i="${i}">Resolver entrega</button></div>` : ''}${orderBtns(run, s, i)}</div>`).join('');
  if (run.status !== 'CERRADA' && S.pend.length) h += `<div class="c"><div class="t">Pedidos pendientes de entrega (${S.pend.length})</div>${S.pend.map((p, i) => `<div class="r" style="margin-top:8px"><div class="g"><b>${esc(p.customer)}</b><div class="m">#${p.number} · ${money(p.total)}${p.retry ? ' · no se pudo entregar antes' : ''}</div></div><button class="z s" data-a="addp" data-i="${i}">Sumar</button></div>`).join('')}</div>`;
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
    if (a === 'tab') { S.tab = d.k; return render(); }
    if (a === 'flush') { await flush(); return render(); }
    if (a === 'drop') { ls.set('m.out', rawOut().filter((i) => i.id !== d.id)); return render(); }
    if (a === 'map') return showMap(run);
    if (a === 'start') { const g = await mustLocate('Iniciar'); await api('POST', `/runs/${run.id}/start`, g || {}); await loadRun(kind); schedulePing(); return render(); }
    if (a === 'close') { const left = run.stops.filter((x) => x.status === 'PENDIENTE' || x.status === 'NO_ENTREGADA').map((x) => x.customer); if (!confirm(left.length ? `Quedan pendientes (no se visitaron / no se entregaron):\n\n${left.join('\n')}\n\n¿Cerrar igual?` : '¿Terminar y cerrar?')) return; const g = await locate(false, 5000); await api('POST', `/runs/${run.id}/close`, g || {}); toast('Cerrado'); await loadRun(kind); return render(); }
    if (a === 'order') { const s = run.stops[+d.i]; if (!S.cat) await loadCatalog(); if (!S.cat) throw { message: 'No hay catálogo en este celular: conectate una vez para descargarlo' }; S.order = { stop: s, lines: [], q: '' }; return render(); }
    if (a === 'newc') { S.sheet = { type: 'customer' }; return render(); }
    if (a === 'visit') { S.sheet = { type: 'visit', stop: run.stops[+d.i] }; return render(); }
    if (a === 'stop') { S.sheet = { type: 'stop', stop: run.stops[+d.i] }; return render(); }
    if (a === 'up' || a === 'down' || a === 'first') {
      const i = +d.i, pend = run.stops.map((x, k) => k).filter((k) => run.stops[k].status === 'PENDIENTE'); const pos = pend.indexOf(i); const tgt = a === 'first' ? 0 : a === 'up' ? pos - 1 : pos + 1;
      if (tgt < 0 || tgt >= pend.length || tgt === pos) return; const items = pend.map((k) => run.stops[k]); const [it] = items.splice(pos, 1); items.splice(tgt, 0, it); pend.forEach((k, n) => { run.stops[k] = items[n]; });
      ls.set('m.run.' + kind, run); render(); api('PUT', `/runs/${run.id}/order`, { stopIds: items.map((x) => x.id) }).catch((e) => toast(e.net ? 'Orden guardado solo en este celular (sin señal)' : e.message, !e.net)); return;
    }
    if (a === 'habit') { const h = S.habit; const byId = new Map(run.stops.map((x) => [x.id, x])); const pend = run.stops.map((x, k) => k).filter((k) => run.stops[k].status === 'PENDIENTE'); h.order.forEach((id, n) => { if (byId.has(id) && pend[n] !== undefined) run.stops[pend[n]] = byId.get(id); }); S.habit = null; ls.set('m.run.' + kind, run); render(); await api('PUT', `/runs/${run.id}/order`, { stopIds: h.order }).catch(() => {}); return toast('Orden de costumbre aplicado'); }
    if (a === 'nohabit') { S.habit = null; return render(); }
    if (a === 'sugg') {
      const r = await api('POST', `/runs/${run.id}/suggest-reorder`); if (!r.suggestion) return toast(r.reason || 'Ya está bien ordenado');
      const sg = (await api('GET', '/suggestions'))[0]; if (!sg) return toast('Ya está bien ordenado');
      const ok = confirm(`Un orden distinto ahorra unos ${sg.payload.savedKm} km. ¿Lo aplico?`); await api('POST', `/suggestions/${sg.id}/decide`, { accept: ok }); if (ok) await loadRun(kind); return render();
    }
    if (a === 'addp') { const p = S.pend[+d.i]; await api('POST', `/runs/${run.id}/stops`, { saleId: p.id }); toast('Sumado a tu reparto'); await loadRun(kind); return render(); }
  } catch (e) { toast(e.message || 'Error', true); }
}

// ---------- tomar pedido ----------
function orderView() {
  const o = S.order, cat = S.cat, c = cat.customers.find((x) => x.id === o.stop.customerId) || { id: o.stop.customerId };
  const q = o.q.trim().toLowerCase(); const found = q ? cat.products.filter((p) => p.name.toLowerCase().includes(q) || String(p.code).toLowerCase().includes(q) || p.barcode === o.q.trim()).slice(0, 12) : [];
  const total = o.lines.reduce((t, l) => t + Number(l.qty || 0) * l.price, 0);
  app.innerHTML = head('Pedido: ' + esc(o.stop.customer), '<button class="s z" data-o="back">Volver</button>') + `<input id="q" placeholder="Buscar producto o código" value="${esc(o.q)}" autocomplete="off">`
    + found.map((p) => `<button class="s" style="width:100%;text-align:left;margin-top:6px" data-o="add" data-id="${p.id}">${esc(p.name)} <span class="m">${money(priceFor(c, p))}${p.soldByWeight ? '/kg' : ''}</span></button>`).join('')
    + o.lines.map((l, i) => `<div class="c"><div class="t">${esc(l.name)}</div><div class="r" style="margin-top:6px"><button class="s z" data-o="minus" data-i="${i}">−</button><input inputmode="decimal" value="${esc(l.qty)}" data-o="qty" data-i="${i}" style="text-align:center"><button class="s z" data-o="plus" data-i="${i}">+</button><b style="min-width:84px;text-align:right">${money(Number(l.qty || 0) * l.price)}</b></div><button class="d z" style="margin-top:6px" data-o="del" data-i="${i}">Quitar</button></div>`).join('')
    + `<div class="bar"><div class="r"><div class="g"><div class="m">${o.lines.length} producto(s)</div><div class="t" style="font-size:20px">${money(total)}</div></div><button data-o="save" ${o.lines.length && o.lines.every((l) => Number(l.qty) > 0) ? '' : 'disabled'} style="min-width:160px">Guardar pedido</button></div></div>`;
  const qi = document.getElementById('q'); qi.oninput = () => { o.q = qi.value; const pos = qi.selectionStart; orderView(); const n = document.getElementById('q'); n.focus(); n.setSelectionRange(pos, pos); };
  app.querySelectorAll('[data-o]').forEach((el) => { const a = el.dataset.o, i = +el.dataset.i;
    if (a === 'qty') { el.oninput = () => { o.lines[i].qty = el.value.replace(',', '.'); }; el.onchange = () => orderView(); return; }
    el.onclick = async () => {
      if (a === 'back') { if (!o.lines.length || confirm('¿Descartar este pedido?')) { S.order = null; render(); } }
      else if (a === 'add') { const p = cat.products.find((x) => x.id === el.dataset.id); const ex = o.lines.find((l) => l.productId === p.id); if (ex && !p.soldByWeight) ex.qty = String(Number(ex.qty) + 1); else o.lines.push({ productId: p.id, name: p.name, qty: '1', price: priceFor(c, p), byWeight: p.soldByWeight }); o.q = ''; orderView(); }
      else if (a === 'plus') { o.lines[i].qty = String(Number(o.lines[i].qty || 0) + 1); orderView(); }
      else if (a === 'minus') { o.lines[i].qty = String(Math.max(0, Number(o.lines[i].qty || 0) - 1)); orderView(); }
      else if (a === 'del') { o.lines.splice(i, 1); orderView(); }
      else if (a === 'save') saveOrder();
    }; });
}
let saving = false;
async function saveOrder() {
  if (saving) return; saving = true; const o = S.order, cat = S.cat;
  try {
    const g = await mustLocate('Guardar el pedido'); const total = o.lines.reduce((t, l) => t + Number(l.qty) * l.price, 0);
    const payload = { pointOfSaleId: cat.pointsOfSale[0] && cat.pointsOfSale[0].id, customerId: o.stop.customerId, paymentTerm: 'CUENTA_CORRIENTE', origin: 'PREVENTA', clientCreatedAt: new Date().toISOString(), lines: o.lines.map((l) => ({ productId: l.productId, quantity: l.qty, unitPrice: String(l.price) })), geo: g || undefined };
    if (!payload.pointOfSaleId) throw { message: 'Tu usuario no tiene punto de venta asignado' };
    const sent = await send('SALE', payload, `${o.stop.customer} · ${money(total)}`);
    const run = S.runs.PREVENTA; if (run) { run.stops.forEach((s) => { if (s.customerId === o.stop.customerId) { s.hasOrder = true; s.orderCount = (s.orderCount || 0) + 1; } }); ls.set('m.run.PREVENTA', run); }
    S.order = null; toast(sent ? 'Pedido guardado ✔' : 'Pedido guardado: se envía solo cuando haya señal'); render();
  } catch (e) { toast(e.message || 'Error', true); } finally { saving = false; }
}

// ---------- hojas: visita sin pedido / resolver entrega ----------
function customerSheet() {
  app.innerHTML = head('Nuevo cliente', '<button class="s z" data-s="x">Volver</button>') + `<div class="c"><label>Nombre del negocio *</label><input id="cn" autocomplete="off"><label>Dirección</label><input id="ca"><label>Teléfono</label><input id="cp" inputmode="tel"><label>CUIT (si no lo tenés, queda como provisorio)</label><input id="cc" inputmode="numeric"><p class="m">Se toma tu ubicación actual como ubicación del negocio. El código lo asigna el sistema solo.</p><div style="height:8px"></div><button data-s="ok" style="width:100%">Guardar cliente</button></div>`;
  app.querySelectorAll('[data-s]').forEach((el) => { el.onclick = async () => {
    if (el.dataset.s === 'x') { S.sheet = null; return render(); }
    const v = (id) => document.getElementById(id).value.trim(); const name = v('cn'); if (name.length < 2) return toast('Escribí el nombre del negocio', true);
    el.disabled = true;
    try {
      const g = await mustLocate('Guardar el cliente'); const body = { tradeName: name, ...(v('ca') ? { address: v('ca') } : {}), ...(v('cp') ? { phone: v('cp') } : {}), ...(v('cc') ? { cuit: v('cc') } : {}), ...(g ? { lat: g.lat, lng: g.lng } : {}) };
      const sent = await send('HTTP', { method: 'POST', path: '/customers', body }, `Cliente nuevo: ${name}`); S.sheet = null;
      toast(sent ? 'Cliente creado ✔ (quedó en tu cartera)' : 'Guardado sin señal: se crea y recibe su código al sincronizar'); render(); if (sent) loadCatalog();
    } catch (e) { toast(e.message || 'Error', true); el.disabled = false; }
  }; });
}
function sheet() {
  if (S.sheet.type === 'customer') return customerSheet();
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
      if (sh.type === 'visit') { const g = await mustLocate('Guardar la visita'); await send('VSTOP', { stopId: s.id, result: document.getElementById('res').value, note, ...(g || {}) }, `${s.customer} · visita`); s.status = document.getElementById('res').value; }
      else {
        const g = await mustLocate(a === 'del' ? 'Registrar la entrega' : 'Registrar'); const amt = document.getElementById('amt').value.replace(',', '.'); const collect = Number(amt) > 0 ? amt : undefined;
        const st = a === 'del' ? 'ENTREGADA' : 'NO_ENTREGADA';
        await send('STOP', { stopId: s.id, status: st, note, collect, collectMethod: collect ? document.getElementById('mth').value : undefined, ...(g || {}) }, `${s.customer} · ${st}`); s.status = st;
      }
      const run = S.runs[S.tab]; ls.set('m.run.' + S.tab, run); S.sheet = null; toast('Registrado ✔'); await loadRun(S.tab); render();
    } catch (e) { toast(e.message || 'Error', true); el.disabled = false; }
  }; });
}

// ---------- mapa: se carga recién al abrirlo (Leaflet desde internet), así la pantalla normal no gasta ----------
let leafletP;
function loadLeaflet() {
  if (window.L) return Promise.resolve();
  return leafletP || (leafletP = new Promise((res, rej) => {
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'; document.head.appendChild(l);
    const s = document.createElement('script'); s.src = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'; s.onload = res; s.onerror = () => { leafletP = null; rej({ message: 'El mapa necesita conexión a internet' }); }; document.head.appendChild(s);
  }));
}
async function showMap(run) {
  await loadLeaflet(); const pts = run.stops.filter((s) => s.lat && s.lng);
  app.innerHTML = head('Mapa · ' + esc(run.route), '<button class="s z" data-m="x">Volver</button>') + '<div id="map" style="height:70vh;border-radius:12px;border:1px solid var(--line)"></div><p class="m">Tocá un punto para ver el cliente y "Cómo llegar".</p>';
  document.querySelector('[data-m=x]').onclick = () => { mapObj && mapObj.remove(); mapObj = null; render(); };
  const L = window.L, m = (mapObj = L.map('map', { zoomControl: true, attributionControl: true })); L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }).addTo(m);
  const col = (s) => (s.status === 'ENTREGADA' || s.status === 'PEDIDO' ? '#34d399' : s.status === 'NO_ENTREGADA' || s.status === 'CERRADO' ? '#f87171' : s.hasOrder ? '#34d399' : '#fbbf24');
  const b = []; pts.forEach((s, i) => { const ll = [Number(s.lat), Number(s.lng)]; b.push(ll); L.circleMarker(ll, { radius: 11, color: '#000', weight: 2, fillColor: col(s), fillOpacity: 0.95 }).addTo(m).bindPopup(`<b>${i + 1}. ${esc(s.customer)}</b><br>${esc(s.address || '')}<br><a href="https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}" target="_blank" rel="noreferrer">Cómo llegar</a>`); });
  const me = await locate(false, 6000); if (me) { const ll = [Number(me.lat), Number(me.lng)]; b.push(ll); L.circleMarker(ll, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 }).addTo(m).bindPopup('Estoy acá'); }
  if (b.length) m.fitBounds(b, { padding: [30, 30], maxZoom: 16 }); else m.setView([-34.6, -58.4], 11);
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
  try { const r = await api('GET', '/sync/rev'); const changed = lastRev !== null && r.rev !== lastRev; lastRev = r.rev; if (changed) { await flush(); await Promise.all(roles().map(loadRun)); if (!S.order && !S.sheet && !mapObj) render(); } } catch { /* sin señal */ }
}
setInterval(pollRev, 60000);
window.addEventListener('online', () => { flush().then(() => { render(); pollRev(); }); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.me && !S.order && !S.sheet && !mapObj) { flush().then(() => { render(); pollRev(); }); } });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/m/sw.js', { scope: '/m/' }).catch(() => {});
boot().then(schedulePing);
})();
