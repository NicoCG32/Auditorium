# Primera entrega de Android

Alcance definido el 12 de diciembre de 2026. **Android todavía no está implementado y no hay un APK publicado.** Este documento fija la primera beta, sus límites y las pruebas necesarias para entregarla.

El teléfono de referencia es el **POCO X6** indicado por el usuario. Antes de probar se registrarán sus versiones reales de Android, HyperOS y WebView; el modelo no permite darlas por comprobadas. La base propuesta es Android 10 o posterior, APK arm64 firmado y un canal de entrega propio. Google Play queda para una entrega posterior.

## Qué debe permitir la primera beta

| Área              | Incluido                                                                                                                                       | Límite de esta entrega                                                                      |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Colección         | Álbumes físicos y digitales, detalles opcionales, diseños, portadas y cuenta opcional con el flujo de incorporación local existente.           | La cuenta sincroniza datos musicales; el audio permanece en el dispositivo.                 |
| Audio propio      | Elegir archivos o la carpeta de un álbum, asociarlos a su ficha, reproducir una cola ordenada y continuar con la pantalla bloqueada.           | Archivos elegidos por la persona; sin indexación automática de todo el teléfono.            |
| Controles         | Reproducir/pausar, anterior/siguiente y posición cuando proceda, en la aplicación, notificación, pantalla bloqueada y auriculares compatibles. | Una misma cola y un mismo reproductor; controles inactivos si no hay una acción disponible. |
| Archivos y copias | Vincular originales, ofrecer una copia privada opcional, guardar y restaurar respaldos, recuperar accesos perdidos.                            | Sin permisos generales de almacenamiento ni borrado de originales al quitar vínculos.       |
| Actualización     | Instalar una versión posterior firmada con la misma clave conservando biblioteca, preferencias y archivos privados.                            | Instalación mediante el diálogo de Android; sin actualizaciones silenciosas.                |

YouTube y Spotify se abrirán en sus aplicaciones o páginas oficiales. La reproducción nativa en segundo plano y sus controles corresponden al audio propio. No se incorpora descarga de esos servicios, streaming extraído, Android Auto, Cast, ecualizador, crossfade ni reproducción sin pausas garantizada para todos los formatos.

## Audio y controles del sistema

