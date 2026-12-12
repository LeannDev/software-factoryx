# Plan de mejoras de Software Factory

Objetivo: que el flujo avance sin detenciones evitables y que la factory
pueda usarse en proyectos de distintos lenguajes.

Origen: pruebas del flujo completo hasta REVIEWER, en las que se detectaron:

- Rutas absolutas en `files_reviewed` que bloqueaban SECURITY, UI/UX, QA y
  REVIEWER (corregido antes de este plan).
- ARCHITECT bloqueado porque el validador exigía encabezados sin tilde.
- QA bloqueado por un defecto corregible (contraste del foco) sin circuito de
  autocorrección, y por criterios de frontend imposibles de verificar sin
  navegador.

| Fase | Contenido | Tamaño | Qué destraba |
|---|---|---|---|
| F0 | Tests propios y lib compartida | M | Verificar cada cambio sin correr agentes |
| F1 | Encabezados del plan y umbral de QA | S | La detención en ARCHITECT |
| F2 | Criterios `[auto]`/`[manual]` | M | Criterios imposibles de verificar en QA |
| F3 | Autocorrección en UI/UX y QA | L | Defectos corregibles que detienen el flujo |
| F3.1 | REVIEWER en la autocorrección | S | Hallazgos de Codex que hoy terminan la tarea |
| F6 | RISK_ASSESSOR y MAIN | L | Completar la Etapa 1: integración automática o aprobación humana |
| F4 | Perfiles por stack | L | Proyectos Python, Django y Flask |
| F5 | Perfil de navegador (Playwright y axe-core) | L | Verificación real de frontend y accesibilidad |

Orden de ejecución: F0, F1, F3, F2, F3.1, F6, F4, F5.

Principio rector (diagrama `docs/architecture/software_factory_flow.jpg`): la persona
interviene solo en ALTO RIESGO, dentro de RISK_ASSESSOR. QA, REVIEWER y
RISK_ASSESSOR devuelven trabajo a BUILDER. Ningún bloqueo corregible debe
terminar la tarea: o se corrige, o llega a RISK_ASSESSOR como decisión.

Cada fase se cierra con un commit, la suite de tests en verde y una corrida
real del flujo como hito. F3, F4 y F5 cambian la máquina de estados o los
contratos, así que requieren un diseño detallado aprobado antes de implementar.

## F0: Base (tests propios y lib compartida)

Estado: completada. 77 tests en `tests/` al cerrar la fase (190 después de
F4), lib en `scripts/lib/common.mjs`.

Objetivo: detectar en segundos los bugs de contratos, sin correr agentes reales.

1. Tests de caracterización con `node:test`, escritos antes de refactorizar:
   - Un helper crea un repo git temporal (`git init`, commit inicial en
     `main`) y ejecuta los scripts con `execFileSync`.
   - Informes JSON de ejemplo para cada etapa, en versión PASS, BLOCK e
     inválida.
   - Cubren: transiciones de `update-task.mjs`, `createSnapshot`,
     `normalizeReviewedFiles`, el `start`/`finalize` de cada controlador y
     `evaluateReview`.
2. Lib compartida `scripts/lib/common.mjs`: `assert`, `readJson`, `writeJson`,
   `updateTask(stage, status)`, la validación de `task_id`, las rutas de la
   tarea y el manejo de errores con transición a `failed`. Es una
   refactorización sin cambio de comportamiento: los tests del paso 1 tienen
   que seguir en verde.
3. `// @ts-check` con tipos JSDoc en `scripts/lib/`, sin compilación.
4. Documentar `node --test tests/` en `CLAUDE.md`.

Cierre: la suite cubre todos los controladores y la refactorización no cambia
ningún resultado.

## F1: Arreglos rápidos

