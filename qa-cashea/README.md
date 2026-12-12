# Cuotas Cashea de movimientos ya importados

Base: `codex/deploy-nexoss`, revisión `1486f7a466e420909bd89e6db9b696d13f7346e8`. Propuesta sin publicar; no aplica conciliaciones reales. Puesta en marcha: validar primero en MAKD Shop con una única cuota inequívoca, luego revisar sus saldos y el extracto antes de extender.

**Ruta:** Reportes → Conciliación Bancaria → Movimientos de Cuentas Bancarias. El propietario o administrador abre **Vincular cuota existente**. Confirma la orden en Cashea e introduce desde el extracto fecha, referencia y monto en bolívares. La vista previa no aplica nada. El botón de confirmación verifica de nuevo y registra solo el monto asignado de la cuota. Conserva el ingreso original y el historial; si queda saldo, el pago Cashea sigue pendiente. No reutilizar el importador para registros existentes.

Quedan para revisión: correlativos que existen más de una vez, referencias duplicadas o no sustentadas en el extracto, iniciales, pagos agrupados entre facturas sin desglose, diferencias de importe y casos con varias líneas financiadas o historial contradictorio. Verificar el extracto y la orden es un paso humano: no se conecta ni sincroniza automáticamente con Cashea o el banco. La validación no implica que una cuota histórica esté lista en producción.

## Pruebas sin datos reales

```sh
node --test server/banking/casheaQuotaLink.test.ts server/routes/salesRoutes.test.ts src/domain/casheaSplit.test.ts
npx tsc --noEmit
npx vite build
npx esbuild server.ts --bundle --platform=node --format=cjs --packages=external --outfile=dist/server.cjs
```

El recorrido de interfaz y API se puede repetir con `node qa-cashea/run.mts` desde el directorio del proyecto. Usar PGlite 0.3.15 y Chromium/Puppeteer compatibles en un entorno de pruebas Linux. Se pueden instalar aparte y pasar la ruta absoluta de su directorio node_modules en `CASHEA_QA_PG_MODULES` y `CASHEA_QA_BROWSER_MODULES`. El guion crea dos bases efímeras y recorre la interfaz real con un almacén de prueba. El adaptador de pruebas ejecuta el SQL en PostgreSQL local embebido; no prueba credenciales, TLS ni rendimiento de Neon en Render. Incluye previsualización, rechazo de importes/órdenes dudosos, separación de empresas, bloqueo de iniciales, abono parcial, cierre exacto, reintento idempotente y reversión total ante fallo. No utiliza secretos de producción.
