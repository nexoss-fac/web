NEXOSS — piloto factura en espera (no desplegado)
- Solo antes de cobro iniciado, por pestaña. No escribe en base, no emite número, no descuenta ni reserva stock.
- Scope empresa + Firebase UID. No guarda datos de cobro ni números. SessionStorage guarda cliente/productos/precios; no es almacenamiento cifrado ni cola compartida. No usar en equipos compartidos sin sesión privada; los borradores se pierden al cerrar pestaña. 
- Tras retomar, la factura activa vuelve al flujo normal. La copia permanece hasta que el servidor confirme emisión o se elimine explícitamente. Si se recarga durante una venta retomada, se recupera la última copia guardada; cambios posteriores requieren volver a poner en espera. Se mantiene UUID de borrador en nueva emisión para idempotencia de una pestaña duplicada si comparte mismo borrador. 
- No conserva fecha fiscal ni tasa manual: deben reevaluarse al retomar.
- Inventario insuficiente impide retomar y conserva borrador. Si se necesita editar líneas con falta de stock o transferir entre cajas, preparar versión servidor.
- No autorizar producción sin CI, pruebas POS UI completas y decisión sobre alcance local/servidor, especialmente en caja compartida.
