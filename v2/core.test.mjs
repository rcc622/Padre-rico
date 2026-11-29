// Correr con: node --test v2/core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from './core.js';

const base = () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Débito', type: 'debito', saldoInicial: 500000, fecha: '2026-11-30' });
  S = C.agregarCuenta(S, { name: 'Nu', type: 'ahorro', saldoInicial: 977400, fecha: '2026-11-30' });
  S = C.agregarCuenta(S, { name: 'Kueski', type: 'deuda', fecha: '2026-11-30' });
  S = C.agregarCuenta(S, { name: 'Visa', type: 'tdc', saldoInicial: 782700, fecha: '2026-11-30', limit: 800000, corteDay: 30, dueDay: 10 });
  return S;
};
const id = (S, name) => S.accounts.find(a => a.name === name).id;

test('periodos: quincenal 15/30, 1/16, mensual y semanal', () => {
  const k = (f, cfg) => { const q = C.periodo(f, cfg); return [q.start, q.end]; };
  assert.deepEqual(k('2026-11-29'), ['2026-11-15', '2026-11-29']);
  assert.deepEqual(k('2026-11-30'), ['2026-11-30', '2026-12-14']);
  assert.deepEqual(k('2026-12-14'), ['2026-11-30', '2026-12-14']);
  assert.deepEqual(k('2027-01-31'), ['2027-01-30', '2027-02-14']);
  assert.deepEqual(k('2027-02-27'), ['2027-02-15', '2027-02-27']);
  assert.deepEqual(k('2027-02-28'), ['2027-02-28', '2027-03-14']);
  assert.deepEqual(k('2027-01-05'), ['2026-12-30', '2027-01-14']);
  assert.deepEqual(k('2027-02-20', { dias: [1, 16] }), ['2027-02-16', '2027-02-28']);
  assert.deepEqual(k('2027-03-01', { dias: [1, 16] }), ['2027-03-01', '2027-03-15']);
  assert.deepEqual(k('2026-12-31', { dias: [1] }), ['2026-12-01', '2026-12-31']);
  assert.deepEqual(k('2027-02-10', { dias: [31] }), ['2027-01-31', '2027-02-27']);
  assert.deepEqual(k('2026-11-29', { semana: 5 }), ['2026-11-27', '2026-12-03']); // viernes a jueves
  assert.deepEqual(k('2026-11-27', { semana: 5 }), ['2026-11-27', '2026-12-03']);
  // Sin huecos ni traslapes durante un año, en todas las configuraciones.
  for (const cfg of [{ dias: [15, 30] }, { dias: [1, 16] }, { dias: [1] }, { dias: [31] }, { dias: [10, 25] }, { semana: 1 }]) {
    let q = C.periodo('2026-11-15', cfg);
    for (let i = 0; i < 60; i++) { const s = C.periodoSig(q, cfg); assert.equal(s.start, C.addDays(q.end, 1)); assert.deepEqual(C.periodoAnt(s, cfg), q); q = s; }
  }
  assert.deepEqual(C.validarPeriodo({ dias: [30, 15, 15] }), { dias: [15, 30] });
  assert.throws(() => C.validarPeriodo({ dias: [0, 40] }), /días de pago/);
});

test('montos en centavos', () => {
  assert.equal(C.toCents('4,997.99'), 499799);
  assert.equal(C.toCents('$1,800'), 180000);
  assert.ok(Number.isNaN(C.toCents('abc')));
  assert.equal(C.fmt(-689000), '−$6,890');
  assert.equal(C.fmt(14786), '$147.86');
});

test('saldos iniciales: pasivos quedan en negativo y el patrimonio cuadra', () => {
  const S = base();
  assert.equal(C.saldo(S, id(S, 'Visa')), -782700);
  assert.equal(C.patrimonio(S), 500000 + 977400 - 782700);
});

