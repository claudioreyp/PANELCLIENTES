# Avisos de voz del POS

Pulsa **Activar sonido** en la barra superior de la sucursal. Escucharás una
prueba. El menú permite **Probar sonido** y **Silenciar avisos**. En pantallas
pequeñas se muestra el icono del altavoz con el mismo nombre accesible.

- Un pedido del agente en efectivo avisa al confirmar su primer envío a cocina.
- La primera captura Yape original pendiente de revisión dice «Nuevo pedido».
- Cada nueva captura de reemplazo, del envío o de agregados dice «Nuevo
  comprobante por revisar», incluso si los productos se pagaron en efectivo.
- Los pedidos manuales y los borradores sin captura no avisan. Aprobar un pago
  no genera otro anuncio.

La primera sincronización es silenciosa: no anuncia el historial. Al volver a
abrir el POS, recuperar conexión o regresar tras una suspensión, las novedades
que sigan pendientes se reúnen en un solo aviso. Si cocina ya completó el pedido
durante la desconexión, no se anuncia como pendiente de cocina.

Los audios españoles se incluyen en la aplicación; no consumen OpenAI ni usan
servicios de síntesis remotos. El POS debe estar abierto y el equipo despierto,
con volumen y salida de audio disponibles. El navegador puede pedir otro clic
para permitir la reproducción. Un inicio de reproducción no comprueba el volumen
ni la conexión física de los altavoces.

## Aislamiento y recuperación

El observador utiliza únicamente consultas GET y el WebSocket actual. No crea ni
modifica pedidos, cobros, revisiones, comandas, avisos de WhatsApp o impresiones.
No necesita cambios en API, Admins, n8n, agente o QR.

La preferencia y los identificadores anunciados se guardan por negocio/sucursal
en este navegador, sin nombres, teléfonos ni imágenes. Las pestañas comparten
el control mediante Web Locks; otros equipos o perfiles tienen sus propios
avisos. Cerrar sesión detiene la cola, pero no borra los identificadores.

Una captura se identifica por su ID, no por el pedido: una captura nueva del
mismo pedido puede avisar. Un pedido en efectivo se anuncia una sola vez; un
agregado o una reapertura no lo convierte en nuevo. El cambio de día no reinicia
este control.

Si no se puede guardar una reserva de reproducción, no se reproduce y aparece
un error. Si se confirma un bloqueo antes de comenzar, se puede recuperar con
**Activar sonido**. Una reserva cuyo resultado sea incierto después de cerrar
una pestaña no se repite automáticamente. No se garantizan avisos con el
navegador cerrado, el equipo suspendido o una pestaña congelada.

La sincronización consulta las comandas activas y los dos estados actuales de
comprobantes pendientes. Comprueba detalles únicamente de candidatos no
anunciados. El recorrido del historial se limita a la primera referencia
completa; si falla una lectura o cambia la paginación, conserva el último estado
confirmado y permite reintentar.

## Verificación y reversión

Las pruebas usan datos y transporte simulados, sin WhatsApp real ni impresión
física. El generador opcional `scripts/generate-order-voice.ps1` requiere la voz
española local Microsoft Sabina Desktop; no forma parte de la ejecución web.

Para revertir, restaurar el despliegue POS anterior `6e450cad`. No modificar
registros financieros ni recursos de otros componentes. Las claves locales de
avisos pueden conservarse: la versión anterior las ignora.
