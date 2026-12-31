// Padre Rico v2 — núcleo contable.
// Reglas de diseño (ver docs/v2-auditoria.md):
//  1. Una sola lista de movimientos (S.txs). Es la única fuente de verdad.
//  2. Los saldos NUNCA se guardan: se calculan sumando movimientos.
//  3. Todo monto es un entero en centavos. Nada de flotantes.
//  4. La quincena es solo un rango de fechas; su saldo inicial es el saldo del día anterior.
//  5. Conciliar fija un punto de control: no se puede editar lo anterior; se corrige con un ajuste de hoy.
//  6. Lo programado (fijos, cuotas, ingresos esperados) no toca saldos hasta que se registra el pago.

export const ACC_TYPES = {
  debito: 'Débito', efectivo: 'Efectivo', ahorro: 'Ahorro', inversion: 'Inversión',
  tdc: 'Tarjeta de crédito', deuda: 'Deuda / MSI', porCobrar: 'Me deben',
};
export const LIQUIDAS = ['debito', 'efectivo'];
export const PASIVOS = ['tdc', 'deuda'];
export const INCOME_TYPES = {
  salario: 'Salario', bono: 'Bono fijo', horasExtra: 'Horas extra',
  bonoVariable: 'Bono variable', aguinaldo: 'Aguinaldo', proyecto: 'Proyecto / venta', pasivo: 'Rendimientos, intereses o rentas', otro: 'Otro ingreso',
};
// Solo estos cuentan como ingreso que se repite (promedios y proyecciones).
export const INCOME_RECURRENTE = ['salario', 'bono', 'horasExtra'];
// Ingresos sobre los que aplica el % de Págate primero.
export const INCOME_AHORRO = ['salario', 'bono', 'aguinaldo'];
export const GRUPOS = { esencial: 'Esencial', hormiga: 'Hormiga', salida: 'Salida' };