test('débito y cajitas nunca quedan en negativo', () => {
  let S = base();
  assert.throws(() => C.agregar(S, { kind: 'gasto', from: id(S, 'Débito'), amount: 600000, cat: 'super', date: '2026-12-01' }), /quedaría/);
  S = C.agregarCajita(S, { name: 'Navidad', accountId: id(S, 'Nu') });
  const nav = S.envelopes[0].id;
  S = C.agregar(S, { kind: 'transfer', from: id(S, 'Nu'), to: id(S, 'Nu'), envTo: nav, amount: 100000, date: '2026-12-01' });
  assert.equal(C.saldoCajita(S, nav), 100000);
  assert.equal(C.saldoLibre(S, id(S, 'Nu')), 877400);
  assert.equal(C.saldo(S, id(S, 'Nu')), 977400, 'apartar a una cajita no mueve el saldo de la cuenta');
  assert.throws(() => C.agregar(S, { kind: 'gasto', from: id(S, 'Nu'), envFrom: nav, amount: 214500, cat: 'fiesta', date: '2026-12-02' }), /cajita Navidad/);
  // El caso Mejoravit de la app vieja: retirar más de lo que hay ya no se esconde como $0.
  assert.throws(() => C.borrarCajita(S, nav), /Vacía/);
});

test('MSI cancelado con reembolso: todo regresa a cero (caso RAM 2x8)', () => {
  let S = base();
  const deb = id(S, 'Débito'), kue = id(S, 'Kueski');
  S = C.compraMSI(S, { nombre: 'RAM 2x8', total: 359800, cuotas: 2, cuentaDeuda: kue, cuentaPago: deb, cat: 'otro', fechaCompra: '2026-12-01', primeraCuota: '2026-12-15', days: [15] });
  assert.equal(C.saldo(S, kue), -359800);
  const [p1] = C.pendientes(S, '2026-12-15', '2026-12-29');
  assert.equal(p1.monto, 179900);
  S = C.registrarProgramado(S, p1.prog, p1.fecha);
  assert.equal(C.saldo(S, deb), 500000 - 179900);
  const gasto = S.txs.find(t => t.kind === 'gasto');
  S = C.cancelarCompra(S, { gastoId: gasto.id, fecha: '2026-12-20' });
  assert.equal(C.saldo(S, kue), 179900, 'Kueski te debe la cuota pagada');
  assert.equal(C.pendientes(S, '2026-12-01', '2027-03-01').length, 0, 'ya no se esperan cuotas');
  // Kueski regresa 1,800 al banco (1 peso más): transferencia + ajuste visible.
  S = C.agregar(S, { kind: 'transfer', from: kue, to: deb, amount: 179900, date: '2026-12-22' });
  assert.equal(C.saldo(S, kue), 0);
  assert.equal(C.saldo(S, deb), 500000);
  const r1 = C.reporteQuincena(S, C.quincena('2026-12-01')), r2 = C.reporteQuincena(S, C.quincena('2026-12-20'));
  assert.equal(r1.porCat.otro + r2.porCat.otro, 0, 'compra y cancelación se anulan entre quincenas');
  assert.ok(r1.cuadra && r2.cuadra);
  assert.deepEqual(C.ingresoRecurrente(S, '2026-11-30', '2026-12-31'), {}, 'un reembolso no es ingreso');
});

test('la última cuota se sugiere exacta (4,997.99 en 2)', () => {
  let S = base();
  S = C.compraMSI(S, { nombre: 'RAM 2x16', total: 499799, cuotas: 2, cuentaDeuda: id(S, 'Kueski'), cuentaPago: id(S, 'Débito'), cat: 'otro', fechaCompra: '2026-11-30', primeraCuota: '2026-11-30', days: [30, 15] });
  let pend = C.pendientes(S, '2026-11-30', '2026-12-31');
  assert.deepEqual(pend.map(p => [p.fecha, p.monto]), [['2026-11-30', 249900], ['2026-12-15', 249900]]);
  S = C.registrarProgramado(S, pend[0].prog, pend[0].fecha);
  pend = C.pendientes(S, '2026-11-30', '2026-12-31');
  assert.deepEqual(pend.map(p => p.monto), [249899]);
  S = C.registrarProgramado(S, pend[0].prog, pend[0].fecha);
  assert.equal(C.saldo(S, id(S, 'Kueski')), 0);
  assert.equal(C.pendientes(S, '2026-11-30', '2027-06-30').length, 0);
});

