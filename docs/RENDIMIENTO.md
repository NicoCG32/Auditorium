# Rendimiento y espera

La colección mantiene hasta 60 tarjetas por página. La búsqueda y los filtros trabajan con todos los álbumes, y regresar de una ficha conserva la página. Durante una búsqueda pendiente se mantienen los resultados anteriores y se avisa que se están actualizando.

Los formularios y otras pantallas secundarias se descargan al abrirlos. El aviso de espera permanece dentro del marco de navegación; no impide ir a otra sección. Una descarga fallida ofrece reintentar y permite seguir con la colección. Si el navegador conserva el fallo después de recargar, el aviso indica volver a abrir la aplicación.

Las operaciones que ya muestran progreso, como completar portadas, conservan sus contadores y cancelación. Las escrituras que necesitan proteger datos, como restaurar una biblioteca, siguen esperando a confirmar la operación completa.

## Recursos que se limitan

- La lista crea como máximo 60 tarjetas simultáneas; los datos de las otras páginas siguen disponibles para buscar y seleccionar.
- Las portadas locales comparten una lectura mientras se muestran. Al dejar de usarlas, se conservan como máximo 16 imágenes y 2 MiB en caché. Las imágenes que todavía utiliza la pantalla se mantienen hasta que se dejan de usar. Cambiar de biblioteca o cerrar la sesión de portadas libera sus recursos y descarta respuestas tardías.
- Las valoraciones por género se agrupan una vez por entrada. La proyección ya no recorre todas las valoraciones por cada álbum. Filtrar y ordenar se repite sólo cuando cambian sus datos o criterios.
- La prueba de arranque permite menos de 900.000 bytes de JavaScript sin comprimir, incluidos los módulos precargados, y comprueba que los formularios secundarios no se descarguen antes de abrirlos.

La preparación para usar la PWA sin conexión sigue descargando los recursos necesarios en segundo plano. La carga bajo demanda reduce el código que necesita ejecutar la primera pantalla; no elimina los recursos que hacen falta para abrir después las otras secciones sin red.

## Medición de referencia

Comparación local con una colección ficticia validada de 1.000 álbumes, tres valoraciones por género y ejemplares físicos/digitales. Chromium, CPU limitada a 4 veces su tiempo habitual, compilación de producción, mismo tamaño de ventana y mediana de tres reaperturas. El service worker se bloqueó para separar el coste de la pantalla de la instalación sin conexión.

| Medida                                            |    Antes | Después aproximado |
| ------------------------------------------------- | -------: | -----------------: |
| JavaScript inicial, incluidos módulos precargados |  1,13 MB |            0,86 MB |
| Elementos de página con 1.000 álbumes             |   23.139 |              1.528 |
| Reapertura de la colección                        |   2,57 s |             0,73 s |
| Resultados de búsqueda disponibles                |   391 ms |             165 ms |
| Memoria JavaScript tras recoger objetos sin uso   | 17,64 MB |           10,17 MB |

Por separado, preparar una lista de 5.000 álbumes y 15.000 valoraciones por género pasó de unos 694 ms a 51 ms en Node, con cinco muestras. Los tiempos dependen del equipo, el navegador, la caché y los datos; la prueba de recursos verifica límites concretos sin exigir un tiempo universal.

Las pruebas usan [datos ficticios](../src/test/large-library.fixture.ts), comprueban que exportar antes y después conserva la biblioteca y recorren teclado, móvil, errores de descarga y selección en varias páginas. En WebKit de Windows se utiliza un lote local menor porque su escritura nativa tarda más; la validación en Linux mantiene los 1.000 álbumes en los tres motores. Continúan pendientes las pruebas con dispositivos móviles físicos.

```bash
npm run test:e2e -- e2e/performance.spec.ts e2e/performance-budget.spec.ts
```

[Biblioteca](BIBLIOTECA.md) · [Navegación](NAVEGACION.md) · [Validación](VALIDACION_RECORRIDO.md)