Estado: completada. `scripts/lib/plan.mjs` y `blocking_severities` en
`policies/qa.json`. Además de lo previsto, el parser tolera encabezados
numerados o con énfasis, rechaza secciones duplicadas y acepta la línea
`UI_UX_REQUIRED` con marcador de lista o entre `**`/`` ` ``.

1. Encabezados del plan:
   - `scripts/lib/plan.mjs` con `normalizeHeading` (sin tildes, minúsculas,
     espacios colapsados) y `parseSections(plan)`. Lo usan `update-task.mjs`
     y `readArchitectFlag` de `ui-ux.mjs`.
   - En `agents/architect.md`: copiar los encabezados literalmente, sin tildes
     ni cambios.
2. `blocking_severities` en `policies/qa.json` (`CRITICAL`, `HIGH`, `MEDIUM`,
   para no cambiar el comportamiento). `qa.mjs` la lee de la política en vez
   de tenerla escrita en el código.
3. Tests: un plan con tildes y mayúsculas pasa la validación, y QA respeta el
   umbral de la política.

## F2: Criterios `[auto]`/`[manual]`

Estado: completada (después de F3). Decisión tomada al implementar: un
criterio `[auto]` en `NOT_VERIFIED` es corregible (CODE agrega la prueba que
falta), configurable en `policies/remediation.json`
(`stages.QA.retryable_criteria`). Un criterio del plan que QA no evalúa
bloquea y detiene el flujo, porque es un error del informe y no del código.

1. Architect: cada criterio tiene el formato `- [auto] CA1: ...` o
   `- [manual] CA2: ...`, con identificadores únicos. `[auto]` significa que se
   puede verificar con el runner del perfil. `[manual]` significa que requiere
   navegador o juicio humano. Se le pide separar la lógica (funciones puras
   testeables) del cableado del DOM, para maximizar los `[auto]`.
2. `parseAcceptanceCriteria` en `plan.mjs`. Al pasar a `ARCHITECT/pending` se
   exige que todos los criterios tengan etiqueta, que los IDs sean únicos y que
   haya al menos uno `[auto]`.
3. QA: cada criterio del informe lleva su `id` y el informe tiene que cubrir
   todos los IDs del plan.
   - Bloquean: un `[auto]` en `NOT_MET` o `NOT_VERIFIED`, un `[manual]` en
     `NOT_MET` y cualquier criterio faltante.
   - Un `[manual]` en `NOT_VERIFIED` no bloquea: va a
     `pending_manual_verification` para RISK_ASSESSOR o la aprobación humana.
4. Actualizar la sección QA y el "Resultado final" de la skill.

## F3: Autocorrección generalizada

Estado: completada. Diseño aprobado e implementado en `docs/task/completed/F3-autocorreccion.md`.
Incluye la ejecución de pruebas en CODE, que surgió de las pruebas reales del
flujo (tests escritos sin ejecutar que fallaban recién en QA). Se adelantó a F2.

1. Transiciones nuevas `UI_UX:blocked → CODE:running` y
   `QA:blocked → CODE:running`, autorizadas solo por `remediation.mjs`.
2. Adaptadores por etapa que definen qué informes se archivan y qué es
   reintentable:
   - SECURITY: como hoy. Un hallazgo `CRITICAL` va a revisión humana.
   - UI/UX: los hallazgos con severidad bloqueante.
   - QA: los criterios `[auto]` en `NOT_MET` y los hallazgos bloqueantes.
   - Nunca reintentable: fallos de integridad, archivos faltantes, una
     evaluación `INCOMPLETE` o un `[manual]` sin verificar.
3. Presupuesto de reintentos compartido por tarea. El `history` registra la
   etapa que originó cada reintento. `attempts/<n>/` archiva todos los
   informes del intento.
4. `fix-plan.json` incluye la etapa de origen, los hallazgos y los criterios.
5. Reauditoría completa SECURITY → UI/UX → QA después de cada corrección.
   Ajustar los chequeos de `attempt` en `update-task.mjs`.
6. `policies/remediation.json` con configuración por etapa. Generalizar la
   sección "Autocorrección" de la skill.
7. Tests: ciclos SECURITY → CODE, QA → CODE → SECURITY → … → QA, agotamiento
   del presupuesto y casos no reintentables.

## F3.1: REVIEWER en la autocorrección

Estado: completada.

Origen: una corrida real terminó en `REVIEWER:blocked` por un hallazgo MEDIUM
de Codex (REV-001) sobre una disyuntiva del objetivo, sin camino de vuelta.

1. Transición `REVIEWER:blocked → CODE:running`, autorizada solo por
   `remediation.mjs`, con un adaptador REVIEWER:
   - Corregibles: hallazgos `HIGH` y `MEDIUM`.
   - Revisión humana: `CRITICAL` (detiene el flujo hasta que exista F6).
   - Detienen: revisión incompleta, archivos sin revisar, integridad.
2. Independencia: Codex no recibe los hallazgos anteriores ni la respuesta de
   CODE. Cada revisión es una sesión nueva sobre el código y el plan.
3. Detección de falta de progreso, para todas las etapas: si un problema que
   ya motivó una corrección anterior reaparece, no se reintenta. Firmas:
   hallazgo (etapa, archivo, categoría), criterio (id) y fallo de prueba
   (tipo y nombre de la prueba). Configurable con
   `stop_on_repeated_problem`.
4. Las rutas de los hallazgos se normalizan antes de compararlas con los
   archivos modificados (Codex puede informar rutas absolutas).
5. Después de cada corrección se repite todo hasta REVIEWER.

## F6: RISK_ASSESSOR y MAIN

Estado: completada. Diseño aprobado con las recomendaciones D1 a D5 en
`docs/task/completed/F6-risk-assessor-y-main.md`. Ideas originales:

- RISK_ASSESSOR clasifica la tarea en riesgo bajo o alto de forma
  determinista, a partir de los informes: hallazgos no bloqueantes,
  verificaciones manuales pendientes, correcciones usadas, archivos sensibles,
  tamaño del cambio.
- Todo `STOP` de la autocorrección que no sea un error técnico (integridad,
  fallo del proveedor) llega a RISK_ASSESSOR como decisión en lugar de
  terminar la tarea. Lo mismo un `BLOCKED` de CODE ante una disyuntiva que no
  puede resolver sin contradecir el plan.
- Riesgo bajo: MAIN integra automáticamente (commit y merge controlados por un
  script). Riesgo alto: queda esperando aprobación humana, con un resumen de
  lo que hay que decidir.
- RISK_ASSESSOR también puede devolver trabajo a BUILDER, según el diagrama.

## F4: Perfiles por stack

Estado: completada. Diseño aprobado con las recomendaciones D1 a D6 en
`docs/task/completed/F4-perfiles-por-stack.md`. Perfiles `node`, `python-pytest` y `python-django`;
el perfil se detecta en INPUT. Queda pendiente la corrida real sobre un
proyecto Django (en esta máquina no hay pytest).

1. Perfiles declarados en `policies/profiles/<nombre>.json`: primero `node`
   (migra el comportamiento actual) y después `python-pytest` (Django y
   Flask). Cada perfil declara:
   - reglas de detección (`package.json`, `pyproject.toml`, `manage.py`),
   - prefijos permitidos y rutas prohibidas (reemplazan `allowed_prefixes` de
     `code.json`),
   - rutas sensibles (por ejemplo `migrations/`), que se permiten pero quedan
     marcadas para REVIEWER y RISK_ASSESSOR,
   - el chequeo de sintaxis (comando en array y extensiones),
   - el comando de tests y el formato del resultado: TAP para Node y JUnit XML
     (`--junitxml`, incluido en pytest) para Python,
   - el intérprete (por ejemplo `.venv/bin/python`) y las variables de entorno
     permitidas.
2. Detección determinista en BUILDER: `prepare-builder.mjs` registra el perfil
   y su sha256 en `build.json`. Si hay ambigüedad o no se detecta, la tarea se
   bloquea salvo que haya un override en el proyecto objetivo.
3. `qa-runner.mjs` pasa a ser un ejecutor genérico de los comandos del perfil,
   sin shell, con un parser mínimo de JUnit XML sin dependencias.
4. La factory nunca instala dependencias: verifica que existan y, si faltan,
   bloquea con un mensaje claro.
5. Tests con un repo Node y un repo Python de ejemplo. Los de Python se
   saltean si la máquina no tiene `pytest`.

## F5: Perfil de navegador

Estado: completada. Diseño aprobado con las recomendaciones D1 a D6 en
`docs/task/completed/F5-navegador.md`. Fixtures probados con Playwright, pytest-playwright y
axe-core reales (`tests/browser-real.test.mjs`). La corrida real del flujo
completo sobre un proyecto con interfaz se hizo en `factory-lab`
([002](../task/completed/002-corrida-real-navegador.md)).

1. Requisito: el proyecto objetivo trae preinstalados las dependencias y los
   navegadores (`@playwright/test` y `@axe-core/playwright` en Node;
   `pytest-playwright` y una integración de axe en Python). El controlador
   verifica que estén, pero nunca los instala.
2. CODE escribe tests end-to-end en `tests/e2e/` según el plan, con viewports
   fijos (320, 768 y 1280) y chequeos de axe por página. En Django se usan con
   `live_server` de `pytest-django` y `DJANGO_ALLOW_ASYNC_UNSAFE=true`.
3. El controlador los ejecuta con el comando `browser` del perfil. Los
   artefactos (resultados de axe y capturas) van a un directorio fuera del
   repo, para no alterar el fingerprint.
4. Consumo:
   - UI/UX recibe las violaciones de axe y un máximo de 3 capturas, limitado
     por política. Las violaciones `serious` y `critical` de axe bloquean en
     UI/UX.
   - QA recibe los resultados end-to-end. Los criterios de frontend pasan a ser
     `[auto]`.
5. `browser` se habilita por perfil en `policies/qa.json` y
   `policies/ui-ux.json`.
6. La extensión Claude in Chrome queda fuera del pipeline: no es determinista,
   consume muchos tokens por corrida y opera sobre el navegador real del
   usuario. Sirve para verificar a mano los criterios `[manual]`.

## Decisiones pendientes

1. Presupuesto de autocorrección (F3). Resuelta: 3 reintentos compartidos.
2. REVIEWER dentro de la autocorrección (F3). Resuelta en F3.1: sí se incluyó,
   sin pasarle a Codex los hallazgos anteriores.
3. Override del perfil (F4). Resuelta: `factory.config.json` versionado en la
   raíz del proyecto objetivo.
4. Dependencias de navegador (F5). Resuelta: los proyectos traen
   `@playwright/test` y `@axe-core/playwright` (Node) o `pytest-playwright` y
   `axe-playwright-python` (Python), con Chromium instalado; la factory lo
   verifica y nunca lo instala.

## Pendientes detectados

- Resuelto en F4: `minimum_passed_tests: 1` no protegía porque Node cuenta
  como prueba exitosa un archivo de tests sin ningún test. Ahora es
  `empty_test_file` y no suma.

## Fuera de alcance por ahora

- Reescribir la factory en otro lenguaje: Node está garantizado donde corre
  Claude Code, no choca con los entornos de los proyectos objetivo y permite
  iterar sin compilar. Reconsiderar Go solo si la factory pasa a distribuirse
  fuera de Claude Code.
