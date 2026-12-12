# 007 - Límite de líneas separado para código y pruebas

Fase: F6. Estado: pendiente. Depende de [006](006-metricas-de-riesgo.md).

## Contexto

`risk-assessor.mjs` suma las líneas modificadas de todos los archivos y
las compara con `max_changed_lines` (400). En
`SF-20261211-03127762-d3f`, buena parte de las 447 líneas eran pruebas
e2e nuevas. Una prueba nueva no tiene el mismo riesgo que una línea de
código de producción, así que el límite castiga las tareas bien probadas.

## Qué hacer

- Clasificar cada archivo modificado como prueba o código con el
  descubrimiento de pruebas del perfil.
- Reemplazar `max_changed_lines` por dos límites, uno para código y otro
  más alto para pruebas, en una versión nueva del esquema de
  `policies/risk.json`.
- Mostrar en `risk.json` y en `decision-request.md` las dos cifras.
- Agregar los tests.

## Criterio de cierre

Los valores se eligen con los datos de 006. La suite queda en verde.
