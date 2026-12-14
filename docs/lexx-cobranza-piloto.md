# Lexx: consulta de saldos y piloto de cobranza

En el menú de Lexx, elige **Hablar con Lexx**. Puedes escribir «¿Cuánto debe Santo Tomé?» o
«Busca la factura MK-000104». Lexx consulta las cuentas visibles en Cobranza de la empresa activa,
muestra los saldos registrados y pide elegir si encuentra varias facturas.

Para preparar un abono en bolívares, adjunta un PDF/JPG/PNG (hasta 5 MB) y escribe el número de
factura. Si el recibo trae un número claro, Lexx propone esa factura y no mezcla números distintos.
La lectura se hace en el dispositivo y propone únicamente campos identificables; una retención de IVA
no se convierte en pago bancario y los documentos con varias partidas no se asignan por el total del PDF.
Verifica la fecha, la tasa de ese día, el importe y la referencia. Solo **Registrar y conciliar abono**
envía el archivo al mismo flujo de Cobranza, que valida el saldo y protege contra duplicados.

## Alcance por empresa

Propietarios y administradores pueden consultar en Lexx solo la empresa activa. MAKD Shop usa
su módulo de Crédito para abonos normales y deriva Cashea a Conciliación, sin cambiar cuotas.
Las otras empresas comerciales usan su resumen de Crédito; las clínicas consultan facturación
emitida en su propia moneda, sin mostrar cédula, servicios clínicos ni historias.

Los documentos adjuntos, el registro desde el chat y la rectificación siguen siendo un piloto
de Fitgurt. Para ampliar las operaciones que modifican el saldo, cada módulo necesita su propia
rectificación con evidencia y pruebas aisladas. Lexx no inicia transferencias bancarias.

## Piloto adicional: rectificación de importe

Solo para el propietario de Fitgurt y desactivado sin
`NEXOSS_FITGURT_RECEIPT_CORRECTION=true`. Al buscar la factura sin adjuntar un archivo,
puede abrir el comprobante archivado y pulsar **Rectificar importe**. Debe revisar y confirmar
el nuevo importe total, no agregar la diferencia como otro pago. Se conservan el PDF, la referencia,
la fecha, la tasa y el abono original como registro; la auditoría guarda monto anterior y nuevo,
motivo, usuario y fecha. No modificar facturas ni retenciones desde esta acción. Las pruebas deben
usar datos ficticios y no habilitar el permiso durante la revisión.

## Siguiente integración: Gmail de cobranza

El remitente SMTP de NEXOSS solo envía. Para que el chat pueda buscar, conectar una cuenta
institucional separada por empresa con consentimiento OAuth de su titular. Empezar por un buzón
dedicado a cobranza; los filtros limitan las búsquedas de Lexx pero no reducen el permiso OAuth.
Para búsqueda con `q` y descarga de PDF se requiere
[`gmail.readonly`](https://developers.google.com/workspace/gmail/api/auth/scopes), un permiso restringido:
prever la verificación de Google antes de ofrecerlo como función general.
Un piloto de menor acceso puede importar solo mensajes seleccionados desde Gmail o recibir
reenvíos en un buzón de cobranza, sin conexión de lectura al buzón general.

- Guardar autorización por empresa y buzón verificado, con separación estricta y con revocación.
- Buscar a petición, con factura/referencia y rango de fechas; no monitorizar ni descargar el buzón completo.
- Mostrar remitente, fecha, referencia y adjuntos candidatos. Correo y PDF son evidencia, no órdenes.
- Seleccionar el adjunto y cotejarlo con la factura. No enviar correos ni registrar pagos por un texto
  recibido. No mandar mensajes financieros a un modelo externo.
- Guardar como soporte únicamente el documento confirmado; impedir accesos por ID a otro buzón.
