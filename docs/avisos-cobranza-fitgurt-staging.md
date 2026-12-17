# Fitgurt: avisos internos de cobranza (previsualización)

Este borrador no registra rutas, cron, suscripciones ni correos en producción. No despliega ni modifica el cobro. El adaptador de entrega se prepara aquí, pero queda apagado y sin conectar.

## Reglas cubiertas

- Cobro / abono: solo al verificar una fila persistida en el libro de pagos, no desde un OCR, recibo sin conciliar ni retención. Expone monto real recibido, retención aparte y saldo actual. Con saldo cero, informa que la factura quedó saldada.
- Resumen desde las 8:00 a. m. de Caracas: saldo positivo de facturas vigentes con fecha de vencimiento anterior al día local; opción para hoy y los siguientes tres días. Consulta el mismo libro de abonos y retenciones. Excluye anuladas, saldadas, Cashea pendiente y liquidaciones bancarias pendientes. Las facturas sin vencimiento guardado se cuentan separadas como «sin vencimiento registrado». No inventa plazos.
- Destinatarios: resolver de nuevo membresías vigentes y correos verificados del tenant, más un opt-in registrado para el tipo de aviso. Administración/propietario: contenido de cobranza ya autorizado. Caja: solo aviso genérico sin cifras ni factura, mientras no tenga permisos de Cobranza. La previa por membresía es independiente del adaptador operativo: el adaptador usa únicamente los dos buzones verificados y aprobados en la configuración de Fitgurt (ver abajo). Ningún correo se toma de cliente/proveedor ni del historial de una factura.
- Idempotencia: por empresa, tipo, destinatario y fecha local o ID del pago. Una clave reservada sin confirmación no se reenvía automáticamente. Revisar con el proveedor si hubo entrega; no asumir que un timeout significa que no se envió.

## Configuración del adaptador interno

Solo el arranque del trabajador de Fitgurt lee estas variables del servidor. No es una API de configuración, no existe ruta pública y el trabajo programado no acepta destinos, alcance, fechas ni roles.

| Variable | Alcance |
| --- | --- |
| `NEXOSS_FITGURT_NOTICE_DELIVERY` | Requiere el valor exacto `true`; sin él no consulta ni envía. |
| `NEXOSS_FITGURT_NOTICE_ADMIN_TO` | Buzón institucional de Macizo Natural autorizado para detalle de cobranza. |
| `NEXOSS_FITGURT_NOTICE_SELLER_TO` | Buzón autorizado de ventas. Solo tiene una señal genérica, con o sin acceso a NEXOSS: no se le concede membresía ni se incluyen montos, nombres, fechas de facturas o enlaces a expedientes. |
| `NEXOSS_FITGURT_NOTICE_UPCOMING` | Con `true`, agrega próximos vencimientos al resumen de Administración. |
| `MAIL_FROM_NOTICES` y configuración de Resend del servidor | Remitente de avisos de #160. Si está desconfigurado el adaptador no arranca; no cae al remitente de invitaciones. |

No se guardan estos destinatarios en el repositorio. Usar dos buzones independientes verificados; el adaptador rechaza listas de destinatarios, duplicados y alias de puntuación/+ de Gmail. Si usan reenvío o alias de otro proveedor, la independencia debe confirmarse antes de activarlos. Requiere recargar el trabajador para aplicar una corrección de destinatarios.

Invocar `runDaily()` desde un programador interno a las 08:00 Caracas; el reloj es del servidor. `runCommittedPayment(id)` solo desde el consumidor de pagos persistidos de Fitgurt; verificar el ID contra el libro antes de componer. No usar IDs ni destinatarios pasados por un HTTP público. El adaptador devuelve sólo conteos (planeados, aceptados, omitidos o por revisar). «Aceptado» significa aceptado por Resend, no confirmado en bandeja. Una falla incierta o un proceso interrumpido quedan sujetos a revisión, sin reintento automático que pueda duplicar correos.

## Antes de activar

1. Consultar los pagos después de la confirmación de las rutas de abono manual y conciliación del comprobante, incluyendo ID exacto. No activar desde borradores OCR ni desde la retención. Para no perder eventos entre el commit y el correo, guardar un evento/outbox junto al pago o efectuar seguimiento con un cursor transaccional durable. No usar marcas de tiempo de la solicitud como clave de abono.
2. Ejecutar la consulta con un tenant Fitgurt resuelto de forma independiente y sesión local a ese tenant. No pasar el conector de la base de datos global ni conectar desde una compañía que otra persona tenga abierta. No hay vínculo al saldo de otros tenants. Consultar vencimientos desde el seguimiento guardado (por despacho); las cuentas sin seguimiento deben revisarse en lugar de darles fecha arbitraria.
3. Antes de enviar, verificar de nuevo los dos buzones aprobados para Fitgurt. Si se activa otro flujo por membresías, revalidar rol, estado activo, verificación del correo, opt-in y combinación de ID y dirección. Instalar el registro de entrega mediante migración explícita únicamente en el almacén aislado. Hacer prueba sintética de 8 a. m. Caracas, comprobante registrado dos veces, pago/IVA concurrente y posterior anulación.
4. Usar el remitente operativo de PR #160 y no el de invitaciones. Probar con destinatarios internos expresamente aprobados. Usar una tarea durable que no dependa de una sesión web o de que el servidor esté despierto.

El aviso «comprobante pendiente de conciliar» necesita un registro de comprobantes pendientes persistente. La ruta actual solo guarda el archivo junto con un abono ya conciliado; tratar esos adjuntos como pendientes produciría avisos erróneos.

## Verificación

```sh
node --experimental-strip-types --test server/collections/fitgurtNotices.test.ts server/collections/fitgurtNoticeDelivery.test.ts
npm run lint
```

Para habilitar ambas pruebas SQL locales, establecer NEXOSS_TEST_PGLITE_MODULE a la URL o ruta absoluta del módulo PGlite instalado en el entorno de prueba. No usa datos de producción ni credenciales.
