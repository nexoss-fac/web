# NX-DEV-001.8 - Validacion local parcial

Node 22.16.0. Suite general: 209 resultados, 199 aprobados, 10 fallidos por dependencias ausentes (pg, firebase-admin, @neondatabase/serverless). Suite catalogo: 35/35 aprobadas. npm ci offline: ENOTCACHED; npm ping: EAI_AGAIN. Typecheck bloqueado por dependencias. No compilacion ni PostgreSQL real ejecutados.

Correcciones: conservar cero en stock minimo/maximo en tres escrituras heredadas; impedir fallback local en produccion y lectura universal; limitar barcode a 32 caracteres y agregar prueba; permitir numeric sin precision declarada en preflight SQL (sin ejecutar).

Pendiente: ejecutar CI en rama autorizada, pruebas HTTP, migracion en PostgreSQL desechable (incluyendo esquema entero incompatible, rollback, reejecucion), regresion ventas/inventario/facturacion, sincronizacion workspace, revision visual y seguridad. Escritura universal sigue deshabilitada por defecto. No merge ni despliegue ni cambios en Neon. No certificacion de produccion.
