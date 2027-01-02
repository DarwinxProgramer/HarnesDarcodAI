# Skills bajo demanda

Una skill es una guía Markdown con metadatos YAML. El catálogo inicial solo incluye nombres y descripciones. El agente solicita el cuerpo completo mediante `load_skill` cuando lo necesita (RF04). Una guía no ejecuta código ni modifica permisos.

| Guía | Uso |
|---|---|
| [code-review](../skills/code-review.md) | Revisar cambios y clasificar riesgos |
| [git-commit](../skills/git-commit.md) | Redactar mensajes según Conventional Commits |
| [refactor-guide](../skills/refactor-guide.md) | Reducir deuda conservando comportamiento |
| [clean-architecture](../skills/clean-architecture.md) | Revisar límites de módulos y dependencias |
| [testing-strategy](../skills/testing-strategy.md) | Elegir pruebas según riesgos |
| [debugging](../skills/debugging.md) | Aislar fallos reproducibles |
| [documentation](../skills/documentation.md) | Documentar interfaces con ejemplos |
| [typescript-best-practices](../skills/typescript-best-practices.md) | Validar datos en TypeScript estricto |

## Crear una guía

Guardar, por ejemplo, `skills/revisar-api.md` en UTF-8. La cabecera requiere nombre y descripción. Las etiquetas son opcionales y deben ser únicas.

```markdown
---
name: revisar-api
description: Verificar compatibilidad de contratos públicos
tags: [api, contratos]
---
Compara la respuesta anterior y la nueva con la misma entrada.
Enumera campos retirados o con tipos incompatibles.
Para cada cambio indica el consumidor afectado y una prueba de regresión.
```

Ejecutar `/reload`, comprobar `/skills` y consultar `/inspect skill revisar-api`. El comando `/skill revisar-api` muestra la guía al usuario. Una llamada del modelo incorpora la guía como observación en su historial. La búsqueda programática `search` contempla nombre, descripción y etiquetas.

## Validación y recarga

[SkillLoader](../src/skills/skill-loader.ts) interpreta YAML y valida la estructura con Zod. Rechaza nombres duplicados tras normalización y conversión a minúsculas. [La lectura local](../src/skills/files.ts) comprueba rutas canónicas y descarta enlaces simbólicos, archivos con varios enlaces físicos y documentos mayores de 64 KiB. La cabecera admite hasta 4096 unidades UTF-16. El descubrimiento examina un prefijo de hasta 8192 bytes para encontrar la cabecera y el comienzo del cuerpo.

La sesión fija la identidad, tamaño y marcas de tiempo de los archivos. Ante cambios detectados, retira la guía del catálogo enviado al modelo hasta recargar. Conserva hasta 16 cuerpos consultados para mostrar una copia anterior rotulada al usuario si el archivo sigue siendo regular y seguro. Las guías nunca leídas carecen de copia. La eliminación o una ruta insegura invalida la copia al detectarse. El cargador autónomo admite también lectura directa sin fijar versiones.

La recarga valida guías, política, perfiles y contexto antes de sustituir el estado activo. Si falla, conserva el índice y la conversación anteriores, aunque los documentos modificados pueden quedar indisponibles. Si tiene éxito, reinicia memoria y copias. Usar `/clear` para retirar observaciones previas de la conversación. Las marcas de archivo no protegen frente a sustituciones hostiles concurrentes.
