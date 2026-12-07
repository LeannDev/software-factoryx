# B-002 - ARCHITECT bloqueado por encabezados con tilde

Estado: resuelto en F1 (`c9e9beb`).

## Síntoma

`plan.md` se rechazaba porque el modelo escribía "Criterios de aceptación"
con tilde, numerado o en negrita.

## Causa

`update-task.mjs` comparaba los encabezados como strings exactos.

## Arreglo

`scripts/lib/plan.mjs` compara encabezados normalizados (sin tildes,
mayúsculas, numeración ni énfasis). Tests en `tests/plan.test.mjs`.
