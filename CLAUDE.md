# Padre Rico — Notas del proyecto

App de finanzas personales en un solo archivo (`index.html`, ~14k líneas, JS inline + localStorage).

## ⚠️ REGLA CRÍTICA antes de tocar `main`

Antes de implementar CUALQUIER cambio en `main`:

1. **Revisar la lógica TRES VECES** y estar 100% seguro de que el cambio:
   - NO aplica errores heredados (de iteraciones/datos previos), y
   - NO introduce ningún error nuevo que descuadre lo ya construido.
2. **Verificar numéricamente** contra los datos reales del usuario (backups / exports de auditoría) ANTES de pushear: reproducir los balances con un port del motor y confirmar que `calcCycleBalance` (Inicio) y el Estado de Cuenta (Plan) **cuadran exacto** en todos los ciclos.
3. Preferir cambios **aditivos y de bajo blast-radius**. Si un cambio toca lógica financiera central (balances, liquidación de deudas, ventanas de quincena), medir su alcance (grep de usos) y demostrar que no altera los números ya correctos.
4. Cuando haya ambigüedad sobre datos reales (montos, si un cargo fue real), **preguntar al usuario** en vez de adivinar.

El usuario ha invertido mucho en cuadrar estos cálculos. Un error que descuadre lo construido es más costoso que ir lento. Ante la duda: NO pushear a main, reportar y confirmar primero.

## Arquitectura de cálculo (memoria de contexto)

- `cycleKey()` / `ckForYMD(y,m,d)` / `cycleWindowFromKey(ck)`: mapeo fecha ↔ quincena. "1ra X" = 30 de X al 14 de X+1; "2da X" = 15 al 29 de X. Única fuente: `ckForYMD`.
- `calcCycleBalance(ck)` (motor Inicio/banner déficit) y el Estado de Cuenta inline en `rPlan` (motor Plan) **deben dar el mismo número** por ciclo. Ambos: ingreso (sal/2 + bono + extras + OT una vez) − (pagos aplicados de `paidItems` + diarios efectivo + ahorro apartado + neto metas + movimientos a activos). Los pagos con TDC NO restan del efectivo (salen vía "Pago TDC").
- `paidItems[ck][tipo_id]`: pagos aplicados/seleccionados por ciclo. Preferir `realAmt` sobre `amt`. Items "reconciliados" = aplicados cuyo `payDay` cae fuera de la ventana (el Plan los suma aparte para cuadrar con Inicio).
- Depósitos **baseline** de metas (`_isMetaBaselineDep`): al ligar una meta a una cajita que ya tenía saldo (`_doConvertAssetToMeta` con "mantener cajita") se crea un depósito `{note:'Saldo inicial'|'Desde …', assetId, evId:null, baseline:true}`. NO es flujo (ese dinero ya salió de la cuenta vía eventos de la cajita en quincenas previas). Los 3 motores lo saltan; sí cuenta para `g.saved`.
- `isDebtLiquidated(d)`: el **saldo** (`bal<=0`) es la única fuente de verdad. NO usar el contador `curPay/totalPays` (puede quedar inconsistente).
- Pagos aplicados en el EC del Plan: `_planAppliedAmt` (misma regla que `calcCycleBalance`: realAmt → amt guardado → catálogo). NO usar el monto del calendario (`e.amt` de `buildCyclePayments`) para aplicados: un mensual sin `payDay` se agenda a la mitad.
- Gastos mensual/bimestral sin `payDay` (`_expNoDay`): legacy mo/2 por quincena; el form ya exige día y Finanzas avisa para fijarlo.
- `paidItems[ck][key].paidDate` / `schedDate`: fecha real del pago de un gasto fijo. Solo registro/display; no cambia ciclo ni monto.
- Inversiones en bolsa = activo `kind:'bolsa'` (`invCardHTML`, `_invMarket`). Depósito/retiro = eventos `in`/`out` (flujo); compra/venta = `a.trades` (no flujo); precios = evento `adjust` con `mv:true` (no flujo, solo patrimonio); dividendo = `yield`.

## v2 (carpeta `/v2`) — reglas distintas

