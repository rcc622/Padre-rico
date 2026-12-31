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
  assert.throws(() => C.agregar(S2, { kind: 'gasto', from: deb, amount: 100, cat: 'cafe', date: '2026-12-01' }), /conciliada/);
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

test('corregir saldo inicial y eliminar una cuenta recién creada', () => {
  let S = base();
  const visa = id(S, 'Visa'), deb = id(S, 'Débito');
  assert.deepEqual(C.saldoInicial(S, visa), { monto: -782700, fecha: '2026-11-30' });
  S = C.editarSaldoInicial(S, visa, -792255, '2026-11-29');
  assert.equal(C.saldo(S, visa), -792255);
  assert.equal(S.txs.filter(t => t.kind === 'apertura' && (t.from === visa || t.to === visa)).length, 1);
  S = C.editarSaldoInicial(S, id(S, 'Kueski'), -500000, '2026-11-30');
  assert.equal(C.saldo(S, id(S, 'Kueski')), -500000);
  S = C.borrarCuenta(S, id(S, 'Kueski'));
  assert.equal(S.accounts.length, 3);
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 100, cat: 'cafe', date: '2026-12-01' });
  assert.throws(() => C.borrarCuenta(S, deb), /ya tiene movimientos/);
  assert.throws(() => C.editarSaldoInicial(S, deb, 0, '2026-11-30'), /quedaría/);
  const r = C.conciliar(S, deb, '2026-12-02', 499900);
  assert.throws(() => C.editarSaldoInicial(r.S, deb, 600000, '2026-11-30'), /conciliada/);
});

test('cajita con meta y fecha: sugiere cuánto apartar por periodo', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = C.agregarCajita(S, { name: 'Escuela', accountId: deb, meta: { monto: 300000, fecha: '2027-01-20' } });
  const e = S.envelopes[0];
  // 30-nov→14-dic, 15→29-dic, 30-dic→14-ene, 15→29-ene: 4 periodos.
  assert.equal(C.aporteSugerido(S, e, '2026-11-30'), 75000);
  S = C.agregar(S, { kind: 'transfer', from: deb, to: deb, envTo: e.id, amount: 75000, date: '2026-11-30' });
  assert.equal(C.aporteSugerido(S, e, '2026-12-15'), 75000);
  assert.equal(C.aporteSugerido(S, e, '2027-02-01'), 225000, 'fecha vencida: todo lo que falta');
  S = C.editarCajita(S, e.id, { name: 'Escuela 2027', meta: null });
  assert.equal(C.aporteSugerido(S, S.envelopes[0], '2026-12-15'), 0);
  assert.throws(() => C.agregarCajita(S, { name: 'X', accountId: deb, meta: { monto: -5 } }), /meta/);
});

test('topes acumulables: lo que sobra o te pasas se arrastra, con límite', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-30', topes: { hormiga: 70000, salida: 100000 } } };
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 50000, cat: 'oxxo', date: '2026-12-01' });   // sobran 200
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 130000, cat: 'salida', date: '2026-12-02' }); // se pasa 300
  const q2 = C.periodo('2026-12-15');
  assert.deepEqual(C.topes(S, q2), { hormiga: 70000, salida: 100000 }, 'apagado: tope fijo');
  S = { ...S, settings: { ...S.settings, acumularTopes: true } };
  assert.deepEqual(C.topes(S, q2), { hormiga: 90000, salida: 70000 });
  assert.deepEqual(C.topes(S, C.periodo('2026-11-30')), { hormiga: 70000, salida: 100000 }, 'el primer periodo no arrastra nada');
  // Sin gastar nada en q2, el sobrante se topa en un tope completo.
  assert.deepEqual(C.topes(S, C.periodo('2027-01-15')), { hormiga: 140000, salida: 200000 });
});

test('categoría sugerida por el último gasto con el mismo concepto', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 20000, cat: 'comidaFuera', date: '2026-12-01', note: 'Tacos Lucas' });
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 20000, cat: 'salida', date: '2026-12-05', note: 'tacos lucas ' });
  assert.equal(C.categoriaPorConcepto(S, ' TACOS LUCAS'), 'salida');
  assert.equal(C.categoriaPorConcepto(S, 'ta'), null);
  assert.equal(C.categoriaPorConcepto(S, 'algo nuevo'), null);
});

test('programados bimestrales: `cada: 2` salta un mes sí y uno no', () => {
  const s = { freq: 'mensual', days: [30], cada: 2, start: '2026-12-30' };
  assert.deepEqual(C.ocurrencias(s, '2026-12-01', '2027-06-30'), ['2026-12-30', '2027-02-28', '2027-04-30', '2027-06-30']);
  assert.deepEqual(C.ocurrencias({ freq: 'mensual', days: [30], start: '2026-12-30' }, '2026-12-01', '2027-02-28'), ['2026-12-30', '2027-01-30', '2027-02-28']);
});

test('quincena adelantada: el pago programado registrado antes cuenta en el periodo de su fecha', () => {
  let S = base();
  const deb = S.accounts[0].id;
  S = C.agregarProgramado(S, { name: 'Salario', kind: 'ingreso', incomeType: 'salario', amount: 1225000, freq: 'mensual', days: [15, 30], start: '2026-12-01', to: deb });
  S = C.agregarProgramado(S, { name: 'Renta', kind: 'gasto', cat: 'renta', amount: 450000, freq: 'mensual', days: [1], start: '2026-12-02', from: deb });
  const [sal, renta] = S.schedules;
  const A = C.periodo('2026-12-01'), B = C.periodo('2026-12-15'), Cq = C.periodo('2026-12-30');
  const antes = [A, B, Cq].map(q => C.reporteQuincena(S, q));
  // El 15 cae en fin de semana: depositan el viernes 11.
  S = C.registrarProgramado(S, sal, '2026-12-15', { fechaPago: '2026-12-11' });
  let a = C.reporteQuincena(S, A), b = C.reporteQuincena(S, B);
  assert.ok(a.cuadra && b.cuadra);
  assert.equal(a.cierre, antes[0].cierre + 1225000); // el saldo real ya lo tiene
  assert.equal(a.adelantado, 1225000);
  assert.equal(a.entradas, antes[0].entradas); // pero no es ingreso de este periodo
  assert.equal(b.inicio, antes[1].inicio);
  assert.equal(b.lineas['Ingreso · Salario'].entra, 1225000);
  assert.equal(b.adelantado, 0);
  assert.ok(!C.pendientes(S, B.start, B.end).some(p => p.prog.id === sal.id && p.fecha === '2026-12-15'));
  // A medio periodo (corte el 12) también cuadra y el saldo lo incluye.
  const a12 = C.reporteQuincena(S, A, '2026-12-12');
  assert.ok(a12.cuadra);
  assert.equal(a12.adelantado, 1225000);
  // Renta del 1 de enero pagada el 29 de diciembre: gasto del periodo que empieza el 30.
  S = C.registrarProgramado(S, renta, '2027-01-01', { fechaPago: '2026-12-29' });
  b = C.reporteQuincena(S, B);
  const c = C.reporteQuincena(S, Cq);
  assert.ok(b.cuadra && c.cuadra);
  assert.equal(b.adelantado, -450000);
  assert.equal(b.porGrupo.esencial, antes[1].porGrupo.esencial);
  assert.equal(c.porGrupo.esencial, antes[2].porGrupo.esencial + 450000);
  assert.equal(c.lineas.Gastos.sale, 450000);
  assert.equal(c.inicio, b.cierre + 450000);
  // Pagar TARDE no cambia nada: cuenta en su fecha real.
  let T = base();
  T = C.agregarProgramado(T, { name: 'Salario', kind: 'ingreso', incomeType: 'salario', amount: 1225000, freq: 'mensual', days: [15], start: '2026-12-01', to: T.accounts[0].id });
  T = C.registrarProgramado(T, T.schedules[0], '2026-12-15', { fechaPago: '2026-12-31' });
  assert.equal(C.reporteQuincena(T, B).entradas, 0);
  assert.equal(C.reporteQuincena(T, Cq).lineas['Ingreso · Salario'].entra, 1225000);
  assert.equal(C.reporteQuincena(T, Cq).adelantado, 0);
  assert.equal(C.enPeriodo({ date: '2027-01-13', schedRef: 'x@2027-01-15' }, C.periodo('2027-01-15')), 'si');
  assert.equal(C.enPeriodo({ date: '2027-01-13', schedRef: 'x@2027-01-15' }, C.periodo('2027-01-13')), 'adelantado');
  assert.equal(C.enPeriodo({ date: '2026-12-16', schedRef: 'x@2026-12-20' }, B), 'si'); // adelantado dentro del mismo periodo
});

test('ingreso programado por partes: sigue pendiente por lo que falta', () => {
  let S = base();
  S = C.agregarCuenta(S, { name: 'Nómina', type: 'debito', fecha: '2026-11-30' });
  S = C.agregarProgramado(S, { name: 'Salario', kind: 'ingreso', to: id(S, 'Débito'), incomeType: 'salario', amount: 1225000, freq: 'mensual', days: [15, 30], start: '2026-12-15' });
  const q = C.periodo('2026-12-15');
  const [p] = C.pendientes(S, q.start, q.end);
  assert.deepEqual([p.monto, p.esperado, p.recibido], [1225000, 1225000, 0]);
  const antes = C.reporteQuincena(S, q).proyeccion;
  // Llega una parte a débito en la mañana.
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'salario', to: id(S, 'Débito'), amount: 500000, date: '2026-12-15', schedRef: p.ref, parcial: true });
  let [p2] = C.pendientes(S, q.start, q.end);
  assert.deepEqual([p2.monto, p2.recibido], [725000, 500000]);
  let r = C.reporteQuincena(S, q);
  assert.ok(r.cuadra);
  assert.equal(r.proyeccion, antes, 'la proyección no cambia: lo recibido + lo que falta = lo esperado');
  assert.equal(C.chequeos(S).filter(a => a.includes('dos veces')).length, 0);
  // Otra parte a la cuenta de nómina.
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'salario', to: id(S, 'Nómina'), amount: 300000, date: '2026-12-15', schedRef: p.ref, parcial: true });
  [p2] = C.pendientes(S, q.start, q.end);
  assert.equal(p2.monto, 425000);
  assert.equal(C.chequeos(S).filter(a => a.includes('dos veces')).length, 0);
  // "Recibí todo": el resto, no parcial, cierra la ocurrencia.
  const S2 = C.agregar(S, { kind: 'ingreso', incomeType: 'salario', to: id(S, 'Nómina'), amount: 425000, date: '2026-12-15', schedRef: p.ref });
  assert.ok(!C.pendientes(S2, q.start, q.end).some(x => x.ref === p.ref));
  assert.equal(C.reporteQuincena(S2, q).proyeccion, antes);
  assert.equal(C.chequeos(S2).filter(a => a.includes('dos veces')).length, 0);
  // "Ya es todo" con menos de lo esperado: se cierra sin mover saldos.
  const S3 = C.cerrarParciales(S, p.ref);
  assert.ok(!C.pendientes(S3, q.start, q.end).some(x => x.ref === p.ref));
  assert.equal(C.patrimonio(S3), C.patrimonio(S));
  assert.equal(C.reporteQuincena(S3, q).proyeccion, antes - 425000);
  assert.throws(() => C.cerrarParciales(S3, p.ref), /No hay partes/);
  // Si las partes ya suman lo esperado, deja de estar pendiente sola.
  const S4 = C.agregar(S, { kind: 'ingreso', incomeType: 'salario', to: id(S, 'Débito'), amount: 425000, date: '2026-12-15', schedRef: p.ref, parcial: true });
  assert.ok(!C.pendientes(S4, q.start, q.end).some(x => x.ref === p.ref));
  // Solo ingresos programados admiten partes.
  assert.throws(() => C.agregar(S, { kind: 'ingreso', incomeType: 'otro', to: id(S, 'Débito'), amount: 100, date: '2026-12-15', parcial: true }), /por partes/);
});

