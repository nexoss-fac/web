# Pagos de facturas de compra (piloto de calzado)

**Desactivado de forma predeterminada.** El servidor exige
`NEXOSS_PURCHASE_PAYMENTS_ENABLED=true` y la lista explícita `NEXOSS_PURCHASE_PAYMENTS_COMPANY_IDS`, módulo contable, un tenant de calzado
y rol propietario/administrador. La pantalla oculta «Facturas y pagos» si la
capacidad no está habilitada. No se ejecuta una transferencia; únicamente se
registra evidencia de un pago ya efectuado.

En Compras → Facturas y pagos, busca una factura confirmada y selecciona la
obligación del proveedor o la obligación separada del transportista (si se
capitalizó el flete). El saldo inicial es la factura fiscal, excluyendo el
flete. Selecciona cuenta pagadora, fecha, tasa BCV de ese día, importe aplicado
en moneda de la factura, referencia de comprobante; revisa y confirma.
Un importe inferior al saldo es un abono; si no hubo pago, permanece a crédito.
No se vuelve a dar entrada de inventario ni se registra un gasto operativo.
El asiento y la salida de cuenta se guardan en la misma transacción con el
pago y, para cuentas no efectivas, un débito bancario pendiente de conciliar.
Diferencias entre tasa histórica y tasa del pago quedan en cuentas cambiarias.
Los comprobantes con referencia/cuenta ya registrados se bloquean; si la
referencia corresponde a una transferencia repartida entre distintas
facturas, la conciliación de ese caso requiere una función de distribución
que este piloto no implementa.

La vista de Gastos incorpora un total separado de pagos de compra por período y
moneda realmente pagada. Se descuenta la salida en Bs de la estimación de saldo
restante, sin restar de nuevo el costo de mercancía vendida ni cambiar la utilidad.
La estimación histórica de ventas menos egresos no es un saldo bancario conciliado;
se oculta si la lectura de compras no puede verificarse.

**Pendientes antes de activar producción:**
- Contrastar con saldos de apertura reales y escrituras históricas de caja,
  importación de extractos y pagos previamente contabilizados como gastos o
  asientos manuales. No se reconcilian ni rectifican registros históricos.
- Los asientos automáticos son de solo lectura en Contabilidad; no hay
  rectificación de pagos en esta fase. Aun con el flag desactivado, no deben
  borrarse ni recategorizarse manualmente.
- Verificar configuración de módulos por tenant, pruebas PostgreSQL CI real,
  concurrencia con otros escritores de workspace y prueba visual autenticada.
  No se ha habilitado un entorno real, ni enviado dinero, ni migrado datos reales.
