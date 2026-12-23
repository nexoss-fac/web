# Usuarios internos de caja (pruebas)

## Alcance y uso

- En un entorno aislado con PostgreSQL de control, proveedor Firebase Email/Password habilitado y Firebase Admin con capacidad de gestionar usuarios, habilitar `NEXOSS_INTERNAL_USERS_ENABLED=true`. No se cambia la configuración de producción.
- Administración → Equipo y roles → Crear usuario interno de caja. Solo el propietario activo de la empresa puede crear/restablecer. Ejemplo ficticio `caja1@makdshop` (también se acepta `caja1@makdshop.com` como alias de entrada, sin usar ese dominio como correo real).
- La persona propietaria establece una contraseña privada de 12–128 caracteres y la facilita de forma segura al operador. El operador selecciona Entrar con usuario interno. No se envían correos y no se compra dominio.
- El identificador se normaliza respecto del nombre comercial, razón social o slug de la empresa. No se conceden permisos a partir del texto del alias. Si hay colisión se rechaza; el propietario puede utilizar el slug único de la empresa.
- El rol queda fijo en `cashier`. Se conserva la comprobación del plan/cupos, incluidas invitaciones pendientes; no se eluden roles o módulos sectoriales. La única membresía inicial corresponde a la empresa autorizada por el servidor. Una retirada de membresía deniega acceso a las operaciones inmediatamente; no borra ventas ni auditoría. La cuenta retirada no se puede reutilizar automáticamente.
- Recuperación por propietario: establecer contraseña nueva; se actualiza Firebase y se revocan refresh tokens. El acceso ordinario por correo verificado y las invitaciones no cambian.

## Seguridad

Firebase administra la contraseña y su limitación de intentos. La dirección técnica tiene el sufijo reservado `.nexoss.invalid`; no es un buzón. El servidor exige UID interno creado por Admin, dirección reservada coherente y proveedor password; nunca marca el correo como verificado, aunque ese claim aparezca en un token. No se habilitan con este acceso recuperación de propietario, creación de empresa, invitaciones, Administración central o acceso de firmas contables. No se almacenan contraseñas en la base de NEXOSS ni en auditoría. El servidor registra creación y restablecimiento por empresa/actor. Las rutas de gestión no devuelven datos de autenticación.

La alta se serializa según el bloqueo existente de la empresa, con identidad Firebase inicialmente deshabilitada y activación después de confirmar la membresía. En caso de fallo de activación, el panel ofrece restablecimiento por el propietario. Si Firebase reservó el alias pero la transacción de base falló, la cuenta deshabilitada sin membresía no permite acceder y debe revisarse antes de volver a crear; no se vincula una cuenta preexistente por email. La verificación de una cuenta normal nunca otorga acceso interno. Existe riesgo de bloqueo de nombres reservados por registro público vía API del proveedor (no concede permisos ni acceso); para un conflicto, elegir un identificador distinto o revisar la cuenta con el administrador Firebase. Se debe evaluar una política de reserva de ese espacio de nombres en el proveedor antes del lanzamiento general.

## Validación

Ejecutar `npm run lint`, `npm run test:auth`, `npm run test:multiempresa` y `npm run test:multiempresa:postgres` con base aislada; no apuntar a Neon de producción. La prueba PostgreSQL valida empresa A/B, cupos e invitaciones, rol fijo, revocación, recuperación del usuario y listado. Antes de habilitar en producción, probar Firebase Emulator o un proyecto de prueba separado con Admin, la creación y login reales con alias, reset y revocación, y los flujos concurrentes en PostgreSQL real. Comprobar que la política de registro público de Firebase no acepta o reserva el namespace interno y que el servicio Admin tiene permisos limitados de gestión de usuarios. No se requieren nuevas tablas ni migraciones; no activar automáticamente por migración o código.
