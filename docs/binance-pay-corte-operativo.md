# Binance Pay – contrato de consulta y condiciones para un corte operativo

**No está desplegado ni integrado en Facturación.** Ruta `registerBinancePayPreviewRoutes` y componente `BinancePayReadonlyPreview` están sin montar; el servidor y POS existentes no los importan. El control de permisos existente no autoriza aún a caja a llamar a esta ruta. No hay ninguna variable de hosting que pueda abrirla por sí sola. No se aplicó DDL ni se consultó Binance con una cuenta real. Incluso si posteriormente se montase la ruta, su único resultado posible positivo sería **OBSERVED_ONLY**, `applyAllowed:false`; nunca es un pago contabilizado ni un token para emitir.

## Configuración seleccionable por empresa

El selector de procesos de pago por compañía (implementación separada) tendrá que alimentar el servidor con una opción Binance Pay, deshabilitada por defecto. No basta seleccionarlo en la interfaz. La consulta exige el ID opaco de MAKD Shop, módulo de calzado, identidad/Membresía de empresa autenticada y rol owner, admin, cashier o supervisor. El mismo UID/empresa/rol debe corresponder al contexto de middleware de servidor. Toda otra empresa sigue excluida del piloto, aunque su selector de método se habilite.

`readCompanyPolicy(companyId)` deberá recuperar exclusivamente del almacén protegido del servidor una política `BinancePayCompanyPolicy`:

- `companyId`, `enabled` (selección **persistida** por empresa).
- Atestaciones separadas y explícitas del propietario, verificadas con evidencia antes de guardar: receptor exclusivo (`receiverExclusiveAttested`), API de solo lectura (`apiReadOnlyAttested`), historia conciliada (`historyReconciledAttested`), elegibilidad regional de la API (`apiRegionEligibilityAttested`), egreso restringido (`restrictedEgressAttested`).
- `receiverUidSha256` y `apiKeySha256`: vinculan la revisión al UID y API key exactos. Rotación de llave o receptor invalida estas atestaciones. Estos valores no son campos editables de caja, ni se devuelven en la configuración compartida. Una marca booleana por sí sola no demuestra que la cuenta es exclusiva, ni que Binance restringió permisos.
- `cutoverApprovedAtUtc` y `cutoffUtc` en ISO UTC canónico con milisegundos (`YYYY-MM-DDTHH:mm:ss.sssZ`). El propietario aprueba **antes** de una fecha futura de corte. No se admite pago antes, exactamente en, ni cuando el reloj aún no ha pasado el corte. Se limita la búsqueda a después del corte y a la ventana de 24 horas.
- `valuation` debe llevar ID de política, modo `fixed-approved-usd-per-usdt`, tasa decimal explícita USD por USDT, instante de aprobación y período de vigencia. Si no está aprobada o vigente, no se consulta. Ninguna equivalencia por defecto. Se conserva íntegra la cantidad USDT y se redondea una sola vez su equivalente USD a centavos (half-up); la propuesta de registro durable valida importe, tasa y límite del corte. No se modificó el modelo monetario existente.

El selector de Cashea o Pago Móvil verificado permanece independiente. No debemos mezclar activación de estos dos procesos con el piloto Binance; los cambios no tocan sus flujos. El modo de aplicación de Binance solo se podrá habilitar después de integrar la emisión, no por asignar el selector.

Además se requieren secretos de servidor `MAKD_BINANCE_PAY_API_KEY`, `MAKD_BINANCE_PAY_API_SECRET`, `MAKD_BINANCE_PAY_RECEIVER_UID`, y bandera de despliegue `NEXOSS_BINANCE_PAY_PILOT_ENABLED`. Nunca solicitarlos en chat, ni desde browser, ni introducirlos en GitHub. No configurar nada de esto todavía.

## Histórico que bloquea la activación

Auditoría de lectura por el administrador de tarea (sin cambios):

