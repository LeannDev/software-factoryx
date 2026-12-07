# Diseño de F4: Perfiles por stack

Estado: aprobado con las recomendaciones (D1 a D6) e implementado.

## Diferencias con la propuesta, decididas al implementar

- **El chequeo de migraciones distingue dos fallos**: si `makemigrations
  --check` informa migraciones pendientes es `missing_migration`
  (corregible); cualquier otro fallo es `check_failed`, que no es
  corregible y se escala a RISK_ASSESSOR en lugar de detener la tarea
  como `environment_error`: no se puede saber si lo causa el entorno o un
  import roto que escribió CODE.
- **`update-task.mjs` no verifica el perfil**: lo hacen los controladores
  que lo usan (`prepare-builder`, `validate-code`, `finalize-code`, `qa`,
  `remediation`, `reviewer`, `risk-assessor`) mediante `loadTaskProfile`.
  Verificarlo en cada transición haría fallar también `markFailed`.
- **Factor de riesgo nuevo `skipped_checks`** en `policies/risk.json`
  (D5): omitir un chequeo desde `factory.config.json` sube el riesgo.
- **Detección de `node` en un repo vacío**: sin `package.json` ni archivos
  `.js` versionados no hay perfil, y la tarea pide un
  `factory.config.json`. Es lo aprobado ("ninguna coincidencia → la tarea
  no se crea"), aunque agrega un paso al empezar un proyecto desde cero.
- El chequeo de sintaxis de Python usa `compile()` con `-B -I` en lugar de
  `py_compile`, que escribe bytecode aunque se pida no hacerlo.
- `qa.json` agrega `max_timeout_ms` (300000) para acotar el `timeout_ms`
  opcional de un perfil.

## Problema

La factory solo sabe trabajar con proyectos Node:

- `lib/qa-runner.mjs` ejecuta `node --check` y `node --test` sobre archivos
  `tests/**/*.test.{js,mjs,cjs}`, y `isValidQaPolicy` exige el perfil
  `node-native` con valores fijos.
- `policies/code.json` limita CODE a `src/` y `tests/`, una estructura que
  no tienen Django (apps en la raíz, `app/tests.py`, `templates/`) ni Flask.
- `NEW_TEST_FILE_PATTERN` (`lib/remediation.mjs`), `agents/code.md` y la
  skill dan por hecho `node --test`.
- Las rutas sensibles de `policies/risk.json` son genéricas: no saben que en
  Django `settings.py` o `migrations/` merecen otra atención.

Además, hay un defecto conocido: `minimum_passed_tests: 1` no protege.
Comprobado con Node 24: un archivo de pruebas vacío aparece en TAP como
`ok 1 - tests/a.test.mjs` y cuenta como prueba exitosa.

Objetivo: que la factory trabaje sobre proyectos Node, Python con pytest,
Django y Flask, con el mismo flujo y las mismas garantías (sin shell, sin
instalar nada, sin alterar el working tree, resultados deterministas).

## Principios

- **El perfil es un dato, no código.** Cada stack se declara en
  `policies/profiles/<nombre>.json`. El runner genérico ejecuta lo que el
  perfil declara. Agregar un stack nuevo con el mismo formato de resultados
  no requiere tocar scripts.
- **Detección determinista y temprana.** El perfil se elige con reglas sobre
  archivos del repo, una sola vez por tarea, y queda fijado con su sha256. Si
  no hay una única coincidencia, la tarea no arranca.
- **La factory nunca instala dependencias.** Verifica que el intérprete y el
  runner existan, y si faltan detiene con un mensaje que dice qué instalar.
- **Ejecutar pruebas no cambia el fingerprint.** Nada de lo que escriben los
  runners (bytecode, cachés, informes) puede quedar dentro del repo.
- **El proyecto puede restringir, no relajar.** El override del proyecto
  elige el perfil, el intérprete y las rutas; no puede desactivar controles
  (shell, borrados, symlinks, límites de tamaño, pruebas obligatorias).

## 1. Formato de un perfil

```json
{
  "schema_version": 1,
  "name": "python-django",
  "detect": {
    "all": ["manage.py"],
    "any": ["pyproject.toml", "requirements.txt", "setup.cfg"]
  },
  "paths": {
    "allowed": ["**/*.py", "**/templates/**", "**/static/**"],
    "forbidden": ["manage.py", "**/settings*.py", "**/wsgi.py", "**/asgi.py"],
    "sensitive": ["**/migrations/**", "**/models.py", "**/urls.py"]
  },
  "tests": {
    "new_file_patterns": ["**/tests/test_*.py", "**/tests.py", "tests/**/test_*.py"],
    "discovery": ["**/test_*.py", "**/*_test.py", "**/tests.py"]
  },
  "interpreter": {
    "candidates": [".venv/bin/python", "venv/bin/python", "python3"],
    "requires": [["-m", "pytest", "--version"], ["-c", "import pytest_django"]]
  },
  "checks": [
    {
      "name": "syntax",
      "kind": "per_file",
      "extensions": [".py"],
      "args": ["-m", "py_compile", "{file}"]
    },
    {
      "name": "migrations",
      "kind": "once",
      "args": ["manage.py", "makemigrations", "--check", "--dry-run"],
      "issue": "missing_migration"
    }
  ],
  "test_command": {
    "args": ["-m", "pytest", "-p", "no:cacheprovider", "-q",
             "--junitxml={report}"],
    "format": "junit",
    "no_tests_exit_codes": [5]
  },
  "env": {
    "set": { "PYTHONDONTWRITEBYTECODE": "1", "PYTHONHASHSEED": "0" },
    "passthrough": []
  }
}
```

Reglas del formato:

- `args` es siempre un arreglo; los únicos marcadores son `{file}` (ruta
  relativa validada del snapshot) y `{report}` (archivo fuera del repo).
  Se ejecuta con el intérprete del perfil, `spawnSync` y `shell: false`.
- `paths.allowed`/`forbidden`/`sensitive` son globs, con el mismo
  `globToRegExp` que ya usa `risk-assessor.mjs` (se mueve a `lib/`).
  `forbidden` gana sobre `allowed`. La factory agrega siempre, sin que el
  perfil pueda quitarlas: `.git/**`, `.factory/**`, `factory.config.json`,
  entornos virtuales (`.venv/**`, `venv/**`, `node_modules/**`) y los
  archivos de dependencias (`package.json`, lockfiles, `requirements*.txt`,
  `pyproject.toml`, `setup.py`, `setup.cfg`), porque la factory no instala.
- `env.set` son valores fijos; `env.passthrough` son nombres de variables
  que se copian del entorno (por ejemplo `DATABASE_URL`). El entorno base
  sigue siendo el mínimo de hoy (`PATH`, `LANG`, `LC_ALL`, `TZ`, `CI`,
  `NO_COLOR`), más `HOME` apuntando a un directorio temporal.

## 2. Perfiles iniciales

| Perfil | Detección | Código | Pruebas | Resultado |
|---|---|---|---|---|
| `node` | `package.json`, o ningún marcador de otro stack y archivos `.js/.mjs` | `src/**`, `tests/**` (como hoy) | `node --test` sobre `tests/**/*.test.{js,mjs,cjs}` | TAP |
| `python-pytest` | `pyproject.toml`/`requirements.txt`/`setup.cfg`, sin `manage.py` | `src/**`, `<paquete>/**`, `tests/**` (`.py`, plantillas) | `pytest` | JUnit XML |
| `python-django` | `manage.py` y un archivo de dependencias | `**/*.py`, `templates/`, `static/` salvo prohibidos | `pytest` con `pytest-django` | JUnit XML |

Flask no necesita un perfil propio: es `python-pytest` con la prohibición de
`**/config*.py` e `instance/**`. Si las corridas reales muestran que hace
falta, se agrega `python-flask` sin tocar código.

`node` reproduce exactamente el comportamiento actual, incluido el chequeo
`node --check`. Es la red de seguridad de la migración: los 148 tests
existentes tienen que pasar sin cambios de resultado.

Para Django, `pytest-django` necesita `DJANGO_SETTINGS_MODULE` configurado
en `pytest.ini` o `pyproject.toml` del proyecto. La factory lo exige en la
verificación del entorno (sección 4) en lugar de adivinarlo.

## 3. Detección (`scripts/lib/profile.mjs`)

Se ejecuta en `init-task.mjs` (ver D1):

1. Si existe `factory.config.json` en la raíz y está versionado en Git, su
   campo `profile` decide. Un archivo sin versionar se rechaza: el override
   tiene que ser parte del proyecto, no del entorno local.
2. Si no, se evalúan las reglas `detect` de todos los perfiles. Exactamente
   una coincidencia → ese perfil. Ninguna o varias → la tarea no se crea, y
   el error lista los perfiles candidatos y cómo fijarlo con
   `factory.config.json`.
3. `task.json` registra `profile: { name, sha256, interpreter, config_sha256 }`.
   Cada controlador que ejecuta pruebas (`finalize-code`, `qa`) vuelve a
   leer el perfil y verifica el sha256, igual que hoy con `policy_sha256`.
   Una tarea sin `profile` en `task.json` se rechaza con un error técnico.

Un repo Django con JavaScript en `static/` es Django: `manage.py` es más
específico. Las reglas `detect` admiten `none` para excluir (por ejemplo
`python-pytest` lleva `none: ["manage.py"]`), así no hay ambigüedad.

### `factory.config.json` (override del proyecto)

```json
{
  "schema_version": 1,
  "profile": "python-django",
  "interpreter": ".venv/bin/python",
  "paths": {
    "allowed": ["shop/**", "accounts/**", "templates/**"],
    "forbidden": ["shop/legacy/**"],
    "sensitive": ["payments/**"]
  },
  "env_passthrough": ["DATABASE_URL"]
}
```

- `paths.allowed` **reemplaza** al del perfil, pero sigue filtrado por los
  `forbidden` del perfil y de la factory. `forbidden` y `sensitive` se
  **suman**.
- `interpreter` tiene que ser una ruta relativa dentro del repo o un nombre
  sin `/` que se resuelve en `PATH`; se rechaza cualquier otra cosa.
- Campos desconocidos invalidan el archivo (no se ignoran en silencio).

## 4. Verificación del entorno

En `init-task.mjs`, después de detectar el perfil:

- Resolver el intérprete (primer candidato existente y ejecutable).
- Ejecutar cada comando de `interpreter.requires` con el entorno mínimo y
  un timeout corto. Si alguno falla: la tarea no se crea y el error dice qué
  falta (por ejemplo "No se encontro pytest en .venv/bin/python: instalarlo
  con `pip install pytest pytest-django`").

Fallar aquí es barato: todavía no se gastó nada en ARCHITECT. Las etapas
que ejecutan pruebas repiten la verificación; si el entorno se rompió entre
medio, el problema es del tipo `environment_error`, que la autocorrección
trata como técnico (`STOP`): CODE no puede arreglar un entorno.

## 5. Runner genérico (`scripts/lib/qa-runner.mjs`)

`runQA(root, snapshot, policy, profile)`:

1. **Checks** en orden: los `per_file` sobre los archivos del snapshot con
   las extensiones declaradas; los `once` una sola vez. Un fallo produce el
   `issue` declarado (por defecto `syntax_error`).
2. **Archivos de prueba**: búsqueda con `tests.discovery`, rechazando
   symlinks como hoy. Si hay archivos fuente modificados y ningún archivo de
   prueba → `missing_tests`.
3. **Pruebas**: ejecutar `test_command` con un `{report}` en un directorio
   temporal creado con `fs.mkdtempSync` fuera del repo, que se borra al
   terminar. Parsear según `format`:
   - `tap`: el parser actual.
   - `junit`: parser mínimo sin dependencias (atributos `tests`,
     `failures`, `errors`, `skipped` de `<testsuite>`, y el nombre, la clase
     y el mensaje de cada `<testcase>` con `<failure>`/`<error>`). Solo se
     leen esos elementos; un XML que no se puede interpretar da
     `unparseable_output`.
   Un exit code en `no_tests_exit_codes` (pytest usa 5) → `missing_tests`.
4. **Resultado**: el mismo objeto que hoy (`syntax`, `unit_tests`,
   `violations`, `issues`, `passed`), con `profile` y la lista de checks.
   `issues` mantiene sus tipos, así `remediation.mjs` no cambia de lógica.

Tipos de issue nuevos:

| Tipo | Origen | Autocorrección |
|---|---|---|
| `empty_test_file` | Node: un archivo de pruebas sin pruebas | reintentable |
| `collection_error` | pytest: error al importar un módulo de pruebas (`<error>` en la recolección) | reintentable |
| `missing_migration` | Django: `makemigrations --check` detecta cambios en modelos sin migración | reintentable |
| `environment_error` | intérprete o runner ausente, comando inexistente | `STOP` (técnico) |

### Arreglo de `minimum_passed_tests`

- Node: una prueba de nivel superior cuyo nombre es exactamente uno de los
  archivos ejecutados es un archivo sin pruebas. No cuenta como exitosa y
  produce `empty_test_file`.
- pytest no tiene el problema: un archivo sin pruebas no aparece en el
  JUnit, y sin pruebas en total sale con código 5.

### Que el runner no ensucie el repo

- Python: `PYTHONDONTWRITEBYTECODE=1` (sin `__pycache__`),
  `-p no:cacheprovider` (sin `.pytest_cache`) y el JUnit en el directorio
  temporal.
- `HOME` y `TMPDIR` apuntan al directorio temporal.
- Si a pesar de esto aparece un archivo nuevo, la comprobación de
  fingerprint que ya hacen `finalize-code` y `qa` bloquea por integridad.
  Es la garantía final; las medidas anteriores evitan falsos bloqueos.

## 6. Cambios de política

- `policies/code.json` → `schema_version: 2`: se quita `allowed_prefixes`
  (pasa al perfil). Quedan los límites: borrados, symlinks, ejecutables,
  cantidad y tamaño.
- `policies/qa.json` → `schema_version: 2`: se quitan `profile` y
  `syntax_extensions`; `require_unit_tests_for_javascript` pasa a
  `require_tests_for_source_changes`. Quedan los umbrales (fallidas,
  omitidas, TODO, `minimum_passed_tests`, timeout, salida máxima,
  severidades). `isValidQaPolicy` deja de exigir el perfil `node-native`.
- `policies/risk.json`: sin cambios de formato; RISK_ASSESSOR suma las
  rutas `sensitive` del perfil y del override a las suyas.
- `timeout_ms`: el perfil puede declarar uno propio (Django arranca más
  lento), acotado por un máximo en `qa.json`.

## 7. Agentes, prompts y skill

El orquestador ya pasa rutas a cada agente; se agrega una más:
`profile-summary.md`, que genera `init-task.mjs` a partir del perfil y el
override (stack, rutas permitidas y prohibidas, cómo se nombran y ejecutan
las pruebas, rutas sensibles). Así los agentes no necesitan leer el JSON ni
saber de globs.

- `agents/architect.md`: tener en cuenta el stack al clasificar criterios
  `[auto]` (qué se puede probar con el runner del perfil).
- `agents/code.md`: la sección "Pruebas" deja de nombrar `node --test` y
  remite al resumen del perfil. En Django: escribir las migraciones que
  correspondan a cambios de modelos (las detecta el check
  `missing_migration`).
- `agents/qa.md`, `agents/security.md`, `agents/ui-ux.md`: recibir el
  resumen como contexto; los ejemplos de rutas dejan de ser solo `.mjs`.
- `prompts/reviewer.md`: recibe el resumen y la lista de archivos
  sensibles tocados.
- `skills/desarrollo/SKILL.md`: pasar `profile-summary.md` a cada agente;
  mencionar `factory.config.json` en los requisitos.
- `lib/remediation.mjs`: `NEW_TEST_FILE_PATTERN` se reemplaza por
  `tests.new_file_patterns` del perfil; `allow_new_files` de una devolución
  humana se valida contra `paths.allowed`.

## 8. Cambios por archivo

- `policies/profiles/node.json`, `python-pytest.json`, `python-django.json`:
  nuevos.
- `scripts/lib/profile.mjs`: nuevo (carga, validación, detección, override,
  verificación del entorno, resolución de rutas).
- `scripts/lib/glob.mjs`: `globToRegExp`, movido desde `risk-assessor.mjs`.
- `scripts/lib/junit.mjs`: nuevo, parser mínimo.
- `scripts/lib/qa-runner.mjs`: ejecutor genérico.
- `scripts/init-task.mjs`: detección, verificación, `profile` en
  `task.json`, `profile-summary.md`.
- `scripts/validate-code.mjs`, `finalize-code.mjs`, `qa.mjs`,
  `remediation.mjs`, `risk-assessor.mjs`: leer rutas y pruebas del perfil.
- `scripts/update-task.mjs`: verificar el sha256 del perfil en las
  transiciones que dependen de él.
- `policies/code.json`, `policies/qa.json`: versión 2.
- Agentes, `prompts/reviewer.md`, skill y `CLAUDE.md`: según la sección 7.
- `docs/roadmap/plan-mejoras.md`: cerrar la decisión pendiente 3 y el pendiente de
  `minimum_passed_tests`.

## 9. Tests

- Los 148 actuales, con el perfil `node`, sin cambios de resultado (salvo
  los que fijan `allowed_prefixes` o `profile: node-native` en la política).
- Detección: Node, Python, Django, ambigüedad, ninguno, override versionado
  y sin versionar, override inválido o con intérprete fuera del repo.
- Entorno: intérprete ausente y `requires` que falla, con un intérprete
  falso en `PATH` (como el `codex` falso de REVIEWER).
- Runner: archivo vacío en Node (`empty_test_file`); parser JUnit con
  éxito, fallos, errores de recolección, omitidas y XML inválido, sobre
  fixtures estáticos (no necesitan pytest).
- Rutas: prohibidos que ganan a permitidos, archivos de dependencias,
  `factory.config.json` intocable, rutas sensibles del perfil en
  RISK_ASSESSOR.
- Flujo completo con un repo Python real y pytest: se saltea si la máquina
  no tiene `pytest` (hoy no lo tiene). Con `pytest-django`, lo mismo.
- Integridad: una corrida de pytest no deja archivos en el repo.

## 10. Orden de implementación

1. `lib/glob.mjs`, `lib/profile.mjs` y `policies/profiles/node.json`; el
   runner usa el perfil `node`. Los 148 tests en verde. (Migración sin
   cambio de comportamiento, como el paso 2 de F0.)
2. Arreglo de `empty_test_file`.
3. Detección, override y `profile-summary.md` en `init-task.mjs`.
4. `lib/junit.mjs` y `python-pytest`.
5. `python-django` con el check de migraciones.
6. Agentes, skill y documentación. Corrida real sobre un proyecto Django.

Cada paso se cierra con la suite en verde; el commit de cierre de la fase
lleva todos.

## Decisiones pendientes

- **D1. ¿Dónde se detecta el perfil?** El plan decía BUILDER. Propuesta:
  en INPUT (`init-task.mjs`), por dos razones: ARCHITECT necesita conocer el
  stack para clasificar los criterios `[auto]`, y un entorno incompleto se
  detecta antes de gastar en ARCHITECT. `prepare-builder.mjs` solo
  verifica que el perfil registrado no cambió.
- **D2. Override del perfil** (decisión pendiente 3 del plan). Propuesta:
  `factory.config.json` versionado en la raíz, con la semántica de la
  sección 3 (`allowed` reemplaza, `forbidden` y `sensitive` se suman, no
  puede relajar controles).
- **D3. Rutas permitidas en Django.** Las apps tienen nombres propios del
  proyecto, así que el perfil solo puede declarar `**/*.py` menos los
  prohibidos. Propuesta: aceptar ese valor por defecto y recomendar en la
  documentación fijar `paths.allowed` con las apps en `factory.config.json`.
  La alternativa, exigir el override en todo proyecto Django, es más segura
  pero agrega fricción en el primer uso.
- **D4. ¿Bloquear archivos de dependencias?** Propuesta: sí, prohibidos
  para CODE en todos los perfiles. Si el plan necesita una dependencia
  nueva, CODE devuelve `BLOCKED` y llega a una persona por RISK_ASSESSOR,
  que la instala y relanza la tarea. Alternativa: permitirlos y marcarlos
  como sensibles; la factory igual no los instalaría y las pruebas fallarían.
- **D5. Check de migraciones de Django.** `makemigrations --check
  --dry-run` carga la configuración del proyecto y puede necesitar
  variables de entorno o una base de datos. Propuesta: incluirlo en el
  perfil, con `environment_error` si falla por configuración, y desactivable
  desde `factory.config.json` solo en el sentido de no ejecutarlo (queda
  registrado en el informe como no ejecutado y sube el riesgo en
  RISK_ASSESSOR).
- **D6. Tareas existentes.** Las tareas creadas antes de F4 no tienen
  `profile` en `task.json`. Propuesta: rechazarlas con un error técnico,
  como se hizo con las tareas v1 en F3; asumir `node` en silencio
  ocultaría el cambio de contrato.