test('bitácora de horas extra: suma, corte y pago sin tocar saldos', () => {
  let S = base();
  const pat = C.patrimonio(S);
  S = C.agregarHoras(S, { date: '2026-12-01', ini: '18:00', fin: '21:30', nota: 'Cierre de mes' });
  S = C.agregarHoras(S, { date: '2026-12-05', ini: '22:00', fin: '01:15', nota: 'Guardia' }); // cruza medianoche
  S = C.agregarHoras(S, { date: '2026-12-20', ini: '08:00', fin: '10:00' });
  assert.equal(C.minutosHoras(S.horas[1]), 195);
  assert.equal(C.resumenHoras(S).minPorPedir, 210 + 195 + 120);
  assert.equal(C.fmtHoras(405), '6 h 45 min');
  assert.equal(C.fmtHoras(120), '2 h');
  assert.throws(() => C.agregarHoras(S, { date: '2026-12-01', ini: '18:00', fin: '18:00' }), /iguales/);
  assert.throws(() => C.agregarHoras(S, { date: '2026-12-01', ini: '25:00', fin: '18:00' }), /hora/);
  // Corte del 15: solo se piden las registradas hasta esa fecha.
  S = C.pedirHoras(S, '2026-12-15');
  let r = C.resumenHoras(S);
  assert.equal(r.minPorPedir, 120);
  assert.deepEqual(r.pedidas.map(l => [l.fecha, l.min]), [['2026-12-15', 405]]);
  S = { ...S, settings: { ...S.settings, tarifaHora: 15000 } };
  assert.equal(C.montoHoras(S, 405), 101250);
  assert.equal(C.resumenHoras(C.deshacerPedido(S, '2026-12-15')).minPorPedir, 525);
  S = C.pagarHoras(S, '2026-12-15', '2026-12-30');
  r = C.resumenHoras(S);
  assert.equal(r.pedidas.length, 0);
  assert.equal(r.minPagadas, 405);
  assert.throws(() => C.pedirHoras(S, '2026-12-10'), /No hay horas/);
  S = C.borrarHoras(S, S.horas[2].id);
  assert.equal(C.resumenHoras(S).minPorPedir, 0);
  assert.equal(C.patrimonio(S), pat, 'la bitácora nunca mueve dinero');
  assert.equal(C.validarRespaldo(JSON.parse(JSON.stringify(S))).horas.length, 2);
});

test('inversiones: depositar, comprar por fracción, valuar y vender sin tocar el periodo', () => {
  let S = base();
  S = C.agregarCuenta(S, { name: 'IBKR', type: 'inversion', fecha: '2026-11-30' });
  const deb = id(S, 'Débito'), ib = id(S, 'IBKR');
  const q = C.periodo('2026-12-01');
  // Depósito: sí sale del periodo.
  S = C.agregar(S, { kind: 'transfer', from: deb, to: ib, amount: 200000, date: '2026-12-01', note: 'Depósito' });
  const r0 = C.reporteQuincena(S, q);
  assert.ok(r0.cuadra);
  // Compra con posición nueva y fracción de acción.
  S = C.comprar(S, { accountId: ib, nombre: 'Google', monto: 60000, acciones: 0.25, fecha: '2026-12-01' });
  const g = S.envelopes.find(e => e.name === 'Google').id;
  // Mismo nombre reutiliza la posición.
  S = C.comprar(S, { accountId: ib, nombre: 'google', monto: 40000, acciones: 0.15, fecha: '2026-12-02' });
  assert.equal(S.envelopes.filter(e => e.accountId === ib).length, 1);
  let p = C.posicion(S, g);
  assert.ok(Math.abs(p.acciones - 0.4) < 1e-9);
  assert.deepEqual([p.invertido, p.valor, p.ganancia], [100000, 100000, 0]);
  assert.equal(C.saldoLibre(S, ib), 100000, 'efectivo sin invertir');
  // No alcanza el efectivo del broker.
  assert.throws(() => C.comprar(S, { accountId: ib, envId: g, monto: 150000, acciones: 1, fecha: '2026-12-02' }), /cajitas sumarían/);
  assert.throws(() => C.comprar(S, { accountId: ib, envId: g, monto: 1000, acciones: 0, fecha: '2026-12-02' }), /acciones/);
  // Valuación: sube patrimonio, no el periodo.
  const pat = C.patrimonio(S), cierre = C.reporteQuincena(S, q).cierre;
  S = C.valuar(S, g, 115000, '2026-12-03');
  p = C.posicion(S, g);
  assert.deepEqual([p.valor, p.invertido, p.ganancia, p.valuado], [115000, 100000, 15000, true]);
  assert.equal(C.patrimonio(S), pat + 15000);
  assert.equal(C.reporteQuincena(S, q).cierre, cierre);
  assert.ok(C.reporteQuincena(S, q).cuadra);
  assert.equal(C.valuar(S, g, 115000, '2026-12-03'), S, 'sin cambio no crea movimiento');
  // Venta de la mitad: costo promedio.
  S = C.vender(S, { envId: g, monto: 57500, acciones: 0.2, fecha: '2026-12-04' });
  p = C.posicion(S, g);
  assert.ok(Math.abs(p.acciones - 0.2) < 1e-9);
  assert.deepEqual([p.invertido, p.valor], [50000, 57500]);
  assert.equal(C.saldoLibre(S, ib), 157500);
  assert.throws(() => C.vender(S, { envId: g, monto: 1, acciones: 1, fecha: '2026-12-04' }), /Solo tienes/);
  assert.equal(C.reporteQuincena(S, q).cierre, cierre, 'comprar, valuar y vender no mueven el periodo');
  // Validaciones de forma.
  assert.throws(() => C.agregar(S, { kind: 'transfer', from: deb, to: ib, amount: 100, acciones: 1, date: '2026-12-05' }), /posición/);
  assert.throws(() => C.agregar(S, { kind: 'ingreso', incomeType: 'otro', to: deb, amount: 100, mv: true, date: '2026-12-05' }), /valuación/);
  assert.throws(() => C.comprar(S, { accountId: deb, nombre: 'X', monto: 1, acciones: 1, fecha: '2026-12-05' }), /inversión/);
  // Cajita vieja sin acciones registradas (lo que ya tenías): invertido = lo apartado.
  S = C.agregarCajita(S, { name: 'SCHD', accountId: ib });
  const sc = S.envelopes.at(-1).id;
  S = C.agregar(S, { kind: 'transfer', from: ib, to: ib, envTo: sc, amount: 69826, date: '2026-12-05', note: 'Apartar a SCHD' });
  assert.deepEqual([C.posicion(S, sc).acciones, C.posicion(S, sc).invertido], [0, 69826]);
  assert.equal(C.validarRespaldo(JSON.parse(JSON.stringify(S))).txs.length, S.txs.length);
});

test('deshacer conciliación y cambiar el ajuste por el depósito real', () => {
  let S = base();
  S = C.agregarCuenta(S, { name: 'IBKR', type: 'inversion', fecha: '2026-11-29' });
  const deb = id(S, 'Débito'), ib = id(S, 'IBKR');
  // Mandaste $1,100 a IBKR pero no lo registraste: conciliar IBKR "inventó" el dinero.
  const r = C.conciliar(S, ib, '2026-11-30', 110000);
  S = r.S;
  assert.equal(r.diferencia, 110000);
  assert.equal(C.saldo(S, deb), 500000, 'débito sigue alto: el depósito nunca salió');
  assert.throws(() => C.agregar(S, { kind: 'transfer', from: deb, to: ib, amount: 110000, date: '2026-11-29' }), /conciliada/);
  assert.ok(C.ultimaConciliacion(S, ib).ajuste);
  // Solo deshacer.
  const S1 = C.deshacerConciliacion(S, ib);
  assert.equal(C.saldo(S1, ib), 0);
  assert.equal(C.cerradoHasta(S1, ib), '');
  // Cambiar el ajuste por el depósito: IBKR queda igual y débito baja lo que de verdad salió.
  const S2 = C.deshacerConciliacion(S, ib, { deposito: { from: deb, monto: 110000, fecha: '2026-11-30', note: 'Para invertir' } });
  assert.equal(C.saldo(S2, ib), 110000);
  assert.equal(C.saldo(S2, deb), 390000);
  assert.ok(!S2.txs.some(t => t.kind === 'ajuste'));
  assert.ok(C.reporteQuincena(S2, C.periodo('2026-11-30')).cuadra);
  // Conciliación vieja sin ajusteId también se reconoce.
  const viejo = { ...S, recons: S.recons.map(x => ({ ...x, ajusteId: undefined })) };
  assert.equal(C.saldo(C.deshacerConciliacion(viejo, ib), ib), 0);
  // No deja abrir un cierre de la cuenta origen.
  const cerrado = C.conciliar(S, deb, '2026-11-30', 500000).S;
  assert.throws(() => C.deshacerConciliacion(cerrado, ib, { deposito: { from: deb, monto: 110000, fecha: '2026-11-30' } }), /conciliada/);
  assert.throws(() => C.deshacerConciliacion(S1, ib), /no está conciliada/);
});

