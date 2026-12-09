# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Qué es este repositorio

Un **plugin de Claude Code** (`.claude-plugin/plugin.json`, nombre `software-factory`) que orquesta un flujo multiagente de desarrollo sobre *otro* proyecto Git. Este repo no es el proyecto objetivo: los scripts operan sobre el repositorio desde el que se invoca Claude (`git rev-parse --show-toplevel` del cwd), y escriben el estado en `.factory/tasks/<task_id>/` de ese proyecto.

Todo el código, los mensajes de error, los agentes y las skills están en español (sin tildes en los scripts). Mantener ese idioma y estilo.

## Bases

Antes de modificar o crear cualquier pieza, consultar `docs/bases.md`: determinista, programática, con contexto (nunca a ciegas), persona solo en riesgo alto, integrar exactamente lo verificado. Un cambio que rompa una base se discute primero.

## Comandos

No hay `package.json`, build ni linter. Los scripts son ESM puros (`.mjs`) que usan solo módulos `node:` integrados.

```bash
# Suite completa (crea repos git temporales y ejecuta los scripts reales)
node --test "tests/**/*.test.mjs"

# Un archivo o un test puntual
node --test tests/security.test.mjs
node --test --test-name-pattern="remediation" "tests/**/*.test.mjs"

# Comprobar sintaxis de un script
node --check scripts/<script>.mjs

# Cargar el plugin desde un proyecto de prueba (repo git limpio, en main)
claude --plugin-dir /ruta/software-factory
# Dentro de Claude: /software-factory:desarrollo "<objetivo>"   o   /software-factory:status
```

`node --test tests/` no funciona en Node 24 (interpreta el directorio como módulo): usar el glob entre comillas.

Los tests (`tests/helpers/factory.mjs`) recorren el flujo real con informes JSON de ejemplo en lugar de agentes, y con un ejecutable `codex` falso en `PATH` para REVIEWER. Cualquier cambio en un controlador, una política o un contrato de informe debe ir acompañado de su test.

El proyecto objetivo tiene que ignorar `.factory/` en Git (`.gitignore` o `.git/info/exclude`): si no, los archivos de estado aparecen en `git status` y rompen los snapshots y la validación de CODE.

Requisitos externos: Node.js, Git, Codex CLI (`codex`, usado por REVIEWER) y `codex-plugin-cc`. En proyectos Python, el intérprete con `pytest` (y `pytest-django` en Django) instalado en el entorno del proyecto: la factory nunca instala dependencias.

Los tests de Python usan un intérprete falso en `<repo>/.venv/bin/python` (`useFakePython` en `tests/helpers/factory.mjs`); el test con pytest real se saltea si la máquina no lo tiene. Los de navegador (F5) usan un Playwright falso en `<repo>/node_modules/@playwright/test/cli.js` (`useBrowserRepo`). `tests/browser-real.test.mjs` prueba los fixtures de `runtime/` con Playwright y axe reales, y se saltea salvo que `SF_TEST_PLAYWRIGHT_DIR` apunte a un directorio con `node_modules/` (`@playwright/test`, `@axe-core/playwright`) y `browsers/` (`PLAYWRIGHT_BROWSERS_PATH=<dir>/browsers npx playwright install chromium`); para Python, además `SF_TEST_PYTHON_VENV` con `pytest`, `pytest-playwright` y `axe-playwright-python`.

## Arquitectura

### Flujo de etapas

`skills/desarrollo/SKILL.md` es el orquestador: le indica a Claude ejecutar las etapas en orden estricto
`INPUT → ARCHITECT → BUILDER → CODE → SECURITY → (autocorrección) → UI/UX → QA → REVIEWER → RISK_ASSESSOR → MAIN`.
`docs/architecture/software_factory_flow.jpg` muestra el diagrama. Principio rector: la persona interviene solo en riesgo alto, dentro de RISK_ASSESSOR; todo bloqueo se corrige automáticamente o llega a RISK_ASSESSOR como decisión. CI/CD, STAGING y lo posterior no están implementados.

Reparto de responsabilidades (principio central del diseño):

