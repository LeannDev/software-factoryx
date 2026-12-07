# B-004 - La suite de navegador superaba el límite de tiempo

Estado: resuelto en F5 (`3da8d78`).

## Síntoma

En `factory-lab`, una tarea con 20 pruebas end-to-end agotó los 180 s y
terminó escalada como `timeout` sin resultados de axe.

## Causa

El fixture ejecutaba axe y tomaba una captura de página completa en cada
prueba y cada viewport: unos 2,6 s por viewport, 60 capturas y 60
auditorías para 20 pruebas.

## Arreglo

Solo la primera prueba auditada toma capturas, y un estado de página ya
auditado (URL, DOM, medios emulados y viewport) reutiliza el resultado de
axe. Las mismas 20 pruebas pasaron a tardar 59 s (26 auditorías, 3
capturas). `browser.timeout_ms` subió a 300000.