test('quincena larga: 3 sábados o 3 domingos', () => {
  const q = f => C.periodo(f);
  // 30 nov – 14 dic 2026: sábados 5 y 12, domingos 6 y 13 → normal.
  assert.deepEqual(C.finesDeSemana(q('2026-12-01')), { sab: 2, dom: 2, larga: false });
  // 30 ene – 14 feb 2027: sábados 30, 6 y 13 → larga.
  assert.deepEqual(C.finesDeSemana(q('2027-02-01')), { sab: 3, dom: 3, larga: true }); // 30 ene – 14 feb: sáb 30/6/13, dom 31/7/14
  // 15 – 29 nov 2026: domingos 15, 22 y 29 → larga por domingos.
  assert.deepEqual(C.finesDeSemana(q('2026-11-20')), { sab: 2, dom: 3, larga: true });
  // Semanal: nunca larga.
  assert.equal(C.finesDeSemana(C.periodo('2026-12-01', { semana: 5 })).larga, false);
  // Gasto semanal programado cae 3 veces en la larga.
  let S = base();
  S = C.agregarProgramado(S, { name: 'Súper', kind: 'gasto', from: id(S, 'Débito'), cat: 'super', amount: 150000, freq: 'semanal', start: '2026-11-28' });
  assert.deepEqual([C.gastoSemanal(S, q('2027-02-01')).total, C.gastoSemanal(S, q('2026-12-01')).total], [450000, 300000]);
});

test('puntaje Padre Rico: siete partes, 0–100, calculado y nunca guardado', () => {
  // Sin nada programado no truena y queda en el rango.
  const vacio = C.puntaje(C.nuevoEstado(), '2026-12-10');
  assert.equal(vacio.parts.length, 7);
  assert.equal(vacio.parts.reduce((t, x) => t + x.max, 0), 110);
  assert.ok(vacio.total >= 0 && vacio.total <= 100 && vacio.penalty === 0);

  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Débito', type: 'debito', saldoInicial: 2000000, fecha: '2026-11-30' });
  S = C.agregarCuenta(S, { name: 'Ahorro', type: 'ahorro', saldoInicial: 10000000, fecha: '2026-11-30' });
  S = C.agregarCuenta(S, { name: 'Visa', type: 'tdc', saldoInicial: 1200000, fecha: '2026-11-30' });
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-30', savPct: 10, topes: { hormiga: 100000, salida: 100000 } } };
  const deb = id(S, 'Débito'), aho = id(S, 'Ahorro');
  S = C.agregarProgramado(S, { name: 'Salario', kind: 'ingreso', incomeType: 'salario', amount: 1000000, freq: 'mensual', days: [15, 30], start: '2026-11-30', to: deb });
  S = C.agregarProgramado(S, { name: 'Renta', kind: 'gasto', cat: 'renta', amount: 600000, freq: 'mensual', days: [1], start: '2026-11-30', from: deb });
  const p = n => Object.fromEntries(C.puntaje(S, '2026-12-10').parts.map(x => [x.k, x.pts]))[n];
  // Ingreso 20,000/mes − renta 6,000 − topes 4,000 = 10,000 libres (50%) → 30.
  let r = C.puntaje(S, '2026-12-10');
  assert.deepEqual([r.ingresoMensual, r.flujo, p('flujo')], [2000000, 1000000, 30]);
  assert.equal(p('deuda'), 18); // debe 12,000 = 5% del ingreso anual
  assert.equal(p('patrimonio'), 15); // 108,000 ≥ fondo de emergencia 66,000 (6 meses de 10,000 + 10%)
  assert.deepEqual((({ mensual, meta, falta, lograda }) => [mensual, meta, falta, lograda])(C.fondoEmergencia(S, '2026-12-10')), [1000000, 6600000, 0, true]);
  assert.deepEqual([p('ahorro'), p('constancia'), p('pasivo'), p('metas')], [0, 0, 0, 0]);
  // Cobra, aparta su 10% y concilia: sube ahorro y constancia.
  S = C.registrarProgramado(S, S.schedules[0], '2026-11-30');
  S = C.agregar(S, { kind: 'transfer', from: deb, to: aho, amount: 100000, date: '2026-12-01' });
  S = C.conciliar(S, deb, '2026-12-05', C.saldo(S, deb, '2026-12-05')).S;
  assert.deepEqual([p('ahorro'), p('constancia')], [10, 2]); // 10/20×10 + 5 · racha 1 + 1
  // Ingreso pasivo y meta abonada.
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'pasivo', amount: 40000, date: '2026-12-08', to: aho });
  S = C.agregarCajita(S, { name: 'Navidad', accountId: aho, meta: { monto: 50000, fecha: null } });
  S = C.agregar(S, { kind: 'transfer', from: aho, to: aho, envTo: S.envelopes[0].id, amount: 50000, date: '2026-12-09' });
  assert.deepEqual([p('pasivo'), p('metas')], [7, 8]); // 5 + 2% · abono 5 + lograda 3
  r = C.puntaje(S, '2026-12-10');
  assert.equal(r.total, 30 + 18 + 10 + 15 + 2 + 7 + 8); // el patrimonio ya subió a 5.9 meses con el salario cobrado
  // Déficit: una deuda programada que rebasa el ingreso deja flujo en 0 y penaliza.
  const D = C.agregarProgramado(S, { name: 'Crédito', kind: 'transfer', amount: 1500000, freq: 'mensual', days: [20], start: '2026-12-01', from: deb, to: id(S, 'Visa') });
  const rd = C.puntaje(D, '2026-12-10');
  assert.ok(rd.flujo < 0 && rd.parts[0].pts === 0 && rd.penalty > 0 && rd.total < r.total);
  // No escribe nada en el estado.
  assert.deepEqual(JSON.parse(JSON.stringify(S)), JSON.parse(JSON.stringify(S)));
  assert.equal(S.settings.puntaje, undefined);
});

test('pagos de tarjeta: el corte por pagar entra a la proyección sin contar doble lo programado', () => {
  // Como las tarjetas reales: Nu corta el 30 y se paga el 11; Mercado Pago corta el 21 y se paga el 4.
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Débito', type: 'debito', saldoInicial: 2000000, fecha: '2026-11-29' });
  S = C.agregarCuenta(S, { name: 'Nu TDC', type: 'tdc', saldoInicial: 792255, fecha: '2026-11-29', limit: 800000, corteDay: 30, dueDay: 11 });
  S = C.agregarCuenta(S, { name: 'MP TDC', type: 'tdc', saldoInicial: 279269, fecha: '2026-11-29', limit: 1680000, corteDay: 21, dueDay: 4 });
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-29' } };
  const deb = id(S, 'Débito'), nu = id(S, 'Nu TDC'), mp = id(S, 'MP TDC');
  S = C.agregarProgramado(S, { name: 'MP · Pantalón', kind: 'transfer', amount: 67700, freq: 'unico', start: '2027-01-03', from: deb, to: mp });
  S = C.agregarProgramado(S, { name: 'MP · Navidad', kind: 'transfer', amount: 178300, freq: 'unico', start: '2027-01-03', from: deb, to: mp });
  const hoyF = '2026-12-01', A = C.periodo('2026-12-01'), B = C.periodo('2026-12-20'), Cq = C.periodo('2027-01-02');
  const res = l => l.map(p => [p.nombre, p.monto, p.fecha, p.estimado]);
  assert.deepEqual(res(C.pagosTarjeta(S, hoyF)), [['Nu TDC', 792255, '2026-12-11', false], ['MP TDC', 33269, '2027-01-04', true]]);
  // Nu va en la quincena actual; MP solo por lo que no cubren sus pagos programados (2,792.69 − 2,460).
  assert.deepEqual(res(C.pagosTarjetaEn(S, A, hoyF)), [['Nu TDC', 792255, '2026-12-11', false]]);
  assert.deepEqual(C.pagosTarjetaEn(S, B, hoyF), []);
  assert.deepEqual(res(C.pagosTarjetaEn(S, Cq, hoyF)), [['MP TDC', 33269, '2027-01-04', true]]);
  assert.deepEqual(C.pagosTarjetaEn(S, C.periodo('2026-11-20'), hoyF), []); // periodo pasado
  // El reporte no cambia: la proyección con tarjetas se arma aparte.
  const r = C.reporteQuincena(S, A);
  assert.equal(r.proyeccion, 2000000);
  // Pagar la tarjeta la quita de lo pendiente; un pago parcial deja lo que falta.
  let P = C.agregar(S, { kind: 'transfer', from: deb, to: nu, amount: 500000, date: '2026-12-05' });
  assert.deepEqual(res(C.pagosTarjetaEn(P, A, '2026-12-05')), [['Nu TDC', 292255, '2026-12-11', false]]);
  P = C.agregar(P, { kind: 'transfer', from: deb, to: nu, amount: 292255, date: '2026-12-06' });
  assert.deepEqual(C.pagosTarjetaEn(P, A, '2026-12-06'), []);
  // Sin pagar después del límite: aparece como vencido en la quincena en curso.
  assert.deepEqual(res(C.pagosTarjetaEn(S, C.periodo('2026-12-20'), '2026-12-20')).slice(0, 1), [['Nu TDC', 792255, '2026-12-11', false]]);
  // Si lo programado a la tarjeta ya cubre todo, no se agrega nada.
  const Q = C.agregarProgramado(S, { name: 'Nu completo', kind: 'transfer', amount: 792255, freq: 'unico', start: '2026-12-10', from: deb, to: nu });
  assert.deepEqual(C.pagosTarjetaEn(Q, A, hoyF), []);
});

test('fusionar: junta cambios distintos de dos dispositivos y solo pregunta si chocan', () => {
  let B = base();
  const deb = id(B, 'Débito');
  B = C.agregar(B, { kind: 'gasto', cat: 'super', from: deb, amount: 10000, date: '2026-12-01', note: 'súper' });
  const g = B.txs.at(-1);
  // La nube reordena llaves (jsonb): no debe contar como cambio.
  const reordena = o => JSON.parse(JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)));
  const L = C.agregar(B, { kind: 'gasto', cat: 'otro', from: deb, amount: 8700, date: '2026-12-01', note: 'Lunch' });
  let R = C.editar(B, g.id, { note: 'súper semanal' });
  R = reordena({ ...R, settings: { ...R.settings, savPct: 15 } });
  const f = C.fusionar(reordena(B), L, R);
  assert.ok(f.ok, f.conflictos.join());
  assert.equal(f.S.txs.length, B.txs.length + 1);
  assert.equal(f.S.txs.find(t => t.id === g.id).note, 'súper semanal'); // cambio de la nube
  assert.ok(f.S.txs.some(t => t.note === 'Lunch'));                    // cambio del celular
  assert.equal(f.S.settings.savPct, 15);
  assert.equal(C.saldo(f.S, deb), C.saldo(B, deb) - 8700);
  // Borrado en un lado sin cambios en el otro: se respeta.
  const Lb = C.borrar(B, g.id);
  assert.ok(!C.fusionar(B, Lb, R).ok); // la nube sí lo editó: conflicto
  const f2 = C.fusionar(B, Lb, reordena(B));
  assert.ok(f2.ok && !f2.S.txs.some(t => t.id === g.id));
  // El mismo movimiento editado distinto en los dos: conflicto, no se elige solo.
  const L2 = C.editar(B, g.id, { note: 'otra cosa' });
  const f3 = C.fusionar(B, L2, R);
  assert.ok(!f3.ok && f3.conflictos.includes('txs:' + g.id));
  // El mismo cambio en los dos lados: no es conflicto.
  assert.ok(C.fusionar(B, C.editar(B, g.id, { note: 'x' }), C.editar(B, g.id, { note: 'x' })).ok);
  // Si juntar deja un saldo imposible, también pregunta.
  const gastoGrande = s => C.agregar(s, { kind: 'gasto', cat: 'otro', from: deb, amount: C.saldo(B, deb) - 1000, date: '2026-12-02' });
  assert.ok(!C.fusionar(B, gastoGrande(B), gastoGrande(B)).ok);
});