// ---------- montos y fechas ----------
export function toCents(v) {
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}
export function fmt(c, { signo = false } = {}) {
  const abs = Math.abs(c) / 100;
  const txt = abs.toLocaleString('es-MX', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
  return (c < 0 ? '−' : signo && c > 0 ? '+' : '') + '$' + txt;
}
// Monto en la moneda de una cuenta: pesos como siempre ($1,234.50); otra moneda con su código (18.84 USD).
export function fmtMon(c, mon = 'MXN', { signo = false } = {}) {
  if (!mon || mon === 'MXN') return fmt(c, { signo });
  const abs = (Math.abs(c) / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (c < 0 ? '−' : signo && c > 0 ? '+' : '') + abs + ' ' + mon;
}
const pad = n => String(n).padStart(2, '0');
export const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function addDays(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function hoy(now = new Date()) {
  return ymd(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
const parts = s => s.split('-').map(Number);
const isDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s;

// ---------- periodos de pago ----------
// cfg.dias: días del mes en que arranca cada periodo. [15,30] quincenal clásico, [1,16] quincenal 1 y 16, [1] mensual.
//   Un día mayor al último del mes se recorta (30 → 28 en febrero).
// cfg.semana: 0-6 (domingo-sábado) para pago semanal; cada periodo arranca ese día.
export const PERIODO_DEF = { dias: [15, 30] };
const iniciosMes = (y, m, dias) => [...new Set(dias.map(d => Math.min(d, lastDay(y, m))))].sort((x, z) => x - z).map(d => ymd(y, m, d));
export function periodo(fecha, cfg = PERIODO_DEF) {
  if (Number.isInteger(cfg.semana)) {
    const dow = new Date(fecha + 'T00:00:00Z').getUTCDay();
    const start = addDays(fecha, -((dow - cfg.semana + 7) % 7));
    return { key: start, start, end: addDays(start, 6) };
  }
  const [y, m] = parts(fecha);
  const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
  const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
  const inicios = [...iniciosMes(py, pm, cfg.dias), ...iniciosMes(y, m, cfg.dias), ...iniciosMes(ny, nm, cfg.dias)];
  const i = inicios.findLastIndex(f => f <= fecha);
  return { key: inicios[i], start: inicios[i], end: addDays(inicios[i + 1], -1) };
}
export const quincena = periodo; // nombre histórico
export const periodoSig = (q, cfg) => periodo(addDays(q.end, 1), cfg);
export const periodoAnt = (q, cfg) => periodo(addDays(q.start, -1), cfg);
export const quincenaSig = periodoSig, quincenaAnt = periodoAnt;
export const dias = q => Math.round((Date.parse(q.end) - Date.parse(q.start)) / 864e5) + 1;
// Periodo largo: trae 3 (o más) sábados o domingos, o sea 3 fines de semana que cubrir con el mismo dinero.
export function finesDeSemana(q) {
  let sab = 0, dom = 0;
  for (let f = q.start; f <= q.end; f = addDays(f, 1)) {
    const d = new Date(f + 'T00:00:00Z').getUTCDay();
    if (d === 6) sab++; else if (d === 0) dom++;
  }
  return { sab, dom, larga: sab >= 3 || dom >= 3 };
}
// Gastos programados semanales (súper, gasolina…) que caen en el periodo: en uno largo caen más veces.
export function gastoSemanal(S, q) {
  const l = S.schedules.filter(s => !s.pausado && s.freq === 'semanal' && s.kind === 'gasto')
    .map(s => ({ prog: s, veces: ocurrencias(s, q.start, q.end).length })).filter(x => x.veces);
  return { lista: l, total: l.reduce((t, x) => t + x.veces * x.prog.amount, 0) };
}
export function validarPeriodo(cfg) {
  if (Number.isInteger(cfg?.semana) && cfg.semana >= 0 && cfg.semana <= 6) return { semana: cfg.semana };
  const d = [...new Set(cfg?.dias ?? [])].filter(x => Number.isInteger(x) && x >= 1 && x <= 31).sort((x, z) => x - z);
  if (!d.length || d.length > 4) throw new Error('Elige de 1 a 4 días de pago al mes.');
  return { dias: d };
}

// ---------- estado ----------
export function nuevoEstado() {
  return {
    v: 1, accounts: [], envelopes: [], txs: [], schedules: [], recons: [], tc: [],
    cats: CATS_BASE.map(c => ({ ...c })),
    settings: { savPct: 10, periodo: { ...PERIODO_DEF }, topes: { hormiga: 70000, salida: 100000 }, topesPorQna: {}, ahorroCuenta: null, inicio: null },
    plan: null,
  };
}
export const CATS_BASE = [
  ['renta', '🏠', 'Renta / Hogar', 'esencial'], ['escuela', '🎒', 'Escuela', 'esencial'],
  ['salud', '🩺', 'Salud', 'esencial'], ['gasolina', '⛽', 'Gasolina', 'esencial'],
  ['super', '🛒', 'Súper', 'esencial'], ['servicios', '💡', 'Servicios', 'esencial'],
  ['internet', '📶', 'Internet / Teléfono', 'esencial'], ['seguro', '🛡️', 'Seguro auto', 'esencial'],
  ['carro', '🔧', 'Carro / Mecánico', 'esencial'], ['emergencia', '🚨', 'Emergencia', 'esencial'],
  ['casa', '🏠', 'Cosas para casa', 'esencial'], ['ropa', '👕', 'Ropa', 'esencial'],
  ['viaticos', '💱', 'Viáticos', 'esencial'], ['fiesta', '🥳', 'Fiestas / Regalos', 'esencial'],
  ['suscripciones', '📺', 'Suscripciones', 'esencial'], ['comisiones', '🏦', 'Comisiones e intereses', 'esencial'],
  ['oxxo', '🏪', 'Tienda de conveniencia', 'hormiga'], ['cafe', '☕', 'Café', 'hormiga'],
  ['bebidas', '🥤', 'Bebidas', 'hormiga'], ['antojo', '🍭', 'Antojo', 'hormiga'],
  ['comidaFuera', '🍕', 'Comida fuera', 'hormiga'], ['minisuper', '🛒', 'Minisuper', 'hormiga'],
  ['impulso', '⚡', 'Impulso', 'salida'], ['salida', '🎡', 'Salida / Paseo', 'salida'],
  ['juegos', '🎮', 'Juegos y videojuegos', 'salida'], ['otro', '📦', 'Otro', 'esencial'],
].map(([id, emoji, name, grupo]) => ({ id, emoji, name, grupo }));

const uid = () => (globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2));
const byId = (list, id) => list.find(x => x.id === id);
export const cuenta = (S, id) => byId(S.accounts, id);
export const esPasivo = a => PASIVOS.includes(a?.type);

// ---------- saldos (siempre derivados) ----------
// Un movimiento mueve `amount` de `from` a `to`. null = fuera de tus cuentas (el mundo).
// Los movimientos de historial (hist) solo sirven para análisis: no tocan saldos.
export function saldo(S, accId, hasta = '9999-12-31') {
  let s = 0;
  for (const t of S.txs) {
    if (t.hist || t.date > hasta) continue;
    if (t.to === accId) s += t.amount;
    if (t.from === accId) s -= t.amount;
  }
  return s;
}
export function saldoCajita(S, envId, hasta = '9999-12-31') {
  let s = 0;
  for (const t of S.txs) {
    if (t.hist || t.date > hasta) continue;
    if (t.envTo === envId) s += t.amount;
    if (t.envFrom === envId) s -= t.amount;
  }
  return s;
}
export function saldoLibre(S, accId, hasta) {
  return saldo(S, accId, hasta) - S.envelopes.filter(e => e.accountId === accId)
    .reduce((s, e) => s + saldoCajita(S, e.id, hasta), 0);
}

// ---------- cuentas en otra moneda ----------
// Una cuenta puede llevar `moneda` (USD); sin moneda es MXN. Cada movimiento sigue guardando `amount` en PESOS
// (así periodos, ahorro y reportes no cambian) y, si toca una cuenta en otra moneda, además `montoMon` en esa
// moneda (centavos). El saldo de esa cuenta se cuenta con `montoMon`; en patrimonio vale saldo × tipo de cambio.
export const MONEDAS = { MXN: 'Pesos (MXN)', USD: 'Dólares (USD)' };
export const monedaDe = a => (a?.moneda && a.moneda !== 'MXN' ? a.moneda : 'MXN');
export const esExtranjera = a => monedaDe(a) !== 'MXN';
// Moneda extranjera de un movimiento (la de su cuenta que no es en pesos), o null si es todo en pesos.
export function monedaTx(S, t) {
  for (const id of [t.from, t.to]) { const a = id && cuenta(S, id); if (a && esExtranjera(a)) return monedaDe(a); }
  return null;
}
// Tipos de cambio: S.tc = [{ id, mon, fecha, tc, fuente }] (tc = pesos por 1 unidad; fuente manual | bce) y,
// además, el implícito de cada traspaso entre una cuenta en pesos y una en otra moneda (amount ÷ montoMon).
// El mismo día gana: manual > bce > movimiento.
const PRIO_TC = { movimiento: 0, bce: 1, manual: 2 };
export function tiposDeCambio(S, mon) {
  const guardados = (S.tc ?? []).filter(x => x.mon === mon && x.tc > 0 && isDate(x.fecha));
  const implicitos = S.txs.filter(t => !t.hist && t.kind === 'transfer' && t.montoMon > 0 && t.from && t.to
      && [cuenta(S, t.from), cuenta(S, t.to)].filter(esExtranjera).length === 1 && monedaTx(S, t) === mon)
    .map(t => ({ fecha: t.date, tc: t.amount / t.montoMon, fuente: 'movimiento', txId: t.id }));
  return [...guardados, ...implicitos].sort((a, b) => a.fecha.localeCompare(b.fecha) || PRIO_TC[a.fuente] - PRIO_TC[b.fuente]);
}
// El tipo de cambio vigente a una fecha: el último registrado hasta ese día (o el primero que haya).
export function tcEn(S, mon, fecha = '9999-12-31') {
  const l = tiposDeCambio(S, mon);
  return l.filter(x => x.fecha <= fecha).at(-1) ?? l[0] ?? null;
}
export function fijarTipoCambio(S, mon, fecha, tc, fuente = 'manual') {
  if (!MONEDAS[mon] || mon === 'MXN') throw new Error('Moneda inválida.');
  if (!isDate(fecha)) throw new Error('Fecha inválida.');
  if (!(Number.isFinite(tc) && tc > 0)) throw new Error('Tipo de cambio inválido.');
  if (!['manual', 'bce'].includes(fuente)) throw new Error('Fuente inválida.');
  const id = `${mon}@${fecha}@${fuente}`;
  return { ...S, tc: [...(S.tc ?? []).filter(x => x.id !== id), { id, mon, fecha, tc, fuente }] };
}
// Saldo en la moneda de la cuenta (centavos de esa moneda). En pesos es el saldo de siempre.
export function saldoMon(S, accId, hasta = '9999-12-31') {
  if (!esExtranjera(cuenta(S, accId))) return saldo(S, accId, hasta);
  let s = 0;
  for (const t of S.txs) {
    if (t.hist || t.date > hasta) continue;
    if (t.to === accId) s += t.montoMon ?? 0;
    if (t.from === accId) s -= t.montoMon ?? 0;
  }
  return s;
}
// Lo que vale una cuenta en pesos a una fecha: en otra moneda, su saldo × el tipo de cambio vigente.
export function valorMXN(S, accId, hasta = '9999-12-31') {
  const a = cuenta(S, accId);
  if (!esExtranjera(a)) return saldo(S, accId, hasta);
  const tc = tcEn(S, monedaDe(a), hasta);
  return tc ? Math.round(saldoMon(S, accId, hasta) * tc.tc) : saldo(S, accId, hasta);
}
// Diferencia cambiaria: lo que vale hoy en pesos − lo que costó en pesos (solo cuentas en otra moneda).
// Como la valuación de acciones (mv): mueve patrimonio, no el periodo.
export function difCambiaria(S, hasta = '9999-12-31') {
  return S.accounts.filter(esExtranjera).reduce((s, a) => s + valorMXN(S, a.id, hasta) - saldo(S, a.id, hasta), 0);
}
// Completa el monto que falte con el tipo de cambio de su fecha (programados y atajos que solo traen pesos).
function completarMon(S, t) {
  const mon = t.hist ? null : monedaTx(S, t);
  if (!mon) return t;
  const tc = tcEn(S, mon, t.date)?.tc;
  if (!tc) return t;
  if (!(t.montoMon > 0) && t.amount > 0) return { ...t, montoMon: Math.max(1, Math.round(t.amount / tc)) };
  if (!(t.amount > 0) && t.montoMon > 0) return { ...t, amount: Math.max(1, Math.round(t.montoMon * tc)) };
  return t;
}

export function patrimonio(S, hasta) {
  return S.accounts.reduce((s, a) => s + valorMXN(S, a.id, hasta), 0);
}

// Meta de patrimonio: `settings.metaPatrimonio = { monto, fecha?, desde, nombre? }`. Solo se guarda la meta;
// el punto de partida es el patrimonio al día `desde` (calculado) y el avance sale de los saldos de hoy.
export function avancePatrimonio(S, hoyF = hoy()) {
  const m = S.settings?.metaPatrimonio;
  if (!m || !(m.monto > 0)) return null;
  const cfg = S.settings.periodo ?? PERIODO_DEF, ini = S.settings.inicio;
  const desde = ini && (!m.desde || m.desde < ini) ? ini : (m.desde ?? hoyF);
  const base = patrimonio(S, desde), actual = patrimonio(S, hoyF);
  const tramo = m.monto - base, falta = Math.max(0, m.monto - actual);
  const avance = falta === 0 ? 1 : tramo > 0 ? Math.min(1, Math.max(0, (actual - base) / tramo)) : 0;
  const out = { nombre: m.nombre ?? '', monto: m.monto, fecha: m.fecha ?? null, desde, base, actual, falta, avance, lograda: falta === 0 };
  if (m.fecha) {
    // Periodos de pago que quedan (contando el actual) y cuánto debe subir el patrimonio en cada uno.
    let n = 0;
    for (let q = periodo(hoyF, cfg); q.start <= m.fecha && n < 2000; q = periodoSig(q, cfg)) n++;
    out.vencida = m.fecha < hoyF && falta > 0;
    out.periodos = n;
    out.porPeriodo = n ? Math.ceil(falta / n) : falta;
    // Ritmo: dónde deberías ir hoy si subieras parejo de `desde` a la fecha.
    // Se mide al inicio del periodo actual: tu dinero entra por periodo, así que no vas "atrás" a media quincena.
    const total = Date.parse(m.fecha) - Date.parse(desde), paso = Date.parse(periodo(hoyF, cfg).start) - Date.parse(desde);
    out.esperado = total > 0 ? Math.round(base + tramo * Math.min(1, Math.max(0, paso / total))) : m.monto;
    out.alDia = actual >= out.esperado;
    // Escalones a 3, 5 y 10 años (los que caben antes de la fecha) y la meta final: cuánto deberías llevar en cada uno.
    const masAnios = (f, n) => { const x = `${+f.slice(0, 4) + n}${f.slice(4)}`; return x.endsWith('-02-29') ? x.slice(0, 8) + '28' : x; };
    out.hitos = [3, 5, 10].map(n => ({ anios: n, fecha: masAnios(desde, n) })).filter(h => h.fecha < m.fecha && total > 0)
      .map(h => ({ ...h, monto: Math.round(base + tramo * (Date.parse(h.fecha) - Date.parse(desde)) / total) }))
      .concat({ anios: null, fecha: m.fecha, monto: m.monto }).map(h => ({ ...h, logrado: actual >= h.monto }));
  }
  return out;
}

// ---------- validación ----------
const REGLAS = {
  apertura: { from: 'opt', to: 'opt', uno: true },
  ajuste: { from: 'opt', to: 'opt', uno: true },
  ingreso: { from: 'no', to: 'si' },
  gasto: { from: 'si', to: 'no' },
  reembolso: { from: 'no', to: 'si' },
  transfer: { from: 'si', to: 'si' },
};
export const KINDS = Object.keys(REGLAS);

function erroresForma(S, t) {
  const e = [];
  const r = REGLAS[t.kind];
  if (!r) return [`Tipo de movimiento inválido: ${t.kind}`];
  if (!Number.isInteger(t.amount) || t.amount <= 0) e.push('El monto debe ser mayor a 0.');
  if (!isDate(t.date)) e.push('Fecha inválida.');
  if (t.hist) return e; // historial: solo monto, fecha y categoría
  for (const k of ['from', 'to']) {
    if (r[k] === 'si' && !t[k]) e.push(k === 'from' ? 'Falta la cuenta de origen.' : 'Falta la cuenta destino.');
    if (r[k] === 'no' && t[k]) e.push(`Un movimiento "${t.kind}" no lleva cuenta ${k === 'from' ? 'de origen' : 'destino'}.`);
    if (t[k] && !cuenta(S, t[k])) e.push('Cuenta inexistente.');
  }
  if (r.uno && !!t.from === !!t.to) e.push('Un ajuste o apertura lleva exactamente una cuenta.');
  if (t.kind === 'transfer' && t.from === t.to && (t.envFrom ?? null) === (t.envTo ?? null)) e.push('Origen y destino son iguales.');
  if (t.kind === 'gasto' && !byId(S.cats, t.cat)) e.push('Elige una categoría.');
  if (t.kind === 'ingreso' && !INCOME_TYPES[t.incomeType]) e.push('Elige el tipo de ingreso.');
  if (t.parcial && !(t.kind === 'ingreso' && t.schedRef)) e.push('Solo un ingreso programado puede registrarse por partes.');
  if (t.acciones != null) {
    if (!(Number.isFinite(t.acciones) && t.acciones > 0)) e.push('Número de acciones inválido.');
    if (t.kind !== 'transfer' || !(t.envTo || t.envFrom)) e.push('Las acciones van en una compra o venta de una posición (cajita de inversión).');
  }
  if (t.mv && t.kind !== 'ajuste') e.push('Solo un ajuste puede ser valuación de mercado.');
  if (t.envFrom && byId(S.envelopes, t.envFrom)?.accountId !== t.from) e.push('La cajita de origen no pertenece a esa cuenta.');
  if (t.envTo && byId(S.envelopes, t.envTo)?.accountId !== t.to) e.push('La cajita destino no pertenece a esa cuenta.');
  const ext = [t.from, t.to].map(id => id && cuenta(S, id)).filter(a => a && esExtranjera(a));
  if (ext.length) {
    if (new Set(ext.map(monedaDe)).size > 1) e.push('No se puede mover entre dos monedas extranjeras distintas.');
    if (!Number.isInteger(t.montoMon) || t.montoMon <= 0) e.push(`Falta el monto en ${monedaDe(ext[0])}.`);
  } else if (t.montoMon != null) e.push('Solo un movimiento con una cuenta en otra moneda lleva monto en esa moneda.');
  return e;
}

// Fecha hasta la que una cuenta está cerrada por conciliación.
export function cerradoHasta(S, accId) {
  return S.recons.filter(r => r.accountId === accId).reduce((m, r) => (r.date > m ? r.date : m), '');
}
// Conciliación semanal: cuentas de banco (débito, ahorro, tarjeta) activas cuya última conciliación tiene 7 días o más
// (o que nunca se han conciliado). Solo recordatorio; no toca saldos.
export const DIAS_CONCILIAR = 7, TIPOS_CONCILIAR = ['debito', 'ahorro', 'tdc'];
export function porConciliar(S, hoyF = hoy()) {
  const limite = addDays(hoyF, -DIAS_CONCILIAR);
  return S.accounts.filter(a => !a.archivada && TIPOS_CONCILIAR.includes(a.type))
    .map(a => ({ cuenta: a, ultima: cerradoHasta(S, a.id) || null }))
    .filter(x => !x.ultima || x.ultima <= limite);
}
// El cierre cubre todo lo anterior al día conciliado, y de ese mismo día solo lo que ya estaba registrado al conciliar.
// Lo que registras DESPUÉS de conciliar con fecha de ese mismo día (concilias en la mañana, gastas en la tarde)
// sí se permite: se marca `trasCierre` y sigue siendo editable hasta la siguiente conciliación.
function erroresCierre(S, t) {
  if (t.hist) return [];
  return [t.from, t.to].filter(Boolean).filter(id => { const c = cerradoHasta(S, id); return t.date < c || (t.date === c && !t.trasCierre); })
    .map(id => `${cuenta(S, id)?.name} está conciliada hasta ${cerradoHasta(S, id)}. Usa una fecha posterior, o deshaz la conciliación en Cuentas → ${cuenta(S, id)?.name} → Conciliar.`);
}
function marcarCierre(S, t) {
  const { trasCierre, ...tx } = t;
  return !tx.hist && [tx.from, tx.to].filter(Boolean).some(id => tx.date === cerradoHasta(S, id)) ? { ...tx, trasCierre: true } : tx;
}

// Recorre el historial completo y revisa que nada quede en negativo donde no puede.
export function erroresSaldos(S) {
  const e = [];
  const txs = S.txs.filter(t => !t.hist).sort((a, b) => a.date.localeCompare(b.date));
  const acc = new Map(), env = new Map();
  // Cuentas en otra moneda: se revisan en su moneda (en pesos puede quedar "negativo" por el tipo de cambio).
  const monto = (t, id) => (esExtranjera(cuenta(S, id)) ? t.montoMon ?? 0 : t.amount);
  const fechas = [...new Set(txs.map(t => t.date))];
  let i = 0;
  for (const f of fechas) {
    for (; i < txs.length && txs[i].date === f; i++) {
      const t = txs[i];
      if (t.to) acc.set(t.to, (acc.get(t.to) ?? 0) + monto(t, t.to));
      if (t.from) acc.set(t.from, (acc.get(t.from) ?? 0) - monto(t, t.from));
      if (t.envTo) env.set(t.envTo, (env.get(t.envTo) ?? 0) + t.amount);
      if (t.envFrom) env.set(t.envFrom, (env.get(t.envFrom) ?? 0) - t.amount);
    }
    // Se revisa al cierre del día: dentro del mismo día el orden de captura no importa.
    for (const [id, s] of acc) {
      const a = cuenta(S, id);
      if (s < 0 && a && !esPasivo(a)) e.push(`${a.name} quedaría en ${fmtMon(s, monedaDe(a))} el ${f}.`);
    }
    for (const [id, s] of env) if (s < 0) e.push(`La cajita ${byId(S.envelopes, id)?.name} quedaría en ${fmt(s)} el ${f}.`);
    // Lo apartado en cajitas no puede ser más que el dinero que de verdad hay en la cuenta.
    const apartado = new Map();
    for (const [id, s] of env) { const c = byId(S.envelopes, id)?.accountId; apartado.set(c, (apartado.get(c) ?? 0) + s); }
    for (const [c, s] of apartado) {
      if (s > (acc.get(c) ?? 0)) e.push(`${cuenta(S, c)?.name} tiene ${fmt(acc.get(c) ?? 0)} y sus cajitas sumarían ${fmt(s)} el ${f}. Usa dinero de una cajita o regresa parte al saldo libre.`);
    }
    if (e.length) break;
  }
  return e;
}

// Aplica un cambio solo si el estado resultante es válido. Nunca deja el estado a medias.
function commit(S, nuevo, tocados) {
  const e = [...tocados.flatMap(t => [...erroresForma(nuevo, t), ...erroresCierre(S, t)])];
  if (!e.length) e.push(...erroresSaldos(nuevo));
  if (e.length) { const err = new Error(e[0]); err.errores = e; throw err; }
  return nuevo;
}
export function agregar(S, t) {
  const tx = marcarCierre(S, completarMon(S, { id: uid(), creado: Date.now(), ...t }));
  return commit(S, { ...S, txs: [...S.txs, tx] }, [tx]);
}
export function agregarVarios(S, lista) {
  const creado = Date.now(), txs = lista.map(t => marcarCierre(S, completarMon(S, { id: uid(), creado, ...t })));
  return commit(S, { ...S, txs: [...S.txs, ...txs] }, txs);
}
// Campos que mueven dinero. Si una edición no toca ninguno (solo categoría, concepto, etc.), se permite aunque la cuenta esté conciliada.
const CAMPOS_DINERO = ['kind', 'amount', 'montoMon', 'date', 'from', 'to', 'envFrom', 'envTo', 'acciones', 'schedRef', 'parcial', 'mv', 'liquida', 'hist'];
const nulo = v => (v === undefined || v === '' ? null : v);
export const soloDescripcion = (viejo, nuevo) => CAMPOS_DINERO.every(k => nulo(viejo[k]) === nulo(nuevo[k]));
export function editar(S, id, cambios) {
  const viejo = byId(S.txs, id);
  if (!viejo) throw new Error('Movimiento no encontrado.');
  const junto = { ...viejo, ...cambios, id };
  if (soloDescripcion(viejo, junto)) {
    const t = Object.fromEntries(Object.entries(junto).filter(([, v]) => v !== undefined));
    return { ...S, txs: S.txs.map(x => (x.id === id ? t : x)) };
  }
  // El original también debe estar fuera del periodo cerrado.
  const e = erroresCierre(S, viejo);
  if (e.length) { const err = new Error(e[0]); err.errores = e; throw err; }
  const nuevoTx = marcarCierre(S, { ...viejo, ...cambios, id });
  return commit(S, { ...S, txs: S.txs.map(t => (t.id === id ? nuevoTx : t)) }, [nuevoTx]);
}
export function borrar(S, id) {
  const viejo = byId(S.txs, id);
  if (!viejo) return S;
  const e = erroresCierre(S, viejo);
  if (e.length) { const err = new Error(e[0]); err.errores = e; throw err; }
  const nuevo = { ...S, txs: S.txs.filter(t => t.id !== id) };
  const e2 = erroresSaldos(nuevo);
  if (e2.length) { const err = new Error('No se puede borrar: ' + e2[0]); err.errores = e2; throw err; }
  return nuevo;
}

// ---------- cuentas y cajitas ----------
// moneda (opcional, p. ej. 'USD'): el saldo inicial va en esa moneda y se pasa a pesos con `tc` (o el vigente).
export function agregarCuenta(S, { name, type, saldoInicial = 0, fecha, moneda, tc, ...extra }) {
  if (!name?.trim()) throw new Error('Ponle nombre a la cuenta.');
  if (!ACC_TYPES[type]) throw new Error('Tipo de cuenta inválido.');
  const ext = moneda && moneda !== 'MXN';
  if (ext && !MONEDAS[moneda]) throw new Error('Moneda inválida.');
  if (ext && !['debito', 'efectivo', 'ahorro', 'inversion'].includes(type)) throw new Error('Por ahora solo cuentas de débito, efectivo, ahorro o inversión pueden ir en otra moneda.');
  const a = { id: uid(), name: name.trim(), type, ...extra, ...(ext ? { moneda } : {}) };
  let N = { ...S, accounts: [...S.accounts, a] };
  if (ext && tc != null) N = fijarTipoCambio(N, moneda, fecha, tc);
  if (saldoInicial) {
    // En pasivos el saldo inicial es lo que debes: entra como negativo.
    const deuda = esPasivo(a) ? saldoInicial > 0 : saldoInicial < 0;
    const t = { kind: 'apertura', date: fecha, amount: Math.abs(saldoInicial), [deuda ? 'from' : 'to']: a.id, note: 'Saldo inicial' };
    if (ext) {
      const r = tcEn(N, moneda, fecha)?.tc;
      if (!r) throw new Error(`Pon el tipo de cambio de ${moneda} para calcular cuánto vale en pesos.`);
      Object.assign(t, { montoMon: Math.abs(saldoInicial), amount: Math.max(1, Math.round(Math.abs(saldoInicial) * r)) });
    }
    N = agregar(N, t);
  }
  return N;
}
// Pasa una cuenta existente a otra moneda: `montos` = { idMovimiento: centavos en esa moneda } para CADA movimiento
// de la cuenta. Sus montos en pesos no cambian (así nada más se descuadra); solo se agrega cuánto fue en esa moneda.
export function pasarAMoneda(S, accId, moneda, montos) {
  const a = cuenta(S, accId);
  if (!a) throw new Error('Cuenta no encontrada.');
  if (!MONEDAS[moneda] || moneda === 'MXN') throw new Error('Moneda inválida.');
  if (esExtranjera(a)) throw new Error('Esta cuenta ya está en otra moneda.');
  if (!['debito', 'efectivo', 'ahorro', 'inversion'].includes(a.type)) throw new Error('Por ahora solo cuentas de débito, efectivo, ahorro o inversión pueden ir en otra moneda.');
  if (S.envelopes.some(e => e.accountId === accId && !e.archivada)) throw new Error('Las cuentas en otra moneda todavía no llevan cajitas.');
  const tocados = [];
  const txs = S.txs.map(t => {
    if (t.hist || (t.from !== accId && t.to !== accId)) return t;
    if (!(Number.isInteger(montos?.[t.id]) && montos[t.id] > 0)) throw new Error(`Falta cuánto fue en ${moneda} el movimiento del ${t.date}.`);
    const x = { ...t, montoMon: montos[t.id] }; tocados.push(x); return x;
  });
  const N = { ...S, accounts: S.accounts.map(x => (x.id === accId ? { ...x, moneda } : x)), txs };
  const e = [...tocados.flatMap(t => erroresForma(N, t)), ...erroresSaldos(N)];
  if (e.length) { const err = new Error(e[0]); err.errores = e; throw err; }
  return N;
}
export function agregarCajita(S, { name, accountId, meta = null }) {
  if (!name?.trim()) throw new Error('Ponle nombre a la cajita.');
  const a = cuenta(S, accountId);
  if (!a || esPasivo(a)) throw new Error('Una cajita vive dentro de una cuenta de débito, efectivo o ahorro.');
  if (esExtranjera(a)) throw new Error('Las cuentas en otra moneda todavía no llevan cajitas.');
  return { ...S, envelopes: [...S.envelopes, { id: uid(), name: name.trim(), accountId, meta: validarMeta(meta) }] };
}
// meta de una cajita: { monto (centavos), fecha } — ambos opcionales.
function validarMeta(m) {
  if (!m || !m.monto) return null;
  if (!Number.isInteger(m.monto) || m.monto <= 0) throw new Error('La meta debe ser un monto mayor a 0.');
  if (m.fecha && !isDate(m.fecha)) throw new Error('Fecha de la meta inválida.');
  return { monto: m.monto, fecha: m.fecha || null };
}
export function editarCajita(S, id, { name, meta }) {
  if (!name?.trim()) throw new Error('Ponle nombre a la cajita.');
  return { ...S, envelopes: S.envelopes.map(e => (e.id === id ? { ...e, name: name.trim(), meta: validarMeta(meta) } : e)) };
}
// Cuánto apartar por periodo para llegar a la meta en su fecha (cuenta el periodo actual).
export function aporteSugerido(S, env, hoyF) {
  if (!env.meta) return 0;
  const falta = Math.max(0, env.meta.monto - saldoCajita(S, env.id));
  if (!env.meta.fecha || env.meta.fecha <= hoyF) return falta;
  const cfg = S.settings.periodo ?? PERIODO_DEF;
  let n = 0;
  for (let p = periodo(hoyF, cfg); p.start <= env.meta.fecha && n < 500; p = periodoSig(p, cfg)) n++;
  return Math.ceil(falta / Math.max(1, n));
}

export function borrarCajita(S, id) {
  if (saldoCajita(S, id)) throw new Error('Vacía la cajita antes de borrarla (regresa su dinero a la cuenta).');
  if (S.txs.some(t => t.envFrom === id || t.envTo === id)) return { ...S, envelopes: S.envelopes.map(e => (e.id === id ? { ...e, archivada: true } : e)) };
  return { ...S, envelopes: S.envelopes.filter(e => e.id !== id) };
}
const aperturaDe = (S, id) => S.txs.find(t => t.kind === 'apertura' && (t.to === id || t.from === id));
export function saldoInicial(S, id) {
  const t = aperturaDe(S, id);
  // En otra moneda, el saldo inicial se ve y se corrige en esa moneda.
  const v = t && (esExtranjera(cuenta(S, id)) ? t.montoMon : t.amount);
  return t ? { monto: t.to === id ? v : -v, fecha: t.date } : null;
}
// Corrige el saldo con el que arrancó una cuenta (mientras no esté conciliada).
export function editarSaldoInicial(S, id, monto, fecha) {
  const a = cuenta(S, id), vieja = aperturaDe(S, id);
  if (!a) throw new Error('Cuenta no encontrada.');
  if (!Number.isInteger(monto)) throw new Error('Saldo inválido.');
  const N = { ...S, txs: S.txs.filter(t => t !== vieja) };
  const nueva = monto ? [{ id: uid(), kind: 'apertura', date: fecha, amount: Math.abs(monto), [monto > 0 ? 'to' : 'from']: id, note: 'Saldo inicial' }] : [];
  if (nueva.length && esExtranjera(a)) {
    const r = tcEn(N, monedaDe(a), fecha)?.tc;
    if (!r) throw new Error(`Pon el tipo de cambio de ${monedaDe(a)} primero.`);
    Object.assign(nueva[0], { montoMon: Math.abs(monto), amount: Math.max(1, Math.round(Math.abs(monto) * r)) });
  }
  const e = vieja ? erroresCierre(S, vieja) : [];
  if (e.length) throw new Error(e[0]);
  return commit(S, { ...N, txs: [...N.txs, ...nueva] }, nueva);
}
// Solo se puede eliminar una cuenta que no tiene más que su saldo inicial.
export function borrarCuenta(S, id) {
  if (S.txs.some(t => (t.from === id || t.to === id) && t.kind !== 'apertura')) throw new Error('Esta cuenta ya tiene movimientos. Déjala en $0 y archívala.');
  if (S.envelopes.some(e => e.accountId === id) || S.schedules.some(s => s.from === id || s.to === id)) throw new Error('Primero borra sus cajitas y pagos programados.');
  if (cerradoHasta(S, id)) throw new Error('Esta cuenta ya está conciliada. Archívala.');
  const N = { ...S, accounts: S.accounts.filter(a => a.id !== id), txs: S.txs.filter(t => t.from !== id && t.to !== id) };
  const e = erroresSaldos(N);
  if (e.length) throw new Error(e[0]);
  return N;
}
// Busca la categoría del último gasto con el mismo concepto.
// Palabras comunes → categoría base, para conceptos que aún no tienen historial.
const PALABRAS = [
  ['oxxo', 'oxxo'], ['7 eleven', 'oxxo'], ['7-eleven', 'oxxo'], ['circle k', 'oxxo'],
  ['starbucks', 'cafe'], ['cafe', 'cafe'], ['café', 'cafe'],
  ['uber eats', 'comidaFuera'], ['rappi', 'comidaFuera'], ['didi food', 'comidaFuera'], ['restaurante', 'comidaFuera'], ['tacos', 'comidaFuera'], ['pizza', 'comidaFuera'], ['lunch', 'comidaFuera'], ['comida', 'comidaFuera'],
  ['uber', 'viaticos'], ['didi', 'viaticos'], ['taxi', 'viaticos'], ['caseta', 'viaticos'], ['estacionamiento', 'viaticos'],
  ['gasolina', 'gasolina'], ['pemex', 'gasolina'],
  ['farmacia', 'salud'], ['doctor', 'salud'], ['médico', 'salud'], ['medico', 'salud'], ['dentista', 'salud'],
  ['netflix', 'suscripciones'], ['spotify', 'suscripciones'], ['disney', 'suscripciones'], ['prime video', 'suscripciones'], ['youtube', 'suscripciones'],
  ['walmart', 'super'], ['soriana', 'super'], ['chedraui', 'super'], ['heb', 'super'], ['costco', 'super'], ['sams', 'super'], ['súper', 'super'], ['super', 'super'],
  ['cfe', 'servicios'], ['luz', 'servicios'], ['agua', 'servicios'], ['gas', 'servicios'],
  ['telcel', 'internet'], ['izzi', 'internet'], ['totalplay', 'internet'], ['telmex', 'internet'],
  ['cine', 'salida'], ['antojo', 'antojo'], ['refresco', 'bebidas'], ['cerveza', 'bebidas'],
];
const norm = t => (t ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Categoría sugerida: la del último gasto con ese mismo concepto; si no hay, por palabras comunes.
export function categoriaPorConcepto(S, concepto) {
  const k = (concepto ?? '').trim().toLowerCase();
  if (k.length < 3) return null;
  let mejor = null;
  for (const t of S.txs) if (t.kind === 'gasto' && t.note && t.note.trim().toLowerCase() === k && (!mejor || t.date >= mejor.date) && byId(S.cats, t.cat)) mejor = t;
  if (mejor) return mejor.cat;
  const palabras = ` ${norm(k).replace(/[^a-z0-9ñ ]+/g, ' ')} `;
  const hit = PALABRAS.find(([w]) => palabras.includes(` ${norm(w)} `));
  return hit && byId(S.cats, hit[1]) ? hit[1] : null;
}
// Categorías: agregar, renombrar y borrar (solo si ningún movimiento ni pago programado la usa).
export function agregarCategoria(S, { name, grupo = 'esencial' }) {
  const n = (name ?? '').trim();
  if (!n) throw new Error('Ponle nombre a la categoría.');
  if (!GRUPOS[grupo]) throw new Error('Grupo inválido.');
  if (S.cats.some(c => norm(c.name) === norm(n))) throw new Error(`Ya existe la categoría "${n}".`);
  return { ...S, cats: [...S.cats, { id: 'c_' + uid().replace(/-/g, '').slice(0, 10), emoji: '🏷️', name: n, grupo }] };
}
export function editarCategoria(S, id, { name, grupo }) {
  const c = byId(S.cats, id); if (!c) throw new Error('Categoría inexistente.');
  const n = name == null ? c.name : name.trim();
  if (!n) throw new Error('Ponle nombre a la categoría.');
  if (grupo != null && !GRUPOS[grupo]) throw new Error('Grupo inválido.');
  if (S.cats.some(x => x.id !== id && norm(x.name) === norm(n))) throw new Error(`Ya existe la categoría "${n}".`);
  return { ...S, cats: S.cats.map(x => (x.id === id ? { ...x, name: n, grupo: grupo ?? x.grupo } : x)) };
}
export const usosCategoria = (S, id) => S.txs.filter(t => t.cat === id).length + S.schedules.filter(x => x.cat === id).length;
export function borrarCategoria(S, id) {
  const n = usosCategoria(S, id);
  if (n) throw new Error(`No se puede borrar: ${n} movimiento${n > 1 ? 's' : ''} o pago${n > 1 ? 's' : ''} programado${n > 1 ? 's' : ''} la usa${n > 1 ? 'n' : ''}. Cámbiales la categoría primero o solo renómbrala.`);
  return { ...S, cats: S.cats.filter(c => c.id !== id) };
}
export function archivarCuenta(S, id) {
  if (saldo(S, id) && !esExtranjera(cuenta(S, id))) throw new Error('Solo puedes archivar una cuenta en $0.');
  if (esExtranjera(cuenta(S, id)) && saldoMon(S, id)) throw new Error(`Solo puedes archivar una cuenta en 0 ${monedaDe(cuenta(S, id))}.`);
  return { ...S, accounts: S.accounts.map(a => (a.id === id ? { ...a, archivada: true } : a)) };
}

// ---------- conciliación ----------
// Compara el saldo calculado con el real del banco. Si difieren, crea un ajuste visible y cierra la cuenta a esa fecha.
// rendimiento: si sobra dinero, se registra como ingreso pasivo (intereses) en vez de ajuste.
export function conciliar(S, accId, fecha, saldoReal, nota = '', { rendimiento = false } = {}) {
  if (!Number.isInteger(saldoReal)) throw new Error('Saldo real inválido.');
  if (fecha <= cerradoHasta(S, accId)) throw new Error('Esa fecha ya está conciliada.');
  // En otra moneda se concilia en esa moneda; el ajuste lleva su valor en pesos al tipo de cambio de ese día.
  const mon = monedaDe(cuenta(S, accId)), ext = mon !== 'MXN';
  const calc = saldoMon(S, accId, fecha);
  const dif = saldoReal - calc;
  const tc = ext && dif ? tcEn(S, mon, fecha)?.tc : null;
  if (ext && dif && !tc) throw new Error(`Pon el tipo de cambio de ${mon} para registrar la diferencia.`);
  const montos = ext ? { montoMon: Math.abs(dif), amount: Math.max(1, Math.round(Math.abs(dif) * tc)) } : { amount: Math.abs(dif) };
  let N = S;
  if (dif > 0 && rendimiento) N = agregar(N, { kind: 'ingreso', incomeType: 'pasivo', date: fecha, ...montos, to: accId, note: nota || 'Intereses' });
  else if (dif) N = agregar(N, { kind: 'ajuste', date: fecha, ...montos, [dif > 0 ? 'to' : 'from']: accId, note: nota || 'Ajuste de conciliación' });
  // Lo de ese día en esta cuenta ya quedó dentro de esta conciliación: deja de ser "posterior al cierre".
  const fijar = t => { if (!(t.trasCierre && t.date === fecha && (t.from === accId || t.to === accId))) return t; const { trasCierre, ...x } = t; return x; };
  N = { ...N, txs: N.txs.map(fijar), recons: [...N.recons, { id: uid(), accountId: accId, date: fecha, saldo: saldoReal, calculado: calc, ajusteId: dif ? N.txs.at(-1).id : null }] };
  return { S: N, diferencia: dif };
}
// Intereses ganados de una cuenta que rinde: ingresos pasivos que entraron a ella y, si se sabe cuánto
// habías puesto al registrarla (a.aportado), lo que el saldo inicial ya traía de intereses.
// aportado = lo que pusiste (saldo inicial o a.aportado) + lo que metiste − lo que sacaste a otras cuentas.
export function rendimientoCuenta(S, accId) {
  const a = byId(S.accounts, accId), txs = S.txs.filter(t => !t.hist && !t.mv);
  const ap = txs.filter(t => t.kind === 'apertura' && t.to === accId).reduce((x, t) => x + t.amount, 0)
    - txs.filter(t => t.kind === 'apertura' && t.from === accId).reduce((x, t) => x + t.amount, 0);
  // En orden de fecha (ingresos antes que traspasos el mismo día). Cada retiro sale primero de los intereses
  // y luego de lo que pusiste: si dejas el saldo en lo que pusiste o menos, "Ganado" vuelve a cero.
  let capital = a?.aportado != null ? a.aportado : ap, enCuenta = a?.aportado != null ? ap - a.aportado : 0, total = enCuenta;
  const evs = txs.filter(t => (t.kind === 'ingreso' && t.incomeType === 'pasivo' && t.to === accId)
    || (t.kind === 'transfer' && t.from !== t.to && (t.to === accId || t.from === accId)))
    .sort((x, y) => x.date.localeCompare(y.date) || (x.kind === 'ingreso' ? 0 : 1) - (y.kind === 'ingreso' ? 0 : 1));
  for (const t of evs) {
    if (t.kind === 'ingreso') { enCuenta += t.amount; total += t.amount; }
    else if (t.to === accId) capital += t.amount;
    else { const d = Math.min(Math.max(enCuenta, 0), t.amount); enCuenta -= d; capital -= t.amount - d; }
  }
  const ganado = enCuenta, aportado = capital;
  // Con tasa anual (a.tasa, %): lo que genera el saldo de hoy al día y al mes (interés simple, estimado).
  const tasa = a?.tasa > 0 ? a.tasa : null, sal = saldo(S, accId);
  return { ganado, total, retirado: total - ganado, aportado: a?.aportado != null ? aportado : null, pct: aportado > 0 ? ganado / aportado * 100 : 0,
    tasa, diario: tasa ? Math.round(sal * tasa / 100 / 365) : 0, mensual: tasa ? Math.round(sal * tasa / 100 / 12) : 0 };
}
// Dividendos de una cuenta de inversión: ingresos pasivos que entraron a ella; posRef = la acción que los pagó.
export function dividendos(S, accId) {
  const por = {};
  let total = 0, sinAsignar = 0;
  for (const t of S.txs) {
    if (t.hist || t.kind !== 'ingreso' || t.incomeType !== 'pasivo' || t.to !== accId) continue;
    total += t.amount;
    if (t.posRef && S.envelopes.some(e => e.id === t.posRef)) por[t.posRef] = (por[t.posRef] ?? 0) + t.amount; else sinAsignar += t.amount;
  }
  return { total, por, sinAsignar };
}
// La última conciliación de una cuenta y el ajuste que creó (conciliaciones viejas no guardaban
// ajusteId: se reconoce por cuenta, fecha, dirección y monto).
export function ultimaConciliacion(S, accId) {
  const r = S.recons.filter(x => x.accountId === accId).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  if (!r) return null;
  const dif = r.saldo - r.calculado;
  const ajuste = r.ajusteId ? byId(S.txs, r.ajusteId)
    : dif ? S.txs.find(t => t.kind === 'ajuste' && !t.mv && t.date === r.date && t.amount === Math.abs(dif) && (dif > 0 ? t.to === accId : t.from === accId)) : null;
  return { recon: r, ajuste: ajuste ?? null };
}
// Deshace la última conciliación: quita el cierre y su ajuste. Opcional: en su lugar registra el
// depósito real que explicaba la diferencia (p. ej. débito → inversión), todo en un solo paso.
export function deshacerConciliacion(S, accId, { deposito } = {}) {
  const u = ultimaConciliacion(S, accId);
  if (!u) throw new Error('Esta cuenta no está conciliada.');
  let N = { ...S, recons: S.recons.filter(r => r !== u.recon), txs: S.txs.filter(t => t !== u.ajuste) };
  const nuevos = deposito ? [{ id: uid(), kind: 'transfer', from: deposito.from, to: accId, amount: deposito.monto, date: deposito.fecha, note: deposito.note || 'Depósito',
    ...(esExtranjera(cuenta(S, accId)) ? { montoMon: deposito.montoMon ?? u.ajuste?.montoMon } : {}) }] : [];
  N = { ...N, txs: [...N.txs, ...nuevos] };
  return commit(N, N, nuevos);
}

// ---------- programados: fijos, cuotas e ingresos esperados ----------
// freq: 'unico' (fecha start) | 'mensual' (days: [d1, d2…], 30 se recorta en meses cortos) | 'semanal' (cada 7 días desde start)
//   | 'anual' (cada año en el día y mes de start)
export function ocurrencias(s, desde, hasta) {
  const out = [];
  const tope = s.end && s.end < hasta ? s.end : hasta;
  const push = f => { if (f >= s.start && f <= tope) out.push(f); };
  let n = 0; // las cuotas se cuentan desde el inicio, no desde la ventana
  const total = s.count ?? Infinity;
  if (s.freq === 'unico') { if (s.start >= desde && s.start <= tope) out.push(s.start); return out; }
  if (s.freq === 'semanal') {
    for (let f = s.start; f <= tope && n < total; f = addDays(f, 7), n++) if (f >= desde) out.push(f);
    return out;
  }
  if (s.freq === 'anual') {
    // Cada año el mismo día y mes de `start`; un 29 de febrero cae el 28 en años no bisiestos.
    const [y0, m0, d0] = parts(s.start);
    for (let y = y0; n < total; y++, n++) {
      const f = ymd(y, m0, Math.min(d0, lastDay(y, m0)));
      if (f > tope) break;
      if (f >= desde) out.push(f);
    }
    return out;
  }
  let [y, m] = parts(s.start);
  const days = [...(s.days ?? [parts(s.start)[2]])].sort((a, b) => a - b);
  while (ymd(y, m, 1) <= tope && n < total) {
    for (const d of days) {
      const f = ymd(y, m, Math.min(d, lastDay(y, m)));
      if (f < s.start || n >= total) continue;
      n++;
      if (f >= desde) push(f);
    }
    // `cada`: cada cuántos meses se repite (2 = bimestral). Sin él, cada mes.
    for (let i = 0; i < (s.cada ?? 1); i++) if (++m === 13) { m = 1; y++; }
  }
  return out;
}
export const refProg = (s, fecha) => `${s.id}@${fecha}`;
// Un ingreso programado puede llegar por partes (una parte a débito, otra a nómina, a distintas horas):
// cada parte es un movimiento con `parcial: true` y el mismo schedRef. La ocurrencia sigue pendiente por
// lo que falta hasta que las partes suman lo esperado o se registra un movimiento no parcial (lo cierra).
export function recibidoParcial(S, ref) {
  let parcial = 0, cerrado = false;
  for (const t of S.txs) if (t.schedRef === ref) { if (t.parcial) parcial += t.amount; else cerrado = true; }
  return { parcial, cerrado };
}
export function pendientes(S, desde, hasta) {
  const porRef = new Map();
  for (const t of S.txs) {
    if (!t.schedRef) continue;
    const r = porRef.get(t.schedRef) ?? { parcial: 0, cerrado: false };
    if (t.parcial) r.parcial += t.amount; else r.cerrado = true;
    porRef.set(t.schedRef, r);
  }
  return S.schedules.filter(s => !s.pausado).flatMap(s => ocurrencias(s, desde, hasta)
    .filter(f => !porRef.get(refProg(s, f))?.cerrado && !(s.omitidas ?? []).includes(f))
    .map(f => {
      const esperado = montoSugerido(S, s), recibido = porRef.get(refProg(s, f))?.parcial ?? 0;
      return { prog: s, fecha: f, ref: refProg(s, f), monto: Math.max(0, esperado - recibido), esperado, recibido };
    }))
    .filter(p => p.monto > 0)
    .sort((a, b) => a.fecha.localeCompare(b.fecha));
}
// "Ya no toca": quita una ocurrencia de un programado sin registrar dinero (ya se pagó por otro lado o se
// canceló ese mes). Solo guarda la fecha en `omitidas`; no toca saldos.
export function omitirOcurrencia(S, progId, fecha) {
  const s = byId(S.schedules, progId);
  if (!s) throw new Error('Pago programado no encontrado.');
  if (!ocurrencias(s, fecha, fecha).length) throw new Error('Ese pago no cae en esa fecha.');
  return { ...S, schedules: S.schedules.map(x => (x.id === progId ? { ...x, omitidas: [...new Set([...(x.omitidas ?? []), fecha])].sort() } : x)) };
}
// "Ya es todo lo que me iba a llegar": cierra una ocurrencia que se recibió por partes aunque sume menos
// de lo esperado. Solo cambia la marca `parcial` (no montos, fechas ni cuentas), así que no mueve saldos.
export function cerrarParciales(S, ref) {
  if (!S.txs.some(t => t.schedRef === ref && t.parcial)) throw new Error('No hay partes registradas de ese pago.');
  return { ...S, txs: S.txs.map(t => (t.schedRef === ref && t.parcial ? { ...t, parcial: false } : t)) };
}
// Para cuotas: nunca sugerir más de lo que todavía debes (la última cuota sale exacta).
export function montoSugerido(S, s) {
  const dest = s.to && cuenta(S, s.to);
  if (s.kind === 'transfer' && esPasivo(dest)) return Math.min(s.amount, Math.max(0, -saldo(S, dest.id)));
  return s.amount;
}
export function registrarProgramado(S, s, fecha, { monto, fechaPago, from } = {}) {
  const base = { kind: s.kind, amount: monto ?? montoSugerido(S, s), date: fechaPago ?? fecha, schedRef: refProg(s, fecha), note: s.name };
  if (s.kind === 'gasto') Object.assign(base, { from: from ?? s.from, cat: s.cat });
  if (s.kind === 'ingreso') Object.assign(base, { to: s.to, incomeType: s.incomeType });
  if (s.kind === 'transfer') Object.assign(base, { from: from ?? s.from, to: s.to });
  return agregar(S, base);
}
export function agregarProgramado(S, p) {
  if (!p.name?.trim()) throw new Error('Ponle nombre.');
  if (!Number.isInteger(p.amount) || p.amount <= 0) throw new Error('Monto inválido.');
  if (!isDate(p.start)) throw new Error('Fecha de inicio inválida.');
  if (!['unico', 'mensual', 'semanal', 'anual'].includes(p.freq)) throw new Error('Frecuencia inválida.');
  return { ...S, schedules: [...S.schedules, { id: uid(), ...p }] };
}
export function editarProgramado(S, id, cambios) {
  return { ...S, schedules: S.schedules.map(s => (s.id === id ? { ...s, ...cambios, id } : s)) };
}
// "Te deben": de cuándo es lo que cobra cada programado de la persona. txRef = el préstamo (o ajuste) ligado;
// sin liga, el movimiento hacia la persona con el mismo monto (o el total de las cuotas), el más reciente
// hasta la fecha del cobro y que no use otro cobro. Si no hay, viene del saldo inicial (si lo tiene).
// Cobro de un préstamo en N pagos: lista de programados (sin nombre/cuentas) que suman exacto `total`.
// freq: 'quincena' | 'mes' | 'semana'. Si no divide exacto, el primer pago lleva los centavos de más (programado único).
export function cobroEnPagos({ total, pagos, freq, start }) {
  const n = Math.max(1, Math.floor(pagos || 1));
  if (n === 1) return [{ freq: 'unico', start, amount: total }];
  const d = parts(start)[2];
  const base = freq === 'semana' ? { freq: 'semanal' }
    : freq === 'mes' ? { freq: 'mensual', days: [d] }
      : { freq: 'mensual', days: d <= 15 ? [d, d + 15] : [d - 15, d] };
  const per = Math.floor(total / n), resto = total - per * n;
  if (!resto) return [{ ...base, start, amount: per, count: n }];
  const fechas = ocurrencias({ ...base, start, count: n }, start, '9999-12-31');
  return [{ freq: 'unico', start, amount: per + resto }, { ...base, start: fechas[1], amount: per, count: n - 1 }];
}
export function origenesCobros(S, accId) {
  const progs = S.schedules.filter(g => g.kind === 'transfer' && g.from === accId);
  const txs = S.txs.filter(t => !t.hist && t.to === accId && (t.kind === 'transfer' || t.kind === 'ajuste'));
  const usados = new Set(progs.map(g => g.txRef).filter(Boolean)), inicial = S.txs.some(t => t.kind === 'apertura' && t.to === accId);
  const out = {};
  for (const g of [...progs].sort((x, y) => x.start.localeCompare(y.start))) {
    let t = g.txRef && byId(S.txs, g.txRef);
    if (!t) {
      t = txs.filter(x => !usados.has(x.id) && x.date <= g.start && (x.amount === g.amount || (g.count && x.amount === g.amount * g.count)))
        .sort((x, y) => y.date.localeCompare(x.date))[0];
      if (t) usados.add(t.id);
    }
    out[g.id] = t ? { fecha: t.date, id: t.id } : inicial ? { inicial: true } : null;
  }
  return out;
}
// Borrar un programado no toca los pagos ya registrados (esos son movimientos reales).
export const borrarProgramado = (S, id) => ({ ...S, schedules: S.schedules.filter(s => s.id !== id) });

// Compra a meses: el gasto completo entra a la cuenta de deuda (o tarjeta) y se programan las cuotas.
export function compraMSI(S, { nombre, total, cuotas, cuentaDeuda, cuentaPago, cat, fechaCompra, primeraCuota, days }) {
  if (!(cuotas >= 1)) throw new Error('Número de cuotas inválido.');
  // Con tarjeta el banco solo carga la cuota de cada mes: se modela como una cuenta "Visa MSI" que paga desde la tarjeta.
  if (cuenta(S, cuentaDeuda)?.type !== 'deuda') throw new Error('Elige una cuenta tipo Deuda / MSI. Para meses con tarjeta crea una (ej. "Visa MSI") y paga las cuotas desde la tarjeta.');
  let N = agregarProgramado(S, {
    name: nombre, kind: 'transfer', from: cuentaPago, to: cuentaDeuda, amount: Math.ceil(total / cuotas),
    freq: 'mensual', days: days ?? [parts(primeraCuota)[2]], start: primeraCuota, count: cuotas,
  });
  const progId = N.schedules.at(-1).id;
  return agregar(N, { kind: 'gasto', from: cuentaDeuda, amount: total, cat, date: fechaCompra, note: nombre, progId });
}
// Cancelación: el comercio regresa el gasto a la cuenta de deuda. Si ya habías pagado cuotas,
// queda saldo a favor; cuando te lo devuelvan al banco se registra como transferencia deuda → banco.
export function cancelarCompra(S, { gastoId, fecha, monto }) {
  const g = byId(S.txs, gastoId);
  if (!g || g.kind !== 'gasto') throw new Error('Compra no encontrada.');
  let N = agregar(S, { kind: 'reembolso', to: g.from, amount: monto ?? g.amount, cat: g.cat, date: fecha, note: `Cancelación: ${g.note ?? ''}`.trim(), cancela: g.id });
  // Las cuotas que faltaban dejan de esperarse.
  if (g.progId) N = { ...N, schedules: N.schedules.map(s => (s.id === g.progId ? { ...s, pausado: true, cancelado: fecha } : s)) };
  return N;
}

// ---------- tarjeta de crédito ----------
export function corteAnterior(tdc, fecha) {
  let [y, m, d] = parts(fecha);
  const cd = m => Math.min(tdc.corteDay, lastDay(y, m));
  if (d <= cd(m)) { m -= 1; if (m === 0) { m = 12; y -= 1; } }
  return ymd(y, m, cd(m));
}
const sigCorte = (tdc, c) => { const [y, m] = parts(c), [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1]; return ymd(ny, nm, Math.min(tdc.corteDay, lastDay(ny, nm))); };
// Compras a meses con tarjeta: un gasto de la tarjeta ligado (progId) a un programado con número de pagos (`count`)
// que paga HACIA esa tarjeta. El banco solo cobra una cuota por corte: lo que aún no se factura al corte `c`
// no se debe pagar para no generar intereses. Devuelve ese monto diferido.
// Pagado hacia una compra a meses hasta `hasta`: sus cuotas registradas y su liquidación (`liquida`).
const pagadoMeses = (S, progId, hasta = '9999-12-31') => S.txs
  .filter(t => (t.schedRef?.startsWith(progId + '@') || t.liquida === progId) && t.date <= hasta)
  .reduce((s, t) => s + t.amount, 0);
// Liquidar una compra a meses hoy: un pago por lo que falta (desde la cuenta de sus cuotas) y el programado
// termina antes de su siguiente cuota, para que no te las vuelva a pedir. Atómico: si el pago no pasa, nada cambia.
// El pago cuenta en el periodo de hoy (no lleva schedRef); `liquida` lo liga a la compra.
export function liquidarMeses(S, progId, fecha = hoy(), from) {
  const p = byId(S.schedules, progId);
  const x = p && comprasMeses(S, p.to, fecha).lista.find(c => c.prog.id === progId);
  if (!x) throw new Error('Esa compra a meses ya no tiene cuotas pendientes.');
  const N = editarProgramado(S, progId, { end: addDays(x.proximo, -1) });
  return agregar(N, { kind: 'transfer', from: from ?? p.from, to: p.to, amount: x.restante, date: fecha, note: `Liquidación · ${p.name.split(' · ').pop()}`, liquida: progId });
}
export function msiDiferido(S, tdcId, c) {
  const tdc = cuenta(S, tdcId);
  let total = 0;
  for (const g of S.txs) {
    if (g.kind !== 'gasto' || g.from !== tdcId || !g.progId || g.hist || g.date > c) continue;
    const p = byId(S.schedules, g.progId);
    if (!p || p.to !== tdcId || !(p.count > 1)) continue;
    // Cortes desde la compra hasta c: cada uno factura una cuota.
    let k = corteAnterior(tdc, addDays(g.date, 1)), n = 0;
    if (k < g.date) k = sigCorte(tdc, k);
    for (; k <= c && n < p.count; k = sigCorte(tdc, k)) n++;
    // Lo que ya pagaste de esa compra (cuotas adelantadas o liquidación) tampoco queda diferido.
    const pagado = pagadoMeses(S, p.id, c);
    total += Math.min(Math.max(0, g.amount - Math.min(g.amount, n * p.amount)), Math.max(0, g.amount - pagado));
  }
  return total;
}
// Compras a meses vivas de una tarjeta y lo que costaría liquidarlas hoy ("el golpe"): la suma de las cuotas
// que faltan por pagar de cada una. Solo lectura.
export function comprasMeses(S, tdcId, hoyF = hoy()) {
  const pend = pendientes(S, '1900-01-01', addDays(hoyF, 3660));
  const lista = [];
  for (const g of S.txs) {
    if (g.kind !== 'gasto' || g.from !== tdcId || !g.progId || g.hist) continue;
    const p = byId(S.schedules, g.progId);
    if (!p || p.to !== tdcId || !(p.count > 1)) continue;
    const ps = pend.filter(x => x.prog.id === p.id);
    if (!ps.length) continue;
    // Las cuotas se redondean hacia arriba: lo que falta nunca pasa de la compra menos lo ya pagado.
    const pagado = pagadoMeses(S, p.id);
    const restante = Math.min(ps.reduce((t, x) => t + x.monto, 0), Math.max(0, g.amount - pagado));
    lista.push({ prog: p, gasto: g, cuota: p.amount, total: g.amount, quedan: ps.length, restante, proximo: ps[0].fecha, desde: p.from });
  }
  // Cuotas a meses de compras que ya venían en el saldo inicial (programado con número de pagos hacia la
  // tarjeta, sin gasto ligado): solo se conocen sus pagos pendientes, y eso es lo que falta.
  for (const p of S.schedules) {
    if (p.to !== tdcId || !(p.count > 1) || lista.some(x => x.prog.id === p.id) || S.txs.some(t => t.progId === p.id)) continue;
    const ps = pend.filter(x => x.prog.id === p.id);
    if (!ps.length) continue;
    lista.push({ prog: p, gasto: null, cuota: p.amount, total: null, quedan: ps.length, restante: ps.reduce((t, x) => t + x.monto, 0), proximo: ps[0].fecha, desde: p.from });
  }
  return { lista, total: lista.reduce((t, x) => t + x.restante, 0) };
}
// En qué corte cae una compra hecha el día `fecha` y cuándo se paga ese estado de cuenta (día límite).
// `sig`: compra hecha el MISMO día del corte que el banco mandó al siguiente (algunos, como Mercado Pago,
// lo deciden por la hora). Solo cambia algo si la compra es del día del corte.
export const esDiaCorte = (tdc, fecha) => corteAnterior(tdc, addDays(fecha, 1)) === fecha;
function corteDeCompra(tdc, fecha, sig = false) {
  let c = corteAnterior(tdc, addDays(fecha, 1));
  if (c < fecha || (sig && c === fecha)) c = sigCorte(tdc, c);
  const [y, m] = parts(c), [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1], lim = tdc.dueDay ?? 10;
  return { corte: c, limite: ymd(ny, nm, Math.min(lim, lastDay(ny, nm))) };
}
// Compra a meses con tarjeta capturando el TOTAL: el gasto completo entra a la tarjeta y se programan las
// cuotas (total ÷ pagos, hacia arriba) desde `from`, cada mes el día límite, empezando con el estado de cuenta
// de la compra. Atómico: si el gasto no pasa, no queda el programado.
export function compraTarjetaMeses(S, { tdc: tdcId, total, cuotas, from, cat, fecha, note, envFrom }) {
  const tdc = cuenta(S, tdcId);
  if (tdc?.type !== 'tdc') throw new Error('Elige una tarjeta de crédito.');
  if (!Number.isInteger(cuotas) || cuotas < 2 || cuotas > 48) throw new Error('Número de pagos inválido (2 a 48).');
  if (!Number.isInteger(total) || total <= 0) throw new Error('Monto inválido.');
  if (!isDate(fecha)) throw new Error('Fecha inválida.');
  if (!cuenta(S, from) || from === tdcId) throw new Error('Elige de qué cuenta pagas las cuotas.');
  const { limite } = corteDeCompra(tdc, fecha), nombre = note?.trim() || 'Compra';
  const N = agregarProgramado(S, {
    name: `${tdc.name.replace(/\s*TDC$/i, '')} · ${nombre}`, kind: 'transfer', from, to: tdcId, amount: Math.ceil(total / cuotas),
    freq: 'mensual', days: [parts(limite)[2]], start: limite, count: cuotas,
  });
  const g = { kind: 'gasto', from: tdcId, amount: total, cat, date: fecha, note: nombre, progId: N.schedules.at(-1).id };
  if (envFrom) g.envFrom = envFrom;
  return agregar(N, g);
}
// Compras de la tarjeta (estado de cuenta actual y el anterior) que aún no tienen un pago programado.
// Una compra queda cubierta si es a meses (progId) o si un programado hacia la tarjeta la nombra (compraId).
// `limite` = cuándo se paga el estado de cuenta en el que cae la compra.
export function comprasSinProgramar(S, tdcId, hoyF = hoy()) {
  const tdc = cuenta(S, tdcId);
  if (tdc?.type !== 'tdc') return [];
  const desde = corteAnterior(tdc, corteAnterior(tdc, hoyF));
  const cubiertas = new Set(S.schedules.filter(p => p.to === tdcId && p.compraId).map(p => p.compraId));
  return S.txs.filter(t => t.kind === 'gasto' && t.from === tdcId && !t.hist && !t.progId && t.date > desde && !cubiertas.has(t.id))
    .map(t => ({ tx: t, ...corteDeCompra(tdc, t.date, t.corteSig) }))
    .sort((a, b) => a.tx.date.localeCompare(b.tx.date));
}
// Programa el pago de una compra de tarjeta en un toque: pago único desde `from` el día límite de su estado de cuenta.
export function programarPagoCompra(S, gastoId, from, hoyF = hoy()) {
  const g = byId(S.txs, gastoId);
  const x = g && comprasSinProgramar(S, g.from, hoyF).find(c => c.tx.id === gastoId);
  if (!x) throw new Error('Esa compra ya tiene su pago programado.');
  if (!cuenta(S, from)) throw new Error('Elige de qué cuenta sale el pago.');
  const pref = cuenta(S, g.from).name.replace(/\s*TDC$/i, '');
  return agregarProgramado(S, { name: `${pref} · ${g.note || 'Compra'}`, kind: 'transfer', freq: 'unico', from, to: g.from, amount: g.amount, start: x.limite < hoyF ? hoyF : x.limite, compraId: g.id });
}
export function estadoTDC(S, tdcId, fecha) {
  const tdc = cuenta(S, tdcId);
  const corte = corteAnterior(tdc, fecha);
  // Compras del día del corte que el banco mandó al siguiente (`corteSig`): no entran a este estado de cuenta.
  const alSig = S.txs.filter(t => !t.hist && t.kind === 'gasto' && t.from === tdcId && t.corteSig && t.date === corte && !t.progId).reduce((s, t) => s + t.amount, 0);
  const alCorte = Math.max(0, -saldo(S, tdcId, corte) - alSig - msiDiferido(S, tdcId, corte));
  const pagadoDesde = S.txs.filter(t => !t.hist && t.to === tdcId && t.date > corte && t.date <= fecha)
    .reduce((s, t) => s + t.amount, 0);
  const [y, m] = parts(corte);
  const lim = tdc.dueDay ?? 10;
  const limite = m === 12 ? ymd(y + 1, 1, lim) : ymd(y, m + 1, Math.min(lim, lastDay(y, m + 1)));
  const [py, pm] = m === 12 ? [y + 1, 1] : [y, m + 1];
  const proxCorte = ymd(py, pm, Math.min(tdc.corteDay, lastDay(py, pm)));
  const [ly, lm] = pm === 12 ? [py + 1, 1] : [py, pm + 1];
  // Lo que debes hoy y lo que de eso se factura al próximo corte (las compras a meses solo aportan su cuota).
  const deudaHoy = Math.max(0, -saldo(S, tdcId, fecha)), msi = msiDiferido(S, tdcId, proxCorte);
  return {
    corte, limite, alCorte, pagadoDesde, proxCorte, proxLimite: ymd(ly, lm, Math.min(lim, lastDay(ly, lm))),
    msi, deudaCorte: Math.max(0, deudaHoy - msi),
    // Lo que se va a cobrar en el próximo corte si no pagas antes.
    proxCobro: Math.max(0, deudaHoy - msi - Math.max(0, alCorte - pagadoDesde)),
    paraNoIntereses: Math.max(0, alCorte - pagadoDesde),
    deudaHoy: Math.max(0, -saldo(S, tdcId, fecha)),
    uso: tdc.limit ? Math.max(0, -saldo(S, tdcId, fecha)) / tdc.limit : null,
  };
}

// Pagos de tarjeta por hacer: lo que falta pagar de cada estado de cuenta (el ya cortado y el siguiente)
// para no generar intereses. Los pagos programados hacia la tarjeta ya cuentan como pendiente, así que se
// descuentan para no contarlos doble. El del siguiente corte es estimado: solo incluye lo ya registrado.
export function pagosTarjeta(S, hoyF = hoy()) {
  const desde = periodo(hoyF, S.settings.periodo ?? PERIODO_DEF).start;
  const liq = new Set(S.accounts.filter(a => LIQUIDAS.includes(a.type)).map(a => a.id));
  const out = [];
  for (const a of S.accounts.filter(x => !x.archivada && x.type === 'tdc')) {
    const e = estadoTDC(S, a.id, hoyF);
    const programado = hasta => pendientes(S, desde, hasta).filter(p => p.prog.to === a.id && liq.has(p.prog.from)).reduce((t, p) => t + p.monto, 0);
    const actual = Math.max(0, e.paraNoIntereses - programado(e.limite));
    const siguiente = Math.max(0, e.deudaCorte - programado(e.proxLimite) - actual);
    if (actual) out.push({ cuenta: a.id, nombre: a.name, monto: actual, fecha: e.limite, corte: e.corte, estimado: false });
    if (siguiente) out.push({ cuenta: a.id, nombre: a.name, monto: siguiente, fecha: e.proxLimite, corte: e.proxCorte, estimado: true });
  }
  return out.sort((x, y) => x.fecha.localeCompare(y.fecha));
}
// Presupuesto de hormiga y salidas que aún no gastas en el periodo de `r` (un reporteQuincena completo).
// Tope − lo ya gastado − los gastos PROGRAMADOS de ese grupo que siguen pendientes (ya cuentan como pendiente:
// restarlos aquí otra vez sería contarlos doble). Periodos pasados: nada.
export function variableRestante(S, r, hoyF = hoy()) {
  const out = { hormiga: 0, salida: 0, total: 0 };
  if (r.q.end < hoyF) return out;
  const grupoDe = id => byId(S.cats, id)?.grupo ?? 'esencial';
  for (const g of ['hormiga', 'salida']) {
    const prog = r.pendientes.filter(p => p.prog.kind === 'gasto' && grupoDe(p.prog.cat) === g).reduce((t, p) => t + p.monto, 0);
    out[g] = Math.max(0, r.topes[g] - r.porGrupo[g] - prog);
  }
  out.total = out.hormiga + out.salida;
  return out;
}
// Los que tocan en el periodo q. En el periodo actual también entran los vencidos sin pagar. Periodos pasados: ninguno.
export function pagosTarjetaEn(S, q, hoyF = hoy()) {
  if (q.end < hoyF) return [];
  const actual = q.start <= hoyF;
  return pagosTarjeta(S, hoyF).filter(p => (p.fecha >= q.start && p.fecha <= q.end) || (actual && p.fecha < q.start));
}

// Lo que toca pagar de cada tarjeta en el periodo `q`, UN renglón por estado de cuenta (día límite):
// `resto` (compras de contado, de `pagosTarjetaEn`) + `progs` (cuotas y pagos ya programados hacia la tarjeta).
// `total` = suma de los dos; `completo` = cubre todo ese corte (falso si una parte cae en otro periodo).
// Solo agrupa lo que ya se restaba por separado: no cambia ningún total.
export function pagosCorteEn(S, q, hoyF = hoy()) {
  if (q.end < hoyF) return [];
  const desde = periodo(hoyF, S.settings.periodo ?? PERIODO_DEF).start, restos = pagosTarjetaEn(S, q, hoyF), out = [];
  for (const a of S.accounts.filter(x => !x.archivada && x.type === 'tdc')) {
    const e = estadoTDC(S, a.id, hoyF), lims = [e.limite, e.proxLimite];
    const mios = p => p.prog.to === a.id && LIQUIDAS.includes(cuenta(S, p.prog.from)?.type);
    const limDe = f => lims.find(l => f <= l) ?? null;
    const enQ = pendientes(S, q.start, q.end).filter(mios);
    const claves = new Set([...restos.filter(r => r.cuenta === a.id).map(r => r.fecha), ...enQ.map(p => limDe(p.fecha))]);
    for (const lim of claves) {
      const progs = enQ.filter(p => limDe(p.fecha) === lim), resto = restos.find(r => r.cuenta === a.id && r.fecha === lim)?.monto ?? 0;
      const fecha = lim ?? progs.at(-1).fecha;
      const fuera = lim && pendientes(S, desde, lim).some(p => mios(p) && limDe(p.fecha) === lim && (p.fecha < q.start || p.fecha > q.end));
      out.push({ cuenta: a.id, nombre: a.name, fecha, corte: lim === e.limite ? e.corte : lim ? e.proxCorte : null, estimado: lim !== e.limite,
        resto, progs, total: resto + progs.reduce((t, p) => t + p.monto, 0), completo: !!lim && lim <= q.end && !fuera });
    }
  }
  return out.sort((x, y) => x.fecha.localeCompare(y.fecha));
}
// Paga un renglón de `pagosCorteEn` completo: cada programado queda registrado con su `schedRef` (así no sigue
// pendiente) y el resto como un abono. Atómico: si algo no pasa (saldo, cierre), no se registra nada.
export function pagarCorte(S, g, { from, fecha }) {
  const base = { kind: 'transfer', from, to: g.cuenta, date: fecha };
  const lista = g.progs.map(p => ({ ...base, amount: p.monto, schedRef: p.ref, note: p.prog.name }));
  if (g.resto > 0) lista.push({ ...base, amount: g.resto, note: `Pago ${g.nombre}` });
  if (!lista.length) throw new Error('No hay nada que pagar de esa tarjeta.');
  return agregarVarios(S, lista);
}

// ---------- reporte de quincena ----------
// Tope del periodo. Con "acumular" activo, lo que sobró (o lo que te pasaste) en periodos anteriores
// se suma (o resta) al tope de este, con límite de un tope completo hacia arriba o hacia abajo.
export function topes(S, q) {
  const base = S.settings.topes;
  if (!S.settings.acumularTopes || !S.settings.inicio) return { ...base };
  const cfg = S.settings.periodo ?? PERIODO_DEF;
  const grupoDe = id => byId(S.cats, id)?.grupo ?? 'esencial';
  const carry = { hormiga: 0, salida: 0 };
  for (let p = periodo(S.settings.inicio, cfg); p.end < q.start; p = periodoSig(p, cfg)) {
    const gasto = { hormiga: 0, salida: 0, esencial: 0 };
    for (const t of S.txs) {
      if (enPeriodo(t, p) !== 'si' || t.date < S.settings.inicio) continue;
      if (t.kind === 'gasto') gasto[grupoDe(t.cat)] += t.amount;
      if (t.kind === 'reembolso' && t.cat) gasto[grupoDe(t.cat)] -= t.amount;
    }
    for (const g of ['hormiga', 'salida']) carry[g] = Math.max(-base[g], Math.min(base[g], base[g] + carry[g] - gasto[g]));
  }
  return { hormiga: Math.max(0, base.hormiga + carry.hormiga), salida: Math.max(0, base.salida + carry.salida) };
}
// ¿En qué periodo CUENTA un movimiento? Normalmente en el de su fecha. Excepción: un pago programado
// que se registró ANTES de su fecha y en un periodo anterior (la quincena que cae en fin de semana o
// feriado y te depositan antes; la renta del día 1 pagada el 29) cuenta en el periodo de su fecha
// programada. La fecha real no cambia: los saldos y el disponible lo reflejan desde el día que pasó.
// 'si' = cuenta en q · 'adelantado' = pasó dentro de q pero cuenta en un periodo posterior · 'no'.
export function enPeriodo(t, q, fin = q.end) {
  if (t.hist) return 'no';
  const f = t.schedRef ? String(t.schedRef).split('@').pop() : null;
  const prog = f && isDate(f) && f > t.date ? f : null;
  if (t.date >= q.start && t.date <= fin) return prog && prog > q.end ? 'adelantado' : 'si';
  return prog && t.date < q.start && prog >= q.start && prog <= q.end ? 'si' : 'no';
}
export function reporteQuincena(S, q, corte = q.end) {
  const fin = corte < q.end ? corte : q.end;
  const liq = new Set(S.accounts.filter(a => LIQUIDAS.includes(a.type)).map(a => a.id));
  const enRango = t => enPeriodo(t, q, fin) === 'si';
  const neto = t => (t.to && liq.has(t.to) ? t.amount : 0) - (t.from && liq.has(t.from) ? t.amount : 0);
  // Los saldos iniciales capturados dentro de la quincena cuentan como saldo de arranque, no como entrada.
  const aperturas = S.txs.filter(t => enRango(t) && t.kind === 'apertura');
  // Lo que se adelantó desde un periodo anterior ya está en el saldo real del arranque: se descuenta
  // del inicio porque aquí aparece como entrada o salida del periodo.
  const traido = S.txs.filter(t => t.date < q.start && enRango(t)).reduce((s, t) => s + neto(t), 0);
  // Lo que pasó en este periodo pero cuenta en uno posterior: no es entrada ni salida de aquí.
  const adelantado = S.txs.filter(t => enPeriodo(t, q, fin) === 'adelantado').reduce((s, t) => s + neto(t), 0);
  const inicio = [...liq].reduce((s, id) => s + saldo(S, id, addDays(q.start, -1)), 0)
    + aperturas.reduce((s, t) => s + (liq.has(t.to) ? t.amount : 0) - (liq.has(t.from) ? t.amount : 0), 0) - traido;
  const cierre = [...liq].reduce((s, id) => s + saldo(S, id, fin), 0);
  const lineas = {}; // concepto → {entra, sale}
  const suma = (k, campo, v) => { (lineas[k] ??= { entra: 0, sale: 0 })[campo] += v; };
  const tipoDe = id => cuenta(S, id)?.type;
  for (const t of S.txs.filter(enRango)) {
    if (t.kind === 'apertura') continue;
    const entra = t.to && liq.has(t.to), sale = t.from && liq.has(t.from);
    if (entra && sale) continue; // movimiento entre tus propias cuentas líquidas
    if (entra) {
      const k = t.kind === 'ingreso' ? `Ingreso · ${INCOME_TYPES[t.incomeType]}`
        : t.kind === 'transfer' ? ({ ahorro: 'Retiro de ahorro', inversion: 'Retiro de inversión', deuda: 'Préstamo recibido', tdc: 'Saldo a favor de tarjeta', porCobrar: 'Te pagaron lo que prestaste' }[tipoDe(t.from)])
          : t.kind === 'reembolso' ? 'Reembolsos' : 'Ajuste de conciliación';
      suma(k, 'entra', t.amount);
    }
    if (sale) {
      const k = t.kind === 'gasto' ? 'Gastos'
        : t.kind === 'transfer' ? ({ ahorro: 'Ahorro apartado', inversion: 'Inversión', deuda: 'Pago de deudas', tdc: `Pago de tarjeta · ${cuenta(S, t.to)?.name}`, porCobrar: 'Préstamos que diste' }[tipoDe(t.to)])
          : 'Ajuste de conciliación';
      suma(k, 'sale', t.amount);
    }
  }
  const entradas = Object.values(lineas).reduce((s, l) => s + l.entra, 0);
  const salidas = Object.values(lineas).reduce((s, l) => s + l.sale, 0);
  // Gastos por grupo, pagados con cualquier cuenta (incluye tarjeta y MSI), menos reembolsos.
  const grupoDe = id => byId(S.cats, id)?.grupo ?? 'esencial';
  const porGrupo = { esencial: 0, hormiga: 0, salida: 0 };
  const porCat = {};
  for (const t of S.txs.filter(enRango)) {
    if (t.kind !== 'gasto' && !(t.kind === 'reembolso' && t.cat)) continue;
    const v = t.kind === 'gasto' ? t.amount : -t.amount;
    porGrupo[grupoDe(t.cat)] += v;
    porCat[t.cat] = (porCat[t.cat] ?? 0) + v;
  }
  const credito = S.txs.filter(t => enRango(t) && t.kind === 'gasto' && esPasivo(cuenta(S, t.from))).reduce((s, t) => s + t.amount, 0);
  const pend = pendientes(S, q.start, q.end);
  const tocaLiq = p => liq.has(p.prog.from) || liq.has(p.prog.to);
  const pendSale = pend.filter(p => liq.has(p.prog.from)).reduce((s, p) => s + p.monto, 0);
  const pendEntra = pend.filter(p => liq.has(p.prog.to) && !liq.has(p.prog.from)).reduce((s, p) => s + p.monto, 0);
  return {
    q, inicio, cierre, entradas, salidas, lineas, porGrupo, porCat, credito, adelantado,
    pendientes: pend.filter(tocaLiq), pendSale, pendEntra,
    proyeccion: cierre + pendEntra - pendSale,
    cuadra: inicio + entradas - salidas + adelantado === cierre,
    topes: topes(S, q),
  };
}

// Promedio mensual de ingreso recurrente (excluye reembolsos, préstamos, cobranzas y proyectos).
export function ingresoRecurrente(S, desde, hasta) {
  const meses = Math.max(1, (Date.parse(hasta) - Date.parse(desde)) / (864e5 * 30.4));
  const tot = {};
  for (const t of S.txs) {
    if (t.kind !== 'ingreso' || t.hist || t.date < desde || t.date > hasta) continue;
    tot[t.incomeType] = (tot[t.incomeType] ?? 0) + t.amount;
  }
  return Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, Math.round(v / meses)]));
}

// ---------- chequeos de salud (se corren al abrir la app) ----------
export function chequeos(S) {
  const avisos = [...erroresSaldos(S)];
  const ids = new Set(S.accounts.map(a => a.id));
  for (const t of S.txs) {
    if (t.hist) continue;
    if ((t.from && !ids.has(t.from)) || (t.to && !ids.has(t.to))) avisos.push(`Movimiento ${t.date} apunta a una cuenta que ya no existe.`);
  }
  const vistos = new Map();
  for (const t of S.txs) {
    if (!t.schedRef || t.parcial) continue; // las partes de un ingreso comparten schedRef a propósito
    if (vistos.has(t.schedRef)) avisos.push(`El pago programado ${t.note ?? ''} del ${t.schedRef.split('@')[1]} está registrado dos veces.`);
    vistos.set(t.schedRef, t.id);
  }
  for (const a of S.accounts.filter(a => a.type === 'tdc' && a.limit)) {
    const u = -saldo(S, a.id) / a.limit;
    if (u > 0.9) avisos.push(`${a.name}: usas el ${Math.round(u * 100)}% de tu límite.`);
  }
  return avisos;
}

// ---------- inversiones ----------
// Una cuenta tipo 'inversion' (IBKR, GBM…) es el portafolio. Su saldo libre = efectivo sin invertir;
// cada cajita = una posición (Google, SCHD…).
//   · Depositar: transfer débito → inversión (sin cajita). Sale de tu periodo.
//   · Comprar / vender: transfer dentro de la misma cuenta (libre ↔ cajita) con `acciones` (admite
//     fracción). No toca débito/efectivo, así que no mueve tu periodo.
//   · Valor actual: ajuste con `mv: true` sobre la cajita. Mueve patrimonio, nunca el periodo
//     (reporteQuincena solo mira cuentas líquidas).
// Acciones e invertido se DERIVAN de los movimientos (costo promedio); no se guardan.
export const esValuacion = t => t.kind === 'ajuste' && !!t.mv;
export function posicion(S, envId, hasta = '9999-12-31') {
  let acciones = 0, invertido = 0, valuado = false;
  const lista = S.txs.map((t, i) => [t, i])
    .filter(([t]) => !t.hist && t.date <= hasta && (t.envTo === envId || t.envFrom === envId))
    .sort((a, b) => a[0].date.localeCompare(b[0].date) || a[1] - b[1]);
  for (const [t] of lista) {
    if (esValuacion(t)) { valuado = true; continue; }
    if (t.envTo === envId && t.envFrom !== envId) { acciones += t.acciones ?? 0; invertido += t.amount; continue; }
    if (t.envFrom === envId && t.envTo !== envId) {
      const q = t.acciones ?? 0;
      if (q > 0 && acciones > 0) {
        const sq = Math.min(q, acciones);
        invertido -= Math.round(invertido * sq / acciones);
        acciones -= sq;
      } else invertido -= t.amount; // regresaste dinero sin decir acciones: baja lo invertido
      if (acciones < 1e-9) acciones = 0;
      invertido = Math.max(0, invertido);
    }
  }
  const valor = saldoCajita(S, envId, hasta);
  return { acciones, invertido, valor, ganancia: valor - invertido, valuado };
}
function cajitaInversion(S, envId) {
  const e = byId(S.envelopes, envId);
  if (!e || cuenta(S, e.accountId)?.type !== 'inversion') throw new Error('Esa posición no es de una cuenta de inversión.');
  return e;
}
export function comprar(S, { accountId, envId, nombre, monto, acciones, fecha }) {
  if (cuenta(S, accountId)?.type !== 'inversion') throw new Error('Elige una cuenta de inversión.');
  if (!(acciones > 0)) throw new Error('Escribe cuántas acciones compraste (puede ser fracción, ej. 0.25).');
  let N = S, id = envId;
  if (!id) {
    const ya = S.envelopes.find(e => e.accountId === accountId && !e.archivada && e.name.trim().toLowerCase() === (nombre ?? '').trim().toLowerCase());
    if (ya) id = ya.id;
    else { N = agregarCajita(N, { name: nombre, accountId }); id = N.envelopes.at(-1).id; }
  }
  const e = cajitaInversion(N, id);
  return agregar(N, { kind: 'transfer', from: accountId, to: accountId, envTo: id, amount: monto, acciones, date: fecha, note: `Compra ${e.name}` });
}
export function vender(S, { envId, monto, acciones, fecha }) {
  const e = cajitaInversion(S, envId);
  const p = posicion(S, envId);
  if (!(acciones > 0)) throw new Error('Escribe cuántas acciones vendiste.');
  if (acciones > p.acciones + 1e-9) throw new Error(`Solo tienes ${+p.acciones.toFixed(6)} acciones de ${e.name}.`);
  return agregar(S, { kind: 'transfer', from: e.accountId, to: e.accountId, envFrom: envId, amount: monto, acciones, date: fecha, note: `Venta ${e.name}` });
}
// Lleva la posición a su valor de mercado de hoy con un ajuste (solo patrimonio).
export function valuar(S, envId, valor, fecha) {
  const e = cajitaInversion(S, envId);
  if (!Number.isInteger(valor) || valor < 0) throw new Error('Valor inválido.');
  const dif = valor - saldoCajita(S, envId, fecha);
  if (!dif) return S;
  return agregar(S, { kind: 'ajuste', mv: true, amount: Math.abs(dif), date: fecha, note: `Valor de mercado · ${e.name}`, [dif > 0 ? 'to' : 'from']: e.accountId, [dif > 0 ? 'envTo' : 'envFrom']: envId });
}

// ---------- posible duplicado ----------
// Antes de guardar un movimiento nuevo: ¿ya hay uno igual (mismo tipo, monto y cuentas) en fechas cercanas?
// Ventana: ingreso ±10 días (los de nómina se repiten cada 15), traspaso ±3, gasto el mismo día
// (un café diario no debe avisar). No cuentan partes de un mismo programado ni dos ocurrencias distintas de programados.
export const VENTANA_DUP = { ingreso: 10, transfer: 3, gasto: 0, reembolso: 3 };
export function posibleDuplicado(S, t) {
  const v = VENTANA_DUP[t.kind];
  if (v == null || !(t.amount > 0) || !isDate(t.date)) return null;
  const lo = addDays(t.date, -v), hi = addDays(t.date, v);
  const n = x => x ?? null;
  return S.txs.filter(x => x.id !== t.id && !x.hist && !x.mv && x.kind === t.kind && x.amount === t.amount
    && n(x.to) === n(t.to) && n(x.from) === n(t.from) && x.date >= lo && x.date <= hi
    && !(x.schedRef && t.schedRef && (x.schedRef !== t.schedRef || x.parcial || t.parcial)))
    .sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(t.date)) - Math.abs(Date.parse(b.date) - Date.parse(t.date)))[0] ?? null;
}

