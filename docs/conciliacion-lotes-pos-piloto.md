# Conciliación de lotes POS — primer piloto MAKD Shop

## Alcance
Vista previa en Finanzas → Conciliación Bancaria. Solo propietario/administrador de MAKD Shop. No añade endpoints, migraciones, persistencia, cambios a ingresos, egresos, facturas, saldos o stock. No altera el conciliador automático existente. El formulario se descarta al cambiar de empresa.

## Uso
1. Importar el extracto oficial con la función existente, en el entorno de pruebas; registrar solo créditos no conciliados.
2. Indicar comercio, terminal, lote, banco y últimos dígitos de la cuenta, fechas de ventas/cierre/acreditación.
3. Transcribir bruto, comisión y retención documentados (escribir cero explícito cuando aplique).
4. Pegar las líneas del cierre como `referencia;importe` en Bs, sin separador de miles. Una por línea.
5. Pegar las referencias exactas de acreditación (una por línea). No hay búsqueda por importe sin referencia.
6. Comprobar lote. El cálculo usa céntimos, compara vouchers de pagos POS de ventas completadas del período (fecha Caracas), y créditos pendientes del mismo banco en el período de acreditación. No utiliza las referencias de pago móvil, Cashea, ni pagos convertidos desde USD. Un voucher o movimiento ambiguo no se considera válido.
7. Revisar todos los resultados y la diferencia. "Cuadra" es una coincidencia numérica provisional, no una conciliación contabilizada.

## Ejemplo ficticio
- Cierre 1000 Bs por dos vouchers 600 + 400; comisión 20 y retención 10; neto 970.
- Dos abonos de 500 y 470 dan coincidencia. Un abono de 500 da parcial; ninguno da sin depósito; 1000 da diferencia +30.
- Un depósito ya relacionado, un débito o una coincidencia duplicada requiere revisión.

## Bloqueos para fase operativa
- Obtener un cierre real de punto y sus movimientos de extracto (sin números de tarjeta ni datos personales). Identificar formato, banco, afiliación, número de terminal, moneda y referencia de liquidación. Confirmar si las comisiones/retenciones vienen descontadas o debitadas por separado.
- El POS histórico no registra terminal/afiliación/cuenta por pago. El extracto existente identifica banco, no una cuenta única. Coincidencia por banco, fecha, referencia y monto no certifica identidad del terminal ni titularidad de la cuenta.
- Implementar importación y persistencia por empresa con esquema de lotes/terminales/cuentas y vínculo único de pagos y movimientos (impedir reutilización entre cierres), permiso backend, transacción, idempotencia, auditoría, reversión y cierre aprobado.
- Definir cuentas contables con responsable contable, verificando el tratamiento de IVA y otras retenciones y evitando duplicidad de ingresos. Un pago neto no se vuelve venta.
- Antes de habilitar en producción: CI exacto sobre base actualizada, pruebas de PostgreSQL multiempresa y de concurrencia para las escrituras, pruebas de importación de los formatos reales y validación del piloto.
