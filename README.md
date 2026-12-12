<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="branding/banners/auditorium-banner-oscuro.png" />
  <img src="branding/banners/auditorium-banner-claro.png" alt="Auditorium: fonoteca de estética gótica con el vinilo como símbolo central" width="100%" />
</picture>

# Auditorium

[![Estado](https://img.shields.io/badge/Estado-Web%20%2F%20PWA%201.1.0-8D343A?style=flat-square)](CHANGELOG.md)
[![Biblioteca](https://img.shields.io/badge/Biblioteca-Local%20first-3D5268?style=flat-square)](docs/tecnica/03-datos-y-persistencia.md)
[![Datos](https://img.shields.io/badge/Datos-DB14%20%2F%20JSON9%20%2F%20ZIP3-3D5268?style=flat-square)](docs/tecnica/03-datos-y-persistencia.md)
[![Licencia](https://img.shields.io/badge/C%C3%B3digo-PolyForm%20NC-596273?style=flat-square)](LICENSING.md)

[**Abrir Auditorium**](https://nicocg32.github.io/Auditorium/) · [**Guía de uso**](docs/general/02-uso-y-limites.md) · [**Documentación**](docs/README.md) · [**Versión 1.1.0**](https://github.com/NicoCG32/Auditorium/releases/tag/v1.1.0)

</div>

---

## Resumen ejecutivo

Auditorium es una fonoteca digital para organizar álbumes, ediciones, escuchas, valoraciones y adquisiciones en un mismo lugar. Separa el catálogo musical de la experiencia personal y de la colección, para reconocer tanto una obra como las distintas ediciones y copias que tienes.

Funciona como web/PWA y guarda la biblioteca en el navegador, sin exigir una cuenta. Ofrece respaldos JSON y ZIP con audio propio, además de sincronización opcional de metadatos entre dispositivos. La web reúne la colección física y digital con presentación personalizable, discografías y ediciones opcionales; el ZIP descargable sigue en 1.1.0. Los detalles están en el [changelog](CHANGELOG.md).

La [beta de Windows](docs/WINDOWS.md) añade instalador por usuario, audio vinculado a sus carpetas, respaldos completos en disco y actualizaciones que conservan la biblioteca y el diseño. [Descargar el instalador](https://github.com/NicoCG32/Auditorium/releases/tag/desktop-v1.2.0-beta.2).

## Por qué quise construirlo

Siempre he visto un álbum como algo más que una lista de canciones. Una misma obra puede tener un lanzamiento original, reediciones, pistas adicionales y distintas presentaciones; además, **escucharla, valorarla y poseer un ejemplar son experiencias diferentes**.

Desarrollé Auditorium para organizar esas relaciones en mi propia fonoteca, sin depender de una plataforma de streaming para conservar mis datos. Quería un espacio que se sintiera como una colección física: discos, portadas y notas que uno vuelve a explorar. De ahí surgieron su estética **gótica y metalera**, los fondos tipo santuario y el **vinilo como pieza central**.

## Tres cosas distintas, conectadas

- **Catálogo musical:** artistas, álbumes, ediciones, pistas y apariciones de pistas. Una canción puede formar parte del álbum y aparecer en varias ediciones, incluso con distinta posición o material adicional.
- **Mi experiencia:** estado de escucha, notas, valoraciones generales, de pistas y por género. Una valoración no demuestra que haya comprado el álbum.
- **Mi colección:** ejemplares físicos, compras digitales y deseos de adquisición. Puedo tener varias copias de una edición o querer conseguir otra.

<details>
<summary><strong>Ver cómo se relacionan álbum, edición y colección</strong></summary>

```mermaid
flowchart LR
    A["Álbum · obra musical"] --> T["Pistas · identidad"]
    A --> E["Ediciones · vinilo, CD,<br/>casete, digital"]
    E --> ET["Lista de pistas<br/>de cada edición"]
    T --> ET
    A --> U["Mi entrada personal"]
    U --> V["Escuchas, notas<br/>y valoraciones"]
    U --> C["Ejemplares y deseos"]
    C -. "Puede referir" .-> E
```

Este es un esquema **conceptual**; [el modelo formal](docs/tecnica/02-dominio.md) define las relaciones y la integridad. Las pistas de una reedición no se duplican automáticamente como obras independientes.

</details>

## Qué puedes hacer

**Biblioteca y catálogo.** Registrar álbumes manualmente, artistas, créditos, géneros, ediciones, pistas y variantes; revisar candidatos de Wikidata cuando lo solicites, sin copiar cambios automáticamente.

**Colección y personalización.** Navegación lateral en escritorio e inferior en móvil, con Buscar, Mi colección, Deseos, Sugerencias y Ajustes. La colección reúne Álbumes, Artistas, Ejemplares y Calificaciones, con filtros de físico, digital y formato físico. Acciones rápidas, selección de varios discos y vistas con nombre permiten organizarla sin abrir cada ficha. Personalización, cuenta, respaldos y mantenimiento comparten la página de Ajustes; salir de un formulario protege sus cambios pendientes. [Guía de la colección](docs/BIBLIOTECA.md).

**Discografías por artista.** Buscar una banda en MusicBrainz, seleccionar varias obras y revisar coincidencias antes de incorporarlas. El servicio de consulta está configurado en la web; otras instalaciones necesitan alojarlo. [Recorrido y configuración](docs/DISCOGRAFIAS.md).

**Artistas y ediciones.** Abrir la colección de un artista, compararla con su discografía y elegir ediciones con pistas y portada opcionales. Los datos manuales se conservan y los vínculos se revisan antes de guardar. [Guía de artista y edición](docs/ARTISTAS_Y_EDICIONES.md).

**Portadas.** Búsqueda al añadir discos, Completar portadas para la colección y copias optimizadas que puedes ver sin conexión. El respaldo completo incluye las imágenes descargadas; las portadas propias se conservan. [Guía de portadas](docs/PORTADAS.md).

**Experiencia y colección.** Anotar escuchas y valoraciones independientes; registrar formatos físicos o digitales, varias copias y deseos de compra; conservar enlaces personales.

**Reproducción.** Asociar audio propio a este navegador o cargar los reproductores oficiales de Spotify y YouTube desde enlaces admitidos.

**Conservación de datos.** Exportar un JSON de metadatos, o un ZIP completo que incluya archivos de audio propios. Existe cuenta **opcional** para sincronizar metadatos con Supabase; **los bytes de audio no se suben a Supabase**.

**Continuar con tu cuenta.** La sesión se mantiene al volver. Puedes incorporar directamente lo guardado sin cuenta, revisar las diferencias y conservar ambas colecciones, aunque la cuenta ya tenga álbumes. [Acceso y traslado](docs/SINCRONIZACION_SUPABASE.md).

**Recomendaciones opcionales.** Pedir a Gemini o Groq una selección para reescuchar o reevaluar, usando una clave que introduces para esa sesión. La IA no escribe tus notas.

## Estado del proyecto

- **Disponible en 1.1.0:** web/PWA, catálogo, experiencia personal, colección, reproducción, audio local, respaldos y cuenta opcional.
- **Validación pendiente:** pruebas físicas móviles y con almacenamiento limitado. Hay pruebas automáticas con colecciones grandes y presupuestos de código, tarjetas y portadas. [Rendimiento](docs/RENDIMIENTO.md) · [Cobertura de validación](docs/VALIDACION_RECORRIDO.md).
- **Web actualizada el 9 de diciembre:** sesión persistente y traslado directo de la colección local a una cuenta con datos. Mantiene pantallas bajo demanda, colección por páginas, portadas con memoria acotada, wallpapers y diseños portables; DB14/JSON9/ZIP3. [Cambios de la web](CHANGELOG.md).
- **Escritorio:** beta de Windows disponible. [Android tiene su primera entrega definida](docs/ANDROID.md), con audio nativo, archivos elegidos y controles del sistema; todavía sin APK publicado.

## Dónde viven tus datos

| Elemento                                | Almacenamiento                    | Transporte                                   |
| --------------------------------------- | --------------------------------- | -------------------------------------------- |
| Álbumes, ediciones, notas y colección   | IndexedDB local, mediante Dexie 4 | Respaldo JSON9 o snapshot remoto opcional    |
| Audio y portadas descargadas            | IndexedDB del dispositivo         | **ZIP completo**, no JSON ni Supabase        |
| Recursos para abrir la PWA sin conexión | Cache Storage del navegador       | Se descargan de nuevo al instalar/actualizar |
| Clave de recomendaciones                | Memoria de la sesión              | No se incluye en respaldos                   |

La base local usa **Dexie DB14 con 19 almacenes**; el respaldo JSON9, el diseño v1 y el ZIP3 tienen versiones propias. Se siguen leyendo ZIP1 y ZIP2. Guarda una copia fuera del navegador antes de cambiar de origen o limpiar sus datos. [Guía de respaldos](docs/RESPALDOS_JSON.md).

## Arquitectura en una mirada

<details>
<summary><strong>Mostrar componentes principales</strong></summary>

```mermaid
flowchart TB
    UI["React / TypeScript<br/>Biblioteca y fichas"] --> USE["Casos de uso"]
    USE --> DOMAIN["Dominio<br/>catálogo + experiencia"]
    USE --> LOCAL["Dexie / IndexedDB<br/>biblioteca + audio"]
    UI --> PWA["Service worker<br/>recursos sin conexión"]
    USE -. "Solo metadatos, opcional" .-> CLOUD["Supabase<br/>snapshot por cuenta"]
    UI -. "Bajo petición" .-> EXT["Wikidata · Gemini/Groq<br/>Spotify/YouTube"]
```

[Arquitectura por niveles](docs/tecnica/01-arquitectura.md) · [Modelo de dominio](docs/tecnica/02-dominio.md) · [Esquema y versiones](docs/tecnica/03-datos-y-persistencia.md) · [Flujos y estados](docs/tecnica/04-flujos-y-estados.md).

</details>

## Ejecutarlo desde el repositorio

Requiere Node.js **24.15+ dentro de la rama 24**, o **26+**, y npm **12.2.x**. El proyecto fija versiones en `package-lock.json`.

```sh
npm ci
npm run dev
```

Para revisar un cambio:

```sh
npm run check
npm run test:e2e
npm run build:pages
```

La biblioteca local funciona sin configurar Supabase. Las pruebas end-to-end necesitan navegadores Playwright instalados. [Preparación y pruebas](docs/desarrollo/02-entorno-y-verificacion.md).

## Leer según lo que necesites

- **General:** [origen](docs/general/01-origen-y-alcance.md), [uso y límites](docs/general/02-uso-y-limites.md), [identidad visual](docs/general/03-diseno-e-identidad.md).
- **Técnica:** [arquitectura](docs/tecnica/01-arquitectura.md), [dominio](docs/tecnica/02-dominio.md), [datos](docs/tecnica/03-datos-y-persistencia.md), [integraciones](docs/tecnica/05-integraciones-y-seguridad.md).
- **Desarrollo:** [metodología](docs/desarrollo/01-proceso-y-decisiones.md), [verificación](docs/desarrollo/02-entorno-y-verificacion.md), [pendientes](docs/desarrollo/03-evolucion-y-pendientes.md).

[**Índice completo, guías especializadas y ADR**](docs/README.md).

## Autoría, licencia y contenido musical

Creado por Pablo Guzmán ([NicoCG32](https://github.com/NicoCG32)) como proyecto personal e independiente.

El **código y la documentación originales** se distribuyen bajo [PolyForm Noncommercial 1.0.0](LICENSE), dentro de los derechos que su titular puede conceder. Los [avisos propios](NOTICE), [condiciones](LICENSING.md) y [derechos sobre recursos y contenido musical](docs/DERECHOS_Y_RECURSOS.md) se consultan por separado.

La música, las portadas y otros recursos de terceros conservan sus derechos y condiciones de uso. La licencia del programa no autoriza su redistribución.