- **Scripts deterministas (`scripts/*.mjs`)**: dueños del estado, transiciones, ramas, snapshots, validación de informes y ejecución de pruebas/Codex. Imprimen JSON en stdout (éxito) o stderr (`{success:false,error}`) y ponen `exitCode=1` al fallar. Un exit code ≠ 0 puede ser un BLOCK válido, no solo un error.
- **Subagentes (`agents/*.md`)**: `architect`, `code`, `security`, `ui-ux`, `qa`. Se invocan como `software-factory:<nombre>`. Solo `code` escribe (y solo bajo `src/` y `tests/`); el resto son auditores de solo lectura. Devuelven Markdown (architect → `plan.md`) o JSON (`<etapa>-report.json`) que el orquestador persiste tal cual con Write.
- **Orquestador (la skill)**: nunca implementa, audita ni corrige por sí mismo; solo invoca scripts y agentes y transporta sus resultados.
- **REVIEWER** no es un subagente Claude: `scripts/reviewer.mjs` ejecuta `codex exec` en sandbox `read-only` vía `scripts/lib/codex-runner.mjs`, con `prompts/reviewer.md` (incluye los criterios de severidad) y salida validada contra `schemas/reviewer-output.json` (`scripts/lib/reviewer-validator.mjs`). Revisión repetida (`lib/review-delta.mjs`): cada revisión guarda el contenido revisado como blobs de Git (`git hash-object -w`, sin tocar índice ni working tree) en `reviewer-snapshot.json.baseline`; la siguiente lo compara con el último archivado en `attempts/`, escribe `reviewer-delta.json`/`reviewer-delta.diff` y se los pasa a Codex (nunca los hallazgos anteriores). Según `policies/reviewer.json` `rereview`, un MEDIUM fuera de las líneas cambiadas (± `delta_line_margin`) va a `deferred_findings`, no bloquea y RISK_ASSESSOR lo marca como diferido; CRITICAL y HIGH bloquean siempre. Sin revisión anterior o con un blob faltante, la revisión es completa.

### Máquina de estados (`scripts/update-task.mjs`)

`task.json` tiene `stage` + `status` (`running | pending | blocked | failed`). El mapa `transitions` define las únicas transiciones válidas; `pending` significa "etapa terminada, lista para la siguiente". Las únicas transiciones hacia atrás son `CODE|SECURITY|UI_UX|QA|REVIEWER:blocked → CODE:running` (autocorrección), y solo las autoriza `remediation.mjs`: `update-task.mjs` exige un `remediation.json` autorizado, un `fix-plan.json` con la misma etapa de origen y el informe bloqueado archivado en `attempts/`.

Además de la transición, `update-task.mjs` hace verificaciones cruzadas por etapa: secciones obligatorias de `plan.md` (incluida la línea `UI_UX_REQUIRED: true|false` en "Especialistas necesarios" y `READY|BLOCKED` bajo "Estado"), existencia y coherencia de los informes normalizados, igualdad de `attempt` entre informes y de la huella del working tree. Al agregar una etapa nueva hay que tocar en conjunto: `transitions`, los checks de `update-task.mjs`, un script controlador, su política, el agente (si lo hay) y la sección correspondiente de la skill.

### Patrón de controlador por etapa

`security.mjs`, `ui-ux.mjs` y `qa.mjs` usan `start <task_id>` / `finalize <task_id>`; `reviewer.mjs`, `finalize-code.mjs`, `prepare-builder.mjs` y `remediation.mjs` reciben solo `<task_id>`.

- `start`: transiciona a `running`, toma un snapshot y escribe `<etapa>-snapshot.json` (UI/UX puede devolver `SKIPPED` según `policies/ui-ux.json`; QA ejecuta pruebas primero y devuelve `REVIEW_REQUIRED`/`BLOCK`).
- El agente devuelve `<etapa>-report.json` (informe crudo).
- `finalize`: valida el informe contra la política, vuelve a tomar el snapshot, comprueba integridad y escribe el informe normalizado `<etapa>.json` (`code.json`, `security.json`, `ui-ux.json`, `qa.json`, `reviewer.json`), con decisión `PASS | BLOCK | ERROR`.

### Integridad (`scripts/lib/integrity.mjs`)

`createSnapshot()` toma un fingerprint SHA-256 del working tree (rama, HEAD, `main`, y hash/modo/tamaño de cada archivo modificado o sin seguimiento). Rechaza archivos eliminados, cambios en el índice (staged), symlinks y rutas fuera del repo. Cada etapa posterior a CODE exige que el fingerprint actual coincida con el registrado por todas las etapas anteriores: cualquier modificación de archivos después de CODE invalida la cadena.

### Otras piezas