test('conciliación: crea ajuste visible y bloquea editar el pasado', () => {
  let S = base();
  const deb = id(S, 'Débito');
  const g = C.agregar(S, { kind: 'gasto', from: deb, amount: 10000, cat: 'cafe', date: '2026-12-01' });
  const { S: S2, diferencia } = C.conciliar(g, deb, '2026-12-02', 480000);
  assert.equal(diferencia, -10000);
  assert.equal(C.saldo(S2, deb, '2026-12-02'), 480000);
  const cafe = S2.txs.find(t => t.cat === 'cafe');
  assert.throws(() => C.borrar(S2, cafe.id), /conciliada/);
  assert.throws(() => C.editar(S2, cafe.id, { amount: 5000 }), /conciliada/);
  assert.throws(() => C.agregar(S2, { kind: 'gasto', from: deb, amount: 100, cat: 'cafe', date: '2026-12-02' }), /conciliada/);
  // Corregir después del cierre sí se puede, y el cambio llega solo hasta hoy (no se atora en el pasado).
  const S3 = C.agregar(S2, { kind: 'ajuste', to: deb, amount: 80000, date: '2026-12-03', note: 'Depósito mal registrado en cajita' });
  assert.equal(C.saldo(S3, deb, '2026-12-20'), 560000);
  assert.ok(C.reporteQuincena(S3, C.quincena('2026-12-03')).cuadra);
});

test('tarjeta: corte, pago para no generar intereses y uso del límite', () => {
  let S = base();
  const visa = id(S, 'Visa'), deb = id(S, 'Débito');
  S = C.agregar(S, { kind: 'gasto', from: visa, amount: 5000, cat: 'gasolina', date: '2026-12-05' });
  let e = C.estadoTDC(S, visa, '2026-12-06');
  assert.equal(e.corte, '2026-11-30');
  assert.equal(e.limite, '2026-12-10');
  assert.equal(e.alCorte, 782700);
  assert.equal(e.deudaHoy, 787700);
  S = C.agregar(S, { kind: 'transfer', from: deb, to: visa, amount: 300000, date: '2026-12-07' });
  e = C.estadoTDC(S, visa, '2026-12-08');
  assert.equal(e.paraNoIntereses, 482700);
  assert.ok(C.chequeos(S).length === 0 || C.chequeos(S).every(a => !a.includes('Visa')));
});

test('el reporte de quincena siempre cuadra (500 movimientos al azar)', () => {
  let S = base();
  const deb = id(S, 'Débito'), nu = id(S, 'Nu'), visa = id(S, 'Visa'), kue = id(S, 'Kueski');
  S = C.agregarCuenta(S, { name: 'Viri', type: 'porCobrar', fecha: '2026-11-30' });
  const viri = id(S, 'Viri');
  let seed = 7; const rnd = n => (seed = (seed * 16807) % 2147483647) % n;
  let fecha = '2026-11-30';
  for (let i = 0; i < 500; i++) {
    if (rnd(3) === 0) fecha = C.addDays(fecha, 1);
    const amt = 100 + rnd(300000);
    const ops = [
      { kind: 'ingreso', to: deb, incomeType: 'horasExtra' },
      { kind: 'gasto', from: deb, cat: ['oxxo', 'super', 'salida', 'renta'][rnd(4)] },
      { kind: 'gasto', from: visa, cat: 'impulso' },
      { kind: 'transfer', from: deb, to: nu },
      { kind: 'transfer', from: nu, to: deb },
      { kind: 'transfer', from: deb, to: visa },
      { kind: 'transfer', from: kue, to: deb },
      { kind: 'transfer', from: deb, to: viri },
      { kind: 'reembolso', to: deb, cat: 'oxxo' },
    ];
    try { S = C.agregar(S, { ...ops[rnd(ops.length)], amount: amt, date: fecha }); } catch { /* saldo insuficiente: se rechaza, como debe */ }
  }
  let q = C.quincena('2026-11-30');
  let prevCierre = null;
  while (q.start <= fecha) {
    const r = C.reporteQuincena(S, q);
    assert.ok(r.cuadra, q.key);
    if (prevCierre !== null) assert.equal(r.inicio, prevCierre, `${q.key} arranca donde cerró la anterior`);
    prevCierre = r.cierre;
    q = C.quincenaSig(q);
  }
  assert.deepEqual(C.erroresSaldos(S), []);
});

