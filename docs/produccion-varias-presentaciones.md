# Producción con varias presentaciones

En Producción → Varias presentaciones, una receta define los insumos por lote y las unidades previstas para dos o más productos terminados. Guardarla no mueve existencias. Cada insumo usa su unidad del catálogo.

Registrar un lote retenido guarda la fecha real de producción, lo consumido y las unidades envasadas. Los insumos se descuentan juntos o no se descuenta ninguno; se ven en Bitácora como «Consumo de producción». Registrar el lote no agrega unidades al stock de venta. Repetir una solicitud guardada no repite los movimientos, y otro envío con el mismo código MP- tampoco. Los lotes y las recetas de un solo producto conservan su flujo existente.

Solo el propietario puede incorporar a venta ambos tamaños de un lote ya registrado, como acción separada, después de documentar la autorización técnica y el vencimiento validado. Este registro no sustituye la revisión técnica. No recalcula el costo de catálogo de cada presentación ni genera gastos o asientos; conserva el costo registrado de los insumos consumidos para trazabilidad. Trabajar con los productos e insumos de la empresa activa es obligatorio.

## Pruebas

`npm run lint`, `npm run build` y `npm run test:multiempresa`. Para ejecutar también las dos pruebas de base y HTTP en un motor PostgreSQL aislado, instala `@electric-sql/pglite@0.6.1` en un directorio temporal aparte, apunta `PGLITE_ENTRY` a su `dist/index.js` y ejecuta `node --experimental-strip-types --test server/production/multiPresentation.integration.test.ts`. Esas pruebas no usan un servidor real ni requieren credenciales.
