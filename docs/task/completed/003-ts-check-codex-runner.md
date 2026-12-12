# 003 - `// @ts-check` en codex-runner.mjs

Fase: F0. Estado: completada.

## Contexto

F0 agregó `// @ts-check` con tipos JSDoc a `scripts/lib/`. Faltaba
`scripts/lib/codex-runner.mjs`.

## Resultado

- `// @ts-check` y tipos JSDoc: `CodexPolicy` (los campos de
  `policies/reviewer.json` que usa la ejecución), `CodexExecution` (el
  resultado) y los parámetros de `runCodexReview`.
- `result.error` se lee como `NodeJS.ErrnoException` para acceder a
  `code` sin cambiar el comportamiento.
- Verificado con `tsc --noEmit --checkJs --strict` (TypeScript y
  `@types/node` instalados fuera del repo) y la suite completa en verde.

## Criterio de cierre

`node --test "tests/**/*.test.mjs"` en verde y sin errores de tipos en el
editor.