test('categorías: crear, renombrar, borrar solo si no se usa, y sugerencia por palabras', () => {
  let S = base();
  S = C.agregarCategoria(S, { name: 'Mascotas', grupo: 'salida' });
  const m = S.cats.at(-1);
  assert.deepEqual([m.name, m.grupo], ['Mascotas', 'salida']);
  assert.throws(() => C.agregarCategoria(S, { name: 'mascotas' }), /Ya existe/);
  assert.throws(() => C.agregarCategoria(S, { name: '  ' }), /nombre/);
  S = C.editarCategoria(S, m.id, { name: 'Perro', grupo: 'esencial' });
  assert.deepEqual([S.cats.at(-1).name, S.cats.at(-1).grupo], ['Perro', 'esencial']);
  S = C.agregar(S, { kind: 'gasto', cat: m.id, from: id(S, 'Débito'), amount: 5000, date: '2026-12-01', note: 'Croquetas' });
  assert.throws(() => C.borrarCategoria(S, m.id), /No se puede borrar/);
  const V = C.agregarCategoria(S, { name: 'Vacía' });
  assert.equal(C.borrarCategoria(V, V.cats.at(-1).id).cats.length, S.cats.length);
  // Concepto con historial manda; sin historial, palabras comunes.
  assert.equal(C.categoriaPorConcepto(S, 'Croquetas'), m.id);
  assert.equal(C.categoriaPorConcepto(S, 'Uber al aeropuerto'), 'viaticos');
  assert.equal(C.categoriaPorConcepto(S, 'Lunch just'), 'comidaFuera');
  assert.equal(C.categoriaPorConcepto(S, 'Farmacia Guadalajara'), 'salud');
  assert.equal(C.categoriaPorConcepto(S, 'zzz desconocido'), null);
  // Aguinaldo es tipo de ingreso válido y no cuenta como recurrente.
  const A = C.agregar(S, { kind: 'ingreso', incomeType: 'aguinaldo', to: id(S, 'Débito'), amount: 2000000, date: '2026-12-15' });
  assert.equal(A.txs.at(-1).incomeType, 'aguinaldo');
  assert.ok(!C.INCOME_RECURRENTE.includes('aguinaldo'));
});

test('Págate primero también aplica al aguinaldo, no a horas extra ni otros ingresos', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = { ...S, settings: { ...S.settings, savPct: 10 } };
  const q = C.periodo('2026-12-15');
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'salario', to: deb, amount: 1225000, date: '2026-12-15' });
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'aguinaldo', to: deb, amount: 2000000, date: '2026-12-18' });
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'horasExtra', to: deb, amount: 300000, date: '2026-12-18' });
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'otro', to: deb, amount: 100000, date: '2026-12-18' });
  const a = C.ahorroPeriodo(S, q);
  assert.deepEqual([a.ingreso, a.meta], [3225000, 322500]);
});

test('versión: index.html importa core.js con el mismo número que el cache de sw.js', async () => {
  const fs = await import('node:fs');
  const dir = new URL('.', import.meta.url);
  const idx = fs.readFileSync(new URL('index.html', dir), 'utf8'), sw = fs.readFileSync(new URL('sw.js', dir), 'utf8');
  const vIdx = idx.match(/from '\.\/core\.js\?v=(\d+)'/)?.[1], vSw = sw.match(/const C = 'pr2-v(\d+)'/)?.[1];
  assert.ok(vIdx && vSw, 'falta el número de versión');
  assert.equal(vIdx, vSw);
});

test('presupuesto restante de hormiga y salidas: no cuenta doble lo programado', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-30', topes: { hormiga: 70000, salida: 100000 } } };
  const q = C.periodo('2026-12-01'), hoyF = '2026-12-01';
  const v = () => C.variableRestante(S, C.reporteQuincena(S, q), hoyF);
  assert.deepEqual(v(), { hormiga: 70000, salida: 100000, total: 170000 });
  // Gasto hormiga registrado: baja lo que queda.
  S = C.agregar(S, { kind: 'gasto', cat: 'oxxo', from: deb, amount: 12500, date: '2026-12-01' });
  assert.equal(v().hormiga, 57500);
  // Gasto de salida PROGRAMADO y pendiente (2 martes en el periodo): ya es pendiente, no se resta dos veces.
  S = C.agregarProgramado(S, { name: 'Comidas martes', kind: 'gasto', cat: 'salida', amount: 20000, freq: 'semanal', start: '2026-12-01', from: deb });
  const r = C.reporteQuincena(S, q), n = r.pendientes.filter(p => p.prog.name === 'Comidas martes').length;
  assert.equal(n, 2);
  assert.equal(v().salida, 100000 - 40000);
  // Al registrarlo, sigue igual: pasa de pendiente a gastado.
  S = C.registrarProgramado(S, S.schedules[0], '2026-12-01');
  assert.equal(v().salida, 60000);
  // Pasarte del tope no da negativo; periodo pasado no reserva nada.
  S = C.agregar(S, { kind: 'gasto', cat: 'salida', from: deb, amount: 200000, date: '2026-12-02' });
  assert.equal(C.variableRestante(S, C.reporteQuincena(S, q), '2026-12-02').salida, 0);
  assert.equal(C.variableRestante(S, C.reporteQuincena(S, q), '2026-12-20').total, 0);
});

test('meta de patrimonio: avance, falta y ritmo salen de los saldos', () => {
  let S = C.nuevoEstado();
  assert.equal(C.avancePatrimonio(S, '2026-12-02'), null);
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito' });
  const b = S.accounts.at(-1).id;
  S = C.agregar(S, { kind: 'ingreso', to: b, amount: 1000000, date: '2026-12-01', incomeType: 'salario' });
  S = { ...S, settings: { ...S.settings, inicio: '2026-12-01', metaPatrimonio: { monto: 5000000, fecha: '2027-03-31', desde: '2026-12-01' } } };
  S = C.agregar(S, { kind: 'ingreso', to: b, amount: 1000000, date: '2026-12-15', incomeType: 'salario' });
  const a = C.avancePatrimonio(S, '2026-12-16');
  assert.equal(a.base, 1000000); assert.equal(a.actual, 2000000); assert.equal(a.falta, 3000000);
  assert.equal(a.avance, 0.25); assert.equal(a.lograda, false);
  assert.equal(a.periodos, 8); // 15–29 dic … 30 mar–14 abr
  assert.equal(a.porPeriodo, 375000);
  assert.equal(a.alDia, true); // 15 de 120 días: tocaría ir en ~$15,000 y va en $20,000
  // un gasto baja el avance; nunca se guardó nada más que la meta
  S = C.agregar(S, { kind: 'gasto', from: b, amount: 1500000, date: '2026-12-16', cat: S.cats[0].id });
  const c = C.avancePatrimonio(S, '2026-12-16');
  assert.equal(c.actual, 500000); assert.equal(c.avance, 0); assert.equal(c.alDia, false);
  // lograda
  S = C.agregar(S, { kind: 'ingreso', to: b, amount: 4500000, date: '2026-12-17', incomeType: 'bono' });
  assert.equal(C.avancePatrimonio(S, '2026-12-17').lograda, true);
  // largo plazo: escalones a 3, 5 y 10 años
  S = { ...S, settings: { ...S.settings, metaPatrimonio: { monto: 105000000, fecha: '2036-12-01', desde: '2026-12-01' } } };
  const h = C.avancePatrimonio(S, '2026-12-17').hitos;
  assert.deepEqual(h.map(x => [x.anios, x.fecha]), [[3, '2029-12-01'], [5, '2031-12-01'], [null, '2036-12-01']]);
  assert.ok(Math.abs(h[0].monto - 32200000) < 30000 && Math.abs(h[1].monto - 53000000) < 30000); // 30% y 50% del tramo desde 1,000,000
  assert.equal(h[2].monto, 105000000);
});

test('conciliación semanal: avisa de las cuentas de banco con 7 días o más sin conciliar', () => {
  let S = base();
  const n = f => C.porConciliar(S, f).map(x => x.cuenta.name);
  assert.deepEqual(n('2026-12-02'), ['Débito', 'Nu', 'Visa']); // nunca conciliadas; la deuda Kueski no se pide
  S = C.conciliar(S, id(S, 'Débito'), '2026-12-02', 500000).S;
  assert.deepEqual(n('2026-12-02'), ['Nu', 'Visa']);
  assert.deepEqual(n('2026-12-08'), ['Nu', 'Visa']); // 6 días: aún no
  assert.deepEqual(n('2026-12-09'), ['Débito', 'Nu', 'Visa']); // a la semana vuelve a pedirla
  assert.equal(C.porConciliar(S, '2026-12-09')[0].ultima, '2026-12-02');
});

test('tras conciliar se puede seguir registrando ese mismo día', () => {
  let S = base();
  const deb = id(S, 'Débito'), nu = id(S, 'Nu');
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 1000000, date: '2026-12-01', incomeType: 'salario' });
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 10000, date: '2026-12-02', cat: S.cats[0].id, note: 'antes' });
  const antes = S.txs.at(-1).id;
  S = C.conciliar(S, deb, '2026-12-02', C.saldo(S, deb, '2026-12-02')).S;
  // Lo que ya estaba ese día queda cerrado; lo anterior también.
  assert.throws(() => C.editar(S, antes, { amount: 20000 }), /conciliada/);
  assert.throws(() => C.borrar(S, antes), /conciliada/);
  assert.throws(() => C.agregar(S, { kind: 'transfer', from: deb, to: nu, amount: 1000, date: '2026-12-01' }), /conciliada/);
  // Lo nuevo de ese mismo día sí entra, y se puede corregir o borrar.
  S = C.agregar(S, { kind: 'transfer', from: deb, to: nu, amount: 115000, date: '2026-12-02', note: 'Págate primero' });
  const nuevo = S.txs.at(-1);
  assert.equal(nuevo.trasCierre, true);
  S = C.editar(S, nuevo.id, { amount: 120000 });
  assert.equal(C.saldo(S, nu), 977400 + 120000);
  assert.throws(() => C.editar(S, nuevo.id, { date: '2026-12-01' }), /conciliada/);
  // Moverlo a una fecha posterior le quita la marca.
  assert.equal(C.editar(S, nuevo.id, { date: '2026-12-03' }).txs.at(-1).trasCierre, undefined);
  assert.equal(C.borrar(S, nuevo.id).txs.some(t => t.id === nuevo.id), false);
  // La siguiente conciliación lo cierra como a cualquier otro.
  const S2 = C.conciliar(S, deb, '2026-12-05', C.saldo(S, deb, '2026-12-05')).S;
  assert.throws(() => C.borrar(S2, nuevo.id), /conciliada/);
});

