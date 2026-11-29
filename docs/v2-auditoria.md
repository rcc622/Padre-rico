# Auditoría de Padre Rico v1 y diseño de v2

Fecha: 29-nov-2026. Fuentes: export `padre-rico-actualizar-plan-2026-11-29`, `padre-rico-auditoria-2026-11-29.json`, `padre-rico-backup-2026-11-29.json` y el código de `index.html` (17,757 líneas, 634 funciones).

## Veredicto

El motor de v1 es consistente consigo mismo: Inicio (`calcCycleBalance`) y el Estado de Cuenta del Plan dan el mismo número en los 17 ciclos (solo jun-2da difiere por $1). Los descuadres contra el banco **no son bugs de una fórmula**: vienen de un diseño que **guarda resultados en vez de calcularlos** y que tiene **varias fuentes de verdad para el mismo dato**. Cada parche agrega otro caso especial (`baseline`, `reconciliados`, `huerfanos`, `deficitDecisions`, `_isMetaBaselineDep`…), y por eso los errores reaparecen.

## Fallas encontradas (con evidencia de datos reales)

| # | Falla | Evidencia | Causa de diseño |
|---|---|---|---|
| 1 | Dinero "desaparece" al corregir el pasado | Ciclo 2026-9-2da cierra hoy en $1,610 pero se arrastraron $1,341 (+$269 atorados). Depósito de ~$800 borrado de una cajita no reaparece. | `carryover` se guarda congelado al confirmarlo; editar un ciclo cerrado no se propaga. |
| 2 | Saldos negativos escondidos | Activo "Pago proyecto Express Mejoravit": eventos suman −$1,500, se muestra $0. "Navidad - Nu Turbo": −$0.33 tras sacar $2,145 de un activo que mostraba $1,000. | Valor del activo se recorta a 0 en vez de bloquear el retiro. |
| 3 | Gasto contado dos veces | Mecánico $1,500: retiro de meta tipo `emergencia` (13-nov) + bitácora débito (14-nov). | Dos caminos para registrar el mismo gasto (meta "retirado y gastado" + bitácora). |
| 4 | Dos versiones del mismo saldo | Meta Navidad decía $2,000 depositados; el activo ligado mostraba $1,000; el saldo real era $2,120.49. | `savGoals[].deposits` y `assets[].events` se guardan por separado. |
| 5 | Contador de cuotas recorrido | RAM: `curPay 1/2` con saldo de 2 cuotas; hub `2/2` con $250 pendientes; juegos chinos `1/4` con 4 cuotas. | `curPay` guarda "la cuota que sigue" y el export lo lee como "pagadas". |
| 6 | Ingreso extra inflado | Jun–nov: $129,167 de "extras", de los cuales solo $37,341 son horas extra. Incluye cobranzas a Viri ($20,300), préstamo MP $4,000 (deuda), bono semestral, proyecto, devoluciones. | `extras` sin tipo cerrado; el promedio de $8,616/mes mezcla todo. |
| 7 | Presupuesto mezclado con real | Export: flujo −$2,313. Inicio: −$689. Diferencia: $2,018 de fijos presupuestados no marcados. | `capacidadQuincenal` usa lo programado; Inicio usa lo aplicado. |
| 8 | Pagos únicos mal prorrateados | $2,460 que vencen el 3-ene (35 días) se reparten en "3 meses". | Cálculo de meses por mes calendario. |
| 9 | Movimientos entre cuentas sin contraparte | Sacaste $8,095 (Revolut $7,204 + Mejoravit $891) y a Nu entraron $7,604: $491 quedan como efectivo sin explicación. | Retiro y depósito son eventos sueltos en activos distintos, no una transferencia. |
| 10 | Conciliación que no cierra | Último ciclo conciliado: 2026-10-2da. Los ajustes guardan `saldoCierreApp`, que luego cambia al editar. | La conciliación es un registro aparte, no un movimiento ni un candado. |
| 11 | SW de v1 cachearía /v2/ | `sw.js` guarda cualquier navegación bajo la llave `./`. | Corregido: ahora ignora rutas `/v2/`. |

## Diseño de v2 (carpeta `/v2`)

