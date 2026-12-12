# 006 - Métricas de riesgo de las tareas

Fase: F6. Estado: pendiente.

## Contexto

Las 12 tareas de `factory-lab`, hasta el 2026-12-11, terminaron todas en
riesgo HIGH:

- `pending_manual_verification` aparece en 8 de ellas, y en 2 es el único
  factor.
- `changed_lines` aparece en 8, y nunca es el único factor.

Los umbrales de `policies/risk.json` (líneas, archivos, reintentos)
deciden cuándo interviene la persona. Ajustarlos sin datos rompe la base
"persona solo en riesgo alto", o la vuelve más laxa a ciegas.

## Qué hacer

- Agregar un script de solo lectura, por ejemplo `scripts/risk-report.mjs`,
  que recorra `.factory/tasks/*/`. Por cada tarea, que liste:
  - el nivel y los factores de `risk.json`;
  - la decisión de `decision.json`;
  - si hubo DEVOLVER.
- Agregar un resumen por factor: cuántas veces aparece, cuántas es el
  único, y cuántas de esas tareas se aprobaron sin cambios.
- Documentar el criterio para mover un umbral. Por ejemplo: N tareas que
  escalaron solo por ese factor y que se aprobaron sin DEVOLVER permiten
  subirlo de a poco.
- Revisar con los datos si un criterio `[manual]` de bajo impacto debe
  subir solo el riesgo. Es una decisión sobre la base 4: se discute antes
  de cambiarla.

Los factores que no dependen del tamaño no se relajan: CRITICAL,
`plan_conflicts`, rutas sensibles, escalación e integridad.

## Criterio de cierre

El script resume las tareas de `factory-lab`, y el criterio para ajustar
umbrales queda documentado en la guía de configuración.