test('programados: días 15 y 30 se ajustan en febrero; semanal; único', () => {
  const s = { id: 'x', freq: 'mensual', days: [30, 15], start: '2027-01-15', amount: 1 };
  assert.deepEqual(C.ocurrencias(s, '2027-01-01', '2027-03-31'),
    ['2027-01-15', '2027-01-30', '2027-02-15', '2027-02-28', '2027-03-15', '2027-03-30']);
  assert.deepEqual(C.ocurrencias({ id: 'y', freq: 'semanal', start: '2026-11-30', amount: 1 }, '2026-12-01', '2026-12-20'),
    ['2026-12-07', '2026-12-14']);
  assert.deepEqual(C.ocurrencias({ id: 'z', freq: 'mensual', days: [11], start: '2026-12-11', count: 3, amount: 1 }, '2026-01-01', '2027-12-31'),
    ['2026-12-11', '2027-01-11', '2027-02-11']);
  assert.deepEqual(C.ocurrencias({ id: 'u', freq: 'unico', start: '2027-01-03', amount: 1 }, '2026-12-30', '2027-01-14'), ['2027-01-03']);
});

test('pago programado duplicado se detecta', () => {
  let S = base();
  S = C.agregarProgramado(S, { name: 'Renta', kind: 'gasto', from: id(S, 'Débito'), cat: 'renta', amount: 450000, freq: 'mensual', days: [15], start: '2026-12-15' });
  const [p] = C.pendientes(S, '2026-12-15', '2026-12-29');
  S = C.registrarProgramado(S, p.prog, p.fecha);
  S = { ...S, txs: [...S.txs, { ...S.txs.at(-1), id: 'dup' }] };
  assert.ok(C.chequeos(S).some(a => a.includes('dos veces')));
});

test('ingreso recurrente excluye préstamos, cobranzas y reembolsos', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = C.agregarCuenta(S, { name: 'Viri', type: 'porCobrar', fecha: '2026-11-30' });
  S = C.agregar(S, { kind: 'ingreso', to: deb, incomeType: 'horasExtra', amount: 395600, date: '2026-12-01' });
  S = C.agregar(S, { kind: 'transfer', from: deb, to: id(S, 'Viri'), amount: 170000, date: '2026-12-02' });
  S = C.agregar(S, { kind: 'transfer', from: id(S, 'Viri'), to: deb, amount: 170000, date: '2026-12-05' });
  S = C.agregar(S, { kind: 'transfer', from: id(S, 'Kueski'), to: deb, amount: 400000, date: '2026-12-06' });
  S = C.agregar(S, { kind: 'reembolso', to: deb, amount: 11500, date: '2026-12-06' });
  assert.deepEqual(Object.keys(C.ingresoRecurrente(S, '2026-11-30', '2026-12-31')), ['horasExtra']);
  const r = C.reporteQuincena(S, C.quincena('2026-12-01'));
  assert.equal(r.lineas['Préstamo recibido'].entra, 400000);
  assert.equal(r.lineas['Te pagaron lo que prestaste'].entra, 170000);
});

test('importa el plan de acción con su avance', async () => {
  const fs = await import('node:fs');
  const ruta = new URL('../../padreRicoPlan.json', import.meta.url);
  if (!fs.existsSync(ruta)) return;
  const p = C.importarPlan(fs.readFileSync(ruta, 'utf8'));
  const acc = p.quincenas.flatMap(q => q.acciones);
  assert.equal(acc.length, 114);
  assert.equal(acc.filter(a => a.done).length, 44);
  assert.throws(() => C.importarPlan('{"x":1}'), /padreRicoPlan/);
});

test('historial importado no toca saldos', () => {
  let S = base();
  S = { ...S, txs: [...S.txs, { id: 'h1', kind: 'gasto', amount: 99999999, cat: 'oxxo', date: '2026-05-01', hist: true }] };
  assert.equal(C.saldo(S, id(S, 'Débito')), 500000);
  assert.deepEqual(C.erroresSaldos(S), []);
});

test('MSI con tarjeta: solo la cuota entra a cada corte', () => {
  let S = base();
  const visa = id(S, 'Visa');
  S = C.agregarCuenta(S, { name: 'Visa MSI', type: 'deuda', fecha: '2026-11-30' });
  const msi = id(S, 'Visa MSI');
  assert.throws(() => C.compraMSI(S, { nombre: 'CPU', total: 1200000, cuotas: 4, cuentaDeuda: visa, cuentaPago: id(S, 'Débito'), cat: 'otro', fechaCompra: '2026-12-01', primeraCuota: '2026-12-30' }), /Deuda/);
  S = C.compraMSI(S, { nombre: 'CPU', total: 1200000, cuotas: 4, cuentaDeuda: msi, cuentaPago: visa, cat: 'otro', fechaCompra: '2026-12-01', primeraCuota: '2026-12-30' });
  const [p] = C.pendientes(S, '2026-12-30', '2027-01-14');
  S = C.registrarProgramado(S, p.prog, p.fecha);
  assert.equal(C.saldo(S, visa), -782700 - 300000);
  assert.equal(C.saldo(S, msi), -900000);
  assert.equal(C.patrimonio(S), 500000 + 977400 - 782700 - 1200000);
  const e = C.estadoTDC(S, visa, '2026-12-31');
  assert.equal(e.corte, '2026-12-30');
  assert.equal(e.alCorte, 1082700);
  assert.equal(e.proxCorte, '2027-01-30');
  assert.equal(e.proxLimite, '2027-02-10');
});

