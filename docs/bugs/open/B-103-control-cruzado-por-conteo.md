# B-103 - El control de pruebas auditadas compara cantidades

Estado: abierto.

## Síntoma

`browser-runner.mjs` verifica, por viewport, que la cantidad de pruebas
auditadas sea igual a la de pruebas exitosas. Los nombres del JUnit
(Playwright, pytest) no coinciden exactamente con los del fixture, así que
se usan solo para el detalle.

## Impacto

Si una prueba no usa el fixture y otra genera registros duplicados con
nombres distintos, el conteo podría coincidir.

## Posible solución

Que el fixture registre el identificador interno de la prueba
(`testInfo.testId` en Playwright, `nodeid` en pytest) y que el JUnit se
cruce por ese identificador.