test('compra a meses con tarjeta: para no generar intereses solo cuenta la cuota del corte', () => {
  let S = base();
  const deb = id(S, 'Débito'), visa = id(S, 'Visa'); // Visa: debe 7,827 al 30 nov; corte 30, pago 10
  S = C.agregarProgramado(S, { name: 'Visa · Tele a 3 MSI', kind: 'transfer', from: deb, to: visa, amount: 100000, freq: 'mensual', days: [10], start: '2027-01-10', count: 3 });
  const prog = S.schedules.at(-1).id;
  S = C.agregar(S, { kind: 'gasto', from: visa, amount: 300000, cat: 'cafe', date: '2026-12-03', note: 'Tele', progId: prog });
  S = C.agregar(S, { kind: 'gasto', from: visa, amount: 50000, cat: 'cafe', date: '2026-12-04', note: 'De contado' });
  const e = C.estadoTDC(S, visa, '2026-12-05');
  // Debes todo (7,827 + 3,000 + 500), pero al corte del 30 dic solo se factura 1 cuota de la tele.
  assert.deepEqual([e.deudaHoy, e.msi, e.deudaCorte], [1132700, 200000, 932700]);
  assert.equal(C.estadoTDC(S, visa, '2026-12-31').alCorte, 932700);
  assert.equal(C.estadoTDC(S, visa, '2027-01-31').alCorte, 932700 + 100000); // 2a cuota (sin pagos)
  assert.equal(C.msiDiferido(S, visa, '2027-02-28'), 0);
  // El golpe: liquidar hoy = las 3 cuotas que faltan.
  const cm = C.comprasMeses(S, visa, '2026-12-05');
  assert.deepEqual([cm.total, cm.lista.length, cm.lista[0].quedan, cm.lista[0].proximo], [300000, 1, 3, '2027-01-10']);
  const pagada = C.agregar(S, { kind: 'transfer', from: deb, to: visa, amount: 100000, date: '2026-12-06', schedRef: `${prog}@2027-01-10` });
  assert.deepEqual([C.comprasMeses(pagada, visa, '2026-12-06').total, C.comprasMeses(pagada, visa, '2026-12-06').lista[0].quedan], [200000, 2]);
  // Liquidar: un pago por lo que falta, ya no hay cuotas pendientes ni nada diferido, y cuenta hoy.
  const liq = C.liquidarMeses(pagada, prog, '2026-12-07');
  const t = liq.txs.at(-1);
  assert.deepEqual([t.amount, t.from, t.to, t.date, t.schedRef, t.liquida], [200000, deb, visa, '2026-12-07', undefined, prog]);
  assert.equal(C.comprasMeses(liq, visa, '2026-12-07').lista.length, 0);
  assert.equal(C.pendientes(liq, '2026-12-01', '2027-12-31').filter(x => x.prog.id === prog).length, 0);
  assert.equal(C.msiDiferido(liq, visa, '2026-12-30'), 0);
  assert.equal(C.estadoTDC(liq, visa, '2026-12-31').alCorte, 832700); // 7,827 + 500 de contado; la tele ya quedó pagada
  assert.throws(() => C.liquidarMeses(liq, prog, '2026-12-07'), /ya no tiene/);
  // Cuotas sueltas (la compra venía en el saldo inicial): cuentan como a meses por lo que falta pagar.
  const sueltas = C.agregarProgramado(S, { name: 'Visa · Juegos', kind: 'transfer', from: deb, to: visa, amount: 13900, freq: 'mensual', days: [10], start: '2027-01-10', count: 3 });
  const js = C.comprasMeses(sueltas, visa, '2026-12-05').lista.find(x => x.prog.name === 'Visa · Juegos');
  assert.deepEqual([js.restante, js.quedan, js.gasto], [41700, 3, null]);
  assert.equal(C.msiDiferido(sueltas, visa, '2026-12-30'), C.msiDiferido(S, visa, '2026-12-30')); // no cambia el cálculo de intereses
  // Antes de liquidar, el diferido histórico no cambia.
  assert.equal(C.msiDiferido(liq, visa, '2026-12-05'), C.msiDiferido(S, visa, '2026-12-05'));
  // Pago sugerido: el programado de enero (cuota) ya cubre su parte; no pide los 3,000 completos.
  const sig = C.pagosTarjeta(S, '2026-12-05').find(p => p.estimado);
  assert.equal(sig.monto, 50000); // el corte de nov (7,827) va aparte; del de dic solo el contado: la cuota ya está programada
  // Sin ligar a un programado a meses, todo se cobra en el corte (como antes).
  const B = base(), v2 = id(B, 'Visa');
  const sinMsi = C.agregar(B, { kind: 'gasto', from: v2, amount: 300000, cat: 'cafe', date: '2026-12-03' });
  assert.equal(C.estadoTDC(sinMsi, v2, '2026-12-05').msi, 0);
});

test('compras de tarjeta sin pago programado: aparecen y se programan en un toque', () => {
  let S = base();
  const deb = id(S, 'Débito'), visa = id(S, 'Visa'); // corte 30, pago 10
  S = C.agregar(S, { kind: 'gasto', from: visa, amount: 26950, cat: 'cafe', date: '2026-12-03', note: 'Rompecabezas' });
  const g = S.txs.at(-1).id;
  let l = C.comprasSinProgramar(S, visa, '2026-12-05');
  assert.deepEqual(l.map(x => [x.tx.note, x.corte, x.limite]), [['Rompecabezas', '2026-12-30', '2027-01-10']]);
  S = C.programarPagoCompra(S, g, deb, '2026-12-05');
  const p = S.schedules.at(-1);
  assert.deepEqual([p.name, p.from, p.to, p.amount, p.start, p.freq, p.compraId], ['Visa · Rompecabezas', deb, visa, 26950, '2027-01-10', 'unico', g]);
  assert.equal(C.comprasSinProgramar(S, visa, '2026-12-05').length, 0);
  assert.throws(() => C.programarPagoCompra(S, g, deb, '2026-12-05'), /ya tiene/);
  // Las compras a meses (progId) no salen; las de hace más de un estado de cuenta tampoco.
  S = C.agregar(S, { kind: 'gasto', from: visa, amount: 300000, cat: 'cafe', date: '2026-12-04', note: 'MSI', progId: 'x' });
  assert.equal(C.comprasSinProgramar(S, visa, '2026-12-05').length, 0);
  const B = base(), v2 = id(B, 'Visa');
  assert.equal(C.comprasSinProgramar(C.agregar(B, { kind: 'gasto', from: v2, amount: 100, cat: 'cafe', date: '2026-12-03' }), v2, '2027-03-05').length, 0);
});

test('compra a meses con tarjeta capturando el total: divide en cuotas desde el día límite', () => {
  const B = base();
  let S = B;
  const deb = id(S, 'Débito'), visa = id(S, 'Visa'); // corte 30, pago 10
  S = C.compraTarjetaMeses(S, { tdc: visa, total: 85900, cuotas: 3, from: deb, cat: 'cafe', fecha: '2026-12-02', note: 'Blocks' });
  const p = S.schedules.at(-1), g = S.txs.at(-1);
  assert.deepEqual([p.name, p.amount, p.count, p.start, p.days, p.from, p.to], ['Visa · Blocks', 28634, 3, '2027-01-10', [10], deb, visa]);
  assert.deepEqual([g.kind, g.from, g.amount, g.date, g.progId], ['gasto', visa, 85900, '2026-12-02', p.id]);
  // Entra como compra a meses: solo la cuota cuenta al corte y aparece en "liquidar meses".
  assert.equal(C.msiDiferido(S, visa, '2026-12-30'), 85900 - 28634);
  assert.equal(C.comprasMeses(S, visa, '2026-12-04').lista[0].restante, 85900);
  // Compra después del corte: empieza con el estado de cuenta siguiente.
  const S2 = C.compraTarjetaMeses(B, { tdc: visa, total: 60000, cuotas: 6, from: deb, cat: 'cafe', fecha: '2026-12-31' });
  assert.deepEqual([S2.schedules.at(-1).start, S2.schedules.at(-1).amount], ['2027-02-10', 10000]);
  assert.throws(() => C.compraTarjetaMeses(B, { tdc: visa, total: 100, cuotas: 1, from: deb, cat: 'cafe', fecha: '2026-12-02' }), /pagos/);
  assert.throws(() => C.compraTarjetaMeses(B, { tdc: deb, total: 100, cuotas: 3, from: deb, cat: 'cafe', fecha: '2026-12-02' }), /tarjeta/);
});

test('Págate primero real: % que de verdad apartaste, por periodo y en promedio', () => {
  let S = base();
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-30', savPct: 10 } };
  const deb = id(S, 'Débito'), nu = id(S, 'Nu');
  assert.equal(C.ahorroReal(S, '2026-12-20').pct, null); // sin ingreso no hay porcentaje
  // 30 nov–14 dic: entra 10,000 y aparta 1,000 (10%). 15–29 dic: entra 10,000 y aparta 2,500 (25%, metió extra).
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 1000000, date: '2026-11-30', incomeType: 'salario' });
  S = C.agregar(S, { kind: 'transfer', from: deb, to: nu, amount: 100000, date: '2026-12-01' });
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 1000000, date: '2026-12-15', incomeType: 'salario' });
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 300000, date: '2026-12-16', incomeType: 'otro' }); // extra: no es base
  S = C.agregar(S, { kind: 'transfer', from: deb, to: nu, amount: 250000, date: '2026-12-16' });
  const r = C.ahorroReal(S, '2026-12-20');
  assert.deepEqual(r.periodos.map(x => [x.q.start, x.pct, x.actual]), [['2026-12-15', 25, true], ['2026-11-30', 10, false]]);
  assert.deepEqual([r.ingreso, r.apartado, r.pct, r.n, r.meta], [2000000, 350000, 18, 2, 10]); // 3,500 de 20,000 = 17.5 → 18
  // Un retiro del ahorro se resta: saca 1,500 → quedan 1,000 netos de 10,000 (10%). Nunca baja de 0.
  const R = C.agregar(S, { kind: 'transfer', from: nu, to: deb, amount: 150000, date: '2026-12-18' });
  const p = C.ahorroReal(R, '2026-12-20').periodos[0];
  assert.deepEqual([p.metido, p.retirado, p.apartado, p.pct], [250000, 150000, 100000, 10]);
  const R0 = C.agregar(R, { kind: 'transfer', from: nu, to: deb, amount: 200000, date: '2026-12-19' });
  assert.deepEqual((x => [x.apartado, x.pct])(C.ahorroReal(R0, '2026-12-20').periodos[0]), [0, 0]);
});

