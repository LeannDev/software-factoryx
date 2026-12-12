# 005 - Texto propio al promover una entrada del brain

Fase: F7b. Estado: pendiente.

## Contexto

`brain-promote.mjs` copia el texto de la entrada tal cual. La primera
lección promovida en `factory-lab` fue una indicación de DEVOLVER, que
habla de esa tarea concreta: "Preferencias ahora recuerda el tema… en
index.html, consentimiento-cookies.js y politica-cookies.html". Como regla
para tareas futuras sirve más escrita en general, y hoy la persona tiene
que editar el archivo a mano después de promover.

## Qué hacer

- Agregar a `brain-promote.mjs` la opción `--texto "<regla>"` para el
  bloque promovido. El texto original de la entrada queda como evidencia
  debajo.
- Validar el texto igual que una entrada: no vacío y dentro de
  `inbox.max_entry_bytes`.
- Registrar en la entrada que el texto promovido no es el original.
- Actualizar `skills/brain/SKILL.md` y la guía de configuración, y agregar
  los tests.

## Criterio de cierre

Una promoción con `--texto` crea el bloque con la regla de la persona y la
evidencia original. La suite queda en verde.
