# B-101 - Una prueba puede escribir registros de axe falsos

Estado: abierto (limitación aceptada en F5, D3).

## Síntoma

Las pruebas end-to-end ejecutan código arbitrario. Una prueba podría
escribir registros en el directorio de artefactos y simular una auditoría
de accesibilidad limpia.

## Mitigación actual

- El controlador rechaza pruebas que mencionen `SF_BROWSER_ARTIFACTS`.
- Cada prueba exitosa necesita registros en todos los viewports.
- SECURITY y REVIEWER leen las pruebas.

## Posible solución

Que el fixture firme los registros con una clave que solo conozca el
controlador, entregada por un canal que la prueba no pueda leer.
