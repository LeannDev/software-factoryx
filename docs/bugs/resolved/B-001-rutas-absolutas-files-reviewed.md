# B-001 - Rutas absolutas en files_reviewed bloqueaban las auditorías

Estado: resuelto (antes de F0).

## Síntoma

SECURITY, UI/UX, QA y REVIEWER terminaban en BLOCK aunque el informe era
correcto.

## Causa

Los agentes (y Codex) informaban rutas absolutas en `files_reviewed`, y la
comparación con el snapshot usaba rutas relativas.

## Arreglo

`normalizeReviewedFiles` normaliza las rutas antes de comparar. En F3.1 se
aplicó lo mismo a las rutas de los hallazgos.