- 8 pagos en ventas de MAKD con cuenta Binance USDT, moneda USD y **sin referencias**: total **386 USD contabilizados**, incluidos dos del día (96 USD).
- En el libro separado `transacciones`, dos movimientos vinculados a compra de divisas totalizan **301,05 USD contabilizados**, y una venta anterior de 20 USD sin referencia. No hay evidencia de que esta última sea adicional y disjunta de las ventas; no sumar conjuntos como si fueran distintos ni inferir USDT recibidos a partir de las cifras USD.
- Debe reconciliarse receptor/saldo, historial de cobros y movimientos, identificar las referencias históricas y conservar una exclusión durable. Ninguna referencia histórica desconocida se presume disponible. Las compras P2P y conversiones son operaciones de tesorería, no cobros al cliente. La cuenta convencional Binance USDT en NEXOSS no basta como evidencia de una transferencia Binance Pay.
- Una vez reconciliada la apertura, fijar un instante UTC de corte **futuro**. Solo recibos posteriores a ese instante y en una cuenta dedicada inequívocamente pueden entrar al nuevo circuito. Cualquier receptor compartido, dudoso o clave no restringida detiene la habilitación. Prohibir escritura manual del nuevo medio después del corte; conservar completos los registros previos. El corte no corrige historial automáticamente ni reasigna importes.

## Contrato de ruta (propuesta no montada)

`POST /api/pos/binance-pay/preview`: acepta exactamente `transactionId` e `amountUsdt` como cadenas. Rechaza parámetros de cliente sobre empresa, tasa, estado de verificación, monto equivalente o credenciales.

Antes de consultar, exige en servidor `readReferenceAvailability(companyId,reference)` que compruebe tanto la tabla de claims como la exclusión histórica y devuelva inequívocamente `available`. Si no existe tabla, registro o conexión, devolver `unknown` y bloquear. Exige un limitador distribuido `acquireReadSlot(companyId,receiverHash)` (peso UID 3000 por consulta Binance, no reintentos automáticos). Se incluyen DDL propuesto para exclusiones y SQL de lectura que falla si faltan tablas, ambos probados localmente; no se instalan ni se rellenan. Ambas dependencias están deliberadamente sin implementación productiva a la espera del corte. Tras la observación reconsulta la política y disponibilidad para descartar permiso, tasa, referencia o receptor ya cambiados. No guarda ni consume el recibo. Devuelve solo datos mínimos de observación, sin UID, PII, hash de receptor, secretos, respuesta cruda ni prueba reutilizable; `Cache-Control: private, no-store`.

La futura UI de lectura recibe un `scopeKey` compuesto por empresa/usuario autenticado/borrador; al cambiarlo descarta observaciones en vuelo. La pantalla no tiene endpoint embebido ni callback de aceptación. Ningún pago se añade al total por observarlo. En la integración completa el servidor tendrá que **revalidar por su cuenta** al emitir, guardar el claim antes de correlativo/stock en la misma transacción, persistir la prueba y equivalencia de activos y garantizar idempotencia. El SQL de disponibilidad es observacional: para emisión real, resolver también la carrera entre inserción de exclusiones históricas y claim bajo una misma llave única transaccional o bloqueo por referencia; no basta leer ambas tablas antes de emitir. Ningún flujo debe poder borrar/reapropiar una referencia al anular la factura. La vista provisional no es el checkout.

## Elegibilidad regional y egreso seguro (bloqueo obligatorio)

El servicio Render GO utiliza infraestructura de Oregon con plan gratuito. Binance global puede restringir consultas por ubicación, cuenta, territorio y tipo de servicio; se debe confirmar que la cuenta y la infraestructura son elegibles según el proveedor, mediante acceso autorizado de solo lectura. Los rangos salientes compartidos de Render no equivalen a una IP dedicada confiable para allowlisting de una clave financiera. Confirmar una solución de egreso legítima y restringida, conforme a las políticas de Binance, permisos únicamente de lectura y rotación segura de llave. No usar proxy, VPN ni mecanismo para evadir restricciones geográficas. No contratar infraestructura ni comprometer presupuesto sin autorización.

## Antes de integrar el pago a ventas

La tabla propuesta de claims ahora incluye `cutoff_time`, ID de política, tasa USD/USDT y equivalente USD validado, además del importe USDT y ID único. Es DDL no instalado. Debe probarse primero la protección de TODAS las escrituras: `POST /api/sales`, `PATCH /api/sales/:id`, cobranza/abonos, conciliación, importación/seed, sincronización, helpers de persistencia y anulaciones. Los tests previos cubren transacción aislada, no esos caminos productivos. Hasta que no estén protegidos, no registrar el medio verificado, no cambiar el selector real de POS ni activar ruta de producción. El acceso de caja requerido en el middleware deberá probarse en un PR separado y auditado cuando el diseño esté completo.
