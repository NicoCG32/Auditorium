# Auditórium para Windows

La entrega de escritorio comparte la colección y la personalización de la web. Añade selección de carpetas y archivos, reproducción desde su ubicación original, guardado de respaldos en disco y actualización desde la aplicación. La primera entrega es una beta para Windows x64.

## Instalar y trasladar la colección

1. Descarga el instalador de la [entrega de Windows](https://github.com/NicoCG32/Auditorium/releases/tag/desktop-v1.2.0-beta.2) y ejecútalo con tu usuario habitual.
2. El instalador usa WebView2 del sistema. Si falta, ofrece descargarlo desde Microsoft; ese primer paso requiere conexión.
3. Para traer la biblioteca de la web, guarda allí un respaldo completo ZIP. En Windows abre **Ajustes → Respaldos → Abrir respaldo completo**, revisa su contenido y elige dónde guardar el audio.

La biblioteca de Windows y la del navegador se guardan por separado. La cuenta permite sincronizar los metadatos; para trasladar también el audio, las portadas descargadas y el diseño se usa el respaldo completo. Crear una cuenta o recuperar su contraseña abre el navegador; después puedes iniciar sesión en Windows.

La sesión de Windows se mantiene al volver a abrir el programa. En **Ajustes → Cuenta → Revisar colección de este equipo** puedes añadir lo guardado sin cuenta, aunque la cuenta ya tenga álbumes. Revisa las diferencias y confirma **Añadir a mi cuenta**; el original se conserva. Para traer lo guardado en el navegador, realiza allí esta incorporación y después entra en Windows con la misma cuenta. [Flujo de cuenta](SINCRONIZACION_SUPABASE.md).

Esta beta tiene firma para verificar las actualizaciones, pero todavía no tiene certificado de editor de Windows (Authenticode). Windows puede mostrar una advertencia o impedir su ejecución según la configuración del equipo. En ese caso puedes seguir usando la web. No es necesario desactivar protecciones para conservar o utilizar tu colección. Véase la [documentación de firma de Windows de Tauri](https://v2.tauri.app/distribute/sign/windows/).

## Archivos de audio

En la ficha de un álbum, abre **Audio propio**. Puedes vincular archivos o elegir la carpeta de ese álbum. La selección de carpeta toma sus archivos inmediatos; no recorre toda la unidad ni asigna automáticamente discografías.

Los originales permanecen donde los guardaste. **Quitar vínculo** retira la referencia y conserva el archivo. **Abrir ubicación** lo muestra en el Explorador. Si mueves un archivo o desconectas su unidad, el álbum sigue en la colección y puedes **Volver a ubicar** el audio. Se comprueba su contenido antes de aceptar la nueva ubicación.

La reproducción depende de los formatos admitidos por WebView2 y Windows. Se reconocen WAV, MPEG audio, FLAC, Ogg, WebM, MP4 y AAC; reconocer el contenedor no garantiza que todos sus códecs estén disponibles. Los archivos grandes se leen por rangos, con un máximo de 1 MiB por respuesta y cuatro lecturas simultáneas.

## Respaldos y restauración

**Guardar respaldo completo** crea un archivo `.auditorium` que incluye los metadatos, el audio vinculado disponible, las copias de audio anteriores, las portadas guardadas y el diseño. Puedes cancelar mientras se prepara. El archivo anterior de destino sólo se reemplaza cuando el nuevo respaldo está completo.

Los archivos grandes se copian y verifican en bloques de 256 KiB. Los adjuntos pequeños que llegaron desde la web pasan al proceso nativo de uno en uno, mediante bloques binarios de hasta 1 MiB. El audio grande no se convierte en JSON ni se carga completo en JavaScript.

Si una exportación se interrumpe al cerrar el proceso, sus temporales reconocidos se revisan al volver a guardar en esa misma carpeta. No se recorren unidades al iniciar ni se eliminan archivos ajenos a la operación.

La restauración requiere una biblioteca vacía. Primero revisas el respaldo; después eliges una carpeta para una copia nueva del audio. Los archivos existentes no se reemplazan. Puedes conservar el diseño del equipo o aplicar el del respaldo. Si el programa se interrumpe entre el guardado de la colección y el registro de los archivos, conserva el trabajo preparado y lo completa al reabrir.

Windows lee los respaldos web ZIP1, ZIP2 y ZIP3. El formato `.auditorium` es propio del escritorio; la web conserva sus límites y formatos anteriores. El JSON9 sigue sirviendo para metadatos y para incorporar datos a una biblioteca existente: no contiene los archivos de audio vinculados.

## Actualizar y conservar los datos

En **Ajustes → Aplicación**, comprueba la actualización, descárgala y elige cuándo instalarla. La descarga se verifica con la clave del editor y la versión firmada. Un paquete alterado se rechaza antes de instalar.

Antes de instalar se guarda un punto de recuperación de los metadatos, el diseño y las referencias a archivos. Se conservan los tres puntos recientes gestionados por la aplicación. Este punto no duplica tu música ni sustituye al respaldo completo portátil.

El programa, el perfil y los archivos vinculados tienen ubicaciones separadas. El identificador estable es `io.github.nicocg32.auditorium`; sus datos se guardan en `%LOCALAPPDATA%\io.github.nicocg32.auditorium`. **Archivos de la aplicación**, dentro de Aplicación, permite abrir esa carpeta. Desinstalar conserva los datos salvo que elijas expresamente eliminarlos en el desinstalador.

El canal `windows-beta` contiene el manifiesto de actualización. Cada instalador y su firma se publican bajo una etiqueta `desktop-v…` propia. La distribución web/PWA y los archivos de la release 1.1.0 conservan su canal y sus formatos.

## Desarrollo y comprobación

Se necesitan Node/npm indicados en `package.json`, Rust 1.99, las herramientas C++ de Visual Studio y WebView2. Los comandos son:

```powershell
npm ci
npm run desktop:dev
npm run desktop:test
```

El modo de desarrollo usa un identificador y un perfil separados. Para generar un instalador firmado:

```powershell
$env:CARGO_BUILD_JOBS = '4'
$env:TAURI_SIGNING_PRIVATE_KEY = 'C:\ruta-privada\windows-updater.key'
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ''
npm run desktop:build
```

La clave privada nunca se guarda en el repositorio ni se incluye en los artefactos. La clave pública del canal está en `src-tauri/tauri.conf.json`. La firma del actualizador y el certificado Authenticode son mecanismos distintos.

Las pruebas nativas usan un identificador `.qa.`, datos ficticios y un perfil propio. `test-support` permite sustituir las selecciones de archivos y simular una interrupción antes de registrar una restauración; no se compila en el instalador público. El servidor de actualización de pruebas escucha sólo en `127.0.0.1` y usa otra clave. Los recorridos de `native-tests` comprueban disco, reproducción, respaldos y conservación entre versiones instaladas.

En esos builds, el perfil y el puerto local de automatización se pasan mediante la API de WebView2. Los procesos elevados de CI pueden ignorar las variables `WEBVIEW2_*`, como explica [Microsoft](https://github.com/MicrosoftEdge/WebView2Feedback/issues/5645). El instalador público no incluye esa configuración de pruebas.

El workflow **Publicar beta de Windows** se ejecuta manualmente desde `main` y exige verificaciones de Calidad y Windows aprobadas para la revisión que se compila. Por defecto usa la revisión actual; el campo `source` permite indicar el SHA completo de una revisión ya aprobada que pertenezca al historial de `main`. Así se puede corregir el proceso de publicación y seguir entregando exactamente la fuente validada.

Usa el secreto `WINDOWS_UPDATER_PRIVATE_KEY` y las mismas variables públicas del servicio que Pages. Compila sin `test-support`, comprueba firma, versión y SHA-256, verifica los adjuntos descargados del borrador y publica primero la entrega `desktop-v…`; después actualiza `windows-beta/latest.json`. No reemplaza entregas existentes. Si la publicación del canal falla después de crear la entrega, se conserva el instalador: se verifica y se vuelve a cargar únicamente su `latest.json` en `windows-beta`.

## Siguiente entrega: Android

Android requiere una entrega propia. Su alcance deberá incluir selección de documentos y carpetas con permisos revocables, persistencia de los vínculos, destino de los respaldos, recuperación tras actualización y espacio insuficiente. Para audio deberá resolver reproducción en segundo plano y con pantalla bloqueada, controles de notificación y auriculares, interrupciones, cambio de salida y consumo de batería.

La interfaz y los contratos de biblioteca pueden compartirse. Esos comportamientos del sistema deberán probarse en dispositivos físicos antes de acreditarlos; esta beta de Windows no los da por implementados.