test('cajita con dinero: no es gasto ni ingreso, y no puede apartar más de lo que hay', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = C.agregarCajita(S, { name: 'Renta', accountId: deb });
  const cj = S.envelopes[0].id;
  S = C.agregar(S, { kind: 'transfer', from: deb, to: deb, envTo: cj, amount: 450000, date: '2026-11-30' });
  const r = C.reporteQuincena(S, C.periodo('2026-11-30'));
  assert.deepEqual([r.entradas, r.salidas, r.cierre, r.cuadra], [0, 0, 500000, true]);
  assert.equal(C.saldoLibre(S, deb), 50000);
  assert.throws(() => C.agregar(S, { kind: 'transfer', from: deb, to: deb, envTo: cj, amount: 100000, date: '2026-12-01' }), /cajitas sumarían/);
  // Gastar del saldo libre más de lo libre también se rechaza: ese dinero ya está apartado.
  assert.throws(() => C.agregar(S, { kind: 'gasto', from: deb, amount: 60000, cat: 'super', date: '2026-12-01' }), /cajitas sumarían/);
  // Pagar la renta desde la cajita sí es un gasto, una sola vez.
  S = C.agregar(S, { kind: 'gasto', from: deb, envFrom: cj, amount: 450000, cat: 'renta', date: '2026-12-15' });
  const r2 = C.reporteQuincena(S, C.periodo('2026-12-15'));
  assert.deepEqual([r2.salidas, r2.cierre, C.saldoCajita(S, cj)], [450000, 50000, 0]);
});

test('varias tarjetas: cada una con su corte, su pago y su renglón', () => {
  let S = base();
  const deb = id(S, 'Débito'), visa = id(S, 'Visa');
  S = C.agregarCuenta(S, { name: 'Oro', type: 'tdc', saldoInicial: 100000, fecha: '2026-11-30', limit: 2000000, corteDay: 12, dueDay: 2 });
  const oro = id(S, 'Oro');
  S = C.agregar(S, { kind: 'gasto', from: oro, amount: 50000, cat: 'super', date: '2026-12-05' });
  S = C.agregar(S, { kind: 'gasto', from: visa, amount: 20000, cat: 'gasolina', date: '2026-12-05' });
  S = C.agregar(S, { kind: 'transfer', from: deb, to: oro, amount: 100000, date: '2026-12-06' });
  S = C.agregar(S, { kind: 'transfer', from: deb, to: visa, amount: 200000, date: '2026-12-07' });
  const eo = C.estadoTDC(S, oro, '2026-12-13'), ev = C.estadoTDC(S, visa, '2026-12-13');
  assert.deepEqual([eo.corte, eo.limite, eo.alCorte, eo.deudaHoy], ['2026-12-12', '2027-01-02', 50000, 50000]);
  assert.deepEqual([ev.corte, ev.limite, ev.paraNoIntereses, ev.deudaHoy], ['2026-11-30', '2026-12-10', 582700, 602700]);
  const r = C.reporteQuincena(S, C.periodo('2026-12-05'));
  assert.equal(r.lineas['Pago de tarjeta · Oro'].sale, 100000);
  assert.equal(r.lineas['Pago de tarjeta · Visa'].sale, 200000);
  assert.equal(r.credito, 70000);
  assert.ok(r.cuadra);
  // Pagar una tarjeta con otra (disposición) no toca el efectivo y no cambia lo que debes en total.
  const antes = C.patrimonio(S);
  S = C.agregar(S, { kind: 'transfer', from: oro, to: visa, amount: 30000, date: '2026-12-08' });
  assert.equal(C.patrimonio(S), antes);
  assert.equal(C.reporteQuincena(S, C.periodo('2026-12-05')).cierre, r.cierre);
});
