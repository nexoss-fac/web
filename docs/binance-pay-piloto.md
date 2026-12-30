# Binance Pay: prototipo de verificación para MAKD Shop

Autorizado para pruebas de GitHub, **no desplegar**. Esta primera fase no registra rutas, no toca Facturación, no habilita la configuración al arrancar y no ejecuta migraciones. No se han consultado fondos ni cuentas reales. No presenta pagos ficticios como confirmados.

> Etapa de corte posterior: [contrato operativo no montado](binance-pay-corte-operativo.md). El verificador también requiere una política de empresa aprobada, corte UTC y valoración explícita (la bandera por sí sola no habilita). Las atestaciones y el acceso regional/egreso seguro son requisitos adicionales.

## Contrato y mecanismo

- Documentación oficial: [Get Pay Trade History](https://developers.binance.com/docs/pay/rest-api/Get-Pay-Trade-History). Ruta **GET** `https://api.binance.com/sapi/v1/pay/transactions`, autenticada con API key en cabecera y firma HMAC SHA256. Búsqueda por intervalo temporal, hasta 100 registros. La API indica dirección por signo; no autoriza una compra de divisas, una salida de fondos ni un retiro. Se limita la búsqueda piloto a las últimas 24 horas y se rechazan respuestas truncadas sin coincidencia.
- El servicio interno verifica coincidencia exacta del ID de transacción (no el teléfono, correo ni UID del pagador), importe positivo en USDT, tipo PAY o C2C de **Binance Pay**, UID receptor de MAKD verificado en el registro y timestamp dentro de la ventana. C2C aquí identifica la transferencia de Binance Pay; no el mercado Binance P2P, su cartera de financiación ni sus órdenes. No se acepta ningún tipo desconocido, devolución, remesa, payout o caja de regalo.
- Aritmética entera: dos decimales requeridos por el importe en factura; ocho decimales del proveedor. Un exceso de 0,00000001 USDT no se redondea ni se aplica. Un pago parcial representa una transferencia completa por el importe del tramo indicado; no se permite gastar una misma transferencia en varias facturas. Sin cotejar solo por monto.
- El módulo exige identidad de empresa/rol ya autenticada en el servidor; se restringe al ID de MAKD y al módulo de calzado. La configuración del receptor y la clave quedan en servidor, nunca llegan del navegador. El resultado interno no contiene nombre, correo ni teléfono de ninguna parte, ni credenciales. No hay registros de URL firmada ni cuerpo del proveedor. Sin mock accesible desde producción.
- `NEXOSS_BINANCE_PAY_PILOT_ENABLED` desactivado por defecto. Aun con el flag activo no hay rutas externas. Los futuros secretos `MAKD_BINANCE_PAY_API_KEY`, `MAKD_BINANCE_PAY_API_SECRET` y `MAKD_BINANCE_PAY_RECEIVER_UID` no están configurados. El UID debe ser el propietario de la cuenta autorizada, no un Pay ID cualquiera, ni el ID enviado por el cliente. Verificar acceso de solo lectura y restricciones IP/egress mediante entrada segura antes de usar; nunca solicitar claves por chat.
- No se ha comprobado que el endpoint esté habilitado para una cuenta concreta de Venezuela ni qué información expone su historial real. La API tiene peso UID 3000 por consulta; una futura ruta requiere límites de uso por cuenta/caja y gestión de errores 429 sin reintento automático agresivo.

## Claim durable (propuesta de fase siguiente)

`server/banking/binancePayClaim.ts` contiene DDL no instalado y parámetros de inserción. La tabla restringe la empresa a MAKD, clave primaria **transaction_id**, referencia diferida a factura y almacenamiento mínimo. Solo una caja puede reclamar la misma transacción. El claim no debe desaparecer al anular una venta; no se puede eliminar la factura referenciada. No utilizar `ON CONFLICT DO NOTHING`. Insertar el claim *antes* de asignar el correlativo, en la misma transacción que el INSERT de factura, descenso de stock y demás apuntes. Si cualquiera falla, revertir todo.

Las pruebas de motor PostgreSQL usan tablas ficticias y la función de correlativos de NEXOSS. Simulan transacción, duplicado, rollback, anulación y restricción de empresa. Una segunda prueba con PostgreSQL de CI simula dos cajas concurrentes. La unicidad entre empresas para el piloto deriva de una única cuenta/empresa habilitada y la restricción en SQL; **no** se debe reutilizar el mismo UID/credencial en otros tenants. Una expansión requeriría registro global de identidad/reclamación con diseño transaccional específico; no basta un índice por base separada.

## Resta antes de habilitarlo

1. Reconciliar los pagos antiguos registrados manualmente en la cuenta Binance USDT y definir corte/migración: si una transferencia antigua nunca tuvo referencia, no asumir que está libre. Mantener disabled hasta resolverlo.
2. Auditar la equivalencia USDT/USD y contabilidad de la cuenta Binance. Actualmente el verificador acredita exclusivamente USDT, pero no decide cómo contabilizar el valor USD; la política comercial debe quedar explícita y no ocultar posibles diferencias.
3. Integrar el POS de forma controlada: importe parcial/total, ID de transacción del comprobante y verificación independiente en el servidor al emitir. Validar suma de cobros, cambio/tasa si aplica y total de la factura; no consumir claims al comprobar. Mantener el ID de borrador e idempotencia, reconocer una factura confirmada después de timeout. Proteger el flujo al editar/rectificar facturas, anular, recuperar y registrar pagos por otros endpoints; no aceptar pruebas ni flags de aprobación del navegador. Mantener intactos BDV, Cashea y cuentas/manuales existentes durante la fase de pruebas.
4. Implementar una política de recuperación si el proveedor no devuelve un pago por límite de historial, horario o falta de datos. Ningún error o captura es confirmación. Verificar fixture real autorizado de forma segura ante de activar; si la cuenta solo es personal o la respuesta no contiene un UID receptor inequívoco, mantener deshabilitado.
5. Validar aislamiento, permisos, persistencia concurrente e idempotencia a través de la interfaz real, incluido cambio de caja/empresa, facturas mixtas, recarga, duplicados y fallo de servidor. Pruebas sobre PostgreSQL de CI y entorno sintético, jamás con facturas reales. Pedir autorización específica antes de aplicar DDL, configurar secretos o publicar.

## Ejecutar

```
node --experimental-strip-types --test server/banking/binancePay.test.ts
npm run lint
npm run test:multiempresa
npm run test:multiempresa:postgres
```

Para ejecutar el caso SQL localmente sin credenciales de ningún proveedor, con PGlite instalado en un directorio temporal, señalar `PGLITE_ENTRY` al archivo `dist/index.js`. Los casos con `CONTROL_PLANE_TEST_DATABASE_URL` son exclusivamente para una base desechable de CI/pruebas.