- Núcleo en `v2/core.js` (funciones puras, sin DOM). UI en `v2/index.html`. Pruebas: `node --test v2/core.test.mjs`.
- Fuente única de verdad: `S.txs`. **Nunca guardar saldos, arrastres ni contadores de cuotas**: se calculan.
- Montos en centavos enteros. Fechas `YYYY-MM-DD` sin zona horaria. Periodo de pago configurable: `periodo(fecha, S.settings.periodo)` (`quincena` es alias).
- `enPeriodo(t, q, fin)`: única regla de a qué periodo CUENTA un movimiento. Un programado (`schedRef`) registrado antes de su fecha y en un periodo anterior cuenta en el periodo de su fecha programada (quincena adelantada por fin de semana/feriado); su fecha real no cambia. `reporteQuincena` cuadra con `inicio + entradas − salidas + adelantado = cierre`.
- Todo cambio pasa por `agregar/editar/borrar` (validan forma, cierre por conciliación y saldos no negativos).
- localStorage usa prefijo `pr2_` (no chocar con `prv5_`/`prv6_` de v1, mismo origen). SW propio con scope `/v2/`.
- Diseño y fallas de v1 que motivaron v2: `docs/v2-auditoria.md`.
- Ingreso programado por partes: movimientos con `parcial: true` y el mismo `schedRef`. `pendientes()` devuelve `{monto: lo que falta, esperado, recibido}`; la ocurrencia se cierra con un movimiento no parcial, cuando las partes suman lo esperado, o con `cerrarParciales` ("ya es todo"). Solo `kind: 'ingreso'`.
- Bitácora de horas extra: `S.horas` (`agregarHoras/pedirHoras/pagarHoras/resumenHoras`). Es registro de trabajo, NO toca saldos; el dinero entra con un ingreso `horasExtra`. Tarifa opcional en `settings.tarifaHora` (centavos/hora).
- Inversiones (cuenta `inversion`): saldo libre = efectivo sin invertir; cada cajita = una posición. Comprar/vender = transfer dentro de la misma cuenta con `acciones` (fracción OK); `posicion()` deriva acciones/invertido (costo promedio)/valor. Valor actual = `ajuste` con `mv: true` (solo patrimonio, no periodo).
- Conciliación: `conciliar` guarda `ajusteId`. `deshacerConciliacion(S, acc, {deposito})` quita el último cierre y su ajuste, y opcionalmente lo reemplaza por el depósito real (atómico).
- Cierre por conciliación: bloquea fechas anteriores al día conciliado y, de ese mismo día, solo lo que ya existía. Lo registrado después con esa fecha lleva `trasCierre: true` (lo pone `agregar/editar`, lo quita la siguiente `conciliar`) y sigue editable.
- Quincena larga: `finesDeSemana(q)` → `larga` si el periodo trae 3+ sábados o 3+ domingos. Aviso en Inicio (periodo visto y, si es el actual, el siguiente) y etiqueta en el encabezado (`#qna`: "Qna larga/corta · N domingos" del periodo actual); no cambia cálculos. Los gastos semanales ya se cuentan por fechas reales (`ocurrencias`).
- Puntaje Padre Rico: `puntaje(S, hoy)` → `{total, penalty, parts}`; siete partes con los pesos de la v1. Se calcula de programados (promedio de 6 meses), movimientos y saldos; NUNCA se guarda. `ahorroPeriodo(S, q, fin)` es la única fuente de "cuánto apartaste" (Inicio y puntaje); es NETO: metido a ahorro/inversión − retirado a débito/efectivo en el periodo (mínimo 0). Ingreso pasivo = ingresos con `incomeType: 'pasivo'`. Base del Págate primero: `INCOME_AHORRO` (salario, bono, aguinaldo).
- Compras a meses con tarjeta: gasto de la TDC con `progId` → programado con `count` que paga HACIA esa TDC. `msiDiferido(S, tdc, corte)` = lo que aún no se factura (una cuota por corte desde la compra); `estadoTDC` lo resta de `alCorte` y de `deudaCorte`/`proxCobro` (`deudaHoy` sigue siendo la deuda total). `comprasMeses(S, tdc, hoy)` = compras a meses vivas y "el golpe" (cuotas pendientes) para liquidarlas hoy; fila "Liquidar meses hoy" en la tarjeta de Cuentas. Solo lectura.
- Compras de tarjeta sin pago: `comprasSinProgramar(S, tdc, hoy)` = gastos de la TDC del estado actual y el anterior sin `progId` ni programado con `compraId`; salen en el Desglose con "Programar" → `programarPagoCompra` (pago único al día límite de su estado de cuenta, `compraId` = el gasto).
- Compra a meses con tarjeta capturando el total: `compraTarjetaMeses(S, {tdc, total, cuotas, from, cat, fecha, note})` = gasto completo en la TDC + programado `count` de `ceil(total/cuotas)` desde `from` cada día límite, empezando en el del estado de cuenta de la compra (`corteDeCompra`). En Nuevo gasto con TDC: "¿Cómo la pagas?" (contado / N meses); también el tipo "Compra a meses" acepta TDC.
- "+ Movimiento" de tarjeta/deuda: dos botones, Nuevo gasto / Aplicar un pago. Aplicar un pago lista: liquidar compras a meses (`liquidarMeses(S, progId, fecha)`: pago por `restante` con `liquida: progId`, sin schedRef para que cuente hoy, y `end` del programado = día antes de su próxima cuota; atómico), pagar ya un programado hacia la cuenta (`registrarProg`), compras sin programar (se programan hoy y se registran) u otro monto. `msiDiferido` topa cada compra a lo que falta pagar (cuotas + liquidación hasta el corte).
- Pagos de tarjeta: `pagosTarjeta(S, hoy)` / `pagosTarjetaEn(S, q, hoy)` = lo que falta pagar del corte actual y del siguiente (estimado) para no generar intereses, menos lo ya programado hacia la tarjeta. NO está dentro de `reporteQuincena`: Inicio (cierre proyectado, lista Pendiente) y Repartir lo restan aparte.
- Sincronización: `fusionar(base, local, remoto)` junta por id (txs, cuentas, cajitas, programados, conciliaciones, categorías, horas) y settings/plan; compara con `mismo()` (ignora orden de llaves y null, la nube reordena). `pr2_base` = última versión de la nube vista; sin base o con conflicto se pregunta como antes. `sb()` lee texto: Supabase contesta 201 vacío.
- Categorías: `agregarCategoria/editarCategoria/borrarCategoria` (borrar solo sin usos). `categoriaPorConcepto` usa historial y si no, palabras comunes (`PALABRAS`). La app se recarga sola al activarse un SW nuevo (`controllerchange`); la versión se ve en Más. Aviso de versión nueva: el script de registro pide `sw.js` sin cache al abrir y al volver a la app; si su `pr2-vN` es mayor que el `core.js?v=` de la página, muestra `#nueva` con "Actualizar" (quita el SW de /v2/ y los caches `pr2-` como la página de reparación, y recarga con `?r=`). El SW no intercepta `sw.js`.
- Versión de la app: el número del cache en `v2/sw.js` (`pr2-vN`) y el `?v=N` del import de core.js en `v2/index.html` DEBEN ser iguales y subirse juntos en cada publicación (hay prueba). El registro del SW va en un `<script>` aparte, antes de la app. Página de reparación: `/r/v2/` (fuera del alcance de ambos SW): quita el SW y los caches `pr2-` sin tocar localStorage.
- Presupuesto variable: `variableRestante(S, r, hoy)` = tope − gastado − programados pendientes de hormiga/salidas (para no contarlos doble). Inicio lo resta del cierre proyectado (junto con `pagosTarjetaEn`) y Repartir lo reserva. No está dentro de `reporteQuincena`.
- Fondo de emergencia: `fondoEmergencia(S, hoy)` = N meses de `planMensual().gasto` (fijos + hormiga/salidas + pagos de deuda) + colchón %, contra el patrimonio. N y colchón en `settings.emergencia = { meses, colchon }` (Más; por defecto 6 y 10). Calculado, no se guarda; es la parte "patrimonio" (15) del puntaje.
- Conciliación semanal: `porConciliar(S, hoy)` = cuentas débito/ahorro/tdc con 7+ días sin conciliar (o nunca). Sin avisos, el botón del encabezado dice "Conciliar (n)" y su hoja las lista; al conciliarlas vuelve a "Todo cuadra". Solo recordatorio.
- Págate primero real: `ahorroReal(S, hoy, n)` = por periodo y en promedio ponderado, apartado ÷ ingreso base (`ahorroPeriodo`). Inicio lo muestra ("X% real", "Tu promedio real" → hoja por periodo). Solo lectura.
- Camino a Padre Rico: `camino(S, hoy)` → `{nivel 0–4, niveles, sugerido}`. Niveles en orden: Control (flujo > 0) → Fondo de emergencia → Tu dinero trabaja (meta fijada, al día, ingreso pasivo) → Padre Rico (meta lograda). `sugerido` = ahorro por periodo (flujo libre, o Págate primero) hacia el fondo; cubierto el fondo, lo que pide la meta. No cambia el puntaje.
- Meta a largo plazo (retiro/herencia): `settings.metaPatrimonio = { monto, desde, fecha?, nombre? }` (solo la meta). `avancePatrimonio(S, hoy)` calcula base (patrimonio al día `desde`), falta, avance, por periodo, ritmo y `hitos` (3, 5, 10 años, lineales). Tarjeta Patrimonio de Cuentas. No entra al puntaje.
