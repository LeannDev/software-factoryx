# B-108 - `decision-request.md` dice "vez/veces"

Estado: abierto.

## Síntoma

El motivo `human_returned` de `risk-assessor.mjs` dice "Una persona la
devolvio a CODE 1 vez/veces: confirmar el resultado." El texto llega
igual a `risk.json` y a `decision-request.md`.

## Impacto

Solo de lectura: el documento que lee la persona queda descuidado.

## Posible solución

Elegir "vez" o "veces" según `humanReturns`, y cubrir los dos casos con
un test.
