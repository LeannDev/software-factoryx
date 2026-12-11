# Arquitectura

Software Factory es un plugin de Claude Code. Opera sobre **otro**
repositorio Git (el proyecto objetivo): el del directorio desde el que se
invoca Claude. Todo el estado de una tarea vive en
`.factory/tasks/<task_id>/` de ese proyecto, que tiene que estar ignorado
por Git.

## Reparto de responsabilidades

| Pieza | Dónde | Responsabilidad |
|---|---|---|
| Orquestador | `skills/desarrollo/SKILL.md` | Invoca scripts y agentes en orden y transporta sus resultados. Nunca implementa, audita ni corrige por sí mismo. |
| Scripts deterministas | `scripts/*.mjs` | Dueños del estado, las transiciones, las ramas, los snapshots, la validación de informes y la ejecución de pruebas y de Codex. Imprimen JSON. |
| Subagentes | `agents/*.md` | `architect` (plan), `code` (único que escribe), `security`, `ui-ux` y `qa` (auditores de solo lectura). Devuelven Markdown o JSON. |
| REVIEWER | `scripts/reviewer.mjs`, `prompts/reviewer.md` | Revisión independiente con `codex exec` en sandbox `read-only`; salida validada contra `schemas/reviewer-output.json`. |
| Políticas | `policies/*.json` | Configuración vinculante de cada etapa. No se modifican durante una tarea. |
| Perfiles por stack | `policies/profiles/*.json` | Cómo detectar el stack, qué rutas puede tocar CODE, con qué intérprete y comandos se prueban. |
| Fixtures de navegador | `runtime/` | Miden accesibilidad (axe-core), desborde y capturas en cada prueba end-to-end. |
| Decisión humana | `skills/decidir`, `scripts/decide.mjs`, `hooks/` | Solo una persona aprueba, devuelve o rechaza un riesgo alto; el hook impide que lo haga el modelo. |
| Guardia de informes | `hooks/guard-reports.mjs` | Los informes de los agentes se guardan una sola vez y no se modifican (B-105). |

## Scripts por etapa

| Etapa | Script | Qué hace |
|---|---|---|
| INPUT | `init-task.mjs` | Exige `main` limpio, detecta el perfil, verifica el entorno, crea `task.json` y `profile-summary.md`. |
| ARCHITECT | `update-task.mjs` | Valida las secciones de `plan.md` y los criterios `[auto]`/`[manual]`. |
| ARCHITECT (formato) | `architect-retry.mjs` | Si el formato del plan se rechaza, lo archiva y habilita un nuevo intento de ARCHITECT (`policies/architect.json`). |
| BUILDER | `prepare-builder.mjs` | Crea la rama `factory/<task_id>` y `build.json`. |
| CODE | `validate-code.mjs`, `finalize-code.mjs` | Valida rutas y límites, ejecuta pruebas unitarias y la suite de navegador. |
| SECURITY, UI/UX, QA | `security.mjs`, `ui-ux.mjs`, `qa.mjs` | `start` (snapshot) y `finalize` (valida el informe del agente contra la política). |
| REVIEWER | `reviewer.mjs` | Ejecuta Codex y normaliza su informe. |
| Autocorrección | `remediation.mjs` | Decide RETRY, ESCALATE o STOP; archiva el intento y escribe `fix-plan.json`. |
| RISK_ASSESSOR | `risk-assessor.mjs` | Clasifica el riesgo con `policies/risk.json`. |
| Decisión | `decide.mjs` | APROBAR, DEVOLVER (con `--permitir <ruta>` para archivos existentes) o RECHAZAR (solo una persona). |
| MAIN | `main.mjs` | Commit con trailer `Software-Factory-Task` y `merge --ff-only`. |
| Brain (bandeja) | `brain-capture.mjs`, `brain-inbox.mjs`, `brain-promote.mjs` | Captura lo aprendido al terminar el flujo; lista la bandeja; promoción o descarte (solo una persona). |

## Bibliotecas (`scripts/lib/`)

| Módulo | Uso |
|---|---|
| `common.mjs` | Rutas, lectura y escritura de JSON, transiciones, errores. |
| `integrity.mjs` | Snapshot y fingerprint del working tree. |
| `plan.mjs` | Lectura tolerante de `plan.md` y de los criterios de aceptación. |
| `profile.mjs` | Perfiles, detección, `factory.config.json`, entorno y rutas. |
| `qa-runner.mjs` | Chequeos y pruebas del perfil (TAP y JUnit), sin shell. |
| `junit.mjs` | Parser mínimo de JUnit XML. |
| `browser-runner.mjs` | Suite de navegador y controles cruzados de los registros del fixture. |
| `run-tree.mjs` | Ejecuta la suite y, al agotarse el tiempo, termina todo el árbol de procesos. |
| `interface.mjs` | Política UI/UX y detección de archivos de interfaz. |
| `remediation.mjs` | Constantes de la autocorrección y firmas de problemas repetidos. |
| `brain.mjs` | Brain del proyecto (F7a): lectura desde Git, front matter, selección por agente y verificación. |
| `brain-inbox.mjs` | Bandeja del brain (F7b): fuentes de captura, ids estables, recorte y bloque de promoción. |
| `risk.mjs`, `glob.mjs`, `codex-runner.mjs`, `reviewer-validator.mjs` | Riesgo, patrones glob, ejecución y validación de Codex. |

## Archivos de una tarea

En `.factory/tasks/<task_id>/` del proyecto objetivo:

| Archivo | Lo escribe |
|---|---|
| `task.json`, `profile-summary.md`, `brain/<agente>.md` | `init-task.mjs` |
| `plan.md` | orquestador (informe de ARCHITECT) |
| `build.json` | `prepare-builder.mjs` y controladores |
| `<etapa>-report.json` | orquestador (informe crudo del agente) |
| `<etapa>-snapshot.json`, `<etapa>.json` | controladores (`start` / `finalize`) |
| `browser/<intento>/` | `browser-runner.mjs` (JUnit, registros de axe, capturas) |
| `plan-rejected-<n>.md`, `plan-rejected-<n>.json` | `architect-retry.mjs` |
| `fix-plan.json`, `remediation.json`, `attempts/<n>/` | `remediation.mjs` |
| `escalation.json` | `remediation.mjs` (ESCALATE) |
| `risk.json`, `decision-request.md` | `risk-assessor.mjs` |
| `decision.json` | `decide.mjs` |
| `main.json` | `main.mjs` |

## Convenciones

- Procesos siempre con `execFileSync`/`spawnSync`, argumentos en arreglo y
  `shell: false`.
- Archivos de estado nuevos con `flag: "wx"`.
- Código, mensajes, agentes y skills en español (sin tildes en los
  scripts).
- Todo cambio en un controlador, una política o un contrato de informe va
  acompañado de su test.
