# B-102 - Un repositorio vacío no detecta perfil

Estado: abierto (comportamiento aprobado en F4).

## Síntoma

En un proyecto nuevo, sin `package.json` ni archivos `.js` versionados,
`init-task.mjs` no detecta ningún perfil y pide un `factory.config.json`.

## Impacto

Un paso extra al empezar un proyecto desde cero.

## Posible solución

Documentarlo en la guía de configuración (hecho) o asumir `node` cuando el
repositorio no tiene ningún archivo de código.
