# 002 - Corrida real del flujo con la suite de navegador

Fase: F5. Estado: completada (proyecto de prueba `factory-lab`).

## Contexto

Los fixtures de `runtime/` se probaron con Playwright, pytest-playwright y
axe-core reales. La primera corrida completa con agentes detectó dos
defectos, ya corregidos: el costo del fixture (la suite superaba los 180 s)
y el servidor de Playwright huérfano tras un corte por tiempo (ver
[bugs/resolved](../../bugs/resolved/)).

## Resultado

Ocho tareas de `factory-lab` llegaron a MAIN con la suite de navegador
ejecutada y auditada (`code.json` `tests.browser.executed` y `passed`):

| Tarea | Commit | Capturas |
|---|---|---|
| `SF-20261207-0f81889b-4ef` | `62e6df9` | 3 |
| `SF-20261207-44771bc2-832` | `ee1656e` | 3 |
| `SF-20261208-7e19d667-707` | `a17bc76` | 5 |
| `SF-20261208-9fc9ed06-2fc` | `00aaeb4` | 5 |
| `SF-20261208-a41fbda6-1e8` | `0bb1991` | 5 |
| `SF-20261208-f96ba22f-e94` | `04bccbf` | 3 |
| `SF-20261211-03127762-d3f` | `6fbd0f9` | 6 |
| `SF-20261211-4c2df604-df5` | `5b17dc7` | 6 |

Verificado en detalle en `SF-20261211-03127762-d3f`:

- `browser/<intento>/` tiene `axe/`, `junit.xml`, `results/` y
  `screenshots/`; 61 pruebas e2e pasaron con 305 registros del fixture y
  ningún `axe_skipped`.
- UI/UX recibió las 6 capturas (`ui-ux-snapshot.json`
  `browser.screenshots` y `screenshot_details`) y su informe las usa.
- QA evaluó los criterios con los resultados end-to-end.
- Riesgo HIGH, aprobada por la persona e integrada en `main`.

Lo que surgió de estas corridas quedó registrado aparte: B-106 (resuelto),
B-107, y las tareas 005, 006 y 007.

## Criterio de cierre

Una tarea con cambios de interfaz llega a MAIN o a una decisión humana con
la suite de navegador ejecutada y auditada. Cumplido.
