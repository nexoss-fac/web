# Fitgurt: piloto de visitas de anaquel

- Sucursal inicial: SUPER HOME, C.A., Av. Dalla Costa, San Félix. Se valida el contacto guardado en Fitgurt y las dos presentaciones activas del catálogo, sin usar existencias de almacén como conteos del anaquel.
- Propietario y administrador de Fitgurt pueden abrir visitas y ver su historial. Una visita en borrador solo puede editarla quien la abrió. Una visita cerrada no se edita.
- El acceso de campo permanece cerrado hasta configurar el ID interno del miembro activo en `NEXOSS_FITGURT_SHELF_COLLECTOR_ID` y verificar su rol cobrador y los permisos Realizar visitas y Revisar productos y anaqueles. El permiso de fotos es separado. Comprobar la identidad en Administración antes de configurar, sin crear invitaciones automáticamente.
- El conteo cero obliga a indicar una incidencia y siguiente paso. El precio observado conserva su moneda y se distingue si es promocional. El historial registra evidencia JPG comprimida y la fecha del siguiente paso sin realizar pedidos, abonos, notificaciones ni movimientos.
- Probar en staging la visibilidad por empresa, el acceso del equipo, la captura Android/iPhone, repetir el inicio con el mismo UUID para comprobar idempotencia y cerrar solo al completar ambas presentaciones. La tabla independiente de visitas se inicializa únicamente tras autorizar acceso.
