# Procesos de cobro por empresa — propuesta para pruebas

**No despliegue, migración, credenciales ni consultas bancarias reales.** Preferencias almacenadas en el JSON `workspace.paymentProcesses` del control de empresas; no hay tabla nueva ni alteración de facturas, inventario, abonos o configuración de empresas existentes.

## Uso

- Alta de empresa: después de elegir el rubro, marcar los procesos del POS que se desea usar. Las tres opciones empiezan apagadas en nuevas empresas, incluso si el cliente de alta no envía valores.
- Administración → información de empresa → **Procesos de cobro de esta empresa**. Solo el propietario puede cambiar las tres casillas; administrador, cajero y roles autorizados solo leen (cajero consulta sus propias preferencias en POS). La interfaz no almacena la selección en `localStorage`; cada lectura/escritura verifica membresía de la empresa.
- Cashea: muestra/oculta la cuenta y el asistente de inicial/cuotas al crear la factura POS. Las verificaciones de Pago Móvil (BDV) se muestran únicamente si el proceso está habilitado y es elegible; pago manual en la cuenta BDV sigue disponible, con sus requisitos existentes.
- Binance Pay: solicitud de uso, nunca proveedor habilitado. El campo `TenantStorageContext.paymentProcesses.binancePayRequested` debe ser un requisito adicional en la futura integración, no una credencial ni condición suficiente para activar cobros.
- GET/PUT `/api/company/payment-processes`. GET devuelve ID de empresa, preferencias, permiso de edición y elegibilidad de verificación. PUT acepta **solo** tres booleanos, utiliza ID/UID derivados de sesión autenticada, no de valores enviados por el cliente. El propietario se vuelve a comprobar en la transacción SQL y se registra auditoría. Rechaza claves y campos de conexión inyectados. Respuestas no cacheables.

## Compatibilidad, límites y riesgo existente

- Empresas anteriores sin propiedad guardada: Cashea y BDV conservan la conducta del código anterior; Binance solicitado = false. No se ejecuta relleno ni cambio global de configuraciones. Malformación de JSON no habilita procesos.
- **BDV existente usa un conjunto global de variables Render, sin evidencia de receptor registrado por empresa.** No modificamos esa conexión ni pretendemos que se haya resuelto el aislamiento histórico. La compatibilidad para empresas antiguas conserva ese riesgo previo (sin expandirlo). Tras guardar preferencias explícitas solo la empresa MAKD ya identificada como piloto puede recuperar acceso a la función BDV existente; otras empresas registran su deseo y quedan pendientes de un proveedor por empresa. Nuevas empresas no heredan las variables globales aunque soliciten verificación. `/bdv/verificar` y `/bdv/status` quedan bloqueados cuando no hay elegibilidad, evitando mostrar el receptor global en esas empresas. La casilla no significa que la API bancaria funcione. La configuración del receptor propio, auditoría de accesos de las empresas antiguas y credenciales por empresa son tareas separadas antes de ampliar BDV.
- La opción Cashea impide nuevas ventas POS con cuenta Cashea o saldo Cashea inyectado en el cuerpo; no impide reintentos idempotentes de una factura ya emitida. También se impide agregar Cashea a una venta histórica que no lo tenía mediante PATCH y a una venta nueva mediante seed/sync. Los registros que ya tenían Cashea pueden seguir conciliándose. En el modo local/legacy, reenviar un POST con el ID de una venta existente tampoco permite introducir Cashea cuando esa venta no tenía ese medio; los reintentos gestionados de facturas emitidas siguen devolviendo el comprobante existente. No se oculta ni reescribe su historial. El seed conserva su inicialización de esquema original y valida los cobros anteriores antes de tocar productos; un ID existente que no tenía Cashea no sirve de excepción. El INSERT del seed original usa ON CONFLICT (id) DO NOTHING, por lo que no reemplaza la factura histórica. Importaciones administrativas de históricos Cashea ya existentes siguen permitidas: el gate no es un mecanismo de bloqueo de modificaciones de cuotas en el histórico, ni reemplaza los permisos de administrador o la validación del libro de ventas.
- Alcance POS, no módulo independiente de recepción clínica ni otros ERP/contabilidad. No cambia el saldo o la cuenta contable del proveedor. No es una integración con Cashea ni BNC. Tampoco convierte USD/USDT.

## Validación

Ejecutar Node 22+ `npm run lint`, `npm run test:multiempresa`, `npm run test:multiempresa:postgres`. El test HTTP se ejecuta por CI con datos sintéticos: dos empresas, propietario/cajero/admin, intento de otra empresa, cuerpo manipulado, configuración legacy, apagado, reactivación de la preferencia MAKD y rechazo a opt-in BDV de empresa nueva. Los handlers de venta prueban el bloqueo previo a stock y los históricos. La prueba de repositorio PostgreSQL añadida al archivo de integración existente verifica el SQL real de CI en esquema desechable.

Pruebas locales opcionales del componente React de Administración y repositorio SQL real PGlite, con dependencias temporales aisladas no incluidas en el lockfile de aplicación:

```
PGLITE_ENTRY=/tmp/test-deps/node_modules/@electric-sql/pglite/dist/index.js \
HAPPY_DOM_ENTRY=/tmp/test-deps/node_modules/happy-dom/lib/index.js \
node --import tsx --test tests/companyPaymentProcesses/local.test.tsx
```

No se afirma que el laboratorio DOM se ejecute automáticamente en CI. Antes de publicar, revisar CI PostgreSQL, validar en un ambiente de pruebas el POS completo con el flujo de una caja real sin cobros externos, y autorizar expresamente el cambio. La activación de Binance no forma parte de este PR.