// ---------- bitácora de horas extra ----------
// S.horas: [{ id, date, ini: 'HH:MM', fin: 'HH:MM', nota, pedida: fecha|null, pagada: fecha|null }].
// Es solo un registro de trabajo: NO toca saldos. El dinero entra cuando registras el ingreso "Horas extra".
const isHora = h => typeof h === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(h);
const aMin = h => Number(h.slice(0, 2)) * 60 + Number(h.slice(3));
// Minutos trabajados; si la hora final es menor o igual a la inicial, el turno cruzó la medianoche.
export function minutosHoras(h) {
  const d = aMin(h.fin) - aMin(h.ini);
  return d > 0 ? d : d + 1440;
}
export const fmtHoras = min => `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
function validarHoras(h) {
  if (!isDate(h.date)) throw new Error('Fecha inválida.');
  if (!isHora(h.ini) || !isHora(h.fin)) throw new Error('Pon la hora de inicio y la de fin.');
  if (h.ini === h.fin) throw new Error('La hora de inicio y la de fin son iguales.');
  return { date: h.date, ini: h.ini, fin: h.fin, nota: (h.nota ?? '').trim().slice(0, 200) };
}
export const horas = S => S.horas ?? [];
export function agregarHoras(S, h) {
  return { ...S, horas: [...horas(S), { id: uid(), ...validarHoras(h), pedida: null, pagada: null }] };
}
export function editarHoras(S, id, h) {
  return { ...S, horas: horas(S).map(x => (x.id === id ? { ...x, ...validarHoras(h) } : x)) };
}
export const borrarHoras = (S, id) => ({ ...S, horas: horas(S).filter(x => x.id !== id) });
// Corte: todo lo que está por pedir (hasta `fecha`) queda marcado como pedido ese día.
export function pedirHoras(S, fecha) {
  if (!horas(S).some(h => !h.pedida && h.date <= fecha)) throw new Error('No hay horas por pedir.');
  return { ...S, horas: horas(S).map(h => (!h.pedida && h.date <= fecha ? { ...h, pedida: fecha } : h)) };
}
// pagoRef (opcional) = id del ingreso "Horas extra" con el que te pagaron; así ese ingreso ya no se ofrece para otro lote.
export const pagarHoras = (S, pedida, fecha, pagoRef) => ({ ...S, horas: horas(S).map(h => (h.pedida === pedida && !h.pagada ? { ...h, pagada: fecha, ...(pagoRef ? { pagoRef } : {}) } : h)) });
// Ingreso "Horas extra" registrado a mano: marca como pagadas TODAS las horas sin cobrar trabajadas hasta esa fecha
// (por pedir o pedidas). Las por pedir quedan pedidas ese mismo día.
export function cobrarHoras(S, fecha, pagoRef) {
  if (!horas(S).some(h => !h.pagada && h.date <= fecha)) throw new Error('No hay horas sin cobrar.');
  return { ...S, horas: horas(S).map(h => (!h.pagada && h.date <= fecha ? { ...h, pedida: h.pedida ?? fecha, pagada: fecha, ...(pagoRef ? { pagoRef } : {}) } : h)) };
}
// Minutos sin cobrar (por pedir + pedidas) trabajados hasta `fecha`.
export const minSinCobrar = (S, fecha = '9999-12-31') => horas(S).filter(h => !h.pagada && h.date <= fecha).reduce((s, h) => s + minutosHoras(h), 0);
// Ingresos "Horas extra" que podrían ser el pago de estas horas y aún no están ligados a otras:
// fecha desde el primer día trabajado y sin `pagoRef` que los use. El más reciente primero.
export function pagosHorasSueltos(S, lista) {
  if (!lista?.length) return [];
  const desde = lista.reduce((m, h) => (h.date < m ? h.date : m), lista[0].date);
  const usados = new Set(horas(S).map(h => h.pagoRef).filter(Boolean));
  return S.txs.filter(t => t.kind === 'ingreso' && t.incomeType === 'horasExtra' && !t.hist && t.date >= desde && !usados.has(t.id))
    .sort((a, b) => b.date.localeCompare(a.date));
}
export const deshacerPedido = (S, pedida) => ({ ...S, horas: horas(S).map(h => (h.pedida === pedida && !h.pagada ? { ...h, pedida: null } : h)) });
// Estimado en centavos con la tarifa por hora (settings.tarifaHora); 0 si no hay tarifa.
export const montoHoras = (S, min) => Math.round((S.settings.tarifaHora ?? 0) * min / 60);
export function resumenHoras(S) {
  const orden = (a, b) => a.date.localeCompare(b.date) || a.ini.localeCompare(b.ini);
  const suma = l => l.reduce((s, h) => s + minutosHoras(h), 0);
  const porPedir = horas(S).filter(h => !h.pedida).sort(orden);
  const lotes = {};
  for (const h of horas(S)) if (h.pedida && !h.pagada) (lotes[h.pedida] ??= []).push(h);
  const pagadas = horas(S).filter(h => h.pagada).sort(orden);
  return {
    porPedir, minPorPedir: suma(porPedir),
    pedidas: Object.entries(lotes).sort().map(([fecha, l]) => ({ fecha, lista: l.sort(orden), min: suma(l) })),
    pagadas, minPagadas: suma(pagadas),
  };
}

// ---------- puntaje Padre Rico (0–100) ----------
// Nunca se guarda: se calcula con los programados, los movimientos y los saldos de hoy.
// Mismas siete partes y pesos que la v1 (flujo 30, deuda 20, ahorro 15, patrimonio 15, constancia 10,
// ingreso pasivo 10, metas 10) y la misma penalización por déficit (hasta −15).

// Págate primero de un periodo: salario, bono y aguinaldo recibidos, y lo que pasó de tus cuentas líquidas a ahorro o inversión.
export function ahorroPeriodo(S, q, fin = q.end) {
  const tipo = id => cuenta(S, id)?.type;
  // Apartado NETO: lo que metiste a ahorro/inversión menos lo que regresaste a débito/efectivo en el mismo periodo
  // (nunca menos de 0). Así un "meto y saco" no infla tu Págate primero.
  const AHORRO = ['ahorro', 'inversion'];
  let ingreso = 0, metido = 0, retirado = 0;
  for (const t of S.txs) {
    if (enPeriodo(t, q, fin) !== 'si') continue;
    if (t.kind === 'ingreso' && INCOME_AHORRO.includes(t.incomeType)) ingreso += t.amount;
    if (t.kind !== 'transfer') continue;
    if (AHORRO.includes(tipo(t.to)) && LIQUIDAS.includes(tipo(t.from))) metido += t.amount;
    if (AHORRO.includes(tipo(t.from)) && LIQUIDAS.includes(tipo(t.to))) retirado += t.amount;
  }
  const apartado = Math.max(0, metido - retirado);
  const meta = Math.round(ingreso * (S.settings.savPct ?? 0) / 100);
  return { ingreso, apartado, metido, retirado, meta, cumplido: meta > 0 && apartado >= meta };
}
// Págate primero REAL: qué % de tu ingreso (salario, bono, aguinaldo) apartaste de verdad, periodo por periodo.
// `periodos` va del más reciente al más viejo (hasta n, sin pasar de `settings.inicio`); `pct` del total es el
// promedio ponderado: todo lo apartado entre todo lo ingresado. Sirve para ver lo extra que metes cuando te sobra.
export function ahorroReal(S, hoyF = hoy(), n = 6) {
  const cfg = S.settings.periodo ?? PERIODO_DEF, inicio = S.settings.inicio ?? hoyF;
  const pct = (a, i) => (i > 0 ? Math.round(a / i * 100) : null);
  const periodos = [];
  for (let q = periodo(hoyF, cfg); periodos.length < n && q.end >= inicio; q = periodoAnt(q, cfg)) {
    const r = ahorroPeriodo(S, q, q.end > hoyF ? hoyF : q.end);
    periodos.push({ q, ingreso: r.ingreso, apartado: r.apartado, metido: r.metido, retirado: r.retirado, pct: pct(r.apartado, r.ingreso), actual: q.end >= hoyF });
  }
  const conIngreso = periodos.filter(x => x.ingreso > 0);
  const ingreso = conIngreso.reduce((t, x) => t + x.ingreso, 0), apartado = conIngreso.reduce((t, x) => t + x.apartado, 0);
  return { periodos, ingreso, apartado, pct: pct(apartado, ingreso), n: conIngreso.length, meta: S.settings.savPct ?? 0 };
}
// Plan mensual: lo que entra y lo que necesitas al mes según lo programado y tus topes.
export function planMensual(S, hoyF = hoy()) {
  const cfg = S.settings.periodo ?? PERIODO_DEF, inicio = S.settings.inicio ?? hoyF;
  const grupoDe = id => byId(S.cats, id)?.grupo ?? 'esencial';
  // Plan mensual: promedio de los próximos 6 meses de lo programado (así entran bimestrales y pagos únicos).
  const hasta = addDays(hoyF, 182);
  // Los anuales se prorratean: lo que cae en el próximo año ÷ 12 (en 6 meses saldrían dobles o en cero).
  const en6 = x => x.freq === 'anual' ? ocurrencias(x, hoyF, addDays(hoyF, 364)).length * x.amount / 2 : ocurrencias(x, hoyF, hasta).length * x.amount;
  const alMes = f => Math.round(S.schedules.filter(x => !x.pausado && f(x)).reduce((t, x) => t + en6(x), 0) / 6);
  const incProg = alMes(x => x.kind === 'ingreso' && INCOME_RECURRENTE.includes(x.incomeType));
  const incReal = Object.entries(ingresoRecurrente(S, addDays(hoyF, -90) > inicio ? addDays(hoyF, -90) : inicio, hoyF)).filter(([k]) => INCOME_RECURRENTE.includes(k)).reduce((t, [, v]) => t + v, 0);
  const inc = incProg || incReal;
  const fijos = alMes(x => x.kind === 'gasto' && grupoDe(x.cat) === 'esencial');
  const variableProg = alMes(x => x.kind === 'gasto' && grupoDe(x.cat) !== 'esencial');
  const porMes = cfg.semana != null ? 52 / 12 : cfg.dias.length;
  const topesMes = Math.round(((S.settings.topes?.hormiga ?? 0) + (S.settings.topes?.salida ?? 0)) * porMes);
  const variable = Math.max(topesMes, variableProg); // lo programado de hormiga y salidas ya vive dentro de tus topes
  const pagosDeuda = alMes(x => x.kind === 'transfer' && esPasivo(cuenta(S, x.to)));
  return { inc, fijos, variable, pagosDeuda, gasto: fijos + variable + pagosDeuda };
}

// Fondo de emergencia: 6 meses de lo que necesitas al mes (fijos + hormiga y salidas + pagos de deudas) más 10%
// para imprevistos. Se compara contra tu patrimonio; no se guarda nada.
// Configurable en Más: `settings.emergencia = { meses, colchon }` (colchon en %). Sin configurar: 6 meses + 10%.
export const MESES_EMERGENCIA = 6, COLCHON_EMERGENCIA = 0.10;
export const cfgEmergencia = S => ({ meses: S.settings?.emergencia?.meses ?? MESES_EMERGENCIA, colchon: S.settings?.emergencia?.colchon ?? COLCHON_EMERGENCIA * 100 });
export function fondoEmergencia(S, hoyF = hoy()) {
  const { gasto } = planMensual(S, hoyF), { meses: nMeses, colchon } = cfgEmergencia(S);
  const meta = Math.round(gasto * nMeses * (1 + colchon / 100)), actual = patrimonio(S, hoyF);
  const falta = Math.max(0, meta - actual);
  return { mensual: gasto, meta, actual, falta, lograda: meta > 0 && falta === 0, nMeses, colchon,
    avance: meta > 0 ? Math.min(1, Math.max(0, actual / meta)) : 0, meses: gasto > 0 ? Math.max(0, actual) / gasto : 0 };
}

export function puntaje(S, hoyF = hoy()) {
  const cfg = S.settings.periodo ?? PERIODO_DEF, q = periodo(hoyF, cfg), inicio = S.settings.inicio ?? hoyF;
  const { inc, fijos, variable, pagosDeuda } = planMensual(S, hoyF);
  const parts = [], d = inc || 1;
  const $p = v => fmt(Math.round(v / 100) * 100); // en los textos, pesos cerrados
  const pct = v => Math.round(v * 100);

  // 1. Flujo libre (0–30) y penalización por déficit
  const fl = inc - fijos - variable - pagosDeuda;
  const p1 = inc && fl > 0 ? Math.min(30, Math.round(fl / d / 0.15 * 30)) : 0;
  const pen = inc && fl < 0 ? Math.min(15, Math.round(-fl / d * 30)) : 0;
  parts.push({ k: 'flujo', label: 'Flujo libre', pts: p1, max: 30,
    hint: !inc ? 'Programa tu salario en Más → Pagos programados para medir cuánto te sobra al mes.'
      : fl > 0 ? `Según lo programado te sobran ${$p(fl)} al mes (${pct(fl / d)}% de tu ingreso): ${$p(inc)} − fijos ${$p(fijos)} − hormiga y salidas ${$p(variable)} − deudas ${$p(pagosDeuda)}. Con 15% llegas a 30.`
        : `Lo programado supera tu ingreso por ${$p(-fl)} al mes: ${$p(inc)} − fijos ${$p(fijos)} − hormiga y salidas ${$p(variable)} − deudas ${$p(pagosDeuda)}. Baja gastos fijos, topes o deudas.` });

  // 2. Deuda vs ingreso anual (0–20)
  const deuda = S.accounts.filter(a => !a.archivada && esPasivo(a)).reduce((t, a) => t + Math.max(0, -saldo(S, a.id, hoyF)), 0);
  const dr = deuda / (d * 12);
  const p2 = !inc ? 0 : dr === 0 ? 20 : dr <= 0.2 ? 18 : dr <= 0.5 ? Math.round(10 + (0.5 - dr) / 0.3 * 8) : dr <= 1 ? Math.round(3 + (1 - dr) / 0.5 * 7) : 0;
  parts.push({ k: 'deuda', label: 'Deuda vs ingreso', pts: p2, max: 20,
    hint: !inc ? 'Falta tu ingreso programado para comparar.' : deuda === 0 ? 'Sin deudas: máximo.' : `Debes ${$p(deuda)} (${pct(dr)}% de tu ingreso anual). Abajo de 20% vale 18; sin deuda, 20.` });

  // 3. Ahorro · Págate primero (0–15): lo que de verdad apartaste, no lo que te propusiste
  const act = ahorroPeriodo(S, q, hoyF), ant = ahorroPeriodo(S, periodoAnt(q, cfg));
  const ref = act.meta > 0 ? act : ant, esAct = act.meta > 0;
  const avance = ref.meta > 0 ? Math.min(1, ref.apartado / ref.meta) : 0;
  const savP = Math.min(S.settings.savPct ?? 0, 20);
  const p3 = Math.round(savP / 20 * 10 * avance) + (ref.cumplido ? 5 : 0);
  parts.push({ k: 'ahorro', label: 'Ahorro (Págate primero)', pts: p3, max: 15,
    hint: !savP ? 'Fija tu porcentaje de Págate primero en Más para ganar hasta 15.'
      : ref.meta === 0 ? `Tu meta es ${S.settings.savPct}%, pero aún no hay salario registrado para medirla.`
        : `${esAct ? 'Este periodo' : 'El periodo pasado'} apartaste ${$p(ref.apartado)} de ${$p(ref.meta)} (${S.settings.savPct}% de tu salario, bono y aguinaldo).${ref.cumplido ? ' Meta cumplida (+5).' : ' Completa la meta para +5.'}${savP < 20 ? ' Con 20% de meta la base llega a 10.' : ''}` });

  // 4. Fondo de emergencia (0–15): los meses de tu gasto que configuraste (6 + 10% si no) = 15
  const em = fondoEmergencia(S, hoyF), pat = em.actual;
  const regla = `${em.nMeses} ${em.nMeses === 1 ? 'mes' : 'meses'}${em.colchon ? ` + ${em.colchon}%` : ''}`;
  const p4 = em.meta > 0 && pat > 0 ? Math.min(15, Math.round(pat / em.meta * 15)) : 0;
  parts.push({ k: 'patrimonio', label: 'Fondo de emergencia', pts: p4, max: 15,
    hint: !em.meta ? 'Programa tus gastos fijos en Más → Pagos programados para calcular tu fondo de emergencia.'
      : pat <= 0 ? `Tu patrimonio es ${$p(pat)}: en cero o negativo no suma. Tu fondo de emergencia es ${$p(em.meta)} (${regla} de ${$p(em.mensual)}).`
        : em.lograda ? `Tu patrimonio (${$p(pat)}) ya cubre tu fondo de emergencia de ${$p(em.meta)}: ${em.meses.toFixed(1)} meses de tu gasto.`
          : `Tu patrimonio (${$p(pat)}) cubre ${em.meses.toFixed(1)} meses de tu gasto (${$p(em.mensual)} al mes). Tu fondo de emergencia es ${$p(em.meta)} (${regla}); te faltan ${$p(em.falta)}.` });

  // 5. Constancia (0–10): periodos seguidos apartando tu ahorro + periodos seguidos conciliando
  const racha = ok => { let n = 0, x = ok(q) ? q : periodoAnt(q, cfg); while (n < 5 && x.end >= inicio && ok(x)) { n++; x = periodoAnt(x, cfg); } return n; };
  const rAhorro = racha(x => ahorroPeriodo(S, x, x.end > hoyF ? hoyF : x.end).cumplido);
  const rConc = racha(x => (S.recons ?? []).some(r => r.date >= x.start && r.date <= x.end));
  parts.push({ k: 'constancia', label: 'Constancia', pts: rAhorro + rConc, max: 10,
    hint: `Periodos seguidos cumpliendo tu ahorro: ${rAhorro} de 5. Periodos seguidos conciliando con tu banco: ${rConc} de 5.` });

  // 6. Ingreso pasivo (0–10): rendimientos, intereses o rentas registrados en los últimos 90 días
  const desde = addDays(hoyF, -90) > inicio ? addDays(hoyF, -90) : inicio;
  const mesesPas = Math.max(1, (Date.parse(hoyF) - Date.parse(desde)) / (864e5 * 30.4));
  const pas = Math.round(S.txs.filter(t => !t.hist && t.kind === 'ingreso' && t.incomeType === 'pasivo' && t.date >= desde && t.date <= hoyF).reduce((t, x) => t + x.amount, 0) / mesesPas);
  const p6 = pas > 0 ? 5 + Math.min(5, Math.round(pas / d * 100)) : 0;
  parts.push({ k: 'pasivo', label: 'Ingreso pasivo', pts: p6, max: 10,
    hint: pas > 0 ? `Tu dinero te genera ${$p(pas)} al mes (${(pas / d * 100).toFixed(1)}% de tu ingreso).` : 'Registra los intereses de tus cajitas o inversiones como ingreso tipo "Rendimientos, intereses o rentas" para sumar aquí.' });

  // 7. Metas de ahorro (0–10): abonar a una cajita con meta este periodo (+5) y metas logradas (+3 c/u, máx. 5)
  const conMeta = S.envelopes.filter(e => !e.archivada && e.meta?.monto > 0);
  const ids = new Set(conMeta.map(e => e.id));
  const abono = S.txs.some(t => t.kind === 'transfer' && ids.has(t.envTo) && enPeriodo(t, q, hoyF) === 'si');
  const logradas = conMeta.filter(e => saldoCajita(S, e.id, hoyF) >= e.meta.monto).length;
  const p7 = Math.min(10, (abono ? 5 : 0) + Math.min(5, logradas * 3));
  parts.push({ k: 'metas', label: 'Metas de ahorro', pts: p7, max: 10,
    hint: !conMeta.length ? 'Crea una cajita con meta en Cuentas y abónale cada periodo.' : `${abono ? 'Abonaste a una meta este periodo (+5).' : 'Abona a una cajita con meta este periodo para +5.'} ${logradas ? `Metas logradas: ${logradas}.` : 'Completa una meta para sumar más.'}` });

  const total = Math.min(100, Math.max(0, parts.reduce((t, x) => t + x.pts, 0) - pen));
  return { total, penalty: pen, parts, ingresoMensual: inc, flujo: fl };
}

// Camino a Padre Rico: cuatro niveles en orden (como un videojuego) y el ahorro sugerido para el nivel en curso.
// Todo se calcula; el nivel es cuántos escalones seguidos llevas cumplidos desde el primero.
export function camino(S, hoyF = hoy()) {
  const cfg = S.settings.periodo ?? PERIODO_DEF, porMes = cfg.semana != null ? 52 / 12 : cfg.dias.length;
  const p = puntaje(S, hoyF), em = fondoEmergencia(S, hoyF), m = avancePatrimonio(S, hoyF);
  const pasivo = p.parts.find(x => x.k === 'pasivo').pts > 0;
  const niveles = [
    { nombre: 'Control', que: 'Gastas menos de lo que ganas', hecho: p.ingresoMensual > 0 && p.flujo > 0 },
    { nombre: 'Fondo de emergencia', que: `${em.nMeses} ${em.nMeses === 1 ? 'mes' : 'meses'} de tu gasto${em.colchon ? ` + ${em.colchon}%` : ''} cubiertos`, hecho: em.lograda },
    { nombre: 'Tu dinero trabaja', que: 'Meta a largo plazo fijada, vas al día y ya recibes ingresos pasivos', hecho: !!m && (m.lograda || (!!m.fecha && m.alDia && !m.vencida)) && pasivo },
    { nombre: 'Padre Rico', que: 'Alcanzaste tu patrimonio a largo plazo', hecho: !!m && m.lograda },
  ];
  let nivel = 0;
  while (nivel < niveles.length && niveles[nivel].hecho) nivel++;
  // Ahorro sugerido por periodo: primero el fondo de emergencia; ya cubierto, lo que pide la meta a largo plazo.
  const alPeriodo = v => Math.round(v / porMes / 100) * 100;
  let sugerido = null;
  if (em.meta > 0 && !em.lograda) {
    const deFlujo = p.flujo > 0;
    const monto = alPeriodo(deFlujo ? p.flujo : p.ingresoMensual * (S.settings.savPct ?? 0) / 100);
    if (monto > 0) sugerido = { para: 'emergencia', monto, periodos: Math.ceil(em.falta / monto), deFlujo };
  } else if (m && !m.lograda && m.fecha && !m.vencida) sugerido = { para: 'largo', monto: m.porPeriodo, periodos: m.periodos, deFlujo: false };
  // A qué % de Págate primero equivale lo sugerido (sobre tu ingreso por periodo), para compararlo con el tuyo.
  const incPeriodo = p.ingresoMensual / porMes;
  if (sugerido) sugerido.pct = incPeriodo > 0 ? Math.round(sugerido.monto / incPeriodo * 100) : null;
  // Lo mismo para la meta a largo plazo, aunque el sugerido todavía sea el fondo de emergencia.
  const largoPct = m && !m.lograda && m.fecha && !m.vencida && incPeriodo > 0 ? Math.round(m.porPeriodo / incPeriodo * 100) : null;
  // Con TU Págate primero de hoy: cuánto apartas por periodo y en cuántos periodos llegarías a cada objetivo.
  const tuMonto = alPeriodo(p.ingresoMensual * (S.settings.savPct ?? 0) / 100);
  const enPeriodos = falta => (tuMonto > 0 && falta > 0 ? Math.ceil(falta / tuMonto) : null);
  const conTuPct = { monto: tuMonto, emergencia: em.meta > 0 ? enPeriodos(em.falta) : null, largo: m ? enPeriodos(m.falta) : null };
  return { nivel, niveles, sugerido, largoPct, conTuPct, siguiente: niveles[nivel] ?? null };
}

// Proyección de patrimonio: "si sigues así, en N meses estarás acá". Solo lectura; nada se guarda.
// - real: lo que de verdad subió (o bajó) tu patrimonio en tus últimos periodos COMPLETOS (hasta 6), sin contar
//   cambios de valor de mercado (mv) ni saldos iniciales. Se pasa a ritmo mensual.
// - plan: lo programado al mes (ingreso − gastos fijos − topes de hormiga y salidas). Pagar deudas no cambia el
//   patrimonio (baja lo que tienes y lo que debes por igual), por eso no se resta.
// - meta: dónde deberías ir con tu meta a largo plazo (línea recta de `desde` a su fecha).
export function proyeccionPatrimonio(S, hoyF = hoy(), meses = 12) {
  const cfg = S.settings.periodo ?? PERIODO_DEF, inicio = S.settings.inicio ?? hoyF;
  const porMes = cfg.semana != null ? 52 / 12 : cfg.dias.length;
  const actual = patrimonio(S, hoyF);
  const cambioP = q => {
    const ruido = S.txs.filter(t => !t.hist && t.date >= q.start && t.date <= q.end && (t.mv || t.kind === 'apertura'))
      .reduce((v, t) => v + (t.to ? t.amount : 0) - (t.from ? t.amount : 0), 0);
    const fx = difCambiaria(S, q.end) - difCambiaria(S, addDays(q.start, -1)); // el tipo de cambio no es ritmo de ahorro
    return patrimonio(S, q.end) - patrimonio(S, addDays(q.start, -1)) - ruido - fx;
  };
  const periodos = [];
  for (let q = periodoAnt(periodo(hoyF, cfg), cfg); periodos.length < 6 && q.start >= inicio; q = periodoAnt(q, cfg)) periodos.unshift({ q, cambio: cambioP(q) });
  const realMes = periodos.length ? Math.round(periodos.reduce((t, x) => t + x.cambio, 0) / periodos.length * porMes) : null;
  const pm = planMensual(S, hoyF), planMes = pm.inc ? pm.inc - pm.fijos - pm.variable : null;
  const m = avancePatrimonio(S, hoyF), em = fondoEmergencia(S, hoyF);
  const metaEn = f => (m && m.fecha ? (() => {
    const tot = Date.parse(m.fecha) - Date.parse(m.desde);
    return tot > 0 ? Math.round(m.base + (m.monto - m.base) * Math.min(1, Math.max(0, (Date.parse(f) - Date.parse(m.desde)) / tot))) : m.monto;
  })() : null);
  const [y, mo, d] = parts(hoyF);
  const enMeses = i => { const yy = y + Math.floor((mo - 1 + i) / 12), mm = (mo - 1 + i) % 12 + 1; return ymd(yy, mm, Math.min(d, lastDay(yy, mm))); };
  const puntos = Array.from({ length: meses + 1 }, (_, i) => ({ i, fecha: enMeses(i),
    real: realMes == null ? null : actual + realMes * i, plan: planMes == null ? null : actual + planMes * i, meta: metaEn(enMeses(i)) }));
  // En cuántos meses llegas a un monto a cierto ritmo (null si no llegas: ritmo ≤ 0).
  const llegas = (monto, ritmo) => (monto <= actual ? 0 : ritmo > 0 ? Math.ceil((monto - actual) / ritmo) : null);
  const metaMes = m && m.fecha && !m.lograda && !m.vencida ? Math.round(m.porPeriodo * porMes) : null;
  return {
    actual, realMes, planMes, periodos: periodos.length, puntos,
    emergencia: em.meta > 0 ? { meta: em.meta, real: realMes == null ? null : llegas(em.meta, realMes), plan: planMes == null ? null : llegas(em.meta, planMes) } : null,
    largo: m ? { nombre: m.nombre, monto: m.monto, fecha: m.fecha, metaMes, esperadoHoy: m.esperado ?? null,
      real: realMes == null ? null : llegas(m.monto, realMes), plan: planMes == null ? null : llegas(m.monto, planMes) } : null,
  };
}

// Movimientos del más reciente al más antiguo: por fecha y, el mismo día, por hora de registro (`creado`, ms).
// Los que no la tienen (anteriores a guardarla) van después, en el orden en que se agregaron a `S.txs`.
export function recientesPrimero(S, lista = S.txs) {
  const pos = new Map(S.txs.map((t, i) => [t.id, i]));
  return [...lista].sort((a, b) => b.date.localeCompare(a.date) || (b.creado ?? 0) - (a.creado ?? 0) || (pos.get(b.id) ?? 0) - (pos.get(a.id) ?? 0));
}

// ---------- sincronización: juntar cambios de dos dispositivos ----------
// Fusión a tres vías: `base` es la versión de la nube que este dispositivo vio por última vez.
// Cada elemento (por id) toma el lado que cambió; si los dos cambiaron lo mismo de forma distinta, es conflicto
// y la app pregunta como antes. La comparación ignora el orden de llaves (la nube las reordena) y los null.
const canon = v => Array.isArray(v) ? v.map(canon)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).filter(k => v[k] != null).sort().map(k => [k, canon(v[k])])) : v;
export const mismo = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const COLECCIONES = ['accounts', 'envelopes', 'txs', 'schedules', 'recons', 'cats', 'horas', 'tc'];
export function fusionar(base, local, remoto) {
  const conflictos = [], out = { ...remoto };
  const uno = (b, l, r, que) => {
    if (mismo(l, r) || mismo(l, b)) return r;
    if (mismo(r, b)) return l;
    conflictos.push(que); return r;
  };
  for (const k of COLECCIONES) {
    if (base?.[k] == null && local?.[k] == null && remoto?.[k] == null) continue;
    const B = new Map((base?.[k] ?? []).map(x => [x.id, x])), L = new Map((local?.[k] ?? []).map(x => [x.id, x]));
    const R = new Map((remoto?.[k] ?? []).map(x => [x.id, x]));
    const ids = [...R.keys(), ...[...L.keys()].filter(id => !R.has(id))];
    const res = [];
    for (const id of ids) {
      const b = B.get(id), l = L.get(id), r = R.get(id);
      if (l && r) res.push(uno(b, l, r, `${k}:${id}`));
      else if (l) { if (!b) res.push(l); else if (!mismo(l, b)) { conflictos.push(`${k}:${id}`); res.push(l); } } // nuevo aquí / borrado allá
      else if (r) { if (!b) res.push(r); else if (!mismo(r, b)) { conflictos.push(`${k}:${id}`); res.push(r); } } // nuevo allá / borrado aquí
    }
    out[k] = res;
  }
  for (const k of ['settings', 'plan']) out[k] = uno(base?.[k], local?.[k], remoto?.[k], k);
  if (!conflictos.length) {
    try { validarRespaldo(out); } catch (e) { conflictos.push('forma: ' + e.message); }
    const e = erroresSaldos(out); if (e.length) conflictos.push('saldos: ' + e[0]);
  }
  return { ok: !conflictos.length, S: out, conflictos };
}

// ---------- plan de acción importado (JSON padreRicoPlan) ----------
export function importarPlan(json) {
  const p = typeof json === 'string' ? JSON.parse(json) : json;
  if (p?.padreRicoPlan !== 1 || !Array.isArray(p.quincenas)) throw new Error('No es un bloque padreRicoPlan válido.');
  for (const q of p.quincenas) {
    if (!isDate(q.inicio) || !isDate(q.fin) || !Array.isArray(q.acciones)) throw new Error(`Quincena ${q.n} incompleta.`);
    for (const a of q.acciones) if (typeof a.t !== 'string') throw new Error(`Acción sin texto en quincena ${q.n}.`);
  }
  return {
    ...p,
    quincenas: p.quincenas.map(q => ({ ...q, acciones: q.acciones.map(a => ({ t: a.t, monto: Number.isFinite(a.monto) ? a.monto : null, done: !!a.done })) })),
  };
}

// ---------- respaldo ----------
export function validarRespaldo(S) {
  if (!S || S.v !== 1 || !Array.isArray(S.txs) || !Array.isArray(S.accounts)) throw new Error('El archivo no es un respaldo de Padre Rico v2.');
  for (const t of S.txs) {
    const e = erroresForma(S, t);
    if (e.length) throw new Error(`Movimiento ${t.date}: ${e[0]}`);
  }
  return S;
}