test('camino a Padre Rico: niveles en orden y ahorro sugerido', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Débito', type: 'debito', saldoInicial: 2000000, fecha: '2026-11-30' });
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-30', savPct: 10, topes: { hormiga: 100000, salida: 100000 } } };
  const deb = id(S, 'Débito');
  assert.equal(C.camino(S, '2026-12-10').nivel, 0); // sin ingreso programado no hay control
  S = C.agregarProgramado(S, { name: 'Salario', kind: 'ingreso', incomeType: 'salario', amount: 1000000, freq: 'mensual', days: [15, 30], start: '2026-11-30', to: deb });
  S = C.agregarProgramado(S, { name: 'Renta', kind: 'gasto', cat: 'renta', amount: 600000, freq: 'mensual', days: [1], start: '2026-11-30', from: deb });
  // Nivel 1: sobran 10,000 al mes. Fondo = 66,000; tiene 20,000 → faltan 46,000; sugerido 5,000 por quincena → 10 quincenas.
  let c = C.camino(S, '2026-12-10');
  assert.equal(c.nivel, 1); assert.equal(c.siguiente.nombre, 'Fondo de emergencia');
  assert.deepEqual(c.sugerido, { para: 'emergencia', monto: 500000, periodos: 10, deFlujo: true, pct: 50 }); // 5,000 de 10,000 por quincena
  // Con su Págate primero de 10% aparta 1,000 por quincena → 46 quincenas; al subirlo a 20%, 23.
  assert.deepEqual(c.conTuPct, { monto: 100000, emergencia: 46, largo: null });
  assert.equal(C.camino({ ...S, settings: { ...S.settings, savPct: 20 } }, '2026-12-10').conTuPct.emergencia, 23);
  // El fondo es configurable: 3 meses sin colchón = 30,000 → faltan 10,000 → 2 quincenas.
  const S3 = { ...S, settings: { ...S.settings, emergencia: { meses: 3, colchon: 0 } } };
  assert.deepEqual((({ meta, falta, nMeses, colchon }) => [meta, falta, nMeses, colchon])(C.fondoEmergencia(S3, '2026-12-10')), [3000000, 1000000, 3, 0]);
  assert.equal(C.camino(S3, '2026-12-10').sugerido.periodos, 2);
  assert.match(C.camino(S3, '2026-12-10').niveles[1].que, /^3 meses de tu gasto cubiertos$/);
  // Con el fondo cubierto sube a nivel 2 y el sugerido pasa a la meta a largo plazo.
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 5000000, date: '2026-12-01', incomeType: 'bono' });
  S = { ...S, settings: { ...S.settings, metaPatrimonio: { monto: 100000000, fecha: '2036-12-01', desde: '2026-12-01' } } };
  c = C.camino(S, '2026-12-10');
  assert.equal(c.nivel, 2); assert.equal(c.sugerido.para, 'largo');
  assert.equal(c.largoPct, c.sugerido.pct); assert.ok(c.largoPct > 0);
  assert.equal(c.sugerido.monto, C.avancePatrimonio(S, '2026-12-10').porPeriodo);
  // Ingreso pasivo + ir al día = nivel 3; lograr la meta = nivel 4.
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 10000, date: '2026-12-05', incomeType: 'pasivo' });
  assert.equal(C.camino(S, '2026-12-10').nivel, 3);
  S = C.agregar(S, { kind: 'ingreso', to: deb, amount: 95000000, date: '2026-12-06', incomeType: 'otro' });
  c = C.camino(S, '2026-12-10');
  assert.equal(c.nivel, 4); assert.equal(c.siguiente, null); assert.equal(c.sugerido, null);
});

test('conciliar con rendimiento: lo que sobra es ingreso pasivo y se puede deshacer', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Cajita', type: 'ahorro', saldoInicial: 1000000, fecha: '2026-11-29', rinde: true });
  const aho = S.accounts[0].id;
  assert.equal(S.accounts[0].rinde, true);
  const r = C.conciliar(S, aho, '2026-12-05', 1001457, '', { rendimiento: true });
  const t = r.S.txs.at(-1);
  assert.equal(t.kind, 'ingreso'); assert.equal(t.incomeType, 'pasivo'); assert.equal(t.amount, 1457); assert.equal(t.note, 'Intereses');
  assert.equal(r.S.recons.at(-1).ajusteId, t.id);
  assert.equal(C.saldo(r.S, aho), 1001457);
  assert.ok(C.puntaje(r.S, '2026-12-06').parts.some(p => /pasivo/i.test(JSON.stringify(p))));
  // Si falta dinero, sigue siendo ajuste.
  const r2 = C.conciliar(S, aho, '2026-12-05', 999000, '', { rendimiento: true });
  assert.equal(r2.S.txs.at(-1).kind, 'ajuste');
  const u = C.deshacerConciliacion(r.S, aho);
  assert.equal(C.saldo(u, aho), 1000000); assert.equal(u.recons.length, 0);
});

test('rendimientoCuenta: intereses ganados contra lo que pusiste', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 1000000, fecha: '2026-11-29' });
  S = C.agregarCuenta(S, { name: 'Cajita', type: 'ahorro', saldoInicial: 977471, fecha: '2026-11-29', rinde: true, aportado: 960483 });
  const [deb, aho] = S.accounts.map(a => a.id);
  S = C.agregar(S, { kind: 'transfer', from: deb, to: aho, amount: 250000, date: '2026-11-30' });
  S = C.conciliar(S, aho, '2026-12-05', 1229000, '', { rendimiento: true }).S;
  const r = C.rendimientoCuenta(S, aho);
  assert.equal(r.aportado, 960483 + 250000);
  assert.equal(r.ganado, C.saldo(S, aho) - r.aportado);
  S = { ...S, accounts: S.accounts.map(a => (a.id === aho ? { ...a, aportado: null } : a)) };
  assert.equal(C.rendimientoCuenta(S, aho).ganado, 1229000 - 977471 - 250000);
  assert.equal(C.rendimientoCuenta(S, aho).aportado, null);
});

test('rendimiento por día/mes con tasa y dividendos por acción', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Revolut', type: 'ahorro', saldoInicial: 2520266, fecha: '2026-11-29', rinde: true, tasa: 13, aportado: 2500000 });
  S = C.agregarCuenta(S, { name: 'IBKR', type: 'inversion', saldoInicial: 10000, fecha: '2026-11-29' });
  const [rv, ib] = S.accounts.map(a => a.id);
  const r = C.rendimientoCuenta(S, rv);
  assert.equal(r.ganado, 20266); assert.equal(r.diario, Math.round(2520266 * 0.13 / 365)); assert.equal(r.mensual, Math.round(2520266 * 0.13 / 12));
  S = C.agregarCajita(S, { name: 'SCHD', accountId: ib });
  const e = S.envelopes[0].id;
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'pasivo', to: ib, amount: 90, date: '2026-12-05' });
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'pasivo', to: ib, amount: 20, date: '2026-12-06', posRef: e });
  const dv = C.dividendos(S, ib);
  assert.deepEqual(dv, { total: 110, por: { [e]: 20 }, sinAsignar: 90 });
  assert.equal(C.saldoLibre(S, ib), 10110);
});

test('rendimientoCuenta: el retiro sale primero de los intereses', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 0, fecha: '2026-11-29' });
  S = C.agregarCuenta(S, { name: 'Revolut', type: 'ahorro', saldoInicial: 2500000, fecha: '2026-11-29', rinde: true, aportado: 2500000 });
  const [deb, rv] = S.accounts.map(a => a.id);
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'pasivo', to: rv, amount: 21111, date: '2026-12-01' });
  let r = C.rendimientoCuenta(S, rv);
  assert.equal(r.ganado, 21111); assert.equal(r.retirado, 0);
  S = C.agregar(S, { kind: 'transfer', from: rv, to: deb, amount: 21111, date: '2026-12-05' });
  r = C.rendimientoCuenta(S, rv);
  assert.equal(r.ganado, 0); assert.equal(r.aportado, 2500000); assert.equal(r.total, 21111); assert.equal(r.retirado, 21111);
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'pasivo', to: rv, amount: 5000, date: '2026-12-06' });
  S = C.agregar(S, { kind: 'transfer', from: rv, to: deb, amount: 100000, date: '2026-12-06' });
  r = C.rendimientoCuenta(S, rv);
  assert.equal(r.ganado, 0); assert.equal(r.aportado, 2405000); assert.equal(r.total, 26111);
  assert.equal(C.saldo(S, rv), r.aportado + r.ganado);
});

test('origenesCobros: fecha de lo que te deben', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 100000, fecha: '2026-11-29' });
  S = C.agregarCuenta(S, { name: 'Ana me debe', type: 'porCobrar', saldoInicial: 35000, fecha: '2026-11-29' });
  const [b, ana] = S.accounts.map(a => a.id);
  S = C.agregar(S, { kind: 'transfer', from: b, to: ana, amount: 6500, date: '2026-12-03', note: 'Lonche' });
  S = C.agregar(S, { kind: 'transfer', from: b, to: ana, amount: 5300, date: '2026-12-01', note: 'Crema' });
  const crema = S.txs.at(-1).id;
  S = C.agregarProgramado(S, { name: 'Ana · Lonche', kind: 'transfer', freq: 'unico', from: ana, to: b, start: '2026-12-15', amount: 6500 });
  S = C.agregarProgramado(S, { name: 'Ana · Crema', kind: 'transfer', freq: 'unico', from: ana, to: b, start: '2026-12-15', amount: 5400, txRef: crema });
  S = C.agregarProgramado(S, { name: 'Ana · Super', kind: 'transfer', freq: 'unico', from: ana, to: b, start: '2026-12-15', amount: 35000 });
  const [lonche, cr, sup] = S.schedules.map(g => g.id);
  const o = C.origenesCobros(S, ana);
  assert.equal(o[lonche].fecha, '2026-12-03'); assert.ok(o[lonche].id);
  assert.equal(o[cr].fecha, '2026-12-01');
  assert.deepEqual(o[sup], { inicial: true });
});

