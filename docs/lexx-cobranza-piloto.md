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

### Configurar el piloto de Gmail

El conector de este PR está **desactivado por defecto**. No reusa el acceso de ChatGPT, la
sesión de Google del sistema ni las credenciales SMTP. Antes de habilitar una empresa:

1. Crear o elegir un Gmail **exclusivo** de comprobantes. Usar su dirección principal, no un
   alias, y crear la etiqueta de usuario «Cobranza Lexx». Etiquetar o reenviar a ese buzón solo
   los comprobantes autorizados. No reutilizar la misma dirección entre empresas.
2. En un proyecto de Google Cloud de NEXOSS, habilitar Gmail API, preparar el consentimiento
   de solo lectura y registrar la URL HTTPS de retorno `/lexx/gmail/return` del entorno
   exacto en el cliente OAuth web. Hacer las primeras pruebas con cuentas ficticias
   autorizadas como usuarios de prueba. Verificar los requisitos de Google antes de publicar.
3. En los secretos del entorno configurar `NEXOSS_LEXX_GMAIL_CLIENT_ID`,
   `NEXOSS_LEXX_GMAIL_CLIENT_SECRET`, `NEXOSS_LEXX_GMAIL_REDIRECT_URI` y una clave AES nueva
   de 32 bytes en base64 canónico en `NEXOSS_LEXX_GMAIL_TOKEN_KEY`. No copiar secretos a
   GitHub, al chat ni a las variables del frontend. En `NEXOSS_LEXX_GMAIL_MAILBOXES` configurar
   el mapa JSON de ID de empresa a correo exclusivo. Por último activar
   `NEXOSS_LEXX_GMAIL_ENABLED=true` solo en el entorno acordado.
4. El propietario abre **Hablar con Lexx → Correo de cobranza → Autorizar buzón en Google**.
   Google verifica la cuenta autorizada; NEXOSS comprueba que es la dirección principal exacta
   configurada y que existe la etiqueta. Se liga el consentimiento a esa empresa y al
   propietario que lo inició, con estado de un solo uso y PKCE.
5. Propietarios y administradores pueden buscar por referencia, factura o cliente (hasta ocho
   coincidencias con adjuntos de los últimos 180 días). Solo se exponen asunto, remitente, fecha
   y adjuntos PDF/JPG/PNG seleccionables de hasta 5 MB. No se guarda el texto del correo ni se
   envía a un modelo. Fitgurt puede pasar el comprobante al borrador; los otros sectores pueden
   descargarlo y seguir por su módulo. La búsqueda no registra ni rectifica pagos.
6. **Desconectar buzón** elimina la autorización guardada y solicita revocarla en Google.
   No borra los comprobantes ya archivados en una factura. Al reemplazar una cuenta o la
   clave, desconectar primero y conectar de nuevo. Si Google no confirma la revocación, retirarla
   también desde los permisos de la cuenta.

Deben pasar: consentimiento denegado, identidad de Gmail equivocada, enlace de otra empresa,
repetición del retorno, descarga fuera de la etiqueta, permisos de caja, revocación y ausencia de
escrituras en Cobranza durante la consulta. La prueba local usa un servicio Google simulado;
Google real requiere las credenciales y el consentimiento de cada propietario.
