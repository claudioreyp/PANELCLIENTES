# Carta en PDF por sucursal

En **Configuración → Agente de WhatsApp → Perfil del agente**, debajo de las
imágenes, se puede guardar una carta PDF opcional de hasta 8 MB por sucursal.

Selecciona **Cargar PDF** y confirma con **Guardar PDF**. Antes de confirmar,
**Cancelar PDF** descarta solamente esa selección. La carta guardada muestra
su nombre y tamaño, y permite descargar, reemplazar o eliminar el archivo.
El reemplazo conserva el anterior hasta confirmar el guardado. Eliminar pide
confirmación y no elimina las imágenes.

El PDF conserva sus páginas y bytes originales. No pasa por el recortador de
imágenes. La API rechaza archivos vacíos, dañados, cifrados o demasiado complejos,
y exige los mismos permisos de configuración de sucursal. Las descargas son
autenticadas; no se generan enlaces públicos.

Si se pierde la respuesta de un guardado, **Reintentar PDF** consulta/repite la
misma operación para evitar duplicados. No cambies de archivo mientras haya un
resultado pendiente de confirmar. Ante una versión desactualizada, la pantalla
recarga la última configuración y permite volver a confirmar el archivo.
Los borradores del nombre del agente y de los datos de Yape se conservan.

Esta fase solamente administra el PDF en el POS. No cambia los mensajes ni el
envío de archivos del agente conectado. La integración posterior aplicará la
prioridad acordada: PDF, imágenes y, si no hay archivos, productos en texto.

## Verificación local

Las pruebas del PDF y las pruebas existentes de galería, QR y acceso por
dispositivo usan una API desechable, sin WhatsApp real ni impresión física:

```powershell
$env:MENU_PDF_API_ROOT = 'C:/ruta/al/checkout/Apis'
$env:MENU_PDF_PYTHON = 'C:/ruta/al/python/con/requirements/instalados/python.exe'
node node_modules/@playwright/test/cli.js test --config playwright.menu-pdf.config.ts
```

La API requiere la migración aditiva `20261119_0030`. Publicar primero la API
compatible y luego el POS; no publicar contra una API anterior. Para revertir,
restaurar las versiones anteriores de ambos componentes y conservar la columna
y los archivos privados. No ejecutar una migración descendente en producción.