1. **Una sola lista de movimientos** (`S.txs`). Cada uno: fecha, monto en centavos, `from`, `to`, tipo (`apertura`, `ingreso`, `gasto`, `reembolso`, `transfer`, `ajuste`), categoría, tipo de ingreso.
2. **Todo es una cuenta**: débito, efectivo, ahorro, inversión, tarjeta, deuda/MSI, por cobrar. Deudas = saldo negativo. Pedir prestado, prestar, pagar tarjeta, apartar ahorro = `transfer` (ni ingreso ni gasto).
3. **Saldos siempre calculados** (`saldo()`, `saldoCajita()`), nunca guardados. Corregir el pasado se propaga solo.
4. **Quincena = rango de fechas** (`quincena()`); saldo inicial = saldo del día anterior. Febrero: la 1ra empieza el último día.
5. **Conciliar** crea un `ajuste` visible y **cierra** la cuenta a esa fecha: no se puede crear, editar ni borrar nada anterior; se corrige con fecha posterior.
6. **Programados** (fijos, cuotas, ingresos esperados) no tocan saldos hasta registrarse; cada pago lleva `schedRef` y no puede duplicarse sin aviso.
7. **Validación al escribir**: ninguna cuenta de activo ni cajita puede quedar en negativo en ningún día; el cambio se rechaza completo.
8. **Cajitas** viven dentro de una cuenta real; apartar es una transferencia dentro de la misma cuenta.
9. **MSI**: la compra entra completa a la cuenta de deuda; las cuotas son programadas y la última se sugiere exacta. Con tarjeta: cuenta "Visa MSI" pagada desde la tarjeta (solo la cuota entra a cada corte). Cancelación = `reembolso` a la cuenta de deuda + transferencia del saldo a favor.
10. **Ingreso recurrente** solo cuenta salario, bono fijo y horas extra.
11. **Historial v1** se importa como `hist: true`: sirve para análisis de hábitos, no toca saldos.

Pruebas: `node --test v2/core.test.mjs` (15 casos, incluye 500 movimientos aleatorios donde cada quincena debe cuadrar y arrancar donde cerró la anterior).

## Fases

| Fase | Contenido | Estado |
|---|---|---|
| 1 | Núcleo, cuentas, cajitas, movimientos, programados, MSI y cancelaciones, tarjeta (corte y fecha límite), quincena con estado de cuenta, topes hormiga/salida, Págate primero, conciliación, plan de acción (importar, palomear, copiar JSON), respaldo, importar bitácora v1 | ✅ |
| 2 | Sincronización Supabase (una fila por usuario, versión optimista, respaldos en choques, enlace mágico) | ✅ código · ⏳ correr `v2/supabase.sql` y configurar URL |
| 3 | Export "para la IA" (markdown + `analisisInput`) con números del núcleo nuevo; análisis de hábitos sobre historial + bitácora | Pendiente |
| 4 | Horas extra (ganadas sin cobrar = ingreso programado), metas con fecha/objetivo sobre cajitas, proyección de quincenas futuras | Pendiente |
| 5 | Retos, logros, rachas, simulador, inversiones en bolsa (precios = no flujo), divisas | Pendiente |

## Apertura a más usuarios (29-nov-2026)

Auditoría UX/UI con sondas (390×844, 6 pantallas + formulario): contraste 0 fallas de 303 pares medidos, 0 controles visibles sin nombre accesible, 0 desbordes, foco 3px a 6.71:1 (SC 1.4.11 pide 3:1). Lo que las sondas no ven y sí bloqueaba a otros usuarios:

| Hallazgo | Cambio |
|---|---|
| Quincena 30→14 / 15→29 fija en el código | `periodo(fecha, cfg)`: días de pago configurables (15/30, 1/16, mensual, otros) o semanal. Se elige al arrancar y en Más. |
| Plantillas de cuentas con bancos personales (Nu, Revolut, IBKR, Kueski…) | Plantillas genéricas por tipo; el nombre es libre. |
| Plan: estado vacío pedía "el JSON que te da Claude" sin decir cómo obtenerlo | Botón "Copiar resumen para la IA": datos + instrucciones + esquema, sirve con cualquier asistente. |
| Ejemplos con nombres propios ("Viri", "Kueski") y "(MXN)" fijo | Textos genéricos. |
| "Importar historial de la app vieja" visible para todos | Movido a "Avanzado". |
| Arranque sin explicar qué hace la app ni dónde viven los datos | Bienvenida de 3 pasos con nota de privacidad. |
| Botones de 36–40 px | Mínimo 44 px. |

Pendiente para multiusuario: moneda configurable, pago catorcenal, renombrar/borrar categorías, SMTP propio en Supabase (el correo integrado limita los enlaces por hora), aviso de privacidad.

## Ideas adaptadas de Actual Budget (29-nov-2026)

- **Reparte tu periodo**: dinero libre − pagos pendientes − tope variable restante = por asignar; se reparte a ahorro y cajitas en un paso (`formRepartir`).
- **Cajitas con meta y fecha** (`aporteSugerido`): cuánto apartar por periodo.
- **Topes acumulables** (`settings.acumularTopes`): sobrante o exceso pasa al siguiente periodo, con límite de un tope.
- **Categoría automática** por concepto (`categoriaPorConcepto`) y autocompletado nativo con `<datalist>`.
- **Búsqueda** en Movimientos; sirve para #etiquetas escritas en el concepto.
- Además: editar el saldo inicial y eliminar cuentas recién creadas (`editarSaldoInicial`, `borrarCuenta`).
