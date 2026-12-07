# 003 - `// @ts-check` en codex-runner.mjs

Fase: F0. Estado: pendiente.

## Contexto

F0 agregó `// @ts-check` con tipos JSDoc a `scripts/lib/`. Falta
`scripts/lib/codex-runner.mjs`.

## Qué hacer

Agregar `// @ts-check` y los tipos JSDoc necesarios, sin cambiar el
comportamiento.

## Criterio de cierre

`node --test "tests/**/*.test.mjs"` en verde y sin errores de tipos en el
editor.