- `lib/plan.mjs`: lectura de `plan.md`. Los encabezados se comparan normalizados (sin tildes, mayúsculas, numeración ni énfasis), porque los modelos tienden a "corregirlos". Toda lectura del plan debe pasar por aquí, no por comparaciones exactas de strings. `parseAcceptanceCriteria` lee los criterios `- [auto] CA1: ...` / `- [manual] CA2: ...`: un plan READY debe clasificarlos todos y tener al menos uno `[auto]`. En QA, un `[auto]` debe quedar `MET`; un `[manual]` en `NOT_VERIFIED` no bloquea y va a `pending_manual_verification`.
- `lib/common.mjs`: utilidades compartidas por todos los controladores (`assert`, `readJson`/`writeJson` exclusivo por defecto, `updateTask`, `markFailed`, `recordBuildResult` para `build.json`, `printResult`/`printFailure`, rutas del plugin y de la tarea). Usarlas en lugar de redefinirlas.

- `init-task.mjs`: exige rama `main` y working tree limpio; genera `task_id` con formato `SF-YYYYMMDD-<12 hex>` (validado por regex en los demás scripts). Detecta el perfil del stack, verifica el entorno y registra `task.profile` (`name`, `sha256`, `interpreter`, `config_sha256`) y `profile-summary.md`, que se pasa a todos los agentes y a Codex.
- `lib/profile.mjs` (F4): perfiles por stack en `policies/profiles/<nombre>.json` (`node`, `python-pytest`, `python-django`): detección (`all`/`any`/`any_extension`/`none`), rutas `allowed`/`forbidden`/`sensitive` (globs de `lib/glob.mjs`), descubrimiento de pruebas, intérprete y `requires`, chequeos (`per_file`/`once`), comando de pruebas (`tap` o `junit`) y entorno. El override `factory.config.json` versionado en la raíz del proyecto puede fijar el perfil, el intérprete, reemplazar `allowed`, sumar `forbidden`/`sensitive`, pasar variables y omitir chequeos (sube el riesgo); no puede relajar los controles. `FACTORY_FORBIDDEN` protege siempre `.factory/`, el override, entornos y archivos de dependencias. `loadTaskProfile` verifica los sha256 en cada controlador; una tarea sin `profile` se rechaza.
- `prepare-builder.mjs`: crea la rama `factory/<task_id>` y `build.json`. Es el único lugar que crea ramas; `main.mjs` es el único que hace commit y merge.
- `risk-assessor.mjs` (F6): clasifica el riesgo de forma determinista con `policies/risk.json` (escalación, conflictos del plan que CODE declara en `code-report.json.plan_conflicts` —requisitos que contradicen una prueba existente, otra regla o una limitación de la propia factory (fixture, runner, políticas); no bloquean CODE, siempre dan riesgo alto y los auditores los reportan como mucho LOW—, devolución humana, verificaciones manuales pendientes, hallazgos MEDIUM+ no bloqueantes, correcciones, tamaño, rutas sensibles). Entra desde `REVIEWER:pending` o desde `<etapa>:blocked` con `escalation.json` (lo escribe `remediation.mjs` cuando decide `ESCALATE`; los motivos técnicos siguen dando `STOP`). Riesgo bajo → `RISK_ASSESSOR:pending`; alto → `RISK_ASSESSOR:awaiting_approval` y `decision-request.md`. `approvable` solo es true si la implementación completó todas las auditorías.
- `decide.mjs`: decisión humana `APROBAR | DEVOLVER | RECHAZAR`. Solo la ejecuta una persona (skill `decidir`, invocable solo por el usuario, y el hook `hooks/guard-decision.mjs`, que bloquea desde Bash `decide.mjs`/`decision.json` y las escrituras con herramientas sobre los registros de riesgo). `DEVOLVER` archiva el intento y vuelve a `CODE:running` con `fix-plan.json` (`source_stage: RISK_ASSESSOR`, `human_instructions`, `allow_new_files`); cuenta en `remediation.json.human_returns`, no en el presupuesto automático. `task.attempt = retries_used + human_returns` (`attemptCount`).
- `main.mjs`: con `RISK_ASSESSOR:pending`, agrega uno por uno los archivos del snapshot, hace commit (trailer `Software-Factory-Task`) e integra con `merge --ff-only`. Si `main` avanzó, termina en `MAIN:blocked` sin integrar. Nunca hace push, rebase ni reset.
- `remediation.mjs`: autocorrección con un adaptador por etapa de origen (CODE, SECURITY, UI_UX, QA, REVIEWER) que separa lo corregible (hallazgos, criterios `NOT_MET`, fallos de pruebas) de lo que detiene el flujo (integridad, auditoría incompleta, criterios sin evaluar, `CRITICAL` de SECURITY o REVIEWER, timeout). Detecta falta de progreso: cada entrada del historial guarda firmas estables de sus problemas (`problemSignature`), y si una reaparece tras una corrección se detiene (`stop_on_repeated_problem`). Presupuesto compartido por tarea según `policies/remediation.json` (v2). Archiva en `attempts/<nnn>/` los informes de la etapa de origen y de las anteriores, escribe `fix-plan.json` y `remediation.json`, e incrementa `task.attempt`. El `fix-plan` lleva además el contexto de la corrección (`lib/correction-context.mjs`, también en `DEVOLVER` de `decide.mjs`): `previous_corrections` (lo pedido y la respuesta de CODE en cada corrección anterior), `last_correction` con el diff de la última corrección en `last-correction.diff` (calculado desde `previous_baseline`, los blobs de Git del contenido de partida que guarda cada `fix-plan`) `existing_tests` (pruebas del commit base según el perfil, `related` si mencionan un archivo de la tarea), `optional_findings` (hallazgos del intento que no bloquearon, sin INFO: CODE puede corregirlos si el cambio es chico, para que no reaparezcan en cada vuelta; no cuentan para `problemSignature`) y `plan_conflicts` del intento. Tras cada corrección se repite todo desde SECURITY hasta REVIEWER; Codex no recibe los hallazgos anteriores. Las constantes compartidas están en `lib/remediation.mjs`.
- `run-tests.mjs`: runner acotado de CODE. El agente lo ejecuta con Bash durante la implementación (solo en `CODE:running`). Corre `validate-code.mjs` y `runQA`; con `--browser`, si las unitarias pasan, también la suite de navegador completa, con artefactos en `browser/<intento>-dev-<n>/` para no pisar los de `finalize-code.mjs`. No cambia el estado de la tarea y su resultado es informativo, porque `finalize-code.mjs` repite todo. Los límites por intento están en `policies/code.json` (`test_runs.max_per_attempt` y `test_runs.max_browser_per_attempt`, por separado) y cada ejecución queda en `test-runs.json` con su `kind` (`unit`/`browser`). `finalize-code.mjs` rechaza `tests_executed: true` si no hay ejecuciones en el intento y las copia a `code.json.dev_test_runs`. `hooks/guard-code.mjs` (por `agent_type: software-factory:code`) le permite a CODE ese único comando de Bash (con `--browser` como único argumento opcional), compara rutas reales y bloquea sus escrituras en `.factory/`.
- `validate-code.mjs` / `finalize-code.mjs`: aplican las rutas del perfil y `policies/code.json` (sin borrados/symlinks/ejecutables, límites de cantidad y tamaño). En modo de corrección solo se pueden tocar los `allowed_files` del `fix-plan` y, si la política lo permite, crear archivos de pruebas según `tests.new_file_patterns` del perfil. `finalize-code.mjs` además ejecuta las pruebas con el runner de QA y bloquea CODE si fallan, antes de las auditorías.
- `lib/qa-runner.mjs`: ejecuta los chequeos y las pruebas que declara el perfil, con su intérprete, entorno mínimo y sin shell. Todo lo que escriben los procesos (informe JUnit, `HOME`, `TMPDIR`) va a un directorio temporal fuera del repo; en Python además sin bytecode ni `.pytest_cache`. Interpreta TAP (Node; un archivo de pruebas vacío es `empty_test_file`) y JUnit XML (`lib/junit.mjs`). Devuelve `issues` tipados (`syntax_error`, `test_failed`, `missing_tests`, `collection_error`, `missing_migration`, `environment_error`, `timeout`, etc.) con extractos de la salida, que la autocorrección usa para decidir y para informar a CODE. `environment_error` es un motivo técnico (`STOP`).
- `lib/browser-runner.mjs` (F5): suite de navegador, opt-in con `"browser": {"enabled": true}` en `factory.config.json` (y `policies/qa.json` `browser.allowed`). La ejecuta `finalize-code.mjs` una vez por intento, después de las pruebas unitarias, con el bloque `browser` del perfil; artefactos en `.factory/tasks/<id>/browser/<intento>/`. La medición no la hacen las pruebas sino los fixtures de `runtime/` (`playwright-fixture.mjs`, que las pruebas Node importan con `await import(process.env.SF_BROWSER_FIXTURE)`; `sf_browser.py`, plugin de pytest que se carga solo): al terminar cada prueba exitosa, en cada viewport de `policies/ui-ux.json`, ejecutan axe-core, miden el desborde horizontal y toman una captura, y escriben un registro por prueba y viewport. El controlador exige registros para cada prueba que pasó (`unaudited_e2e_test`), pruebas e2e si cambió la interfaz (`missing_e2e_tests`), y bloquea por `a11y_violation` (impactos de `axe_blocking_impacts`), `responsive_overflow` (`overflow_viewports`) y `e2e_failed` (con `file`/`spec_path` del spec, `existing_test` si existía en el commit base y `error_context` absoluto, para que CODE ubique el fallo). UI/UX recibe las violaciones no bloqueantes y hasta `max_screenshots` capturas; QA, los resultados e2e. Las reglas de diseño móvil (`mobile_design` en `policies/ui-ux.json`, MOB-001…) las planifica ARCHITECT, las aplica CODE y las audita UI/UX; un hallazgo con `rule` toma la severidad de la política (`ui-ux.mjs` la impone y registra `reported_severity`). `PLAYWRIGHT_BROWSERS_PATH` se registra en `task.profile.browsers_path` porque los procesos usan un `HOME` temporal. axe-core (lo más lento) corre solo en `axe_viewports` (siempre incluye el mínimo); el desborde se mide en todos los viewports y cada registro indica `axe: true|false`. Las capturas para UI/UX salen de las specs que la tarea creó o modificó (`tests.browser.screenshot_files`, `SF_BROWSER_SCREENSHOT_FILES`): cada prueba captura sus estados de página distintos en los viewports de axe (reservados con archivos exclusivos en `cache/`), y el runner las elige prueba por prueba hasta `max_screenshots` (`screenshot_details` dice la prueba y el viewport); sin specs de la tarea, una sola prueba captura todos los viewports. Los estados de página repetidos reutilizan el resultado de axe (`cache/`, escrito de forma atómica). axe no corre en una página con JavaScript deshabilitado (`test.use({ javaScriptEnabled: false })`; en pytest, `browser_context_args`): el fixture audita una copia de su DOM sin scripts (noscript pasa a div) servida en la misma URL dentro de un contexto con JavaScript; si la URL no es http(s), el registro queda `axe: false` con `axe_skipped: "javascript_disabled"` y el runner lo informa en `tests.browser.axe_skipped` sin bloquear. Las páginas de contextos que crea la prueba (`browser.newContext()`) no se auditan. La suite corre en paralelo (`policies/qa.json` `browser.workers`; en Node, `--workers` y `--fully-parallel`, así que las pruebas deben ser independientes; pytest sigue en serie) y se detiene de forma ordenada antes del corte forzado: `--global-timeout` en Playwright y `SF_BROWSER_DEADLINE` en el plugin de pytest, unos 30 s antes de `browser.timeout_ms` (`globalTimeoutMs`). Así el JUnit llega igual y el issue `timeout` lista las pruebas que pasaron, fallaron y no se ejecutaron (`tests.browser.not_run`); el tiempo agotado sigue sin ser corregible por CODE (escala). Como respaldo, la suite corre a través de `lib/run-tree.mjs`, que al agotarse el tiempo termina todo el árbol de procesos: el `webServer` de Playwright vive en otra sesión y quedaría huérfano ocupando el puerto.
- `policies/*.json`: configuración vinculante de cada etapa (`code.json` y `qa.json` en `schema_version: 2` desde F4: los datos del stack viven en el perfil). Los scripts las resuelven relativas a su propia ubicación (`import.meta.url` → raíz del plugin), no al proyecto objetivo; las skills prohíben modificarlas durante una tarea.

## Convenciones al modificar el plugin

- Ejecutar procesos siempre con `execFileSync`/`spawnSync` y arrays de argumentos, `shell: false`; nunca interpolar en una shell.
- Escribir archivos de estado nuevos con `flag: "wx"` cuando no deban sobrescribirse.
- Las instrucciones de la skill y de los agentes son contratos estrictos (rutas de archivos, nombres de informes, decisiones): si se cambia un nombre de archivo o un campo en un script, actualizar también `skills/desarrollo/SKILL.md` y el agente afectado.
- `hooks/hooks.json` registra el guardia de la decisión humana (PreToolUse sobre Bash y herramientas de escritura).
- `docs/roadmap/plan-mejoras.md` tiene el plan de mejoras en curso (fases F0–F5) y sus decisiones pendientes.
