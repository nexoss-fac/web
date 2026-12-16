# Recepción unificada de Intermed
- Activación explícita por ID verificado de la empresa de Salud en `NEXOSS_UNIFIED_RECEPTION_COMPANY_ID`. No usar el nombre visible como control. Sin variable el comportamiento no cambia.
- Los registros anteriores se leen directamente desde la base operativa del tenant en Recepción → Facturación → Pagos anteriores. No hay copia, borrado, nuevo correlativo, nuevos asientos ni nueva factura. La pestaña anterior se oculta y se bloquean sus dos rutas de escritura únicamente para la empresa activada.
- Cargo clínico nuevo: presupuesto → Pendientes → emitir cuenta interna. El abono se registra desde Emitidas y abonos. Cuenta histórica con saldo y sin vínculo comercial: abonar contra el registro original. Si ya está vinculado a una venta, no se calcula ni aplica otro saldo en este panel: la venta original sigue siendo el origen.
- La pantalla histórica no entrega notas ni detalle clínico. Solo administración y caja. Ventas comerciales no se migran y el portal Intermed externo queda sin cambios.
- Antes de activar: verificar el ID y una base aislada para Intermed, cruzar totales por moneda y estado en modo lectura, revisar pagos vinculados o sin coincidencia, y validar con datos ficticios caja, rol médico, dos abonos simultáneos, reintentos y transición de parcial a pagado. No fusionar por coincidencia de nombres o montos.
- Antes de revertir a la pantalla anterior, comprobar los abonos realizados en Recepción: permanecen en la misma tabla histórica. No eliminar ni restaurar datos para revertir la interfaz.

Pruebas dirigidas: `node --experimental-strip-types --test server/routes/clinicReception.test.ts src/domain/clinicBilling.test.ts`. Las pruebas HTTP usan una base simulada; no demuestran concurrencia de PostgreSQL real.