El reproductor será **Media3/ExoPlayer dentro de un `MediaSessionService`**. La interfaz React enviará órdenes y mostrará el estado del servicio. La actividad o el WebView no mantendrán un segundo reproductor de audio propio. Android documenta esta separación para continuar al cambiar de aplicación o bloquear la pantalla. [Reproducción en segundo plano](https://developer.android.com/media/media3/session/background-playback).

- Una cola de archivos asociados a la biblioteca actual, con orden, elemento activo y posición. Dentro de la app habrá un minirreproductor persistente al navegar, desde el que abrir la cola y el álbum. La notificación mostrará título, artista y portada disponible; tocarla abrirá el álbum que está sonando.
- Cerrar la vista desde recientes mantendrá la escucha iniciada. Detener la reproducción liberará el reproductor y sus recursos; no habrá un servicio permanente sin trabajo. Un cierre forzado o una finalización del proceso por Android no se presentarán como continuidad garantizada.
- Cola y posición se recuperarán tras reabrir, **sin arrancar música automáticamente**. Se guardarán en pausas, cambios de pista y búsquedas, con un punto periódico acotado mientras se reproduce; un cierre abrupto puede perder los últimos segundos de posición.
- Se respetará el foco de audio: llamadas y otras aplicaciones pueden interrumpir o atenuar. Una pausa del usuario no se deshará al terminar la interrupción. Al desconectar auriculares se pausará para evitar continuar por el altavoz; reconectarlos no iniciará música por sí solo. [Foco de audio](https://developer.android.com/media/optimize/audio-focus).
- Cerrar sesión o cambiar de biblioteca detendrá y retirará la cola de ese ámbito. Los controles antiguos no podrán reproducir archivos de otra cuenta. Los clientes externos de la sesión recibirán sólo las órdenes de transporte autorizadas; no podrán introducir rutas o URI arbitrarias.
- El volumen y la elección de salida seguirán los controles de Android. El gesto Atrás respetará navegación, teclado y formularios; salir de la vista no equivaldrá a detener una escucha activa.
- La interfaz respetará cámara, barras y gestos del sistema y apertura del teclado. El minirreproductor no tapará la navegación ni los campos de edición.

La matriz inicial de formatos será MP3, AAC-LC en M4A, FLAC, WAV PCM y Ogg Vorbis/Opus. Se probarán muestras concretas en emulador y POCO X6; una extensión reconocida no acreditará todos sus códecs o variantes. No se añade una biblioteca de códecs grande para cubrir casos no comprobados. [Formatos de Media3](https://developer.android.com/media/media3/exoplayer/supported-formats).

## Almacenamiento y permisos

La entrada principal será el selector de documentos de Android: archivos con `ACTION_OPEN_DOCUMENT`, carpetas con `ACTION_OPEN_DOCUMENT_TREE` y destinos de respaldo con `ACTION_CREATE_DOCUMENT`. Se conservarán los permisos persistibles que conceda el proveedor. Los documentos se tratarán como URI, no como rutas de Windows. [Storage Access Framework](https://developer.android.com/training/data-storage/shared/documents-files).

1. **Vincular** será la opción normal: se lee el original desde su ubicación y no se duplica. La carpeta se elige para un álbum y se enumeran sus archivos inmediatos, con cancelación y límite de selección.
2. **Copiar al dispositivo** será una decisión explícita para disponer de una copia privada. Si un proveedor remoto no permite un vínculo duradero, se explicará esa opción; seleccionar un documento de la nube no garantizará acceso sin conexión.
3. Si se mueve un archivo, se revoca un permiso o se retira una unidad, el álbum y sus notas seguirán disponibles. El audio se marcará como no disponible y ofrecerá **Volver a elegir archivo**. Reubicar un original comprobará su identidad; elegir otra grabación será una asociación nueva.
4. Quitar un vínculo conservará el original. Las copias privadas tendrán una acción distinta y explícita para liberar su espacio. Los permisos compartidos por otros vínculos no se revocarán al quitar uno solo.
5. La asociación se confirmará sobre un álbum guardado, con comprobación de biblioteca y descriptor vigentes. El retorno del selector, una cancelación o la recreación de la actividad no podrán asociar archivos a otra cuenta ni dejar una incorporación a medias.

Se pedirán sólo los accesos necesarios en el momento de elegir. La primera beta no requerirá acceso a todos los archivos ni un permiso general para leer toda la música. Se respetarán las carpetas que el selector de Android no permite conceder.

Los descriptores de audio y las copias privadas se separarán por proyecto, cuenta e identidad musical. Credenciales, URI locales y permisos del dispositivo no se incluirán en el JSON portátil. Las sesiones y archivos grandes tampoco se incorporarán indiscriminadamente a la copia automática del sistema; el respaldo explícito y la sincronización de metadatos conservarán sus funciones distintas.

## Respaldos, límites y espera

El objetivo es leer los ZIP1–3 de la web y compartir el formato nativo `.auditorium` de Windows, con biblioteca, audio disponible, portadas y diseño. La compatibilidad se acreditará con un ciclo **Windows → Android → Windows**, no sólo leyendo el nombre del archivo. Se mantendrán JSON9 y sus relaciones; una ampliación de formato necesitará una decisión y migración propias.

- Restaurar un respaldo completo exigirá un destino vacío y una revisión previa. Para incorporar metadatos a una cuenta con datos se conservará el flujo aditivo de Cuenta/JSON, que no traslada audio.
- Se comprobarán estructura, asociaciones, tamaños y hashes antes de confirmar. Una interrupción conservará el original y un estado de operación recuperable; al volver se ofrecerá retomar o descartar lo preparado. Se revalidará el destino antes de escribir.
- Un destino de documentos no garantiza reemplazo atómico. Se creará una copia nueva, se cerrará y verificará antes de anunciar éxito. Si falla, se limpiará sólo el documento o temporal creado por esa operación cuando el proveedor lo permita, conservando respaldos anteriores.
- La primera beta realizará copias y restauraciones con la aplicación en primer plano. Se podrá consultar la colección dentro de la app mientras avanza el trabajo. Salir al fondo o bloquear la pantalla interrumpirá esas transferencias de forma recuperable; abrir normalmente el selector de documentos no contará como abandonar la operación. El audio iniciado seguirá su servicio independiente. Las copias prolongadas en segundo plano quedan fuera de esta entrega.
- Un único trabajo pesado de archivos, progreso por bytes y archivos, cancelación y mensaje de resultado. Los tamaños desconocidos del proveedor usarán progreso indeterminado, no un porcentaje inventado.

Presupuestos iniciales de Android: archivo de audio de hasta **2 GiB**, respaldo de hasta **8 GiB**, JSON de **20 MiB** y hasta **1.024 archivos por álbum**. Son límites propios de esta entrega; no reducen los de Windows. Los archivos de tamaño desconocido se contarán durante la lectura y se cancelarán al alcanzar el límite. Se comprobará el espacio de preparación y destino; para un proveedor sin escritura/lectura verificable se dará un resultado explícito, no una confirmación ficticia.

El audio y los archivos grandes circularán por código nativo con bloques de 256 KiB, sin convertirse en base64 o almacenarse completos en JavaScript. El SHA se calculará al incorporar, copiar, reubicar o respaldar, sin releer una canción entera en cada actualización de la interfaz. El servicio publicará eventos; la posición visual se actualizará como máximo una vez por segundo cuando la vista esté activa. No habrá sondeo del WebView para mantener el audio en segundo plano.

Se medirán memoria, CPU, batería y tiempo de respuesta antes de cerrar los presupuestos de la beta. La lectura de un archivo grande no deberá producir un crecimiento de memoria proporcional a su tamaño; la copia de referencia de 129 MiB tendrá un objetivo de incremento máximo de 64 MiB sobre su línea de base. Se documentarán las medidas reales en el POCO X6, con su modo de batería habitual; no se exigirá desactivar globalmente el ahorro de energía.

## Implementación por hitos

| Hito                   | Trabajo                                                                                                                   | Evidencia de salida                                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Base Android        | Preparar JDK/SDK/NDK, generar el proyecto Tauri móvil, aislar los plugins de Windows y definir capacidades de plataforma. | APK de QA en emulador; colección y diseño conservados al cerrar/reabrir y actualizar dos versiones. Windows y web siguen compilando. |
| 2. Selección y escucha | Plugin Kotlin para documentos, registro de vínculos por ámbito y servicio Media3 con cola.                                | Archivos y carpeta elegidos, reproducción local con pantalla bloqueada, controles del sistema y permiso conservado tras reinicio.    |
| 3. Conservación        | Copia privada, respaldo/restauración por bloques, cancelación, espacio insuficiente y recuperación.                       | Ciclo entre Windows y Android, originales intactos y ninguna confirmación parcial ante fallo o cambio de cuenta.                     |
| 4. Beta comprobada     | Ajuste de navegación móvil, interrupciones, batería, instalación y firma.                                                 | Matriz física en POCO X6, APK firmado, versión y hash identificados y actualización conservando los datos.                           |

La UI compartida y el dominio se conservan. El contrato actual `DesktopRuntime` mezcla URLs para un reproductor HTML, Explorador, cierre de ventanas y actualizador de Windows: Android necesita un controlador de audio nativo y capacidades propias, no implementar métodos ficticios de escritorio. El código Rust de archivo reutilizable se separará de los selectores y descriptores de cada sistema. Tauri admite plugins móviles en Kotlin y una implementación distinta de la de escritorio. [Plugins móviles](https://v2.tauri.app/develop/plugins/develop-mobile/).

Como referencia verificada para arrancar: Tauri 2.13.0 ya está fijado en el proyecto y Media3 tiene estable 1.11.1. El objetivo SDK será API36 como mínimo y se fijarán Gradle, JDK y NDK al preparar la compilación; los requisitos de Play se revisarán si se abre ese canal. [Media3](https://developer.android.com/jetpack/androidx/releases/media3) · [Herramientas Android de Tauri](https://v2.tauri.app/start/prerequisites/#android) · [Nivel de API objetivo](https://developer.android.com/google/play/requirements/target-sdk).

## Pruebas antes de publicar

El emulador cubre instalación, navegación, permisos, datos y parte del ciclo de vida. **No sustituye al POCO X6** para comprobar audio con pantalla bloqueada, Bluetooth, auriculares, llamadas y consumo.

La matriz física incluirá al menos: 30 minutos de reproducción con pantalla apagada y avance de cola; cambio a otra app de audio y llamada; desconexión/reconexión de auriculares; controles de notificación y pantalla bloqueada; salida desde recientes frente a cierre forzado; reinicio sin autoplay; permiso revocado y archivo movido; cancelación y espacio insuficiente; salida de la app durante copia; cambio de cuenta durante selección; respaldo con audio/portadas/diseño; y actualización real A → B conservando la biblioteca y los vínculos.

Se anotarán versión de Android/HyperOS/WebView, códecs, salida de audio, ajustes de batería, tamaño de muestra y resultados. No se publicará como beta comprobada si falla conservación de datos, aislamiento entre cuentas o continuidad de audio bajo las condiciones declaradas.

El APK de distribución tendrá identificador y clave estables, `versionCode` creciente, avisos de licencia y procedencia verificables. QA usará otro identificador y datos ficticios. La clave de firma permanecerá fuera de Git y los artefactos se asociarán a una revisión concreta. Actualizar no requerirá desinstalar la versión anterior. Esta fase define la entrega; no acredita todavía esas pruebas ni un instalador.