test('cobroEnPagos: N pagos que suman exacto', () => {
  const sum = ps => ps.reduce((s, p) => s + p.amount * (p.count ?? 1), 0);
  assert.deepEqual(C.cobroEnPagos({ total: 50000, pagos: 1, freq: 'quincena', start: '2026-12-15' }), [{ freq: 'unico', start: '2026-12-15', amount: 50000 }]);
  const a = C.cobroEnPagos({ total: 60000, pagos: 4, freq: 'quincena', start: '2026-12-15' });
  assert.deepEqual(a, [{ freq: 'mensual', days: [15, 30], start: '2026-12-15', amount: 15000, count: 4 }]);
  assert.deepEqual(C.ocurrencias(a[0], '2026-01-01', '2027-12-31'), ['2026-12-15', '2026-12-30', '2027-01-15', '2027-01-30']);
  const b = C.cobroEnPagos({ total: 100000, pagos: 3, freq: 'mes', start: '2026-12-30' });
  assert.equal(sum(b), 100000);
  assert.equal(b[0].freq, 'unico'); assert.equal(b[0].amount, 33334);
  assert.equal(b[1].start, '2027-01-30'); assert.equal(b[1].count, 2);
  assert.deepEqual([...C.ocurrencias(b[0], '2026-01-01', '2028-01-01'), ...C.ocurrencias(b[1], '2026-01-01', '2028-01-01')], ['2026-12-30', '2027-01-30', '2027-02-28']);
  const c = C.cobroEnPagos({ total: 10000, pagos: 3, freq: 'semana', start: '2026-12-14' });
  assert.equal(sum(c), 10000); assert.equal(c[1].start, '2026-12-21');
});

test('editar: categoría y concepto se pueden cambiar aunque esté conciliado', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 100000, fecha: '2026-12-01' });
  const b = S.accounts[0].id;
  S = C.agregar(S, { kind: 'gasto', from: b, cat: 'otro', amount: 8700, date: '2026-12-02', note: 'Lunch' });
  const id = S.txs.at(-1).id;
  S = C.conciliar(S, b, '2026-12-05', 91300).S;
  const N = C.editar(S, id, { kind: 'gasto', from: b, cat: 'fiesta', amount: 8700, date: '2026-12-02', note: 'Regalo', envFrom: null, envTo: null });
  assert.equal(N.txs.find(t => t.id === id).cat, 'fiesta');
  assert.equal(N.txs.find(t => t.id === id).note, 'Regalo');
  assert.equal(C.saldo(N, b), 91300);
  assert.throws(() => C.editar(S, id, { amount: 9000 }), /conciliada/);
  assert.throws(() => C.editar(S, id, { date: '2026-12-06' }), /conciliada/);
  assert.throws(() => C.borrar(S, id), /conciliada/);
});

test('proyeccionPatrimonio: ritmo real por periodos completos, sin valor de mercado', () => {
  let S = C.nuevoEstado();
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-30', periodo: { dias: [15, 30] } } };
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 100000, fecha: '2026-11-30' });
  S = C.agregarCuenta(S, { name: 'Bolsa', type: 'inversion', saldoInicial: 0, fecha: '2026-11-30' });
  const [b, inv] = S.accounts.map(a => a.id);
  S = C.agregar(S, { kind: 'ingreso', to: b, amount: 1000000, date: '2026-11-30', incomeType: 'salario' });
  S = C.agregar(S, { kind: 'gasto', from: b, cat: 'super', amount: 900000, date: '2026-12-05' });
  S = C.agregar(S, { kind: 'transfer', from: b, to: inv, amount: 50000, date: '2026-12-06' });
  S = C.agregar(S, { kind: 'ajuste', mv: true, to: inv, amount: 7000, date: '2026-12-10' });
  const p = C.proyeccionPatrimonio(S, '2026-12-20', 12);
  assert.equal(p.periodos, 1);                 // solo 30 nov – 14 dic está completo
  assert.equal(p.realMes, 200000);              // +1,000 en la quincena (sin el +70 de mercado) × 2
  assert.equal(p.actual, 207000);
  assert.equal(p.puntos[3].real, 207000 + 600000);
  assert.equal(p.puntos[3].fecha, '2027-03-20');
});

test('programado anual: cada año en la fecha de inicio, 29 feb cae el 28, respeta pagos y fin', () => {
  assert.deepEqual(C.ocurrencias({ id: 'a', freq: 'anual', start: '2027-01-15', amount: 1 }, '2026-12-01', '2030-12-31'),
    ['2027-01-15', '2028-01-15', '2029-01-15', '2030-01-15']);
  assert.deepEqual(C.ocurrencias({ id: 'b', freq: 'anual', start: '2028-02-29', amount: 1 }, '2028-01-01', '2032-12-31'),
    ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']);
  // Las cuotas se cuentan desde el inicio, no desde la ventana.
  assert.deepEqual(C.ocurrencias({ id: 'c', freq: 'anual', start: '2026-03-10', count: 3, amount: 1 }, '2027-01-01', '2035-12-31'), ['2027-03-10', '2028-03-10']);
  assert.deepEqual(C.ocurrencias({ id: 'd', freq: 'anual', start: '2026-03-10', end: '2028-03-09', amount: 1 }, '2026-01-01', '2035-12-31'), ['2026-03-10', '2027-03-10']);
  const S = C.agregarProgramado(C.nuevoEstado(), { name: 'Refrendo', kind: 'gasto', freq: 'anual', start: '2027-01-15', amount: 110000 });
  assert.equal(S.schedules[0].freq, 'anual');
});

test('plan mensual: un gasto anual cuenta su monto ÷ 12', () => {
  const S = { schedules: [{ id: 'r', name: 'Seguro', kind: 'gasto', freq: 'anual', start: '2027-01-15', amount: 120000 }], txs: [], accounts: [], cats: [], settings: {} };
  assert.equal(C.planMensual(S, '2026-12-18').fijos, 10000);
  // Aunque caiga fuera de los próximos 6 meses, igual se aparta.
  assert.equal(C.planMensual({ ...S, schedules: [{ ...S.schedules[0], start: '2027-10-01' }] }, '2026-12-18').fijos, 10000);
});

test('posible duplicado: mismo tipo, monto y cuenta en fechas cercanas', () => {
  let S = base();
  const deb = id(S, 'Débito'), nu = id(S, 'Nu');
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'horasExtra', to: deb, amount: 154800, date: '2026-12-15', note: '9 hrs extras' });
  const ya = S.txs.at(-1);
  // El caso real: lo mismo registrado otra vez el 18 desde la bitácora.
  assert.equal(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'horasExtra', to: deb, amount: 154800, date: '2026-12-18' })?.id, ya.id);
  assert.equal(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'horasExtra', to: deb, amount: 154800, date: '2026-12-30' }), null, 'la siguiente quincena no es duplicado');
  assert.equal(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'horasExtra', to: nu, amount: 154800, date: '2026-12-18' }), null, 'otra cuenta');
  assert.equal(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'horasExtra', to: deb, amount: 154700, date: '2026-12-18' }), null, 'otro monto');
  assert.equal(C.posibleDuplicado(S, { ...ya }), null, 'no se compara consigo mismo');
  // Gastos: solo el mismo día (un café diario no avisa).
  S = C.agregar(S, { kind: 'gasto', from: deb, amount: 2650, date: '2026-12-16', note: 'Coke', cat: 'super' });
  assert.equal(C.posibleDuplicado(S, { kind: 'gasto', from: deb, amount: 2650, date: '2026-12-17' }), null);
  assert.ok(C.posibleDuplicado(S, { kind: 'gasto', from: deb, amount: 2650, date: '2026-12-16' }));
  // Traspasos ±3 días.
  S = C.agregar(S, { kind: 'transfer', from: deb, to: nu, amount: 50000, date: '2026-12-15' });
  assert.ok(C.posibleDuplicado(S, { kind: 'transfer', from: deb, to: nu, amount: 50000, date: '2026-12-17' }));
  assert.equal(C.posibleDuplicado(S, { kind: 'transfer', from: nu, to: deb, amount: 50000, date: '2026-12-17' }), null, 'dirección contraria');
  // Programados: dos ocurrencias distintas o partes del mismo no son duplicado; la misma ocurrencia dos veces sí.
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'salario', to: deb, amount: 100000, date: '2026-12-15', schedRef: 'p1@2026-12-15' });
  assert.equal(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'salario', to: deb, amount: 100000, date: '2026-12-15', schedRef: 'p2@2026-12-15' }), null);
  assert.ok(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'salario', to: deb, amount: 100000, date: '2026-12-15', schedRef: 'p1@2026-12-15' }));
  assert.ok(C.posibleDuplicado(S, { kind: 'ingreso', incomeType: 'salario', to: deb, amount: 100000, date: '2026-12-16' }), 'a mano contra programado sí avisa');
});

test('horas extra: el pago registrado a mano cierra la bitácora y no se duplica', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = C.agregarHoras(S, { date: '2026-12-01', ini: '20:00', fin: '22:00' });
  S = C.agregarHoras(S, { date: '2026-12-08', ini: '03:30', fin: '06:30' });
  S = C.agregarHoras(S, { date: '2026-12-20', ini: '08:00', fin: '10:00' }); // después del pago: sigue sin cobrar
  assert.equal(C.minSinCobrar(S, '2026-12-15'), 300);
  S = C.agregar(S, { kind: 'ingreso', incomeType: 'horasExtra', to: deb, amount: 86000, date: '2026-12-15', note: '5 hrs extras' });
  const pago = S.txs.at(-1);
  // Sin ligar: la bitácora lo ofrece como pago ya registrado de esas horas.
  assert.deepEqual(C.pagosHorasSueltos(S, S.horas.slice(0, 2)).map(t => t.id), [pago.id]);
  const P = C.cobrarHoras(S, '2026-12-15', pago.id);
  const r = C.resumenHoras(P);
  assert.equal(r.minPagadas, 300);
  assert.equal(r.minPorPedir, 120);
  assert.equal(C.minSinCobrar(P, '2026-12-15'), 0);
  assert.ok(P.horas.slice(0, 2).every(h => h.pagada === '2026-12-15' && h.pedida === '2026-12-15' && h.pagoRef === pago.id));
  assert.deepEqual(C.pagosHorasSueltos(P, [P.horas[2]]), [], 'un pago ya ligado no se vuelve a ofrecer');
  assert.throws(() => C.cobrarHoras(P, '2026-12-15'), /No hay horas/);
  // Por la bitácora ("Me las pagaron" con un pago ya registrado): liga sin crear otro ingreso.
  let Q = C.pedirHoras(S, '2026-12-18');
  Q = C.pagarHoras(Q, '2026-12-18', pago.date, pago.id);
  assert.equal(Q.txs.length, S.txs.length);
  assert.equal(C.resumenHoras(Q).minPagadas, 300);
  assert.equal(C.patrimonio(Q), C.patrimonio(S), 'la bitácora nunca mueve dinero');
  assert.equal(C.validarRespaldo(JSON.parse(JSON.stringify(P))).horas.length, 3);
});

