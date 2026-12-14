# Lexx: piloto de cobranza en Fitgurt

En el menú de Lexx, elige **Hablar con Lexx**. Puedes escribir «¿Cuánto debe Santo Tomé?» o
«Busca la factura MK-000104». Lexx consulta las cuentas visibles en Cobranza de la empresa activa,
muestra los saldos registrados y pide elegir si encuentra varias facturas.

Para preparar un abono en bolívares, adjunta un PDF/JPG/PNG (hasta 5 MB) y escribe el número de
factura. Si el recibo trae un número claro, Lexx propone esa factura y no mezcla números distintos.
La lectura se hace en el dispositivo y propone únicamente campos identificables; una retención de IVA
no se convierte en pago bancario y los documentos con varias partidas no se asignan por el total del PDF.
Verifica la fecha, la tasa de ese día, el importe y la referencia. Solo **Registrar y conciliar abono**
envía el archivo al mismo flujo de Cobranza, que valida el saldo y protege contra duplicados.

Este piloto es para propietarios y administradores de Fitgurt. No consulta correos ni ejecuta órdenes
fuera de cobranza. No crea una transferencia bancaria ni permite modificar abonos preexistentes.
