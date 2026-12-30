# Costos de adquisición de compras de calzado

## Alcance

- En Compras, al confirmar una factura real con todos sus renglones vinculados a fichas de inventario, se puede introducir el flete capitalizable de un comprobante independiente. Se exige transportista, número del comprobante y monto en la moneda de la factura (USD o VES).
- No introducir un flete ya incluido en los renglones. El importe debe ser un costo de adquisición sin IVA recuperable. Una factura de transportista con IVA recuperable requiere su propio registro fiscal y no está soportada por este flujo simplificado.
- Reparto en proporción al valor neto de mercancía (excluye IVA recuperable) usando centavos exactos y desempate estable por orden de renglón. El costo por unidad incluye la parte del flete, descuentos reflejados en el valor neto y el factor de conversión a inventario; se conserva el método vigente de costo promedio ponderado.
- La factura fiscal del proveedor y su saldo original no se incrementan. El asiento de la compra debita inventario por mercancía+flete, IVA crédito fiscal por el impuesto de la factura, acredita Proveedores por el importe fiscal y Cuentas por Pagar (transportista) por el flete. El documento fuente de transporte se conserva como referencia y su obligación es separada.
- No se mueve dinero al confirmar una compra a crédito. El pago se debe registrar contra la obligación correspondiente; no como otro gasto de mercancía.
- Ambas funciones nuevas requieren habilitar expresamente el piloto de pagos de compras (`NEXOSS_PURCHASE_PAYMENTS_ENABLED=true` y la lista explícita `NEXOSS_PURCHASE_PAYMENTS_COMPANY_IDS`). Por defecto están deshabilitadas. No se modifican compras históricas, libros ni existencias. El nuevo flujo de flete se limita a empresas de sector calzado y usa la confirmación con bloqueos y control de versión canónica. Las compras sin flete conservan la ruta existente (incluido el tratamiento específico de Fitgurt).
- La clave de comprobante de flete (transportista y referencia normalizados) tiene unicidad por base de datos de empresa. Si un comprobante cubre varias facturas, requiere un flujo posterior de reparto entre documentos, no copiar el total en cada una.

## Ejemplo

10 pares a USD 21,70, sin IVA, flete USD 30 por separado. Costo mercancía USD 217; total obligaciones USD 247; costo de adquisición USD 24,70 por par antes de ponderar existencias anteriores. Asiento: debe inventario USD 247; haber Proveedores USD 217 y Cuentas por Pagar transporte USD 30.

## Seguridad y validación

- Se requiere administrador/propietario autenticado de la empresa activa; la clasificación de mercancía deriva del sector del tenant en el servidor.
- La confirmación de inventario, factura y asiento es atómica. La duplicación del flete o de la factura revierte todas las escrituras. No hay orden de pago ni intento de debitar un banco real.
- Comprobar CI de TypeScript, dominio y PostgreSQL con al menos dos empresas ficticias antes de integrar.
