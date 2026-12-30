# Laboratorio local: cobro Binance Pay de NEXOSS

**Sin validez fiscal. Ningún acceso a Binance ni a Neon real.** Esta pantalla solo existe bajo `tests/`, no hay página en NEXOSS ni endpoint de simulación en un servidor web, no existe posibilidad de activar el laboratorio mediante una variable del hosting. Las credenciales y transferencias son literales de prueba y la función de fetch se reemplaza dentro del propio proceso de pruebas. Las pruebas abren una base nueva en memoria y la cierran al terminar.

## Ejecutar

Con Node 22+ y dependencias de NEXOSS disponibles, instala `@electric-sql/pglite@0.6.4` y `happy-dom@21.0.4` en un directorio temporal separado, no en dependencias de aplicación. Señala las entradas de ambas bibliotecas:

```sh
PGLITE_ENTRY=/tmp/test-deps/node_modules/@electric-sql/pglite/dist/index.js \
HAPPY_DOM_ENTRY=/tmp/test-deps/node_modules/happy-dom/lib/index.js \
node --import tsx --test tests/binancePayPreview/preview.test.tsx
```

El segundo test se omite si falta alguna de las dependencias. El primero solo necesita PGlite. No se incluyen silenciosamente estos casos opcionales en CI como si se ejecutaran: documentar los resultados explícitos y la versión de los motores. La fase anterior (PR #221) cubre pruebas unitarias y PostgreSQL real de CI en scripts existentes.

## Comportamiento demostrado

- Entrada de ID de transacción e importe mediante un componente React, usando para el segundo medio de pago el `SaleBankTransferFields` real de Facturación y las funciones existentes de validación de transferencias y totales.
- Fixture de verificador auténtico: el backend de prueba llama al código de firma y validación de la fase 1 con un proveedor sintético de respuesta estricta. Al emitir vuelve a comprobar cada referencia y **no** confía en el estado verde del navegador.
- Venta de **55 USD**: recibir 55 USDT es solo equivalente de prueba, con tasa sintética **1,00 USD/USDT**. Venta mixta de 22 USDT + 33 USD por otra transferencia, saldo restante mostrado en USD; en el registro sintético el activo USDT y su valoración USD son campos independientes.
- Verificar o cambiar de borrador no reserva dinero, correlativo ni existencias. La emisión simulada guarda el claim único, venta con siguiente correlativo (función real `nexoss_invoice_checkout`) y stock en una sola transacción. Si falla el stock posterior al claim, se revierte incluso el correlativo y la referencia sigue sin usar.
- Reintento del mismo borrador y mismos datos es idempotente; el mismo ID con otros datos se rechaza. Otra venta con la misma referencia o dos líneas con el mismo pago son rechazadas.
- Después de emitir, nueva factura sin pago anterior ni transferencia; se impide cambiar empresa/borrador mientras emite y se descarta un resultado tardío de verificación al cambiar de empresa o borrador. Confirmación de prueba explícita; no representa facturación real.

El laboratorio no reemplaza `PointOfSale.tsx` ni registra rutas en `server.ts`. Su backend es una implementación acotada para poder probar el contrato. No se debe trasladar al servidor real ni convertir en ruta de mock. Todavía faltan autenticación/autorización de la ruta definitiva, esquema de persistencia real, el vínculo con todas las vías de escritura y decisión contable indicada abajo.

## Auditoría técnica de corte y antecedentes (código, sin consulta a datos reales)

- `src/data/initialData.ts` y `server.ts`: la cuenta histórica **Binance USDT** se declaró con moneda **USD**. `src/types.ts` admite en `Currency` solo USD/Bs. El POS usa tasa 1 para cualquier cuenta no Bs y en pago único ni siquiera requiere referencia para Binance (`PointOfSale.tsx`, tramo finalPayments). Los pagos mixtos aceptan referencia opcional; puede haber ventas previas con importe sin ID. Un importe antiguo o un texto libre no demuestra si una transferencia ya fue imputada.
- `server/db.ts` (construcción del Diario): usa `monto_equivalente_usd` para contabilizar la cuenta receptora. No distingue por sí solo token USDT de dinero USD. `CurrencyPurchaseMethod` contempla Binance P2P y `StoreContext.addCurrencyPurchase` abona conversiones al saldo de la cuenta Binance. Son movimientos de tesorería, no cobros de clientes: riesgo confirmado del modelo de datos, no evidencia de un duplicado específico.
- La ruta principal `POST /api/sales` escribe `pagos`; `PATCH /api/sales/:id` también puede reemplazarlos. Además existen helpers de persistencia `saveSaleAndDeductStock` e `insertSale`, `POST /api/db/seed` (importación) y `POST /api/store/sync` (snapshot). Los pagos de cobranza viven separadamente en `nexoss_collection_payments`; conciliación Cashea también actualiza pagos. Añadir un verificador solo en el modal no impide que otras rutas asignen o editen el mismo pago. En la fase activa se deben evaluar/precintar todas las escrituras para el método Binance, sin afectar las demás, y mantener la evidencia incluso en anulaciones.
- **Propuesta de corte**, aún no aplicada: identificar una cuenta dedicada de Binance Pay para MAKD, verificar su UID con acceso de solo lectura y no utilizarla para P2P ni otras empresas. Reconciliar histórico de ventas (incluidas anuladas, notas y pagos mixtos), abonos, conciliaciones, saldo de apertura, movimientos manuales, conversiones P2P y respaldo de referencias. Un informe de solo lectura debe distinguir referencias explícitas, faltantes y repetidas. No asumir que las faltantes están libres; cuando sea imposible adjudicarlas, no habilitar verificación retroactiva.
- Después de aprobar la política contable, fijar un **instante UTC de corte futuro** y guardar la identidad exclusiva del receptor y su saldo de apertura conciliado. La ruta definitiva solo aceptará transacciones posteriores al corte con ID exacto; bloquear entrada manual del nuevo método desde ese instante, inclusive importación/edición/abonos. Conservar las referencias históricas conocidas como utilizadas o excluidas; nunca borrar ventas ni inventar IDs. Si el receptor es compartido o no se puede separar el inventario de pagos, detener el piloto.
- Acordar la equivalencia USDT→USD al cobrar (fuente, momento, tasa y precisión; no paridad garantizada), conservar cantidad original USDT y su equivalente USD/Bs de forma separada y aplicar las diferencias/comisiones en cuentas de tesorería. El laboratorio solo demuestra **aritmética ficticia** 1 USDT=1 USD, no una recomendación de valuación. Antes del uso real, prueba contable de liquidación, reversión, diferencia cambiaria, cobranza e historial.
- Bloqueos: sin evidencia de credencial autorizada, cuenta exclusiva, saldo y pagos antiguos conciliados, política de tasa o protección de todas las vías de escritura, **no habilitar en producción**. Esta fase no toca ninguna de esas fuentes reales y no efectúa cambios fuera del directorio de pruebas.
