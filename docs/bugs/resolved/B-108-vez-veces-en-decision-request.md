# B-108 - `decision-request.md` dice "vez/veces"

Estado: resuelto.

## Síntoma

El motivo `human_returned` de `risk-assessor.mjs` dice "Una persona la
devolvio a CODE 1 vez/veces: confirmar el resultado." El texto llega
igual a `risk.json` y a `decision-request.md`.

## Causa

El mensaje tenía "vez/veces" escrito fijo, sin mirar la cantidad.

## Impacto

Solo de lectura: el documento que lee la persona queda descuidado.

## Arreglo

`humanReturnedDetail` en `scripts/lib/risk.mjs` elige "vez" o "veces"
según `humanReturns`; `risk-assessor.mjs` la usa para el factor.

## Test

`tests/risk-main.test.mjs`: "el motivo human_returned dice vez o veces
segun la cantidad (B-108)" cubre 1 y 2, y la prueba de DEVOLVER comprueba
"1 vez:" en `risk.json` y en `decision-request.md`.
