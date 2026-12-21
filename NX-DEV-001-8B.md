# NX-DEV-001.8B — revalidación del catálogo universal

Base: 136c877b922bdb354b4fa4fc9f7d698c1ac8f9aa (la rama de trabajo anterior, fbf6a86d86625ce7684bc7a187207af8febd3993, es ancestro directo por fast-forward; el ZIP acumulativo coincide con sus 16 blobs). No se reemplaza código nuevo de la rama base.

- Costos de manufactura: aceptar los cuatro decimales que admite el esquema actual y comprobar precio y costo devueltos en la transacción; si el esquema redondea, revertir.
- Integración de catálogo en PostgreSQL desechable: dos bases sintéticas, migración rechazada sin pérdida, reejecución, conservación de stock y legado, conflicto de cuota y duplicados concurrentes.
- Auditoría de dependencias obligatoria en feature/nexoss-universal-catalog: el CI base (50666038847) registró 17 vulnerabilidades (3 críticas, 7 altas, 7 moderadas) pese a su estado verde. No se aplica una actualización mayor automática de Firebase ni se falsea el resultado. Revisar actualizaciones, ejecutar regresión y repetir auditoría antes de liberar.
- Pruebas unitarias locales: 37/37. La prueba PostgreSQL se delega al CI con servicio local aislado y no debe omitirse en GitHub Actions.

No activar NEXOSS_UNIVERSAL_CATALOG_WRITE; quedan pendientes las pruebas HTTP de permisos, sincronización de workspace, regresión visual y resolución de dependencias. Sin despliegue, merge a producción ni cambios en bases reales.