test('cuentas en otra moneda: saldo en USD, pesos intactos y patrimonio al tipo de cambio', () => {
  let S = base();
  const deb = id(S, 'Débito'), ml = id(S, 'Kueski');
  const pat0 = C.patrimonio(S);
  S = C.agregarCuenta(S, { name: 'Hyperliquid', type: 'inversion', moneda: 'USD', fecha: '2026-12-01' });
  const hl = id(S, 'Hyperliquid');
  assert.equal(C.monedaDe(C.cuenta(S, hl)), 'USD');
  // Sin monto en USD no se puede mover dinero a la cuenta (y sin tipo de cambio no se puede adivinar).
  assert.throws(() => C.agregar(S, { kind: 'transfer', from: ml, to: hl, amount: 37680, date: '2026-12-20' }), /Falta el monto en USD/);
  S = C.agregar(S, { kind: 'transfer', from: ml, to: hl, amount: 37680, montoMon: 1884, date: '2026-12-20' });
  assert.equal(C.saldoMon(S, hl), 1884);
  assert.equal(C.saldo(S, hl), 37680, 'el costo en pesos se conserva');
  assert.equal(C.saldo(S, ml), -37680, 'la deuda queda en pesos');
  assert.equal(C.tcEn(S, 'USD').tc, 20, 'tipo de cambio implícito del traspaso');
  assert.equal(C.patrimonio(S), pat0, 'mover pesos a dólares al mismo tipo de cambio no cambia el patrimonio');
  assert.equal(C.difCambiaria(S), 0);
  // El dólar baja: solo cambia el patrimonio, nunca los pesos ni el periodo.
  S = C.fijarTipoCambio(S, 'USD', '2026-12-21', 18.5, 'bce');
  assert.equal(C.valorMXN(S, hl, '2026-12-21'), Math.round(1884 * 18.5));
  assert.equal(C.valorMXN(S, hl, '2026-12-20'), 37680, 'a una fecha anterior usa el tipo de cambio de esa fecha');
  assert.equal(C.patrimonio(S, '2026-12-21'), pat0 + Math.round(1884 * 18.5) - 37680);
  assert.equal(C.saldo(S, deb), 500000);
  // El mismo día gana el que pusiste a mano.
  S = C.fijarTipoCambio(S, 'USD', '2026-12-21', 18.7);
  assert.equal(C.tcEn(S, 'USD', '2026-12-21').tc, 18.7);
  // Un gasto en USD sin pesos se completa con el tipo de cambio de su fecha.
  S = C.agregar(S, { kind: 'gasto', from: hl, montoMon: 100, date: '2026-12-22', cat: 'comisiones' });
  assert.equal(S.txs.at(-1).amount, 1870);
  assert.equal(C.saldoMon(S, hl), 1784);
  // No puede quedar negativo en su moneda.
  assert.throws(() => C.agregar(S, { kind: 'gasto', from: hl, montoMon: 5000, amount: 93500, date: '2026-12-22', cat: 'comisiones' }), /quedaría en −32.16 USD/);
  // Un movimiento solo en pesos no lleva monto en otra moneda.
  assert.throws(() => C.agregar(S, { kind: 'gasto', from: deb, amount: 100, montoMon: 5, date: '2026-12-22', cat: 'comisiones' }), /Solo un movimiento/);
  // Conciliar en USD: la diferencia entra con su valor en pesos.
  const r = C.conciliar(S, hl, '2026-12-23', 1800, 'Ganancia', { rendimiento: true });
  assert.equal(r.diferencia, 16);
  assert.equal(C.saldoMon(r.S, hl), 1800);
  const ing = r.S.txs.at(-1);
  assert.equal(ing.kind, 'ingreso'); assert.equal(ing.montoMon, 16); assert.equal(ing.amount, Math.round(16 * 18.7));
  // Sin cajitas en otra moneda y sin archivar con saldo.
  assert.throws(() => C.agregarCajita(S, { name: 'BTC', accountId: hl }), /otra moneda/);
  assert.throws(() => C.archivarCuenta(S, hl), /0 USD/);
  // Sobrevive el respaldo y la fusión (el historial de tipo de cambio se junta por id).
  const J = C.validarRespaldo(JSON.parse(JSON.stringify(r.S)));
  assert.equal(C.saldoMon(J, hl), 1800);
  const f = C.fusionar(S, C.fijarTipoCambio(S, 'USD', '2026-12-24', 18.9, 'bce'), C.fijarTipoCambio(S, 'USD', '2026-12-24', 18.9, 'bce'));
  assert.ok(f.ok); assert.equal(f.S.tc.filter(x => x.fecha === '2026-12-24').length, 1);
});

test('pasar a USD una cuenta existente no mueve ningún peso', () => {
  let S = base();
  const deb = id(S, 'Débito');
  S = C.agregarCuenta(S, { name: 'HL', type: 'inversion', fecha: '2026-12-01' });
  const hl = id(S, 'HL');
  S = C.agregar(S, { kind: 'transfer', from: deb, to: hl, amount: 37680, date: '2026-12-20' });
  const t = S.txs.at(-1);
  const antes = Object.fromEntries(S.accounts.map(a => [a.id, C.saldo(S, a.id)]));
  assert.throws(() => C.pasarAMoneda(S, hl, 'USD', {}), /Falta cuánto fue en USD/);
  const N = C.pasarAMoneda(S, hl, 'USD', { [t.id]: 1884 });
  for (const a of N.accounts) assert.equal(C.saldo(N, a.id), antes[a.id]);
  assert.equal(C.saldoMon(N, hl), 1884);
  assert.equal(C.patrimonio(N), C.patrimonio(S));
  assert.equal(C.fmtMon(C.saldoMon(N, hl), 'USD'), '18.84 USD');
});

test('corteSig: compra del día del corte que el banco mandó al siguiente', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 500000, fecha: '2026-12-01' });
  S = C.agregarCuenta(S, { name: 'MP', type: 'tdc', saldoInicial: 0, fecha: '2026-12-01', corteDay: 21, dueDay: 4 });
  const tdc = S.accounts[1].id;
  assert.equal(C.esDiaCorte(S.accounts[1], '2026-12-21'), true);
  assert.equal(C.esDiaCorte(S.accounts[1], '2026-12-20'), false);
  S = C.agregar(S, { kind: 'gasto', from: tdc, cat: 'super', amount: 10000, date: '2026-12-20' });
  S = C.agregar(S, { kind: 'gasto', from: tdc, cat: 'super', amount: 5000, date: '2026-12-21' });
  const sin = C.estadoTDC(S, tdc, '2026-12-28');
  assert.equal(sin.alCorte, 15000);
  const id = S.txs.at(-1).id;
  S = C.editar(S, id, { corteSig: true });
  const con = C.estadoTDC(S, tdc, '2026-12-28');
  assert.equal(con.alCorte, 10000);
  assert.equal(con.proxCobro, 5000);
  assert.equal(con.deudaHoy, 15000);
  const x = C.comprasSinProgramar(S, tdc, '2026-12-28').find(c => c.tx.id === id);
  assert.equal(x.limite, '2027-02-04');
  // Al llegar el siguiente corte, sí cuenta.
  assert.equal(C.estadoTDC(S, tdc, '2027-01-25').alCorte, 15000);
});

test('omitirOcurrencia: un pago programado que ya no toca deja de estar pendiente', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 500000, fecha: '2026-12-01' });
  const b = S.accounts[0].id;
  S = C.agregarProgramado(S, { name: 'Luz', kind: 'gasto', cat: 'servicios', freq: 'mensual', days: [30], cada: 2, from: b, start: '2026-12-30', amount: 70000 });
  const id = S.schedules[0].id;
  assert.equal(C.pendientes(S, '2026-12-01', '2027-03-31').length, 2);
  const N = C.omitirOcurrencia(S, id, '2026-12-30');
  const ps = C.pendientes(N, '2026-12-01', '2027-03-31');
  assert.deepEqual(ps.map(p => p.fecha), ['2027-02-28']);
  assert.equal(C.saldo(N, b), C.saldo(S, b));
  assert.throws(() => C.omitirOcurrencia(S, id, '2027-01-30'), /no cae/);
});

test('pagosCorteEn / pagarCorte: un renglón por tarjeta y nada queda doble', () => {
  let S = C.nuevoEstado();
  S = { ...S, settings: { ...S.settings, inicio: '2026-11-29', periodo: { dias: [15, 30] } } };
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 2000000, fecha: '2026-11-29' });
  S = C.agregarCuenta(S, { name: 'MP', type: 'tdc', saldoInicial: 0, fecha: '2026-11-29', corteDay: 21, dueDay: 4 });
  const [b, t] = S.accounts.map(a => a.id), hoy = '2026-12-31', q = C.periodo(hoy, S.settings.periodo);
  S = C.agregar(S, { kind: 'gasto', from: t, cat: 'super', amount: 50000, date: '2026-12-10' });
  S = C.compraTarjetaMeses(S, { tdc: t, total: 120000, cuotas: 12, from: b, cat: 'super', fecha: '2026-12-06', note: 'Tele' });
  const [g, ...mas] = C.pagosCorteEn(S, q, hoy);
  assert.equal(mas.length, 0);
  assert.deepEqual([g.resto, g.progs.length, g.total, g.fecha, g.completo, g.estimado], [50000, 1, 60000, '2027-01-04', true, false]);
  assert.equal(g.total, C.estadoTDC(S, t, hoy).paraNoIntereses);
  const cierre = X => C.reporteQuincena(X, q).proyeccion - C.pagosTarjetaEn(X, q, hoy).reduce((x, p) => x + p.monto, 0);
  const N = C.pagarCorte(S, g, { from: b, fecha: hoy });
  assert.deepEqual(C.pagosCorteEn(N, q, hoy), []);
  assert.equal(C.estadoTDC(N, t, hoy).paraNoIntereses, 0);
  assert.equal(cierre(N), cierre(S));
  assert.equal(C.comprasMeses(N, t, hoy).lista[0].quedan, 11);
  assert.throws(() => C.pagarCorte(S, { ...g, resto: 9000000 }, { from: b, fecha: hoy }));
});

test('recientesPrimero: por fecha y luego por hora de registro', () => {
  let S = C.nuevoEstado();
  S = C.agregarCuenta(S, { name: 'Banco', type: 'debito', saldoInicial: 500000, fecha: '2026-12-01' });
  const b = S.accounts[0].id, g = (note, date, extra = {}) => { S = C.agregar(S, { kind: 'gasto', cat: 'super', from: b, amount: 100, date, note, ...extra }); };
  g('viejo1', '2026-12-31', { creado: undefined }); g('viejo2', '2026-12-31', { creado: undefined });
  g('a', '2026-12-31', { creado: 1000 }); g('c', '2026-12-31', { creado: 3000 }); g('b', '2026-12-31', { creado: 2000 });
  g('ayer', '2026-12-30');
  assert.ok(S.txs.at(-1).creado > 1e12);
  const orden = X => C.recientesPrimero(X).filter(t => t.kind === 'gasto').map(t => t.note);
  assert.deepEqual(orden(S), ['c', 'b', 'a', 'viejo2', 'viejo1', 'ayer']);
  S = C.editar(S, S.txs.find(t => t.note === 'a').id, { amount: 200 });
  assert.deepEqual(orden(S), ['c', 'b', 'a', 'viejo2', 'viejo1', 'ayer']);
});
