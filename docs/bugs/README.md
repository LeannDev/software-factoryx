# Bugs y limitaciones conocidas

| Carpeta | Contenido |
|---|---|
| [open/](open/) | Defectos y limitaciones abiertas. |
| [resolved/](resolved/) | Defectos corregidos, con la causa y el arreglo. |

## Abiertos

| Id | Título | Severidad |
|---|---|---|
| [B-101](open/B-101-registros-del-fixture-falsificables.md) | Una prueba puede escribir registros de axe falsos | Baja (limitación) |
| [B-102](open/B-102-repo-vacio-sin-perfil.md) | Un repositorio vacío no detecta perfil | Baja (fricción) |
| [B-103](open/B-103-control-cruzado-por-conteo.md) | El control de pruebas auditadas compara cantidades, no nombres | Baja |
| [B-104](open/B-104-decide-no-verifica-persona.md) | `decide.mjs` no puede comprobar que lo ejecuta una persona | Media (limitación) |
| [B-105](open/B-105-informes-persistidos-por-el-orquestador.md) | Nada comprueba que el orquestador persista los informes sin modificarlos | Media |
| [B-107](open/B-107-oscilacion-entre-correcciones.md) | La autocorrección no detecta una oscilación entre correcciones | Media |
| [B-108](open/B-108-vez-veces-en-decision-request.md) | `decision-request.md` dice "vez/veces" | Baja (texto) |

## Resueltos

| Id | Título | Fase |
|---|---|---|
| [B-001](resolved/B-001-rutas-absolutas-files-reviewed.md) | Rutas absolutas en `files_reviewed` bloqueaban las auditorías | Previo a F0 |
| [B-002](resolved/B-002-encabezados-con-tilde.md) | ARCHITECT bloqueado por encabezados con tilde | F1 |
| [B-003](resolved/B-003-archivo-de-pruebas-vacio.md) | Un archivo de pruebas vacío contaba como prueba exitosa | F4 |
| [B-004](resolved/B-004-costo-del-fixture.md) | La suite de navegador superaba el límite de tiempo | F5 |
| [B-005](resolved/B-005-servidor-huerfano.md) | El servidor de Playwright quedaba huérfano tras un corte | F5 |
| [B-106](resolved/B-106-devolver-sin-autorizar-archivos-existentes.md) | DEVOLVER no podía autorizar archivos existentes que la tarea no tocó | F6 |

## Formato

Cada bug tiene Síntoma, Causa, Impacto y, si está resuelto, Arreglo y
Test que lo cubre. Al resolverlo, moverlo a `resolved/` con `git mv`.
